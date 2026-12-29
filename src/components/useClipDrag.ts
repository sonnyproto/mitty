import { useLayoutEffect, useRef, type PointerEvent as ReactPointerEvent } from "react";
import { folderLabel } from "../storyTree";
import { useProjectScope } from "../workspace/ProjectScope";
import type { EpisodeInfo, ReorderActs } from "../types";

// Keep desktop file drops enabled. Capture within the current tree only,
// leaving the other projects and the Episode cut's own order list alone.
export function useClipDrag(ep: EpisodeInfo, visible: string[], reorder: ReorderActs,
    setArchived: (name: string, archived: boolean) => void) {
  const scope = useProjectScope();
  const cancel = useRef<() => void>();
  useLayoutEffect(() => () => cancel.current?.(), [ep.id]);

  return (name: string, archived: boolean) => (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (!event.isPrimary || event.button !== 0 || event.shiftKey || event.ctrlKey || event.metaKey) return;
    const source = event.currentTarget;
    const tree = source.closest<HTMLElement>(".episode-tree");
    const scroll = tree?.closest<HTMLElement>(".sb-scroll");
    if (!tree || !scroll) return;
    cancel.current?.();
    const { pointerId, clientX, clientY } = event;
    const origin = source.closest<HTMLElement>(".sb-item-row")!;
    const controller = new AbortController();
    const options = { signal: controller.signal, capture: true };
    let endEditing: (() => void) | undefined;
    let hover: HTMLElement | null = null;
    let destination: "archive" | "restore" | "order" | null = null;
    let label: HTMLDivElement | undefined;
    let frame = 0;
    let x = clientX, y = clientY;

    const mark = (element: HTMLElement | null, action: typeof destination = null, edge?: string) => {
      if (hover !== element) hover?.removeAttribute("data-drop");
      hover = element;
      destination = action;
      if (hover) hover.dataset.drop = edge ?? "inside";
    };
    const locate = () => {
      const hit = document.elementFromPoint(x, y);
      if (!tree.contains(hit)) return mark(null);
      const archive = hit?.closest<HTMLElement>(".tree-archive");
      if (archive) return archived ? mark(null) : mark(archive, "archive");
      const list = hit?.closest<HTMLElement>(".tree-active-clips");
      if (!list) return mark(null);
      if (archived) return mark(list, "restore");
      const row = hit?.closest<HTMLElement>("[data-clip-name]")?.querySelector<HTMLElement>("[data-act-row]");
      const to = visible.indexOf(row?.dataset.actRow ?? "");
      const from = visible.indexOf(name);
      if (!row || to < 0 || from < 0 || to === from) return mark(null);
      mark(row, "order", to < from ? "before" : "after");
    };
    const tick = () => {
      frame = 0;
      if (label) label.style.transform = `translate3d(${x + 12}px, ${y + 10}px, 0)`;
      const rect = scroll.getBoundingClientRect();
      if (x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom) {
        const before = scroll.scrollTop;
        if (y < rect.top + 24) scroll.scrollTop -= 10;
        else if (y > rect.bottom - 24) scroll.scrollTop += 10;
        if (scroll.scrollTop !== before) frame = requestAnimationFrame(tick);
      }
      locate();
    };
    const clear = () => {
      controller.abort();
      cancel.current = undefined;
      cancelAnimationFrame(frame);
      endEditing?.();
      label?.remove();
      origin.classList.remove("is-clip-dragging");
      delete tree.dataset.dragging;
      mark(null);
      if (source.hasPointerCapture(pointerId)) source.releasePointerCapture(pointerId);
    };
    cancel.current = clear;
    const move = (e: PointerEvent) => {
      if (e.pointerId !== pointerId) return;
      x = e.clientX;
      y = e.clientY;
      if (!endEditing) {
        if (Math.hypot(x - clientX, y - clientY) < 5) return;
        endEditing = scope.begin();
        label = document.createElement("div");
        label.className = "clip-drag-label";
        label.setAttribute("aria-hidden", "true");
        label.textContent = folderLabel("act", name);
        scope.portalHost.append(label);
        tree.dataset.dragging = archived ? "restore" : "archive";
        origin.classList.add("is-clip-dragging");
        // Swallow the click following a drag, but never a later real click.
        const swallow = (click: MouseEvent) => { click.preventDefault(); click.stopPropagation(); };
        tree.addEventListener("click", swallow, { once: true, capture: true });
        controller.signal.addEventListener("abort", () =>
          setTimeout(() => tree.removeEventListener("click", swallow, true), 0), { once: true });
      }
      if (!frame) frame = requestAnimationFrame(tick);
    };
    window.addEventListener("pointermove", move, options);
    window.addEventListener("pointerup", e => {
      if (e.pointerId !== pointerId) return;
      if (!endEditing || !source.isConnected || scope.element.inert) return clear();
      x = e.clientX;
      y = e.clientY;
      locate();
      const action = destination;
      const target = hover?.dataset.actRow;
      clear();
      if (action === "order" && target) reorder(ep, name, target);
      else if (action === "archive" || action === "restore") setArchived(name, action === "archive");
    }, options);
    window.addEventListener("pointercancel", clear, options);
    window.addEventListener("blur", clear, { signal: controller.signal });
    source.addEventListener("lostpointercapture", clear, options);
    window.addEventListener("keydown", e => {
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); clear(); }
    }, options);
    // A WebView may have already released the pointer, in which case the
    // window listeners above still handle cancellation and in-window moves.
    try { source.setPointerCapture(pointerId); } catch { /* No active pointer. */ }
  };
}
