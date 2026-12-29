export interface ProjectEvent<T> { projectRoot: string; payload: T }

type Unlisten = () => void;
type Subscribe = (name: string, dispatch: (event: ProjectEvent<unknown>) => void) => Promise<Unlisten>;

// Share one IPC listener per event. The cost of dispatch is independent of
// the number of other projects, even during a large import or a rescan.
export function projectEvents(subscribe: Subscribe) {
  type Listeners = Map<string, Set<(payload: unknown) => void>>;
  const channels = new Map<string, { roots: Listeners; ready: Promise<Unlisten> }>();
  return async function listenProject<T>(root: string, name: string, receive: (value: T) => void) {
    let channel = channels.get(name);
    if (!channel) {
      const roots: Listeners = new Map();
      const ready = subscribe(name, event => {
        roots.get(event.projectRoot)?.forEach(listener => listener(event.payload));
      });
      channel = { roots, ready };
      channels.set(name, channel);
    }
    const listeners = channel.roots.get(root) ?? new Set();
    channel.roots.set(root, listeners);
    const callback = (payload: unknown) => receive(payload as T);
    listeners.add(callback);
    let stop: Unlisten;
    try { stop = await channel.ready; }
    catch (error) {
      if (channels.get(name) === channel) channels.delete(name);
      throw error;
    }
    return () => {
      if (!listeners.delete(callback)) return;
      if (!listeners.size) channel.roots.delete(root);
      if (!channel.roots.size) {
        channels.delete(name);
        stop();
      }
    };
  };
}
