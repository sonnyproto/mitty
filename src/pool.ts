import type { Asset, EpisodeInfo, NavSection } from "./types";
import type { ImageTag } from "./imageTags";

export type PoolRow = {
  assetId: string;
  number: number;
  title: string;
  model: string;
  group: number;
  version: number;
  clipIds: string[];
  usedIn: string[];
  x?: number;
  y?: number;
};
export type PoolPatch = { title?: string; model?: string; group?: number; insertVersion?: number; x?: number; y?: number; resetPosition?: boolean };
export type PoolCards = {
  sort: PoolSort;
  rows: PoolRow[];
  matching: ReadonlySet<string>;
  active: Record<number, string>;
  setVersion: (group: number, assetId: string) => void;
  edit: (assetId: string, patch: PoolPatch) => Promise<void>;
  assets: Asset[];
};

export type PoolFilter = "all" | "favorites" | "unused";
export type PoolSort = "manual" | "kind" | "name" | "number";

const kindOrder = { video: 0, image: 1, audio: 2 };
const byTitle = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

export function poolFolder(ep: EpisodeInfo) {
  return ep.implicitRoot ? "episode-generations" : "episodes/" + ep.id + "/generations";
}

export function inPool(ep: EpisodeInfo, path: string) {
  if (path.startsWith(poolFolder(ep) + "/")) return true;
  const prefix = (ep.implicitRoot ? "" : "episodes/" + ep.id + "/") + "acts/";
  return path.startsWith(prefix) && ep.acts.includes(path.slice(prefix.length).split("/", 1)[0]);
}

// Original sees the whole episode. The pool without a clip contains unassigned takes.
export function poolRowsFor(rows: PoolRow[], nav: NavSection, episodeId?: string) {
  if (!("episodeId" in nav) || nav.episodeId !== episodeId) return [];
  if (nav.kind === "cut" && nav.scope === "original") return rows;
  if (nav.kind !== "pool" && nav.kind !== "act" && !(nav.kind === "cut" && nav.scope === "act")) return [];
  const { act } = nav;
  return rows.filter(row => act ? row.clipIds.includes(act) : !row.clipIds.length);
}

// The sidebar counts individual takes even when several share a stack.
export function poolCounts(rows: PoolRow[]) {
  const countsByClip = new Map<string, number>();
  let unassignedCount = 0;
  for (const { clipIds } of rows) {
    if (!clipIds.length) unassignedCount++;
    for (const id of clipIds) countsByClip.set(id, (countsByClip.get(id) ?? 0) + 1);
  }
  return { countsByClip, unassignedCount };
}

export function poolLabel(row: PoolRow) {
  return "#" + String(row.number).padStart(3, "0") + " " + row.title;
}

export function matchesPoolSearch(asset: Asset, row: PoolRow | undefined, query: string) {
  const fields = [asset.relPath, asset.note, ...Object.entries(asset.tags).map(pair => pair.join("="))];
  if (row) fields.push(poolLabel(row), row.model, ...row.usedIn, "V" + row.version);
  const haystack = fields.join(" ").toLowerCase();
  return query.toLowerCase().trim().split(/\s+/).every(word => haystack.includes(word));
}

// A manual stack uses its anchor's slot. Automatic sorting follows the displayed
// version and never changes the saved positions.
export function poolLayout(pool: Pick<PoolCards, "assets" | "rows" | "active">, columns: number,
    filter: PoolFilter, query: string, tag: ImageTag | null, kind: Asset["mediaKind"] | "all",
    sort: PoolSort = "manual") {
  const byId = new Map(pool.assets.map(a => [a.id, a]));
  const anchors = new Map<number, PoolRow>();
  const matching = new Set<string>();
  const visible = new Map<number, PoolRow>();
  const favorites = new Set<number>(), unused = new Set<number>();
  for (const row of pool.rows) {
    const asset = byId.get(row.assetId);
    if (!asset) continue;
    if (row.number === row.group || !anchors.has(row.group)) anchors.set(row.group, row);
    if (asset.picked) favorites.add(row.group);
    if (!row.usedIn.length) unused.add(row.group);
    if ((filter === "favorites" && !asset.picked) || (filter === "unused" && row.usedIn.length) ||
        (tag && asset.tags[tag[0]] !== tag[1]) || (kind !== "all" && asset.mediaKind !== kind) ||
        (query.trim() && !matchesPoolSearch(asset, row, query))) continue;
    matching.add(row.assetId);
    const previous = visible.get(row.group);
    const choice = pool.active[row.group];
    if (!previous || choice === row.assetId ||
        (previous.assetId !== choice && row.version < previous.version)) visible.set(row.group, row);
  }

  const compact = sort !== "manual" || !!(query.trim() || tag || filter !== "all" || kind !== "all");
  const reserved = new Set<number>();
  const items = [...visible.values()].sort((a, b) => {
    if (sort === "manual") return anchors.get(a.group)!.number - anchors.get(b.group)!.number;
    if (sort === "number") return a.number - b.number;
    if (sort === "kind") {
      const order = kindOrder[byId.get(a.assetId)!.mediaKind] - kindOrder[byId.get(b.assetId)!.mediaKind];
      if (order) return order;
    }
    return byTitle.compare(a.title, b.title) || a.number - b.number;
  });
  const width = 292, height = 252;
  const cols = Math.max(1, columns);
  if (!compact) for (const {x, y} of anchors.values()) {
    if (x == null || y == null) continue;
    const col = Math.floor(x / width), line = Math.floor(y / height);
    for (let i = col; i <= col + 1; i++) for (let j = line; j <= line + 1; j++) {
      if (i >= 0 && i < cols && j >= 0 && Math.abs(x - i * width) < 276 && Math.abs(y - j * height) < 244)
        reserved.add(j * cols + i);
    }
  }
  let slot = 0;
  const anchorIds = new Map<string, string>();
  const cards = items.map(item => {
    const anchor = anchors.get(item.group)!;
    const asset = byId.get(item.assetId)!;
    anchorIds.set(asset.id, anchor.assetId);
    if (!compact && anchor.x != null && anchor.y != null) return { ...asset, canvasX: anchor.x, canvasY: anchor.y };
    while (reserved.has(slot)) slot++;
    const cell = slot++;
    return { ...asset, canvasX: cell % cols * width, canvasY: Math.floor(cell / cols) * height };
  });
  return { cards, anchorIds, matching, counts: { all: anchors.size, favorites: favorites.size, unused: unused.size } };
}
