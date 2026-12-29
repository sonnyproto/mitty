import { strict as assert } from "node:assert";
import test from "node:test";
import { clipsInBox, laneFitter } from "../src/lanes.ts";
import { snapShift } from "../src/sourceDrag.ts";

const clip = (track, startSec, end, extra) => ({ track, startSec, durationSec: end - startSec, ...extra });
const fixed = [clip("v1", 0, 4), clip("v1", 4, 7), clip("v1", 9, 12), clip("a2", 0, 100)];

// The same cases as mitty-timeline/src/lanes.rs.
test("a drag lands in the nearest place with room", () => {
  const start = (to, moving) => moving[0].startSec + laneFitter(moving, fixed)(to - moving[0].startSec);
  const short = [clip("v1", 20, 22)];
  assert.equal(start(30, short), 30);
  assert.equal(start(11.5, short), 12);
  assert.equal(start(7.4, short), 7);
  assert.equal(start(6, short), 7);
  assert.equal(start(1, short), 7);
  assert.equal(start(8.9, [clip("v1", 20, 23)]), 12);
  assert.equal(start(5, [clip("a1", 20, 23)]), 5);
  assert.equal(laneFitter(short, [])(-50), -20);
  assert.equal(laneFitter([], fixed)(3), 3);
});

test("several clips keep their distance", () => {
  const pair = [clip("v1", 20, 22), clip("a1", 19.5, 22)];
  assert.equal(laneFitter(pair, [clip("v1", 0, 4), clip("a1", 0, 4)])(-17), -15.5);
  const spread = [clip("v1", 20, 21), clip("v1", 23, 24)];
  assert.equal(laneFitter(spread, [clip("v1", 1.5, 2.5)])(-20), -20);
  assert.equal(laneFitter(spread, [clip("v1", 1.5, 2.5)])(-19), -19.5);
});

test("a shot fits back into the exact gap it left", () => {
  const shot = [clip("v1", 29.971501, 29.971501 + 2.083334)];
  const shift = laneFitter(shot, [clip("v1", 0, 10.875), clip("v1", 12.958334, 15.042)])(11 - 29.971501);
  assert.ok(Math.abs(29.971501 + shift - 10.875) < 2e-6);
});

test("random rows never overlap, and free positions are left alone", () => {
  let seed = 7;
  const random = max => (seed = seed * 16807 % 2147483647) / 2147483647 * max;
  for (let round = 0; round < 400; round++) {
    const row = [];
    for (let at = random(2); row.length < 8; at += random(3)) {
      const track = random(1) < 0.6 ? "v1" : "a1";
      row.push(clip(track, at, at + 0.2 + random(3)));
      at = row.at(-1).startSec + row.at(-1).durationSec;
    }
    const picked = Math.floor(random(row.length));
    const moving = row.filter((_, i) => i === picked || random(1) < 0.3);
    const rest = row.filter(c => !moving.includes(c));
    const wanted = random(40) - 20;
    const shift = laneFitter(moving, rest)(wanted);
    const clash = by => moving.some(m => rest.some(r => m.track === r.track
      && m.startSec + by < r.startSec + r.durationSec - 1e-5 && m.startSec + m.durationSec + by > r.startSec + 1e-5));
    assert.ok(!clash(shift), `round ${round}`);
    if (moving.every(m => m.startSec + wanted >= 0) && !clash(wanted)) assert.ok(Math.abs(shift - wanted) < 1e-4);
  }
});

test("either end of the selection snaps to an edge within reach", () => {
  const moving = [clip("v1", 2, 5)];
  assert.equal(snapShift(4.95, moving, [10], 100), 5);
  assert.equal(snapShift(4.8, moving, [10], 100), 4.8);
  assert.equal(snapShift(1.04, moving, [3, 9], 100), 1);
  assert.equal(snapShift(4.95, moving, [10], 1000), 4.95);
});

test("a box picks a linked pair once, in timeline order", () => {
  const pair = (id, at) => [clip("v1", at, at + 1, { id: `v${id}`, linkId: id }), clip("a1", at, at + 1, { id: `a${id}`, linkId: id })];
  assert.deepEqual(clipsInBox([...pair(2, 5), clip("a2", 3, 4, { id: "voice" }), ...pair(1, 0)]), ["v1", "voice", "v2"]);
});
