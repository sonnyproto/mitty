import { strict as assert } from "node:assert";
import test from "node:test";
import { changeAsset, receiveAsset } from "../src/workspace/assets.ts";

test("independent asset save replies preserve watcher updates and local movement", () => {
  const first = { id: "take", canvasX: 1, picked: false, srtText: null };
  const second = { id: "other" };
  const before = [first, second];
  const ready = receiveAsset(before, { ...first, thumbFile: "ready.jpg" });
  const moved = changeAsset(ready, first.id, { canvasX: 3 });
  const picked = changeAsset(moved, first.id, { picked: true });
  const result = changeAsset(picked, first.id, { srtText: "caption" });
  assert.deepEqual(result[0], { id: "take", canvasX: 3, picked: true, srtText: "caption", thumbFile: "ready.jpg" });
  assert.equal(result[1], second);
  assert.deepEqual(before[0], { id: "take", canvasX: 1, picked: false, srtText: null });
});

test("only a watcher can add media, a late save cannot restore a removed card", () => {
  const assets = [{ id: "kept" }];
  assert.equal(changeAsset(assets, "removed", { picked: true }), assets);
  assert.deepEqual(receiveAsset(assets, { id: "added" }), [...assets, { id: "added" }]);
});
