const key = "mitty:open-projects";

export interface TabSession { roots: string[]; activeRoot: string | null }

export function readSession(): TabSession {
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? "null");
    if (Array.isArray(saved?.roots)) {
      const roots = [...new Set<string>(saved.roots.filter((root: unknown) =>
        typeof root === "string" && /^(?:\/|[A-Za-z]:[\\/]|\\\\)/.test(root)))];
      const activeRoot = saved.activeRoot === null || roots.includes(saved.activeRoot)
        ? saved.activeRoot : roots[0] ?? null;
      return { roots, activeRoot };
    }
  } catch { /* Storage can be unavailable or malformed. */ }
  return { roots: [], activeRoot: null };
}

export function saveSession(session: TabSession) {
  try { localStorage.setItem(key, JSON.stringify(session)); }
  catch { /* Editing and closing must still work without local storage. */ }
}

// Opening a runtime also creates its terminal channels. Serialize the whole
// operation through the React commit so a second request can reuse the tab.
export function createOpenQueue() {
  type Job = () => Promise<void>;
  const explicit: Job[] = [];
  const background: Job[] = [];
  let running = false;

  async function drain() {
    if (running) return;
    running = true;
    while (explicit.length || background.length) {
      await (explicit.shift() ?? background.shift()!)();
    }
    running = false;
  }

  function enqueue<T>(open: () => Promise<T>, restoring = false): Promise<T> {
    return new Promise((resolve, reject) => {
      (restoring ? background : explicit).push(async () => {
        try { resolve(await open()); } catch (error) { reject(error); }
      });
      void drain();
    });
  }
  return { enqueue, get pending() { return running; } };
}

export async function restoreTabs(session: TabSession, open: (root: string) => Promise<void>) {
  const { roots, activeRoot } = session;
  const order = activeRoot ? [activeRoot, ...roots.filter(root => root !== activeRoot)] : roots;
  const failures: string[] = [];
  for (const root of order) {
    try { await open(root); }
    catch (error) { failures.push(root + " — " + String(error)); }
  }
  return failures;
}

// The foreground opens first, but its tab belongs at the saved index.
// Newly requested projects stay after the restored tabs in request order.
export function tabOrder(roots: string[]) {
  const rank = new Map(roots.map((root, i) => [root, i]));
  return (a: string, b: string) => (rank.get(a) ?? roots.length) - (rank.get(b) ?? roots.length);
}
