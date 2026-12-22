import { strict as assert } from "node:assert";
import test from "node:test";
import { contain, layerBox, layerPlane, planeStyle, standbyPlane } from "../src/layerScene.ts";

const shot = { startSec: 1, inSec: 0.5 };
const first = { id: "a", mediaKind: "video", mtimeMs: 1, sizeBytes: 100 };
const second = { ...first, id: "b" };
const image = { ...first, id: "still", mediaKind: "image" };
const assets = new Map([first, second, image].map(asset => [asset.id, asset]));
const base = { id: "base", assetId: "a", x: 25, y: 50, scale: 100, anchorSec: 0 };

test("layer planes preserve the same centered geometry for handles, fitted images and GPU textures", () => {
  const square = layerBox(base, { width: 100, height: 100 });
  assert.deepEqual(planeStyle(square), { left: "25%", top: "50%", width: "56.25%", height: "100%" });
  assert.deepEqual(contain(layerBox(base), 100, 100), square);
  assert.deepEqual(layerBox({ ...base, scale: 200 }, { width: 3200, height: 900 }),
    { x: 0.25, y: 0.5, width: 2, height: 1 });
});

test("predecode retains one original across gaps and uses the visible entry time of a resumed shot", () => {
  const overlay = { ...base, id: "overlay", assetId: second.id, anchorSec: 0.25 };
  const next = { shot, at: 2, layers: [overlay, base] };
  const standby = standbyPlane(next, [], assets);
  assert.equal(standby.asset, first);
  assert.equal(standby.key, layerPlane(shot, base, first).key);
  assert.equal(next.at + standby.offset, 1.5);
  const other = standbyPlane(next, [standby], assets);
  assert.equal(other.asset, second);
  assert.equal(next.at + other.offset, 1.25);
  assert.equal(standbyPlane(null, [], assets), null);
  assert.equal(standbyPlane({ ...next, layers: [{ ...base, assetId: image.id }] }, [], assets), null);
});

test("continuous splits share a decoder while trims and changed media invalidate it", () => {
  const current = layerPlane(shot, base, first);
  const next = { shot: { startSec: 2, inSec: 1.5 }, at: 2, layers: [base] };
  assert.equal(standbyPlane(next, [current], assets), null);
  const jump = { ...next, shot: { startSec: 2, inSec: 0 } };
  assert.notEqual(standbyPlane(jump, [current], assets).key, current.key);
  assert.notEqual(layerPlane(shot, base, { ...first, mtimeMs: 2 }).key, current.key);
  assert.notEqual(layerPlane(shot, base, { ...first, sizeBytes: 7 }).key, current.key);
});
