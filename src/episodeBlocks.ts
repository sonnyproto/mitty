import type { ActSection } from "./types";

// The indicator is on the current ruler. The destination index is in the
// list *after* removing the source, matching orderActs and the sidebar grips.
export function episodeDrop(
  acts: readonly string[], sections: readonly ActSection[], fromAct: string, at: number,
): { index: number; timeSec: number } | null {
  const from = acts.indexOf(fromAct);
  if (!Number.isFinite(at) || from < 0 || acts.length !== sections.length ||
      sections.some((s, i) => s.act !== acts[i])) return null;
  const source = sections[from];
  if (source.durationSec <= 0) return null;
  const next = sections.findIndex((s, i) => {
    const middle = s.startSec + s.durationSec / 2;
    // Dropping directly on a neighbor's center moves past it in either direction.
    return i < from ? at <= middle : at < middle;
  });
  const slot = next < 0 ? sections.length : next;
  const last = sections[sections.length - 1];
  const timeSec = sections[slot]?.startSec ?? last.startSec + last.durationSec;
  const index = slot > from ? slot - 1 : slot;
  // Crossing only zero-length acts has no visible effect. Leave their order
  // alone unless they are explicitly moved in the Act Order list.
  if (index === from || (timeSec >= source.startSec && timeSec <= source.startSec + source.durationSec)) return null;
  return { index, timeSec };
}
