import { strict as assert } from "node:assert";
import test from "node:test";
import { fadeGain } from "../src/timeline.ts";
import { rampGain, readLevels, roughLevels, visiblePart, waveColumns } from "../src/waveform.ts";

const byte = amplitude => Math.round(Math.sqrt(amplitude) * 255);
const near = (actual, expected, slack = 0.01) => assert.ok(Math.abs(actual - expected) <= slack, `${actual} is not ${expected}`);

function levels(peaks, rate = 160) {
  const bytes = new Uint8Array(12 + peaks.length * 2);
  const view = new DataView(bytes.buffer);
  bytes.set(new TextEncoder().encode("MTW1"));
  view.setFloat32(4, rate, true);
  view.setUint32(8, peaks.length, true);
  peaks.forEach((peak, i) => bytes.set([byte(peak), byte(peak / 2)], 12 + 2 * i));
  return readLevels(bytes.buffer);
}

test("levels read the engine's bytes and reject anything incomplete", () => {
  const track = levels([0.25, 1, 0]);
  assert.deepEqual([track.rate, track.count, track.full], [160, 3, 1]);
  assert.equal(levels([]).count, 0);
  // Background noise is not stretched to the height of a voice.
  assert.equal(levels([0.001, 0.002]).full, 0.05);
  assert.throws(() => readLevels(new ArrayBuffer(4)));
  assert.throws(() => readLevels(new ArrayBuffer(64)));
  const short = new Uint8Array(13);
  short.set(new TextEncoder().encode("MTW1"));
  new DataView(short.buffer).setFloat32(4, 160, true);
  assert.throws(() => readLevels(short.buffer));
});

test("each half of a split clip draws its own sound and they join at the cut", () => {
  // Rising over ten seconds, so any wrong offset changes the values.
  const track = levels(Array.from({ length: 1600 }, (_, i) => i / 1600));
  const scale = 50, perColumn = 1 / scale;
  const whole = waveColumns(track, 0, perColumn, 500).peak;
  const left = waveColumns(track, 0, perColumn, 200).peak;
  const right = waveColumns(track, 4, perColumn, 300).peak;
  assert.deepEqual([...left, ...right], [...whole]);
  near(left[0], 0);
  near(left[199], 0.4);
  near(right[0], 0.4);
  near(right[299], 1);
  // A trimmed left edge starts later in the same source.
  assert.deepEqual([...waveColumns(track, 6, perColumn, 100).peak], [...whole.slice(300, 400)]);
});

test("zoomed out keeps every transient and zoomed in stays smooth", () => {
  const peaks = new Array(1600).fill(0);
  peaks[777] = 1;
  const track = levels(peaks);
  for (const columns of [7, 40, 333, 1599]) {
    const { peak, rms } = waveColumns(track, 0, 10 / columns, columns);
    assert.equal(Math.max(...peak), 1, `${columns} columns`);
    assert.ok(peak.filter(Boolean).length <= 2);
    assert.ok(rms.every((value, i) => value <= peak[i]));
  }
  // 1,200 px a second is 7.5 columns per bucket.
  const { peak } = waveColumns(track, 777 / 160 - 0.02, 1 / 1200, 60);
  assert.ok(Math.max(...peak) > 0.9);
  for (let i = 1; i < peak.length; i++) assert.ok(Math.abs(peak[i] - peak[i - 1]) < 0.15);
  // Past either end of the source there is nothing to draw.
  assert.ok(waveColumns(track, 10, 0.01, 50).peak.every(value => value === 0));
  assert.ok(waveColumns(levels(new Array(100).fill(1)), -1, 0.01, 100).peak.every(value => value === 0));
});

test("indexed bars stand in with the same cropping", () => {
  const bars = Array.from({ length: 48 }, (_, i) => (i + 1) / 48);
  const track = roughLevels(bars, 48_000);
  near(waveColumns(track, 24, 1, 24).peak[0], 25 / 48);
  near(waveColumns(track, 0, 1, 24).peak[23], 24 / 48);
  assert.equal(roughLevels(null, 1000), null);
  assert.equal(roughLevels(bars, null), null);
});

test("the drawn fade is the gain the mix uses", () => {
  const clip = { id: "a", startSec: 3, durationSec: 5, fadeInSec: 1.2, fadeOutSec: 2 };
  // `Timing::gain_envelope` for the same clip.
  const saved = { a: [[0, 0], [1.2, 1], [3, 1], [5, 0]] };
  for (let time = 0; time <= 5; time += 0.05) near(rampGain(clip, time), fadeGain(clip, 3 + time, saved), 1e-9);
  assert.equal(rampGain({ durationSec: 5 }, 0), 1);
  assert.equal(rampGain({ durationSec: 5 }, 5), 1);
  const full = { durationSec: 2, fadeInSec: 2, fadeOutSec: 0 };
  near(rampGain(full, 1), 0.5, 1e-9);
  assert.equal(rampGain({ durationSec: 2, fadeInSec: 0, fadeOutSec: 2 }, 0), 1);
});

test("only the visible part of a long clip is drawn", () => {
  const clip = { startSec: 100, durationSec: 3600 };
  assert.deepEqual(visiblePart(clip, { start: 0, end: 50, scale: 50 }), [0, 0]);
  assert.deepEqual(visiblePart(clip, { start: 90, end: 130, scale: 50 }), [0, 30]);
  assert.deepEqual(visiblePart(clip, { start: 500, end: 540, scale: 50 }), [400, 440]);
  assert.deepEqual(visiblePart(clip, { start: 3690, end: 4000, scale: 50 }), [3590, 3600]);
  const [from, to] = visiblePart(clip, { start: 9000, end: 9040, scale: 50 });
  assert.equal(from, to);
});
