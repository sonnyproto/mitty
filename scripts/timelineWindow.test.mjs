import { strict as assert } from "node:assert";
import test from "node:test";
import { TimelineIndex, indexClips, timelineWindow } from "../src/timelineWindow.ts";
import { activeClip, nextSpanIndex } from "../src/timeline.ts";
import { episodeDrag } from "../src/episodeBlocks.ts";

const clip = (id, startSec, durationSec, track = "v1") => ({ id, startSec, durationSec, track });

test("horizontal scrolling shares a padded window across several frames and refreshes it on zoom", () => {
  const window = timelineWindow(610.5, 800, 80);
  assert.deepEqual(timelineWindow(799.9, 800, 80), window);
  assert.ok(window.start * 80 <= 610.5 - 200);
  assert.ok(window.end * 80 >= 799.9 + 800 + 200);
  assert.ok(timelineWindow(800, 800, 80).start > window.start);
  assert.equal(timelineWindow(610.5, 800, 160).end, window.end / 2);
  assert.equal(timelineWindow(-20, 800, 80).start, 0);
});

test("a long overlapping item does not force a full scan when zoomed into a distant section", () => {
  let reads = 0;
  const items = Array.from({ length: 50_000 }, (_, i) => ({
    id: String(i), get startSec() { reads++; return i; }, endSec: i + 0.6,
  }));
  items.push({ id: "long", startSec: 0, endSec: 50_000 });
  const index = new TimelineIndex(items);
  reads = 0;
  const result = index.visible(timelineWindow(4_900_000, 800, 100));
  assert.ok(result.includes(items.at(-1)));
  assert.ok(result.length < 20);
  assert.ok(reads < 250, `${reads} timing reads for a distant viewport`);
  reads = 0;
  assert.deepEqual(index.at(49_005.3), [items[49_005], items.at(-1)]);
  assert.ok(reads < 150, `${reads} timing reads for one clock sample`);
  assert.deepEqual(index.at(49_005.6), [items.at(-1)]);
});

test("Fit limits subpixel DOM cells to painted columns and preserves exact lookup and keyboard pins", () => {
  for (const n of [2_000, 20_000, 100_000]) {
    const items = Array.from({ length: n }, (_, i) => clip(String(i), i * 3, 3));
    const index = new TimelineIndex(items);
    const scale = 600 / (n * 3);
    const cells = index.visible(timelineWindow(0, 650, scale));
    const topmost = new Map(items.map(c => [Math.round(c.startSec * scale), c]));
    assert.equal(cells.length, 601);
    for (const cell of cells) assert.equal(topmost.get(Math.round(cell.startSec * scale)), cell);
    assert.deepEqual(index.at(0), [items[0]]);
    assert.deepEqual(index.at(3), [items[1]]);
    const firstCell = topmost.get(0);
    assert.equal(index.hit(firstCell, 0, scale), items[0]);
    assert.equal(index.hit(firstCell, 3.4, scale), items[1]);
    assert.deepEqual(index.at(3 * n), []);
    const pinned = index.project(cells, items.slice(0, 2));
    assert.deepEqual(pinned.slice(0, 2), items.slice(0, 2));
    assert.equal(new Set(pinned).size, pinned.length);
  }
});

test("visible and tentative clips preserve original stacking order, linked identity and independent durations", () => {
  const left = clip("L", 30, 5);
  const pair = { ...clip("V", 4, 5), linkId: "pair" };
  const linked = { ...clip("A", 5, 4, "a1"), linkId: "pair" };
  const under = clip("U", 0, 32);
  const items = [left, pair, linked, under];
  const index = indexClips(items);
  assert.deepEqual(index.linked(linked), [pair, linked]);
  assert.deepEqual(index.linked(left), [left]);
  assert.equal(index.duration([{ ...left, startSec: 0 }]), 32);
  assert.equal(index.duration([{ ...linked, startSec: 60 }]), 64);
  const moved = { ...pair, startSec: 28 };
  const viewport = timelineWindow(3000, 200, 100);
  const cells = index.v1.project(index.v1.visible(viewport), [moved]);
  assert.deepEqual(cells, [left, moved, under]);
  const tentative = [left, moved, linked, under];
  for (let i = 0; i < 80; i++) {
    assert.equal(index.v1.at(i / 2, [moved])[0] ?? null, activeClip(tentative, null, "v1", i / 2));
  }
  assert.equal(index.v1.get("V"), pair);
  assert.equal(index.v1.at(4)[0], pair);
});

test("an episode drag uses the full saved order even with most blocks unmounted", () => {
  let reads = 0;
  const sections = Array.from({ length: 10_000 }, (_, i) => ({
    act: String(i), get startSec() { reads++; return i * 3; }, durationSec: 3,
  }));
  const index = new TimelineIndex(sections);
  const end = index.visible(timelineWindow(2_998_000, 800, 100));
  assert.ok(end.length < 10);
  assert.ok(index.project(end, [sections[0]]).includes(sections[0]));
  const drag = episodeDrag(sections.map(s => s.act), sections, "0");
  reads = 0;
  assert.deepEqual(drag.drop(29_997), { index: 9_998, timeSec: 29_997 });
  assert.ok(reads < 30);
});

test("lookahead follows visible spans through gaps, boundaries and a resumed covered clip", () => {
  const spans = [[1, 2, 1], [2, 3, 0], [3, 4, 1], [6, 7, 2]];
  for (const [time, index] of [[0, 0], [1, 1], [2, 2], [2.9, 2], [3, 3], [4, 3], [5.9, 3], [6, 4], [20, 4]]) {
    assert.equal(nextSpanIndex(spans, time), index);
  }
  assert.equal(nextSpanIndex([], 0), 0);
});

test("a new or moving S1 cue retains its inspector position and neighbours without rebuilding S1", () => {
  const cues = [0, 1, 2, 2, 4].map((startSec, id) => ({ id: String(id), startSec, endSec: startSec + 1 }));
  const index = new TimelineIndex(cues);
  for (const id of ["0", "2", "4", "new"]) {
    for (const startSec of [0, 0.5, 1, 2, 2.1, 4, 7]) {
      const draft = { id, startSec, endSec: startSec + 1 };
      const ordered = cues.map(c => c.id === id ? draft : c);
      if (id === "new") ordered.push(draft);
      ordered.sort((a, b) => a.startSec - b.startSec);
      const i = ordered.indexOf(draft);
      assert.deepEqual(index.neighbours(draft), {
        index: i, count: ordered.length, before: ordered[i - 1], after: ordered[i + 1],
      });
    }
  }
});

test("fades reuse timing and link lookups, trims repair only the affected tree path", () => {
  let reads = 0;
  const clips = Array.from({ length: 30_000 }, (_, i) => ({
    id: String(i), linkId: String(i >>> 1), track: i % 2 ? "a1" : "v1",
    get startSec() { reads++; return i; }, durationSec: 1,
  }));
  const first = indexClips(clips);
  const next = clips.slice();
  const i = 12_000;
  const faded = next[i] = { ...next[i], fadeOutSec: 0.7 };
  reads = 0;
  const second = first.replace(next, [[i, faded]]);
  assert.ok(reads < 5, "a fade must not read other clips' times");
  assert.equal(second.a1, first.a1);
  assert.equal(second.a2, first.a2);
  assert.equal(second.v1.get(faded.id), faded);
  assert.equal(second.v1.at(i)[0], faded);
  assert.equal(second.v1.visible(timelineWindow(i * 10, 700, 10)).find(c => c.id === faded.id), faded);
  assert.equal(first.v1.at(i)[0], clips[i]);
  assert.equal(second.byId.get(faded.id), faded);
  assert.equal(second.linked(next[i + 1])[0], faded);
  assert.equal(first.linked(clips[i + 1])[0], clips[i]);

  const trimmed = next.slice();
  const longer = trimmed[i] = { ...faded, durationSec: 25_000 };
  reads = 0;
  const third = second.replace(trimmed, [[i, longer]]);
  assert.ok(reads < 200, `${reads} timing reads for a trim`);
  assert.equal(third.duration([]), 37_000);
  assert.equal(third.duration([faded]), 30_000);
  assert.equal(third.v1.hit(longer, i, 100), longer);
  assert.deepEqual(third.v1.at(32_000), [longer]);
  assert.deepEqual(second.v1.at(32_000), []);
  assert.equal(third.a1, second.a1);
});

test("sparse linked moves, ties and crossed overlaps agree with a cold index", () => {
  const clips = Array.from({ length: 192 }, (_, i) => ({
    ...clip(String(i), (i * 13) % 29, 0.5 + (i % 11), ["v1", "a1", "a2"][i % 3]),
    linkId: String(Math.floor(i / 3)),
  }));
  let items = clips, index = indexClips(items);
  for (let n = 0; n < 60; n++) {
    const next = items.slice();
    const changes = [n, 140 - n, 190 - n].map((i, k) => {
      next[i] = { ...items[i], startSec: (n + k * 11) % 31, durationSec: 1 + n % 5 };
      return [i, next[i]];
    });
    const cold = indexClips(next);
    const updated = index.replace(next, changes);
    for (const track of ["v1", "a1", "a2"]) {
      for (const scale of [0.12, 120]) {
        const viewport = timelineWindow(10 * scale, 800, scale);
        assert.deepEqual(updated[track].visible(viewport), cold[track].visible(viewport));
      }
      for (let at = 0; at < 40; at += 0.5) {
        assert.deepEqual(updated[track].at(at), cold[track].at(at));
      }
    }
    const preview = updated.linked(next[n]).map(c => ({ ...c, startSec: 0 }));
    const skip = new Set(preview.map(c => c.id));
    assert.equal(updated.duration(preview), Math.max(...next.filter(c => !skip.has(c.id)).concat(preview)
      .map(c => c.startSec + c.durationSec)));
    items = next;
    index = updated;
  }
  const unlinked = items.slice();
  unlinked[1] = { ...items[1], linkId: null };
  const final = index.replace(unlinked, [[1, unlinked[1]]]);
  assert.deepEqual(final.linked(unlinked[0]), [unlinked[0], unlinked[2]]);
  assert.deepEqual(final.linked(unlinked[1]), [unlinked[1]]);
  assert.deepEqual(index.linked(items[0]), items.slice(0, 3));
});
