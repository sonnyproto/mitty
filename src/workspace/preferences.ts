import { useCallback, useState } from "react";
import type { RecentProject } from "../components/ProjectsHome";

const RECENT_KEY = "mitty:recent-projects";
const TERMINAL_VISIBLE_KEY = "mitty:terminal-visible";

function loadTerminalVisibility() {
  try {
    return localStorage.getItem(TERMINAL_VISIBLE_KEY) !== "false";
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

export function useTerminalVisibility() {
  const [terminalVisible, setTerminalVisible] = useState(loadTerminalVisibility);
  const changeTerminalVisibility = (visible: boolean) => {
    setTerminalVisible(visible);
    try {
      localStorage.setItem(TERMINAL_VISIBLE_KEY, String(visible));
    } catch {
      // Keep the layout usable for this session if storage is unavailable.
    }
  };
  return { terminalVisible, changeTerminalVisibility };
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
