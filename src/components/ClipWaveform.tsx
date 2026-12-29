import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useProjectScope, type Scope } from "../workspace/ProjectScope";
import type { Asset, TimelineClip } from "../types";
import { clipLevel } from "../volume";
import { rampGain, readLevels, roughLevels, waveColumns, type Levels } from "../waveform";

const COLORS = {
  a1: { faded: "#bfe5cb", peak: "#5fba83", rms: "#23894e", shade: "#0727111c" },
  a2: { faded: "#d9ccf5", peak: "#a78fe0", rms: "#6f55b9", shade: "#1d192b1c" },
};
const FADE_LINE = "#0b57d0";
const CLIPPED = "#d93025";
// WebKit and Chromium both draw a canvas this wide.
const MAX_CANVAS = 8192;

// Detail is about 19 KB a minute. Share the memory budget across projects
// and evict the oldest buffers first.
const MAX_BYTES = 16 * 1024 * 1024;
const kept = new Map<string, Levels>();
const loading = new Map<string, Promise<Levels>>();
let bytes = 0;

function keep(key: string, levels: Levels) {
  bytes -= kept.get(key)?.data.buffer.byteLength ?? 0;
  kept.delete(key);
  kept.set(key, levels);
  bytes += levels.data.buffer.byteLength;
  for (const [old, { data }] of kept) {
    if (bytes <= MAX_BYTES) break;
    bytes -= data.buffer.byteLength;
    kept.delete(old);
  }
  return levels;
}

function load(api: Scope["api"], key: string, asset: Asset) {
  let request = loading.get(key);
  if (!request) {
    request = api.waveformLevels(asset).then(buffer => keep(key, readLevels(buffer)))
      .finally(() => loading.delete(key));
    loading.set(key, request);
  }
  return request;
}

function useLevels(asset: Asset | undefined): { levels: Levels | null; detailed: boolean } {
  const { api, key: project } = useProjectScope();
  const key = asset && `${project}/${asset.id}_${asset.mtimeMs}_${asset.sizeBytes}`;
  const [loaded, setLoaded] = useState<{ key: string; levels: Levels } | null>(null);
  const ready = key ? loaded?.key === key ? loaded.levels : kept.get(key) : undefined;
  useEffect(() => {
    if (!asset || !key || ready) return;
    let live = true;
    // Without detail the indexed bars stay. A new revision asks again.
    load(api, key, asset).then(levels => { if (live) setLoaded({ key, levels }); }, () => {});
    return () => { live = false; };
    // Tags, picks and positions replace the asset object too. The key does not change.
  }, [api, key, !ready]);
  const rough = useMemo(() => roughLevels(asset?.waveform, asset?.durationMs), [asset?.waveform, asset?.durationMs]);
  return { levels: ready ?? rough, detailed: !!ready };
}

function watchPixelRatio(changed: () => void) {
  const query = matchMedia(`(resolution: ${devicePixelRatio}dppx)`);
  query.addEventListener("change", changed);
  return () => query.removeEventListener("change", changed);
}

interface Props {
  track: "a1" | "a2";
  asset?: Asset;
  inSec: number;
  durationSec: number;
  fadeInSec?: number;
  fadeOutSec?: number;
  volumeDb?: number;
  muted?: boolean;
  /** Visible part of the clip, in seconds from its start. */
  from: number;
  to: number;
  scale: number;
}

/** The sound of one clip after its volume and fades. Only timing, gain, zoom and
 * the visible part reach it, so the playhead never redraws a waveform. */
export const ClipWaveform = memo(function ClipWaveform({ track, asset, from, to, scale, ...clip }: Props) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const { levels, detailed } = useLevels(asset);
  const ratio = useSyncExternalStore(watchPixelRatio, () => devicePixelRatio);
  const width = (to - from) * scale;
  const draw = useRef(() => {});
  useLayoutEffect(() => {
    draw.current = () => paint(canvas.current!, { track, levels, from, scale, width, ratio, clip });
    draw.current();
  });
  // Rows are shorter in a compact window.
  useEffect(() => {
    const element = canvas.current!;
    let height = element.clientHeight;
    const observer = new ResizeObserver(() => {
      if (element.clientHeight === height) return;
      height = element.clientHeight;
      draw.current();
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return <canvas ref={canvas} className="tl-clip-wf" data-detailed={detailed} aria-hidden="true" style={{ left: from * scale, width }} />;
});

function paint(canvas: HTMLCanvasElement, { track, levels, from, scale, width, ratio, clip }: {
  track: "a1" | "a2"; levels: Levels | null; from: number; scale: number; width: number; ratio: number;
  clip: Pick<TimelineClip, "inSec" | "durationSec" | "fadeInSec" | "fadeOutSec" | "volumeDb" | "muted">;
}) {
  const height = canvas.clientHeight;
  canvas.width = Math.max(1, Math.min(MAX_CANVAS, Math.round(width * ratio)));
  canvas.height = Math.max(1, Math.round(height * ratio));
  const g = canvas.getContext("2d");
  if (!g || !height || !width) return;
  const color = COLORS[track];
  const columns = canvas.width;
  const perColumn = width / columns / scale;
  g.scale(columns / width, canvas.height / height);
  const base = height - 1, top = Math.min(5, height * 0.12);
  const at = (i: number) => from + (i + 0.5) * perColumn;
  if (levels) {
    const { peak, rms } = waveColumns(levels, clip.inSec + from, perColumn, columns);
    // A muted clip keeps a pale outline, so it can still be lined up.
    const volume = clipLevel({ ...clip, muted: false });
    const area = (values: Float32Array, fill: string, faded: boolean) => {
      g.fillStyle = fill;
      g.beginPath();
      g.moveTo(0, height);
      for (let i = 0; i < columns; i++) {
        const level = Math.min(1, volume * values[i] / levels.full * (faded ? rampGain(clip, at(i)) : 1));
        const y = base - level * (base - top);
        g.lineTo(i / columns * width, y);
        g.lineTo((i + 1) / columns * width, y);
      }
      g.lineTo(width, height);
      g.fill();
    };
    if (clip.muted || clip.fadeInSec || clip.fadeOutSec) area(peak, color.faded, false);
    if (!clip.muted) {
      area(peak, color.peak, true);
      area(rms, color.rms, true);
      // Louder than a file can hold. The mix flattens these peaks.
      g.fillStyle = CLIPPED;
      if (volume > 1) for (let i = 0; i < columns; i++) {
        if (peak[i] * volume * rampGain(clip, at(i)) > 1.001) g.fillRect(i / columns * width, 0, Math.max(1, width / columns), 3);
      }
    }
  }
  // The gain is straight, so each ramp is one line from silence to full.
  const x = (time: number) => (time - from) * scale;
  const ramp = (silent: number, full: number) => {
    if (silent === full) return;
    g.beginPath();
    g.moveTo(x(silent), height);
    g.lineTo(x(full), 0);
    g.lineTo(x(silent), 0);
    g.fillStyle = color.shade;
    g.fill();
    g.beginPath();
    g.moveTo(x(silent), height);
    g.lineTo(x(full), 0);
    g.strokeStyle = FADE_LINE;
    g.lineWidth = 1.5;
    g.stroke();
  };
  const incoming = Math.min(clip.fadeInSec ?? 0, clip.durationSec);
  ramp(0, incoming);
  ramp(clip.durationSec, Math.max(clip.durationSec - (clip.fadeOutSec ?? 0), incoming));
}
