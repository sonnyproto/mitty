import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";
import { useProjectScope, type Scope } from "../workspace/ProjectScope";
import { shotMarks, type Shots } from "../shots";
import type { Asset, TimelineClip } from "../types";

// Rust keeps the result on disk. This only avoids asking again for a source
// that several clips and the source list share.
const MAX_SOURCES = 500;
type Entry = Shots | "failed";
const known = new Map<string, Entry>();
const pending = new Set<string>();
const listeners = new Map<string, { version: number; callbacks: Set<() => void> }>();
let version = 0;

const keyOf = (project: string, { id, mtimeMs, sizeBytes }: Asset) => `${project}/${id}_${mtimeMs}_${sizeBytes}`;

// Only the rows using this source and their own project's counter need a refresh.
function notify(key: string) {
  version++;
  for (const id of [key, key.slice(0, key.indexOf("/"))]) {
    const group = listeners.get(id);
    if (!group) continue;
    group.version = version;
    group.callbacks.forEach(changed => changed());
  }
}

function useVersion(key: string | null) {
  const subscribe = useCallback((changed: () => void) => {
    if (!key) return () => {};
    const group = listeners.get(key) ?? { version, callbacks: new Set<() => void>() };
    listeners.set(key, group);
    group.callbacks.add(changed);
    return () => {
      group.callbacks.delete(changed);
      if (!group.callbacks.size) listeners.delete(key);
    };
  }, [key]);
  return useSyncExternalStore(subscribe, () => key ? listeners.get(key)?.version ?? version : 0);
}

function get(key: string) {
  return pending.has(key) ? "loading" : known.get(key);
}

function put(key: string, entry: Entry) {
  pending.delete(key);
  known.set(key, entry);
  for (const old of known.keys()) {
    if (known.size <= MAX_SOURCES) break;
    known.delete(old);
    notify(old);
  }
  notify(key);
}

function find(api: Scope["api"], key: string, asset: Asset) {
  const entry = get(key);
  if (entry && entry !== "failed") return;
  known.delete(key);
  pending.add(key);
  notify(key);
  api.assetShots(asset).then(shots => put(key, shots), () => put(key, "failed"));
}

/** The shots of a video, looked up when first wanted. A failure is tried again next time. */
export function useShots(asset: Asset | undefined): Entry | "loading" | null {
  const { api, key: project } = useProjectScope();
  const key = asset ? keyOf(project, asset) : null;
  useVersion(key);
  // Tags, picks and positions replace the asset object too. The key does not change.
  useEffect(() => { if (asset && key) find(api, key, asset); }, [api, key]);
  return key ? get(key) ?? null : null;
}

/** How many cuts are marked on these clips, for the toolbar. */
export function useShotCount(clips: readonly TimelineClip[], assets: ReadonlyMap<string, Asset>, shown: boolean) {
  const { key } = useProjectScope();
  const revision = useVersion(shown ? key : null);
  return useMemo(() => {
    let count = 0, loading = false, failed = false;
    if (shown) for (const clip of clips) {
      const asset = assets.get(clip.assetId);
      const entry = asset?.mediaKind === "video" ? get(keyOf(key, asset)) : undefined;
      if (entry === "loading") loading = true;
      else if (entry === "failed") failed = true;
      else if (entry) count += shotMarks(clip, entry.cuts).length;
    }
    return { count, loading, failed };
  }, [key, clips, assets, shown, revision]);
}
