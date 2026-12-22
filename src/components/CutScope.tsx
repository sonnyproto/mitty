import { memo, useMemo, useEffect, useRef, useState, type PointerEvent } from "react";
import { ArrowDown, ArrowUp, GripVertical, Scissors } from "lucide-react";
import { useEditing } from "../control";
import { folderLabel } from "../storyTree";
import type { ActSection, CutNav, EpisodeInfo, ReorderActs } from "../types";

interface ScopeProps {
  episode: EpisodeInfo;
  nav: CutNav;
  currentAct: () => string;
  onChange: (next: CutNav) => void;
}

export function CutSwitcher({ episode, nav, currentAct, onChange }: ScopeProps) {
  const base = { kind: "cut", episodeId: episode.id } as const;
  return (
    <div className="cut-switcher">
      <div className="seg-tabs" role="group" aria-label="Render scope">
        {([
          ["episode", "Episode", "Preview and export all acts in order"],
          ["act", "Act", "Edit, preview and export one act"],
          ["original", "Original", "Edit the original episode timeline separately"],
        ] as const).map(([scope, label, title]) => (
          <button key={scope} type="button" title={title} aria-pressed={nav.scope === scope}
            disabled={scope === "act" && !episode.acts.length}
            className={`seg-tab${nav.scope === scope ? " is-active" : ""}`}
            onClick={() => {
              if (nav.scope !== scope) onChange(scope === "act" ? { ...base, scope, act: currentAct() } : { ...base, scope });
            }}>
            {label}
          </button>
        ))}
      </div>
      {nav.scope === "act" && episode.acts.length > 1 && (
        <select className="archive-target-select" aria-label="Act to edit" value={nav.act}
          title={folderLabel("act", nav.act)}
          onChange={event => onChange({ ...base, scope: "act", act: event.target.value })}>
          {episode.acts.map(name => <option key={name} value={name}>{folderLabel("act", name)}</option>)}
        </select>
      )}
    </div>
  );
}

interface GripProps { episode: EpisodeInfo; name: string; reorder: ReorderActs; index?: number }

// Pointer capture works in the desktop WebView even with native file drops enabled.
// Resolve the nearest row in this episode only, including expanded folders of varying heights.
export function ActGrip({ episode, name, reorder, index }: GripProps) {
  const from = index ?? episode.acts.indexOf(name);
  const drag = useRef<{ pointer: number; rows: HTMLElement[]; to: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  useEditing(dragging);
  const clear = () => {
    drag.current?.rows.forEach(row => row.removeAttribute("data-drop"));
    drag.current = null;
  };
  useEffect(() => clear, []);
  const finish = (event: PointerEvent<HTMLButtonElement>, commit: boolean) => {
    const state = drag.current;
    if (!state || state.pointer !== event.pointerId) return;
    clear();
    setDragging(false);
    if (commit && state.to !== from) reorder(episode, from, state.to);
  };
  const move = (event: PointerEvent<HTMLButtonElement>) => {
    const state = drag.current;
    if (!state || state.pointer !== event.pointerId) return;
    const scroll = event.currentTarget.closest(".sb-scroll, .act-order-list");
    const y = event.clientY;
    if (scroll) {
      const box = scroll.getBoundingClientRect();
      if (y < box.top + 22) scroll.scrollTop -= 16;
      else if (y > box.bottom - 22) scroll.scrollTop += 16;
    }
    let nearest = Infinity;
    state.rows.forEach((row, index) => {
      row.removeAttribute("data-drop");
      const rect = row.getBoundingClientRect();
      const distance = Math.abs(y - rect.top - rect.height / 2);
      if (distance < nearest) {
        nearest = distance;
        state.to = index;
      }
    });
    if (state.to !== from) state.rows[state.to].dataset.drop = state.to < from ? "before" : "after";
  };
  if (episode.acts.length < 2) return null;
  return (
    <button
      type="button" className={`act-grip${dragging ? " is-dragging" : ""}`}
      aria-label={`Reorder ${folderLabel("act", name)}`}
      title="Drag to reorder, or use ↑ and ↓"
      onPointerDown={event => {
        if (!event.isPrimary || event.button !== 0) return;
        const list = event.currentTarget.closest("[data-act-list]");
        if (!list) return;
        const rows = Array.from(list.querySelectorAll<HTMLElement>("[data-act-row]"));
        if (rows.length !== episode.acts.length) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { pointer: event.pointerId, rows, to: from };
        setDragging(true);
      }}
      onPointerMove={move}
      onPointerUp={event => finish(event, true)}
      onPointerCancel={event => finish(event, false)}
      onLostPointerCapture={event => finish(event, false)}
      onKeyDown={event => {
        if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
        event.preventDefault();
        reorder(episode, from, from + (event.key === "ArrowUp" ? -1 : 1));
      }}
    ><GripVertical size={15} /></button>
  );
}

interface OrderProps {
  episode: EpisodeInfo;
  sections: ActSection[];
  current?: string;
  reorder: ReorderActs;
  seek: (time: number) => void;
  edit: (name: string) => void;
}

export const ActOrder = memo(function ActOrder({ episode, sections, current, reorder, seek, edit }: OrderProps) {
  const lookup = useMemo(() => new Map(sections.map(s => [s.act, s])), [sections]);
  return (
    <div className="cut-bin act-order" data-act-list>
      <div className="cut-bin-head"><span>ACT ORDER</span><span>{episode.acts.length}</span></div>
      <div className="act-order-list">
        {episode.acts.map((name, index) => {
          const section = lookup.get(name);
          const label = folderLabel("act", name);
          const duration = section?.durationSec ?? 0;
          const active = name === current;
          return (
            <div data-act-row key={name} className={`act-order-row${active ? " is-current" : ""}`}>
              <ActGrip episode={episode} name={name} reorder={reorder} index={index} />
              <button type="button" className="act-position"
                title={duration ? "Jump to " + label : "Edit " + label}
                onClick={() => section && duration ? seek(section.startSec) : edit(name)}>
                <span>{label}</span>
                <small>{duration ? `${Number(duration.toFixed(2))}s` : "Empty"}</small>
              </button>
              <button type="button" title={"Move " + label + " up"} disabled={!index}
                onClick={() => reorder(episode, index, index - 1)}><ArrowUp size={13} /></button>
              <button type="button" title={"Move " + label + " down"} disabled={index === episode.acts.length - 1}
                onClick={() => reorder(episode, index, index + 1)}><ArrowDown size={13} /></button>
              <button type="button" title={"Edit " + label}
                onClick={() => edit(name)}><Scissors size={13} /></button>
            </div>
          );
        })}
      </div>
    </div>
  );
});
