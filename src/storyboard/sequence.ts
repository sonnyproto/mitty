import type { StoryboardShot } from "../types";

export function newShot(imagePath: string | null = null): StoryboardShot {
  const words = crypto.getRandomValues(new Uint32Array(4));
  return {
    id: "shot_" + Array.from(words, word => word.toString(16).padStart(8, "0")).join(""),
    title: "", imagePath, durationMs: 3000, camera: "", action: "", sound: "", notes: "",
  };
}

export function moveShot(shots: StoryboardShot[], from: number, to: number) {
  if (from === to || !shots[from] || !shots[to]) return shots;
  const next = shots.slice();
  next.splice(to, 0, ...next.splice(from, 1));
  return next;
}

const two = (n: number) => String(n).padStart(2, "0");
export const shotLabel = (index: number) => "Shot " + two(index + 1);

export function timecode(ms: number) {
  const minutes = Math.floor(ms / 60000);
  return (minutes >= 60 ? two(Math.floor(minutes / 60)) + ":" : "") +
    two(minutes % 60) + ":" + two(Math.floor(ms / 1000) % 60) + "." + String(ms % 1000).padStart(3, "0");
}

// Derive panel labels and the silent preview clock from the same integer offsets.
export function sequence(shots: StoryboardShot[]) {
  let duration = 0;
  const starts = shots.map(shot => {
    const start = duration;
    duration += shot.durationMs;
    return start;
  });
  function indexAt(ms: number) {
    let lo = 0, hi = starts.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (starts[mid] <= ms) lo = mid + 1;
      else hi = mid;
    }
    return Math.max(0, lo - 1);
  }
  return { starts, duration, indexAt };
}

export function frameAt(shot: StoryboardShot, elapsedMs: number) {
  return shot.endImagePath && elapsedMs * 2 >= shot.durationMs ? "end" : "start";
}
