import type { Shot } from "./shots";
import type { TimelineClip } from "./types";

/** A row of the source bin, as the timeline needs it while it is dragged. */
export interface BinSource {
  /** Asset ID, or the cut.yaml path of another clip. */
  asset: string;
  label: string;
  kind: "video" | "audio" | "clip";
  durationSec: number;
  /** Only this part of a video. */
  shot?: Shot;
}

/** The part of a source to append. The last shot runs to the end of its file. */
export function shotRange(shot?: Shot) {
  if (!shot) return {};
  const { startSec, endSec } = shot;
  return { inSec: startSec, ...endSec !== null && { durationSec: endSec - startSec } };
}

// Rust uses the same length when a source has no duration yet.
export const UNKNOWN_SEC = 3;
const SNAP_PX = 9;

/** The lanes an appended source lands on. The pointer only picks the time. */
export function dropsOn({ kind }: BinSource, track: TimelineClip["track"]) {
  return kind === "audio" ? track === "a2" : track !== "a2";
}

/** Places a dropped source can sit flush against. */
export function dropEdges(clips: readonly TimelineClip[], playhead: number) {
  const edges = new Set([0, playhead]);
  for (const { startSec, durationSec } of clips) edges.add(startSec).add(startSec + durationSec);
  return [...edges];
}

/** Line up any end of the clips being moved with a nearby edge. */
export function snapShift(wanted: number, clips: readonly TimelineClip[], edges: readonly number[], scale: number) {
  let points = clips.flatMap(({ startSec, durationSec }) => [startSec, startSec + durationSec]);
  // The two ends of a large selection are enough.
  if (points.length > 16) points = [points.reduce((a, b) => Math.min(a, b)), points.reduce((a, b) => Math.max(a, b))];
  let shift = wanted;
  let reach = SNAP_PX / scale;
  for (const edge of edges) for (const point of new Set(points)) {
    const gap = Math.abs(edge - point - wanted);
    if (gap >= reach) continue;
    reach = gap;
    shift = edge - point;
  }
  return shift;
}

// Start at the pointer, or line up either end with a nearby edge. The reach is
// constant on screen, so zooming in always allows a finer position.
export function dropTime(pointer: number, durationSec: number, edges: readonly number[], scale: number) {
  let at = Math.max(0, pointer);
  let reach = SNAP_PX / scale;
  for (const edge of edges) {
    for (const start of [edge, edge - durationSec]) {
      const gap = Math.abs(start - pointer);
      if (start < 0 || gap >= reach) continue;
      reach = gap;
      at = start;
    }
  }
  return at;
}
