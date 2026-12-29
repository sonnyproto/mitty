import { useCallback, useState } from "react";
import type { RecentProject } from "../components/ProjectsHome";

const RECENT_KEY = "mitty:recent-projects";
const TERMINAL_VISIBLE_KEY = "mitty:terminal-visible";
const SHOTS_VISIBLE_KEY = "mitty:shots-visible";

function loadVisibility(key: string) {
  try {
    return localStorage.getItem(key) !== "false";
  } catch {
    return true;
  }
}

function loadRecentProjects(): RecentProject[] {
  try {
    const raw = localStorage.getItem(RECENT_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveRecentProjects(list: RecentProject[]) {
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(list.slice(0, 12)));
  } catch {
    // ignore storage quota
  }
}

function useVisibility(key: string) {
  const [visible, setVisible] = useState(() => loadVisibility(key));
  const change = useCallback((next: boolean) => {
    setVisible(next);
    try {
      localStorage.setItem(key, String(next));
    } catch {
      // Keep the layout usable for this session if storage is unavailable.
    }
  }, [key]);
  return [visible, change] as const;
}

export function useTerminalVisibility() {
  const [terminalVisible, changeTerminalVisibility] = useVisibility(TERMINAL_VISIBLE_KEY);
  return { terminalVisible, changeTerminalVisibility };
}

/** Whether the timeline shows the shots inside each video. */
export function useShotVisibility() {
  const [showShots, changeShowShots] = useVisibility(SHOTS_VISIBLE_KEY);
  return { showShots, changeShowShots };
}

export function useRecentProjects() {
  const [recentProjects, setRecentProjects] = useState(loadRecentProjects);
  const recordRecent = useCallback((projectPath: string) => {
    const name =
      projectPath.split(/[/\\]/).filter(Boolean).pop() ?? projectPath;
    setRecentProjects((prev) => {
      const next: RecentProject[] = [
        { name, path: projectPath, lastOpened: Date.now() },
        ...prev.filter((p) => p.path !== projectPath),
      ];
      saveRecentProjects(next);
      return next;
    });
  }, []);

  const handleRemoveRecent = useCallback((projectPath: string) => {
    setRecentProjects((prev) => {
      const next = prev.filter((p) => p.path !== projectPath);
      saveRecentProjects(next);
      return next;
    });
  }, []);
  return { recentProjects, recordRecent, handleRemoveRecent };
}
