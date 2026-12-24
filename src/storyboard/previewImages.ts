// Leave room for the current frame and one standby frame. A rapid scrub
// drops obsolete queued work and can rejoin an already-running conversion.
export class PreviewImages {
  private active = new Map<string, Promise<string | null>>();
  private waiting = new Set<() => void>();

  request(key: string, load: () => Promise<string | null>, ready: (url: string) => void) {
    let live = true;
    const start = () => {
      let job = this.active.get(key);
      if (!job && this.active.size >= 2) {
        this.waiting.add(start);
        return;
      }
      this.waiting.delete(start);
      if (!job) {
        job = load().catch(() => null).finally(() => {
          this.active.delete(key);
          this.waiting.values().next().value?.();
        });
        this.active.set(key, job);
      }
      void job.then(url => { if (live && url) ready(url); });
    };
    start();
    return () => {
      live = false;
      this.waiting.delete(start);
    };
  }
}
