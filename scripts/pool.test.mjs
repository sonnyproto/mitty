import { strict as assert } from "node:assert";
import test from "node:test";
import { poolFolder, inPool, poolLabel, poolLayout, poolCounts, poolRowsFor } from "../src/pool.ts";
import { MediaHistory } from "../src/workspace/mediaHistory.ts";
import { isUnsorted } from "../src/library.ts";

const ep = { id: "ep-01", implicitRoot: false, acts: ["start", "end"] };
const legacy = { ...ep, implicitRoot: true };
test("pool membership includes both legacy acts, separates episodes, Unsorted and Ideas", () => {
  for (const e of [ep, legacy]) {
    const prefix = e.implicitRoot ? "" : "episodes/ep-01/";
    for (const path of [poolFolder(e) + "/take.mp4", prefix + "acts/start/old.png", prefix + "acts/end/generations/a.mov"]) {
      assert.equal(inPool(e, path), true);
      assert.equal(isUnsorted(path), false);
    }
    for (const path of ["ideas/media/i.png", "assets/characters/p/a.png", "generations/take.mp4",
      prefix + "acts/end2/a.png", "episodes/ep-010/generations/old.wav"]) assert.equal(inPool(e, path), false);
  }
});

const assets = ["a","b","c"].map(id => ({id, relPath:id+".mov", tags:{画风:"真人"}, mediaKind:"video", picked:id==="c"}));
const rows = assets.map(({id}, i) => ({
  assetId:id, number:i+1, title:id==="c" ? "Rain" : "Day", model:"Kling", group:i === 1 ? 2 : 1,
  version:i===2 ? 2 : 1, clipIds:[["start"], [], ["start", "end"]][i], usedIn:i===0 ? ["start"] : [],
}));

test("clip membership follows ownership, while Original sees the entire episode", () => {
  const takes = rows.map((row, i) => ({ ...row, usedIn: [["end"], ["Original"], ["start", "end"]][i] }));
  const select = nav => poolRowsFor(takes, { episodeId: ep.id, ...nav }, ep.id).map(row => row.assetId);
  for (const nav of [{ kind: "pool" }, { kind: "act" }, { kind: "cut", scope: "act" }]) {
    assert.deepEqual(select({ ...nav, act: "start" }), ["a", "c"]);
    assert.deepEqual(select({ ...nav, act: "end" }), ["c"]);
    assert.deepEqual(select({ ...nav, act: "empty" }), []);
    assert.deepEqual(select({ ...nav, act: "start", episodeId: "ep-02" }), []);
  }
  assert.deepEqual(select({ kind: "pool" }), ["b"]);
  assert.deepEqual(select({ kind: "cut", scope: "original" }), ["a", "b", "c"]);
  assert.deepEqual(select({ kind: "cut", scope: "episode" }), []);
  assert.deepEqual(select({ kind: "description", act: "start" }), []);
  assert.deepEqual(poolRowsFor(takes, { kind: "ideas" }, ep.id), []);
  assert.deepEqual(poolCounts(takes), { countsByClip: new Map([["start", 2], ["end", 1]]), unassignedCount: 1 });
  assert.deepEqual(poolCounts([]), { countsByClip: new Map(), unassignedCount: 0 });
});

test("a stack uses only local versions and falls back to a local anchor", () => {
  const layout = (act, chosen) => poolLayout({
    rows: poolRowsFor(rows, { kind: "pool", episodeId: ep.id, act }, ep.id),
    assets, active: { 1: chosen },
  }, 3, "all", "", null, "all");
  const start = layout("start", "c");
  assert.equal(start.counts.all, 1);
  assert.deepEqual([...start.matching], ["a", "c"]);
  assert.equal(start.anchorIds.get("c"), "a");
  const end = layout("end", "a");
  assert.deepEqual(end.cards.map(card => card.id), ["c"]);
  assert.deepEqual([...end.matching], ["c"]);
  assert.equal(end.anchorIds.get("c"), "c");
  assert.deepEqual(layout(undefined, "a").cards.map(card => card.id), ["b"]);
  assert.deepEqual(layout("start", "c"), start);
});

test("matching version stays visible with combined filters and moves with its anchor", () => {
  const sources = { assets, rows, active:{} };
  const original = poolLayout(sources, 3, "all", "", null, "all");
  assert.deepEqual(original.cards.map(c=>c.id), ["a","b"]);
  assert.deepEqual(original.counts,{ all:2, unused:2, favorites:1 });
  const filtered = poolLayout(sources, 3, "favorites", "#003 Rain Kling", ["画风","真人"], "video");
  assert.deepEqual(filtered.cards.map(c=>c.id), ["c"]);
  assert.equal(filtered.anchorIds.get("c"), "a");
  assert.equal(filtered.cards[0].canvasX, original.cards[0].canvasX);
  assert.equal(poolLayout(sources, 3, "unused", "", null, "all").cards[0].id, "c");
  assert.equal(poolLabel(rows[2]), "#003 Rain");
  const manual = poolLayout({ ...sources, rows:rows.map(r=>r.number===1?{...r,x:0,y:0}:r), active:{1:"c"} }, 2, "all", "", null, "all");
  assert.equal(manual.cards[0].id, "c");
  assert.ok(manual.cards[1].canvasX >= 268);
});

test("undoing detach of a stack leader rejoins as V1 and stale edits are rejected", () => {
  const history = new MediaHistory();
  const byId = input => new Map(input.map(r=>[r.assetId,r]));
  const detached = rows.map(r => r.number === 3 ? {...r, group:3, version:1} : r);
  history.record("ep", assets[0], { pool:{group:1} }, rows[0], byId(rows), detached);
  assert.equal(history.can("ep", assets, "undo", byId(rows)), false);
  assert.deepEqual(history.step("ep", assets, "undo", byId(detached)).patch, {pool:{group:3,insertVersion:1}});
  assert.deepEqual(history.step("ep", assets, "redo", byId(rows)).patch, {pool:{group:1}});
  history.record("ep",assets[0],{pool:{title:"Prologue",x:10,y:12}},rows[0]);
  assert.equal(history.can("ep", assets, "undo", byId(rows)), false);
  assert.deepEqual(history.step("ep",assets,"undo",byId([{...rows[0],title:"Prologue",x:10,y:12}])).patch,
    {pool:{title:"Day",resetPosition:true}});
});

test("pool sorts visible versions naturally without moving saved stacks", () => {
  const items = [
    ["a", "video", "Take 1"], ["b", "image", "Take 10"],
    ["c", "audio", "Take 2"], ["d", "video", "Take 2"],
    ["e", "video", "Take 10"], ["f", "image", "Take 2"],
  ];
  const pool = {
    assets: items.map(([id, mediaKind]) => ({ id, mediaKind, relPath: id, tags: {} })),
    rows: items.map(([assetId, , title], i) => ({
      assetId, title, number: i + 1, model: "", clipIds: [], usedIn: [],
      group: i === 4 ? 1 : i + 1, version: i === 4 ? 2 : 1,
      x: 500 + i * 300, y: 750,
    })),
    active: { 1: "e" },
  };
  const original = structuredClone(pool);
  const view = (sort, query = "", kind = "all") => poolLayout(pool, 2, "all", query, null, kind, sort);
  const ids = result => result.cards.map(card => card.id);
  const manual = view("manual");
  assert.equal(manual.cards[0].canvasX, 500);
  assert.deepEqual(ids(view("kind")), ["d", "e", "f", "b", "c"]);
  assert.deepEqual(ids(view("name")), ["c", "d", "f", "b", "e"]);
  assert.deepEqual(ids(view("number")), ["b", "c", "d", "e", "f"]);
  assert.deepEqual(ids(view("name", "", "image")), ["f", "b"]);
  const filtered = view("kind", "V1");
  assert.deepEqual(ids(filtered), ["a", "d", "f", "b", "c"]);
  const sorted = view("kind");
  assert.equal(sorted.anchorIds.get("e"), "a");
  assert.deepEqual(sorted.cards.map(card => [card.canvasX, card.canvasY]),
    [[0, 0], [292, 0], [0, 252], [292, 252], [0, 504]]);
  assert.deepEqual(pool, original);
  assert.deepEqual(view("manual"), manual);
});
