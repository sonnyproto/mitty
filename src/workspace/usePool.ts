import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { LIBRARY_CAMERA } from "./useNavigation";
import { useProjectScope } from "./ProjectScope";
import { inPool, poolCounts, poolLayout, poolRowsFor, type PoolFilter, type PoolPatch, type PoolRow, type PoolSort } from "../pool";
import type { Asset } from "../types";
import type { Navigation } from "./useNavigation";
import type { Project } from "./useProject";

const EMPTY: PoolRow[] = [];

export function usePool({ assets, isCurrent, projectRoot }: Project,
    { nav, activeEpisode: ep, search, imageTag, setSelectedId, setCamera }: Navigation,
    report: (error: string | null) => void) {
  const { api } = useProjectScope();
  const open = nav.kind === "pool";
  const id = ep?.id;
  const clip = "act" in nav ? nav.act : undefined;
  const episodeAssets = useMemo(() => ep ? assets.filter(a => inPool(ep, a.relPath)) : [], [ep, assets]);
  const members = useMemo(() => JSON.stringify([ep?.acts, episodeAssets.map(a => a.id)]), [ep, episodeAssets]);
  const [snapshot, setSnapshot] = useState<{ id: string; rows: PoolRow[] }>();
  const episodeRows = snapshot && snapshot.id === id ? snapshot.rows : EMPTY;
  const counts = useMemo(() => poolCounts(episodeRows), [episodeRows]);
  const rows = useMemo(() => poolRowsFor(episodeRows, nav, id), [episodeRows, nav, id]);
  const byId = useMemo(() => new Map(rows.map(row => [row.assetId, row])), [rows]);
  const poolAssets = useMemo(() => byId.size ? episodeAssets.filter(a => byId.has(a.id)) : [], [episodeAssets, byId]);
  const latest = useRef(0);
  const activeId = useRef<string | undefined>(id);
  useLayoutEffect(() => {
    activeId.current = id;
    return () => { activeId.current = undefined; latest.current++; };
  }, [id]);

  // Subscribe once per episode. Clip switches use the same snapshot, while
  // imports and cut/storyboard edits can change both membership and usage.
  const refresh = useRef<() => void>(() => {});
  const read = useCallback(() => refresh.current(), []);
  useEffect(() => {
    if (!id) return;
    let alive = true;
    let ready = false;
    let timer = 0;
    const load = async () => {
      if (!alive || !isCurrent() || activeId.current !== id) return;
      const token = ++latest.current;
      try {
        const result = await api.poolList(id);
        if (alive && token === latest.current && isCurrent()) setSnapshot({ id, rows: result });
      } catch (err) {
        if (alive && token === latest.current && isCurrent()) report(String(err));
      }
    };
    const schedule = () => {
      if (!alive || !ready) return;
      window.clearTimeout(timer);
      timer = window.setTimeout(load, 80);
    };
    refresh.current = schedule;
    const listeners = [
      api.onPoolChanged(changed => { if (changed === id) schedule(); }),
      api.onCutChanged(schedule),
      api.onStoryboardChanged(root => { if (root === projectRoot) schedule(); }),
    ];
    void Promise.all(listeners).then(() => { ready = true; void load(); });
    return () => {
      alive = false;
      window.clearTimeout(timer);
      for (const listener of listeners) void listener.then(stop => stop());
    };
  }, [api, id, isCurrent, projectRoot, report]);
  useEffect(read, [read, members]);

  const [active, setActive] = useState<Record<number, string>>({});
  const [filter, setFilter] = useState<PoolFilter>("all");
  const [sort, setSort] = useState<PoolSort>("manual");
  const [kind, setKind] = useState<Asset["mediaKind"] | "all">("all");
  const [columns, setColumns] = useState(3);
  const controls = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    setFilter("all");
    setKind("all");
    setActive({});
  }, [id, clip]);
  useLayoutEffect(() => {
    const parent = controls.current?.parentElement;
    if (!open || !parent) return;
    const resize = () => setColumns(Math.max(1, Math.floor((parent.clientWidth - 24) / 292)));
    const observer = new ResizeObserver(resize);
    observer.observe(parent);
    resize();
    return () => observer.disconnect();
  }, [open]);
  // Reframe reordered or filtered results after a long pan.
  useLayoutEffect(() => {
    if (!open) return;
    setCamera(LIBRARY_CAMERA);
    setSelectedId(null);
  }, [open, id, clip, filter, sort, kind, imageTag, search, setCamera, setSelectedId]);
  const layout = useMemo(() => poolLayout({ rows: open ? rows : EMPTY, assets: open ? poolAssets : [], active },
    columns, filter, search, imageTag, kind, sort),
    [open, poolAssets, rows, active, columns, filter, search, imageTag, kind, sort]);
  const setVersion = useCallback((group: number, assetId: string) => {
    setActive(prev => ({ ...prev, [group]: assetId }));
    setSelectedId(assetId);
  }, [setSelectedId]);
  const save = useCallback(async (assetId: string, patch: PoolPatch) => {
    if (!id || !open || nav.episodeId !== id || !isCurrent()) throw new Error("The episode changed. Reopen the pool.");
    const token = activeId.current === id ? ++latest.current : null;
    const result = await api.poolEdit(id, assetId, patch);
    if (isCurrent() && latest.current === token) setSnapshot({ id, rows: result });
    return poolRowsFor(result, nav, id);
  }, [api, id, nav, open, isCurrent]);
  const filtered = !!(search.trim() || imageTag || filter !== "all" || kind !== "all");
  return { rows, byId, assets: poolAssets, open, active, setVersion, save, filter, setFilter, filtered,
    kind, setKind, sort, setSort, controls, ...layout, ...counts, read, loading: open && snapshot?.id !== id };
}
