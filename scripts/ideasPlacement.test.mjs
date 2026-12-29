import { strict as assert } from "node:assert";
import test from "node:test";
import { appendIdeas, placeIdeas } from "../src/ideas/placement.ts";

const center = { x: 550, y: 460 };
const image = { relPath: "ideas/media/window.png", mediaKind: "image", width: 1600, height: 900 };
const audio = { relPath: "ideas/media/wind.wav", mediaKind: "audio" };
const blank = id => ({ id, name: id, cards: [], strokes: [], links: [] });

test("place mixed media in a centered grid with fresh IDs, room for captions and no overlap", () => {
  const cards = placeIdeas([image, audio, image, { ...image, width: 20, height: 80 }], center, [], false);
  assert.equal(new Set(cards.map(c => c.id)).size, 4);
  assert.equal(cards[0].width / (cards[0].height - 40), 16 / 9);
  assert.equal(cards[1].mediaPath, audio.relPath);
  for (const a of cards) for (const b of cards) {
    assert.ok(a === b || a.x + a.width < b.x || a.y + a.height < b.y || b.x + b.width < a.x || b.y + b.height < a.y);
  }
});

test("copying the same file offsets cards but deliberate drops stay at the pointer", () => {
  const [first] = placeIdeas([image], center, [], false);
  const [next] = placeIdeas([image], center, [first], false);
  assert.notEqual(first.x, next.x);
  const [dropped] = placeIdeas([image], center, [first, next], true);
  assert.equal(dropped.x + dropped.width / 2, center.x);
  assert.equal(dropped.y + dropped.height / 2, center.y);
});

test("late imports target the original board, retain new notes and never recreate a deleted board", () => {
  const boards = [blank("one"), blank("two")];
  const note = "https://example.com/shot\n光线";
  const before = appendIdeas(boards, "one", note, center, false);
  const result = appendIdeas(before, "one", [image], center, false);
  assert.equal(result[1], boards[1]);
  assert.equal(result[0].cards[0].text, note);
  assert.equal(result[0].cards.length, 2);
  assert.equal(before[0].cards.length, 1);
  assert.deepEqual(appendIdeas([boards[1]], "one", [image], center, false), [boards[1]]);
});
