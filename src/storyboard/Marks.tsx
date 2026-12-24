import {
  createContext, memo, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState,
  type PointerEvent, type ReactNode,
} from "react";
import { ArrowUpRight, Brush as Paintbrush, Check, Copy, Eraser, FileImage, LoaderCircle, MousePointer2,
  Redo2, Trash2, Undo2, X } from "lucide-react";
import { api } from "../api";
import { useEditing } from "../control";
import type { EpisodeInfo, StoryboardFrame, StoryboardMark, StoryboardShot } from "../types";
import type { StoryboardSession } from "../workspace/storyboardSession";
import { appendPoint, DEFAULT_WIDTH, framePath, hitLine, imagePoint, INK_WIDTH, inkLines, InkHistory } from "./ink";

export interface Brush {
  tool: "select" | "arrow" | "pen" | "erase";
  color: string;
  width: number;
}

const palette = [["Red", "#ff4138"], ["Cyan", "#05cdec"], ["Green", "#42d778"],
  ["Yellow", "#ffda28"], ["White", "#ffffff"]] as const;
export const DEFAULT_BRUSH: Brush = { tool: "select", color: palette[0][1], width: DEFAULT_WIDTH };

type Patch = (patch: Partial<StoryboardShot>) => void;
type Notice = { path?: string; error?: string };
const InkContext = createContext<{
  session: StoryboardSession;
  history: InkHistory;
  report: (value: Notice) => void;
} | null>(null);

export function DrawingProvider({ session, children }: { session: StoryboardSession; children: ReactNode }) {
  const [notice, report] = useState<Notice | null>(null);
  const context = useMemo(() => ({ history: new InkHistory(), session, report }), [session, session.loadId]);
  return <InkContext.Provider value={context}>
    {children}
    {notice && <ReferenceNotice {...notice} close={() => report(null)} />}
  </InkContext.Provider>;
}

function ReferenceNotice({ path, error, close }: Notice & { close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [copied, setCopied] = useState(false);
  const [manual, setManual] = useState(false);
  useEditing(true);
  useLayoutEffect(() => {
    const panel = ref.current!;
    panel.showModal();
    return () => panel.close();
  }, []);
  async function copy() {
    if (!path) return;
    input.current?.select();
    try {
      await navigator.clipboard.writeText(path);
      setCopied(true);
    } catch {
      if (document.execCommand("copy")) setCopied(true);
      else setManual(true);
    }
  }
  return <dialog className="motion-notice" ref={ref} aria-label="Motion reference"
    onCancel={e => { e.preventDefault(); close(); }}>
    <header><strong>{error ? "Storyboard" : "Reference ready"}</strong>
      <button className="tb-btn tb-icon" aria-label="Close" onClick={close}><X size={16} /></button>
    </header>
    {error ? <p role="alert">{error}</p> : <>
      <p>The temporary PNG includes the selected frame and its marks. The original is unchanged. Nothing was uploaded.</p>
      <input ref={input} value={path} aria-label="Temporary reference path" readOnly onFocus={e => e.target.select()} />
      {manual && !copied && <p role="status">Press ⌘C or Ctrl+C to copy the selected path.</p>}
      <button className="tb-btn tb-btn-ink" onClick={() => void copy()}>
        {copied ? <Check size={15} /> : <Copy size={15} />}{copied ? "Copied" : "Copy path"}
      </button>
    </>}
  </dialog>;
}

interface ToolsProps {
  brush: Brush;
  onChange: (brush: Brush) => void;
  shot?: StoryboardShot;
  frame: StoryboardFrame;
  episode: EpisodeInfo;
  act: string;
  onEdit: Patch;
}

const tools = [
  ["select", MousePointer2, "Select and move shots"],
  ["arrow", ArrowUpRight, "Motion path with arrowhead · Hold Shift for a straight line"],
  ["pen", Paintbrush, "Pen · Hold Shift for a straight line"],
  ["erase", Eraser, "Erase strokes"],
] as const;

export function DrawingTools({ brush, onChange, shot, frame, episode, act, onEdit }: ToolsProps) {
  const ink = useContext(InkContext);
  const [preparing, setPreparing] = useState(false);
  useEditing(preparing);
  const marked = shot?.marks?.some(mark => mark.frame === frame);
  const undo = shot && ink?.history.can(shot, frame);
  const redo = shot && ink?.history.can(shot, frame, true);
  function step(forward = false) {
    const marks = shot && ink?.history.apply(shot, frame, forward);
    if (marks) onEdit({ marks });
  }
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (e.defaultPrevented || e.isComposing || e.altKey || !(e.ctrlKey || e.metaKey) ||
        e.key.toLowerCase() !== "z" || document.querySelector("dialog[open]")) return;
      if (e.target instanceof Element && e.target.closest("input, textarea, [contenteditable], .xterm")) return;
      if (e.shiftKey ? !redo : !undo) return;
      e.preventDefault();
      step(e.shiftKey);
    }
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  });
  async function prepare() {
    if (!shot || !ink || preparing) return;
    setPreparing(true);
    try {
      const saved = await ink.session.flush();
      const { view, dirty } = ink.session.snapshot();
      if (!saved || dirty || !view || !view.shots.includes(shot)) {
        throw new Error("Resolve pending storyboard changes before preparing a reference.");
      }
      const path = await api.prepareStoryboardReference(episode.id, act, shot.id, frame, view.revision);
      ink.report({ path });
    } catch (err) {
      ink.report({ error: String(err) });
    } finally { setPreparing(false); }
  }
  function color(value: string) {
    const tool = brush.tool === "erase" || brush.tool === "select" ? "arrow" : brush.tool;
    onChange({ ...brush, color: value, tool });
  }
  return <div className="motion-tools" role="group" aria-label="Drawing tools">
    <div className="motion-group">
      {tools.map(([tool, Icon, title]) => <button key={tool} title={title}
        aria-label={title.split(" · ")[0]} aria-pressed={brush.tool === tool}
        onClick={() => onChange({ ...brush, tool })}>
        <Icon size={16} />{tool === "arrow" && <span>Motion</span>}
      </button>)}
    </div>
    <div className="motion-group motion-colors">
      {palette.map(([name, value]) => <button key={value} title={name} aria-label={name}
        aria-pressed={value === brush.color} onClick={() => color(value)}>
        <i style={{ backgroundColor: value }} />
      </button>)}
      <label title="Custom color" className="motion-custom" data-custom={!palette.some(([, value]) => value === brush.color)}>
        <i style={{ backgroundColor: brush.color }} />
        <input type="color" aria-label="Custom brush color" value={brush.color} onChange={e => color(e.target.value)} />
      </label>
    </div>
    <label className="motion-width" title={"Brush width · " + brush.width}>
      <input type="range" min="1" max="16" value={brush.width} aria-label="Brush width"
        onChange={e => onChange({ ...brush, width: e.target.valueAsNumber })} />
      <span>{brush.width}</span>
    </label>
    <div className="motion-group">
      <button title="Undo drawing" aria-label="Undo drawing" disabled={!undo}
        onClick={() => step()}><Undo2 size={15} /></button>
      <button title="Redo drawing" aria-label="Redo drawing" disabled={!redo}
        onClick={() => step(true)}><Redo2 size={15} /></button>
      <button title={"Clear marks on " + frame + " frame"} aria-label="Clear frame marks" disabled={!marked}
        onClick={() => { if (shot && ink) onEdit({ marks: ink.history.edit(shot, frame, []) }); }}>
        <Trash2 size={15} />
      </button>
    </div>
    <button className="motion-prepare" title={"Prepare temporary PNG of " + frame + " frame and marks"}
      aria-label="Prepare reference" disabled={!shot || !framePath(shot, frame) || preparing}
      onClick={() => void prepare()}>
      {preparing ? <LoaderCircle className="spin" size={16} /> : <FileImage size={16} />}
      <span>{preparing ? "Preparing…" : "Prepare reference"}</span>
    </button>
  </div>;
}

const Stroke = memo(function Stroke({ mark, height }: { mark: StoryboardMark; height: number }) {
  const width = mark.width ?? DEFAULT_WIDTH;
  const lines = inkLines(mark, height);
  if (lines[0].length === 1) {
    return <circle cx={lines[0][0][0]} cy={lines[0][0][1]} r={width / 2} fill={mark.color} />;
  }
  return <path d={lines.map(line => "M" + line.join(" ")).join(" ")}
    stroke={mark.color} strokeWidth={width} strokeLinecap="round" strokeLinejoin="round" fill="none" />;
});

interface LayerProps {
  shot: StoryboardShot;
  frame: StoryboardFrame;
  aspect?: number;
  brush?: Brush;
  onChange?: Patch;
}

interface Gesture {
  id: number;
  mark: StoryboardMark | null;
  erased: Set<StoryboardMark>;
}

export function DrawingLayer({ shot, frame, brush, onChange, aspect }: LayerProps) {
  const ink = useContext(InkContext);
  const svg = useRef<SVGSVGElement>(null);
  const active = useRef<Gesture | null>(null);
  const [draft, setDraft] = useState<Gesture | null>(null);
  const [measured, setMeasured] = useState(16 / 9);
  const height = INK_WIDTH / (aspect || measured);
  const marks = useMemo(() => shot.marks?.filter(m => m.frame === frame) ?? [], [shot.marks, frame]);
  const drawing = !!brush && brush.tool !== "select" && !!onChange;
  const erasing = brush?.tool === "erase";
  const eraserLines = useMemo(() =>
    erasing ? marks.map(mark => inkLines(mark, height)) : [], [marks, height, erasing]);
  const present = drawing || marks.length > 0;
  useEditing(!!draft);
  useLayoutEffect(() => {
    if (aspect || !svg.current) return;
    const observer = new ResizeObserver(entries => {
      const { width, height } = entries[0].contentRect;
      if (width && height) setMeasured(width / height);
    });
    observer.observe(svg.current);
    return () => observer.disconnect();
  }, [aspect, present]);

  function cancel() {
    const g = active.current;
    if (!g) return;
    active.current = null;
    setDraft(null);
    if (svg.current?.hasPointerCapture(g.id)) svg.current.releasePointerCapture(g.id);
  }
  useLayoutEffect(() => { cancel(); }, [marks, brush?.tool, shot.id, frame, shot.imagePath, shot.endImagePath]);
  useLayoutEffect(() => {
    if (!draft) return;
    function escape(e: KeyboardEvent) {
      if (e.key !== "Escape" && !((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z")) return;
      e.preventDefault();
      e.stopPropagation();
      cancel();
    }
    window.addEventListener("keydown", escape, true);
    window.addEventListener("blur", cancel);
    return () => {
      window.removeEventListener("keydown", escape, true);
      window.removeEventListener("blur", cancel);
    };
  }, [!!draft]);

  function sample(e: PointerEvent<SVGSVGElement>) {
    const g = active.current;
    if (!g || g.id !== e.pointerId) return;
    e.stopPropagation();
    const rect = e.currentTarget.getBoundingClientRect();
    const events = e.nativeEvent.getCoalescedEvents?.();
    for (const event of events?.length ? events : [e.nativeEvent]) {
      const point = imagePoint(event.clientX, event.clientY, rect);
      if (g.mark) appendPoint(g.mark.points, point, height, e.shiftKey);
      else {
        for (let i = 0; i < marks.length; i++) {
          const mark = marks[i];
          if (g.erased.has(mark)) continue;
          const radius = 5 * INK_WIDTH / rect.width + (mark.width ?? DEFAULT_WIDTH) / 2;
          if (hitLine(eraserLines[i], point[0] * INK_WIDTH, point[1] * height, radius)) g.erased.add(mark);
        }
      }
    }
    setDraft({ ...g, mark: g.mark && { ...g.mark } });
  }
  function begin(e: PointerEvent<SVGSVGElement>) {
    if (!brush || brush.tool === "select" || !e.isPrimary || e.button !== 0 || active.current) return;
    e.stopPropagation();
    e.preventDefault();
    e.currentTarget.closest<HTMLElement>('[role="region"]')?.focus({ preventScroll: true });
    if (brush.tool !== "erase" && (shot.marks?.length ?? 0) >= 512) {
      ink?.report({ error: "This shot has 512 marks. Erase a stroke before adding another." });
      return;
    }
    const point = imagePoint(e.clientX, e.clientY, e.currentTarget.getBoundingClientRect());
    active.current = {
      id: e.pointerId, erased: new Set(),
      mark: brush.tool === "erase" ? null : {
        frame, color: brush.color, width: brush.width, tool: brush.tool, points: [point],
      },
    };
    e.currentTarget.setPointerCapture(e.pointerId);
    sample(e);
  }
  function end(e: PointerEvent<SVGSVGElement>) {
    const g = active.current;
    if (!g || g.id !== e.pointerId) return;
    sample(e);
    cancel();
    if (!g.mark && !g.erased.size) return;
    if (g.mark && ink) {
      const shots = ink.session.snapshot().view?.shots ?? [];
      let count = g.mark.points.length;
      for (const item of shots) for (const m of item.marks ?? []) count += m.points.length;
      if (count > 250000) {
        ink.report({ error: "This act has reached its drawing limit. Erase some marks before adding another." });
        return;
      }
    }
    const next = g.mark ? [...marks, g.mark] : marks.filter(m => !g.erased.has(m));
    onChange?.({ marks: ink ? ink.history.edit(shot, frame, next) : next });
  }

  if (!present) return null;
  return <svg ref={svg} tabIndex={-1} className="motion-layer" data-drawing={drawing} data-tool={drawing ? brush?.tool : undefined}
    aria-label={frame === "start" ? "Start frame marks" : "End frame marks"}
    viewBox={"0 0 " + INK_WIDTH + " " + height} preserveAspectRatio="none"
    onPointerDown={begin} onPointerMove={sample} onPointerUp={end} onLostPointerCapture={cancel}
    onPointerCancel={cancel} onClick={e => e.stopPropagation()} onDoubleClick={e => e.stopPropagation()}>
    {marks.map((mark, i) => !draft?.erased.has(mark) && <Stroke key={i} mark={mark} height={height} />)}
    {draft?.mark && <Stroke mark={draft.mark} height={height} />}
  </svg>;
}
