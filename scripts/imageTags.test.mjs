import { strict as assert } from "node:assert";
import test from "node:test";
import { filterMedia, imageTagOptions, readTagRows, sameTags } from "../src/imageTags.ts";
import { changeAsset } from "../src/workspace/assets.ts";
import { MediaHistory } from "../src/workspace/mediaHistory.ts";

const image = { id: "frame", mediaKind: "image", relPath: "one.png", note: "sunset", tags: { 画风: "动漫", Style: "A=B" } };
const other = { ...image, id: "photo", relPath: "two.png", note: "", tags: { 画风: "真人", Style: "A=B" } };
const video = { ...image, id: "clip", mediaKind: "video", tags: {} };
const voice = { ...image, id: "voice", mediaKind: "audio", tags: {} };
const all = [video, image, voice, other];

test("exact image filters intersect text search while leaving audio and video alone", () => {
  assert.equal(filterMedia(all, "", null), all);
  assert.deepEqual(filterMedia(all, "", ["画风", "真人"]), [video, voice, other]);
  assert.deepEqual(filterMedia(all, "", ["画风", "动"]), [video, voice]);
  assert.deepEqual(filterMedia(all, "", ["style", "A=B"]), [video, voice]);
  assert.deepEqual(filterMedia(all, "two.png", ["Style", "A=B"]), [other]);
  assert.deepEqual(filterMedia(all, "  style=a=b  ", ["画风", "动漫"]), [image]);
  assert.deepEqual(filterMedia(all, "sunset", ["画风", "真人"]), [video, voice]);
  assert.deepEqual(filterMedia(all, "动漫", null), [image]);
  assert.deepEqual(filterMedia(all, "画风", null), [image, other]);
});

test("suggestions deduplicate by key and only include values from images", () => {
  const choices = imageTagOptions([...all, { ...voice, tags: { City: "Paris" } }]);
  assert.deepEqual(choices.get("Style"), ["A=B"]);
  assert.deepEqual(new Set(choices.get("画风")), new Set(["动漫", "真人"]));
  assert.ok(!choices.has("City"));
});

test("validate the whole draft before saving, preserving Unicode and special property names", () => {
  assert.deepEqual(readTagRows([]), { tags: {} });
  assert.ok(readTagRows([{ key: "a", value: " " }]).error);
  assert.ok(readTagRows([{ key: " ", value: "b" }]).error);
  assert.ok(readTagRows([{ key: "a=b", value: "c" }]).error);
  assert.ok(readTagRows([{ key: " 画风", value: "动漫" }, { key: "画风 ", value: "真人" }]).error);
  const { tags } = readTagRows([{ key: " __proto__ ", value: " a=b " }, { key: "constructor", value: "动漫" }]);
  assert.deepEqual(tags, { ["__proto__"]: "a=b", constructor: "动漫" });
  assert.ok(!sameTags(tags, { foo: "a=b", constructor: "动漫" }));
  const frame = { ...image, tags };
  assert.deepEqual(filterMedia([frame], "", ["__proto__", "a=b"]), [frame]);
});

test("tag history matches watcher copies by value and does not overwrite external edits", () => {
  const history = new MediaHistory();
  history.record("library", image, { tags: { Style: "A=B", 画风: "动漫" } });
  assert.ok(!history.can("library", [image], "undo"));
  const change = { tags: { Direction: "left", 画风: "真人" } };
  history.record("library", image, change);
  const saved = { ...image, picked: true, tags: { 画风: "真人", Direction: "left" } };
  assert.ok(!history.can("library", [image], "undo"));
  assert.ok(!history.can("act", [saved], "undo"));
  assert.deepEqual(history.step("library", [saved], "undo").patch, { tags: image.tags });
  assert.deepEqual(history.step("library", [image], "redo").patch, change);
});

test("a late tag reply cannot replace newer tags or restore a deleted image", () => {
  const tagged = { tags: { Style: "Film" } };
  const moved = { ...image, canvasX: 90, referenceRejected: true };
  assert.deepEqual(changeAsset([moved], image.id, tagged, image.tags), [{ ...moved, ...tagged }]);
  const newer = [{ ...moved, tags: {} }];
  assert.equal(changeAsset(newer, image.id, tagged, image.tags), newer);
  assert.deepEqual(changeAsset([], image.id, tagged, image.tags), []);
});
