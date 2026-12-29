import { useEffect, useLayoutEffect, useRef } from "react";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { tabShortcut } from "./projectTabs";

interface Actions {
  cycle: (step: 1 | -1) => void;
  close: () => void;
  beforeExit: () => Promise<boolean>;
}

// Register the sole window-close listener at the top of the tree. Even a
// stale StrictMode listener must prevent Tauri's automatic destroy.
export function useTabShortcuts(actions: Actions) {
  const current = useRef(actions);
  const gesture = useRef({ composing: false, pointer: false });
  useLayoutEffect(() => { current.current = actions; });
  useEffect(() => {
    let live = true;
    const target = getCurrentWindow();
    const exit = target.onCloseRequested(async event => {
      if (!live || !await current.current.beforeExit()) event.preventDefault();
    });
    const menu = listen("mitty:close-tab", () => { if (live) current.current.close(); });
    const state = gesture.current;
    const down = () => { state.pointer = true; };
    const up = () => { state.pointer = false; };
    const start = () => { state.composing = true; };
    const end = () => { state.composing = false; };
    const key = (event: KeyboardEvent) => {
      const intent = tabShortcut(event);
      if (!intent || state.composing) return;
      event.preventDefault();
      event.stopPropagation();
      if (intent === "close") {
        if (!event.repeat) current.current.close();
      } else current.current.cycle(intent === "next" ? 1 : -1);
    };
    const controller = new AbortController();
    const capture = { capture: true, signal: controller.signal };
    window.addEventListener("keydown", key, capture);
    window.addEventListener("compositionstart", start, capture);
    window.addEventListener("compositionend", end, capture);
    window.addEventListener("pointerdown", down, capture);
    window.addEventListener("pointerup", up, capture);
    window.addEventListener("pointercancel", up, capture);
    window.addEventListener("dragstart", down, capture);
    window.addEventListener("dragend", up, capture);
    window.addEventListener("blur", up, { signal: controller.signal });
    return () => {
      live = false;
      controller.abort();
      for (const registration of [exit, menu]) void registration.then(stop => stop());
    };
  }, []);
  return gesture;
}
