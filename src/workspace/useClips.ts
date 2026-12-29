import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { api } from "../api";
import { ClipTree } from "../clipOutline";
import type { ClipOutline } from "../types";
import type { Navigation } from "./useNavigation";
import type { Project } from "./useProject";

// Which clips play inside others, read from their timelines. One read at a
// time: an edit made during a read asks for one more when it returns.
export function useClips({ projectRoot, isCurrent }: Project, { activeEpisode }: Navigation, report: (message: string) => void) {
  const [outline, setOutline] = useState<ClipOutline | null>(null);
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
        if (isCurrent() && target.current?.id === episode.id) setOutline(next);
      } catch (err) {
        // A rename can retire the episode while its old outline is loading.
        if (isCurrent() && target.current === episode) report(String(err));
      }
    } while ((state.current as string) === "stale");
    state.current = "idle";
  }, [projectRoot, isCurrent, report]);
  useEffect(() => { void refresh(); }, [refresh, activeEpisode]);
  const tree = useMemo(() => activeEpisode && new ClipTree(activeEpisode, outline), [activeEpisode, outline]);
  return { tree, refresh };
}
