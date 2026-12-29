import type { Scope } from "./workspace/ProjectScope";
import type { MemoryEntry, MemoryNote } from "./types";

type EditorState = {
  doc: MemoryNote | null;
  text: string;
  incoming: MemoryNote | null;
  error: string | null;
  writing: boolean;
};

export class NoteSession {
  private state: EditorState = { doc: null, text: "", incoming: null, error: null, writing: false };
  private listeners = new Set<() => void>();
  private timer?: number;
  private pending?: Promise<boolean>;
  private readId = 0;

  constructor(private scope: Scope, readonly root: string, readonly path: string) {}

  get observed() { return this.listeners.size > 0; }

  snapshot = () => this.state;
  subscribe = (notify: () => void) => {
    this.listeners.add(notify);
    return () => { this.listeners.delete(notify); };
  };

  private update(patch: Partial<EditorState>) {
    this.state = { ...this.state, ...patch };
    this.listeners.forEach(fn => fn());
  }

  get dirty() {
    const { doc, text, incoming, writing } = this.state;
    return writing || !!incoming || (!!doc && doc.content !== text);
  }

  summary() {
    const { doc, incoming, error } = this.state;
    return {
      path: this.path, source: doc?.source, revision: doc?.revision ?? null, exists: doc?.exists ?? null,
      dirty: this.dirty, conflict: !!incoming, error, unlinked: doc?.unlinked ?? [],
    };
  }

  async refresh() {
    if (this.pending) await this.pending;
    await this.read();
  }

  private async read() {
    const id = ++this.readId;
    try {
      const next = await this.scope.api.memoryNote(this.root, this.path);
      if (id !== this.readId) return;
      const { doc, text } = this.state;
      if (doc && text !== doc.content && (text !== next.content || !next.exists)) {
        // A delayed watcher notification for the previous save is harmless.
        if (doc.revision !== next.revision) {
          window.clearTimeout(this.timer);
          this.update({ incoming: next, error: null });
        }
        return;
      }
      this.update({ doc: next, text: next.content, incoming: null, error: null });
    } catch (error) {
      if (id === this.readId) this.update({ error: String(error) });
    }
  }

  edit(text: string) {
    window.clearTimeout(this.timer);
    this.update({ text, error: null });
    if (!this.state.incoming) this.timer = window.setTimeout(() => void this.flush(), 320);
  }

  flush(): Promise<boolean> {
    window.clearTimeout(this.timer);
    if (this.pending) return this.pending;
    if (this.state.incoming) return Promise.resolve(false);
    if (!this.dirty) return Promise.resolve(true);
    this.pending = this.scope.saving(this.write()).finally(() => { this.pending = undefined; });
    return this.pending;
  }

  private async write() {
    ++this.readId;
    this.update({ writing: true, error: null });
    try {
      // A second edit during the IPC round trip uses the new revision.
      while (this.state.doc && this.state.text !== this.state.doc.content) {
        const next = await this.scope.api.memoryNote(this.root, this.path, this.state.text, this.state.doc.revision);
        this.update({ doc: next });
      }
      return true;
    } catch (error) {
      if (String(error).startsWith("revision conflict")) {
        await this.read();
        return !this.state.incoming && !this.state.error && this.state.doc?.content === this.state.text;
      }
      this.update({ error: String(error) });
      return false;
    } finally {
      this.update({ writing: false });
    }
  }

  discardFailedEdit() {
    const { doc, error, incoming, writing } = this.state;
    if (!doc || !error || incoming || writing) return;
    window.clearTimeout(this.timer);
    this.update({ text: doc.content, error: null });
    void this.refresh();
  }

  resolve(keepMine: boolean) {
    const doc = this.state.incoming;
    if (!doc) return;
    this.update({ doc, text: keepMine ? this.state.text : doc.content, incoming: null, error: null });
    if (keepMine) void this.flush();
  }
}

type Folders = {
  entries: MemoryEntry[];
  expanded: Set<string>;
  error: string | null;
};

export function noteTitle(path: string) {
  return (path.split("/").pop() ?? path).replace(/\.(md|markdown|txt)$/i, "");
}

export function parentFolder(path: string) {
  const slash = path.lastIndexOf("/");
  return slash < 0 ? "" : path.slice(0, slash);
}

export function movedPath(path: string, oldPath: string, newPath: string) {
  return path === oldPath || path.startsWith(oldPath + "/")
    ? newPath + path.slice(oldPath.length) : path;
}

// This store belongs to one open project. Its index holds names only. Unmounted
// notes survive while saving or waiting for a conflict to be resolved.
export class ProjectMemory {
  private state: Folders = { entries: [], expanded: new Set(), error: null };
  private changes = new Set<() => void>();
  private notes = new Map<string, NoteSession>();
  private request = 0;
  constructor(private scope: Scope, readonly root: string) {}

  snapshot = () => this.state;
  subscribe = (listener: () => void) => {
    this.changes.add(listener);
    return () => { this.changes.delete(listener); };
  };

  private update(patch: Partial<Folders>) {
    this.state = { ...this.state, ...patch };
    this.changes.forEach(listener => listener());
  }

  watch() {
    let active = true;
    const listening = this.scope.api.onMemoryChanged(root => {
      if (active && root === this.root) void this.refresh();
    });
    void listening.then(() => { if (active) void this.refresh(); });
    return () => {
      active = false;
      this.request++;
      void listening.then(unlisten => unlisten());
    };
  }

  async refresh() {
    const request = ++this.request;
    try {
      const { entries } = await this.scope.api.listMemory(this.root);
      if (request !== this.request) return;
      const expanded = new Set(this.state.expanded);
      const folders = new Set(entries.filter(item => item.kind === "folder").map(item => item.path));
      for (const path of expanded) if (path && !folders.has(path)) expanded.delete(path);
      this.update({ entries, expanded, error: null });
      for (const note of this.notes.values()) {
        if (note.observed) void note.refresh();
      }
    } catch (error) {
      if (request === this.request) this.update({ error: String(error) });
    }
  }

  expand(path: string, open: boolean) {
    const expanded = new Set(this.state.expanded);
    if (open) {
      expanded.add("");
      for (let p = path; p; p = parentFolder(p)) expanded.add(p);
    } else {
      expanded.delete(path);
    }
    this.update({ expanded });
  }

  summary(selected?: string) {
    return {
      expanded: Array.from(this.state.expanded, path => path || "."),
      document: selected ? this.notes.get(selected)?.summary() ?? null : null,
      error: this.state.error,
    };
  }

  note(path: string) {
    let note = this.notes.get(path);
    if (!note) {
      note = new NoteSession(this.scope, this.root, path);
      this.notes.set(path, note);
    }
    return note;
  }

  async release(note: NoteSession) {
    await note.flush();
    if (!note.observed && !note.dirty && this.notes.get(note.path) === note) {
      this.notes.delete(note.path);
    }
  }

  get dirty() {
    return Array.from(this.notes.values()).some(note => note.dirty);
  }

  async flush() {
    for (const note of this.notes.values()) {
      if (!(await note.flush())) return note.path;
    }
    return null;
  }

  async create(path: string, folder: boolean) {
    await this.scope.saving(this.scope.api.createMemory(this.root, path, folder));
    await this.refresh();
    this.expand(folder ? path : parentFolder(path), true);
  }

  async rename(oldPath: string, newPath: string) {
    for (const [path, note] of this.notes) {
      if ((path === oldPath || path.startsWith(oldPath + "/")) && !(await note.flush())) {
        throw new Error("Resolve unsaved changes in " + path + " before renaming.");
      }
    }
    const index = await this.scope.saving(this.scope.api.renameMemory(this.root, oldPath, newPath));
    this.request++;
    this.update({ entries: index.entries, error: null });
  }

  reflectRename(oldPath: string, newPath: string) {
    const expanded = new Set(Array.from(this.state.expanded, path => movedPath(path, oldPath, newPath)));
    this.update({ expanded });
  }
}
