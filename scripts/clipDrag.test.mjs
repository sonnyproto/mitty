import { strict as assert } from "node:assert";
import test from "node:test";
import { clipDragPreview, dragSnapshot, prepareTrim } from "../src/clipDrag.ts";

const video = { id: "v", track: "v1", linkId: "pair", assetId: "shot", assetRelPath: "take.mp4",
  startSec: 0, inSec: 0, durationSec: 3, fadeInSec: 1, fadeOutSec: 0.5, composition: { layers: [] }, extra: "kept" };
const audio = { ...video, track: "a1", id: "a", assetId: "missing" };
const other = { ...video, track: "a2", id: "b", linkId: undefined, assetId: "voice" };
const cut = { version: 1, clips: [video, audio, other], subtitles: { cues: [] } };
const move = to => ({ op: "move", clip: "v", solo: false, to });

test("drag snapshot sends only candidate clips and known durations", () => {
  const assets = new Map([["shot", { durationMs: 5200, waveform: [1, 2] }], ["voice", { durationMs: 3000 }]]);
  const snapshot = dragSnapshot([video, audio], new Set(["v", "a"]), assets);
  assert.deepEqual(snapshot.clips.map(c => c.id), ["v", "a"]);
  assert.deepEqual(Object.entries(snapshot.durationsMs), [["shot", 5200]]);
  assert.doesNotMatch(JSON.stringify(snapshot), /composition|extra|waveform|subtitles/);
  assert.deepEqual(dragSnapshot([other], new Set(["b"]), assets).clips.map(c => c.id), ["b"]);
  // A neighbour only stops the trim. Its own length is never looked up.
  const beside = dragSnapshot([other, audio], new Set(["b"]), assets);
  assert.deepEqual([beside.clips.length, [...beside.unresolved]], [2, []]);
});

function gesture(t) {
  const frames = new Map();
  let id = 0;
  globalThis.requestAnimationFrame = cb => { frames.set(++id, cb); return id; };
  globalThis.cancelAnimationFrame = key => frames.delete(key);
  t.after(() => {
    delete globalThis.requestAnimationFrame;
    delete globalThis.cancelAnimationFrame;
  });
  const nextFrame = () => {
    assert.equal(frames.size, 1);
    const [[key, run]] = frames;
    frames.delete(key);
    return run();
  };
  const requests = [];
  const rendered = [];
  const curves = [];
  const drag = clipDragPreview(cut, edit => new Promise(resolve => {
    requests.push({ edit, resolve });
  }), (value, envelopes) => { rendered.push(value); curves.push(envelopes); });
  return { drag, nextFrame, frames, requests, rendered, curves };
}

test("a slow reply paints during a continuous drag, then only the latest position is sent", async t => {
  const { drag, nextFrame, frames, requests, rendered } = gesture(t);
  drag.update(move(1));
  drag.update(move(2));
  const first = nextFrame();
  assert.deepEqual(requests.map(r => r.edit), [move(2)]);
  for (let n = 3; n < 100; n++) drag.update(move(n));
  assert.equal(frames.size, 0);
  requests[0].resolve({ clips: [{ ...video, startSec: 2 }], envelopes: {} });
  await first;
  assert.equal(rendered[0].clips[0].startSec, 2);
  const last = nextFrame();
  assert.deepEqual(requests.map(r => r.edit), [move(2), move(99)]);
  requests[1].resolve({ clips: [{ ...video, startSec: 99 }], envelopes: {} });
  await last;
  assert.equal(rendered.at(-1).clips[0].startSec, 99);
  assert.equal(video.startSec, 0);
  assert.equal(frames.size, 0);
});

test("zero fades omitted by Rust clear the old fade without losing layers or other clips", async t => {
  const { drag, nextFrame, requests, rendered, curves } = gesture(t);
  drag.update({ op: "trim", edge: "right", clip: "v", solo: true, delta: -2 });
  const frame = nextFrame();
  const envelopes = { v: [[0, 0], [1, 1]] };
  requests[0].resolve({ clips: [{ id: "v", startSec: 0, inSec: 0, durationSec: 1, fadeInSec: 1 }], envelopes });
  await frame;
  const [preview] = rendered;
  assert.equal(curves[0], envelopes);
  assert.ok(!("envelopes" in preview));
  assert.equal(preview.clips[0].fadeOutSec, undefined);
  assert.equal(video.fadeOutSec, 0.5);
  assert.equal(preview.clips[0].composition, video.composition);
  assert.equal(preview.clips[0].extra, "kept");
  assert.equal(preview.clips[1], audio);
  assert.equal(preview.subtitles, cut.subtitles);
});

test("closing a gesture cancels scheduled work and invalidates late replies", async t => {
  const { drag, nextFrame, frames, requests, rendered } = gesture(t);
  drag.update(move(1));
  const first = nextFrame();
  drag.update(move(2));
  drag.close();
  requests[0].resolve({ clips: [{ ...video, startSec: 1 }], envelopes: {} });
  await first;
  assert.equal(frames.size, 0);
  assert.deepEqual(rendered, []);
  const next = gesture(t);
  next.drag.update(move(3));
  next.drag.close();
  assert.equal(next.frames.size, 0);
  assert.deepEqual(next.requests, []);
});

test("only a real right trim resolves missing linked sources, once per gesture", async () => {
  const assets = new Map([["shot", { durationMs: 5200 }], ["missing", { durationMs: null }]]);
  const snapshot = dragSnapshot([video, audio], new Set(["v", "a"]), assets);
  const trim = { op: "trim", edge: "right", clip: "v", solo: false, delta: 2 };
  let requests = 0;
  const resolve = async () => { requests++; return { missing: 3300 }; };
  assert.equal(prepareTrim(snapshot, move(4), resolve), undefined);
  assert.equal(prepareTrim(snapshot, { ...trim, edge: "left" }, resolve), undefined);
  assert.equal(prepareTrim(snapshot, { ...trim, solo: true }, resolve), undefined);
  assert.equal(requests, 0);
  const first = prepareTrim(snapshot, trim, resolve);
  assert.equal(prepareTrim(snapshot, trim, resolve), first);
  await first;
  assert.deepEqual({ ...snapshot.durationsMs }, { shot: 5200, missing: 3300 });
  assert.equal(prepareTrim(snapshot, trim, resolve), undefined);
  assert.equal(requests, 1);
  assets.set("missing", { durationMs: 0 });
  await prepareTrim(dragSnapshot([video, audio], new Set(["v", "a"]), assets), { ...trim, clip: "a", solo: true }, resolve);
  assert.equal(requests, 2);
  const stale = dragSnapshot([video, audio], new Set(["v", "a"]), assets);
  await assert.rejects(prepareTrim(stale, trim, async () => ({})), /source changed/);
  await assert.rejects(prepareTrim(stale, trim, resolve), /source changed/);
  assert.equal(requests, 2);
  assets.set("missing", { durationMs: null, mediaKind: "image" });
  assert.equal(prepareTrim(dragSnapshot([video, audio], new Set(["v", "a"]), assets), trim, resolve), undefined);
});
