import assert from "node:assert/strict";
import test from "node:test";
import { DocumentHistory } from "../src/workspace/documentHistory.ts";
import { blocksPageShortcut, historyShortcut } from "../src/workspace/historyShortcuts.ts";

const keys = { key: "z", ctrlKey: true, metaKey: false, shiftKey: false, altKey: false };
const caret = (start, field = "markdown", end = start) => ({ field, start, end });

test("history shortcuts accept a single primary modifier and reserve Ctrl+Y for redo", () => {
  const cmd = { ...keys, ctrlKey: false, metaKey: true };
  for (const base of [keys, cmd]) {
    assert.equal(historyShortcut(base), "undo");
    assert.equal(historyShortcut({ ...base, shiftKey: true, key: "Z" }), "redo");
    assert.equal(historyShortcut({ ...base, altKey: true }), null);
    assert.equal(historyShortcut({ ...base, key: "s" }), null);
  }
  assert.equal(historyShortcut({ ...keys, key: "Y" }), "redo");
  assert.equal(historyShortcut({ ...cmd, key: "y" }), null);
  assert.equal(historyShortcut({ ...keys, key: "y", shiftKey: true }), null);
  assert.equal(historyShortcut({ ...keys, ctrlKey: false }), null);
  assert.equal(historyShortcut({ ...keys, metaKey: true }), null);
});

test("leave shortcuts to editors, xterm, dialogs and IME, and skip key repeats", t => {
  globalThis.Element = class { closest() { return this.editor; } };
  t.after(() => { delete globalThis.Element; });
  const workspace = { inert: false, querySelector: () => null };
  const background = { inert: true, querySelector: () => ({}) };
  const target = new Element();
  assert.equal(blocksPageShortcut({ target }, background), true);
  assert.equal(blocksPageShortcut({ target }, workspace), false);
  for (const flag of ["repeat", "defaultPrevented", "isComposing"]) {
    assert.equal(blocksPageShortcut({ target, [flag]: true }, workspace), true);
  }
  assert.equal(blocksPageShortcut({ target, repeat: true }, workspace, true), false);
  assert.equal(blocksPageShortcut({ target, keyCode: 229 }, workspace), true);
  target.editor = true;
  assert.equal(blocksPageShortcut({ target }, workspace), true);
  target.editor = false;
  workspace.inert = true;
  assert.equal(blocksPageShortcut({ target }, workspace), true);
  workspace.inert = false;
  workspace.querySelector = () => ({});
  assert.equal(blocksPageShortcut({ target }, workspace), true);
});

test("coalesce contiguous typing, preserve selections, and invalidate redo on a new edit", () => {
  const doc = new DocumentHistory("a");
  doc.edit("ab", caret(1), caret(2), "insertText", 10);
  doc.edit("abc", caret(2), caret(3), "insertText", 20);
  doc.edit("abc!", caret(3), caret(4), "insertText", 1200);
  doc.edit("other", caret(0, "markdown", 4), caret(5), "insertFromPaste", 1210);
  assert.deepEqual(doc.step("undo"), { text: "abc!", caret: caret(0, "markdown", 4) });
  assert.equal(doc.step("undo").text, "abc");
  assert.equal(doc.step("undo").text, "a");
  assert.equal(doc.canUndo, false);
  assert.deepEqual(doc.step("redo"), { text: "abc", caret: caret(3) });
  doc.edit("abcd", caret(3), caret(4), "insertText", 1400);
  assert.equal(doc.canRedo, false);
  assert.equal(doc.step("redo"), undefined);
  assert.equal(doc.step("undo").text, "abc");
});

test("restore exact profile Markdown, split fields and keep composition together", () => {
  const original = "# Name\r\n\r\n## 身份\r\n\r\n";
  const doc = new DocumentHistory(original);
  doc.edit(original + "m", caret(0, "Identity"), caret(1, "Identity"), "insertCompositionText", 1);
  doc.edit(original + "猫", caret(0, "Identity", 1), caret(1, "Identity"), "insertCompositionText", 1080);
  doc.edit(original + "猫\r\n## Appearance\r\nA", caret(0, "Appearance"), caret(1, "Appearance"), "insertText", 1200);
  assert.equal(doc.step("undo").text, original + "猫");
  assert.deepEqual(doc.step("undo"), { text: original, caret: caret(0, "Identity") });
  assert.equal(doc.canUndo, false);
});

test("a watcher echo keeps local history, a replacement invalidates both stacks", () => {
  const doc = new DocumentHistory("original");
  for (let n = 0; n < 110; n++) doc.edit(String(n), caret(0), caret(1), "insertFromPaste", n);
  for (let n = 0; n < 100; n++) assert.ok(doc.step("undo"));
  assert.equal(doc.canUndo, false);
  assert.equal(doc.step("redo").text, "10");
  doc.sync("10");
  assert.ok(doc.canUndo && doc.canRedo);
  doc.sync("external");
  assert.equal(doc.canUndo || doc.canRedo, false);
  assert.equal(doc.step("redo"), undefined);
});
