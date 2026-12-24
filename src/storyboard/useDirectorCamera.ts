import { useLayoutEffect, useRef, useState, type PointerEvent } from "react";
import { useEditing } from "../control";
import { frameBoxes, zoomAt, type Box, type Point } from "./geometry";
import type { Camera } from "../types";

interface Gesture {
  pointer: number;
  start: Point;
  camera: Camera;
  box?: Box;
  index: number;
}

export function useDirectorCamera(boxes: Box[], selected: number, commit: (i: number, at: Point) => void) {
  const stage = useRef<HTMLDivElement>(null);
  const [viewport, setViewport] = useState({ width: 0, height: 0 });
  const [camera, setCamera] = useState<Camera>({ x: 0, y: 0, zoom: 1 });
  const drag = useRef<Gesture | null>(null);
  const [moving, setMoving] = useState<{ index: number; at: Point } | null>(null);
  const [panning, setPanning] = useState(false);
  useEditing(!!moving);

  function frame(target: Box[], top = false) {
    const el = stage.current!;
    setCamera(frameBoxes(target, el.clientWidth, el.clientHeight - 34, top));
  }
  function zoom(factor: number) {
    const center = { x: viewport.width / 2, y: viewport.height / 2 };
    setCamera(prev => zoomAt(prev, center, prev.zoom * factor));
  }
  function cancel() {
    drag.current = null;
    setMoving(null);
    setPanning(false);
  }
  useLayoutEffect(() => {
    const el = stage.current!;
    // Show a short run on opening, without reducing the director's notes to
    // miniature type just because an act has many shots or a distant panel.
    const opening = boxes.slice(selected, selected + 3);
    while (opening.length > 1 && frameBoxes(opening, el.clientWidth, el.clientHeight - 34).zoom < 0.78) opening.pop();
    frame(opening, boxes.length > opening.length);
    let size = { width: el.clientWidth, height: el.clientHeight };
    setViewport(size);
    const observer = new ResizeObserver(() => {
      const next = { width: el.clientWidth, height: el.clientHeight };
      const deltaX = (next.width - size.width) / 2, deltaY = (next.height - size.height) / 2;
      setCamera(prev => ({ ...prev, x: prev.x + deltaX, y: prev.y + deltaY }));
      setViewport(next);
      size = next;
    });
    observer.observe(el);

    const anchor = (e: MouseEvent) => {
      const rect = el.getBoundingClientRect();
      return { x: Number.isFinite(e.clientX) ? e.clientX - rect.left : rect.width / 2,
        y: Number.isFinite(e.clientY) ? e.clientY - rect.top : rect.height / 2 };
    };
    let pinch = 0;
    function wheel(e: WheelEvent) {
      if (e.target instanceof HTMLTextAreaElement && e.target === document.activeElement &&
        e.target.scrollHeight > e.target.clientHeight && !e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      if (drag.current || pinch || el.querySelector(".board-ink :active")) return;
      const unit = e.deltaMode === 1 ? 16 : 1;
      if (e.ctrlKey || e.metaKey) {
        const point = anchor(e), factor = Math.exp(-e.deltaY * unit * 0.008);
        setCamera(prev => zoomAt(prev, point, prev.zoom * factor));
      } else {
        setCamera(prev => ({ ...prev, x: prev.x - e.deltaX * unit, y: prev.y - e.deltaY * unit }));
      }
    }
    // macOS WebKit sends trackpad magnification as gesture events. Other
    // WebViews use a control-wheel event, handled above.
    function gesture(event: Event) {
      event.preventDefault();
      const e = event as MouseEvent & { scale: number };
      if (event.type === "gestureend") { pinch = 0; return; }
      if (event.type === "gesturestart") { pinch = e.scale || 1; return; }
      if (!pinch || !e.scale || drag.current) return;
      const point = anchor(e), factor = e.scale / pinch;
      pinch = e.scale;
      setCamera(prev => zoomAt(prev, point, prev.zoom * factor));
    }
    const gestures = ["gesturestart", "gesturechange", "gestureend"];
    el.addEventListener("wheel", wheel, { passive: false });
    gestures.forEach(name => el.addEventListener(name, gesture, { passive: false }));
    return () => {
      observer.disconnect();
      el.removeEventListener("wheel", wheel);
      gestures.forEach(name => el.removeEventListener(name, gesture));
    };
  }, []);

  function start(e: PointerEvent<HTMLDivElement>) {
    if (!e.isPrimary || drag.current || (e.button !== 0 && e.button !== 1)) return;
    const target = e.target as Element;
    if (e.button === 0 && target.closest("input,textarea,button,[data-drawing=true]")) return;
    const strip = e.button === 0 && target.closest<HTMLElement>("[data-shot-index]");
    const index = strip ? Number(strip.dataset.shotIndex) : -1;
    e.preventDefault();
    e.currentTarget.focus({ preventScroll: true });
    drag.current = { pointer: e.pointerId, start: { x: e.clientX, y: e.clientY },
      camera, box: boxes[index], index };
    e.currentTarget.setPointerCapture(e.pointerId);
    if (!strip) setPanning(true);
  }
  function update(e: PointerEvent<HTMLDivElement>, end: boolean) {
    const g = drag.current;
    if (!g || g.pointer !== e.pointerId) return;
    const dx = e.clientX - g.start.x, dy = e.clientY - g.start.y;
    if (!g.box) setCamera({ ...g.camera, x: g.camera.x + dx, y: g.camera.y + dy });
    else if (Math.hypot(dx, dy) >= 4 && boxes[g.index] === g.box) {
      const at = { x: Math.round(g.box.x + dx / g.camera.zoom), y: Math.round(g.box.y + dy / g.camera.zoom) };
      if (end) commit(g.index, at);
      else setMoving({ index: g.index, at });
    } else setMoving(null);
    if (end) cancel();
  }
  return { stage, viewport, camera, moving, panning, frame, zoom, cancel,
    handlers: { onPointerDown: start, onPointerMove: (e: PointerEvent<HTMLDivElement>) => update(e, false),
      onPointerUp: (e: PointerEvent<HTMLDivElement>) => update(e, true),
      onPointerCancel: cancel, onLostPointerCapture: cancel },
  };
}
