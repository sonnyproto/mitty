import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { LIBRARY_CAMERA } from "./useNavigation";
import { api } from "../api";
import { inPool, poolLayout, type PoolFilter, type PoolPatch, type PoolRow, type PoolSort } from "../pool";
import type { Asset } from "../types";
import type { Navigation } from "./useNavigation";
import type { Project } from "./useProject";

const EMPTY: PoolRow[] = [];

export function usePool({ assets, isCurrent, projectRoot }: Project,
    { nav, activeEpisode, search, imageTag, setSelectedId, setCamera }: Navigation,
    report: (error: string | null) => void) {
  const open = nav.kind === "pool";
  const enabled = open || nav.kind === "cut" || nav.kind === "act";
  const ep = enabled ? activeEpisode : null;
  const id = ep?.id;
  const poolAssets = useMemo(() => ep ? assets.filter(a => inPool(ep, a.relPath)) : [], [ep, assets]);
  const members = useMemo(() => JSON.stringify(poolAssets.map(a => a.id)), [poolAssets]);
  const [snapshot, setSnapshot] = useState<{ id: string; rows: PoolRow[] }>();
  const rows = snapshot?.id === id && snapshot ? snapshot.rows : EMPTY;
  const byId = useMemo(() => new Map(rows.map(row => [row.assetId, row])), [rows]);
  const latest = useRef(0);
  const read = useCallback(async () => {
    if (!id || !isCurrent()) return;
    const token = ++latest.current;
    try {
      const result = await api.poolList(id);
      if (token === latest.current && isCurrent()) setSnapshot({ id, rows: result });
    } catch (err) {
      if (token === latest.current && isCurrent()) report(String(err));
    }
  }, [id, isCurrent, report]);

  useEffect(() => {
    if (!id) return;
    let alive = true;
    const refresh = () => { if (alive) void read(); };
    const listeners = [api.onPoolChanged(changed => { if (changed === id) refresh(); })];
    if (open) listeners.push(api.onCutChanged(refresh), api.onStoryboardChanged(root => {
      if (root === projectRoot) refresh();
    }));
    void Promise.all(listeners).then(refresh);
    return () => {
      alive = false;
      latest.current++;
      for (const listener of listeners) void listener.then(stop => stop());
    };
  }, [id, read, open, projectRoot, members, ep]);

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
  }, [id]);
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
  }, [open, filter, sort, kind, imageTag, search, setCamera, setSelectedId]);
  const layout = useMemo(() => poolLayout({ rows: open ? rows : EMPTY, assets: poolAssets, active },
    columns, filter, search, imageTag, kind, sort),
    [open, poolAssets, rows, active, columns, filter, search, imageTag, kind, sort]);
  const setVersion = useCallback((group: number, assetId: string) => {
    setActive(prev => ({ ...prev, [group]: assetId }));
    setSelectedId(assetId);
  }, [setSelectedId]);
  const save = useCallback(async (assetId: string, patch: PoolPatch) => {
    if (!id || !isCurrent()) throw new Error("The episode changed. Reopen the pool.");
    const token = ++latest.current;
    const result = await api.poolEdit(id, assetId, patch);
    if (isCurrent() && latest.current === token) setSnapshot({ id, rows: result });
    return result;
  }, [id, isCurrent]);
  const filtered = !!(search.trim() || imageTag || filter !== "all" || kind !== "all");
  return { rows, byId, assets: poolAssets, open, active, setVersion, save, filter, setFilter, filtered,
    kind, setKind, sort, setSort, controls, ...layout, read, loading: open && snapshot?.id !== id };
}
