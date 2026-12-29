import { createContext, useContext, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { blocksPageShortcut, historyShortcut, modalOpen, type HistoryDirection } from "./historyShortcuts";
import { useNativeHistory } from "./useNativeHistory";
import { useProjectActive, useProjectScope } from "./ProjectScope";

export interface PageHistory {
  canUndo: boolean;
  canRedo: boolean;
  undo(): void;
  redo(): void;
  // A cut can queue a shortcut behind an edit whose save hasn't returned yet.
  shortcut?(direction: HistoryDirection): void;
}

type Slot = PageHistory | null;
type Register = React.Dispatch<React.SetStateAction<Slot>>;
const Registration = createContext<{ page: Register; profile: Register } | null>(null);
const ActiveHistory = createContext<{ page: Slot; profile: Slot }>({ page: null, profile: null });

export function PageHistoryProvider({ children }: { children: ReactNode }) {
  const [page, setPage] = useState<Slot>(null);
  const [profile, setProfile] = useState<Slot>(null);
  const registration = useMemo(() => ({ page: setPage, profile: setProfile }), []);
  return <Registration.Provider value={registration}>
    <ActiveHistory.Provider value={{ page, profile }}>{children}</ActiveHistory.Provider>
  </Registration.Provider>;
}

// The All canvas has an embedded profile as well as media. It only takes
// precedence while the filmmaker is typing inside the profile.
export function usePageHistory(history: Slot, embeddedProfile = false) {
  const register = useContext(Registration)?.[embeddedProfile ? "profile" : "page"];
  const latest = useRef(history);
  useLayoutEffect(() => { latest.current = history; });
  const canUndo = history?.canUndo;
  const canRedo = history?.canRedo;
  useLayoutEffect(() => {
    if (!register || canUndo == null || canRedo == null) return;
    const binding: PageHistory = {
      canUndo, canRedo,
      undo: () => latest.current?.undo(),
      redo: () => latest.current?.redo(),
      shortcut(direction) {
        const active = latest.current;
        if (active?.shortcut) active.shortcut(direction);
        else if (direction === "undo" ? active?.canUndo : active?.canRedo) active?.[direction]();
      },
    };
    register(binding);
    return () => register(active => active === binding ? null : active);
  }, [register, canUndo, canRedo]);
}

export function useHistoryControls() {
  const scope = useProjectScope();
  const active = useProjectActive();
  const { page, profile } = useContext(ActiveHistory);
  const { native, composing } = useNativeHistory();
  const documentFocused = active && !!document.activeElement?.matches("textarea[data-history-field]") &&
    scope.element.contains(document.activeElement);
  const history = documentFocused ? profile ?? page : native ?? page;

  useLayoutEffect(() => {
    if (!active) return;
    const keydown = (event: KeyboardEvent) => {
      const direction = historyShortcut(event);
      if (!direction || event.defaultPrevented || event.isComposing || event.keyCode === 229 || composing) return;
      const target = event.target instanceof Element ? event.target : document.activeElement;
      const field = target?.matches("textarea[data-history-field]");
      // Leave ordinary text controls, xterm and dialogs to their own key handlers.
      if (field ? modalOpen(scope.element) : blocksPageShortcut(event, scope.element, true)) return;
      event.preventDefault();
      if (!event.repeat) (field ? profile ?? page : page)?.shortcut?.(direction);
    };
    window.addEventListener("keydown", keydown);
    return () => window.removeEventListener("keydown", keydown);
  }, [active, scope, page, profile, composing]);

  return composing ? null : history;
}
