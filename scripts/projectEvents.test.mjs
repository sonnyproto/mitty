import assert from "node:assert/strict";
import test from "node:test";
import { projectEvents } from "../src/projectEvents.ts";
import { mediaUrls } from "../src/mediaUrls.ts";

test("one subscription routes events only to their owner and detaches on last close", async () => {
  let emit, count = 0;
  const listen = projectEvents(async (_, dispatch) => {
    emit = dispatch;
    count++;
    return () => { count--; };
  });
  const received = [];
  const a = await listen("/a", "asset", value => received.push(value));
  const b = await listen("/ab", "asset", () => assert.fail("wrong project"));
  assert.equal(count, 1);
  for (const payload of [{ id: "same-id" }, null]) emit({ projectRoot: "/a", payload });
  a();
  emit({ projectRoot: "/a", payload: "late" });
  assert.deepEqual(received, [{ id: "same-id" }, null]);
  assert.equal(count, 1);
  b();
  assert.equal(count, 0);
});

test("identical source revisions and cache names are distinct across projects", () => {
  const a = mediaUrls("1234567890abcdef");
  const b = mediaUrls("abcdef1234567890");
  const asset = { id: "abc", mediaKind: "video", mtimeMs: 12, sizeBytes: 345 };
  assert.match(a.videoSourceUrl(asset), /\/1234567890abcdef\/video\/abc_12\?size=345$/);
  assert.notEqual(a.videoSourceUrl(asset), b.videoSourceUrl(asset));
  assert.notEqual(a.thumbUrl("same.jpg"), b.thumbUrl("same.jpg"));
  assert.notEqual(a.audioUrl("same.m4a"), b.audioUrl("same.m4a"));
  assert.equal(a.clipAudioUrl({ assetId: asset.id }, new Map([[asset.id, asset]])), a.videoSourceUrl(asset));
});

test("concurrent subscribers share registration and can recover from a failed listener", async () => {
  let attempts = 0;
  const listen = projectEvents(async () => {
    if (++attempts === 1) throw new Error("not ready");
    return () => {};
  });
  const failed = await Promise.allSettled(["a", "b"].map(root => listen(root, "cut", () => {})));
  assert.deepEqual(failed.map(x => x.status), ["rejected", "rejected"]);
  const stop = await listen("a", "cut", () => {});
  assert.equal(attempts, 2);
  stop();
});
