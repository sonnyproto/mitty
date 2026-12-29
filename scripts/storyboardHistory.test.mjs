import { strict as assert } from "node:assert";
import test from "node:test";
import { insertShot, layoutShots, preserveLayout, removeShot } from "../src/storyboard/geometry.ts";
import { moveShot, newShot } from "../src/storyboard/sequence.ts";
import { removeShotShortcut } from "../src/storyboard/shortcuts.ts";
import { ProjectStoryboards, StoryboardSession } from "../src/workspace/storyboardSession.ts";

function fixture(shots) {
  let disk = { revision: "r1", shots };
  const writes = [];
  let changes = 0;
  const project = new ProjectStoryboards({
    getStoryboard: async () => structuredClone(disk),
    saveStoryboard: async (_episode, _act, revision, shots, historyRestore = false) => {
      if (revision !== disk.revision) throw new Error("revision conflict");
      writes.push({ revision, historyRestore });
      disk = { revision: "r" + (writes.length + 1), shots: structuredClone(shots) };
      return disk;
    },
  });
  const session = project.forAct("ep-01", "act-01");
  return { project, session, writes, disk: () => disk, external: shots => { disk = { revision: "external" + ++changes, shots }; } };
}

const shots = session => session.snapshot().view.shots;
const marked = () => ({
  ...newShot("start.png"), endImagePath: "end.png", scene: "INT", title: "A", notes: "Continuity",
  durationMs: 7001, action: "Wait", camera: "Wide", sound: "Rain", dialogue: "Hello",
  canvasX: 21, canvasY: -92, extra: { custom: [3] },
  marks: [{ frame: "end", tool: "arrow", width: 4, color: "#00ff11", points: [[0.6, 0.1], [0.1, 0.3]] }],
});

function remove(session, index) {
  const next = removeShot(shots(session), index);
  session.edit(next.shots, next.selectedId);
}

test("undo a saved deletion including the last shot after leaving the board, then redo", async () => {
  const original = marked();
  const { session, project, disk, writes } = fixture([original]);
  await session.refresh();
  session.select(original.id, "end");
  const initial = shots(session);
  remove(session, 0);
  assert.equal(session.selectedId, null);
  assert.ok(session.canUndo);
  await project.release(session);
  assert.deepEqual(disk().shots, []);
  assert.equal(project.forAct("ep-01", "act-01"), session);
  assert.equal(project.forAct("ep-02", "act-01").canUndo, false);
  assert.equal(session.snapshot().view, null, "hide the unverified view until the disk check returns");
  assert.equal(session.canUndo, false, "check the disk revision before accepting input");
  await session.refresh();
  session.undo();
  assert.equal(shots(session), initial);
  assert.equal(session.frame, "end");
  assert.equal(session.selectedId, original.id);
  assert.equal(session.canUndo, false);
  await project.release(session);
  assert.deepEqual(disk().shots, [original]);
  assert.equal(project.forAct("ep-01", "act-01"), session, "retain redo alone");
  await session.refresh();
  session.redo();
  assert.equal(session.selectedId, null);
  assert.ok(await session.flush());
  assert.deepEqual(disk().shots, []);
  assert.deepEqual(writes, [
    { revision: "r1", historyRestore: false },
    { revision: "r2", historyRestore: true },
    { revision: "r3", historyRestore: true },
  ]);
});

test("deletion in a freeform layout restores the selected panel, order and implicit rows", async () => {
  const original = [newShot(), marked(), newShot()];
  const { session } = fixture(original);
  await session.refresh();
  session.select(original[1].id, "end");
  remove(session, 1);
  assert.equal(session.selectedId, original[2].id);
  assert.deepEqual(layoutShots(shots(session))[1], layoutShots(original)[2]);
  session.select(original[0].id);
  session.undo();
  assert.deepEqual(shots(session), original);
  assert.equal(session.selectedId, original[1].id);
  assert.equal(session.frame, "end");
  session.redo();
  assert.equal(session.selectedId, original[2].id);
  assert.equal(session.frame, "start");
  await session.flush();
});

test("an undo and text edit during a deletion save use the acknowledged revision and retain restore intent", async () => {
  const write = Promise.withResolvers();
  const original = marked();
  const saved = [];
  const session = new StoryboardSession("ep", "act", {
    getStoryboard: async () => ({ revision: "start", shots: [original] }),
    saveStoryboard: async (...args) => {
      saved.push(args);
      return saved.length === 1 ? write.promise : { revision: "restored", shots: structuredClone(args[3]) };
    },
  });
  await session.refresh();
  remove(session, 0);
  const pending = session.flush();
  session.undo();
  session.patch(0, { title: "Restored" });
  assert.equal(session.canRedo, false);
  assert.equal(saved.length, 1);
  write.resolve({ revision: "deleted", shots: [] });
  assert.ok(await pending);
  assert.deepEqual(saved, [
    ["ep", "act", "start", []],
    ["ep", "act", "deleted", [{ ...original, title: "Restored" }], true],
  ]);
  assert.equal(session.snapshot().dirty, false);
  assert.equal(shots(session)[0].marks, original.marks);
  session.undo();
  assert.equal(shots(session)[0], original);
  assert.ok(await session.flush());
});

test("a new disk revision clears both stacks and drawing state, while a conflict keeps local work", async () => {
  const { session, external, project, disk } = fixture([marked()]);
  await session.refresh();
  session.draw(shots(session)[0], "end", []);
  session.patch(0, { title: "Edit" });
  session.undo();
  await project.release(session);
  external([newShot()]);
  await session.refresh();
  assert.equal(session.canUndo || session.canRedo, false);
  assert.equal(session.canDraw(shots(session)[0], "end", "undo"), false);
  const initial = shots(session);
  remove(session, 0);
  const remote = [newShot()];
  external(remote);
  assert.equal(await session.flush(), false);
  session.undo();
  assert.deepEqual(shots(session), initial);
  assert.equal(await session.flush(), false);
  assert.deepEqual(disk().shots, remote);
  await session.refresh(true);
  assert.deepEqual(shots(session), remote);
  assert.equal(session.hasHistory, false);
});

test("field typing coalesces until blur or a different field, skips no-ops and branches after undo", async () => {
  const { session } = fixture([newShot()]);
  await session.refresh();
  session.patch(0, { title: "" });
  session.patch(0, { scene: "a" });
  session.patch(0, { scene: "" });
  assert.equal(session.canUndo, false);
  session.patch(0, { title: "A" });
  session.patch(0, { title: "AB" });
  session.endTyping();
  session.patch(0, { title: "ABC" });
  session.patch(0, { durationMs: 2000 });
  session.patch(0, { durationMs: 2500 });
  session.undo();
  assert.equal(shots(session)[0].durationMs, 3000);
  assert.equal(shots(session)[0].title, "ABC");
  session.undo();
  assert.equal(shots(session)[0].title, "AB");
  session.undo();
  assert.equal(shots(session)[0].title, "");
  assert.equal(session.canUndo, false);
  session.redo();
  assert.equal(shots(session)[0].title, "AB");
  session.patch(0, { notes: "New branch" });
  assert.equal(session.canRedo, false);
  await session.flush();
});

test("each insertion, reorder, drag, tidy and image replacement restores an immutable shot list", async () => {
  const { session } = fixture([marked(), newShot()]);
  await session.refresh();
  const initial = shots(session);
  const states = [initial];
  const item = newShot("image.png");
  session.edit(insertShot(initial, 1, item), item.id);
  states.push(shots(session));
  session.edit(moveShot(preserveLayout(shots(session)), 1, 0));
  states.push(shots(session));
  session.patch(0, { canvasX: 80, canvasY: 20 });
  states.push(shots(session));
  session.edit(shots(session).map(shot => ({ ...shot, canvasX: undefined, canvasY: undefined })));
  states.push(shots(session));
  session.select(initial[0].id, "end");
  session.patch(1, { endImagePath: "other.png", marks: [] });
  states.push(shots(session));
  assert.equal(shots(session)[1].marks.length, 0);
  for (const state of states.slice(0, -1).reverse()) {
    session.undo();
    assert.equal(shots(session), state);
  }
  assert.equal(session.canUndo, false);
  assert.equal(session.selectedId, initial[0].id);
  for (const state of states.slice(1)) {
    session.redo();
    assert.equal(shots(session), state);
  }
  assert.equal(session.canRedo, false);
  await session.flush();
});

test("drawing buttons edit one frame and never preempt a structural step or double-undo a stroke", async () => {
  const { session } = fixture([marked(), newShot()]);
  await session.refresh();
  const first = () => shots(session)[0];
  const start = { ...first().marks[0], frame: "start" };
  const end = first().marks[0];
  session.draw(first(), "start", [start]);
  session.draw(first(), "start", "undo");
  assert.deepEqual(first().marks, [end]);
  assert.equal(session.canUndo, false);
  assert.ok(session.canDraw(first(), "start", "redo"));
  session.draw(first(), "start", "redo");
  assert.equal(session.canRedo, false);
  session.select(shots(session)[1].id);
  remove(session, 1);
  assert.ok(session.canDraw(first(), "start", "undo"));
  session.undo();
  assert.equal(shots(session).length, 2);
  assert.deepEqual(first().marks, [end, start]);
  session.select(first().id, "end");
  session.draw(first(), "end", []);
  session.select(first().id);
  session.draw(first(), "start", "undo");
  assert.deepEqual(first().marks, []);
  session.undo();
  assert.deepEqual(first().marks, [start]);
  session.undo();
  assert.deepEqual(first().marks, [end, start]);
  session.patch(0, { imagePath: "replacement.png", marks: [end] });
  assert.equal(session.canDraw(first(), "start", "undo"), false);
  session.undo();
  assert.equal(session.canDraw(first(), "start", "undo"), true);
  await session.flush();
});

test("each act retains at most 100 committed steps", async () => {
  const { session } = fixture([newShot()]);
  await session.refresh();
  for (let n = 1; n <= 102; n++) session.patch(0, { canvasX: n, canvasY: n });
  for (let n = 0; n < 100; n++) session.undo();
  assert.equal(shots(session)[0].canvasX, 2);
  assert.equal(session.canUndo, false);
  assert.equal(session.canRedo, true);
  await session.flush();
});

test("a new board branch drops global redo while an unrelated frame retains its drawing controls", async () => {
  const { session } = fixture([marked(), newShot()]);
  await session.refresh();
  const original = shots(session)[0];
  session.draw(original, "end", []);
  session.draw(shots(session)[0], "end", "undo");
  session.select(shots(session)[1].id);
  session.patch(1, { notes: "Keep" });
  assert.equal(session.canRedo, false);
  session.select(original.id, "end");
  assert.equal(session.canDraw(shots(session)[0], "end", "redo"), true);
  session.draw(shots(session)[0], "end", "redo");
  assert.deepEqual(shots(session)[0].marks, []);
  assert.equal(shots(session)[1].notes, "Keep");
  await session.flush();
});

test("Delete and Backspace stay with fields, dialogs, the terminal and other panes", t => {
  globalThis.Element = class { closest(selector) { return this.match && selector.includes(this.match); } };
  globalThis.document = { body: new Element() };
  const workspace = { querySelector: () => null };
  t.after(() => { delete globalThis.document; delete globalThis.Element; });
  const target = new Element();
  const board = { contains: el => el === target };
  for (const key of ["Delete", "Backspace"]) {
    const event = { key, target };
    assert.equal(removeShotShortcut(event, board, workspace), true);
    assert.equal(removeShotShortcut({ key, target: document.body }, board, workspace), true);
    assert.equal(removeShotShortcut({ key, target: new Element() }, board, workspace), false);
    for (const flag of ["altKey", "ctrlKey", "metaKey", "shiftKey", "isComposing", "repeat", "defaultPrevented"]) {
      assert.equal(removeShotShortcut({ ...event, [flag]: true }, board, workspace), false);
    }
    for (const match of ["textarea", "input", "[contenteditable]", ".terminal-panel", "dialog"]) {
      target.match = match;
      assert.equal(removeShotShortcut(event, board, workspace), false);
    }
    target.match = null;
    workspace.querySelector = () => ({});
    assert.equal(removeShotShortcut(event, board, workspace), false);
    workspace.querySelector = () => null;
  }
});
