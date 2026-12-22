import { strict as assert } from "node:assert";
import test from "node:test";
import { episodeView, pruneEpisodeViews, renameEpisodeView } from "../src/storyTree.ts";

const first = { id: "ep-01", acts: ["act-01", "act-02"], implicitRoot: false };
const second = { ...first, id: "ep-02" };
const act = { kind: "act", episodeId: first.id, act: "act-02" };

test("episode switching remembers independent pages even when act names match", () => {
  const original = { nav: act, tab: "selects" };
  const views = new Map([[first.id, original]]);
  const assets = [{ relPath: "episodes/ep-01/acts/act-01/picked.mov", picked: true }];
  assert.deepEqual(episodeView(views, second, assets), {
    nav: { kind: "act", episodeId: second.id, act: "act-01" }, tab: "draft",
  });
  assert.equal(episodeView(views, first, assets), original);
  for (const page of [
    { kind: "description" }, { kind: "description", act: "act-01" },
    { kind: "cut", scope: "episode" }, { kind: "cut", scope: "original" },
    { kind: "cut", scope: "act", act: "act-02" },
  ]) {
    const last = { nav: { ...page, episodeId: second.id }, tab: "draft" };
    views.set(second.id, last);
    assert.equal(episodeView(views, second, assets), last);
    assert.equal(episodeView(views, first, assets), original);
  }
});

test("renaming, deleting and re-creating episodes and acts preserve only valid selections", () => {
  const views = new Map([
    [first.id, { nav: act, tab: "selects" }],
    [second.id, { nav: { ...act, episodeId: second.id }, tab: "draft" }],
  ]);
  renameEpisodeView(views, first.id, "Opening");
  renameEpisodeView(views, "act-02", "Bridge", "Opening");
  const renamed = { ...first, id: "Opening", acts: ["act-01", "Bridge"] };
  assert.equal(views.has(first.id), false);
  assert.deepEqual(episodeView(views, renamed, []), {
    nav: { kind: "act", episodeId: "Opening", act: "Bridge" }, tab: "selects",
  });
  assert.equal(episodeView(views, second, []).nav.act, "act-02");
  pruneEpisodeViews(views, [{ ...renamed, acts: ["act-01"] }]);
  assert.equal(views.size, 0);
  assert.equal(episodeView(views, second, []).nav.act, "act-01");
  assert.equal(episodeView(views, renamed, []).nav.act, "act-01");
});

test("first visits use that episode’s media and ignore stale targets", () => {
  const views = new Map([[first.id, { nav: { ...act, act: "deleted" }, tab: "draft" }]]);
  const assets = [{ relPath: "episodes/ep-01/acts/act-01/gen.mov", picked: true }];
  assert.equal(episodeView(views, first, assets, "missing").tab, "selects");
  assert.equal(episodeView(views, first, assets, "act-02").tab, "draft");
  assert.deepEqual(episodeView(views, { ...first, acts: [] }, assets).nav, {
    kind: "cut", episodeId: first.id, scope: "episode",
  });
});
