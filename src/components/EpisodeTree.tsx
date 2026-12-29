import { InlineNameField, folderNameError } from "./InlineNameField";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import {
  Archive, ArchiveRestore, GripVertical, ChevronRight, FileText, Folder, FolderOpen, Group, Images, PanelsTopLeft, Pencil, Plus, Scissors, Square,
  SquareCheck, Ungroup,
} from "lucide-react";
import { useEditing } from "../control";
import { useClipDrag } from "./useClipDrag";
import { seconds, type ClipTree } from "../clipOutline";
import { folderKey, folderLabel, nextFolder, tabLabels, type StoryKind } from "../storyTree";
import type { ActTab, EpisodeInfo, NavSection, ReorderActs, TrashHandler } from "../types";
import { TrashButton } from "./TrashButton";

export interface EpisodeTreeProps {
  episode: EpisodeInfo;
  episodes: EpisodeInfo[];
  clips: ClipTree;
  poolCounts: Map<string, number>;
  unassignedCount: number;
  onSetArchived: (name: string, archived: boolean) => void;
  nav: NavSection;
  actTab: ActTab;
  expanded: Set<string>;
  onReorder: ReorderActs;
  onTrash: TrashHandler;
  onGroup: (names: string[]) => void;
  onUngroup: (name: string) => void;
  onExpand: (episode: string, act: string | undefined, open: boolean) => void;
  onNavigate: (next: NavSection, tab?: ActTab) => void;
  onCreateBucket: (kind: StoryKind, name: string, parent?: EpisodeInfo) => void;
  onRenameBucket: (kind: StoryKind, oldName: string, newName: string, parent?: EpisodeInfo) => void;
}

const pages = [
  { tab: "draft", icon: FileText },
  { tab: "storyboard", icon: PanelsTopLeft },
] as const;

interface EditFolder {
  parent?: EpisodeInfo;
  oldName?: string;
  /** A clip used in two groups has two rows. */
  place?: string;
}

export function StoryNameField({ edit, siblings, onSave, onCancel, modal = false }: {
  edit: EditFolder;
  siblings: string[];
  onSave: (id: string) => void;
  onCancel: () => void;
  modal?: boolean;
}) {
  const { parent, oldName } = edit;
  const kind = parent ? "act" : "episode";
  const [suggestion] = useState(() => oldName ?? nextFolder(kind, siblings));
  const initial = folderLabel(kind, suggestion);
  return (
    <InlineNameField className="sb-create-form tree-form" initial={initial}
      label={(oldName ? "Rename " : "New ") + (parent ? "clip" : "episode")}
      submitLabel={modal ? "Create episode" : undefined}
      cancelInitialOnBlur={!oldName}
      resolve={value => ({
        name: value === initial ? oldName ? "" : suggestion : value,
        error: folderNameError(value, siblings, oldName, id => folderLabel(kind, id)),
      })}
      onCancel={onCancel} onSave={onSave} />
  );
}

export function EpisodeTree({
  episode: ep, episodes, clips, poolCounts, unassignedCount, onSetArchived, nav, actTab, expanded, onExpand, onReorder, onNavigate, onCreateBucket, onRenameBucket,
  onGroup, onUngroup, onTrash,
}: EpisodeTreeProps) {
  const [edit, setEdit] = useState<EditFolder | null>(null);
  // Null outside selection. Command or Shift-click starts one directly.
  const [picked, setPicked] = useState<string[] | null>(null);
  useEditing(edit !== null);
  const [archiveOpen, setArchiveOpen] = useState(false);
  const dragClip = useClipDrag(ep, clips.visible, onReorder, onSetArchived);
  const root = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    root.current?.querySelector('[aria-current="page"]')?.scrollIntoView({ block: "nearest" });
  }, [nav, actTab]);
  // Episodes stay available in projects that already use more than one.
  const single = episodes.length < 2;
  const top = clips.visible;
  const chosen = top.filter(name => picked?.includes(name));

  const field = (target: EditFolder) => {
    const kind = target.parent ? "act" : "episode";
    return (
      <StoryNameField
        edit={target}
        siblings={target.parent?.acts ?? episodes.map(ep => ep.id)}
        onCancel={() => setEdit(null)}
        onSave={name => {
          setEdit(null);
          if (target.oldName) onRenameBucket(kind, target.oldName, name, target.parent);
          else onCreateBucket(kind, name, target.parent);
        }}
      />
    );
  };

  const toggle = (name: string, range: boolean) => setPicked(old => {
    const anchor = old?.at(-1);
    if (range && anchor && anchor !== name) {
      const [from, to] = [top.indexOf(anchor), top.indexOf(name)].sort((a, b) => a - b);
      return [...new Set([...old!.slice(0, -1), ...top.slice(from, to + 1).filter(item => item !== name), name])];
    }
    return old?.includes(name) ? old.filter(item => item !== name) : [...old ?? [], name];
  });

  const pool = (act?: string) => {
    const current = nav.kind === "pool" && nav.episodeId === ep.id && nav.act === act;
    return <button type="button" className={`sb-item tree-page${current ? " is-active" : ""}`}
      aria-current={current ? "page" : undefined}
      onClick={() => onNavigate({ kind: "pool", episodeId: ep.id, act })}>
      <Images className="sb-item-icon" size={14} aria-hidden />
      <span className="sb-item-label">{act ? "Generation Pool" : "Unassigned"}</span>
      <span className="sb-count" title="Source files">{act ? poolCounts.get(act) ?? 0 : unassignedCount}</span>
    </button>;
  };

  const folder = (act: string | undefined, outer: string[], children: () => ReactNode) => {
    const key = folderKey(ep.id, act);
    const place = [...outer, act ?? ""].join("/");
    const open = expanded.has(key) && !(act && picked);
    const kind = act ? "act" : "episode";
    const id = act ?? ep.id;
    const label = folderLabel(kind, id);
    const parent = act ? ep : undefined;
    const active = "episodeId" in nav && nav.episodeId === ep.id && (!act || nav.act === act);
    const rename = () => setEdit({ parent, oldName: id, place });
    const row = act ? clips.row(act) : undefined;
    const inner = act ? clips.children(act) : [];
    const nested = !!act && !!outer.length;
    const archived = !!act && !nested && !!row?.archived;
    const selecting = !!act && !nested && !archived && !!picked;
    const draggable = act && !nested && !picked && !edit ? dragClip(act, archived) : undefined;
    const checked = selecting && picked!.includes(act);
    const Icon = selecting ? checked ? SquareCheck : Square : inner.length ? Group : open ? FolderOpen : Folder;
    const detail = row && [
      row.durationSec > 0 && seconds(row.durationSec),
      inner.length > 0 && `${inner.length} ${inner.length === 1 ? "clip" : "clips"} inside`,
      row.problem,
    ].filter(Boolean).join(" · ");
    return (
      <div key={place} data-clip-name={!nested ? act : undefined} className={`tree-folder tree-${kind}`} role="group" aria-label={label}>
        {edit?.oldName === id && edit.place === place ? field(edit) : (
          <div className="sb-item-row" data-act-row={!nested && !archived ? act : undefined}>
            {act && draggable && <button type="button" className="act-grip"
              aria-label={archived ? "Restore " + label : "Reorder " + label}
              title={archived ? "Restore to Clips" : "Drag to reorder or drop on Archive. Use ↑ and ↓ to reorder or → to archive."}
              onPointerDown={draggable}
              onClick={archived ? () => onSetArchived(act, false) : undefined}
              onKeyDown={event => {
                if (archived || event.repeat) return;
                if (event.key === "ArrowRight") onSetArchived(act, true);
                else if (event.key === "ArrowUp" || event.key === "ArrowDown") {
                  const target = top[top.indexOf(act) + (event.key === "ArrowUp" ? -1 : 1)];
                  if (target) onReorder(ep, act, target);
                } else return;
                event.preventDefault();
              }}>
              {archived ? <ArchiveRestore size={14} /> : <GripVertical size={15} />}
            </button>}
            <button
              type="button"
              className={`sb-item tree-toggle${active && !open ? " has-current" : ""}`}
              title={detail ? `${label} · ${detail}` : label}
              aria-expanded={selecting ? undefined : open}
              aria-pressed={selecting ? checked : undefined}
              aria-keyshortcuts="F2"
              onPointerDown={draggable}
              onClick={event => {
                if (selecting || (act && !nested && !archived && (event.metaKey || event.ctrlKey || event.shiftKey))) {
                  toggle(act!, event.shiftKey);
                } else onExpand(ep.id, act, !open);
              }}
              onDoubleClick={selecting ? undefined : rename}
              onKeyDown={event => {
                if (selecting) return;
                if (event.key === "F2") rename();
                else if (event.key === "ArrowRight" || event.key === "ArrowLeft")
                  onExpand(ep.id, act, event.key === "ArrowRight");
                else return;
                event.preventDefault();
              }}
            >
              {!selecting && <ChevronRight className="tree-chevron" size={14} aria-hidden />}
              <Icon className="tree-icon" size={16} aria-hidden />
              <span className="sb-item-label">{label}</span>
            </button>
            {!selecting && <button type="button" className="sb-rename-btn" title={act ? "Rename clip" : "Rename episode"}
              aria-label={`Rename ${label}`} onClick={rename}>
              <Pencil size={12} aria-hidden />
            </button>}
            {!selecting && (act ? !nested && ep.acts.length > 1 : !ep.implicitRoot) &&
              <TrashButton className="sb-rename-btn" label={label} onTrash={onTrash}
                item={act ? { kind, episode: ep.id, act, implicit: ep.implicitRoot } :
                  { kind: "episode", episode: ep.id }} />}
          </div>
        )}
        {open && <div className="tree-children">
          {children()}
        </div>}
      </div>
    );
  };

  const clip = (act: string, outer: string[]): ReactNode => folder(act, outer, () => {
    const editingCut = nav.kind === "cut" && nav.episodeId === ep.id && nav.act === act;
    // A hand-written loop cannot be opened forever.
    const inner = clips.children(act).filter(name => name !== act && !outer.includes(name));
    return <>
      {pool(act)}
      {pages.map(({ tab, icon: Icon }) => {
        const current = nav.kind === "act" && nav.episodeId === ep.id && nav.act === act && actTab === tab;
        return (
          <button
            key={tab}
            type="button"
            className={`sb-item tree-page${current ? " is-active" : ""}`}
            aria-current={current ? "page" : undefined}
            onClick={() => onNavigate({ kind: "act", episodeId: ep.id, act }, tab)}
          >
            <Icon className="sb-item-icon" size={14} aria-hidden />
            <span className="sb-item-label">{tabLabels[tab]}</span>
          </button>
        );
      })}
      <button
        type="button"
        className={`sb-item tree-page${editingCut ? " is-active" : ""}`}
        aria-current={editingCut ? "page" : undefined}
        onClick={() => onNavigate({ kind: "cut", episodeId: ep.id, scope: "act", act })}
        title={`Edit and export ${folderLabel("act", act)}`}
      >
        <Scissors className="sb-item-icon" size={14} aria-hidden />
        <span className="sb-item-label">Timeline</span>
      </button>
      {inner.map(name => clip(name, [...outer, act]))}
      {!outer.length && inner.length > 0 && <button type="button" className="sb-item tree-page tree-ungroup"
        title="Keep the clips inside and remove this group" onClick={() => onUngroup(act)}>
        <Ungroup className="sb-item-icon" size={14} aria-hidden />
        <span className="sb-item-label">Ungroup</span>
      </button>}
    </>;
  });

  const contents = () => {
    const wholeCut = nav.kind === "cut" && nav.scope !== "act" && nav.episodeId === ep.id;
    // Without episodes the assembly is only open when a command asked for it.
    const scope = !single || (wholeCut && nav.scope === "episode") ? "episode" : "original";
    return <>
      {unassignedCount > 0 && pool()}
      <div className="tree-active-clips">
        {top.map(act => clip(act, []))}
        {picked ? <div className="tree-grouping" role="group" aria-label="Group clips">
          <button type="button" className="tb-btn tb-btn-ink" disabled={chosen.length < 2}
            onClick={() => { setPicked(null); onGroup(chosen); }}>
            <Group size={13} aria-hidden /> {chosen.length < 2 ? "Choose clips" : `Group ${chosen.length} clips`}
          </button>
          <button type="button" className="tb-btn" onClick={() => setPicked(null)}>Cancel</button>
        </div> : edit?.parent && !edit.oldName ? field(edit) : <>
          <button type="button" className="sb-item tree-add-act tree-new-clip"
            title={single ? "New clip" : `New clip in ${folderLabel("episode", ep.id)}`} onClick={() => setEdit({ parent: ep })}>
            <Plus size={14} aria-hidden /> New clip
          </button>
          {top.length > 1 && <button type="button" className="sb-item tree-add-act"
            title="Choose clips to combine. Each one stays editable." onClick={() => setPicked([])}>
            <Group size={14} aria-hidden /> Group clips
          </button>}
        </>}
      </div>
      <div className="tree-archive">
        <button type="button" className="sb-item tree-toggle tree-archive-toggle"
          aria-expanded={archiveOpen} title="Drop clips here to hide them from the list. Playback and export stay unchanged."
          onClick={() => setArchiveOpen(value => !value)}>
          <ChevronRight className="tree-chevron" size={14} aria-hidden />
          <Archive className="tree-icon" size={15} aria-hidden />
          <span className="sb-item-label">Archive</span>
          <span className="sb-count">{clips.archived.length}</span>
        </button>
        {archiveOpen && <div className="tree-children">
          {clips.archived.map(act => clip(act, []))}
          {!clips.archived.length && <div className="archive-empty">Drag clips here to archive them.</div>}
        </div>}
      </div>
      {(!single || wholeCut || clips.original) && <button
        type="button"
        className={`sb-item tree-page tree-cut${wholeCut ? " is-active" : ""}`}
        aria-current={wholeCut ? "page" : undefined}
        onClick={() => onNavigate({ kind: "cut", scope, episodeId: ep.id })}
        title={scope === "original" ? "The separate timeline kept from an older project"
          : single ? "Preview and export all clips in order"
          : `Preview and export ${folderLabel("episode", ep.id)} in clip order`}
      >
        <Scissors className="sb-item-icon" size={15} aria-hidden />
        <span className="sb-item-label">{scope === "original" ? "Original cut" : single ? "All clips" : "Episode cut"}</span>
      </button>}
    </>;
  };

  return (
    <div ref={root} className="sb-group episode-tree" role="group" aria-label={single ? "Clips" : "Current episode"}
      onKeyDown={event => {
        if (!picked || event.key !== "Escape") return;
        event.stopPropagation();
        setPicked(null);
      }}>
      {single ? <div className="tree-project">{contents()}</div> : folder(undefined, [], contents)}
    </div>
  );
}
