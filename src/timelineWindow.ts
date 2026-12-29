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

// Keep geometry in document positions, separate from the current item
// objects. A fade can reuse the entire tree while returning the new clip.
interface Geometry {
  positions: Map<string, number>;
  order: number[];
  latest: Int32Array;
  top: Int32Array;
}

function buildTree(items: readonly Item[], tree: Geometry, first = 0, last = items.length - 1) {
  const { order, latest, top } = tree;
  // Cache the latest ending item (overlap queries and preview duration)
  // and the topmost painted item (dense Fit views) in each subtree.
  const visit = (lo: number, hi: number) => {
    const mid = (lo + hi) >>> 1;
    if (lo > last || hi <= first) return mid;
    let rightmost = order[mid];
    let highest = rightmost;
    if (lo < mid) {
      const left = visit(lo, mid);
      if (end(items[latest[left]]) > end(items[rightmost])) rightmost = latest[left];
      highest = Math.max(highest, top[left]);
    }
    if (mid + 1 < hi) {
      const right = visit(mid + 1, hi);
      if (end(items[latest[right]]) > end(items[rightmost])) rightmost = latest[right];
      highest = Math.max(highest, top[right]);
    }
    latest[mid] = rightmost;
    top[mid] = highest;
    return mid;
  };
  if (items.length) visit(0, items.length);
}

function geometry(items: readonly Item[]): Geometry {
  const positions = new Map<string, number>();
  items.forEach((item, i) => positions.set(key(item), i));
  const order = items.map((_, i) => i).sort((a, b) => items[a].startSec - items[b].startSec);
  const tree = { positions, order, latest: new Int32Array(items.length), top: new Int32Array(items.length) };
  buildTree(items, tree);
  return tree;
}

function rank(items: readonly Item[], order: number[], position: number) {
  const start = items[position].startSec;
  let lo = 0, hi = order.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    const other = items[order[mid]].startSec;
    if (other < start || (other === start && order[mid] < position)) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

// One immutable index per saved lane. A binary search on start alone misses
// long clips that start many screens earlier and arbitrary nested overlaps.
export class TimelineIndex<T extends Item> {
  readonly items: readonly T[];
  private readonly tree: Geometry;

  constructor(items: readonly T[], tree = geometry(items)) {
    this.items = items;
    this.tree = tree;
  }

  // Only for same-ID replacements. On a move, repair the affected range in
  // stable start order and its ancestors. A trim may only touch one path.
  replace(changes: readonly T[]): TimelineIndex<T> {
    if (!changes.length) return this;
    const items = this.items.slice();
    let tree = this.tree;
    let first = items.length, last = -1;
    for (const item of changes) {
      const position = this.position(key(item));
      const prior = items[position];
      if (item.startSec === prior.startSec && end(item) === end(prior)) {
        items[position] = item;
        continue;
      }
      if (tree === this.tree) tree = { ...tree, latest: tree.latest.slice(), top: tree.top.slice() };
      const from = rank(items, tree.order, position);
      items[position] = item;
      let to = from;
      if (prior.startSec !== item.startSec) {
        if (tree.order === this.tree.order) tree.order = tree.order.slice();
        tree.order.splice(from, 1);
        to = rank(items, tree.order, position);
        tree.order.splice(to, 0, position);
      }
      first = Math.min(first, from, to);
      last = Math.max(last, from, to);
    }
    if (last >= 0) buildTree(items, tree, first, last);
    return new TimelineIndex(items, tree);
  }

  // A drag overrides only its candidates. Unaffected subtrees answer in O(1).
  durationExcept(excluded: ReadonlySet<string>) {
    const visit = (lo: number, hi: number): number => {
      if (lo >= hi) return 0;
      const mid = (lo + hi) >>> 1;
      const latest = this.items[this.tree.latest[mid]];
      if (!excluded.has(key(latest))) return end(latest);
      const item = this.sorted(mid);
      return Math.max(excluded.has(key(item)) ? 0 : end(item), visit(lo, mid), visit(mid + 1, hi));
    };
    return visit(0, this.items.length);
  }

  private sorted(i: number) {
    return this.items[this.tree.order[i]];
  }

  position(id: string) {
    return this.tree.positions.get(id) ?? -1;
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
    let lo = 0, hi = this.items.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      const other = this.sorted(mid);
      if (other.startSec < item.startSec || (other.startSec === item.startSec &&
          (!previous || this.position(key(other)) < index))) lo = mid + 1;
      else hi = mid;
    }
    return {
      index: previous && previous.startSec < item.startSec ? lo - 1 : lo,
      count: this.items.length + Number(!previous),
      before: this.sorted(lo - (previous && this.sorted(lo - 1) === previous ? 2 : 1)),
      after: this.sorted(lo + (previous && this.sorted(lo) === previous ? 1 : 0)),
    };
  }

  /** Every item touching these seconds, at full resolution. */
  between(start: number, stop: number) {
    return this.range(start, stop);
  }

  private range(start: number, stop: number, scale?: number) {
    const result: T[] = [];
    const visit = (lo: number, hi: number) => {
      if (lo >= hi) return;
      const mid = (lo + hi) >>> 1;
      const first = this.sorted(lo).startSec;
      const last = end(this.items[this.tree.latest[mid]]);
      if (last <= start || first > stop) return;
      // At Fit, thousands of subpixel items can occupy the exact same
      // rounded pixel. Keep the top painted item. Selection, keyboard focus,
      // gestures and monitor lookup always use the full-resolution index.
      if (scale && Math.round(first * scale) === Math.round(last * scale)) {
        result.push(this.items[this.tree.top[mid]]);
        return;
      }
      visit(lo, mid);
      const item = this.sorted(mid);
      if (item.startSec <= stop && end(item) > start) result.push(item);
      visit(mid + 1, hi);
    };
    visit(0, this.items.length);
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

type Track = TimelineClip["track"];
type Lanes = Record<Track, TimelineIndex<TimelineClip>>;

export interface ClipIndex extends Lanes {
  byId: { get(id: string): TimelineClip | undefined; has(id: string): boolean };
  linked(clip: TimelineClip): TimelineClip[];
  duration(preview: readonly TimelineClip[]): number;
  replace(clips: TimelineClip[], changes: [number, TimelineClip][]): ClipIndex;
}

// IDs and link groups address document positions so replacing one clip does
// not copy the maps or leave a linked drag pointing at an old object.
function bindClips(clips: TimelineClip[], positions: Map<string, number>, links: Map<string, number[]>, lanes: Lanes): ClipIndex {
  return {
    ...lanes,
    byId: {
      get(id) { return clips[positions.get(id) ?? -1]; },
      has(id) { return positions.has(id); },
    },
    linked(clip) {
      return clip.linkId != null ? links.get(clip.linkId)!.map(i => clips[i]) : [clip];
    },
    duration(preview) {
      const changed = new Set(preview.map(c => c.id));
      const saved = Math.max(lanes.v1.durationExcept(changed), lanes.a1.durationExcept(changed), lanes.a2.durationExcept(changed));
      return preview.reduce((max, c) => Math.max(max, end(c)), saved);
    },
    replace(next, changes) {
      if (!changes.length) return this;
      const updated: Record<Track, TimelineClip[]> = { v1: [], a1: [], a2: [] };
      for (const [i, clip] of changes) {
        const old = clips[i];
        if (old.id !== clip.id || old.track !== clip.track || old.linkId !== clip.linkId) return indexClips(next);
        updated[clip.track].push(clip);
      }
      return bindClips(next, positions, links, {
        v1: lanes.v1.replace(updated.v1),
        a1: lanes.a1.replace(updated.a1),
        a2: lanes.a2.replace(updated.a2),
      });
    },
  };
}

export function indexClips(clips: TimelineClip[]): ClipIndex {
  const positions = new Map<string, number>();
  const links = new Map<string, number[]>();
  const tracks: Record<Track, TimelineClip[]> = { v1: [], a1: [], a2: [] };
  clips.forEach((clip, i) => {
    positions.set(clip.id, i);
    tracks[clip.track].push(clip);
    if (clip.linkId != null) {
      const linked = links.get(clip.linkId) ?? [];
      linked.push(i);
      links.set(clip.linkId, linked);
    }
  });
  return bindClips(clips, positions, links, {
    v1: new TimelineIndex(tracks.v1),
    a1: new TimelineIndex(tracks.a1),
    a2: new TimelineIndex(tracks.a2),
  });
}
