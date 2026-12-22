import { strict as assert } from "node:assert";
import test from "node:test";
import { episodeDrop } from "../src/episodeBlocks.ts";

// Include an empty act between two ordinary sections so an index in the
// visible lane differs from the index used to save the order.
const sections = [
  { act: "Opening", startSec: 0, durationSec: 4 },
  { act: "Empty", startSec: 4, durationSec: 0 },
  { act: "桥段", startSec: 4, durationSec: 1 },
  { act: "Voice", startSec: 5, durationSec: 6 },
];
const names = sections.map(s => s.act);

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
