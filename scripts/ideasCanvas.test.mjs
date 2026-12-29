import assert from "node:assert/strict";
import test from "node:test";
import {
  bringForward, cardAt, connector, fitIdeas, resizeCard, toBoard, withoutItem,
} from "../src/ideas/geometry.ts";

const note = { id: "a", x: -35, y: 76, width: 180, height: 128, text: "Idea", color: "#fff2bb" };
const photo = { ...note, id: "b", x: 100, y: 20, width: 320, height: 220, mediaPath: "ideas/media/photo.png" };
const ink = { id: "i", color: "#222222", width: 3, points: [[-1000, 850], [2000, -900]] };

test("fit includes offscreen marks, centers mixed boards and preserves editing space", () => {
  assert.deepEqual(fitIdeas([], [], 1000, 600), { x: 0, y: 0, zoom: 1 });
  const box = fitIdeas([note], [], 1000, 600);
  assert.equal(box.zoom, 1);
  assert.deepEqual(toBoard({ x: 500, y: 300 }, box), { x: 55, y: 140 });
  const mixed = fitIdeas([note, photo], [ink], 900, 500);
  assert.ok(mixed.zoom < 1 && mixed.zoom > 0);
  for (const [x, y] of ink.points) {
    const sx = mixed.x + mixed.zoom * x, sy = mixed.y + mixed.zoom * y;
    assert.ok(sx >= 39 && sx <= 861 && sy >= 78 && sy <= 422);
  }
});

test("topmost item wins overlap hit tests and drag creates a single replacement", () => {
  const at = { x: 106, y: 112 }, cards = [note, photo];
  assert.equal(cardAt(cards, at), photo);
  assert.equal(cardAt(cards, { x: -100, y: 200 }), undefined);
  assert.equal(bringForward(cards, photo), cards);
  const front = bringForward(cards, note);
  assert.equal(cardAt(front, at), note);
  assert.equal(cardAt(cards, at), photo);
  assert.deepEqual(bringForward(front, { ...photo, x: 55 }), [note, { ...photo, x: 55 }]);
});

test("notes resize independently and resizing media protects its proportions above the caption", () => {
  assert.deepEqual(resizeCard(note, 70, 0), { ...note, width: 250 });
  for (const [dx, dy] of [[100, 350], [-500, -500], [0, 420], [99999, 100]]) {
    const next = resizeCard(photo, dx, dy);
    assert.ok(Math.abs(next.width / (next.height - 40) - 16 / 9) < .0001);
    assert.ok(next.width >= 140 && next.width <= 4096);
    assert.equal(next.mediaPath, photo.mediaPath);
  }
});

test("arrow endpoints follow cards and never divide by zero when overlapping", () => {
  assert.equal(connector(note, { ...note, x: 245 }), "M149,140 C193,140 193,140 237,140");
  assert.doesNotMatch(connector(note, note), /Infinity|NaN/);
  assert.notEqual(connector(note, photo), connector(photo, note));
});

test("removal is immutable and drops only associated connectors, never referenced media", () => {
  const links = [
    { id: "1", from: "a", to: "b" }, { id: "2", from: "b", to: "c" }, { id: "3", from: "c", to: "a" },
  ];
  const copy = { ...photo, id: "c" };
  const board = { id: "test", name: "Board", cards: [note, photo, copy], strokes: [ink], links };
  const next = withoutItem(board, { kind: "card", id: "b" });
  assert.deepEqual(next.cards, [note, copy]);
  assert.deepEqual(next.links, [links[2]]);
  assert.deepEqual(board.cards, [note, photo, copy]);
  assert.equal(next.strokes, board.strokes);
  assert.deepEqual(withoutItem(next, { kind: "stroke", id: "i" }), { ...next, strokes: [] });
  assert.deepEqual(withoutItem(next, { kind: "link", id: "3" }), { ...next, links: [] });
});
