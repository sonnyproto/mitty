import test from "node:test";
import assert from "node:assert/strict";
import { createOpenQueue, readSession, restoreTabs, saveSession, tabOrder } from "../src/workspace/tabSession.ts";

test("saved tabs retain Projects and recover from malformed or unavailable storage", () => {
  let raw = "invalid";
  const storage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  try {
    Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
      getItem: () => raw, setItem: (key, value) => { assert.equal(key, "mitty:open-projects"); raw = value; },
    } });
    assert.deepEqual(readSession(), { roots: [], activeRoot: null });
    saveSession({ roots: ["/A", "/A", null, "../bad", "C:\\B"], activeRoot: null });
    assert.deepEqual(readSession(), { roots: ["/A", "C:\\B"], activeRoot: null });
    saveSession({ roots: ["/A", "/B"], activeRoot: "/missing" });
    assert.equal(readSession().activeRoot, "/A");
    delete globalThis.localStorage;
    assert.doesNotThrow(() => saveSession({ roots: [], activeRoot: null }));
    assert.deepEqual(readSession().roots, []);
  } finally {
    if (storage) Object.defineProperty(globalThis, "localStorage", storage);
  }
});

test("restore starts with foreground, skips unavailable folders and preserves strip order", async () => {
  const roots = ["/A", "/missing", "/locked", "/B", "/C"];
  const opened = [], attempts = [];
  const errors = await restoreTabs({ roots, activeRoot: "/B" }, async root => {
    attempts.push(root);
    if (root === "/missing" || root === "/locked") throw Error("unavailable");
    opened.push(root);
  });
  assert.deepEqual(attempts, ["/B", "/A", "/missing", "/locked", "/C"]);
  assert.deepEqual(opened.concat("/Z", "/D").sort(tabOrder(roots)), ["/A", "/B", "/C", "/Z", "/D"]);
  assert.equal(errors.length, 2);
  assert.match(errors[1], /locked.*unavailable/);
});

test("explicit opens precede remaining restores and failure does not block the queue", async () => {
  const queue = createOpenQueue();
  const log = [];
  const gate = Promise.withResolvers();
  const first = queue.enqueue(async () => { log.push("first"); await gate.promise; }, true);
  const last = queue.enqueue(async () => log.push("restore"), true);
  const failed = assert.rejects(queue.enqueue(async () => { log.push("bad"); throw Error("locked"); }), /locked/);
  const cli = queue.enqueue(async () => { log.push("cli"); return "/C"; });
  assert.equal(queue.pending, true);
  assert.deepEqual(log, ["first"]);
  gate.resolve();
  await Promise.all([first, failed, last]);
  assert.equal(await cli, "/C");
  assert.deepEqual(log, ["first", "bad", "cli", "restore"]);
  assert.equal(queue.pending, false);
});
