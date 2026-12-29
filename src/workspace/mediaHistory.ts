import type { PoolPatch, PoolRow } from "../pool";
import type { Asset } from "../types";
import { sameTags } from "../imageTags.ts";
import type { HistoryDirection } from "./historyShortcuts";

export type CardEdit = { pool: PoolPatch } | Pick<Asset, "canvasX" | "canvasY"> | Pick<Asset, "picked"> |
  Pick<Asset, "referenceRejected"> | Pick<Asset, "tags"> | Pick<Asset, "srtText">;

interface Change {
  scope: string;
  id: string;
  before: CardEdit;
  after: CardEdit;
  priorGroup?: string;
  nextGroup?: string;
}

// A stack edit can change the anchor even though the moved take keeps its own number.
// Compare membership and order as well as the fields touched by the gesture.
function groupState(row: PoolRow, rows: Iterable<PoolRow>) {
  return Array.from(rows).filter(r => r.group === row.group)
    .sort((a, b) => a.version - b.version).map(r => r.number).join(",");
}

function matches(asset: Asset, patch: CardEdit, row?: PoolRow) {
  if ("pool" in patch) return !!row && Object.entries(patch.pool).every(([key, value]) =>
    key === "resetPosition" ? row.x == null && row.y == null
      : key === "insertVersion" || key === "group" || row[key as keyof PoolRow] === value);
  if ("tags" in patch) return sameTags(asset.tags, patch.tags);
  return Object.entries(patch).every(([key, value]) => asset[key as keyof Asset] === value);
}

// Only retain the fields changed by a gesture, never media or preview data.
// Different views of a single act or library folder edit the same cards.
export class MediaHistory {
  private past: Change[] = [];
  private future: Change[] = [];

  record(scope: string, asset: Asset, after: CardEdit, row?: PoolRow,
      oldRows?: Map<string, PoolRow>, newRows?: PoolRow[]) {
    const previous: PoolPatch = {};
    let priorGroup: string | undefined, nextGroup: string | undefined;
    if ("pool" in after && row && after.pool.group != null && oldRows && newRows) {
      const next = newRows.find(r => r.assetId === asset.id);
      if (!next) return;
      priorGroup = groupState(row, oldRows.values());
      nextGroup = groupState(next, newRows);
      previous.group = Array.from(oldRows.values()).find(r => r.group === row.group && r.number !== row.number)?.number ?? row.number;
      if (previous.group !== row.number) previous.insertVersion = row.version;
    }
    if (priorGroup === nextGroup && matches(asset, after, row)) return;
    if ("pool" in after) {
      if (!row) return;
      if ("title" in after.pool) previous.title = row.title;
      if ("model" in after.pool) previous.model = row.model;
      if ("x" in after.pool || after.pool.resetPosition) {
        if (row.x == null || row.y == null) previous.resetPosition = true;
        else Object.assign(previous, { x: row.x, y: row.y });
      }
    }
    const before = "pool" in after ? { pool: previous } : "canvasX" in after ? { canvasX: asset.canvasX, canvasY: asset.canvasY }
      : "picked" in after ? { picked: asset.picked }
      : "referenceRejected" in after ? { referenceRejected: asset.referenceRejected }
      : "tags" in after ? { tags: asset.tags }
      : { srtText: asset.srtText };
    this.past.push({ scope, id: asset.id, before, after, priorGroup, nextGroup });
    if (this.past.length > 100) this.past.shift();
    this.future = this.future.filter(item => item.scope !== scope);
  }

  private find(scope: string, assets: Asset[], direction: HistoryDirection, rows?: Map<string, PoolRow>) {
    const source = direction === "undo" ? this.past : this.future;
    for (let index = source.length - 1; index >= 0; --index) {
      const item = source[index];
      if (item.scope !== scope) continue;
      const asset = assets.find(a => a.id === item.id);
      if (!asset) continue;
      // Never overwrite an external edit with an older step for the same card.
      const expected = direction === "undo" ? item.nextGroup : item.priorGroup;
      if (expected != null) {
        const row = rows?.get(item.id);
        if (!rows || !row || groupState(row, rows.values()) !== expected) return;
      }
      if (!matches(asset, direction === "undo" ? item.after : item.before, rows?.get(item.id))) return;
      return { source, index, item, asset };
    }
  }

  can(scope: string, assets: Asset[], direction: HistoryDirection, rows?: Map<string, PoolRow>) {
    return !!this.find(scope, assets, direction, rows);
  }

  step(scope: string, assets: Asset[], direction: HistoryDirection, rows?: Map<string, PoolRow>) {
    const found = this.find(scope, assets, direction, rows);
    if (!found) return;
    const { source, index, item, asset } = found;
    source.splice(index, 1);
    const target = direction === "undo" ? this.future : this.past;
    target.push(item);
    if (target.length > 100) target.shift();
    return { asset, patch: direction === "undo" ? item.before : item.after };
  }

  forget(id: string) {
    this.past = this.past.filter(change => change.id !== id);
    this.future = this.future.filter(change => change.id !== id);
  }
}
