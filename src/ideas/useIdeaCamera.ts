import { useLayoutEffect, useRef, useState } from "react";
import type { Camera } from "../types";
import { zoomAt } from "../storyboard/geometry";
import type { IdeaBoard } from "./types";
import { fitIdeas } from "./geometry";

export function useIdeaCamera(board: IdeaBoard, initial: Camera | undefined,
  onCamera: (camera: Camera) => void, locked: boolean) {
  const stage = useRef<HTMLDivElement>(null);
  const [camera, setCamera] = useState<Camera>(() => initial ?? { x: 0, y: 0, zoom: 1 });
  const isLocked = useRef(false);
  useLayoutEffect(() => { isLocked.current = locked; }, [locked]);
  useLayoutEffect(() => { onCamera(camera); }, [camera, onCamera]);

  function fit(cards = board.cards, strokes = board.strokes) {
    const el = stage.current!;
    setCamera(fitIdeas(cards, strokes, el.clientWidth, el.clientHeight));
  }
  function zoom(scale: number) {
    const el = stage.current!;
    const center = { x: el.clientWidth / 2, y: el.clientHeight / 2 };
    setCamera(prev => zoomAt(prev, center, prev.zoom * scale));
  }

  useLayoutEffect(() => {
    const el = stage.current!;
    if (!initial) fit();
    let w = el.clientWidth, h = el.clientHeight;
    const resize = new ResizeObserver(() => {
      const dx = (el.clientWidth - w) / 2, dy = (el.clientHeight - h) / 2;
      if (!dx && !dy) return;
      w = el.clientWidth;
      h = el.clientHeight;
      setCamera(prev => ({ ...prev, x: prev.x + dx, y: prev.y + dy }));
    });
    resize.observe(el);
    function zoomHere(e: MouseEvent, factor: number) {
      const rect = el.getBoundingClientRect();
      const point = { x: e.clientX - rect.left, y: e.clientY - rect.top };
      setCamera(prev => zoomAt(prev, point, prev.zoom * factor));
    }
    let pinch = 0;
    function wheel(e: WheelEvent) {
      if (!e.ctrlKey && !e.metaKey && e.target instanceof HTMLTextAreaElement &&
        e.target.scrollHeight > e.target.clientHeight && e.target === document.activeElement) return;
      e.preventDefault();
      if (isLocked.current || pinch) return;
      const unit = e.deltaMode === 1 ? 16 : 1;
      if (e.ctrlKey || e.metaKey) zoomHere(e, Math.exp(-e.deltaY * unit * .008));
      else setCamera(prev => ({ ...prev, x: prev.x - e.deltaX * unit, y: prev.y - e.deltaY * unit }));
    }
    // Trackpad magnification on macOS WebKit arrives as a gesture, not a wheel.
    function gesture(event: Event) {
      event.preventDefault();
      const e = event as MouseEvent & { scale: number };
      if (event.type === "gestureend") { pinch = 0; return; }
      if (event.type === "gesturestart") { pinch = e.scale || 1; return; }
      if (!pinch || !e.scale || isLocked.current) return;
      zoomHere(e, e.scale / pinch);
      pinch = e.scale;
    }
    const gestures = ["gesturestart", "gesturechange", "gestureend"];
    el.addEventListener("wheel", wheel, { passive: false });
    gestures.forEach(name => el.addEventListener(name, gesture, { passive: false }));
    return () => {
      resize.disconnect();
      el.removeEventListener("wheel", wheel);
      gestures.forEach(name => el.removeEventListener(name, gesture));
    };
  }, []);

  return { stage, camera, setCamera, zoom, fit };
}
