import { memo, useLayoutEffect, useMemo, useRef, useState, type PointerEvent, type PointerEventHandler, type RefObject } from "react";
import { Captions, ChevronLeft, ChevronRight, CopyCheck, Plus, Trash2, X } from "lucide-react";
import { useEditing, type Edit } from "../control";
import { adjustCue, newCueTimes, replaceCue, restyleTrack, useSubtitleCatalog, type CueDrag } from "../subtitles";
import type { SubtitleCue, SubtitleStyle, SubtitleTrack } from "../types";
import { timelineTimeAtX } from "../timeline";
import { TimelineIndex, type TimelineWindow } from "../timelineWindow";
import { useLaneItems } from "./useLaneItems";
import { useTimelineEvent } from "./useTimelineEvent";
import { subtitleFont } from "./SubtitleOverlay";
import "./SubtitleEditor.css";

type EditTrack = (edit: Edit) => void;

export function useSubtitleEditor(saved: SubtitleTrack, duration: number, time: number,
  selectTrack: () => void, seek: (time: number) => void, onEdit?: EditTrack) {
  const [id, select] = useState<string | null>(null);
  // A gesture previews locally and commits a single history step on release.
  const [draft, preview] = useState<SubtitleCue | null>(null);
  useEditing(!!draft);
  const index = useMemo(() => new TimelineIndex(saved.cues), [saved.cues]);
  const selected = draft ?? index.get(id);
  const isNew = !!selected && !index.get(id);
  const close = () => { select(null); preview(null); };

  function open(cue: SubtitleCue, go = false) {
    selectTrack();
    select(cue.id);
    preview(null);
    if (go) seek(Math.min(duration, (cue.startSec + cue.endSec) / 2));
  }

  const add = useTimelineEvent(() => {
    if (!onEdit || !duration) return;
    const cue = { id: crypto.randomUUID(), ...newCueTimes(saved, time, duration), text: "" };
    open(cue, time >= duration);
    preview(cue);
  });

  const toggle = useTimelineEvent(() => {
    if (selected) return close();
    const cue = saved.cues.find(c => c.endSec > time) ?? saved.cues.at(-1);
    if (cue) open(cue, time < cue.startSec || time >= cue.endSec);
    else add();
  });

  function save(subtitles: SubtitleTrack) {
    preview(null);
    onEdit?.({ op: "subtitles", subtitles });
  }

  function commit(cue: SubtitleCue) {
    // An empty new cue stays local until the author enters a caption.
    if (!cue.text.trim()) return preview(cue);
    const previous = index.get(cue.id);
    if (previous && JSON.stringify(previous) === JSON.stringify(cue)) return preview(null);
    save(replaceCue(saved, cue));
  }

  function remove() {
    if (!id || !onEdit) return;
    if (index.get(id)) save({ ...saved, cues: saved.cues.filter(c => c.id !== id) });
    close();
  }

  return useMemo(() => ({ track: saved, index, draft, selected, open, close, add, toggle, preview, commit, remove,
    cancel: () => preview(null), editable: !!onEdit, duration, isNew, changing: !!draft,
    applyAll: (style: SubtitleStyle) => save(restyleTrack(draft ? replaceCue(saved, draft) : saved, style)),
  }), [index, draft, selected, add, toggle, onEdit, duration, isNew, saved, id, selectTrack, seek]);
}

type Editor = ReturnType<typeof useSubtitleEditor>;

interface Drag {
  cue: SubtitleCue;
  edge: CueDrag;
  pointer: number;
  x: number;
  moved: boolean;
  frame?: number;
  dx?: number;
}

export const SubtitleLane = memo(function SubtitleLane({ editor, viewport, scroller, scrub, seek }: {
  editor: Editor; viewport: TimelineWindow; scroller: RefObject<HTMLDivElement>;
  scrub: PointerEventHandler<HTMLDivElement>; seek: (x: number) => void;
}) {
  const drag = useRef<Drag | null>(null);
  const { selected, editable, duration } = editor;
  const { scale } = viewport;
  const pinned = useMemo(() => selected ? [selected] : [], [selected]);
  const { items, ...focus } = useLaneItems(editor.index, viewport, pinned);
  const offset = (clientX: number) => clientX + scroller.current!.scrollLeft;
  const cancel = () => {
    if (drag.current?.frame !== undefined) cancelAnimationFrame(drag.current.frame);
    drag.current = null;
  };
  useLayoutEffect(() => cancel, [editor.index]);
  const open = useTimelineEvent((cue: SubtitleCue) => editor.open(cue, true));
  const down = useTimelineEvent((e: PointerEvent<HTMLDivElement>, cue: SubtitleCue) => {
    e.stopPropagation();
    if (e.button !== 0 || drag.current) return;
    e.currentTarget.focus({ preventScroll: true });
    const edge = (e.target as HTMLElement).dataset.edge as CueDrag | undefined;
    const hit = cue === editor.draft ? cue :
      editor.index.hit(cue, timelineTimeAtX(e.clientX, scroller.current!, scale), scale);
    drag.current = { cue: hit, edge: edge ?? "move", pointer: e.pointerId, x: offset(e.clientX), moved: false };
    e.currentTarget.setPointerCapture(e.pointerId);
  });
  return <div className="tl-track tl-row-s" aria-label="Subtitle track" onPointerDown={scrub} {...focus}
    onPointerMove={e => {
      const d = drag.current;
      if (!editable || !duration || !d || d.pointer !== e.pointerId) return;
      const dx = offset(e.clientX) - d.x;
      if (!d.moved && Math.abs(dx) <= 2) return;
      if (!d.moved && d.cue !== editor.draft) editor.open(d.cue);
      d.moved = true;
      d.dx = dx;
      d.frame ??= requestAnimationFrame(() => {
        d.frame = undefined;
        editor.preview(adjustCue(d.cue, d.edge, d.dx! / scale, duration));
      });
    }}
    onPointerUp={e => {
      const d = drag.current;
      if (!d || d.pointer !== e.pointerId) return;
      cancel();
      if (!d.moved) {
        if (d.cue !== editor.draft) editor.open(d.cue);
        seek(e.clientX);
      } else {
        const result = adjustCue(d.cue, d.edge, (offset(e.clientX) - d.x) / scale, duration);
        if (result.startSec !== d.cue.startSec || result.endSec !== d.cue.endSec) editor.commit(result);
        else editor.cancel();
      }
    }}
    onLostPointerCapture={e => {
      if (drag.current?.pointer !== e.pointerId) return;
      if (drag.current.moved) editor.cancel();
      cancel();
    }}>
    {items.map(cue => <Cue key={cue.id} cue={cue} current={selected?.id === cue.id}
      scale={scale} open={open} down={down} />)}
    {editable && duration > 0 && !items.length && !editor.index.items.length &&
      <button type="button" className="tl-add-first" onPointerDown={e => e.stopPropagation()} onClick={editor.add}>
        <Plus size={13} />Add subtitle</button>}
  </div>;
});

const Cue = memo(function Cue({ cue, current, scale, open, down }: {
  cue: SubtitleCue; current: boolean; scale: number;
  open: (cue: SubtitleCue) => void; down: (event: PointerEvent<HTMLDivElement>, cue: SubtitleCue) => void;
}) {
  const width = (cue.endSec - cue.startSec) * scale;
  return <div className={`tl-clip tl-clip-s1${current ? " is-selected" : ""}`} data-lane-id={cue.id}
    role="button" tabIndex={0} aria-pressed={current} aria-label={`Subtitle · ${cue.text}`}
    title={`${cue.startSec.toFixed(3)} – ${cue.endSec.toFixed(3)} s\n${cue.text}`}
    style={{ left: cue.startSec * scale, width }}
    onKeyDown={e => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        open(cue);
      }
    }}
    onPointerDown={e => down(e, cue)}>
    {width > 14 && <div className="tl-handle tl-handle-l" data-edge="start" />}
    {width >= 25 && <span>{cue.text || "New subtitle"}</span>}
    {width > 14 && <div className="tl-handle tl-handle-r" data-edge="end" />}
  </div>;
});

export const SubtitleInspector = memo(function SubtitleInspector({ editor, cue, onEditAct }: {
  editor: Editor; cue: SubtitleCue; onEditAct?: () => void;
}) {
  const { presets } = useSubtitleCatalog();
  const { track, duration, editable, preview, commit } = editor;
  const { index, count, before, after } = editor.index.neighbours(cue);
  const style = cue.style ?? track.style;
  const update = (change: Partial<SubtitleStyle>, live = false) =>
    (live ? preview : commit)({ ...cue, style: { ...style, ...change } });
  const fonts = ["Montserrat", "Arial", "Helvetica Neue", "Georgia", "Impact", "PingFang SC"];
  const weights = [100, 200, 300, 400, 500, 600, 700, 800, 900];
  const hasOverrides = useMemo(() => track.cues.some(c => c.style), [track]);
  const canApply = editable && !!cue.text.trim() && (hasOverrides || !!cue.style);
  const timing = (edge: "start" | "end", value: number) => {
    const current = edge === "start" ? cue.startSec : cue.endSec;
    if (Number.isFinite(value) && value !== current) commit(adjustCue(cue, edge, value - current, duration));
  };
  return <aside className="cut-bin subtitle-inspector" aria-label="Subtitle editor">
    <header>
      <Captions size={17} /><strong>Subtitles</strong>
      <button type="button" title="Previous subtitle" aria-label="Previous subtitle"
        disabled={!before} onClick={() => editor.open(before, true)}><ChevronLeft size={15} /></button>
      <span>{index + 1} / {count}</span>
      <button type="button" title="Next subtitle" aria-label="Next subtitle"
        disabled={!after} onClick={() => editor.open(after, true)}><ChevronRight size={15} /></button>
      <button type="button" title="Close subtitles (Esc)" aria-label="Close subtitles" onClick={editor.close}><X size={15} /></button>
    </header>
    <div className="subtitle-options">
      <textarea key={cue.id} rows={2} aria-label="Subtitle text" placeholder="Type your subtitle…"
        readOnly={!editable} autoFocus={editor.isNew} value={cue.text}
        onChange={e => preview({ ...cue, text: e.currentTarget.value })}
        onKeyDown={e => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === "Escape") {
            e.preventDefault();
            if (editor.isNew) editor.close();
            else editor.cancel();
          }
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) e.currentTarget.blur();
        }}
        onBlur={() => {
          if (!editable || !editor.changing) return;
          const text = cue.text.trim().replace(/\n[ \t\n]*\n/g, "\n");
          if (!text && !editor.isNew) editor.cancel();
          else if (text) commit({ ...cue, text });
        }} />
      <div className="subtitle-time">
        <TimeField name="Start" value={cue.startSec} disabled={!editable || !duration} change={value => timing("start", value)} />
        <TimeField name="End" value={cue.endSec} disabled={!editable || !duration} change={value => timing("end", value)} />
        {editable && <button type="button" aria-label="Delete subtitle" title="Delete subtitle" onClick={editor.remove}>
          <Trash2 size={14} /></button>}
      </div>
      {!editable ? <>
        <p>Episode subtitles are read-only.</p>
        {onEditAct && <button type="button" onClick={onEditAct}>Edit in act</button>}
      </> : <>
        <div className="subtitle-style-heading">
          <strong>Style</strong>
          <button type="button" title="Apply this style to all subtitles in this cut" disabled={!canApply}
            onClick={() => editor.applyAll(style)}><CopyCheck size={13} />Apply to all</button>
        </div>
        <div className="subtitle-presets" role="group" aria-label="Subtitle presets">
          {presets.map(({ name, style: s }) => <button type="button" key={s.preset}
            aria-pressed={s.preset === style.preset} onClick={() => update(s)}>
            <span style={{ color: s.animation === "highlight" ? s.highlightColor : s.color,
              fontFamily: subtitleFont(s.fontFamily), fontWeight: s.fontWeight,
              WebkitTextStroke: `${s.strokeWidth * 15 / s.fontSize}px ${s.strokeColor}` }}>{name}</span>
          </button>)}
        </div>
        <div className="subtitle-selects">
          <label>Font<select value={style.fontFamily} onChange={e => update({ fontFamily: e.target.value })}>
            {!fonts.includes(style.fontFamily) && <option>{style.fontFamily}</option>}
            {fonts.map(font => <option key={font} style={{ fontFamily: subtitleFont(font) }}>{font}</option>)}
          </select></label>
          <label>Weight<select value={style.fontWeight} onChange={e => update({ fontWeight: Number(e.target.value) })}>
            {!weights.includes(style.fontWeight) && <option>{style.fontWeight}</option>}
            {weights.map(weight => <option key={weight}>{weight}</option>)}
          </select></label>
        </div>
        <StyleRange name="Size" value={style.fontSize} min={8} max={240} change={(fontSize, live) => update({ fontSize }, live)} />
        <StyleRange name="Spacing" value={style.letterSpacing} min={-10} max={50} step={0.5} change={(letterSpacing, live) => update({ letterSpacing }, live)} />
        <StyleRange name="Bottom" value={style.bottomPercent} max={95} percent change={(bottomPercent, live) => update({ bottomPercent }, live)} />
        <div className="subtitle-colors">
          <ColorField name="Text" value={style.color} change={color => update({ color })} />
          <ColorField name="Outline" value={style.strokeColor} change={strokeColor => update({ strokeColor })} />
        </div>
        <StyleRange name="Outline" value={style.strokeWidth} max={20} step={0.5} change={(strokeWidth, live) => update({ strokeWidth }, live)} />
        <StyleRange name="Shadow" value={style.shadowOpacity * 100} max={100} percent change={(value, live) => update({ shadowOpacity: value / 100 }, live)} />
        <StyleRange name="Opacity" value={style.opacity * 100} max={100} percent change={(value, live) => update({ opacity: value / 100 }, live)} />
        <StyleRange name="Backdrop" value={style.backgroundOpacity * 100} max={100} percent change={(value, live) => update({ backgroundOpacity: value / 100 }, live)} />
        <label className="subtitle-motion">Animation
          <select value={style.animation} onChange={e => update({ animation: e.target.value as SubtitleStyle["animation"] })}>
            <option value="none">None</option>
            <option value="fade">Fade</option>
            <option value="highlight">Word highlight</option>
          </select>
        </label>
        {style.animation === "highlight" && <ColorField name="Highlight" value={style.highlightColor} change={highlightColor => update({ highlightColor })} />}
        <p>Size, spacing and outline use pixels at 1080p.</p>
      </>}
    </div>
  </aside>;
});

function TimeField({ name, value, disabled, change }: {
  name: string; value: number; disabled: boolean; change: (value: number) => void;
}) {
  const [input, setInput] = useState<string | null>(null);
  return <label>{name} (s)
    <input type="number" min="0" step="0.001" disabled={disabled}
      value={input ?? value.toFixed(3)} onChange={e => setInput(e.currentTarget.value)}
      onKeyDown={e => {
        if (e.key === "Enter") e.currentTarget.blur();
        if (e.key === "Escape") setInput(null);
      }}
      onBlur={e => {
        if (input !== null) change(e.currentTarget.valueAsNumber);
        setInput(null);
      }} />
  </label>;
}

function StyleRange({ name, value, min = 0, max, step = 1, percent, change }: {
  name: string; value: number; min?: number; max: number; step?: number; percent?: boolean;
  change: (value: number, live: boolean) => void;
}) {
  const moving = useRef(false);
  const label = Number(value.toFixed(2)) + (percent ? "%" : "");
  return <label className="subtitle-range">{name}
    <input type="range" aria-label={name} aria-valuetext={label} min={min} max={max} step={step} value={value}
      onPointerDown={e => { moving.current = true; e.currentTarget.setPointerCapture(e.pointerId); }}
      onChange={e => change(e.currentTarget.valueAsNumber, moving.current)}
      onLostPointerCapture={e => {
        if (moving.current) change(e.currentTarget.valueAsNumber, false);
        moving.current = false;
      }} />
    <output>{label}</output>
  </label>;
}

function ColorField({ name, value, change }: { name: string; value: string; change: (value: string) => void }) {
  return <label className="subtitle-color">
    <input type="color" aria-label={name + " color"} value={value}
      onChange={e => change(e.currentTarget.value.toUpperCase())} />{name}
  </label>;
}
