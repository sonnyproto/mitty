import { strict as assert } from "node:assert";
import test from "node:test";
import { shotMarks, shotSpans, shotsOf, stripPicture } from "../src/shots.ts";
import { shotRange } from "../src/sourceDrag.ts";

const cuts = [3.625, 7.208334, 10.875, 12.958334];
const near = (got, want) => {
  assert.equal(got.length, want.length);
  got.forEach((value, i) => assert.ok(Math.abs(value - want[i]) < 1e-9, `${value} is not ${want[i]}`));
};

test("cuts divide a source from its start to its end", () => {
  const shots = shotsOf({ cuts, strip: null }, 15.042);
  assert.equal(shots.length, 5);
  assert.deepEqual(shots[0], { startSec: 0, endSec: 3.625 });
  assert.deepEqual(shots[4], { startSec: 12.958334, endSec: 15.042 });
  assert.deepEqual(shotsOf({ cuts: [], strip: null }, null), [{ startSec: 0, endSec: null }]);
});

test("marks follow the used part of the source", () => {
  near(shotMarks({ inSec: 0, durationSec: 15.042 }, cuts), cuts);
  near(shotMarks({ inSec: 5, durationSec: 7 }, cuts), [2.208334, 5.875]);
  assert.deepEqual(shotMarks({ inSec: 4, durationSec: 3 }, cuts), []);
});

test("a split removes its own mark and keeps the others", () => {
  near(shotMarks({ inSec: 0, durationSec: 7.208334 }, cuts), [3.625]);
  near(shotMarks({ inSec: 7.208334, durationSec: 7.833666 }, cuts), [3.666666, 5.75]);
});

test("a cut closer to an edge than Rust allows is not offered", () => {
  assert.deepEqual(shotMarks({ inSec: 3.425, durationSec: 2 }, cuts), []);
  assert.equal(shotMarks({ inSec: 3.42, durationSec: 2 }, cuts).length, 1);
  assert.deepEqual(shotMarks({ inSec: 2, durationSec: 1.825 }, cuts), []);
});

test("each piece shows the picture of its own shot", () => {
  const pictures = clip => shotSpans(clip, cuts).map(span => span.picture);
  assert.deepEqual(pictures({ inSec: 0, durationSec: 15.042 }), [0, 1, 2, 3, 4]);
  assert.deepEqual(pictures({ inSec: 7.208334, durationSec: 3.666666 }), [2]);
  assert.deepEqual(pictures({ inSec: 7.2083, durationSec: 3.667 }), [2], "a rounding step is not a shot");
  assert.deepEqual(shotSpans({ inSec: 3, durationSec: 2 }, cuts), [{ from: 0, to: 0.625, picture: 0 }, { from: 0.625, to: 2, picture: 1 }]);
});

test("the strip lines up at any height and stops after its last picture", () => {
  assert.equal(stripPicture("s", 0, 5).backgroundPosition, "0 0%");
  assert.equal(stripPicture("s", 4, 5).backgroundPosition, "0 100%");
  assert.equal(stripPicture("s", 2, 5).backgroundSize, "auto 500%");
  assert.equal(stripPicture("s", 119, 300).backgroundPosition, "0 100%");
  assert.equal(stripPicture("s", 0, 1).backgroundPosition, "0 0%");
});

test("only a shot limits the part of the source to append", () => {
  assert.deepEqual(shotRange(), {});
  assert.deepEqual(shotRange({ startSec: 2, endSec: 3.5 }), { inSec: 2, durationSec: 1.5 });
  assert.deepEqual(shotRange({ startSec: 2, endSec: null }), { inSec: 2 });
});
