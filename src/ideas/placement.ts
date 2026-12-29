import type { Asset } from "../types";
import type { Point } from "./geometry";
import type { IdeaBoard, IdeaCard } from "./types";

export function placeIdeas(assets: Asset[] | string, center: Point, existing: IdeaCard[], dropped: boolean) {
  const items = typeof assets === "string" ? [assets] : assets;
  if (!items.length) return [];
  const columns = Math.min(4, Math.ceil(Math.sqrt(items.length)));
  const cards = items.map((item): IdeaCard => {
    const file = typeof item !== "string" ? item : null;
    const ratio = file?.width && file.height ? file.height / file.width : 9 / 16;
    return {
      id: crypto.randomUUID(), x: 0, y: 0,
      width: file ? 300 : 236,
      height: file ? file.mediaKind === "audio" ? 134 : Math.min(400, Math.max(124, 300 * ratio + 40)) : 172,
      color: "#fff2bb", text: typeof item === "string" ? item : "", mediaPath: file?.relPath ?? null,
    };
  });
  const pitch = Math.max(...cards.map(c => c.height)) + 22;
  const rows = Math.ceil(items.length / columns);
  cards.forEach((card, i) => {
    card.x = center.x - card.width / 2 + ((i % columns) - (columns - 1) / 2) * 322;
    card.y = center.y - card.height / 2 + (Math.floor(i / columns) - (rows - 1) / 2) * pitch;
  });
  // A drop targets a specific point. Offset repeated pastes so each can be picked up.
  if (!dropped) {
    for (let n = 0; n < 12 && cards.some(c =>
      existing.some(e => Math.abs(e.x - c.x) < 20 && Math.abs(e.y - c.y) < 20)); n++) {
      for (const c of cards) { c.x += 26; c.y += 26; }
    }
  }
  return cards;
}

export function appendIdeas(boards: IdeaBoard[], id: string, items: Asset[] | string, point: Point, dropped: boolean) {
  return boards.map(b => b.id !== id ? b : { ...b, cards: [...b.cards, ...placeIdeas(items, point, b.cards, dropped)] });
}
