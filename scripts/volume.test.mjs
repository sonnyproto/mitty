import { strict as assert } from "node:assert";
import test from "node:test";
import { clipLevel, lineHeight, LOUDEST_DB, SILENT_DB, volumeAt, volumeLabel } from "../src/volume.ts";

const ROOM = 40;

test("levels match the engine", () => {
  assert.equal(clipLevel({}), 1);
  assert.equal(clipLevel({ volumeDb: SILENT_DB }), 0);
  assert.equal(clipLevel({ volumeDb: 6, muted: true }), 0);
  assert.ok(Math.abs(clipLevel({ volumeDb: -6 }) - 0.501) < 0.001);
  assert.ok(Math.abs(clipLevel({ volumeDb: LOUDEST_DB }) - 3.981) < 0.001);
});

test("labels read as decibels", () => {
  assert.deepEqual([0, -0.04, -6, 3.5, SILENT_DB].map(volumeLabel), ["0.0 dB", "0.0 dB", "−6.0 dB", "+3.5 dB", "−∞ dB"]);
});

test("the line runs from silence to +12 dB with the original halfway", () => {
  assert.equal(lineHeight(SILENT_DB), 0);
  assert.equal(lineHeight(0), 0.5);
  assert.ok(lineHeight(LOUDEST_DB) > 0.99 && lineHeight(LOUDEST_DB) <= 1);
  for (let db = SILENT_DB; db < LOUDEST_DB; db += 0.5) assert.ok(lineHeight(db + 0.5) > lineHeight(db));
});

test("a drag stays in range, stops at the original and is finer with Shift", () => {
  assert.equal(volumeAt(3, ROOM), LOUDEST_DB);
  assert.equal(volumeAt(-3, ROOM), SILENT_DB);
  assert.equal(volumeAt(0.5 + 2 / ROOM, ROOM), 0);
  assert.equal(volumeAt(0.5 + 3 / ROOM, ROOM), 2.5);
  assert.equal(volumeAt(0.5 + 0.4 / ROOM, ROOM, true), 0.3);
  assert.ok(!Object.is(volumeAt(0.5, ROOM, true), -0));
  for (let height = -0.1; height <= 1.1; height += 0.01) {
    const db = volumeAt(height, ROOM);
    assert.ok(db >= SILENT_DB && db <= LOUDEST_DB && Number.isInteger(db * 2), `${height}: ${db}`);
    // Picking the line up again starts where it was left.
    if (db > -40) assert.equal(volumeAt(lineHeight(db), 400, true), db);
  }
});
