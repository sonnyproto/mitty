import type { TimelineClip } from "./types";

/** What Rust finds inside a video. `cuts` holds the start of every later shot. */
export interface Shots {
  cuts: number[];
  /** Cached picture with one frame per shot, from top to bottom. */
  strip: string | null;
}

export interface Shot {
  startSec: number;
  /** Null for the last shot of a source without a known length. */
  endSec: number | null;
}

// Pictures beyond this are left out of the strip.
export const MAX_PICTURES = 120;
// Rust refuses to leave less than this on either side of a split.
const MIN_SEC = 0.2;

export function shotsOf({ cuts }: Shots, durationSec: number | null): Shot[] {
  return [0, ...cuts].map((startSec, i) => ({ startSec, endSec: cuts[i] ?? durationSec }));
}

/** Where a clip can still be split into its shots, in seconds from its start. */
export function shotMarks(clip: Pick<TimelineClip, "inSec" | "durationSec">, cuts: readonly number[]) {
  return cuts.map(cut => cut - clip.inSec)
    .filter(at => at > MIN_SEC + 1e-6 && at < clip.durationSec - MIN_SEC - 1e-6);
}

/** The shots a clip shows, in seconds from its start, with the picture of each. */
export function shotSpans(clip: Pick<TimelineClip, "inSec" | "durationSec">, cuts: readonly number[]) {
  const starts = [0, ...cuts];
  return starts.flatMap((start, picture) => {
    const from = Math.max(0, start - clip.inSec);
    const to = Math.min(clip.durationSec, (starts[picture + 1] ?? Infinity) - clip.inSec);
    // A rounding step at a split is not a shot of its own.
    return to - from > 0.001 ? [{ from, to, picture }] : [];
  });
}

/** Place one picture of the strip as a CSS background, at any height. */
export function stripPicture(strip: string, index: number, count: number) {
  const pictures = Math.min(count, MAX_PICTURES);
  return {
    backgroundImage: `url("${strip}")`,
    backgroundSize: `auto ${pictures * 100}%`,
    backgroundPosition: `0 ${pictures > 1 ? index / (pictures - 1) * 100 : 0}%`,
  };
}
