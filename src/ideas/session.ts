import type { IdeaBoard, IdeasView } from "./types";

interface IdeasIO {
  load(): Promise<IdeasView>;
  save(boards: IdeaBoard[], expectedRevision: string): Promise<IdeasView>;
}

interface IdeasState {
  boards: IdeaBoard[];
  revision: string | null;
  loading: boolean;
  dirty: boolean;
  conflict: boolean;
  error: string | null;
  canUndo: boolean;
  canRedo: boolean;
}

const HISTORY_LIMIT = 100;
const SAVE_DELAY = 320;

// One session per open project. Only immutable board data belongs to history.
// Acknowledgements advance the disk revision even when the user has continued
// typing, drawing or stepping through history during a save.
export class IdeasSession {
  private readonly io: IdeasIO;
  private state: IdeasState = {
    boards: [], revision: null, loading: true, dirty: false, conflict: false,
    error: null, canUndo: false, canRedo: false,
  };
  private listeners = new Set<() => void>();
  private past: IdeaBoard[][] = [];
  private future: IdeaBoard[][] = [];
  private typing?: { group: string; time: number };
  private saved?: IdeaBoard[];
  private incoming?: string;
  private timer?: ReturnType<typeof setTimeout>;
  private pending?: Promise<void>;
  private readId = 0;

  constructor(io: IdeasIO) {
    this.io = io;
  }

  snapshot = () => this.state;
  subscribe = (notify: () => void) => {
    this.listeners.add(notify);
    return () => { this.listeners.delete(notify); };
  };

  private update(patch: Partial<IdeasState>) {
    this.state = {
      ...this.state, ...patch, canUndo: this.past.length > 0, canRedo: this.future.length > 0,
    };
    this.listeners.forEach(notify => notify());
  }

  private resetHistory() {
    this.past = [];
    this.future = [];
    this.typing = undefined;
  }

  edit = (boards: IdeaBoard[], group?: string) => {
    const current = this.state.boards;
    if (this.state.revision === null || boards === current ||
        (boards.length === current.length && boards.every((board, i) => board === current[i]))) return;
    const time = Date.now();
    if (!group || this.typing?.group !== group || time - this.typing.time >= 1000) {
      this.past.push(current);
      if (this.past.length > HISTORY_LIMIT) this.past.shift();
    }
    this.typing = group ? { group, time } : undefined;
    this.future = [];
    this.changed(boards);
  };

  private step(from: IdeaBoard[][], to: IdeaBoard[][]) {
    const boards = from.pop();
    if (!boards) return;
    this.typing = undefined;
    to.push(this.state.boards);
    this.changed(boards);
  }

  undo = () => this.step(this.past, this.future);
  redo = () => this.step(this.future, this.past);

  private changed(boards: IdeaBoard[]) {
    ++this.readId;
    clearTimeout(this.timer);
    const dirty = this.state.conflict || !!this.pending || boards !== this.saved;
    this.update({ boards, dirty, error: null });
    if (dirty && !this.state.conflict) {
      // An unattended autosave reports its error in the snapshot. An explicit
      // flush also rejects so closing the project can wait for recovery.
      this.timer = setTimeout(() => { void this.flush().catch(() => {}); }, SAVE_DELAY);
    }
  }

  refresh = () => this.read(false);
  reload = () => this.read(true);

  private async read(discard: boolean) {
    // A watcher echo must not supersede an explicit reload during a conflict.
    if (this.state.conflict && !discard) return;
    const request = ++this.readId;
    if (discard) clearTimeout(this.timer);
    if (this.pending) await this.pending.catch(() => {});
    if (request !== this.readId || (!discard && this.state.conflict)) return;
    if (this.state.revision === null && !this.state.loading) this.update({ loading: true });
    try {
      const disk = await this.io.load();
      if (request !== this.readId) return;
      if (!discard && this.state.revision === disk.revision) {
        if (this.state.error && !this.state.dirty) this.update({ error: null });
        return;
      }
      if (!discard && this.state.dirty) {
        clearTimeout(this.timer);
        this.incoming = disk.revision;
        this.update({ conflict: true, error: null });
        return;
      }
      this.resetHistory();
      this.incoming = undefined;
      this.saved = disk.boards;
      this.update({ ...disk, loading: false, dirty: false, conflict: false, error: null });
    } catch (err) {
      if (request === this.readId) this.update({ loading: false, error: String(err) });
    }
  }

  // Rebase only against the revision seen at conflict detection. A subsequent
  // external edit still has to pass the expected-revision check in Rust.
  overwrite = async () => {
    if (this.pending) await this.pending.catch(() => {});
    if (!this.state.conflict) return this.flush();
    if (this.incoming === undefined) {
      // A conflict was reported but the read failed. Require a fresh choice.
      await this.checkConflict();
      throw new Error(this.state.error ?? "Review the latest Ideas changes before overwriting.");
    }
    this.resetHistory();
    this.saved = undefined;
    const revision = this.incoming;
    this.incoming = undefined;
    this.update({ revision, conflict: false, error: null });
    return this.flush();
  };

  flush = (): Promise<void> => {
    clearTimeout(this.timer);
    if (this.pending) return this.pending;
    if (this.state.conflict) return Promise.reject(new Error("Resolve the Ideas conflict before closing."));
    if (!this.state.dirty) return Promise.resolve();
    ++this.readId;
    this.pending = this.write().finally(() => { this.pending = undefined; });
    return this.pending;
  };

  private async checkConflict() {
    try {
      this.incoming = (await this.io.load()).revision;
      this.update({ conflict: true, error: null });
    } catch (err) {
      this.update({ conflict: true, error: String(err) });
    }
  }

  private async write() {
    try {
      while (this.state.dirty && this.state.revision !== null) {
        clearTimeout(this.timer);
        const { boards, revision } = this.state;
        const saved = await this.io.save(boards, revision);
        this.saved = boards;
        this.update({ revision: saved.revision, dirty: boards !== this.state.boards, error: null });
      }
    } catch (err) {
      clearTimeout(this.timer);
      if (String(err).includes("revision conflict")) await this.checkConflict();
      else this.update({ error: String(err) });
      throw err;
    }
  }
}
