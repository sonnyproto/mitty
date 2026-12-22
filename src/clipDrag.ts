import type { Edit } from "./control";
import type { Asset, CutTimeline, TimelineClip } from "./types";

export type DragEdit = Extract<Edit, { op: "move" | "trim" }>;
export interface DragSnapshot {
  clips: TimelineClip[];
  durationsMs: Record<string, number>;
}

// Capture candidates once. Rust decides which linked clips actually change.
// Keep compositions, extension fields, waveforms and the rest of the cut off IPC.
export function dragSnapshot(cut: CutTimeline, selected: TimelineClip, assets: ReadonlyMap<string, Asset>): DragSnapshot {
  const clips = cut.clips
    .filter(c => c.id === selected.id || (selected.linkId != null && c.linkId === selected.linkId))
    .map(({ id, linkId, track, assetId, assetRelPath, startSec, inSec, durationSec, fadeInSec, fadeOutSec }) =>
      ({ id, linkId, track, assetId, assetRelPath, startSec, inSec, durationSec, fadeInSec, fadeOutSec }));
  const durationsMs: Record<string, number> = Object.create(null);
  for (const { assetId } of clips) {
    const duration = assets.get(assetId)?.durationMs;
    if (duration != null) durationsMs[assetId] = duration;
  }
  return { clips, durationsMs };
}

function withTimings(cut: CutTimeline, updates: TimelineClip[]): CutTimeline {
  const byId = new Map(updates.map(c => [c.id, c]));
  const clips = cut.clips.map(c => {
    const update = byId.get(c.id);
    if (!update) return c;
    // Rust omits zero fades. Explicitly clear a fade trimmed to zero.
    const { startSec, inSec, durationSec, fadeInSec, fadeOutSec } = update;
    return { ...c, startSec, inSec, durationSec, fadeInSec, fadeOutSec };
  });
  return { ...cut, clips };
}

// At most one request in flight and one pending pointer position. Pointer-up
// commits independently, without waiting for or trusting a preview response.
export function clipDragPreview(
  cut: CutTimeline,
  request: (edit: DragEdit) => Promise<TimelineClip[]>,
  render: (cut: CutTimeline) => void,
) {
  let pending: DragEdit | null = null;
  let frame: number | null = null;
  let busy = false;
  let closed = false;

  function schedule() {
    if (!closed && pending && !busy && frame === null) frame = requestAnimationFrame(run);
  }

  async function run() {
    frame = null;
    if (closed || !pending) return;
    const edit = pending;
    pending = null;
    busy = true;
    try {
      const updates = await request(edit);
      // Only one reply can arrive at a time. Draw it even if the pointer has
      // moved again so a slow IPC round trip cannot starve a continuous drag.
      if (!closed) render(withTimings(cut, updates));
    } catch (error) {
      if (!closed && !pending) {
        console.warn("Clip preview failed", error);
        render(cut);
      }
    } finally {
      busy = false;
      schedule();
    }
  }

  return {
    update(edit: DragEdit) {
      pending = edit;
      schedule();
    },
    close() {
      closed = true;
      pending = null;
      if (frame !== null) cancelAnimationFrame(frame);
    },
  };
}
