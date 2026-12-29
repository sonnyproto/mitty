import { strict as assert } from "node:assert";
import test from "node:test";
import { ActOrderQueue, CutProjection } from "../src/workspace/cutSync.ts";

test("episode order shortcuts use the preceding save and leave stale row positions alone", async () => {
  const queue = new ActOrderQueue();
  const ep = { id: "a", implicitRoot: false, acts: ["first", "empty", "last"] };
  const moved = ["last", "first", "empty"];
  const edits = [];
  const save = async (base, change) => {
    edits.push([base.acts, change]);
    return { episodes: [{ ...ep, id: "other" }, { ...ep, acts: change === "undo" ? ep.acts : moved }] };
  };
  await Promise.all([
    queue.submit(ep, moved, save),
    queue.submit(ep, ["empty", "first", "last"], save),
    queue.submit(ep, "undo", save),
    queue.submit(ep, "redo", save),
  ]);
  assert.deepEqual(edits, [[ep.acts, moved], [moved, "undo"], [ep.acts, "redo"]]);
  assert.equal(queue.pending, undefined);
});

test("a failed or obsolete episode order never applies a queued history step to another target", async () => {
  const queue = new ActOrderQueue();
  const ep = { id: "a", implicitRoot: false, acts: ["one", "two"] };
  const moved = ["two", "one"];
  const unexpected = () => assert.fail("unexpected step");
  await Promise.all([
    assert.rejects(queue.submit(ep, moved, async () => { throw new Error("conflict"); }), /conflict/),
    queue.submit(ep, "undo", unexpected),
  ]);
  for (const next of [{ ...ep, id: "b" }, { ...ep, implicitRoot: true }]) {
    await Promise.all([
      queue.submit(ep, moved, async () => ({ episodes: [{ ...ep, acts: moved }] })),
      queue.submit(next, "undo", unexpected),
    ]);
  }
  await Promise.all([queue.submit(ep, moved, async () => undefined), queue.submit(ep, "undo", unexpected)]);
  assert.equal(queue.pending, undefined);
});

function initial() {
  const clips = ["first", "second", "third"].map((id, i) => ({
    id, startSec: i, durationSec: 1, inSec: 0, track: "v1",
  }));
  return {
    snapshot: "a", revision: "file-A", canUndo: false, canRedo: false, nativePlan: "old",
    nativeAudioOnly: true,
    cut: { version: 1, clips }, layers: { first: [{}] }, highlights: {},
    playback: { durationSec: 3, v1: clips.map((_, i) => [i, i + 1, i]), a1: [], a2: [] },
    subtitles: { style: {}, cues: clips.map(c => ({ id: c.id, text: "take", startSec: c.startSec })) },
  };
}

function patch(changes) {
  return {
    base: "a", snapshot: "b", revision: "file-B", canUndo: true, canRedo: false,
    clipCount: 3, clips: [], durationSec: 3, spans: {}, envelopes: [], cues: [], ...changes,
  };
}

const active = () => true;
const noRead = () => assert.fail("unexpected full reload");

async function open() {
  const session = new CutProjection();
  const first = await session.receive(async cursor => {
    assert.equal(cursor, undefined);
    return initial();
  }, noRead, active);
  return { first, session };
}

test("a move across shots splices Rust spans and sidecars without rebuilding other items", async () => {
  const { session, first } = await open();
  const clip = { ...first.cut.clips[0], startSec: 8 };
  const cue = { ...first.subtitles.cues[0], startSec: 8 };
  const update = patch({
    clips: [[0, clip]], durationSec: 9,
    spans: { v1: [[0, 1, []], [3, 0, [[8, 9, 0]]]] },
    cues: [[0, 1, []], [3, 0, [cue]]],
  });
  const next = await session.receive(async () => update, noRead, active);
  assert.equal(next.cut.clips[0], clip);
  assert.equal(next.clipIndex.byId.get(clip.id), clip);
  assert.equal(next.clipIndex.v1.at(8)[0], clip);
  assert.equal(first.clipIndex.v1.at(0)[0], first.cut.clips[0]);
  assert.equal(next.clipIndex.a1, first.clipIndex.a1);
  assert.equal(next.clipIndex.a2, first.clipIndex.a2);
  assert.equal(next.cut.clips[1], first.cut.clips[1]);
  assert.equal(next.playback.durationSec, 9);
  assert.deepEqual(next.playback.v1, [[1, 2, 1], [2, 3, 2], [8, 9, 0]]);
  assert.equal(next.playback.v1[0], first.playback.v1[1]);
  assert.equal(next.playback.a1, first.playback.a1);
  assert.equal(next.layers, first.layers);
  assert.equal(next.subtitles.cues[0], first.subtitles.cues[1]);
  assert.equal(next.subtitles.cues[2], cue);
  assert.equal(next.cut.subtitles, undefined);
  assert.equal(next.nativePlan, undefined);
  assert.equal(next.nativeAudioOnly, undefined);
  assert.deepEqual(first.cut, initial().cut);
  assert.equal(await session.receive(async () => ({ unchanged: "b" }), noRead, active), next);
});

test("queued undo uses the acknowledged revision and clears only the edited fade", async () => {
  const { session, first } = await open();
  const original = first.cut.clips[1];
  const fade = { ...original, fadeOutSec: 1 };
  const sent = [];
  const send = update => session.receive(async cursor => {
    sent.push(cursor);
    return update;
  }, noRead, active);
  const write = send(patch({
    clips: [[1, fade]], envelopes: [["second", [[0, 1], [1, 0]]]], nativePlan: "new",
  }));
  const undo = write.then(() => send(patch({
    base: "b", snapshot: "c", revision: "file-A", canRedo: true, canUndo: false,
    clips: [[1, original]], envelopes: [["second", null]],
  })));
  const saved = await write;
  assert.equal(saved.nativePlan, "new");
  assert.equal(saved.clipIndex.v1.get("second"), fade);
  assert.equal(saved.clipIndex.a1, first.clipIndex.a1);
  assert.deepEqual(saved.playback.envelopes.second, [[0, 1], [1, 0]]);
  assert.equal(saved.playback.v1, first.playback.v1);
  assert.equal(saved.subtitles, first.subtitles);
  const restored = await undo;
  assert.equal(restored.playback.envelopes, undefined);
  assert.equal(restored.clipIndex.v1.get("second"), original);
  assert.equal(restored.canRedo, true);
  assert.equal(restored.canUndo, false);
  assert.deepEqual(sent, [{ snapshot: "a", revision: "file-A" }, { snapshot: "b", revision: "file-B" }]);
  const history = await send(patch({
    base: "c", snapshot: "d", revision: "file-A", canUndo: false, canRedo: false,
  }));
  assert.equal(history.canRedo, false);
  assert.equal(history.cut, restored.cut);
  assert.equal(history.clipIndex, restored.clipIndex);
  assert.equal(history.playback, restored.playback);
});

test("missing bases and inconsistent coordinates trigger one full read without replaying writes", async () => {
  for (const invalid of [
    { unchanged: "lost" },
    patch({ base: "other" }),
    patch({ clipCount: 2 }),
    patch({ clips: [[1, { id: "other" }]] }),
    patch({ spans: { v1: [[4, 0, []]] } }),
    patch({ cues: [[1, 1, []], [0, 0, []]] }),
  ]) {
    const { session, first } = await open();
    const full = { ...initial(), snapshot: "recovered" };
    let writes = 0, reads = 0;
    const next = await session.receive(async () => { writes++; return invalid; },
      async () => { reads++; return full; }, active);
    assert.equal(next.cut, full.cut);
    assert.equal(writes, 1);
    assert.equal(reads, 1);
    assert.deepEqual(first.cut, initial().cut);
  }
});

test("late responses cannot replace another edit or a reopened scope", async () => {
  const { session } = await open();
  const pending = Promise.withResolvers();
  const stale = session.receive(() => pending.promise, noRead, active);
  const saved = await session.receive(async () => patch({}), noRead, active);
  pending.resolve(initial());
  assert.equal(await stale, undefined);
  assert.equal(await session.receive(async () => ({ unchanged: "b" }), noRead, active), saved);

  let current = true;
  const recovering = session.receive(async () => patch({}), async () => {
    current = false;
    return initial();
  }, () => current);
  assert.equal(await recovering, undefined);
  const reopened = new CutProjection();
  const next = await reopened.receive(async () => patch({}), async () => initial(), active);
  assert.equal(next.snapshot, "a");
});
