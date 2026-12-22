import { createContext, useContext } from "react";
import type { SubtitleCatalog, SubtitleCue, SubtitleHighlights, SubtitleStyle, SubtitleTrack } from "./types";

export const SubtitleCatalogContext = createContext<SubtitleCatalog | null>(null);

export function useSubtitleCatalog() {
  const catalog = useContext(SubtitleCatalogContext);
  if (!catalog) throw new Error("Subtitle catalog unavailable");
  return catalog;
}

export function activeCues(cues: SubtitleCue[], time: number) {
  return cues.filter(c => c.startSec <= time && time < c.endSec);
}

// The media clock samples Rust's animation settings and UTF-16 ranges locally.
export function activeHighlight(cue: SubtitleCue, time: number, ranges: SubtitleHighlights, epsilon: number) {
  const elapsed = time - cue.startSec;
  return ranges[Math.floor(elapsed * ranges.length / (cue.endSec - cue.startSec) + epsilon)];
}

export function subtitleOpacity(cue: SubtitleCue, style: SubtitleStyle, time: number, fadeSec: number) {
  if (style.animation !== "fade") return style.opacity;
  const edge = Math.min(fadeSec, (cue.endSec - cue.startSec) / 2);
  const distance = Math.min(time - cue.startSec, cue.endSec - time);
  return style.opacity * Math.max(0, Math.min(1, distance / edge));
}

export function replaceCue(track: SubtitleTrack, cue: SubtitleCue): SubtitleTrack {
  const cues = track.cues.slice();
  const index = cues.findIndex(c => c.id === cue.id);
  if (index === -1) cues.push(cue);
  else cues[index] = cue;
  return { ...track, cues: cues.sort((a, b) => a.startSec - b.startSec) };
}

export function restyleTrack(track: SubtitleTrack, style: SubtitleStyle): SubtitleTrack {
  return { ...track, style, cues: track.cues.map(({ style: _style, ...cue }) => cue) };
}

const round = (value: number) => Math.round(value * 1000) / 1000;

export function newCueTimes(track: SubtitleTrack, playhead: number, duration: number) {
  const startSec = playhead >= duration ? Math.max(0, duration - 2) : Math.min(round(playhead), duration - 0.001);
  const next = track.cues.find(c => c.startSec > startSec);
  return { startSec, endSec: Math.min(next?.startSec ?? duration, duration, round(startSec + 2)) };
}

export type CueDrag = "move" | "start" | "end";

export function adjustCue(cue: SubtitleCue, edge: CueDrag, delta: number, duration: number): SubtitleCue {
  const length = Math.min(duration, cue.endSec - cue.startSec);
  const min = Math.min(length, 0.05);
  const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, round(value)));
  if (edge === "move") {
    const startSec = clamp(cue.startSec + delta, 0, duration - length);
    return { ...cue, startSec, endSec: Math.min(duration, startSec + length) };
  }
  const end = Math.min(cue.endSec, duration);
  const start = Math.min(cue.startSec, end - min);
  return edge === "start"
    ? { ...cue, startSec: clamp(cue.startSec + delta, 0, end - min), endSec: end }
    : { ...cue, startSec: start, endSec: clamp(cue.endSec + delta, start + min, duration) };
}
