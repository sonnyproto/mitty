import { strict as assert } from "node:assert";
import test from "node:test";
import { dropEdges, dropsOn, dropTime } from "../src/sourceDrag.ts";

const clips = [
  { track: "v1", startSec: 0, durationSec: 4 },
  { track: "a1", startSec: 0, durationSec: 4 },
  { track: "v1", startSec: 10, durationSec: 2.5 },
];

test("a source follows the pointer away from every edge", () => {
  assert.equal(dropTime(6.2, 1, dropEdges(clips, 20), 100), 6.2);
  assert.equal(dropTime(-3, 1, [], 100), 0);
});

test("either end of a source snaps to clips, the playhead and zero", () => {
  const edges = dropEdges(clips, 7);
  assert.equal(dropTime(4.05, 2, edges, 100), 4, "start against the previous clip");
  assert.equal(dropTime(8.04, 2, edges, 100), 8, "end against the next clip");
  assert.equal(dropTime(7.06, 0.5, edges, 100), 7, "start at the playhead");
  assert.equal(dropTime(0.03, 2, edges, 100), 0);
});

test("the nearest edge wins and the reach stays constant on screen", () => {
  assert.equal(dropTime(1.04, 5, [1, 1.05], 100), 1.05);
  assert.equal(dropTime(4.05, 2, [4], 1000), 4.05, "zooming in allows a finer position");
  assert.equal(dropTime(4.8, 2, [4], 10), 4);
});

test("an end never snaps a source to before the start of the cut", () => {
  assert.equal(dropTime(0.5, 5, [4.5], 10), 0.5);
});

test("repeated edges are kept once", () => {
  assert.deepEqual(dropEdges(clips, 4), [0, 4, 10, 12.5]);
});

test("pictures and clips use V1 and A1, voices use A2", () => {
  const lanes = kind => ["v1", "a1", "a2"].filter(track => dropsOn({ kind }, track));
  assert.deepEqual(lanes("video"), ["v1", "a1"]);
  assert.deepEqual(lanes("clip"), ["v1", "a1"]);
  assert.deepEqual(lanes("audio"), ["a2"]);
});
