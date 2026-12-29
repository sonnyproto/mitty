import { useEffect, useSyncExternalStore } from "react";
import { api } from "../api";
import { shotMarks, type Shots } from "../shots";
import type { Asset, TimelineClip } from "../types";

// Rust keeps the result on disk. This only avoids asking again for a source
// that several clips and the source list share.
const MAX_SOURCES = 500;
type Entry = Shots | "loading" | "failed";
const known = new Map<string, Entry>();
const listeners = new Set<() => void>();
let version = 0;

const keyOf = ({ id, mtimeMs, sizeBytes }: Asset) => `${id}_${mtimeMs}_${sizeBytes}`;

function put(key: string, entry: Entry) {
  known.delete(key);
  known.set(key, entry);
  for (const [old, value] of known) {
    if (known.size <= MAX_SOURCES) break;
    if (value !== "loading") known.delete(old);
  }
  version++;
  listeners.forEach(changed => changed());
}

function find(asset: Asset) {
  const key = keyOf(asset);
  const entry = known.get(key);
  if (entry && entry !== "failed") return;
  put(key, "loading");
  api.assetShots(asset).then(shots => put(key, shots), () => put(key, "failed"));
}

function subscribe(changed: () => void) {
  listeners.add(changed);
  return () => { listeners.delete(changed); };
}

/** The shots of a video, looked up when first wanted. A failure is tried again next time. */
export function useShots(asset: Asset | undefined): Entry | null {
  const key = asset ? keyOf(asset) : null;
  const entry = useSyncExternalStore(subscribe, () => key ? known.get(key) ?? null : null);
  // Tags, picks and positions replace the asset object too. The key does not change.
  useEffect(() => { if (asset) find(asset); }, [key]);
  return entry;
}

/** How many cuts are marked on these clips, for the toolbar. */
export function useShotCount(clips: readonly TimelineClip[], assets: ReadonlyMap<string, Asset>, shown: boolean) {
  useSyncExternalStore(subscribe, () => shown ? version : 0);
  let count = 0, loading = false, failed = false;
  if (shown) for (const clip of clips) {
    const asset = assets.get(clip.assetId);
    const entry = asset?.mediaKind === "video" ? known.get(keyOf(asset)) : undefined;
    if (entry === "loading") loading = true;
    else if (entry === "failed") failed = true;
    else if (entry) count += shotMarks(clip, entry.cuts).length;
  }
  return { count, loading, failed };
}
