import test from "node:test";
import assert from "node:assert/strict";
import { createActivity } from "../src/workspace/activity.ts";

test("a failed save releases only its own activity, with other edits still pending", async () => {
  const a = createActivity(), b = createActivity();
  const finish = a.begin();
  const work = a.saving(Promise.reject(new Error("disk full")));
  assert.equal(a.editing(), true);
  assert.equal(b.editing(), false);
  await assert.rejects(work, /disk full/);
  assert.equal(a.editing(), true);
  finish();
  assert.equal(a.editing(), false);
});
