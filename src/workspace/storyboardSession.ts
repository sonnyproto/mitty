import type { StoryboardShot, StoryboardView } from "../types";

interface StoryboardIO {
  getStoryboard(episodeId: string, actId: string): Promise<StoryboardView>;
  saveStoryboard(episodeId: string, actId: string, revision: string, shots: StoryboardShot[]): Promise<StoryboardView>;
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
      if (view.revision !== this.state.view?.revision || this.state.error || discard) {
        this.load++; // A fresh disk document invalidates any drawing history.
        this.update({ view, dirty: false, error: null, incoming: null });
      }
    } catch (err) {
      if (request === this.readId) this.update({ error: String(err) });
    }
  }

  edit = (shots: StoryboardShot[]) => {
    const { view, incoming } = this.state;
    if (!view) return;
    ++this.readId;
    clearTimeout(this.timer);
    this.update({ view: { ...view, shots }, dirty: true, error: null });
    if (!this.pending && !incoming) this.timer = setTimeout(() => void this.flush(), 320);
  };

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
        const saved = await this.io.saveStoryboard(this.episodeId, this.actId, revision, shots);
        // Acknowledgement alone must not cancel a drag or a native confirmation.
        const current = this.state.view.shots;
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
    this.update({ view: { ...view, revision: incoming.revision }, incoming: null, error: null });
    return this.flush();
  }
}

// Retain a hidden act only while it has unsaved work. Reopening before a
// write settles reuses the session and its outstanding revision.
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
    if (await session.flush() && !session.observed && this.sessions.get(key) === session) {
      this.sessions.delete(key);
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
