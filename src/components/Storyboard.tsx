import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { confirm } from "@tauri-apps/plugin-dialog";
import { ArrowLeft, ArrowRight, ImagePlus, Play, Plus, Trash2, X } from "lucide-react";
import { actPath, folderLabel } from "../storyTree";
import { FramePicker, useBoardDialog } from "../storyboard/Frames";
import { Preview } from "../storyboard/Preview";
import { insertShot, preserveLayout } from "../storyboard/geometry";
import { DirectorCanvas } from "../storyboard/DirectorCanvas";
import { moveShot, newShot, sequence, shotLabel, timecode } from "../storyboard/sequence";
import type { Asset, EpisodeInfo, StoryboardFrame, StoryboardShot } from "../types";

interface Props {
  episode: EpisodeInfo;
  act: string;
  assets: Asset[];
  shots: StoryboardShot[];
  onChange: (shots: StoryboardShot[]) => void;
  saving?: boolean;
  error?: string | null;
}

const fields = [
  ["camera", "Camera & framing", "Shot size, angle, movement"],
  ["action", "Action", "What happens in frame?"],
  ["dialogue", "Dialogue", "Spoken lines"],
  ["sound", "Sound", "Ambience and effects"],
  ["notes", "Notes", "Continuity and production notes"],
] as const;

function Details({ shot, label, change, close }: {
  shot: StoryboardShot; label: string; change: (patch: Partial<StoryboardShot>) => void; close: () => void;
}) {
  const dialog = useBoardDialog();
  const [draft, setDraft] = useState<string | null>(null);
  return <dialog ref={dialog} className="board-details" aria-label={label + " details"}
    onCancel={e => { e.preventDefault(); close(); }}>
    <header><h2>{label}</h2>
      <button className="tb-btn tb-icon" aria-label="Close shot details" onClick={close}><X size={18} /></button>
    </header>
    <div className="board-fields">
      <label>Scene<input value={shot.scene ?? ""} placeholder="Scene heading"
        onChange={e => change({ scene: e.target.value })} /></label>
      <div className="board-name">
        <label>Title<input value={shot.title} placeholder="Shot title"
          onChange={e => change({ title: e.target.value })} /></label>
        <label>Duration (s)
          <input type="number" min="0.001" max="4294967.295" step="0.001" value={draft ?? shot.durationMs / 1000}
            onChange={e => {
              const el = e.target;
              setDraft(el.value);
              const next = Math.round(el.valueAsNumber * 1000);
              if (el.value && el.validity.valid && next !== shot.durationMs) change({ durationMs: next });
            }}
            onBlur={() => setDraft(null)}
            onKeyDown={e => { if (e.key === "Enter") e.currentTarget.blur(); }} />
        </label>
      </div>
      {fields.map(([field, name, placeholder]) =>
        <label key={field}>{name}
          <textarea rows={field === "action" ? 3 : 2} value={shot[field] ?? ""} placeholder={placeholder}
            onChange={e => change({ [field]: e.target.value })} />
        </label>)}
    </div>
    <footer><button className="tb-btn tb-btn-ink" onClick={close}>Done</button></footer>
  </dialog>;
}

export function Storyboard({ episode, act, assets, shots, onChange, saving, error }: Props) {
  const [selectedId, select] = useState<string | null>(null);
  const [picker, setPicker] = useState<{ id?: string; frame: StoryboardFrame } | null>(null);
  const [details, setDetails] = useState<string | null>(null);
  const [preview, setPreview] = useState(false);
  const [dialogError, setDialogError] = useState("");
  const timing = useMemo(() => sequence(shots), [shots]);
  const images = useMemo(() => new Map(assets.filter(asset => asset.mediaKind === "image")
    .map(asset => [asset.relPath, asset])), [assets]);
  const index = Math.max(0, shots.findIndex(shot => shot.id === selectedId));
  const shot = shots[index];
  const label = shotLabel(index);
  const current = useRef<StoryboardShot[] | null>(shots);
  useLayoutEffect(() => {
    current.current = shots;
    return () => { current.current = null; };
  }, [shots]);

  function change(at: number, patch: Partial<StoryboardShot>) {
    const next = shots.slice();
    next[at] = { ...shots[at], ...patch };
    onChange(next);
  }
  function add(at: number, imagePath: string | null = null) {
    const item = newShot(imagePath);
    const next = insertShot(shots, at, item);
    select(item.id);
    onChange(next);
  }
  function move(to: number) {
    if (!shots[to] || index === to) return;
    const next = moveShot(preserveLayout(shots), index, to);
    select(shot.id);
    onChange(next);
  }
  async function remove() {
    setDialogError("");
    const name = shot.title ? label + " · " + shot.title : label;
    try {
      const ok = await confirm(
        `Remove “${name}” from the storyboard for ${folderLabel("act", act)}? Its notes, marks and timing will be removed. Media files and the cut will stay unchanged.`,
        { title: "Remove shot", kind: "warning", okLabel: "Remove shot", cancelLabel: "Cancel" });
      if (!ok || current.current !== shots) return;
      const next = preserveLayout(shots).filter(item => item.id !== shot.id);
      select(next[Math.min(index, next.length - 1)]?.id ?? null);
      onChange(next);
    } catch (err) {
      setDialogError(String(err));
    }
  }
  function pick(id: string, frame: StoryboardFrame) {
    select(id);
    setPicker({ id, frame });
  }
  const source = picker?.frame === "end" ? shot?.endImagePath : shot?.imagePath;
  async function choose(path: string | null) {
    if (!picker) return;
    const { frame } = picker;
    const marks = shot?.marks?.filter(mark => mark.frame !== frame);
    if (shot && path !== source && marks?.length !== shot.marks?.length) {
      const ok = await confirm(`Changing the ${frame} frame for ${label} will clear the marks on that frame. Keep going?`,
        { title: "Change frame", okLabel: "Clear marks and change", cancelLabel: "Cancel" });
      if (!ok || current.current !== shots) return;
    }
    setPicker(null);
    if (!shot) add(0, path);
    else if (source !== path) change(index, { [frame === "start" ? "imagePath" : "endImagePath"]: path, marks });
  }

  return <section className="storyboard" aria-label="Storyboard">
    <header className="board-header">
      <h2>Storyboard</h2>
      <span className="board-count">{shots.length} {shots.length === 1 ? "shot" : "shots"}</span>
      <code>{timecode(timing.duration)}</code>
      <span className="board-save" role="status">{error ? "Unsaved" : saving ? "Saving…" : "Synced"}</span>
      {shot && <>
        <button className="tb-btn" onClick={() => setPreview(true)} aria-haspopup="dialog"
          title="Play silent storyboard from the beginning"><Play size={14} fill="currentColor" />Play</button>
        <button className="tb-btn tb-btn-ink" onClick={() => add(shots.length)}>
          <Plus size={16} />Add shot
        </button>
      </>}
    </header>
    {dialogError && <p role="alert">{dialogError}</p>}
    {shot ? <DirectorCanvas episode={episode} act={act} shots={shots} starts={timing.starts} selected={index}
      images={images} select={select} pick={pick} change={change} onChange={onChange} details={setDetails}>
      <button aria-label="Move earlier" title="Move earlier in playback order" disabled={!index}
        onClick={() => move(index - 1)}><ArrowLeft size={15} /></button>
      <button aria-label="Move later" title="Move later in playback order" disabled={index === shots.length - 1}
        onClick={() => move(index + 1)}><ArrowRight size={15} /></button>
      <button aria-label="Insert after" title="Insert shot after this one" onClick={() => add(index + 1)}>
        <Plus size={16} /><span>Insert after</span></button>
      <button aria-label="Remove shot" title="Remove shot" aria-haspopup="dialog"
        onClick={() => void remove()}><Trash2 size={15} /></button>
    </DirectorCanvas> : <div className="storyboard-empty">
      <div className="board-sketch" aria-hidden="true">
        {[0, 1, 2].map(i => <span key={i}>{shotLabel(i)}</span>)}
      </div>
      <h3>Plan the first shot</h3>
      <p>Place frames on the canvas, sketch camera moves and play through the sequence.</p>
      <div>
        <button className="tb-btn tb-btn-ink" onClick={() => add(0)}><Plus size={16} />Add shot</button>
        <button className="tb-btn" onClick={() => setPicker({ frame: "start" })} aria-haspopup="dialog">
          <ImagePlus size={16} />Choose frame</button>
      </div>
    </div>}
    {picker && (picker.id ? picker.id === shot?.id : !shot) &&
      <FramePicker assets={assets} actRoot={actPath(episode, act)} current={source ?? null}
        label={label + (picker.frame === "end" ? " · End frame" : "")}
        close={() => setPicker(null)} choose={path => void choose(path).catch(err => setDialogError(String(err)))} />}
    {details && shot?.id === details && <Details key={details} shot={shot} label={label}
      change={patch => change(index, patch)} close={() => setDetails(null)} />}
    {preview && shot && <Preview shots={shots} timing={timing} images={images} close={() => setPreview(false)} />}
  </section>;
}
