import { strict as assert } from "node:assert";
import test from "node:test";
import { dragFade, FADE_GRIP_MIN_WIDTH, fadeGrips, fadeStep } from "../src/fadeDrag.ts";

const clip = (durationSec, fadeInSec, fadeOutSec) => ({ durationSec, fadeInSec, fadeOutSec });
const both = (fadeInSec, fadeOutSec) => ({ fadeInSec, fadeOutSec });

test("each grip changes its own edge, inward to lengthen", () => {
  assert.deepEqual(dragFade(clip(10, 0, 0), "in", 50, 50), both(1, 0));
  assert.deepEqual(dragFade(clip(10, 0, 0), "out", -50, 50), both(0, 1));
  assert.deepEqual(dragFade(clip(10, 2, 3), "in", -50, 50), both(1, 3));
  assert.deepEqual(dragFade(clip(10, 2, 3), "out", 50, 50), both(2, 2));
  assert.deepEqual(dragFade(clip(10, undefined, undefined), "in", 0, 50), both(0, 0));
  assert.deepEqual(dragFade(clip(10, 1.137, 0), "in", 0, 50), both(1.137, 0));
});

test("both fades always fit within the clip", () => {
  assert.deepEqual(dragFade(clip(10, 0, 3), "in", 5000, 50), both(7, 3));
  assert.deepEqual(dragFade(clip(10, 4, 0), "out", -5000, 50), both(4, 6));
  assert.deepEqual(dragFade(clip(5, 2, 3), "in", 300, 50), both(2, 3));
  // Same allowance as the engine: at most one rounding step over.
  for (let i = 1; i < 400; i++) {
    const durationSec = i * 0.0417 + 0.1, fadeOutSec = durationSec * (i % 7) / 9;
    for (const scale of [3, 50, 760]) {
      const next = dragFade(clip(durationSec, 0, fadeOutSec), "in", 1e6, scale);
      assert.ok(next.fadeInSec + next.fadeOutSec <= durationSec * (1 + Number.EPSILON));
      assert.ok(durationSec - next.fadeInSec - next.fadeOutSec < 1e-6);
    }
  }
  assert.equal(dragFade(clip(14.792, 0, 1.13), "in", 1e6, 50).fadeInSec, 13.662);
});

test("zero is easy to reach and small fades are still possible", () => {
  assert.equal(dragFade(clip(10, 1, 0), "in", -500, 50).fadeInSec, 0);
  assert.equal(dragFade(clip(10, 1, 0), "in", -47, 50).fadeInSec, 0);
  assert.equal(dragFade(clip(10, 1, 0), "in", -45, 50).fadeInSec, 0.1);
  assert.equal(dragFade(clip(10, 0, 1), "out", 500, 50).fadeOutSec, 0);
  assert.equal(dragFade(clip(10, 0, 0), "in", -30, 50).fadeInSec, 0);
  // Growing from nothing has no dead zone.
  assert.equal(dragFade(clip(10, 0, 0), "in", 3, 50).fadeInSec, 0.06);
});

test("the step follows the zoom", () => {
  assert.deepEqual([1200, 100, 50, 20, 8, 1.6].map(fadeStep), [0.01, 0.01, 0.02, 0.05, 0.2, 1]);
  assert.equal(dragFade(clip(600, 0, 0), "in", 7, 1.6).fadeInSec, 4);
  assert.equal(dragFade(clip(10, 0, 0), "in", 137, 1200).fadeInSec, 0.11);
});

test("grips stay inside the clip, clear of the trim edges and apart", () => {
  assert.deepEqual(fadeGrips(clip(10, 0, 0), 500, 50), { in: 15, out: 485 });
  assert.deepEqual(fadeGrips(clip(10, 2, 3), 500, 50), { in: 100, out: 350 });
  for (const width of [FADE_GRIP_MIN_WIDTH, 90, 500]) {
    for (const [start, end] of [[0, 0], [1, 0], [0, 1], [0.5, 0.5], [0.2, 0.8], [0.02, 0.02], [0.98, 0.01]]) {
      const grips = fadeGrips(clip(10, start * 10, end * 10), width, width / 10);
      assert.ok(grips.in >= 15 && grips.out <= width - 15, JSON.stringify([width, start, end, grips]));
      assert.ok(grips.out - grips.in >= 14 - 1e-9, JSON.stringify([width, start, end, grips]));
    }
  }
});
