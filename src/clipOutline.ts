import type { ClipOutline, ClipRow, EpisodeInfo } from "./types";
import { actPath } from "./storyTree.ts";

const SOURCE = /^(?:episodes\/[^/]+\/)?acts\/([^/]+)\/cut\.yaml$/;

/** The source a timeline block uses to play a whole clip. */
export function clipSource(ep: EpisodeInfo, name: string) {
  return actPath(ep, name) + "cut.yaml";
}

/** The clip played by a timeline block. Null for ordinary media. */
export function nestedClip(relPath: string) {
  return SOURCE.exec(relPath)?.[1] ?? null;
}

// The outline trails the project tree by one read. Match it by name so a new
// or renamed clip appears on its own instead of disappearing in between.
export class ClipTree {
  private readonly rows: Map<string, ClipRow>;
  private readonly names: Set<string>;
  readonly top: string[];
  readonly visible: string[] = [];
  readonly archived: string[] = [];
  readonly original: boolean;

  constructor(ep: EpisodeInfo, outline: ClipOutline | null) {
    this.names = new Set(ep.acts);
    const current = outline?.episode === ep.id ? outline : null;
    this.rows = new Map(current?.clips.filter(row => this.names.has(row.name)).map(row => [row.name, row]));
    this.top = ep.acts.filter(name => this.rows.get(name)?.topLevel ?? true);
    // Archive only partitions the sidebar. Episode order and clip references stay intact.
    for (const name of this.top) {
      (this.rows.get(name)?.archived ? this.archived : this.visible).push(name);
    }
    this.original = !!current?.original;
  }

  row(name: string) {
    return this.rows.get(name);
  }

  children(name: string) {
    return this.rows.get(name)?.children.filter(child => this.names.has(child)) ?? [];
  }

  /** Clips that play this one directly. */
  parents(name: string) {
    return [...this.rows.values()].filter(row => row.name !== name && row.children.includes(name)).map(row => row.name);
  }

  /** Clips that can be placed on this timeline without containing themselves. */
  sources(outer: string) {
    const blocked = new Set([outer]);
    const next = [outer];
    for (let name = next.pop(); name !== undefined; name = next.pop()) {
      for (const parent of this.parents(name)) {
        if (!blocked.has(parent)) {
          blocked.add(parent);
          next.push(parent);
        }
      }
    }
    return [...this.names].filter(name => !blocked.has(name));
  }
}

export function seconds(value: number) {
  return `${Number(value.toFixed(2))}s`;
}

// Top and bottom quarters are insertion targets. Use the full middle half
// for nesting so a small pointer wobble doesn't switch operations.
export function clipPlacement(fraction: number) {
  return fraction < .25 ? "before" : fraction > .75 ? "after" : "inside";
}

// The order editor expects the item whose index the source will occupy.
export function orderTarget(names: string[], name: string, target: string, after: boolean) {
  const a = names.indexOf(name), b = names.indexOf(target);
  if (a < 0 || b < 0 || a === b) return;
  const to = b + Number(after) - Number(a < b);
  return to !== a ? names[to] : undefined;
}
