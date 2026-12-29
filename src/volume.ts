import type { FadeEdge } from "./fadeDrag";
import type { TimelineClip } from "./types";

/** What a drag on a sound clip changes. */
export type GainEdge = FadeEdge | "level";

type Volume = Pick<TimelineClip, "volumeDb" | "muted">;

/** The range and silence of `mitty_timeline::playback`. */
export const SILENT_DB = -60;
export const LOUDEST_DB = 12;

export function clipLevel({ volumeDb = 0, muted }: Volume) {
  return muted || volumeDb <= SILENT_DB ? 0 : 10 ** (volumeDb / 20);
}

/** Decibels for people, with a real minus sign. */
export function volumeLabel(db: number) {
  if (db <= SILENT_DB) return "−∞ dB";
  const text = Math.abs(db).toFixed(1);
  return `${text === "0.0" ? "" : db < 0 ? "−" : "+"}${text} dB`;
}

// The square root of the gain gives quiet levels room. The original level sits
// halfway up, silence at the bottom and +12 dB at the top.
export function lineHeight(db: number) {
  return db <= SILENT_DB ? 0 : Math.min(1, 10 ** (db / 40) / 2);
}

function heightDb(height: number) {
  return height <= 0 ? SILENT_DB : Math.min(LOUDEST_DB, Math.max(SILENT_DB, 40 * Math.log10(2 * height)));
}

const SNAP_PX = 2.5;

/** The volume of a line dragged to `height`, where one fills a lane `room` pixels
 * high. It rests at the original level. Fine steps ignore that stop. */
export function volumeAt(height: number, room: number, fine = false) {
  if (!fine && Math.abs(height - lineHeight(0)) * room <= SNAP_PX) return 0;
  const next = heightDb(height);
  const step = fine ? 0.1 : next < -24 ? 1 : 0.5;
  return Number((Math.round(next / step) * step).toFixed(1)) + 0;
}
