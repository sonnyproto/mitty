import { strict as assert } from "node:assert";
import test from "node:test";
import { MediaHistory } from "../src/workspace/mediaHistory.ts";

const initial = { id: "a", canvasX: -5, canvasY: 8, picked: false, referenceRejected: false, srtText: null };

test("drag and toggle history restores just the edited fields in the owning view", () => {
  const history = new MediaHistory();
  const moved = { canvasX: 418, canvasY: 199 };
  history.record("act", initial, moved);
  const asset = { ...initial, ...moved, note: "Edited elsewhere" };
  history.record("act", asset, { picked: true });
  asset.picked = true;
  assert.equal(history.can("act", [], "undo"), false);
  assert.equal(history.can("other", [asset], "undo"), false);
  const toggle = history.step("act", [asset], "undo");
  assert.deepEqual(toggle.patch, { picked: false });
  Object.assign(asset, toggle.patch);
  const move = history.step("act", [asset], "undo");
  assert.deepEqual(move.patch, { canvasX: -5, canvasY: 8 });
  Object.assign(asset, move.patch);
  assert.equal(asset.note, "Edited elsewhere");
  assert.deepEqual(history.step("act", [asset], "redo").patch, moved);
});

test("an edit clears only its own branch and a stale caption is never overwritten", () => {
  const history = new MediaHistory();
  const caption = { srtText: "One\nTwo" };
  history.record("act", initial, caption);
  assert.equal(history.step("act", [{ ...initial, srtText: "external" }], "undo"), undefined);
  assert.deepEqual(history.step("act", [{ ...initial, ...caption }], "undo").patch, { srtText: null });
  const other = { ...initial, id: "b" };
  history.record("library", other, { referenceRejected: true });
  history.record("act", initial, { picked: false });
  assert.ok(history.can("act", [initial], "redo"));
  history.record("act", initial, { picked: true });
  assert.equal(history.can("act", [initial], "redo"), false);
  assert.deepEqual(history.step("library", [{ ...other, referenceRejected: true }], "undo").patch,
    { referenceRejected: false });
  history.forget("b");
  assert.equal(history.can("library", [other], "redo"), false);
});
