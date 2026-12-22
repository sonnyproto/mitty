import type { SubtitleCue, SubtitleStyle, SubtitleTrack } from "./types";

// Geometry, font sizes and effect widths use a 1080px-high reference frame.
export const cinematic: SubtitleStyle = {
  preset: "cinematic", fontFamily: "Montserrat", fontSize: 48, fontWeight: 600, letterSpacing: 0,
  color: "#FFFFFF", strokeColor: "#000000", strokeWidth: 2.5, shadowOpacity: 0.65, opacity: 1,
  backgroundOpacity: 0, bottomPercent: 8, animation: "none", highlightColor: "#FFD54A",
};

export const presets: { name: string; style: SubtitleStyle }[] = [
  { name: "Cinematic", style: cinematic },
  { name: "Retro Yellow", style: { ...cinematic, preset: "retro", fontFamily: "Georgia",
    color: "#FFD85E", fontSize: 54, fontWeight: 700, strokeWidth: 3, shadowOpacity: 0.85 } },
  { name: "Anime", style: { ...cinematic, preset: "anime", fontSize: 56, fontWeight: 800,
    strokeWidth: 8, strokeColor: "#211B46", letterSpacing: 1, shadowOpacity: 0.45, animation: "fade" } },
  { name: "TikTok", style: { ...cinematic, preset: "tiktok", fontSize: 72, fontWeight: 900,
    strokeWidth: 9, letterSpacing: -1, bottomPercent: 19, animation: "highlight", highlightColor: "#46FFE1" } },
];

export function activeCues(cues: SubtitleCue[], time: number) {
  return cues.filter(c => c.startSec <= time && time < c.endSec);
}

// Highlight one word at a time. For a single unspaced CJK phrase advance by
// grapheme, keeping combining marks and emoji sequences together.
export function highlightParts(text: string) {
  const words = text.split(/(\s+)/u).filter(Boolean);
  if (words.filter(w => w.trim()).length === 1 &&
      /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(text)) {
    if (typeof Intl.Segmenter !== "function") return Array.from(text);
    return Array.from(new Intl.Segmenter().segment(text), part => part.segment);
  }
  return words;
}

export function subtitleOpacity(cue: SubtitleCue, style: SubtitleStyle, time: number) {
  if (style.animation !== "fade") return style.opacity;
  const edge = Math.min(0.2, (cue.endSec - cue.startSec) / 2);
  return style.opacity * Math.max(0, Math.min(1, (time - cue.startSec) / edge, (cue.endSec - time) / edge));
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
