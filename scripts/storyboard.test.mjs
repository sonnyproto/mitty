import { strict as assert } from "node:assert";
import test from "node:test";
import { frameAt, moveShot, newShot, sceneNumbers, sequence, timecode } from "../src/storyboard/sequence.ts";
import { guidePath, insertShot, layoutShots, zoomAt } from "../src/storyboard/geometry.ts";
import { appendPoint, hitLine, imagePoint, inkLines, InkHistory } from "../src/storyboard/ink.ts";
import { ProjectStoryboards, StoryboardSession } from "../src/workspace/storyboardSession.ts";

const view = (revision, shots = []) => ({ revision, shots });

test("blank scene headings continue the current scene, including a leading unnamed scene", () => {
  assert.deepEqual(sceneNumbers([]), []);
  const shots = [
    { ...newShot(), title: "Ignored" }, { ...newShot(), scene: "  " },
    { ...newShot(), scene: "  EXT.  PLATFORM  " }, newShot(),
    { ...newShot(), scene: " ext. platform " }, { ...newShot(), scene: "" },
  ];
  const before = structuredClone(shots);
  assert.deepEqual(sceneNumbers(shots), [
    { scene: 1, shot: 1, heading: "" },
    { scene: 1, shot: 2, heading: "" },
    { scene: 2, shot: 1, heading: "EXT.  PLATFORM" },
    { scene: 2, shot: 2, heading: "" },
    { scene: 2, shot: 3, heading: "" },
    { scene: 2, shot: 4, heading: "" },
  ]);
  assert.deepEqual(shots, before);
});

test("returning to a scene restarts numbering unless reordering joins its shots", () => {
  const shots = ["A", "B", "A"].map(scene => ({ ...newShot(), scene }));
  const before = structuredClone(shots);
  assert.deepEqual(sceneNumbers(shots), [
    { scene: 1, shot: 1, heading: "A" },
    { scene: 2, shot: 1, heading: "B" },
    { scene: 3, shot: 1, heading: "A" },
  ]);
  assert.deepEqual(sceneNumbers(moveShot(shots, 2, 1)), [
    { scene: 1, shot: 1, heading: "A" },
    { scene: 1, shot: 2, heading: "" },
    { scene: 2, shot: 1, heading: "B" },
  ]);
  assert.deepEqual(shots, before);
});

test("reordering keeps stable IDs and derives continuous millisecond boundaries", () => {
  const first = newShot("acts/act-01/one.png");
  const next = { ...newShot(), durationMs: 500 };
  assert.notEqual(first.id, next.id);
  const original = [first, next];
  const reordered = moveShot(original, 1, 0);
  assert.deepEqual(original, [first, next]);
  assert.deepEqual(reordered, [next, first]);
  assert.equal(moveShot(original, 0, -1), original);
  const timeline = sequence(reordered);
  assert.deepEqual(timeline.starts, [0, 500]);
  assert.equal(timeline.duration, 3500);
  assert.equal(timeline.indexAt(499), 0);
  assert.equal(timeline.indexAt(500), 1);
  assert.equal(timeline.indexAt(3500), 1);
  assert.equal(timecode(3661002), "01:01:01.002");
});

test("save latest edits in order with the correct revision, ignoring stale watcher reads", async () => {
  const read = Promise.withResolvers();
  const write = Promise.withResolvers();
  const saved = [];
  let reads = 0;
  const session = new StoryboardSession("ep-01", "act-02", {
    getStoryboard: async () => reads++ === 0 ? view("r1") : read.promise,
    saveStoryboard: async (...args) => {
      saved.push(args);
      return saved.length === 1 ? write.promise : view("r3", args[3]);
    },
  });
  await session.refresh();
  const watch = session.refresh();
  const shots = [newShot()];
  session.edit(shots);
  const pending = session.flush();
  const revised = [{ ...shots[0], title: "Frame 1" }];
  session.edit(revised);
  assert.equal(saved.length, 1);
  write.resolve(view("r2", structuredClone(shots)));
  assert.ok(await pending);
  read.resolve(view("r1"));
  await watch;
  assert.deepEqual(saved, [
    ["ep-01", "act-02", "r1", shots],
    ["ep-01", "act-02", "r2", revised],
  ]);
  assert.deepEqual(session.snapshot().view, view("r3", revised));
  assert.equal(session.snapshot().dirty, false);
});

test("navigate away, preserve failing edits and resolve a conflict only by explicit choice", async () => {
  const remote = view("disk", [newShot()]);
  let disk = view("first");
  const revisions = [];
  const project = new ProjectStoryboards({
    getStoryboard: async () => disk,
    saveStoryboard: async (_ep, _act, revision, shots) => {
      revisions.push(revision);
      if (revision !== disk.revision) throw new Error("revision conflict");
      return view("saved", shots);
    },
  });
  const page = project.forAct("ep-01", "act-01");
  await page.refresh();
  const local = [newShot()];
  page.edit(local);
  disk = remote;
  await project.release(page);
  assert.ok(project.dirty);
  assert.equal(await project.flush(), page);
  assert.equal(project.forAct("ep-01", "act-01"), page);
  assert.notEqual(project.forAct("ep-02", "act-01"), page);
  await page.refresh();
  assert.deepEqual(revisions, ["first"]);
  assert.equal(page.snapshot().incoming, remote);
  assert.equal(page.snapshot().view.shots, local);
  assert.ok(await page.keepLocal());
  assert.deepEqual(revisions, ["first", "disk"]);
  assert.deepEqual(page.snapshot().view, view("saved", local));
  assert.equal(await project.flush(), null);
  await project.release(page);
  assert.notEqual(project.forAct("ep-01", "act-01"), page);
});

test("a failed save survives watcher notifications until retry or discard", async () => {
  let failed = true;
  const session = new StoryboardSession("episode", "act", {
    getStoryboard: async () => view("disk"),
    saveStoryboard: async (_ep, _act, _revision, shots) => {
      if (failed) throw new Error("write failed");
      return view("new", shots);
    },
  });
  await session.refresh();
  const local = [newShot()];
  session.edit(local);
  assert.equal(await session.flush(), false);
  await session.refresh();
  assert.match(session.snapshot().error, /write failed/);
  assert.equal(session.snapshot().view.shots, local);
  failed = false;
  assert.ok(await session.retry());
  assert.deepEqual(session.snapshot().view, view("new", local));
  failed = true;
  session.edit([newShot()]);
  await session.flush();
  await session.refresh(true);
  assert.deepEqual(session.snapshot().view, view("disk"));
  assert.equal(session.snapshot().dirty, false);
});

test("placing a two-frame shot on the canvas never changes its playback boundaries", () => {
  const two = { ...newShot("start.jpg"), endImagePath: "end.jpg", durationMs: 2001, canvasX: -100, canvasY: 725 };
  const next = newShot();
  const boxes = layoutShots([two, next]);
  assert.equal(boxes[0].x, -100);
  assert.equal(boxes[0].y, 725);
  assert.ok(boxes[0].width > boxes[1].width);
  assert.deepEqual(sequence([two, next]).starts, [0, 2001]);
  assert.equal(frameAt(two, 1000), "start");
  assert.equal(frameAt(two, 1001), "end");
  assert.equal(frameAt(next, 2999), "start");
  assert.deepEqual(layoutShots([next, two])[1], boxes[0]);
  assert.notEqual(guidePath(boxes[0], boxes[1]), guidePath(boxes[1], boxes[0]));
});

test("zoom preserves the image point under the cursor, including letterbox offsets", () => {
  const camera = { x: 20, y: -30, zoom: 0.75 };
  const pointer = { x: 140, y: 120 };
  const point = c => imagePoint(pointer.x, pointer.y, {
    left: c.x + 80 * c.zoom, top: c.y + 40 * c.zoom, width: 320 * c.zoom, height: 320 * c.zoom,
  });
  assert.deepEqual(point(camera), [0.25, 0.5]);
  assert.deepEqual(point(zoomAt(camera, pointer, 3)), [0.25, 0.5]);
  assert.deepEqual(imagePoint(-10, 50, { left: 0, top: 2, width: 6, height: 10 }), [0, 1]);
});

test("motion arrows use actual image aspect, brush width, and a stable trailing tangent", () => {
  const mark = { frame: "end", color: "#ff4000", tool: "arrow", width: 4,
    points: [[0.25, 0.5], [0.495, 0.501], [0.5, 0.5]] };
  const [body, wings] = inkLines(mark, 800);
  assert.deepEqual(body[0], [160, 400]);
  assert.deepEqual(wings[1], [320, 400]);
  assert.ok(Math.abs(wings[0][0] - (320 - 10 * Math.sqrt(3))) < 1e-6);
  assert.ok(Math.abs(wings[0][1] - 410) < 1e-6);
  assert.equal(hitLine([body, wings], 303, 390, 2), true);
  assert.equal(hitLine([body, wings], 303, 375, 2), false);
  assert.equal(inkLines({ ...mark, tool: "pen" }, 800).length, 1);
  assert.ok(hitLine(inkLines({ ...mark, points: [[0, 0]] }, 800), 1, 1, 2));
});

test("long stylus paths retain their first and last samples, Shift constrains the line", () => {
  const points = [];
  for (let i = 0; i <= 15000; i++) appendPoint(points, [i / 15000, i % 2], 360, false);
  assert.deepEqual(points[0], [0, 0]);
  assert.ok(points.length <= 4096);
  assert.deepEqual(points.at(-1), [1, 0]);
  appendPoint(points, [0.8, 0.5], 360, true);
  assert.deepEqual(points, [[0, 0], [0.8, 0.5]]);
});

test("undo and redo preserve marks on the other frame and cannot apply to replacement images", () => {
  const start = { frame: "start", tool: "pen", points: [[0, 0]], color: "#112233" };
  const end = { ...start, frame: "end" };
  const history = new InkHistory();
  const shot = { ...newShot("start.png"), endImagePath: "end.png" };
  shot.marks = history.edit(shot, "start", [start]);
  shot.marks = history.edit(shot, "end", [end]);
  shot.marks = history.edit(shot, "start", []);
  assert.deepEqual(shot.marks, [end]);
  assert.equal(history.can({ ...shot, imagePath: "new.png" }, "start"), false);
  shot.marks = history.apply(shot, "start");
  assert.deepEqual(shot.marks, [end, start]);
  shot.marks = history.apply(shot, "end");
  assert.deepEqual(shot.marks, [start]);
  shot.marks = history.apply(shot, "start", true);
  assert.deepEqual(shot.marks, []);
  shot.marks = history.apply(shot, "end", true);
  assert.deepEqual(shot.marks, [end]);
  assert.equal(history.can(structuredClone(shot), "end"), false);
});

test("insertion preserves freeform positions and skips occupied rows", () => {
  const a = { ...newShot(), canvasX: 0, canvasY: 328 };
  const b = { ...newShot(), canvasX: 100, canvasY: 656 };
  const item = newShot();
  const appended = insertShot([a], 1, item);
  assert.equal(appended[1].canvasY, 656);
  const between = insertShot([a, b], 1, item);
  assert.deepEqual(between.map(shot => shot.id), [a.id, item.id, b.id]);
  assert.deepEqual(layoutShots(between).map(({ x, y }) => [x, y]), [[0, 328], [0, 984], [100, 656]]);
  assert.equal(item.canvasY, undefined);
});
