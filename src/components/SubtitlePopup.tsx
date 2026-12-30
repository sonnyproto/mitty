import { useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useProjectActive, useProjectScope } from "../workspace/ProjectScope";

interface Props {
  role: "menu" | "dialog";
  label: string;
  title: string;
  button: ReactNode;
  className: string;
  disabled?: boolean;
  children: (close: () => void) => ReactNode;
}

// Both transport popups escape the monitor's clipping but stay in the owning project.
export function SubtitlePopup({ role, label, title, button, className, disabled, children }: Props) {
  const { portalHost } = useProjectScope();
  const active = useProjectActive();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const id = useId();
  const close = () => {
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
  };

  useLayoutEffect(() => {
    if (!open) return;
    if (!active || disabled) { setOpen(false); return; }
    const anchor = trigger.current!;
    const popup = panel.current!;
    function place() {
      const rect = anchor.getBoundingClientRect();
      const above = rect.top - popup.offsetHeight - 6;
      const top = above >= 8 ? above : Math.min(rect.bottom + 6, innerHeight - popup.offsetHeight - 8);
      popup.style.top = Math.max(8, top) + "px";
      popup.style.left = Math.max(8, Math.min(rect.right, innerWidth - 8) - popup.offsetWidth) + "px";
    }
    place();
    const resize = new ResizeObserver(place);
    resize.observe(popup);
    const events = new AbortController();
    const options = { signal: events.signal, capture: true };
    function dismiss(event: Event) {
      if (!popup.contains(event.target as Node) && !anchor.contains(event.target as Node)) setOpen(false);
    }
    window.addEventListener("pointerdown", dismiss, options);
    window.addEventListener("focusin", dismiss, options);
    window.addEventListener("resize", place, options);
    const current = popup.querySelector<HTMLElement>('[aria-checked="true"], input:checked');
    (current ?? popup.querySelector<HTMLElement>("button:enabled, input:enabled"))?.focus();
    return () => {
      events.abort();
      resize.disconnect();
    };
  }, [open, active, disabled]);

  return <>
    <button type="button" ref={trigger} className={"tb-btn " + className} disabled={disabled}
      title={title} aria-label={label} aria-expanded={open} aria-haspopup={role} aria-controls={open ? id : undefined}
      onClick={() => setOpen(!open)}
      onKeyDown={e => {
        if (e.key === "ArrowDown" || e.key === "ArrowUp") {
          e.preventDefault();
          e.stopPropagation();
          setOpen(true);
        }
      }}>{button}</button>
    {open && createPortal(<div ref={panel} id={id} className="cc-popup" role={role} aria-label={label}
      onKeyDown={e => {
        e.stopPropagation();
        if (e.key === "Escape" || (role === "menu" && e.key === "Tab")) {
          e.preventDefault();
          close();
        } else if (role === "menu") {
          const items = [...e.currentTarget.querySelectorAll<HTMLButtonElement>("button:enabled")];
          const index = items.indexOf(document.activeElement as HTMLButtonElement);
          const next = e.key === "Home" ? 0 : e.key === "End" ? items.length - 1
            : e.key === "ArrowDown" ? (index + 1) % items.length
            : e.key === "ArrowUp" ? (index + items.length - 1) % items.length : null;
          if (next === null) return;
          e.preventDefault();
          items[next]?.focus();
        }
      }}>{children(close)}</div>, portalHost)}
  </>;
}
