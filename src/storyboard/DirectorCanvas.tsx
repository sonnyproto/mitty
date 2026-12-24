import { Fragment, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  ArrowRight, Expand, GripVertical, ImagePlus, ListOrdered,
  Minus, PencilLine, Plus, Replace, Spline,
} from "lucide-react";
import type { Asset, EpisodeInfo, StoryboardFrame, StoryboardShot } from "../types";
import { DrawingLayer, DrawingTools, DEFAULT_BRUSH, type Brush } from "./Marks";
import { layoutShots, guidePath, type Box } from "./geometry";
import { shotLabel, timecode } from "./sequence";
import { aspectOf, sourceKey, Still } from "./Still";
import { PreviewImages } from "./previewImages";
import { useDirectorCamera } from "./useDirectorCamera";

interface Props {
  episode: EpisodeInfo;
  act: string;
  shots: StoryboardShot[];
  starts: number[];
  selected: number;
  images: Map<string, Asset>;
  select: (id: string) => void;
  details: (id: string) => void;
  pick: (id: string, frame: StoryboardFrame) => void;
  change: (index: number, patch: Partial<StoryboardShot>) => void;
  onChange: (shots: StoryboardShot[]) => void;
  children: ReactNode;
}

function Guides({ boxes }: { boxes: Box[] }) {
  return <svg className="director-links" aria-hidden width="1" height="1">
    <defs><marker id="director-arrow" markerWidth="8" markerHeight="8" refX="6" refY="4" orient="auto">
      <path d="M1 1 L6 4 L1 7" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" />
    </marker></defs>
    {boxes.slice(1).map((box, i) =>
      <path key={i} d={guidePath(boxes[i], box)} markerEnd="url(#director-arrow)" />)}
  </svg>;
}

const notes = [["camera", "Camera & framing"], ["action", "Action"], ["dialogue", "Dialogue"]] as const;

function Panel({ shot, index, start, box, brush, active, images, loader, select, change, details, pick }: {
  shot: StoryboardShot; index: number; start: number; box: Box; brush: Brush; active?: StoryboardFrame;
  loader: PreviewImages; select: (frame: StoryboardFrame) => void;
} & Pick<Props, "images" | "change" | "details" | "pick">) {
  const label = shotLabel(index);
  function image(frame: StoryboardFrame) {
    const path = (frame === "end" ? shot.endImagePath : shot.imagePath) ?? null;
    const asset = images.get(path ?? "");
    const drawing = !!asset && brush.tool !== "select";
    return <div className="director-picture" data-frame={frame} data-active={frame === active}
      data-drawing={drawing}>
      <div className="board-frame">
        <Still key={sourceKey(asset)} asset={asset} path={path} loader={loader}>
          {asset && <DrawingLayer shot={shot} frame={frame} aspect={aspectOf(asset)} brush={brush}
            onChange={patch => change(index, patch)} />}
        </Still>
      </div>
      {!asset && <button className="director-choose" aria-label={path ? "Replace missing frame" : "Choose frame"}
        onClick={() => pick(shot.id, frame)} />}
      {asset && <button className="director-replace" title={"Replace " + frame + " frame"}
        aria-label={"Replace " + frame + " frame"} onClick={() => pick(shot.id, frame)}>
        <Replace size={15} />Replace
      </button>}
    </div>;
  }
  return <article className="director-panel" data-shot-index={index} aria-label={label} data-active={!!active}
    style={{ width: box.width, height: box.height, transform: `translate(${box.x}px, ${box.y}px)` }}
    onPointerDownCapture={e => {
      const frame = (e.target as Element).closest<HTMLElement>("[data-frame]")?.dataset.frame;
      select(frame === "end" ? "end" : frame === "start" ? "start" : active ?? "start");
    }}
    onFocusCapture={() => { if (!active) select("start"); }}>
    <header>
      <GripVertical size={15} aria-hidden />
      <strong title="Drag to position this shot">{label}</strong>
      <input aria-label={label + " title"} placeholder="Shot title" value={shot.title}
        onChange={e => change(index, { title: e.target.value })} />
      <input aria-label={label + " scene"} placeholder="Scene heading" value={shot.scene ?? ""}
        onChange={e => change(index, { scene: e.target.value })} />
      <code>{timecode(start)}</code>
      <button className="director-edit" aria-label={"Edit " + label} title="Edit duration, sound and notes"
        onClick={() => details(shot.id)}>{shot.durationMs / 1000}s <PencilLine size={14} /></button>
    </header>
    <div className="director-content">
      {image("start")}
      {shot.endImagePath && <><ArrowRight className="director-across" size={28} />{image("end")}</>}
      <div className="director-notes">
        {notes.map(([field, title]) => <label key={field}>
          <span>{title}</span>
          <textarea aria-label={label + " " + title} value={shot[field] ?? ""} placeholder="—"
            onChange={e => change(index, { [field]: e.target.value })} />
        </label>)}
      </div>
    </div>
  </article>;
}

export function DirectorCanvas({ episode, act, shots, selected, starts, images, select, pick,
  details, change, onChange, children }: Props) {
  const [brush, setBrush] = useState(DEFAULT_BRUSH);
  const [loader] = useState(() => new PreviewImages());
  const [endId, setEndId] = useState<string | null>(null);
  const [guides, setGuides] = useState(true);
  const rail = useRef<HTMLDivElement>(null);
  const shot = shots[selected];
  const frame = shot.id === endId && shot.endImagePath ? "end" : "start";
  const boxes = useMemo(() => layoutShots(shots), [shots]);
  const { stage, viewport, camera, frame: reveal, moving, panning, zoom, handlers, cancel } =
    useDirectorCamera(boxes, selected, (i, at) => change(i, { canvasX: at.x, canvasY: at.y }));
  const placed = useMemo(() => moving ? boxes.map((box, i) =>
    i === moving.index ? { ...box, ...moving.at } : box) : boxes, [boxes, moving]);
  const previous = useRef({ shot, count: shots.length, selected });
  useLayoutEffect(() => {
    const prior = previous.current;
    if (shots.length !== prior.count || (shot.id === prior.shot.id &&
      (prior.selected !== selected || prior.shot.endImagePath !== shot.endImagePath))) {
      reveal([boxes[selected]]);
      if (shot.endImagePath && prior.shot.endImagePath !== shot.endImagePath) setEndId(shot.id);
    }
    previous.current = { shot, count: shots.length, selected };
  }, [shots, selected]);
  useLayoutEffect(() => {
    const el = rail.current!;
    const button = el.querySelector<HTMLElement>("[aria-current]");
    if (button) el.scrollLeft = button.offsetLeft - (el.clientWidth - button.offsetWidth) / 2;
  }, [shot.id, selected]);

  function go(i: number) {
    if (!shots[i]) return;
    select(shots[i].id);
    setEndId(null);
    reveal([boxes[i]]);
  }
  function tidy() {
    const next = shots.map(item => ({ ...item, canvasX: undefined, canvasY: undefined }));
    if (shots.some(item => item.canvasX !== undefined)) onChange(next);
    reveal([layoutShots(next)[selected]]);
  }
  const { x, y, zoom: scale } = camera;
  const step = Math.max(12, 24 * scale);

  return <div className="director">
    <div className="director-tools">
      <DrawingTools brush={brush} onChange={setBrush} shot={shot} frame={frame}
        onEdit={patch => change(selected, patch)} episode={episode} act={act} />
    </div>
    <div ref={stage} className="director-stage" role="region" aria-label="Storyboard canvas" tabIndex={0}
      style={{ backgroundSize: `${step}px ${step}px`, backgroundPosition: `${x % step}px ${y % step}px` }}
      data-moving={!!moving || panning} {...handlers}
      onKeyDown={e => {
        if (e.target !== e.currentTarget || e.metaKey || e.ctrlKey || e.altKey) return;
        if (e.key === "Escape") { cancel(); setBrush({ ...brush, tool: "select" }); }
        else if (e.key === "ArrowLeft") go(selected - 1);
        else if (e.key === "ArrowRight") go(selected + 1);
        else if (e.key === "+" || e.key === "=") zoom(1.25);
        else if (e.key === "-") zoom(0.8);
        else if (e.key === "0") reveal(boxes);
        else return;
        e.preventDefault();
      }}>
      <div className="director-world" style={{ transform: `translate3d(${x}px, ${y}px, 0) scale(${scale})` }}>
        {guides && <Guides boxes={placed} />}
        {shots.map((item, i) => {
          const box = placed[i];
          if (i !== selected && (x + (box.x + box.width) * scale < -96 || x + box.x * scale > viewport.width + 96 ||
            y + (box.y + box.height) * scale < -96 || y + box.y * scale > viewport.height + 96)) return null;
          return <Panel key={item.id} shot={item} index={i} start={starts[i]} box={box}
            active={i === selected ? frame : undefined} brush={brush} images={images} loader={loader}
            select={target => { select(item.id); setEndId(target === "end" ? item.id : null); }}
            change={change} details={details} pick={pick} />;
        })}
      </div>
    </div>
    <div className="director-actions">
      <div ref={rail} className="director-rail" role="group" aria-label="Playback order">
        {shots.map((item, i) => <Fragment key={item.id}>
          {!!i && <ArrowRight size={14} aria-hidden />}
          <button title={shotLabel(i) + " · " + timecode(starts[i])} aria-label={"Go to " + shotLabel(i)}
            aria-current={selected === i ? "step" : undefined} onClick={() => go(i)}>
            {String(i + 1).padStart(2, "0")}
          </button>
        </Fragment>)}
      </div>
      <div className="director-group" role="group" aria-label={shotLabel(selected) + " actions"}>
        <button title="Edit shot details" aria-label="Edit shot" onClick={() => details(shot.id)}>
          <PencilLine size={15} /><span>Edit</span>
        </button>
        <button title={shot.endImagePath ? "Replace end frame" : "Add end frame"}
          aria-label={shot.endImagePath ? "Replace end frame" : "Add end frame"}
          onClick={() => pick(shot.id, "end")}>
          <ImagePlus size={16} /><span>End frame</span>
        </button>
        {children}
      </div>
    </div>
    <div className="director-nav">
      <button aria-label="Show sequence guides" title="Show sequence guides" aria-pressed={guides}
        onClick={() => setGuides(!guides)}><Spline size={15} /><span>Guides</span></button>
      <button aria-label="Tidy layout" title="Tidy shots into playback order" onClick={tidy}>
        <ListOrdered size={15} /><span>Tidy</span>
      </button>
      <button aria-label="Zoom out" onClick={() => zoom(0.8)}><Minus size={15} /></button>
      <button aria-label="Center selected shot" title="Center selected shot" onClick={() => go(selected)}>
        {Math.round(scale * 100)}%
      </button>
      <button aria-label="Zoom in" onClick={() => zoom(1.25)}><Plus size={15} /></button>
      <button aria-label="Fit all shots" title="Fit all shots" onClick={() => reveal(boxes)}>
        <Expand size={14} /><span>Fit</span></button>
    </div>
  </div>;
}
