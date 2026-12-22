import { memo, useCallback, useLayoutEffect, useRef, useState, type PointerEventHandler, type RefObject } from "react";
import { timelineWindow, type TimelineWindow } from "../timelineWindow";
import { MoveHorizontal, ZoomIn, ZoomOut } from "lucide-react";
import { rulerInterval, rulerLabel, timelineScale, zoomScroll, ZOOM_STEP, type TimelineZoom, type ZoomAction } from "../timeline";

export function useTimelineZoom(duration: number, playhead: number, pointerDown: RefObject<boolean>) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [zoom, setZoom] = useState<TimelineZoom>("auto");
  const { scale, min, max } = timelineScale(duration, width, zoom);
  const [viewport, setViewport] = useState(() => timelineWindow(0, width, scale));
  const updateViewport = useCallback(() => {
    const next = timelineWindow(scrollRef.current!.scrollLeft, width, scale);
    setViewport(old => old.start === next.start && old.end === next.end && old.scale === scale ? old : next);
  }, [scale, width]);
  const pendingLeft = useRef<number | null>(null);

  useLayoutEffect(() => {
    const el = scrollRef.current!;
    const measure = () => setWidth(el.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // Apply the anchor after React lays out the wider canvas. Otherwise the old
  // scroll limit clamps zoom-in and jumps near the end of the cut.
  useLayoutEffect(() => {
    if (pendingLeft.current === null) return;
    scrollRef.current!.scrollLeft = pendingLeft.current;
    pendingLeft.current = null;
    updateViewport();
  });

  useLayoutEffect(() => {
    const el = scrollRef.current!;
    updateViewport();
    el.addEventListener("scroll", updateViewport, { passive: true });
    return () => el.removeEventListener("scroll", updateViewport);
  }, [updateViewport]);

  const zoomAt = useCallback((requested: number, x: number) => {
    const next = Math.max(min, Math.min(max, requested));
    if (next === scale) return;
    pendingLeft.current = zoomScroll(scrollRef.current!.scrollLeft, x, scale, next);
    setZoom(next);
  }, [scale, min, max]);

  useLayoutEffect(() => {
    const el = scrollRef.current!;
    const wheel = (event: WheelEvent) => {
      if (!(event.ctrlKey || event.metaKey) || !event.deltaY) return;
      event.preventDefault();
      if (pointerDown.current) return;
      const unit = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16 :
        event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? el.clientHeight : 1;
      const delta = Math.max(-100, Math.min(100, event.deltaY * unit));
      zoomAt(scale * Math.exp(-delta * 0.006), event.clientX - el.getBoundingClientRect().left);
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  }, [scale, zoomAt, pointerDown]);

  const change = useCallback((action: ZoomAction | number) => {
    const el = scrollRef.current!;
    if (action === "fit") {
      el.scrollLeft = 0;
      setZoom("fit");
      return;
    }
    const next = action === "in" ? scale * ZOOM_STEP : action === "out" ? scale / ZOOM_STEP : action;
    const x = playhead * scale - el.scrollLeft;
    zoomAt(next, x >= 0 && x < width ? x : width / 2);
  }, [scale, playhead, width, zoomAt]);

  const reveal = useCallback((time: number, inset = width / 2) => {
    pendingLeft.current = time * scale - inset;
  }, [scale, width]);

  return { scrollRef, width, scale, min, max, change, reveal, viewport };
}

type Timeline = ReturnType<typeof useTimelineZoom>;

export function TimelineZoomControls({ timeline }: { timeline: Timeline }) {
  const { scale, min, max, change } = timeline;
  // Equal slider distances should produce equal magnification ratios.
  const value = 100 * Math.log(scale / min) / Math.log(max / min);
  const description = `${Number(scale.toPrecision(3))} pixels per second`;
  return (
    <div className="tl-zoom" role="group" aria-label="Timeline scale">
      <button type="button" aria-label="Zoom out" title="Zoom out (-)" disabled={scale <= min}
        aria-keyshortcuts="- Control+- Meta+-" onClick={() => change("out")}><ZoomOut size={16} /></button>
      <input type="range" className="tl-zoom-range" min={0} max={100} value={Math.round(value)} aria-label="Timeline zoom"
        aria-valuetext={description} title={`Timeline zoom · ${description} (Ctrl or ⌘ + scroll)`}
        onChange={e => {
          const value = e.currentTarget.valueAsNumber;
          change(value === 100 ? max : min * (max / min) ** (value / 100));
        }} />
      <button type="button" aria-label="Zoom in" title="Zoom in (+ or =)" disabled={scale >= max}
        aria-keyshortcuts="Plus = Shift+= Control+= Meta+= Control+Plus Meta+Plus"
        onClick={() => change("in")}><ZoomIn size={16} /></button>
      <button type="button" className="tl-fit" aria-label="Fit to timeline" title="Fit to timeline (0)"
        aria-keyshortcuts="0 Control+0 Meta+0" onClick={() => change("fit")}><MoveHorizontal size={15} /><span>Fit</span></button>
    </div>
  );
}

export const TimeRuler = memo(function TimeRuler({ viewport, onPointerDown }: {
  viewport: TimelineWindow;
  onPointerDown: PointerEventHandler<HTMLDivElement>;
}) {
  const step = rulerInterval(viewport.scale);
  const spacing = step * viewport.scale;
  const first = Math.max(0, Math.floor(viewport.start / step) - 1);
  const count = Math.ceil(viewport.end / step) - first + 1;
  return (
    <div className="tl-ruler" onPointerDown={onPointerDown}
      style={{ backgroundSize: `${spacing / 5}px 5px` }}>
      {Array.from({ length: count }, (_, i) => {
        const tick = first + i;
        return <div key={tick} className="tl-tick" style={{ left: tick * spacing }}>
          <span>{rulerLabel(tick * step)}</span>
        </div>;
      })}
    </div>
  );
});
