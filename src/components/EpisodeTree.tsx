import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  AlignLeft, ChevronRight, FileText, Folder, FolderOpen, Images, Pencil, Plus, Scissors, Star,
} from "lucide-react";
import { useEditing } from "../control";
import { ActGrip } from "./CutScope";
import { countTakes, descriptionTitle, folderKey, folderLabel, nextFolder, tabLabels, type StoryKind } from "../storyTree";
import type { ActTab, Asset, EpisodeInfo, NavSection, ReorderActs, TrashHandler } from "../types";
import { TrashButton } from "./TrashButton";

export interface EpisodeTreeProps {
  episode: EpisodeInfo;
  episodes: EpisodeInfo[];
  assets: Asset[];
  nav: NavSection;
  actTab: ActTab;
  expanded: Set<string>;
  onReorder: ReorderActs;
  onTrash: TrashHandler;
  onExpand: (episode: string, act: string | undefined, open: boolean) => void;
  onNavigate: (next: NavSection, tab?: ActTab) => void;
  onCreateBucket: (kind: StoryKind, name: string, parent?: EpisodeInfo) => void;
  onRenameBucket: (kind: StoryKind, oldName: string, newName: string, parent?: EpisodeInfo) => void;
}

const pages = [
  { tab: "draft", icon: FileText },
  { tab: "selects", icon: Star },
  { tab: "generations", icon: Images },
] as const;

interface EditFolder {
  parent?: EpisodeInfo;
  oldName?: string;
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
  const [name, setName] = useState(initial);
  const input = useRef<HTMLInputElement>(null);
  const done = useRef(false);
  const value = name.trim();
  const displayName = folderLabel(kind, value).toLowerCase();
  const duplicate = siblings.some(id =>
    id !== oldName && folderLabel(kind, id).toLowerCase() === displayName
  );
  const error = duplicate ? "That name is already in use."
    : /^[.]|[\\/:*?"<>|]/.test(value) ? "Use a valid folder name." : "";
  const finish = (cancel = false) => {
    if (done.current) return;
    done.current = true;
    if (cancel || !value || error || (oldName && value === initial)) onCancel();
    else onSave(value === initial ? suggestion : value);
  };

  useLayoutEffect(() => {
    input.current?.focus();
    input.current?.select();
    input.current?.scrollIntoView({ block: "nearest" });
  }, []);

  return (
    <form className="sb-create-form tree-form" onSubmit={event => {
      event.preventDefault();
      if (!error && (value || !modal)) finish();
    }}>
      <input
        ref={input}
        className="sb-create-input"
        aria-label={`${oldName ? "Rename" : "New"} ${kind}`}
        aria-invalid={!!error}
        title="Enter to save, Escape to cancel"
        value={name}
        onChange={event => setName(event.target.value)}
        onKeyDown={event => {
          if (event.key === "Escape" && !event.nativeEvent.isComposing) {
            event.preventDefault();
            finish(true);
          }
        }}
        onBlur={modal ? undefined : () => finish(!oldName && value === initial)}
      />
      {error && <div className="tree-error" role="alert">{error}</div>}
      {modal && <footer>
        <button type="button" className="tb-btn" onClick={() => finish(true)}>Cancel</button>
        <button type="submit" className="tb-btn tb-btn-ink" disabled={!value || !!error}>Create episode</button>
      </footer>}
    </form>
  );
}

export function EpisodeTree({
  episode: ep, episodes, assets, nav, actTab, expanded, onExpand, onReorder, onNavigate, onCreateBucket, onRenameBucket, onTrash,
}: EpisodeTreeProps) {
  const [edit, setEdit] = useState<EditFolder | null>(null);
  useEditing(edit !== null);
  const counts = useMemo(() => countTakes(assets, episodes), [assets, episodes]);
  const root = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    root.current?.querySelector('[aria-current="page"]')?.scrollIntoView({ block: "nearest" });
  }, [nav, actTab]);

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

  const folder = (ep: EpisodeInfo, act: string | undefined, children: () => ReactNode) => {
    const key = folderKey(ep.id, act);
    const open = expanded.has(key);
    const kind = act ? "act" : "episode";
    const id = act ?? ep.id;
    const label = folderLabel(kind, id);
    const parent = act ? ep : undefined;
    const active = "episodeId" in nav && nav.episodeId === ep.id &&
      (!act || nav.act === act);
    const describing = nav.kind === "description" && nav.episodeId === ep.id && nav.act === act;
    const rename = () => setEdit({ parent, oldName: id });
    const Icon = open ? FolderOpen : Folder;
    return (
      <div key={key} data-act-list={act ? undefined : true} className={`tree-folder tree-${kind}`} role="group" aria-label={label}>
        {edit?.oldName === id && edit.parent?.id === parent?.id ? field(edit) : (
          <div className="sb-item-row" data-act-row={act ? true : undefined}>
            {act && <ActGrip episode={ep} name={act} reorder={onReorder} />}
            <button
              type="button"
              className={`sb-item tree-toggle${active && !open ? " has-current" : ""}`}
              title={label}
              aria-expanded={open}
              aria-keyshortcuts="F2"
              onClick={() => onExpand(ep.id, act, !open)}
              onDoubleClick={rename}
              onKeyDown={event => {
                if (event.key === "F2") rename();
                else if (event.key === "ArrowRight" || event.key === "ArrowLeft")
                  onExpand(ep.id, act, event.key === "ArrowRight");
                else return;
                event.preventDefault();
              }}
            >
              <ChevronRight className="tree-chevron" size={14} aria-hidden />
              <Icon className="tree-icon" size={16} aria-hidden />
              <span className="sb-item-label">{label}</span>
            </button>
            <button type="button" className="sb-rename-btn" title={`Rename ${kind}`}
              aria-label={`Rename ${label}`} onClick={rename}>
              <Pencil size={12} aria-hidden />
            </button>
            {(act ? ep.acts.length > 1 : !ep.implicitRoot && episodes.length > 1) &&
              <TrashButton className="sb-rename-btn" label={label} onTrash={onTrash}
                item={act ? { kind, episode: ep.id, act, implicit: ep.implicitRoot } :
                  { kind: "episode", episode: ep.id }} />}
          </div>
        )}
        {open && <div className="tree-children">
          <button
            type="button"
            className={`sb-item tree-page${!act ? " tree-episode-page" : ""}${describing ? " is-active" : ""}`}
            aria-current={describing ? "page" : undefined}
            onClick={() => onNavigate({ kind: "description", episodeId: ep.id, act })}
          >
            <AlignLeft className="sb-item-icon" size={14} aria-hidden />
            <span className="sb-item-label">{descriptionTitle(act)}</span>
          </button>
          {children()}
        </div>}
      </div>
    );
  };

  return (
    <div ref={root} className="sb-group episode-tree" role="group" aria-label="Current episode">
      {folder(ep, undefined, () => (
        <>
          {ep.acts.map(act => folder(ep, act, () => {
            const count = counts.get(folderKey(ep.id, act));
            const editingCut = nav.kind === "cut" && nav.episodeId === ep.id && nav.act === act;
            return <>{pages.map(({ tab, icon: Icon }) => {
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
                  {tab !== "draft" && !!count?.[tab] && <span className="sb-count">{count[tab]}</span>}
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
                <span className="sb-item-label">Act cut</span>
              </button>
            </>;
          }))}
          {edit?.parent?.id === ep.id && !edit.oldName ? field(edit) :
            <button type="button" className="sb-item tree-add-act"
              title={`New act in ${folderLabel("episode", ep.id)}`} onClick={() => setEdit({ parent: ep })}>
              <Plus size={14} aria-hidden /> New act
            </button>}
          <button
            type="button"
            className={`sb-item tree-page tree-cut${nav.kind === "cut" && nav.scope !== "act" && nav.episodeId === ep.id ? " is-active" : ""}`}
            aria-current={nav.kind === "cut" && nav.scope !== "act" && nav.episodeId === ep.id ? "page" : undefined}
            onClick={() => onNavigate({ kind: "cut", scope: "episode", episodeId: ep.id })}
            title={`Preview and export ${folderLabel("episode", ep.id)} in act order`}
          >
            <Scissors className="sb-item-icon" size={15} aria-hidden />
            <span className="sb-item-label">Episode cut</span>
          </button>
        </>
      ))}
    </div>
  );
}
