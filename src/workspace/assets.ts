import type { Asset, AssetTags } from "../types";
import { sameTags } from "../imageTags.ts";

// Watchers can discover new assets. A response to a local edit must never
// restore a deleted card or replace unrelated fields from a stale snapshot.
export function changeAsset(assets: Asset[], id: string, changes: Partial<Asset>, expectedTags?: AssetTags) {
  const index = assets.findIndex(asset => asset.id === id);
  if (index === -1) return assets;
  if (expectedTags && !sameTags(assets[index].tags, expectedTags)) return assets;
  const next = assets.slice();
  next[index] = { ...assets[index], ...changes };
  return next;
}

export function receiveAsset(assets: Asset[], updated: Asset) {
  const index = assets.findIndex(asset => asset.id === updated.id);
  if (index === -1) return [...assets, updated];
  const next = assets.slice();
  next[index] = updated;
  return next;
}
