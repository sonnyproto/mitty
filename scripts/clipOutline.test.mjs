import assert from "node:assert/strict";
import { test } from "node:test";
import { ClipTree, clipPlacement, orderTarget, clipSource, nestedClip } from "../src/clipOutline.ts";
import { extraVoices, programClip } from "../src/cutPlayback.ts";
import { folderLabel, nextFolder, sectionOrder } from "../src/storyTree.ts";

const ep = { id: "ep-01", implicitRoot: true, acts: ["film", "a", "b", "c", "new"] };
const row = (name, children = [], topLevel = false) => ({ name, children, topLevel, durationSec: 1, clipCount: 1 });
const outline = {
  episode: "ep-01", original: false,
  clips: [row("film", ["a", "b"], true), row("a"), row("b", ["c"]), row("c"), row("gone", ["a"], true)],
};

test("the outline nests clips and shows ones it has not read yet", () => {
  const tree = new ClipTree(ep, outline);
  assert.deepEqual(tree.top, ["film", "new"]);
  assert.deepEqual(tree.children("film"), ["a", "b"]);
  assert.deepEqual(tree.children("new"), []);
  assert.deepEqual(tree.parents("a"), ["film"]);
  // Another episode's outline must never hide this episode's clips.
  assert.deepEqual(new ClipTree(ep, { ...outline, episode: "ep-02" }).top, ep.acts);
  assert.deepEqual(new ClipTree(ep, null).top, ep.acts);
});

test("Archive partitions only top-level clips in episode order and preserves nested sources", () => {
  const clips = [
    { ...row("c", [], true), archived: true },
    { ...row("b", ["a"], true), archived: false },
    { ...row("a"), archived: true },
    { ...row("film", ["a"], true), archived: true },
    { ...row("gone", [], true), archived: true },
  ];
  const tree = new ClipTree(ep, { ...outline, clips });
  assert.deepEqual(tree.top, ["film", "b", "c", "new"]);
  assert.deepEqual(tree.visible, ["b", "new"]);
  assert.deepEqual(tree.archived, ["film", "c"]);
  assert.deepEqual(tree.children("film"), ["a"]);
  assert.deepEqual(tree.children("b"), ["a"]);
  assert.deepEqual(tree.sources("new"), ["film", "a", "b", "c"]);
  assert.deepEqual(tree.sources("a"), ["c", "new"]);

  const restored = new ClipTree(ep, { ...outline, clips: clips.map(clip =>
    clip.name === "film" ? { ...clip, archived: false } : clip) });
  assert.deepEqual(restored.visible, ["film", "b", "new"]);
  assert.deepEqual(restored.archived, ["c"]);
  assert.deepEqual(restored.top, tree.top);
});

test("missing, older and other episodes' outlines keep unmarked clips visible", () => {
  const other = { ...outline, episode: "ep-02", clips: outline.clips.map(clip => ({ ...clip, archived: true })) };
  for (const snapshot of [null, outline, other]) {
    const tree = new ClipTree(ep, snapshot);
    assert.deepEqual(tree.visible, snapshot === outline ? ["film", "new"] : ep.acts);
    assert.deepEqual(tree.archived, []);
  }
});

test("a timeline never offers a clip that already plays it", () => {
  const tree = new ClipTree(ep, outline);
  assert.deepEqual(tree.sources("film"), ["a", "b", "c", "new"]);
  assert.deepEqual(tree.sources("c"), ["a", "new"]);
  assert.deepEqual(tree.sources("a"), ["b", "c", "new"]);
  const loop = new ClipTree(ep, { ...outline, clips: [row("a", ["b"], true), row("b", ["a"])] });
  assert.deepEqual(loop.sources("a"), ["film", "c", "new"]);
});

test("only a clip's own timeline counts as a nested source", () => {
  assert.equal(nestedClip(clipSource(ep, "开场")), "开场");
  assert.equal(nestedClip(clipSource({ ...ep, implicitRoot: false }, "a")), "a");
  for (const path of ["acts/a/take.mp4", "acts/a/b/cut.yaml", "episodes/ep-01/cut.yaml", "acts/cut.yaml"]) {
    assert.equal(nestedClip(path), null, path);
  }
});

test("older act folders and new clip folders share one series of names", () => {
  assert.equal(folderLabel("act", "act-02"), "Clip 02");
  assert.equal(folderLabel("act", "clip-02"), "Clip 02");
  assert.equal(folderLabel("act", "Opening"), "Opening");
  assert.equal(nextFolder("act", ["act-01", "act-02"]), "clip-03");
  assert.equal(nextFolder("act", ["act-01", "act-03"]), "clip-04");
});

test("clip order lists only clips with a place of their own", () => {
  const sections = ["film", "new"].map(act => ({ act }));
  assert.deepEqual(sectionOrder(ep, sections), ["film", "new"]);
  assert.deepEqual(sectionOrder(ep, []), ep.acts);
});

const media = (id, startSec, durationSec, inSec = 0) => ({ id, track: "v1", startSec, inSec, durationSec });
const program = {
  clips: [media("one", 2, 3, 1), media("two", 5, 1), media("reply", 2, 4)], problems: [],
  playback: { durationSec: 6, v1: [[2, 5, 0], [5, 6, 1]], a1: [], a2: [], voices: { a3: [[2, 6, 2]] } },
};

test("a dragged block keeps showing the picture it contains", () => {
  assert.equal(programClip(program, "v1", 1.9), null);
  assert.equal(programClip(program, "v1", 2).id, "one");
  assert.equal(programClip(program, "v1", 5).id, "two");
  const saved = { startSec: 2, inSec: 0, durationSec: 4 };
  // Moved ten seconds later: the same frame, on the moved clock.
  const moved = programClip(program, "v1", 13, { saved, shown: { ...saved, startSec: 12 } });
  assert.deepEqual([moved.id, moved.startSec, moved.inSec], ["one", 12, 1]);
  // Trimmed on the left: the media under the playhead does not slip.
  const trimmed = programClip(program, "v1", 4, { saved, shown: { startSec: 3, inSec: 1, durationSec: 3 } });
  assert.deepEqual([trimmed.id, trimmed.startSec], ["one", 2]);
  assert.equal(programClip(program, "v1", 13, { saved, shown: { ...saved, startSec: 2, durationSec: 20 } }), null);
});

test("voices beyond A2 follow their own spans", () => {
  assert.deepEqual(extraVoices(program, 3).map(v => [v.track, v.clip?.id]), [["a3", "reply"]]);
  assert.equal(extraVoices(program, 1)[0].clip, null);
  assert.deepEqual(extraVoices(undefined, 1), []);
});

test("clip headers distinguish the two edges from the middle", () => {
  assert.deepEqual([0, .2, .25, .5, .75, .8, 1].map(clipPlacement),
    ["before", "before", "inside", "inside", "inside", "after", "after"]);
});

test("sidebar insertion uses the intended side in either direction and ignores adjacent no-ops", () => {
  const names = ["a", "b", "c", "d"];
  assert.equal(orderTarget(names, "a", "d", false), "c");
  assert.equal(orderTarget(names, "a", "d", true), "d");
  assert.equal(orderTarget(names, "d", "a", false), "a");
  assert.equal(orderTarget(names, "d", "a", true), "b");
  assert.equal(orderTarget(names, "a", "b", false), undefined);
  assert.equal(orderTarget(names, "a", "a", false), undefined);
  assert.equal(orderTarget(names, "b", "a", true), undefined);
  assert.equal(orderTarget(names, "a", "gone", true), undefined);
});
