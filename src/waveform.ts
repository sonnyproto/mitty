import type { TimelineClip } from "./types";
import type { TimelineWindow } from "./timelineWindow";

/** Sound levels of one source. Bucket `i` covers `i / rate` to `(i + 1) / rate`
 * seconds of the source, whichever part of it a clip uses. */
export interface Levels {
  rate: number;
  count: number;
  /** Interleaved peak and RMS bytes, each the square root of the amplitude. */
  data: Uint8Array;
  /** Peak that fills the height of a clip. Every piece of a source shares it. */
  full: number;
}

const HEADER = 12;
// Below this a source is background noise. Do not stretch it to full height.
const QUIETEST = 0.05;
const AMPLITUDE = Float32Array.from({ length: 256 }, (_, byte) => (byte / 255) ** 2);

function levels(rate: number, data: Uint8Array): Levels {
  let loudest = 0;
  for (let i = 0; i < data.length; i += 2) loudest = Math.max(loudest, data[i]);
  return { rate, count: data.length >> 1, data, full: Math.max(QUIETEST, AMPLITUDE[loudest]) };
}

/** Read the bytes of `media::extract_levels`. */
export function readLevels(buffer: ArrayBuffer): Levels {
  const view = new DataView(buffer);
  const magic = buffer.byteLength >= HEADER ? view.getUint32(0) : 0;
  const count = magic === 0x4d545731 ? view.getUint32(8, true) : -1;
  const rate = magic ? view.getFloat32(4, true) : 0;
  if (count < 0 || !(rate > 0) || buffer.byteLength !== HEADER + 2 * count) throw new Error("unreadable waveform");
  return levels(rate, new Uint8Array(buffer, HEADER));
}

/** The indexed bars stand in until the detail arrives. */
export function roughLevels(bars: readonly number[] | null | undefined, durationMs: number | null | undefined): Levels | null {
  if (!bars?.length || !durationMs || durationMs <= 0) return null;
  const data = new Uint8Array(bars.length * 2);
  bars.forEach((bar, i) => { data[2 * i] = Math.round(Math.sqrt(Math.min(1, Math.max(0, bar))) * 255); });
  return levels(bars.length * 1000 / durationMs, data);
}

/** One peak and one RMS amplitude per column, from `from` seconds of the source.
 * Zoomed out, a column keeps the loudest bucket it touches. Zoomed in, it blends
 * the two nearest buckets. Outside the source there is no sound. */
export function waveColumns({ rate, count, data }: Levels, from: number, secondsPerColumn: number, columns: number) {
  const peak = new Float32Array(columns), rms = new Float32Array(columns);
  const step = secondsPerColumn * rate;
  for (let i = 0; i < columns; i++) {
    const start = (from + i * secondsPerColumn) * rate;
    if (step < 1) {
      const center = start + step / 2 - 0.5;
      const left = Math.floor(center), mix = center - left;
      const at = (bucket: number, offset: number) => bucket < 0 || bucket >= count ? 0 : AMPLITUDE[data[2 * bucket + offset]];
      peak[i] = at(left, 0) * (1 - mix) + at(left + 1, 0) * mix;
      rms[i] = at(left, 1) * (1 - mix) + at(left + 1, 1) * mix;
      continue;
    }
    // Neighbouring columns can share a bucket, so no transient falls between them.
    const first = Math.max(0, Math.floor(start + 1e-6));
    const last = Math.min(count, Math.ceil(start + step - 1e-6));
    let top = 0, energy = 0;
    for (let bucket = first; bucket < last; bucket++) {
      if (data[2 * bucket] > top) top = data[2 * bucket];
      energy += AMPLITUDE[data[2 * bucket + 1]] ** 2;
    }
    peak[i] = AMPLITUDE[top];
    if (last > first) rms[i] = Math.sqrt(energy / (last - first));
  }
  return { peak, rms };
}

type Fades = Pick<TimelineClip, "durationSec" | "fadeInSec" | "fadeOutSec">;

/** Same straight ramps as `Timing::gain_envelope`, which the mix uses. */
export function rampGain({ durationSec, fadeInSec = 0, fadeOutSec = 0 }: Fades, time: number) {
  const incoming = Math.min(fadeInSec, durationSec);
  const outgoing = Math.max(durationSec - fadeOutSec, incoming);
  if (time < incoming) return Math.max(0, time / incoming);
  return time > outgoing ? Math.max(0, (durationSec - time) / (durationSec - outgoing)) : 1;
}

/** The part of a clip worth drawing, in seconds from its start. */
export function visiblePart(clip: Pick<TimelineClip, "startSec" | "durationSec">, window: TimelineWindow): [from: number, to: number] {
  const from = Math.min(clip.durationSec, Math.max(0, window.start - clip.startSec));
  return [from, Math.max(from, Math.min(clip.durationSec, window.end - clip.startSec))];
}
