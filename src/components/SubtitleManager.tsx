import { useId, useRef, useState } from "react";
import { confirm } from "@tauri-apps/plugin-dialog";
import { Captions, Languages, Plus, Trash2, X } from "lucide-react";
import { homeApi } from "../api";
import { useBackdropClose } from "../backdropClose";
import type { SubtitlePreset, SubtitleStyle } from "../types";
import { useProjectDialog } from "./useProjectDialog";
import { languageLabel, type SubtitleChoices } from "./subtitleChoices";
import { SubtitlePresets } from "./SubtitlePresets";

type Saved = void | Promise<void>;
type Save = (action: () => Saved, done?: () => void) => void;

export interface SubtitleMenuProps extends SubtitleChoices {
  editing: string;
  original: string;
  authored?: string[];
  onPreview: (languages: string[] | null) => void;
  onEditing: (language: string) => void;
  onPresets: (presets: SubtitlePreset[]) => Saved;
  onAdd: (language: string) => Saved;
  onLabel: (language: string) => Saved;
  onRemove: (language: string) => Saved;
  onStyle: (language: string, style: SubtitleStyle) => Saved;
  readOnly?: boolean;
  busy?: boolean;
}

export function SubtitleManager({ close, ...props }: SubtitleMenuProps & { close: () => void }) {
  const dialog = useProjectDialog();
  const title = useId();
  const [panel, setPanel] = useState<"tracks" | "presets">("tracks");
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const busy = pending || props.busy;
  const save: Save = async (action, done) => {
    if (busy) return;
    setError("");
    setPending(true);
    try {
      await action();
      done?.();
    } catch (err) { setError(String(err)); }
    finally { setPending(false); }
  };
  const backdrop = useBackdropClose(close);
  return <dialog ref={dialog} className="cc-manager" aria-labelledby={title} {...backdrop}
    onCancel={e => { e.preventDefault(); close(); }} onKeyDown={e => e.stopPropagation()}>
    <div className="cc-sheet">
      <header>
        <Captions size={20} aria-hidden />
        <h2 id={title}>Subtitles</h2>
        <button type="button" className="tb-btn tb-icon" aria-label="Close subtitles" title="Close (Esc)" onClick={close}>
          <X size={17} />
        </button>
      </header>
      <div className="cc-tabs" role="group" aria-label="Manage subtitles">
        {(["tracks", "presets"] as const).map(tab => <button type="button" key={tab}
          aria-pressed={panel === tab} onClick={() => { setPanel(tab); setError(""); }}>
          {tab === "tracks" ? "Language tracks" : "Presets"}
        </button>)}
      </div>
      <fieldset disabled={busy} aria-busy={busy}>
        {panel === "tracks" ? <TrackManager {...props} save={save} /> :
          <SubtitlePresets {...props} save={(next, done) => save(() => props.onPresets(next), done)} />}
      </fieldset>
      {error && <div role="alert">{error}</div>}
      {busy && <div role="status">Working…</div>}
    </div>
  </dialog>;
}

function trackCount(count: number) {
  return count + (count === 1 ? " cue" : " cues");
}

function TrackManager(props: SubtitleMenuProps & { save: Save }) {
  const { tracks, editing, original, authored, onEditing, onRemove, readOnly, save } = props;
  const [mode, setMode] = useState<"add" | "label" | null>(null);
  const current = useRef(tracks);
  current.current = tracks;
  const track = tracks[editing];
  const primary = editing === original;
  const removable = !authored || authored.includes(editing);
  if (mode) return <LanguageForm {...props} mode={mode} done={() => setMode(null)} />;

  return <div className="cc-stack">
    <div className="cc-line">
      <label>{readOnly ? "Subtitle track" : "Edit on the timeline"}
        <select value={editing} onChange={e => onEditing(e.target.value)}>
          {Object.entries(tracks).map(([code, value]) => <option value={code} key={code}>
            {languageLabel(code)}{code === original && code !== "und" && " (original)"} · {trackCount(value.cues.length)}
          </option>)}
        </select>
      </label>
      {!readOnly && <button className="tb-btn tb-btn-ink" type="button" onClick={() => setMode("add")}>
        <Plus size={14} /> Add language
      </button>}
    </div>
    {readOnly ? <small>Open a clip to edit its subtitles.</small> : track && <>
      <div className="cc-line">
        {primary ? <button className="tb-btn" type="button" onClick={() => setMode("label")}>
          <Languages size={15} /> Label original
        </button> : <button type="button" className="tb-btn cc-danger" disabled={!removable}
          onClick={() => save(async () => {
            const confirmed = await confirm(
              `Remove the ${languageLabel(editing)} track and its ${trackCount(track.cues.length)} from this timeline?`,
              { title: "Remove subtitle track", kind: "warning", okLabel: "Remove track", cancelLabel: "Cancel" });
            if (!confirmed) return;
            if (current.current[editing] !== track) throw new Error("The track changed. Review it before removing it.");
            await onRemove(editing);
          })}>
          <Trash2 size={14} /> Remove track
        </button>}
        {!primary && !removable && <small>Inherited from another timeline.</small>}
      </div>
      <TrackStyle key={editing} style={track.style} apply={style => save(() => props.onStyle(editing, style))} />
      <LocalTiming />
      <small>Ask your AI agent to prepare source subtitles with <code>mitty srt align</code> or <code>mitty srt set</code> and add translations with <code>mitty cut subtitle-language</code>.</small>
    </>}
  </div>;
}

const codes = ["en", "zh", "zh-hans", "zh-hant", "ja", "ko", "es", "fr", "de", "pt", "it", "ar", "hi", "ru", "vi", "th", "id"];

function LanguageForm({ tracks, mode, done, onLabel, onAdd, save }: SubtitleMenuProps & {
  mode: "label" | "add"; save: Save; done: () => void;
}) {
  const list = useId();
  const [value, setValue] = useState("");
  const label = mode === "label";
  const raw = value.trim().toLowerCase();
  const code = codes.find(item => languageLabel(item).toLowerCase() === raw) ?? raw;
  const valid = code.length <= 35 && /^[a-z]{2,3}(-[a-z0-9]{2,8})*$/.test(code) && (label || code !== "und");
  const exists = Object.hasOwn(tracks, code);
  const disabled = !valid || exists;
  return <form className="cc-stack" onSubmit={e => {
    e.preventDefault();
    if (!disabled) save(() => label ? onLabel(code) : onAdd(code), done);
  }}>
    <label>{label ? "Original language" : "New language"}
      <input autoFocus required type="text" value={value} list={list} spellCheck={false}
        placeholder="Language code, e.g. en, zh-hant or ja" onChange={e => setValue(e.target.value)} />
      <datalist id={list}>
        {codes.filter(item => !Object.hasOwn(tracks, item)).map(item =>
          <option key={item} value={item} label={languageLabel(item)} />)}
      </datalist>
    </label>
    <small aria-live="polite">
      {exists ? "This language already has a track." : valid ? languageLabel(code)
        : raw ? "Use a language code such as en, zh-hans or pt-br."
        : label ? "Label the existing subtitles without changing their timing or text." : "Pick a suggestion or enter a language code."}
    </small>
    <div className="cc-actions">
      <button className="tb-btn" type="button" onClick={done}>Cancel</button>
      <button className="tb-btn tb-btn-ink" type="submit" disabled={disabled}>{label ? "Set language" : "Add blank track"}</button>
    </div>
  </form>;
}

const fonts = ["Montserrat", "Arial", "Helvetica Neue", "Georgia", "Impact", "PingFang SC", "Hiragino Sans", "Apple SD Gothic Neo"];

function TrackStyle({ style, apply }: { style: SubtitleStyle; apply: (style: SubtitleStyle) => void }) {
  const [fontFamily, setFont] = useState(style.fontFamily);
  const [size, setSize] = useState(String(style.fontSize));
  const [color, setColor] = useState(style.color);
  const changed = style.fontFamily !== fontFamily || Number(size) !== style.fontSize || style.color !== color;
  return <form className="cc-stack cc-track-style" onSubmit={e => {
    e.preventDefault();
    if (changed) apply({ ...style, fontFamily, fontSize: Number(size), color });
  }}>
    <strong>Track style</strong>
    <div className="cc-line">
      <label>Font
        <select value={fontFamily} onChange={e => setFont(e.target.value)}>
          {!fonts.includes(fontFamily) && <option>{fontFamily}</option>}
          {fonts.map(font => <option key={font}>{font}</option>)}
        </select>
      </label>
      <label>Size
        <input type="number" required min={8} max={240} step="any" value={size} onChange={e => setSize(e.target.value)} />
      </label>
      <label>Color<input type="color" value={color} onChange={e => setColor(e.target.value)} /></label>
    </div>
    <div className="cc-actions">
      <small className="cc-grow">Applies to every cue on this track.</small>
      <button type="submit" className="tb-btn tb-btn-ink" disabled={!changed}>Apply style</button>
    </div>
  </form>;
}

function LocalTiming() {
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [missing, setMissing] = useState(false);
  const prepare = async () => {
    setBusy(true);
    setMessage(missing ? "Downloading and verifying Whisper Base…" : "Checking local models…");
    try {
      const model = await homeApi.prepareWhisper(missing);
      setMissing(!model);
      setMessage(model ? "Whisper " + model + " is ready for offline timing."
        : "Download once for offline timing. Audio stays on this computer.");
    } catch (error) {
      setMessage(String(error));
    } finally { setBusy(false); }
  };
  return <div className="cc-line">
    <button type="button" className="tb-btn" onClick={prepare} disabled={busy}>
      {missing ? "Download Whisper Base (148 MB)" : "Check Whisper model"}
    </button>
    <small aria-live="polite">{message || "Use approved dialogue with local speech timing."}</small>
  </div>;
}
