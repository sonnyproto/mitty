import type { ActSection, SubtitleCue, TimelineClip } from "./types";

type Item = TimelineClip | SubtitleCue | ActSection;
export type TimelineWindow = { start: number; end: number; scale: number };

// Quantize horizontal scrolling to avoid reconciling the tracks on every pixel.
// Keep at least one extra tile on each side, including on a fractional scroll.
export function timelineWindow(left: number, width: number, scale: number): TimelineWindow {
  const tile = Math.max(128, Math.ceil(width / 4));
  const x = Math.floor(Math.max(0, left) / tile) * tile;
  return { start: Math.max(0, x - tile) / scale, end: (x + width + 2 * tile) / scale, scale };
}

function key(item: Item) {
  return "id" in item ? item.id : item.act;
}

function end(item: Item) {
  return "endSec" in item ? item.endSec : item.startSec + item.durationSec;
}

// One immutable index per saved lane. A binary search on start alone misses
// long clips that start many screens earlier and arbitrary nested overlaps.
// Store the latest end for each subtree of the start-sorted array.
export class TimelineIndex<T extends Item> {
  readonly items: readonly T[];
  private readonly positions = new Map<string, number>();
  private readonly sorted: T[];
  private readonly ends: Float64Array;
  private readonly top: Int32Array;

  constructor(items: readonly T[]) {
    this.items = items;
    items.forEach((item, i) => this.positions.set(key(item), i));
    this.sorted = items.slice().sort((a, b) => a.startSec - b.startSec);
    this.ends = new Float64Array(items.length);
    this.top = new Int32Array(items.length);
    const build = (lo: number, hi: number) => {
      const mid = (lo + hi) >>> 1;
      const item = this.sorted[mid];
      const left = lo < mid ? build(lo, mid) : -1;
      const right = mid + 1 < hi ? build(mid + 1, hi) : -1;
      this.ends[mid] = Math.max(end(item), this.ends[left] ?? 0, this.ends[right] ?? 0);
      this.top[mid] = Math.max(this.position(key(item)), this.top[left] ?? -1, this.top[right] ?? -1);
      return mid;
    };
    if (items.length) build(0, items.length);
  }

  position(id: string) {
    return this.positions.get(id) ?? -1;
  }

  get(id?: string | null): T | undefined {
    return id == null ? undefined : this.items[this.position(id)];
  }

  // A draft cue can move past neighbours or be inserted between them. Find
  // its slot in the same stable start-time order as the committed track,
  // without cloning and sorting that track on each pointer move.
  neighbours(item: T) {
    const previous = this.get(key(item));
    const index = this.position(key(item));
    if (item === previous) {
      return { index, count: this.items.length, before: this.items[index - 1], after: this.items[index + 1] };
    }
    let lo = 0, hi = this.sorted.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      const other = this.sorted[mid];
      if (other.startSec < item.startSec || (other.startSec === item.startSec &&
          (!previous || this.position(key(other)) < index))) lo = mid + 1;
      else hi = mid;
    }
    return {
      index: previous && previous.startSec < item.startSec ? lo - 1 : lo,
      count: this.items.length + Number(!previous),
      before: this.sorted[lo - (previous && this.sorted[lo - 1] === previous ? 2 : 1)],
      after: this.sorted[lo + (previous && this.sorted[lo] === previous ? 1 : 0)],
    };
  }

  private range(start: number, stop: number, scale?: number) {
    const result: T[] = [];
    const visit = (lo: number, hi: number) => {
      if (lo >= hi) return;
      const mid = (lo + hi) >>> 1;
      const first = this.sorted[lo].startSec;
      if (this.ends[mid] <= start || first > stop) return;
      // At Fit, thousands of subpixel items can occupy the exact same
      // rounded pixel. Keep the top painted item. Selection, keyboard focus,
      // gestures and monitor lookup always use the full-resolution index.
      if (scale && Math.round(first * scale) === Math.round(this.ends[mid] * scale)) {
        result.push(this.items[this.top[mid]]);
        return;
      }
      visit(lo, mid);
      const item = this.sorted[mid];
      if (item.startSec <= stop && end(item) > start) result.push(item);
      visit(mid + 1, hi);
    };
    visit(0, this.sorted.length);
    return result;
  }

  // Restore document stacking order after a query. A preview only overrides
  // its own candidates, so a moved item can enter or leave any window.
  project(items: readonly T[], overrides: readonly T[] = []) {
    let result = items;
    if (overrides.length) {
      const ids = new Set(overrides.map(key));
      result = items.filter(item => !ids.has(key(item))).concat(overrides);
    }
    return result.slice().sort((a, b) => this.position(key(a)) - this.position(key(b)));
  }

  visible(window: TimelineWindow) {
    const { start, end: stop, scale } = window;
    const visible: T[] = [];
    const columns = new Map<number, T>();
    // Tree nodes can straddle column boundaries. Coalesce their remaining
    // subpixel leaves too. CSS gives each of these a one-pixel minimum width.
    for (const item of this.range(start, stop, scale)) {
      if ((end(item) - item.startSec) * scale >= 1) {
        visible.push(item);
        continue;
      }
      const x = Math.round(item.startSec * scale);
      const prior = columns.get(x);
      if (!prior || this.position(key(prior)) < this.position(key(item))) columns.set(x, item);
    }
    return visible.concat([...columns.values()]);
  }

  // A CSS pixel may stand for many real items at Fit. Resolve pointer
  // gestures in seconds, without letting a wider item underneath steal
  // the one-pixel minimum hit target of a narrow clip.
  hit(cell: T, time: number, scale: number) {
    const narrow = (item: T) => (end(item) - item.startSec) * scale < 1;
    if (!narrow(cell)) return cell;
    return this.at(time).filter(narrow).at(-1) ?? cell;
  }

  at(time: number, overrides: readonly T[] = []) {
    return this.project(this.range(time, time), overrides)
      .filter(item => item.startSec <= time && end(item) > time);
  }
}

export function indexClips(clips: TimelineClip[]) {
  const byId = new Map<string, TimelineClip>();
  const links = new Map<string, TimelineClip[]>();
  const tracks: Record<TimelineClip["track"], TimelineClip[]> = { v1: [], a1: [], a2: [] };
  for (const clip of clips) {
    byId.set(clip.id, clip);
    tracks[clip.track].push(clip);
    if (clip.linkId != null) {
      const linked = links.get(clip.linkId) ?? [];
      linked.push(clip);
      links.set(clip.linkId, linked);
    }
  }
  const latest = clips.slice().sort((a, b) => end(b) - end(a));
  return {
    byId,
    v1: new TimelineIndex(tracks.v1),
    a1: new TimelineIndex(tracks.a1),
    a2: new TimelineIndex(tracks.a2),
    linked(clip: TimelineClip) {
      return clip.linkId != null ? links.get(clip.linkId)! : [clip];
    },
    // Only candidates can have moved away from the previous rightmost edge.
    duration(preview: readonly TimelineClip[]) {
      const changed = new Set(preview.map(c => c.id));
      const last = latest.find(c => !changed.has(c.id));
      return preview.reduce((max, c) => Math.max(max, end(c)), last ? end(last) : 0);
    },
  };
}
