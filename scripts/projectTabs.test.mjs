import test from "node:test";
import assert from "node:assert/strict";
import { activate, adjacent, tabLabels, tabShortcut, withoutTab } from "../src/workspace/projectTabs.ts";

test("open, cycle, visit Projects and return without reordering or duplicating a tab", () => {
  let state = { tabs: [], active: null };
  for (const project of ["a", "b", "c", "a", null]) state = activate(state, project);
  assert.deepEqual(state, { tabs: ["a", "b", "c"], active: null });
  assert.equal(adjacent(state, -1), "c");
  assert.equal(adjacent(state, 1), "a");
  assert.equal(adjacent(activate(state, "c"), 1), "a");
  assert.equal(adjacent(activate(state, "a"), -1), "c");
});

test("close keeps a background neighbor, then selects right, left and Projects", () => {
  let state = { tabs: ["a", "b", "c", "d"], active: "b" };
  for (const [tab, active] of [["d", "b"], ["b", "c"], ["c", "a"], ["a", null]]) {
    state = withoutTab(state, tab);
    assert.equal(state.active, active);
  }
  assert.deepEqual(state.tabs, []);
});

test("labels disambiguate matching folder names and shortcuts respect composition", () => {
  assert.deepEqual(tabLabels(["/abc/One", "C:\\abc\\Two", "/def/One"]), ["One · abc", "Two", "One · def"]);
  assert.equal(tabShortcut({ key: "Tab", ctrlKey: true, isComposing: true }), null);
  assert.equal(tabShortcut({ key: "Tab", ctrlKey: true, shiftKey: true }), "previous");
  assert.equal(tabShortcut({ key: "w", ctrlKey: true }), null);
});
