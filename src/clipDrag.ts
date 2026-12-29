import type { Edit } from "./control";
import type { Asset, CutTimeline, GainEnvelopes, TimelineClip } from "./types";

export type DragEdit = Extract<Edit, { op: "move" | "trim" }>;
export interface DragPreview {
  clips: TimelineClip[];
  envelopes: GainEnvelopes;
}

export interface DragSnapshot {
  clips: TimelineClip[];
  durationsMs: Record<string, number>;
  unresolved: Set<string>;
  resolving?: Promise<void>;
}

// Capture candidates once: the dragged clips, and for a trim the clips beside
// them that stop it or give way. Rust decides which of them actually change.
// Keep compositions, extension fields, waveforms and the rest of the cut off IPC.
export function dragSnapshot(candidates: readonly TimelineClip[], dragged: ReadonlySet<string>, assets: ReadonlyMap<string, Asset>): DragSnapshot {
  const clips = candidates
    .map(({ id, linkId, track, assetId, assetRelPath, startSec, inSec, durationSec, fadeInSec, fadeOutSec }) =>
      ({ id, linkId, track, assetId, assetRelPath, startSec, inSec, durationSec, fadeInSec, fadeOutSec }));
  const durationsMs: Record<string, number> = Object.create(null);
  const unresolved = new Set<string>();
  for (const { id, assetId } of clips) {
    if (!dragged.has(id)) continue;
    const asset = assets.get(assetId);
    if (!asset || asset.mediaKind === "image") continue;
    if (asset.durationMs && asset.durationMs > 0) durationsMs[assetId] = asset.durationMs;
    else unresolved.add(id);
  }
  return { clips, durationsMs, unresolved };
}

// Alt is captured on pointer-down. Resolve only the first real right-edge drag
// that needs source limits, and share the result for the rest of that gesture.
export function prepareTrim(
  snapshot: DragSnapshot,
  edit: DragEdit,
  resolve: () => Promise<Record<string, number>>,
): Promise<void> | undefined {
  if (edit.op !== "trim" || edit.edge !== "right" || !snapshot.unresolved.size ||
      (edit.solo && !snapshot.unresolved.has(edit.clip))) return;
  return snapshot.resolving ??= resolve().then(durations => {
    for (const { id, assetId } of snapshot.clips) {
      if (edit.solo && id !== edit.clip) continue;
      if (snapshot.unresolved.has(id) && !(durations[assetId] > 0)) {
        throw new Error("Trim source changed during the drag");
      }
    }
    Object.assign(snapshot.durationsMs, durations);
    snapshot.unresolved.clear();
  });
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
  request: (edit: DragEdit) => Promise<DragPreview>,
  render: (cut: CutTimeline, envelopes?: GainEnvelopes) => void,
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
      if (!closed) render(withTimings(cut, updates.clips), updates.envelopes);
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
