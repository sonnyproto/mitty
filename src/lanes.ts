import type { TimelineClip } from "./types";

type Placed = Pick<TimelineClip, "track" | "startSec" | "durationSec">;
type Range = [from: number, to: number];

// The rule itself lives in Rust (mitty-timeline/src/lanes.rs) and every edit
// goes through it. This copy only places a drag or an outline under the pointer.
const TOUCH = 2e-6;

function merge(ranges: Range[], reach: number) {
  const result: Range[] = [];
  for (const [from, to] of ranges.sort((a, b) => a[0] - b[0])) {
    const last = result.at(-1);
    if (last && from < last[1] + reach) last[1] = Math.max(last[1], to);
    else result.push([from, to]);
  }
  return result;
}

// Clips in a row act as one, which keeps a large selection cheap.
function occupied(clips: readonly Placed[]) {
  const lanes = new Map<string, Range[]>();
  for (const { track, startSec, durationSec } of clips) {
    const range: Range = [startSec, startSec + durationSec];
    const lane = lanes.get(track);
    if (lane) lane.push(range);
    else lanes.set(track, [range]);
  }
  for (const [track, ranges] of lanes) lanes.set(track, merge(ranges, TOUCH));
  return lanes;
}

/** Finds the shift nearest to the wanted one that leaves no clips overlapping. */
export function laneFitter(moving: readonly Placed[], fixed: readonly Placed[]) {
  const floor = -moving.reduce((first, clip) => Math.min(first, clip.startSec), moving.length ? Infinity : 0);
  const others = occupied(fixed);
  const blocked: Range[] = [];
  for (const [track, own] of occupied(moving)) for (const [start, end] of own) {
    for (const [from, to] of others.get(track) ?? []) blocked.push([from - end, to - start]);
  }
  const ranges = merge(blocked, -TOUCH);
  return (wanted: number) => {
    const shift = Math.max(wanted, floor);
    const hit = ranges.find(([from, to]) => from < shift && shift < to);
    if (!hit) return shift;
    const [from, to] = hit;
    return from >= floor && shift - from <= to - shift ? from : to;
  };
}

/** Clips under a rectangle, one per linked group, in timeline order. */
export function clipsInBox(clips: readonly TimelineClip[]) {
  const links = new Set<string>();
  return [...clips].sort((a, b) => a.startSec - b.startSec).filter(({ linkId }) => {
    if (linkId == null) return true;
    if (links.has(linkId)) return false;
    links.add(linkId);
    return true;
  }).map(clip => clip.id);
}
