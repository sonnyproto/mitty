import { useEffect, useRef, useState, type RefObject } from "react";
import { BringToFront, Check, Image, Move, Plus, RefreshCw, RotateCcw, SendToBack, Trash2 } from "lucide-react";
import { SourceRow } from "./VideoPreview";
import { api, thumbUrl, videoSourceUrl } from "../api";
import { useEditing, type LayerEdit } from "../control";
import type { Asset, Placement, TimelineClip } from "../types";

export interface Visual extends Required<Placement> {
  id: string;
  assetId: string;
  anchorSec: number;
  manual?: Placement;
}

// The same bottom-to-top stable ordering and fit defaults as compose_shot.
export function resolveLayers(shot: TimelineClip | null): Visual[] {
  if (!shot) return [];
  const { base, layers = [], overrides = {} } = shot.composition ?? {};
  const source = { id: "base", assetId: shot.assetId, anchorSec: 0, layout: base };
  return [source, ...layers].map(({ id, assetId, anchorSec, layout }, index) => {
    const manual = Object.hasOwn(overrides, id) ? overrides[id] : undefined;
    return {
      id, assetId, anchorSec,
      x: 50, y: 50, scale: index ? 35 : 100, z: index ? 1 : 0,
      ...layout, ...manual, manual,
    };
  }).sort((a, b) => a.z - b.z);
}

// Only muted layers follow the transport. Hold the nearest frame outside
// the source range. A slow video decoder must never interrupt the audio.
function Video({ asset, time, playing, monitorRef }: {
  asset: Asset; time: number; playing: boolean; monitorRef?: RefObject<HTMLVideoElement>;
}) {
  const ownRef = useRef<HTMLVideoElement>(null);
  const ref = monitorRef ?? ownRef;
  const started = useRef(false);
  const correction = useRef(0);
  const [failed, setFailed] = useState(false);
  const url = videoSourceUrl(asset);
  useEffect(() => {
    const media = ref.current!;
    setFailed(false);
    started.current = false;
    correction.current = 0;
    media.src = url;
    return () => {
      media.pause();
      media.removeAttribute("src");
      media.load();
    };
  }, [url, ref]);
  useEffect(() => {
    const media = ref.current;
    if (!media || failed) return;
    const sync = () => {
      const end = Number.isFinite(media.duration) ? media.duration : Infinity;
      const running = playing && time >= 0 && time < end;
      const target = Math.max(0, Math.min(time, end - 0.001));
      const drift = Math.abs(media.currentTime - target);
      const now = performance.now();
      if (!running || !started.current) {
        if (drift > 0.002) media.currentTime = target;
        correction.current = now;
      } else if (!media.seeking && drift > 0.2 && now - correction.current >= 750) {
        media.currentTime = target;
        correction.current = now;
      }
      if (running && !started.current) void media.play().catch(error => {
        if (error.name !== "AbortError" && media.getAttribute("src") === url) setFailed(true);
      });
      if (!running && !media.paused) media.pause();
      started.current = running;
    };
    if (media.readyState >= 1) sync();
    else media.addEventListener("loadedmetadata", sync, { once: true });
    return () => media.removeEventListener("loadedmetadata", sync);
  }, [url, time, playing, failed, ref]);
  return <>
    <video className="cut-monitor-video" ref={ref} muted playsInline preload="auto" onError={() => setFailed(true)} />
    {failed && <span className="layer-warning" role="alert">Cannot play original video · {asset.name}</span>}
  </>;
}

function Still({ asset }: { asset: Asset }) {
  const [src, setSrc] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let mounted = true;
    void api.layerImage(asset.relPath).then(file => {
      if (mounted) setSrc(thumbUrl(file));
    }).catch(() => { if (mounted) setFailed(true); });
    return () => { mounted = false; };
  }, [asset.relPath, asset.mtimeMs]);
  if (failed) return <span className="layer-warning">Preview unavailable · {asset.name}</span>;
  return src ? <img className="cut-monitor-video" src={src} draggable={false} alt="" onError={() => setFailed(true)} /> : null;
}

function rect(layer: Visual, asset?: Asset) {
  const aspect = asset?.width && asset.height ? asset.width / asset.height : 16 / 9;
  const ratio = aspect / (16 / 9);
  return {
    left: layer.x + "%", top: layer.y + "%",
    width: layer.scale * Math.min(ratio, 1) + "%",
    height: layer.scale * Math.min(1 / ratio, 1) + "%",
  };
}

type LayerProps = {
  shot: TimelineClip;
  layers: Visual[];
  assets: Map<string, Asset>;
  selected?: Visual;
  select: (id: string) => void;
  edit: (command: LayerEdit) => void;
};

const clamp = (value: number, min: number, max: number) =>
  Math.round(Math.min(max, Math.max(min, value)) * 100) / 100;

type Gesture = {
  pointer: number;
  start: Visual;
  delta: (e: React.PointerEvent) => Placement;
};

export function LayerStack({ shot, layers, assets, selected, select, edit, playhead, playing, opacity, monitorRef }: LayerProps & {
  playhead: number; playing: boolean; opacity: number; monitorRef: RefObject<HTMLVideoElement>;
}) {
  const frame = useRef<HTMLDivElement>(null);
  const drag = useRef<Gesture | null>(null);
  const [draft, setDraft] = useState<Placement | null>(null);
  useEditing(draft !== null);

  function cancel() {
    drag.current = null;
    setDraft(null);
  }
  useEffect(() => { cancel(); }, [shot.id, !!selected]);

  function begin(e: React.PointerEvent, layer: Visual, resize = false) {
    if (!selected || !frame.current || drag.current || e.button !== 0) return;
    e.preventDefault();
    const field = document.activeElement;
    if (field instanceof HTMLInputElement && field.closest(".layer-number")) field.blur();
    const { left, top, width, height } = frame.current.getBoundingClientRect();
    const { clientX, clientY, pointerId } = e;
    const centerX = left + width * layer.x / 100;
    const centerY = top + height * layer.y / 100;
    const distance = (x: number, y: number) => Math.max(1, Math.hypot(x - centerX, y - centerY));
    const radius = distance(clientX, clientY);
    frame.current.setPointerCapture(pointerId);
    select(layer.id);
    setDraft({});
    drag.current = {
      pointer: pointerId,
      start: layer,
      delta: (ev) => {
        const diff: Placement = {};
        const dx = ev.clientX - clientX, dy = ev.clientY - clientY;
        if (resize) {
          const scale = clamp(layer.scale * distance(ev.clientX, ev.clientY) / radius, 1, 400);
          if (scale !== layer.scale) diff.scale = scale;
        } else {
          const x = clamp(layer.x + dx * 100 / width, 0, 100);
          const y = clamp(layer.y + dy * 100 / height, 0, 100);
          if (dx && x !== layer.x) diff.x = x;
          if (dy && y !== layer.y) diff.y = y;
        }
        return diff;
      },
    };
  }

  function finish(e: React.PointerEvent) {
    const gesture = drag.current;
    if (!gesture || e.pointerId !== gesture.pointer) return;
    const delta = gesture.delta(e);
    cancel();
    if (selected && Object.keys(delta).length) {
      edit({ action: "set", clip: shot.id, id: gesture.start.id, manual: true, ...delta });
    }
  }

  const current = (layer: Visual) => drag.current?.start.id === layer.id ? { ...layer, ...draft } : layer;
  return (
    <div ref={frame} className={selected ? "layer-stack is-editing" : "layer-stack"}
      onPointerMove={e => { if (drag.current?.pointer === e.pointerId) setDraft(drag.current.delta(e)); }}
      onPointerUp={finish} onLostPointerCapture={cancel} onPointerCancel={cancel}>
      {/* Fade the composite over the monitor's black background. Keep edit handles visible. */}
      <div className="layer-composite" style={{ position: "absolute", inset: 0, opacity }}>
        {layers.map(layer => {
          const asset = assets.get(layer.assetId);
          return (
            <div key={layer.id} className="layer-plane" style={rect(current(layer), asset)}
              onPointerDown={e => begin(e, layer)}>
              {!asset ? <span className="layer-warning">Missing media</span> :
                asset.mediaKind === "image" ?
                  <Still key={asset.id + asset.mtimeMs} asset={asset} /> :
                  <Video asset={asset} time={shot.inSec + playhead - shot.startSec - layer.anchorSec}
                    playing={playing} monitorRef={layer.id === "base" ? monitorRef : undefined} />}
            </div>
          );
        })}
      </div>
      {selected && (
        <div className="layer-outline" style={rect(current(selected), assets.get(selected.assetId))}>
          <span className="layer-center" title="Move selected layer" onPointerDown={e => begin(e, selected)}>
            <Move size={14} />
          </span>
          {["nw", "ne", "sw", "se"].map(corner => (
            <span key={corner} className={"layer-grip " + corner} title="Resize proportionally"
              onPointerDown={e => begin(e, selected, true)} />
          ))}
        </div>
      )}
    </div>
  );
}

function NumberField({ label, value, min, max, commit }: {
  label: string; value: number; min: number; max: number; commit: (n: number) => void;
}) {
  const [dirty, setDirty] = useState(false);
  useEditing(dirty);
  return (
    <label className="layer-number">
      <span>{label}</span>
      <input type="number" min={min} max={max} step="0.1" defaultValue={value}
        onChange={() => setDirty(true)}
        onBlur={e => {
          setDirty(false);
          const next = e.currentTarget.valueAsNumber;
          const valid = Number.isFinite(next) ? clamp(next, min, max) : value;
          e.currentTarget.value = String(valid);
          if (valid !== value) commit(valid);
        }}
        onKeyDown={e => {
          if (e.key === "Escape") {
            e.stopPropagation();
            e.currentTarget.value = String(value);
            e.currentTarget.blur();
          } else if (e.key === "Enter") e.currentTarget.blur();
        }} />
    </label>
  );
}

function newLayerId() {
  const words = crypto.getRandomValues(new Uint32Array(4));
  return "layer_" + Array.from(words, n => n.toString(16).padStart(8, "0")).join("");
}

export function LayerPanel({ shot, layers, assets, selected, select, edit, close, playVideo }: LayerProps & {
  selected: Visual; close: () => void; playVideo: (asset: Asset) => void;
}) {
  const clip = shot.id;
  const { id, x, y, scale, manual } = selected;
  const top = layers[layers.length - 1];
  const bottom = layers[0];
  const change = (patch: Placement) => edit({ action: "set", clip, id, manual: true, ...patch });
  const [picker, setPicker] = useState<"add" | "replace" | null>(null);
  const [query, setQuery] = useState("");

  function pick(action: "add" | "replace") {
    setQuery("");
    setPicker(action);
  }
  if (picker) {
    const visuals = Array.from(assets.values()).filter(a =>
      !a.referenceRejected && a.mediaKind !== "audio" && (picker === "add" || id !== "base" || a.mediaKind === "video")
      && a.relPath.toLowerCase().includes(query.toLowerCase()));
    return (
      <div className="cut-bin layer-panel" onKeyDown={e => {
        if (e.key === "Escape") { e.stopPropagation(); setPicker(null); }
      }}>
        <div className="cut-bin-head">
          <span>{picker === "add" ? "ADD LAYER" : "REPLACE SOURCE"}</span>
          <button onClick={() => setPicker(null)}>Cancel</button>
        </div>
        <input className="layer-search" aria-label="Find visual media" placeholder="Search media" autoFocus
          value={query} onChange={e => setQuery(e.target.value)} />
        <div className="cut-bin-list">
          {!visuals.length && <div className="cut-bin-empty">No matching media in this project.</div>}
          {visuals.map(asset => (
            <SourceRow key={asset.id} asset={asset} onPlay={playVideo}>
              <button className="cut-bin-item" title={asset.relPath} onClick={() => {
                const next = picker === "replace" ? id : newLayerId();
                edit({ action: picker, clip, id: next, asset: asset.id });
                select(next);
                setPicker(null);
              }}>
                {asset.mediaKind === "image" && <Image size={14} />}
                <span className="cut-bin-name">{asset.name}</span>
              </button>
            </SourceRow>
          ))}
        </div>
      </div>
    );
  }
  return (
    <div className="cut-bin layer-panel">
      <div className="cut-bin-head">
        <span>SHOT LAYERS</span>
        <button onClick={close} title="Close layers (Esc)"><Check size={13} />Done</button>
      </div>
      <div className="layer-controls">
        <button className="layer-add" onClick={() => pick("add")}><Plus size={14} />Add layer</button>
        <div className="layer-list">
          {[...layers].reverse().map(l => {
            const asset = assets.get(l.assetId);
            return (
              <SourceRow key={l.id} asset={asset} onPlay={playVideo}>
                <button title={l.id + " · " + (asset?.relPath ?? "Missing")}
                  className="cut-bin-item" aria-pressed={id === l.id} onClick={() => select(l.id)}>
                  {asset?.mediaKind === "image" && <Image size={14} />}
                  <span className="cut-bin-name">{asset?.name ?? "Missing"}</span>
                  {l.id === "base" && <small>V1</small>}
                  {l.manual && <span className="layer-adjusted" title="Manually adjusted" />}
                </button>
              </SourceRow>
            );
          })}
        </div>
        <div className="layer-fields">
          <NumberField key={id + "x" + x} label="X %" min={0} max={100} value={x} commit={x => change({ x })} />
          <NumberField key={id + "y" + y} label="Y %" min={0} max={100} value={y} commit={y => change({ y })} />
          <NumberField key={id + "s" + scale} label="Size %" min={1} max={400} value={scale} commit={scale => change({ scale })} />
        </div>
        <div className="layer-actions">
          <button title="Bring to front" disabled={id === top.id || top.z >= 2147483647} onClick={() => change({ z: top.z + 1 })}>
            <BringToFront size={14} />Front
          </button>
          <button title="Send to back" disabled={id === bottom.id || bottom.z <= -2147483648} onClick={() => change({ z: bottom.z - 1 })}>
            <SendToBack size={14} />Back
          </button>
        </div>
        <div className="layer-actions">
          <button title="Restore latest layout" disabled={!manual} onClick={() => edit({ action: "reset", clip, id })}>
            <RotateCcw size={13} />Reset
          </button>
          <button title="Replace picture only" onClick={() => pick("replace")}>
            <RefreshCw size={13} />Swap
          </button>
          {id !== "base" && <button title="Remove layer from this shot" aria-label="Remove layer" onClick={() => {
            edit({ action: "remove", clip, id });
            select("base");
          }}><Trash2 size={13} /></button>}
        </div>
      </div>
    </div>
  );
}
