import type { ActSection, SubtitleCue, TimelineClip } from "./types";

export interface EpisodeBlock extends ActSection {
  index: number;
  clipCount: number;
  cueCount: number;
  firstVideoId?: string;
}

// Use the assembly's exact section boundaries. Leading gaps, overlapping
// shots and audio tails are part of the act even when V1 is empty.
export function episodeBlocks(
  sections: readonly ActSection[],
  clips: readonly TimelineClip[],
  cues: readonly SubtitleCue[],
): EpisodeBlock[] {
  const blocks: EpisodeBlock[] = sections.map((s, index) => ({ ...s, index, clipCount: 0, cueCount: 0 }));
  const firstVideoTimes = blocks.map(() => Infinity);
  const at = (time: number) => {
    // Find the last section starting at or before this time. Empty acts
    // share their start with the next act and own no objects.
    let lo = 0, hi = blocks.length;
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2);
      if (blocks[mid].startSec <= time) lo = mid + 1;
      else hi = mid;
    }
    const block = blocks[lo - 1];
    return block && time < block.startSec + block.durationSec ? block : undefined;
  };
  for (const clip of clips) {
    const block = at(clip.startSec);
    if (!block) continue;
    block.clipCount++;
    if (clip.track === "v1" && clip.startSec < firstVideoTimes[block.index]) {
      firstVideoTimes[block.index] = clip.startSec;
      block.firstVideoId = clip.assetId;
    }
  }
  for (const cue of cues) {
    const block = at(cue.startSec);
    if (block) block.cueCount++;
  }
  return blocks;
}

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
