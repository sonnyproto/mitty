import type { TimelineClip } from "./types";

export type FadeEdge = "in" | "out";
type Fades = Pick<TimelineClip, "durationSec" | "fadeInSec" | "fadeOutSec">;

/** A clip narrower than this has no room for two grips and its trim edges. */
export const FADE_GRIP_MIN_WIDTH = 48;
// Clear of the trim edges when there is no fade.
const PARKED = 15;
const GAP = 14;
const ZERO_PX = 4;
const steps = [0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10];

/** The smallest round number of seconds the pointer can aim at. */
export function fadeStep(scale: number) {
  return steps.find(step => step * scale >= 1) ?? steps[steps.length - 1];
}

/** Both durations after dragging one grip by `dx` pixels. The other edge keeps
 * its value and together they fit the clip, as `validate_fades` requires. */
export function dragFade(clip: Fades, edge: FadeEdge, dx: number, scale: number) {
  const { durationSec, fadeInSec = 0, fadeOutSec = 0 } = clip;
  const [saved, other] = edge === "in" ? [fadeInSec, fadeOutSec] : [fadeOutSec, fadeInSec];
  const wanted = saved + (edge === "in" ? dx : -dx) / scale;
  let value = saved;
  if (wanted <= 0 || (wanted < saved && wanted * scale < ZERO_PX)) value = 0;
  else if (wanted !== saved) {
    const room = Math.max(0, durationSec - other);
    const tidy = Number(room.toFixed(6));
    // Decimals such as 13.662 + 1.13 may pass the duration by one rounding step.
    const limit = tidy + other - durationSec <= Number.EPSILON * durationSec ? tidy : room;
    const step = fadeStep(scale);
    value = Number((Math.round(wanted / step) * step).toFixed(2));
    if (value > limit - step / 2) value = limit;
  }
  return edge === "in" ? { fadeInSec: value, fadeOutSec } : { fadeInSec, fadeOutSec: value };
}

/** Pixels from the left of the clip to the middle of each grip. */
export function fadeGrips({ fadeInSec = 0, fadeOutSec = 0 }: Fades, width: number, scale: number) {
  const inside = (x: number, low: number, high: number) => Math.min(high, Math.max(low, x));
  const start = inside(fadeInSec * scale, PARKED, width - PARKED - GAP);
  const end = inside(width - fadeOutSec * scale, PARKED + GAP, width - PARKED);
  if (end - start >= GAP) return { in: start, out: end };
  // Two long fades meet. Keep both grips reachable.
  const middle = inside((start + end) / 2, PARKED + GAP / 2, width - PARKED - GAP / 2);
  return { in: middle - GAP / 2, out: middle + GAP / 2 };
}
