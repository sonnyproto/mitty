import { useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { Trash2 } from "lucide-react";
import { useProjectActive, useProjectScope } from "../workspace/ProjectScope";

interface Props {
  x: number;
  y: number;
  label: string;
  close: () => void;
  remove: () => void;
}

// Keep the popup at normal UI scale even when the canvas is zoomed out.
export function ShotMenu({ x, y, label, close, remove }: Props) {
  const foreground = useProjectActive();
  const { portalHost } = useProjectScope();
  const menu = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!foreground) { close(); return; }
    const el = menu.current!;
    el.style.left = Math.max(6, Math.min(x, window.innerWidth - el.offsetWidth - 6)) + "px";
    el.style.top = Math.max(6, Math.min(y, window.innerHeight - el.offsetHeight - 6)) + "px";
    el.querySelector("button")!.focus({ preventScroll: true });
    function outside(event: Event) {
      if (!el.contains(event.target as Node)) close();
    }
    window.addEventListener("pointerdown", outside, true);
    window.addEventListener("wheel", close, true);
    window.addEventListener("resize", close);
    window.addEventListener("blur", close);
    return () => {
      window.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("wheel", close, true);
      window.removeEventListener("resize", close);
      window.removeEventListener("blur", close);
    };
  }, [foreground, x, y, close]);

  if (!foreground) return null;
  return createPortal(<div className="shot-menu" role="menu" aria-label={label} ref={menu}
    onBlur={close} onContextMenu={event => event.preventDefault()}
    onKeyDown={event => {
      if (event.key === "Escape") {
        event.preventDefault();
        close();
      } else if (event.ctrlKey || event.metaKey) close();
    }}>
    <button role="menuitem" aria-haspopup="dialog" onMouseDown={event => event.preventDefault()}
      onClick={() => { close(); remove(); }}>
      <Trash2 size={15} />Delete {label}
    </button>
  </div>, portalHost);
}
