import { InlineNameField } from "./InlineNameField";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { ChevronRight, File, FilePlus2, FileText, Folder, FolderOpen, FolderPlus, Import, Pencil, FolderSearch } from "lucide-react";
import { useEditing } from "../control";
import { open } from "@tauri-apps/plugin-dialog";
import { useProjectScope } from "../workspace/ProjectScope";
import { noteTitle, parentFolder, type ProjectMemory } from "../memory";
import type { MemoryEntry, TrashHandler } from "../types";
import { TrashButton } from "./TrashButton";

interface MemoryTreeProps {
  memory: ProjectMemory;
  selected?: string;
  onOpen: (path: string) => void;
  onRename: (oldPath: string, newPath: string) => void;
  onTrash: TrashHandler;
}

type Edit = { parent: string; kind: MemoryEntry["kind"]; oldPath?: string };

function filename(path: string) {
  return path.slice(path.lastIndexOf("/") + 1);
}

function NameInput({ edit, siblings, onSubmit, onCancel }: {
  edit: Edit;
  siblings: MemoryEntry[];
  onSubmit: (path: string) => Promise<void>;
  onCancel: () => void;
}) {
  const { oldPath, parent, kind } = edit;
  const folder = kind === "folder";
  const initial = oldPath ? (kind === "note" ? noteTitle(oldPath) : filename(oldPath)) : "";
  const ext = oldPath ? oldPath.slice(oldPath.lastIndexOf(".")) : ".md";
  return (
    <InlineNameField className="tree-form" initial={initial}
      label={(oldPath ? "Rename " : "New ") + kind}
      placeholder={folder ? "Folder name" : "Note title"}
      resolve={value => {
        const file = kind !== "note" || /\.(md|markdown|txt)$/i.test(value) ? value : value + ext;
        const path = (parent ? parent + "/" : "") + file;
        const duplicate = siblings.some(item => item.path !== oldPath && item.path.toLowerCase() === path.toLowerCase());
        const error = /^[.]|[\\/:*?"<>|]|[.]$/.test(value) ? "Choose a valid name."
          : duplicate ? "That name is in use." : "";
        return { name: path === oldPath ? "" : path, error };
      }}
      onSave={onSubmit} onCancel={onCancel} />
  );
}

export function MemoryTree({ memory, selected, onOpen, onRename, onTrash }: MemoryTreeProps) {
  const { api, saving } = useProjectScope();
  const { entries, expanded, error } = useSyncExternalStore(memory.subscribe, memory.snapshot);
  const [edit, setEdit] = useState<Edit | null>(null);
  const root = useRef<HTMLDivElement>(null);
  useEditing(!!edit);
  const [issue, setIssue] = useState<string | null>(null);
  const importFiles = async (parent: string) => {
    try {
      setIssue(null);
      const files = await open({ title: "Import into memory/" + parent, multiple: true, directory: false });
      if (!files) return;
      await saving(api.importMemory(memory.root, Array.isArray(files) ? files : [files], parent));
      await memory.refresh();
      memory.expand(parent, true);
    } catch (err) { setIssue(String(err)); }
  };
  const reveal = async (path: string) => {
    try { await api.revealMemory(memory.root, path); }
    catch (err) { setIssue(String(err)); }
  };
  const children = useMemo(() => {
    const groups = new Map<string, MemoryEntry[]>();
    for (const entry of entries) {
      if (entry.path.startsWith("profile:")) continue; // Older desktop indexes included library shortcuts.
      const parent = parentFolder(entry.path);
      const items = groups.get(parent) ?? [];
      items.push(entry);
      groups.set(parent, items);
    }
    for (const items of groups.values()) {
      items.sort((a, b) => Number(b.kind === "folder") - Number(a.kind === "folder")
        || a.path.localeCompare(b.path, undefined, { numeric: true }));
    }
    return groups;
  }, [entries]);
  useEffect(() => {
    if (selected) root.current?.querySelector('[aria-current="page"]')?.scrollIntoView({ block: "nearest" });
  }, [selected]);

  const field = (target: Edit) => (
    <NameInput
      key={target.oldPath ?? target.parent + "/" + target.kind}
      edit={target}
      siblings={children.get(target.parent) ?? []}
      onCancel={() => setEdit(null)}
      onSubmit={async path => {
        if (target.oldPath) {
          await memory.rename(target.oldPath, path);
          onRename(target.oldPath, path);
        } else {
          await memory.create(path, target.kind === "folder");
          if (target.kind === "note") onOpen(path);
        }
        setEdit(null);
      }}
    />
  );

  const add = (parent: string, kind: "folder" | "note") => {
    memory.expand(parent, true);
    setEdit({ parent, kind });
  };
  const action = (label: string, icon: ReactNode, callback: () => void) => (
    <button type="button" className="memory-action" aria-label={label} title={label} onClick={callback}>
      {icon}
    </button>
  );

  const row = (entry: MemoryEntry, depth: number): ReactNode => {
    const { path, kind } = entry;
    const folder = kind === "folder";
    const isRoot = path === "";
    const label = isRoot ? "Memory" : kind === "note" ? noteTitle(path) : filename(path);
    const open = folder && expanded.has(path);
    const Icon = folder ? (open ? FolderOpen : Folder) : kind === "note" ? FileText : File;
    const current = !folder && selected === path;
    const contains = folder && selected && (isRoot || selected.startsWith(path + "/"));
    const rename = () => {
      if (!isRoot) setEdit({ parent: parentFolder(path), kind, oldPath: path });
    };
    const click = () => {
      if (folder) memory.expand(path, !open);
      else if (kind === "file") void reveal(path);
      else onOpen(path);
    };
    const items = children.get(path) ?? [];
    const creating = edit && !edit.oldPath && edit.parent === path;
    const location = entry.legacy ? path : "memory/" + path;
    return (
      <div key={path} role={folder ? "group" : undefined} aria-label={folder ? label : undefined}>
        {edit?.oldPath === path ? field(edit) : (
          <div className={`memory-row${isRoot ? " memory-root" : ""}`}>
            <button
              type="button"
              className={`sb-item ${folder ? "tree-toggle" : "tree-page"}${current ? " is-active" : ""}${contains && !open ? " has-current" : ""}`}
              title={kind === "file" ? "Show in folder · " + location : location}
              aria-expanded={folder ? open : undefined}
              aria-current={current ? "page" : undefined}
              aria-keyshortcuts={isRoot ? undefined : "F2"}
              onClick={click}
              onDoubleClick={kind === "file" ? undefined : rename}
              onKeyDown={event => {
                if (!isRoot && event.key === "F2") rename();
                else if (folder && (event.key === "ArrowRight" || event.key === "ArrowLeft"))
                  memory.expand(path, event.key === "ArrowRight");
                else return;
                event.preventDefault();
              }}
            >
              {folder && <ChevronRight className="tree-chevron" size={14} aria-hidden />}
              <Icon className={folder ? "tree-icon" : "sb-item-icon"} size={folder ? 16 : 14} aria-hidden />
              <span className="sb-item-label">{label}</span>
            </button>
            <div className="memory-actions">
              {folder && <>
                {action("New note", <FilePlus2 size={14} />, () => add(path, "note"))}
                {action("New folder", <FolderPlus size={14} />, () => add(path, "folder"))}
                {action("Import files", <Import size={14} />, () => void importFiles(path))}
              </>}
              {isRoot && action("Show Memory in folder", <FolderSearch size={14} />, () => void reveal(""))}
              {!isRoot && action("Rename " + label, <Pencil size={12} />, rename)}
              {!isRoot && <TrashButton className="memory-action" label={kind + " " + label}
                item={{ kind: "memory", path, folder, legacy: !!entry.legacy }} onTrash={onTrash} />}
            </div>
          </div>
        )}
        {open && (
          <div className={`tree-children${depth >= 3 ? " memory-deep" : ""}`}>
            {creating && field(edit)}
            {items.map(child => row(child, depth + 1))}
            {!items.length && !creating && !error && <div className="sb-empty-hint">Empty folder</div>}
          </div>
        )}
      </div>
    );
  };

  return (
    <div ref={root} className="episode-tree memory-tree">
      {row({ kind: "folder", path: "" }, 0)}
      {(issue || error) && <div className="tree-error" role="alert">
        {issue || error}
        <button type="button" className="sb-add-btn" onClick={() => {
          setIssue(null);
          void memory.refresh();
        }}>Dismiss</button>
      </div>}
    </div>
  );
}
