import type { Camera } from "../types";
import type { IdeaBoard, IdeaCard, IdeaStroke } from "./types";

export type Point = { x: number; y: number };
type Box = Point & { width: number; height: number };
export type Selection = { kind: "card" | "link" | "stroke"; id: string };

export function toBoard(point: Point, camera: Camera) {
  return { x: (point.x - camera.x) / camera.zoom, y: (point.y - camera.y) / camera.zoom };
}

// Keep room for the floating toolbars above and below the board.
export function fitIdeas(cards: Box[], strokes: IdeaStroke[], width: number, height: number): Camera {
  let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity;
  function include(x: number, y: number) {
    left = Math.min(x, left);
    right = Math.max(x, right);
    top = Math.min(y, top);
    bottom = Math.max(y, bottom);
  }
  for (const card of cards) {
    include(card.x, card.y);
    include(card.x + card.width, card.y + card.height);
  }
  for (const { points } of strokes) for (const [x, y] of points) include(x, y);
  if (!Number.isFinite(left)) return { x: 0, y: 0, zoom: 1 };
  const zoom = Math.max(.001, Math.min(1, Math.max(32, width - 80) / Math.max(1, right - left),
    Math.max(32, height - 158) / Math.max(1, bottom - top)));
  return { zoom, x: (width - (left + right) * zoom) / 2, y: (height - (top + bottom) * zoom) / 2 };
}

export function cardAt(cards: IdeaCard[], point: Point) {
  for (let i = cards.length - 1; i >= 0; i--) {
    const card = cards[i];
    if (point.x >= card.x && point.x <= card.x + card.width &&
        point.y >= card.y && point.y <= card.y + card.height) return card;
  }
}

// Array order is the stacking order. Selection alone must never create history.
export function bringForward(cards: IdeaCard[], card: IdeaCard) {
  if (cards.at(-1) === card) return cards;
  return [...cards.filter(item => item.id !== card.id), card];
}

export function withoutItem(board: IdeaBoard, item: Selection): IdeaBoard {
  if (item.kind === "stroke") return { ...board, strokes: board.strokes.filter(s => s.id !== item.id) };
  if (item.kind === "link") return { ...board, links: board.links.filter(l => l.id !== item.id) };
  return {
    ...board,
    cards: board.cards.filter(c => c.id !== item.id),
    links: board.links.filter(l => l.from !== item.id && l.to !== item.id),
  };
}

export function resizeCard(card: IdeaCard, dx: number, dy: number): IdeaCard {
  if (!card.mediaPath) return { ...card,
    width: Math.max(148, Math.min(4096, card.width + dx)),
    height: Math.max(110, Math.min(4096, card.height + dy)),
  };
  // Drag along the media diagonal, keeping caption height independent of scale.
  const w = card.width, h = Math.max(1, card.height - 40);
  const scale = Math.min(4096 / Math.max(w, h),
    Math.max(140 / w, 64 / h, 1 + (dx * w + dy * h) / (w * w + h * h)));
  return { ...card, width: w * scale, height: h * scale + 40 };
}

export function connector(a: Box, b: Box) {
  const ax = a.x + a.width / 2, ay = a.y + a.height / 2;
  const bx = b.x + b.width / 2, by = b.y + b.height / 2;
  const horizontal = Math.abs(bx - ax) - (a.width + b.width) / 2;
  const vertical = Math.abs(by - ay) - (a.height + b.height) / 2;
  if (horizontal >= vertical) {
    const dir = bx < ax ? -1 : 1;
    const x = ax + dir * (a.width / 2 + 4), x2 = bx - dir * (b.width / 2 + 8);
    const mid = (x + x2) / 2;
    return `M${x},${ay} C${mid},${ay} ${mid},${by} ${x2},${by}`;
  }
  const dir = by < ay ? -1 : 1;
  const y = ay + dir * (a.height / 2 + 4), y2 = by - dir * (b.height / 2 + 8);
  const mid = (y + y2) / 2;
  return `M${ax},${y} C${ax},${mid} ${bx},${mid} ${bx},${y2}`;
}
