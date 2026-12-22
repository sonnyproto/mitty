import { strict as assert } from "node:assert";
import test from "node:test";
import { episodeBlocks, episodeDrop } from "../src/episodeBlocks.ts";

// Include an empty act between two ordinary sections so an index in the
// visible lane differs from the index used to save the order.
const sections = [
  { act: "Opening", startSec: 0, durationSec: 4 },
  { act: "Empty", startSec: 4, durationSec: 0 },
  { act: "桥段", startSec: 4, durationSec: 1 },
  { act: "Voice", startSec: 5, durationSec: 6 },
];
const names = sections.map(s => s.act);
const clips = [
  { track: "v1", startSec: 2, durationSec: 1, assetId: "second" },
  { track: "v1", startSec: 0.5, durationSec: 2, assetId: "first", inSec: 1.2, fadeInSec: 0.2, linkId: "base" },
  { track: "a1", startSec: 0.2, durationSec: 2, assetId: "first", inSec: 0.9, linkId: "base" },
  { track: "a2", startSec: 1, durationSec: 3, assetId: "tail" },
  { track: "v1", startSec: 4, durationSec: 1, assetId: "bridge" },
  { track: "a2", startSec: 5.7, durationSec: 5.3, assetId: "voice" },
];
const cues = [{ startSec: 0.25, endSec: 3.9 }, { startSec: 4, endSec: 5 }];

test("one act block groups its tracks, cues, J-cut, gaps and audio tail without editing clips", () => {
  const original = structuredClone({ sections, clips, cues });
  const blocks = episodeBlocks(sections, clips, cues);
  assert.deepEqual(blocks, [
    { ...sections[0], index: 0, clipCount: 4, cueCount: 1, firstVideoId: "first" },
    { ...sections[1], index: 1, clipCount: 0, cueCount: 0 },
    { ...sections[2], index: 2, clipCount: 1, cueCount: 1, firstVideoId: "bridge" },
    { ...sections[3], index: 3, clipCount: 1, cueCount: 0 },
  ]);
  assert.deepEqual({ sections, clips, cues }, original);
  assert.deepEqual(episodeBlocks([], clips, cues), []);
});

test("drop uses the old ruler for the indicator and the new list index to save both directions", () => {
  const reorder = (name, at, timeSec) => {
    const drop = episodeDrop(names, sections, name, at);
    assert.equal(drop?.timeSec, timeSec);
    const next = names.slice();
    next.splice(drop.index, 0, ...next.splice(names.indexOf(name), 1));
    return next;
  };
  assert.deepEqual(reorder("Opening", 4.6, 5), ["Empty", "桥段", "Opening", "Voice"]);
  assert.deepEqual(reorder("Opening", 30, 11), ["Empty", "桥段", "Voice", "Opening"]);
  assert.deepEqual(reorder("Voice", 4.1, 4), ["Opening", "Empty", "Voice", "桥段"]);
  assert.deepEqual(reorder("Voice", -1, 0), ["Voice", "Opening", "Empty", "桥段"]);
  assert.deepEqual(reorder("桥段", 8, 11), ["Opening", "Empty", "Voice", "桥段"]);
  assert.deepEqual(reorder("桥段", 2, 0), ["桥段", "Opening", "Empty", "Voice"]);
  assert.deepEqual(names, sections.map(s => s.act));
});

test("empty sections, stale assembly, jitter and moves within a block never reorder", () => {
  for (const [name, at] of [
    ["Empty", 10], ["missing", 0], ["Voice", 5.5], ["Voice", 20], ["Opening", 4.2],
    ["桥段", 3.99], ["桥段", 7.99], ["Opening", Number.NaN],
  ]) assert.equal(episodeDrop(names, sections, name, at), null);
  assert.equal(episodeDrop([...names].reverse(), sections, "Opening", 9), null);
  assert.equal(episodeDrop(names, [], "Voice", 0), null);
});
