import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useProjectScope } from "./ProjectScope";
import { ClipTree } from "../clipOutline";
import type { ClipOutline } from "../types";
import type { Navigation } from "./useNavigation";
import type { Project } from "./useProject";

// Which clips play inside others, read from their timelines. One read at a
// time: an edit made during a read asks for one more when it returns.
export function useClips({ projectRoot, isCurrent }: Project, { activeEpisode }: Navigation, report: (message: string) => void) {
  const { api, saving } = useProjectScope();
  const [outline, setOutline] = useState<ClipOutline | null>(null);
  const pending = useRef(new Set<string>());
  const target = useRef(activeEpisode);
  const state = useRef<"idle" | "reading" | "stale">("idle");
  useLayoutEffect(() => { target.current = activeEpisode; }, [activeEpisode]);
  const refresh = useCallback(async () => {
    if (state.current !== "idle") {
      state.current = "stale";
      return;
    }
    do {
      const episode = target.current;
      if (!episode || !isCurrent()) break;
      state.current = "reading";
      try {
        const next = await api.clipOutline(projectRoot, episode);
        if (state.current === "reading" && isCurrent() && target.current?.id === episode.id) setOutline(next);
      } catch (err) {
        // A rename can retire the episode while its old outline is loading.
        if (state.current === "reading" && isCurrent() && target.current === episode) report(String(err));
      }
    } while ((state.current as string) === "stale");
    state.current = "idle";
  }, [api, projectRoot, isCurrent, report]);
  useEffect(() => { void refresh(); }, [refresh, activeEpisode]);
  const tree = useMemo(() => activeEpisode && new ClipTree(activeEpisode, outline), [activeEpisode, outline]);

  const setArchived = useCallback((name: string, archived: boolean) => {
    const episode = activeEpisode;
    if (!episode || !isCurrent() || target.current?.id !== episode.id || !tree?.top.includes(name)) return;
    const row = tree.row(name);
    const key = episode.id + "/" + name;
    if (!!row?.archived === archived || pending.current.has(key)) return;
    pending.current.add(key);
    void saving(api.setClipArchived(episode, name, archived)).then(() => {
      if (!isCurrent() || target.current?.id !== episode.id) return;
      setOutline(current => current?.episode === episode.id ? {
        ...current,
        clips: current.clips.map(clip => clip.name === name ? { ...clip, archived } : clip),
      } : current);
      // Discard a read started before this save. New clips can also appear
      // in the project tree before their first outline row arrives.
      if (state.current !== "idle" || !row) void refresh();
    }).catch(error => {
      if (isCurrent()) report(String(error));
    }).finally(() => pending.current.delete(key));
  }, [activeEpisode, api, isCurrent, refresh, report, saving, tree]);
  return { tree, refresh, setArchived };
}
