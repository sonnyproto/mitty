// Run with node --test scripts/timeline.test.mjs on Node 22.18+.
import { strict as assert } from "node:assert";
import test from "node:test";
import { activeClip, END_MARGIN, fadeGain, rulerInterval, rulerLabel, timelineScale, timelineTimeAtX, timelineZoomShortcut, zoomScroll } from "../src/timeline.ts";

test("playback returns original clips through overlaps, touching cuts and gaps on independent tracks", () => {
  const clips = [
    { track: "v1", startSec: 2, durationSec: 1 },
    { track: "a1", startSec: 0, durationSec: 9 },
    { track: "v1", startSec: 1, durationSec: 3 },
    { track: "v1", startSec: 6, durationSec: 1 },
  ];
  const plan = { v1: [[1, 2, 2], [2, 3, 0], [3, 4, 2], [6, 7, 3]], a1: [[0, 9, 1]], a2: [], durationSec: 9 };
  for (const time of [0, 1, 1.9, 2, 2.5, 3, 4, 5, 6, 7, 8, 9]) {
    for (const track of ["v1", "a1", "a2"]) {
      assert.equal(activeClip(clips, plan, track, time), activeClip(clips, null, track, time));
    }
  }
  const preview = [{ ...clips[0], startSec: 5 }, ...clips.slice(1)];
  assert.equal(activeClip(preview, null, "v1", 2), clips[2]);
  assert.equal(activeClip(preview, null, "v1", 5), preview[0]);
});

test("timeline zoom recognizes main keyboard and keypad shortcuts without stealing other keys", () => {
  for (const modifier of [{}, { ctrlKey: true }, { metaKey: true }]) {
    const action = (key, code, shiftKey = false) => timelineZoomShortcut({ key, code, shiftKey, ...modifier });
    assert.equal(action("+", "Equal", true), "in");
    assert.equal(action("=", "Equal"), "in");
    assert.equal(action("-", "Minus"), "out");
    assert.equal(action("0", "Digit0"), "fit");
    assert.equal(action("+", "NumpadAdd"), "in");
    assert.equal(action("Unidentified", "NumpadAdd"), "in");
    assert.equal(action("Unidentified", "NumpadEqual"), "in");
    assert.equal(action("Unidentified", "NumpadSubtract"), "out");
    assert.equal(action("Unidentified", "Numpad0"), "fit");
    assert.equal(action("Insert", "Numpad0"), null);
    assert.equal(action("_", "Minus", true), null);
    assert.equal(action(")", "Digit0", true), null);
    assert.equal(action("z", "KeyZ"), null);
    assert.equal(action("y", "KeyY"), null);
  }
});

test("short cuts open one step wider and allow one fifth of the previous minimum scale", () => {
  assert.equal(timelineScale(0, 900, "fit").scale, 76);
  assert.equal(timelineScale(4, 900, "auto").scale, 76 / 1.5);
  assert.equal(timelineScale(16, 1130, "auto").scale, (1130 - END_MARGIN) / 16 / 1.5);
  assert.equal(timelineScale(16, 1130, 0).scale, 1.6);
  assert.equal(timelineScale(4, 900, "fit").scale, (900 - END_MARGIN) / 4);
  const tiny = timelineScale(0.2, 900, "fit");
  assert.equal(tiny.scale, tiny.max);
});

test("full cuts fit on first load and after a panel resize, down to multi-hour durations", () => {
  for (const width of [280, 630, 1100]) {
    for (const duration of [540, 24 * 3600]) {
      const { min, scale, max } = timelineScale(duration, width, "auto");
      const fit = timelineScale(duration, width, "fit").scale;
      assert.equal(scale, fit / 1.5);
      assert.equal(min, fit / 5);
      assert.equal(Math.round(fit * duration) + END_MARGIN, width);
      assert.equal(timelineScale(duration, width, 0).scale, min);
      assert.ok(min <= scale && scale < max);
      assert.ok(max * duration <= 16_000_000);
    }
    assert.equal(timelineScale(540, width, 123).scale, 123);
  }
});

test("a zoom preserves the time under the anchor on a scrolled timeline", () => {
  const scale = 76;
  const left = 1274;
  for (const x of [0, 160, 575]) {
    for (const next of [50, 1200]) {
      const offset = zoomScroll(left, x, scale, next);
      assert.ok(Math.abs((offset + x) / next - (left + x) / scale) < 1e-9);
    }
  }
});

test("tracks and ruler seek to the same pointer time after zoom and horizontal scroll", () => {
  const viewport = { getBoundingClientRect: () => ({ left: 125.5 }), scrollLeft: 0, clientWidth: 800 };
  const duration = 540;
  const time = 123.75;
  for (const zoom of ["fit", 76, 1200]) {
    const { scale } = timelineScale(duration, 800, zoom);
    viewport.scrollLeft = Math.max(0, Math.floor(time * scale - 300));
    const clientX = 125.5 + time * scale - viewport.scrollLeft;
    assert.ok(Math.abs(timelineTimeAtX(clientX, viewport, scale) - time) < 1e-9);
  }
  viewport.scrollLeft = 0;
  assert.equal(timelineTimeAtX(50, viewport, 76), 0);
  assert.equal(timelineTimeAtX(1050, viewport, 76), 799 / 76);
});

test("visible blank space after a short cut stays seekable at low zoom", () => {
  const viewport = { getBoundingClientRect: () => ({ left: 60 }), scrollLeft: 0, clientWidth: 1130 };
  for (const zoom of [8, 1.6]) {
    const { scale } = timelineScale(16, viewport.clientWidth, zoom);
    for (const x of [12, 200, 600, 1129]) {
      assert.equal(timelineTimeAtX(x + 60, viewport, scale), x / scale);
    }
  }
});

test("sample Rust gain points in clip time across covered spans and paused seeks", () => {
  const picture = { id: "v", startSec: 7 };
  const voice = { id: "a", startSec: 7 };
  const saved = { v: [[0, 0], [1, 1], [3, 0]], a: [[0, 1], [2, 1], [3, 0]] };
  for (const [at, value] of [[6.99, 0], [7, 0], [7.25, 0.25], [8, 1], [9, 0.5], [10, 0], [10.01, 0]]) {
    assert.equal(fadeGain(picture, at, saved), value);
  }
  assert.equal(fadeGain(voice, 9, saved), 1);
  assert.equal(fadeGain(voice, 9.5, saved), 0.5);
  assert.equal(fadeGain(voice, 9.5), 1);
  assert.equal(fadeGain(null, 8, saved), 1);
  assert.equal(fadeGain({ id: "constructor", startSec: 0 }, 0, saved), 1);
});

test("trim previews can replace or clear one envelope without affecting other clips", () => {
  const saved = { v: [[0, 0], [3, 1]], a: [[0, 1], [2, 0]] };
  const picture = { id: "v", startSec: 1 };
  const voice = { id: "a", startSec: 1 };
  const changed = { v: [[0, 0], [2, 1]] };
  assert.equal(fadeGain(picture, 2, saved, changed), 0.5);
  assert.equal(fadeGain(voice, 2, saved, changed), 0.5);
  assert.equal(fadeGain(picture, 2, saved, { v: [] }), 1);
  assert.equal(fadeGain(picture, 2, saved), 1 / 3);
});

test("ruler labels stay separated from subsecond editing through long assemblies", () => {
  for (const scale of [0.001, 0.01, 1, 1.6, 8, 76, 500, 1200]) {
    assert.ok(rulerInterval(scale) * scale >= 68);
  }
  assert.equal(rulerInterval(76), 1);
  assert.equal(rulerLabel(0.1 * 3), "0.3s");
  assert.equal(rulerLabel(59.9), "59.9s");
  assert.equal(rulerLabel(60), "1:00");
  assert.equal(rulerLabel(3723.4), "1:02:03.4");
});
