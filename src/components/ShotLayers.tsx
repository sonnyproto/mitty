import { useEffect, useMemo, useRef, useState, type Ref, type RefObject } from "react";
import { BringToFront, Check, Image, Move, Plus, RefreshCw, RotateCcw, SendToBack, Trash2 } from "lucide-react";
import { poolLabel, matchesPoolSearch, type PoolRow } from "../pool";
import { SourceRow } from "./VideoPreview";
import { LayerPicture, type LayerDiagnostics } from "./LayerPicture";
import { layerBox, layerPlane, planeStyle, standbyPlane, type NextShot } from "../layerScene";
export type { LayerDiagnostics } from "./LayerPicture";
import { useEditing, type LayerEdit } from "../control";
import type { Asset, Placement, ResolvedLayer, TimelineClip } from "../types";

type LayerProps = {
  shot: TimelineClip;
  layers: ResolvedLayer[];
  assets: Map<string, Asset>;
  selected?: ResolvedLayer;
  select: (id: string) => void;
  edit: (command: LayerEdit) => void;
};

const clamp = (value: number, min: number, max: number) =>
  Math.round(Math.min(max, Math.max(min, value)) * 100) / 100;

type Gesture = {
  pointer: number;
  start: ResolvedLayer;
  delta: (e: React.PointerEvent) => Placement;
};

export function LayerStack({ shot, layers, assets, selected, select, edit, playhead, playing, opacity, monitorRef,
  next, diagnostics }: Omit<LayerProps, "shot"> & {
  shot: TimelineClip | null; next: NextShot | null; diagnostics: Ref<LayerDiagnostics>;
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
  useEffect(() => { cancel(); }, [shot?.id, !!selected]);

  function begin(e: React.PointerEvent, layer: ResolvedLayer, resize = false) {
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
    if (selected && shot && Object.keys(delta).length) {
      edit({ action: "set", clip: shot.id, id: gesture.start.id, manual: true, ...delta });
    }
  }

  const planes = useMemo(() => shot ? layers.map(layer => layerPlane(shot,
    drag.current?.start.id === layer.id ? { ...layer, ...draft } : layer, assets.get(layer.assetId))) : [],
    [shot, layers, draft, assets]);
  const standby = useMemo(() => standbyPlane(next, planes, assets), [next, planes, assets]);
  const outline = selected && (planes.find(plane => plane.layer.id === selected.id)?.box ??
    layerBox(selected, assets.get(selected.assetId)));
  return (
    <div ref={frame} className={selected ? "layer-stack is-editing" : "layer-stack"}
      onPointerMove={e => { if (drag.current?.pointer === e.pointerId) setDraft(drag.current.delta(e)); }}
      onPointerUp={finish} onLostPointerCapture={cancel} onPointerCancel={cancel}>
      {/* Fade the composite over the monitor's black background. Keep edit handles visible. */}
      <LayerPicture planes={planes} standby={standby} standbyAt={next?.at ?? 0} playhead={playhead}
        playing={playing} opacity={opacity} monitorRef={monitorRef} diagnostics={diagnostics} onPointerDown={begin} />
      {selected && outline && (
        <div className="layer-outline" style={planeStyle(outline)}>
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

export function LayerPanel({ shot, layers, assets, selected, select, edit, close, playVideo, canChoose, poolRows }: LayerProps & {
  canChoose: (asset: Asset) => boolean; poolRows: Map<string, PoolRow>;
  selected: ResolvedLayer; close: () => void; playVideo: (asset: Asset) => void;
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
      && canChoose(a) && matchesPoolSearch(a, poolRows.get(a.id), query));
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
                <span className="cut-bin-name">{poolRows.has(asset.id) ? poolLabel(poolRows.get(asset.id)!) : asset.name}</span>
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
