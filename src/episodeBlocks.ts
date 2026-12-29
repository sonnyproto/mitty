import type { ActSection } from "./types";

// The indicator is on the current ruler. The destination index is in the
// list *after* removing the source, matching orderActs and the sidebar grips.
export function episodeDrop(
  acts: readonly string[], sections: readonly ActSection[], fromAct: string, at: number,
) {
  return episodeDrag(acts, sections, fromAct)?.drop(at) ?? null;
}

// Validate the saved order once, then look up each pointer position against
// the complete assembly, including empty and currently unmounted sections.
export function episodeDrag(acts: readonly string[], sections: readonly ActSection[], fromAct: string) {
  const from = acts.indexOf(fromAct);
  if (from < 0 || acts.length !== sections.length || sections.some((s, i) => s.act !== acts[i])) return null;
  const source = sections[from];
  if (source.durationSec <= 0) return null;
  return { from, drop(at: number) {
    if (!Number.isFinite(at)) return null;
    let lo = 0, hi = sections.length;
    while (lo < hi) {
      const i = (lo + hi) >>> 1;
      const s = sections[i];
      const middle = s.startSec + s.durationSec / 2;
      // A neighbour's exact centre counts as moving past it in either direction.
      if (i < from ? at <= middle : at < middle) hi = i;
      else lo = i + 1;
    }
    const last = sections[sections.length - 1];
    const timeSec = sections[lo]?.startSec ?? last.startSec + last.durationSec;
    const index = lo > from ? lo - 1 : lo;
    // Only moving across empty clips has no visible effect.
    if (index === from || (timeSec >= source.startSec && timeSec <= source.startSec + source.durationSec)) return null;
    return { index, timeSec };
  } };
}
