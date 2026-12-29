import type { StoryboardFrame, StoryboardMark, StoryboardShot, StoryboardView } from "../types";
import { StoryboardHistory } from "../storyboard/history.ts";

interface StoryboardIO {
  getStoryboard(episodeId: string, actId: string): Promise<StoryboardView>;
  saveStoryboard(episodeId: string, actId: string, revision: string, shots: StoryboardShot[],
    historyRestore?: boolean): Promise<StoryboardView>;
}

interface BoardState {
  view: StoryboardView | null;
  dirty: boolean;
  error: string | null;
  incoming: StoryboardView | null;
}

// The revision always belongs to the last acknowledged write. The shot list
// may already contain newer keystrokes when that acknowledgement arrives.
export class StoryboardSession {
  readonly episodeId: string;
  readonly actId: string;
  private readonly io: StoryboardIO;
  private state: BoardState = { view: null, dirty: false, error: null, incoming: null };
  private history = new StoryboardHistory([]);
  private suspended: StoryboardView | null = null;
  private restoring = false;
  private reveal = 0;
  private listeners = new Set<() => void>();
  private timer?: ReturnType<typeof setTimeout>;
  private pending?: Promise<boolean>;
  private readId = 0;
  private load = 0;

  constructor(episodeId: string, actId: string, io: StoryboardIO) {
    this.episodeId = episodeId;
    this.actId = actId;
    this.io = io;
  }

  snapshot = () => this.state;
  subscribe = (notify: () => void) => {
    this.listeners.add(notify);
    return () => { this.listeners.delete(notify); };
  };

  get loadId() { return this.load; }
  get revealId() { return this.reveal; }
  get selectedId() { return this.history.position.selectedId; }
  get frame() { return this.history.position.frame; }
  get hasHistory() { return this.history.canUndo || this.history.canRedo; }
  get canUndo() { return !!this.state.view && this.history.canUndo; }
  get canRedo() { return !!this.state.view && this.history.canRedo; }
  get observed() { return this.listeners.size > 0; }

  private update(patch: Partial<BoardState>) {
    this.state = { ...this.state, ...patch };
    this.listeners.forEach(notify => notify());
  }

  async refresh(discard = false) {
    const request = ++this.readId;
    if (this.pending) await this.pending;
    if (request !== this.readId || (this.state.dirty && !discard)) return;
    try {
      const view = await this.io.getStoryboard(this.episodeId, this.actId);
      if (request !== this.readId) return;
      const previous = this.state.view ?? this.suspended;
      this.suspended = null;
      if (view.revision !== previous?.revision || discard) {
        this.load++;
        this.history = new StoryboardHistory(view.shots);
        this.restoring = false;
        this.update({ view, dirty: false, error: null, incoming: null });
      } else if (!this.state.view || this.state.error) {
        // Keep the immutable objects that tie drawing steps to these frames.
        this.update({ view: previous, error: null });
      }
    } catch (err) {
      if (request === this.readId) this.update({ error: String(err) });
    }
  }

  // On return, verify the disk revision before making a hidden board editable.
  suspend() {
    this.endTyping();
    ++this.readId;
    this.suspended = this.state.view ?? this.suspended;
    this.update({ view: null });
  }

  endTyping = () => this.history.endTyping();

  select = (id: string, frame: StoryboardFrame = "start") => {
    if (this.state.view && this.history.select(id, frame)) this.update({});
  };

  edit = (shots: StoryboardShot[], selectedId?: string | null) => {
    if (this.state.view && this.history.edit(shots, selectedId)) this.changed();
  };

  patch = (index: number, patch: Partial<StoryboardShot>) => {
    if (this.state.view && this.history.patch(index, patch)) this.changed();
  };

  canDraw(shot: StoryboardShot, frame: StoryboardFrame, action: "undo" | "redo") {
    return this.history.canDraw(shot, frame, action);
  }

  draw(shot: StoryboardShot, frame: StoryboardFrame, action: "undo" | "redo" | StoryboardMark[]) {
    if (this.state.view && this.history.draw(shot, frame, action)) this.changed(!Array.isArray(action));
  }

  undo = () => {
    if (this.canUndo && this.history.apply("undo")) this.changed(true);
  };

  redo = () => {
    if (this.canRedo && this.history.apply("redo")) this.changed(true);
  };

  private changed(restore = false) {
    const { view, incoming } = this.state;
    if (!view) return;
    ++this.readId;
    if (restore) this.reveal++;
    this.restoring ||= restore;
    clearTimeout(this.timer);
    this.update({ view: { ...view, shots: this.history.position.shots }, dirty: true, error: null });
    if (!incoming) this.timer = setTimeout(() => void this.flush(), 320);
  }

  flush(): Promise<boolean> {
    clearTimeout(this.timer);
    if (this.pending) return this.pending;
    if (!this.state.dirty || this.state.incoming || this.state.error) return Promise.resolve(!this.state.dirty);
    this.pending = this.write().finally(() => { this.pending = undefined; });
    return this.pending;
  }

  private async write() {
    ++this.readId;
    try {
      while (this.state.dirty && this.state.view) {
        const { revision, shots } = this.state.view;
        const restore = this.restoring;
        this.restoring = false;
        let saved: StoryboardView;
        try {
          saved = restore
            ? await this.io.saveStoryboard(this.episodeId, this.actId, revision, shots, true)
            : await this.io.saveStoryboard(this.episodeId, this.actId, revision, shots);
        } catch (err) {
          this.restoring ||= restore;
          throw err;
        }
        // Acknowledgement alone must not cancel a drag or a native confirmation.
        const current = this.state.view.shots;
        if (current === shots) this.restoring = false;
        this.update({ view: { revision: saved.revision, shots: current }, dirty: current !== shots });
      }
      return true;
    } catch (err) {
      if (String(err).includes("revision conflict")) {
        try {
          const incoming = await this.io.getStoryboard(this.episodeId, this.actId);
          this.update({ incoming });
          return false;
        } catch (readError) { err = readError; }
      }
      this.update({ error: String(err) });
      return false;
    }
  }

  retry() {
    if (!this.state.dirty) return this.refresh();
    this.update({ error: null });
    return this.flush();
  }

  keepLocal() {
    const { view, incoming } = this.state;
    if (!view || !incoming) return;
    // Resolving a conflict starts a new history on the chosen document.
    this.history = new StoryboardHistory(view.shots);
    this.restoring = false;
    this.update({ view: { ...view, revision: incoming.revision }, incoming: null, error: null });
    return this.flush();
  }
}

// History is scoped to an act in this open project. An untouched act needs
// no retained session. Reopening during a write reuses its pending revision.
export class ProjectStoryboards {
  private readonly io: StoryboardIO;
  private sessions = new Map<string, StoryboardSession>();

  constructor(io: StoryboardIO) { this.io = io; }

  forAct(episodeId: string, actId: string) {
    const key = episodeId + "/" + actId;
    let session = this.sessions.get(key);
    if (!session) {
      session = new StoryboardSession(episodeId, actId, this.io);
      this.sessions.set(key, session);
    }
    return session;
  }

  async release(session: StoryboardSession) {
    const key = session.episodeId + "/" + session.actId;
    if (await session.flush() && !session.snapshot().dirty && !session.observed && this.sessions.get(key) === session) {
      if (session.hasHistory) session.suspend();
      else this.sessions.delete(key);
    }
  }

  refresh() {
    for (const session of this.sessions.values()) if (session.observed) void session.refresh();
  }

  get dirty() {
    return Array.from(this.sessions.values()).some(session => session.snapshot().dirty);
  }

  async flush() {
    for (const session of this.sessions.values()) if (!(await session.flush())) return session;
    return null;
  }
}
