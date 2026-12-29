import { useLayoutEffect, useRef, useState } from "react";
import { Captions, ChevronDown, Download, FileText, Film } from "lucide-react";
import type { SubtitleExport } from "../types";
import { useProjectActive } from "../workspace/ProjectScope";

const choices = [
  { format: "none", name: "Clean MP4", detail: "Picture and audio only", icon: Film },
  { format: "burn", name: "MP4 with subtitles", detail: "Burn in styled subtitles", icon: Captions },
  { format: "srt", name: "Subtitles (.srt)", detail: "Text and timing only", icon: FileText },
] as const;

export function CutExport({ label, exporting, disabled, captions, run }: {
  label: string; exporting: boolean; disabled: boolean; captions: boolean;
  run: (format: SubtitleExport) => void;
}) {
  const [open, setOpen] = useState(false);
  const foreground = useProjectActive();
  const wrapper = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (!open) return;
    if (!foreground) { setOpen(false); return; }
    function dismiss(e: PointerEvent) {
      if (!wrapper.current?.contains(e.target as Node)) setOpen(false);
    }
    document.addEventListener("pointerdown", dismiss);
    return () => document.removeEventListener("pointerdown", dismiss);
  }, [foreground, open]);

  return <div className="cut-export" ref={wrapper}
    onBlur={e => { if (e.relatedTarget && !wrapper.current?.contains(e.relatedTarget)) setOpen(false); }}
    onKeyDown={e => {
      if (!open) return;
      e.stopPropagation();
      if (e.key === "Escape") { setOpen(false); trigger.current?.focus(); }
    }}>
    <button type="button" ref={trigger} className="tb-btn export-scope"
      aria-expanded={open} disabled={exporting || disabled} onClick={() => setOpen(!open)}
      aria-label={exporting ? "Exporting" : "Export"} title={`Export ${label}`}>
      <Download size={13} />
      <span>{exporting ? "Exporting…" : `Export ${label}`}<ChevronDown size={12} /></span>
    </button>
    {open && <div className="cut-export-options" role="group" aria-label="Export format">
      {choices.map(({ format, name, icon: Icon, detail }) =>
        <button type="button" key={format} disabled={format !== "none" && !captions}
          onClick={() => { setOpen(false); run(format); }}>
          <Icon size={17} /><span>{name}<small>{format !== "none" && !captions ? "Add a subtitle first" : detail}</small></span>
        </button>)}
    </div>}
  </div>;
}
