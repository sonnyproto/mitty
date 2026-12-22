import type { GainEnvelopes, PlaybackPlan, PlaybackSpan, TimelineClip } from "./types";

// Return the actual clip so audio clocks retain identity and fades use the
// original in-point even when an overlap divides a clip into multiple spans.
export function activeClip(
  clips: readonly TimelineClip[], plan: PlaybackPlan | null, track: TimelineClip["track"], time: number,
): TimelineClip | null {
  // A paused drag preview has temporary timings outside the saved plan.
  if (!plan) return clips.find(c => c.track === track && time >= c.startSec && time < c.startSec + c.durationSec) ?? null;
  const spans = plan[track];
  const span = spans[nextSpanIndex(spans, time) - 1];
  return span && time < span[1] ? clips[span[2]] : null;
}

// The first visible span strictly after the clock is also the predecode
// target in a gap. At a cut boundary the new span is already current.
export function nextSpanIndex(spans: readonly PlaybackSpan[], time: number) {
  let lo = 0, hi = spans.length;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (spans[mid][0] <= time) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

// Timeline geometry is in CSS pixels. Keep cut and playback data in seconds.
export type TimelineZoom = "auto" | "fit" | number;
export type ZoomAction = "in" | "out" | "fit";
export const END_MARGIN = 24;
export const ZOOM_STEP = 1.5;

// Empty track space is addressable too. At a low zoom it can extend many
// seconds beyond the last clip without changing the duration of the cut.
export function timelineTimeAtX(clientX: number, viewport: HTMLElement, scale: number) {
  const x = clientX - viewport.getBoundingClientRect().left;
  const visibleX = Math.max(0, Math.min(viewport.clientWidth - 1, x));
  return Math.max(0, viewport.scrollLeft + visibleX) / scale;
}

// Only interpolate the Rust envelope. A preview can replace a saved curve
// with an empty one when a trim removes the last fade.
export function fadeGain(clip: TimelineClip | null, time: number, saved?: GainEnvelopes, preview?: GainEnvelopes) {
  if (!clip) return 1;
  const points = preview && Object.hasOwn(preview, clip.id) ? preview[clip.id] : saved?.[clip.id];
  if (!Array.isArray(points) || !points.length) return 1;
  const local = time - clip.startSec;
  if (local <= points[0][0]) return points[0][1];
  for (let i = 1; i < points.length; i++) {
    const [end, to] = points[i];
    if (local > end) continue;
    const [start, from] = points[i - 1];
    return from + (to - from) * ((local - start) / (end - start));
  }
  return points[points.length - 1][1];
}

// Match the character across keyboard layouts. Some WebViews only provide
// a code for keypad keys, and Num Lock off turns keypad 0 into Insert.
export function timelineZoomShortcut({ key, code }: KeyboardEvent): ZoomAction | null {
  if (key === "+" || key === "=" || code === "NumpadAdd" || code === "NumpadEqual") return "in";
  if (key === "-" || code === "NumpadSubtract") return "out";
  if (key === "0" || (code === "Numpad0" && (!key || key === "Unidentified"))) return "fit";
  return null;
}

export function timelineScale(duration: number, width: number, zoom: TimelineZoom) {
  // Stay within the WebView's layout width even for multi-hour assemblies.
  const max = Math.min(1200, 16_000_000 / Math.max(8, duration + 2));
  const fit = duration > 0 && width > END_MARGIN ? Math.min(max, (width - END_MARGIN) / duration) : 76;
  const min = Math.min(8, fit) / 5;
  const scale = zoom === "auto" ? Math.max(min, Math.min(76, fit) / ZOOM_STEP) :
    zoom === "fit" ? fit : Math.max(min, Math.min(max, zoom));
  return { min, max, scale };
}

export function zoomScroll(left: number, anchor: number, scale: number, nextScale: number) {
  return (left + anchor) / scale * nextScale - anchor;
}

const intervals = [0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600];

export function rulerInterval(scale: number) {
  const seconds = 68 / scale;
  return intervals.find(step => step >= seconds) ?? Math.ceil(seconds / 3600) * 3600;
}

export function rulerLabel(seconds: number) {
  const tenths = Math.round(seconds * 10);
  if (tenths < 600) return (tenths / 10) + "s";
  const minutes = Math.floor(tenths / 600);
  const pad = (value: number) => String(value).padStart(2, "0");
  const prefix = minutes < 60 ? minutes : Math.floor(minutes / 60) + ":" + pad(minutes % 60);
  const decimal = tenths % 10 ? "." + tenths % 10 : "";
  return prefix + ":" + pad(Math.floor(tenths / 10) % 60) + decimal;
}
