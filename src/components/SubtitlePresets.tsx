import { useState } from "react";
import { ArrowDown, ArrowUp, ArrowUpDown, Pencil, Plus, Trash2 } from "lucide-react";
import type { SubtitlePreset } from "../types";
import { languageLabel, languageOrder, type SubtitleChoices } from "./subtitleChoices";

interface Props extends SubtitleChoices {
  editing: string;
  save: (next: SubtitlePreset[], done?: () => void) => void;
}

export function SubtitlePresets({ tracks, preview, editing, presets, save }: Props) {
  const [draft, setDraft] = useState<SubtitlePreset | null>(null);
  const [remove, setRemove] = useState<string | null>(null);
  const codes = Object.keys(tracks);
  const create = () => {
    const current = preview?.filter(code => codes.includes(code));
    setDraft({ id: "", name: "", languages: current?.length ? current : [editing] });
    setRemove(null);
  };
  const move = (from: number, to: number) => {
    const next = [...presets];
    next.splice(to, 0, ...next.splice(from, 1));
    save(next);
  };

  if (draft) {
    const name = draft.name.trim();
    const duplicate = presets.some(p => p.id !== draft.id && p.name.toLowerCase() === name.toLowerCase());
    const [top, bottom = ""] = draft.languages;
    const invalid = /[/:\\]/.test(name);
    const valid = !!name && !invalid && !duplicate && codes.includes(top) && (!bottom || (bottom !== top && codes.includes(bottom)));
    const languages = (a: string, b: string) => setDraft({ ...draft, languages: b ? [a, b] : [a] });
    const choices = [...new Set([...codes, ...draft.languages])].map(code =>
      <option key={code} value={code} disabled={!codes.includes(code)}>
        {languageLabel(code)}{!codes.includes(code) && " (missing)"}
      </option>);
    return <form className="cc-stack" onSubmit={e => {
      e.preventDefault();
      if (!valid) return;
      const item = { ...draft, id: draft.id || crypto.randomUUID(), name };
      save(draft.id ? presets.map(p => p.id === draft.id ? item : p) : [...presets, item], () => setDraft(null));
    }}>
      <label>Preset name
        <input type="text" required maxLength={60} autoFocus placeholder="Chinese + English" value={draft.name}
          onChange={e => setDraft({ ...draft, name: e.target.value })} />
      </label>
      {duplicate && <small role="alert">Choose a different name for this preset.</small>}
      {invalid && <small role="alert">Use a name without slashes or colons.</small>}
      <div className="cc-line">
        <label>Top language
          <select value={top} onChange={e => languages(e.target.value, bottom)}>{choices}</select>
        </label>
        <button type="button" className="tb-btn tb-icon" aria-label="Swap languages" title="Swap top and bottom"
          disabled={!bottom} onClick={() => languages(bottom, top)}><ArrowUpDown size={16} /></button>
        <label>Bottom language
          <select value={bottom} onChange={e => languages(top, e.target.value)}>
            <option value="">None</option>
            {choices}
          </select>
        </label>
      </div>
      {top === bottom && <small role="alert">Choose a different second language or select None.</small>}
      <div className="cc-actions">
        <button type="button" className="tb-btn" onClick={() => setDraft(null)}>Cancel</button>
        <button type="submit" className="tb-btn tb-btn-ink" disabled={!valid}>{draft.id ? "Save changes" : "Create preset"}</button>
      </div>
    </form>;
  }

  return <div className="cc-stack">
    <div className="cc-line">
      <span className="cc-grow">Save one or two languages in the order they appear on screen.</span>
      <button type="button" className="tb-btn tb-btn-ink" onClick={create}><Plus size={14} /> New preset</button>
    </div>
    {presets.map(({ id, name, languages }, i) => <div key={id} className="cc-preset">
      <div className="cc-grow"><strong>{name}</strong><small>{languageOrder(languages)}
        {languages.some(code => !codes.includes(code)) && " · Missing track"}</small></div>
      {remove === id ? <>
        <button type="button" className="tb-btn" onClick={() => setRemove(null)}>Cancel</button>
        <button type="button" className="tb-btn cc-danger" onClick={() =>
          save(presets.filter(p => p.id !== id), () => setRemove(null))}>Remove preset</button>
      </> : <>
        <button type="button" className="tb-btn tb-icon" aria-label={"Move " + name + " up"} title="Move up"
          disabled={!i} onClick={() => move(i, i - 1)}><ArrowUp size={14} /></button>
        <button type="button" className="tb-btn tb-icon" aria-label={"Move " + name + " down"} title="Move down"
          disabled={i === presets.length - 1} onClick={() => move(i, i + 1)}><ArrowDown size={14} /></button>
        <button type="button" className="tb-btn tb-icon" aria-label={"Edit " + name} title="Edit preset"
          onClick={() => { setRemove(null); setDraft({ id, name, languages }); }}><Pencil size={14} /></button>
        <button type="button" className="tb-btn tb-icon" aria-label={"Remove " + name} title="Remove preset"
          onClick={() => setRemove(id)}><Trash2 size={14} /></button>
      </>}
    </div>)}
  </div>;
}
