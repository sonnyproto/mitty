import { useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { useProjectActive, useProjectScope } from "../workspace/ProjectScope";

export interface ClipMenuTarget {
  name: string;
  anchor: HTMLElement;
  x: number;
  y: number;
}

export function ClipMenu({ target, actions, close }: {
  target: ClipMenuTarget;
  actions: [string, () => void][];
  close: () => void;
}) {
  const { portalHost } = useProjectScope();
  const active = useProjectActive();
  const menu = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = menu.current!;
    if (!active || !target.anchor.isConnected) return close();
    const rect = target.anchor.getBoundingClientRect();
    el.style.left = Math.max(6, Math.min(target.x || rect.left, innerWidth - el.offsetWidth - 6)) + "px";
    el.style.top = Math.max(6, Math.min(target.y || rect.bottom, innerHeight - el.offsetHeight - 6)) + "px";
    el.querySelector("button")?.focus({ preventScroll: true });
    const events = new AbortController();
    const options = { signal: events.signal, capture: true };
    window.addEventListener("pointerdown", event => {
      if (!el.contains(event.target as Node)) close();
    }, options);
    window.addEventListener("scroll", event => {
      if (event.target !== el) close();
    }, options);
    window.addEventListener("blur", close, options);
    window.addEventListener("resize", close, options);
    return () => events.abort();
  }, [target, active, close]);
  return createPortal(
    <div className="asset-file-menu clip-menu" ref={menu} role="menu" aria-label="Clip actions"
      onContextMenu={e => e.preventDefault()}
      onKeyDown={e => {
        e.stopPropagation();
        if (e.key === "Escape" || e.key === "Tab") {
          e.preventDefault();
          close();
          target.anchor.focus({ preventScroll: true });
        } else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
          e.preventDefault();
          const items = [...e.currentTarget.querySelectorAll("button")];
          const index = items.indexOf(document.activeElement as HTMLButtonElement);
          items[(index + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]?.focus();
        }
      }}>
      {actions.map(([label, act]) => <button type="button" role="menuitem" key={label}
        onClick={() => { close(); act(); }}>{label}</button>)}
    </div>, portalHost);
}
