import type { Asset, AssetTags } from "./types";

export type ImageTag = readonly [key: string, value: string];

export function sameTags(a: AssetTags, b: AssetTags) {
  return a === b || (Object.keys(a).length === Object.keys(b).length &&
    Object.entries(a).every(([key, value]) => Object.hasOwn(b, key) && b[key] === value));
}

// Use separate fields throughout. A value can contain "=".
export function imageTagOptions(assets: Asset[], includeAll = false) {
  const values = new Map<string, Set<string>>();
  for (const asset of assets) {
    if (!includeAll && asset.mediaKind !== "image") continue;
    for (const [key, value] of Object.entries(asset.tags)) {
      if (!values.has(key)) values.set(key, new Set());
      values.get(key)!.add(value);
    }
  }
  const sorted = [...values].sort(([a], [b]) => a.localeCompare(b));
  return new Map(sorted.map(([key, options]) => [key, [...options].sort((a, b) => a.localeCompare(b))]));
}

export function filterMedia(assets: Asset[], search: string, tag: ImageTag | null) {
  const q = search.trim().toLowerCase();
  if (!q && !tag) return assets;
  return assets.filter(asset => {
    const image = asset.mediaKind === "image";
    if (image && tag && (!Object.hasOwn(asset.tags, tag[0]) || asset.tags[tag[0]] !== tag[1])) return false;
    return !q || asset.relPath.toLowerCase().includes(q) || asset.note.toLowerCase().includes(q) ||
      (image && Object.entries(asset.tags).some(([k, v]) => `${k}=${v}`.toLowerCase().includes(q)));
  });
}

export function readTagRows(rows: { key: string; value: string }[]) {
  const tags = new Map<string, string>();
  for (const row of rows) {
    const key = row.key.trim();
    const value = row.value.trim();
    if (!key || !value) return { error: "Enter a key and value for each tag or remove the empty row." };
    if (key.includes("=")) return { error: "Use = only in the value of a tag." };
    if (tags.has(key)) return { error: `Only one value is allowed for “${key}”.` };
    tags.set(key, value);
  }
  return { tags: Object.fromEntries(tags) };
}
