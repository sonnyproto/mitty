import { memo, useMemo, useEffect, useRef, useState, type PointerEvent } from "react";
import { ArrowDown, ArrowUp, CornerLeftUp, GripVertical, Scissors } from "lucide-react";
import { useEditing } from "../control";
import { seconds, type ClipTree } from "../clipOutline";
import { folderLabel, sectionOrder } from "../storyTree";
import type { ActSection, CutNav, EpisodeInfo, ReorderActs } from "../types";

interface ScopeProps {
  episode: EpisodeInfo;
  nav: CutNav;
  clips: ClipTree;
  /** The project has no other episodes, so clips are the only structure. */
  single: boolean;
  currentAct: () => string;
  onChange: (next: CutNav) => void;
}

export function CutSwitcher({ episode, nav, clips, single, currentAct, onChange }: ScopeProps) {
  const base = { kind: "cut", episodeId: episode.id } as const;
  const scopes = ([
    ["episode", single ? "All clips" : "Episode", "Preview and export all clips in order"],
    ["act", "Clip", "Edit, preview and export one clip"],
    ["original", "Original", "Edit the original timeline separately"],
  ] as const).filter(([scope]) => !single || scope === "act" || scope === nav.scope || (scope === "original" && clips.original));
  return (
    <div className="cut-switcher">
      {scopes.length > 1 && <div className="seg-tabs" role="group" aria-label="Render scope">
        {scopes.map(([scope, label, title]) => (
          <button key={scope} type="button" title={title} aria-pressed={nav.scope === scope}
            disabled={scope === "act" && !episode.acts.length}
            className={`seg-tab${nav.scope === scope ? " is-active" : ""}`}
            onClick={() => {
              if (nav.scope !== scope) onChange(scope === "act" ? { ...base, scope, act: currentAct() } : { ...base, scope });
            }}>
            {label}
          </button>
        ))}
      </div>}
      {nav.scope === "act" && clips.parents(nav.act).map(name => (
        <button key={name} type="button" className="tb-btn clip-parent" title={`Open ${folderLabel("act", name)}, which plays this clip`}
          onClick={() => onChange({ ...base, scope: "act", act: name })}>
          <CornerLeftUp size={13} aria-hidden /><span>{folderLabel("act", name)}</span>
        </button>
      ))}
      {nav.scope === "act" && episode.acts.length > 1 && (
        <select className="archive-target-select" aria-label="Clip to edit" value={nav.act}
          title={folderLabel("act", nav.act)}
          onChange={event => onChange({ ...base, scope: "act", act: event.target.value })}>
          {episode.acts.map(name => <option key={name} value={name}>{folderLabel("act", name)}</option>)}
        </select>
      )}
    </div>
  );
}

interface GripProps { episode: EpisodeInfo; names: readonly string[]; name: string; reorder: ReorderActs; index?: number }

// Pointer capture works in the desktop WebView even with native file drops enabled.
// Resolve the nearest row in this episode only, including expanded folders of varying heights.
export function ActGrip({ episode, names, name, reorder, index }: GripProps) {
  const from = index ?? names.indexOf(name);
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
    if (commit && state.to !== from) reorder(episode, name, names[state.to]);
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
  if (names.length < 2) return null;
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
        if (rows.length !== names.length) return;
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
        const target = names[from + (event.key === "ArrowUp" ? -1 : 1)];
        if (target !== undefined) reorder(episode, name, target);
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
  const names = useMemo(() => sectionOrder(episode, sections), [episode, sections]);
  return (
    <div className="cut-bin act-order" data-act-list>
      <div className="cut-bin-head"><span>CLIP ORDER</span><span>{names.length}</span></div>
      <div className="act-order-list">
        {names.map((name, index) => {
          const section = lookup.get(name);
          const label = folderLabel("act", name);
          const duration = section?.durationSec ?? 0;
          const active = name === current;
          return (
            <div data-act-row key={name} className={`act-order-row${active ? " is-current" : ""}`}>
              <ActGrip episode={episode} names={names} name={name} reorder={reorder} index={index} />
              <button type="button" className="act-position"
                title={duration ? "Jump to " + label : "Edit " + label}
                onClick={() => section && duration ? seek(section.startSec) : edit(name)}>
                <span>{label}</span>
                <small>{duration ? seconds(duration) : "Empty"}</small>
              </button>
              <button type="button" title={"Move " + label + " up"} disabled={!index}
                onClick={() => reorder(episode, name, names[index - 1])}><ArrowUp size={13} /></button>
              <button type="button" title={"Move " + label + " down"} disabled={index === names.length - 1}
                onClick={() => reorder(episode, name, names[index + 1])}><ArrowDown size={13} /></button>
              <button type="button" title={"Edit " + label}
                onClick={() => edit(name)}><Scissors size={13} /></button>
            </div>
          );
        })}
      </div>
    </div>
  );
});
