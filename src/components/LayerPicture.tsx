import { useImperativeHandle, useLayoutEffect, useRef, useState, type Ref, type RefObject } from "react";
import { useProjectActive, useProjectScope } from "../workspace/ProjectScope";
import { LayerGpu } from "../layerGpu";
import { planeStyle, type Plane } from "../layerScene";
import type { Asset, ResolvedLayer } from "../types";

type Cache = { hits: number; reuses: number };

export type LayerDiagnostics = {
  state: () => ReturnType<LayerGpu["state"]> & {
    fallback: string | null;
    predecode: Cache & {
      asset: string | null; ready: boolean; time: number | null; muted: boolean; paused: boolean;
    };
  };
};

function decoded(video: HTMLVideoElement | null) {
  return !!video && video.readyState >= 2 && !video.seeking && !video.error;
}

// The same keyed element changes from paused predecode to visible playback.
// Rebinding the monitor reference must never reload its original media.
function Video({ asset, time, playing, standby, cache, monitorRef }: {
  asset: Asset; time: number; playing: boolean; standby: boolean;
  cache: Cache; monitorRef?: RefObject<HTMLVideoElement>;
}) {
  const { videoSourceUrl } = useProjectScope();
  const ref = useRef<HTMLVideoElement>(null);
  useImperativeHandle(monitorRef, () => ref.current!, []);
  const started = useRef(false);
  const correction = useRef(0);
  const previousStandby = useRef(standby);
  const [failed, setFailed] = useState(false);
  const [cors, setCors] = useState(true);
  const url = videoSourceUrl(asset);
  useLayoutEffect(() => {
    const media = ref.current!;
    started.current = false;
    media.muted = true;
    media.src = url;
    return () => {
      media.pause();
      media.removeAttribute("src");
      media.load();
    };
  }, [url, cors]);
  useLayoutEffect(() => {
    const media = ref.current!;
    if (failed) return;
    const promoted = previousStandby.current && !standby;
    previousStandby.current = standby;
    const warm = promoted && decoded(media) && Math.abs(media.currentTime - time) < 0.08;
    if (promoted) cache.reuses++;
    if (warm) cache.hits++;
    const sync = () => {
      const end = Number.isFinite(media.duration) ? media.duration : Infinity;
      const running = playing && time >= 0 && time < end;
      const target = Math.max(0, Math.min(time, end - 0.001));
      const drift = Math.abs(media.currentTime - target);
      const now = performance.now();
      if (!running || !started.current) {
        // Don't flush a decoded first frame over one display tick of latency.
        if (drift > 0.002 && !(running && warm)) media.currentTime = target;
        correction.current = now;
      } else if (!media.seeking && drift > 0.2 && now - correction.current >= 750) {
        media.currentTime = target;
        correction.current = now;
      }
      if (running && !started.current) void media.play().catch(error => {
        if (error.name !== "AbortError" && media.getAttribute("src") === url && !media.error) setFailed(true);
      });
      if (!running && !media.paused) media.pause();
      started.current = running;
    };
    if (media.readyState >= 1) sync();
    else media.addEventListener("loadedmetadata", sync, { once: true });
    return () => media.removeEventListener("loadedmetadata", sync);
  }, [url, time, playing, failed, standby, cache, cors]);
  return <>
    <video className="cut-monitor-video" ref={ref} muted playsInline preload="auto"
      crossOrigin={cors ? "anonymous" : undefined}
      onError={e => {
        if (!e.currentTarget.error) return;
        if (cors) setCors(false);
        else setFailed(true);
      }} />
    {failed && <span className="layer-warning" role="alert">Cannot play original video · {asset.name}</span>}
  </>;
}

function Still({ asset }: { asset: Asset }) {
  const { api, thumbUrl } = useProjectScope();
  const [src, setSrc] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [cors, setCors] = useState(true);
  useLayoutEffect(() => {
    let mounted = true;
    void api.layerImage(asset.relPath).then(file => {
      if (mounted) setSrc(thumbUrl(file));
    }).catch(() => { if (mounted) setFailed(true); });
    return () => { mounted = false; };
  }, [api, thumbUrl, asset.relPath, asset.mtimeMs]);
  return <>
    <img className="cut-monitor-video" crossOrigin={cors ? "anonymous" : undefined}
      src={src ?? undefined} draggable={false} alt="" onError={() => cors ? setCors(false) : setFailed(true)} />
    {failed && <span className="layer-warning">Preview unavailable · {asset.name}</span>}
  </>;
}

interface Props {
  planes: Plane[];
  standby: Plane | null;
  standbyAt: number;
  playhead: number;
  playing: boolean;
  opacity: number;
  monitorRef: RefObject<HTMLVideoElement>;
  diagnostics: Ref<LayerDiagnostics>;
  onPointerDown: (e: React.PointerEvent, layer: ResolvedLayer) => void;
}

// Keep the editor mounted, but release all decoders, including standby, and
// create a fresh canvas for the next WebGL context when this tab returns.
export function LayerPicture(props: Props) {
  const foreground = useProjectActive();
  return foreground ? <ActivePicture {...props} /> : null;
}

function ActivePicture({ planes, standby, standbyAt, playhead, playing, opacity,
  monitorRef, diagnostics, onPointerDown }: Props) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const gpu = useRef<LayerGpu | null>(null);
  const fallback = useRef<string | null>(null);
  const cache = useRef<Cache>({ hits: 0, reuses: 0 });

  useLayoutEffect(() => () => {
    gpu.current?.dispose();
    gpu.current = null;
  }, []);

  // The source elements are in Rust's compositing order. Updating the playhead
  // only syncs the muted videos, never reallocates textures or issues IPC.
  useLayoutEffect(() => {
    if (fallback.current) return;
    const surface = canvas.current!;
    const fail = (reason: string) => {
      fallback.current = reason;
      gpu.current?.dispose();
      gpu.current = null;
    };
    try {
      if (planes.length < 2 || planes.some(plane => !plane.asset)) {
        gpu.current?.setScene([]);
        return;
      }
      const sources = surface.parentElement!.querySelectorAll<HTMLImageElement | HTMLVideoElement>(
        ".layer-plane:not([data-predecode]) > .cut-monitor-video");
      if (sources.length !== planes.length) return fail("Incomplete media stack");
      gpu.current ??= new LayerGpu(surface, fail);
      gpu.current.setScene(planes.map((plane, index) => ({ plane, source: sources[index] })));
    } catch (err) {
      fail(String(err));
    }
  }, [planes]);

  useImperativeHandle(diagnostics, () => ({
    state() {
      const video = canvas.current?.parentElement?.querySelector<HTMLVideoElement>("[data-predecode] video") ?? null;
      return {
        ...gpu.current?.state() ?? { mode: "dom", frames: 0, uploads: 0, textures: 0 },
        fallback: fallback.current,
        predecode: { ...cache.current, asset: standby?.asset?.id ?? null, ready: decoded(video),
          time: video?.currentTime ?? null, muted: video?.muted ?? true, paused: video?.paused ?? true },
      };
    },
  }), [standby]);

  const displayed = standby ? [...planes, standby] : planes;
  return (
    <div className="layer-composite" style={{ position: "absolute", inset: 0, opacity }}>
      {displayed.map(plane => {
        const { asset, layer, key, box, offset } = plane;
        const ahead = plane === standby;
        return (
          <div key={key} className="layer-plane" data-predecode={ahead || undefined} aria-hidden={ahead || undefined}
            style={ahead ? { ...planeStyle(box), opacity: 0, pointerEvents: "none" } : planeStyle(box)}
            onPointerDown={e => onPointerDown(e, layer)}>
            {!asset ? <span className="layer-warning">Missing media</span> :
              asset.mediaKind === "image" ? <Still asset={asset} /> :
                <Video asset={asset} time={(ahead ? standbyAt : playhead) + offset}
                  playing={!ahead && playing} standby={ahead} cache={cache.current}
                  monitorRef={!ahead && layer.id === "base" ? monitorRef : undefined} />}
          </div>
        );
      })}
      <canvas ref={canvas} hidden aria-hidden="true"
        style={{ position: "absolute", inset: 0, width: "100%", height: "100%", pointerEvents: "none" }} />
    </div>
  );
}
