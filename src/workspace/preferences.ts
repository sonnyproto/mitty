import { useCallback, useState, useSyncExternalStore } from "react";
import type { RecentProject } from "../components/ProjectsHome";

const RECENT_KEY = "mitty:recent-projects";
const terminal = visibilityStore("mitty:terminal-visible");
const shots = visibilityStore("mitty:shots-visible");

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

// Storage events do not fire in the window that made the change. Notify
// every mounted workspace, including ones behind the foreground tab.
function visibilityStore(key: string) {
  let visible = loadVisibility(key);
  const listeners = new Set<() => void>();
  function subscribe(listener: () => void) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }
  function change(next: boolean) {
    if (visible === next) return;
    visible = next;
    try {
      localStorage.setItem(key, String(next));
    } catch {
      // Keep the layout usable for this session if storage is unavailable.
    }
    listeners.forEach(listener => listener());
  }
  return { subscribe, snapshot: () => visible, change };
}

export function useTerminalVisibility() {
  const terminalVisible = useSyncExternalStore(terminal.subscribe, terminal.snapshot);
  return { terminalVisible, changeTerminalVisibility: terminal.change };
}

/** Whether the timeline shows the shots inside each video. */
export function useShotVisibility() {
  const showShots = useSyncExternalStore(shots.subscribe, shots.snapshot);
  return { showShots, changeShowShots: shots.change };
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
