import { useMemo, useState } from "react";
import { Captions, ChevronDown, Download, FileText, Film } from "lucide-react";
import type { SubtitleVersion } from "../types";
import { languageOrder, subtitleChoices, type SubtitleChoices } from "./subtitleChoices";
import { SubtitlePopup } from "./SubtitlePopup";

interface Props extends SubtitleChoices {
  label: string;
  exporting: boolean;
  disabled: boolean;
  duration?: number;
  run: (versions: SubtitleVersion[]) => void;
}

export function CutExport(props: Props) {
  const { label, exporting, disabled } = props;
  return <div className="cut-export">
    <SubtitlePopup role="dialog" label={exporting ? "Exporting" : "Export"} title={"Export " + label}
      className="export-scope" disabled={exporting || disabled}
      button={<><Download size={13} /><span>{exporting ? "Exporting…" : "Export " + label}<ChevronDown size={12} /></span></>}>
      {close => <ExportPicker {...props} close={close} />}
    </SubtitlePopup>
  </div>;
}

const formats = ["burn", "srt"] as const;
const clean: SubtitleVersion = { format: "none", name: "Clean", languages: [] };

function ExportPicker({ tracks, presets, preview, duration = Infinity, run, close }: Props & { close: () => void }) {
  const available = useMemo(() => new Set(Object.keys(tracks).filter(code =>
    tracks[code].cues.some(cue => cue.startSec < duration && cue.endSec > 0 && cue.text.trim()))), [tracks, duration]);
  const { options, selected } = subtitleChoices({ tracks, presets, preview });
  const usable = (languages: string[]) => languages.every(code => available.has(code));
  // Start from the current monitor each time the picker opens, without changing playback.
  const [checked, setChecked] = useState(() => new Set([
    selected && usable(selected.languages) ? selected.id + ":burn" : "clean",
  ]));
  const versions: SubtitleVersion[] = checked.has("clean") ? [clean] : [];
  function toggle(key: string) {
    const next = new Set(checked);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    setChecked(next);
  }
  for (const { id, name, languages } of options) {
    if (!usable(languages)) continue;
    for (const format of formats) {
      if (checked.has(id + ":" + format)) versions.push({ format, name, languages });
    }
  }
  const count = versions.length;
  return <>
    <div className="cc-export-list">
      <label className="cc-clean">
        <Film size={16} aria-hidden /> Clean MP4
        <input type="checkbox" aria-label="Clean MP4" checked={checked.has("clean")} onChange={() => toggle("clean")} />
      </label>
      <div className="cc-export-row cc-columns">
        <span>Subtitles</span>
        <span title="Burn subtitles into an MP4"><Captions size={15} /> Burn in</span>
        <span title="Export text and timing"><FileText size={14} /> SRT</span>
      </div>
      {options.map(({ id, name, languages }) => {
        const missing = languages.filter(code => !available.has(code));
        const disabled = !!missing.length;
        const detail = disabled ? "No cues in " + languageOrder(missing) : id.startsWith("track:") ? "" : languageOrder(languages);
        return <div key={id} className="cc-export-row" aria-disabled={disabled}>
          <span>{name}{detail && <small>{detail}</small>}</span>
          {formats.map(format => {
            const key = id + ":" + format;
            const title = (format === "burn" ? "Burn into MP4" : "Export SRT") + " · " + name;
            return <label key={format} title={title}>
              <input type="checkbox" aria-label={title} disabled={disabled}
                checked={!disabled && checked.has(key)} onChange={() => toggle(key)} />
            </label>;
          })}
        </div>;
      })}
    </div>
    <footer className="cc-actions">
      <small className="cc-grow" aria-live="polite">{!count ? "Select an output." : count > 32 ? "Choose up to 32 files."
        : count > 1 ? "Save to a folder with unique names." : "Choose a file name."}</small>
      <button type="button" className="tb-btn tb-btn-ink" disabled={!count || count > 32}
        onClick={() => { close(); run(versions); }}>
        <Download size={14} /> {count > 1 ? "Export " + count + " files…" : "Export…"}
      </button>
    </footer>
  </>;
}
