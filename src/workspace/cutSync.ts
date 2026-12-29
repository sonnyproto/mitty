import { indexClips, type ClipIndex } from "../timelineWindow.ts";
import type { CutHistoryDirection, CutState, EpisodeInfo, GainEnvelopes, PlaybackSpan, ProjectStructure, SubtitleCue, TimelineClip } from "../types";

export interface CutCursor {
  snapshot: string;
  revision: string;
}

type Snapshot = CutState & CutCursor;
export type IndexedCut = CutState & { clipIndex: ClipIndex };
type IndexedSnapshot = IndexedCut & CutCursor;
type Splice<T> = [index: number, remove: number, insert: T[]];

interface Patch extends CutCursor {
  base: string;
  canUndo: boolean;
  canRedo: boolean;
  nativePlan?: string;
  nativeAudioOnly?: boolean;
  clipCount: number;
  clips: [index: number, clip: TimelineClip][];
  durationSec: number;
  spans: Partial<Record<TimelineClip["track"], Splice<PlaybackSpan>[]>>;
  envelopes: [id: string, points: GainEnvelopes[string] | null][];
  cues: Splice<SubtitleCue>[];
}

export type CutUpdate = Snapshot | Patch | { unchanged: string };

// Indices refer to the original array. Copy each surviving item once, even
// when a move exposes multiple spans or crosses a large number of shots.
function splice<T>(previous: T[], changes?: Splice<T>[]) {
  if (!changes?.length) return previous;
  const next: T[] = [];
  let cursor = 0;
  for (const [index, remove, insert] of changes) {
    if (!Number.isInteger(index) || !Number.isInteger(remove)
      || index < cursor || remove < 0 || index + remove > previous.length) return;
    while (cursor < index) next.push(previous[cursor++]);
    cursor += remove;
    for (const item of insert) next.push(item);
  }
  while (cursor < previous.length) next.push(previous[cursor++]);
  return next;
}

function indexed(snapshot: Snapshot): IndexedSnapshot {
  return { ...snapshot, clipIndex: indexClips(snapshot.cut.clips) };
}

function applyUpdate(saved: IndexedSnapshot | undefined, update: CutUpdate): IndexedSnapshot | undefined {
  if ("cut" in update) return indexed(update);
  if (!saved) return;
  if ("unchanged" in update) return update.unchanged === saved.snapshot ? saved : undefined;
  if (update.base !== saved.snapshot || update.clipCount !== saved.cut.clips.length) return;
  const { snapshot, revision, canUndo, canRedo, nativePlan, nativeAudioOnly, durationSec } = update;

  const clips = update.clips.length ? saved.cut.clips.slice() : saved.cut.clips;
  for (const [i, clip] of update.clips) {
    if (clips[i]?.id !== clip.id || clips[i].track !== clip.track) return;
    clips[i] = clip;
  }
  const old = saved.playback;
  const v1 = splice(old.v1, update.spans.v1);
  const a1 = splice(old.a1, update.spans.a1);
  const a2 = splice(old.a2, update.spans.a2);
  const cues = splice(saved.subtitles.cues, update.cues);
  if (!v1 || !a1 || !a2 || !cues) return;

  let envelopes = old.envelopes;
  if (update.envelopes.length) {
    // Clip IDs come from project files and can include "__proto__".
    envelopes = Object.assign(Object.create(null), old.envelopes) as GainEnvelopes;
    for (const [id, points] of update.envelopes) {
      if (points) envelopes[id] = points;
      else delete envelopes[id];
    }
    if (!Object.keys(envelopes).length) envelopes = undefined;
  }
  return {
    ...saved, snapshot, revision, canUndo, canRedo, nativePlan, nativeAudioOnly,
    clipIndex: saved.clipIndex.replace(clips, update.clips),
    cut: clips === saved.cut.clips ? saved.cut : { ...saved.cut, clips },
    subtitles: cues === saved.subtitles.cues ? saved.subtitles : { ...saved.subtitles, cues },
    playback: old.v1 === v1 && old.a1 === a1 && old.a2 === a2 && old.durationSec === durationSec
      && old.envelopes === envelopes ? old : { v1, a1, a2, durationSec, envelopes },
  };
}

// Each navigation owns one confirmed snapshot. Optimistic S1 drafts are
// displayed separately. A queued write uses the preceding acknowledgement
// even if React has not rendered it yet.
export class CutProjection {
  private saved?: IndexedSnapshot;

  async receive(
    send: (cursor?: CutCursor) => Promise<CutUpdate>,
    reload: () => Promise<CutUpdate>,
    active: () => boolean,
  ) {
    const saved = this.saved;
    const update = await send(saved && { snapshot: saved.snapshot, revision: saved.revision });
    if (!active() || this.saved !== saved) return;
    let next = applyUpdate(saved, update);
    if (!next) {
      // Never replay a write if a response cannot be applied.
      const full = await reload();
      if (!active() || this.saved !== saved) return;
      if (!("cut" in full)) throw new Error("Missing cut snapshot");
      next = indexed(full);
    }
    this.saved = next;
    return next;
  }
}

// A reorder names positions in the visible list. A shortcut immediately after
// that gesture needs the *saved* list, including any empty acts. If the save
// fails, discard its dependent shortcuts instead of undoing an older edit.
export class ActOrderQueue {
  pending?: Promise<EpisodeInfo | undefined>;

  async submit(
    episode: EpisodeInfo,
    change: string[] | CutHistoryDirection,
    save: (base: EpisodeInfo, change: string[] | CutHistoryDirection) => Promise<ProjectStructure | undefined>,
  ) {
    const previous = this.pending;
    if (previous && Array.isArray(change)) return;
    const matches = (item: EpisodeInfo) => item.id === episode.id && item.implicitRoot === episode.implicitRoot;
    const write = (async () => {
      const base = previous ? await previous : episode;
      if (!base || !matches(base)) return;
      const next = await save(base, change);
      return next?.episodes.find(matches);
    })();
    const pending = write.catch(() => undefined);
    this.pending = pending;
    try { await write; } finally {
      if (this.pending === pending) this.pending = undefined;
    }
  }
}
