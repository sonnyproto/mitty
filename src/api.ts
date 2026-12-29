import type { PoolRow, PoolPatch } from "./pool";
import type { CutCursor, CutUpdate } from "./workspace/cutSync";
import type { Edit } from "./control";
import { prepareTrim, type DragEdit, type DragPreview, type DragSnapshot } from "./clipDrag";
import { Channel, invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type {
  Asset,
  AssetTags,
  BucketKind,
  ClipOutline,
  CutHistoryDirection,
  CutNav,
  CutState,
  CutTarget,
  CutTimeline,
  EpisodeInfo,
  PipelineStats,
  ProjectSnapshot,
  MemoryIndex,
  MemoryNote,
  LocationTags,
  ProjectStructure,
  StoryboardFrame,
  StoryboardShot,
  StoryboardView,
  SubtitleCatalog,
  SubtitleExport,
  SubtitleHighlights,
  TimelineClip,
  TrashItem,
} from "./types";
import type { Shots } from "./shots";

const isWindows =
  typeof navigator !== "undefined" && navigator.userAgent.includes("Windows");

function mediaBase(bucket: "thumb" | "audio" | "video", filename: string): string {
  const encoded = encodeURIComponent(filename);
  return isWindows
    ? `http://mitty.localhost/${bucket}/${encoded}`
    : `mitty://localhost/${bucket}/${encoded}`;
}

export function thumbUrl(filename: string | null): string | null {
  return filename ? mediaBase("thumb", filename) : null;
}

export function videoSourceUrl(asset: Asset): string {
  return mediaBase("video", `${asset.id}_${asset.mtimeMs}`) + `?size=${asset.sizeBytes}`;
}

export function audioUrl(filename: string | null): string | null {
  return filename ? mediaBase("audio", filename) : null;
}

/** The sound a timeline clip plays. Pictures from V1 stay muted. */
export function clipAudioUrl(clip: TimelineClip | null, assets: ReadonlyMap<string, Asset>): string | null {
  const asset = clip && assets.get(clip.assetId);
  if (asset?.mediaKind === "video") return videoSourceUrl(asset);
  return asset?.mediaKind === "audio" ? audioUrl(asset.audioFile) : null;
}

export const api = {
  getDefaultLocation(): Promise<string> {
    return invoke("get_default_location");
  },
  createNewProject(path: string): Promise<ProjectSnapshot> {
    return invoke("create_new_project", { path });
  },
  openProject(path: string): Promise<ProjectSnapshot> {
    return invoke("open_project", { path });
  },
  closeProject(): Promise<void> {
    return invoke("close_project");
  },
  assetFilePath(id: string): Promise<string> {
    return invoke("asset_file_path", { id });
  },
  waveformLevels({ id, mtimeMs, sizeBytes }: Asset): Promise<ArrayBuffer> {
    return invoke("waveform_levels", { id, mtimeMs, sizeBytes });
  },
  assetShots({ id, mtimeMs, sizeBytes }: Asset): Promise<Shots> {
    return invoke("asset_shots", { id, mtimeMs, sizeBytes });
  },
  revealAsset(id: string): Promise<void> {
    return invoke("reveal_asset", { id });
  },
  openAssetWith(id: string): Promise<void> {
    return invoke("open_asset_with", { id });
  },
  updateAssetPosition(id: string, x: number, y: number): Promise<void> {
    return invoke("update_asset_position", { id, x, y });
  },
  toggleAssetPick(id: string, picked: boolean): Promise<Asset> {
    return invoke("toggle_asset_pick", { id, picked });
  },
  setReferenceRejected(id: string, rejected: boolean): Promise<Asset> {
    return invoke("set_reference_rejected", { id, rejected });
  },
  setAssetTags(id: string, tags: AssetTags, expectedTags: AssetTags): Promise<Asset> {
    return invoke("set_asset_tags", { id, tags, expectedTags });
  },
  rebuildIndex(): Promise<ProjectSnapshot> {
    return invoke("rebuild_index");
  },
  refreshProject(projectRoot: string): Promise<ProjectSnapshot> {
    return invoke("refresh_project", { projectRoot });
  },
  locationTags(projectRoot: string, change?: { name: string; episodes: string[]; previous: string[] }): Promise<LocationTags> {
    return invoke("location_tags", { projectRoot, change: change ?? null });
  },
  trashItem(projectRoot: string, target: TrashItem): Promise<ProjectSnapshot | null> {
    return invoke("trash_item", { projectRoot, target });
  },
  getStats(): Promise<PipelineStats> {
    return invoke("get_stats");
  },
  orderActs(projectRoot: string, episode: EpisodeInfo, change: string[] | CutHistoryDirection): Promise<ProjectStructure> {
    return invoke("order_acts", { projectRoot, episode, change });
  },
  clipOutline(projectRoot: string, episode: EpisodeInfo): Promise<ClipOutline> {
    return invoke("clip_outline", { projectRoot, episode });
  },
  groupClips(projectRoot: string, episode: EpisodeInfo, names: string[]): Promise<{ clip: string; structure: ProjectStructure }> {
    return invoke("group_clips", { projectRoot, episode, names });
  },
  ungroupClip(projectRoot: string, episode: EpisodeInfo, name: string): Promise<{ children: string[]; removed: boolean; structure: ProjectStructure }> {
    return invoke("ungroup_clip", { projectRoot, episode, name });
  },
  getCut(episodeId: string, implicitRoot: boolean, { scope, act }: CutTarget, cursor?: CutCursor): Promise<CutUpdate> {
    return invoke("get_cut", { episodeId, implicitRoot, scope, act: act ?? null, base: cursor?.snapshot });
  },
  /** Read a clip for the source player without replacing the open timeline. */
  previewCut(episodeId: string, implicitRoot: boolean, act: string): Promise<CutState> {
    return invoke("preview_cut", { episodeId, implicitRoot, act });
  },
  async previewClipDrag(snapshot: DragSnapshot, edit: DragEdit, target: CutNav): Promise<DragPreview> {
    const ready = prepareTrim(snapshot, edit, () => invoke("resolve_trim_durations", {
      episodeId: target.episodeId, scope: target.scope, act: target.act ?? null, edit,
    }));
    if (ready) await ready;
    const { clips, durationsMs } = snapshot;
    return invoke("preview_clip_drag", { clips, durationsMs, edit });
  },
  editCut(episodeId: string, edit: Edit, { scope, act }: CutTarget, cursor?: CutCursor): Promise<CutUpdate> {
    return invoke("edit_cut", { episodeId, edit, scope, act: act ?? null, base: cursor?.snapshot, expect: cursor?.revision });
  },
  stepCutHistory(episodeId: string, direction: CutHistoryDirection, { scope, act }: CutTarget, cursor?: CutCursor): Promise<CutUpdate> {
    return invoke("step_cut_history", { episodeId, scope, act: act ?? null, direction, base: cursor?.snapshot, expect: cursor?.revision });
  },
  saveCut(
    episodeId: string,
    implicitRoot: boolean,
    cut: CutTimeline
  ): Promise<void> {
    return invoke("save_cut", { episodeId, implicitRoot, cut });
  },
  layerImage(relPath: string): Promise<string> {
    return invoke("layer_image", { relPath });
  },
  subtitleCatalog(): Promise<SubtitleCatalog> {
    return invoke("subtitle_catalog");
  },
  subtitleHighlights(text: string): Promise<SubtitleHighlights> {
    return invoke("subtitle_highlights", { text });
  },
  exportCut(
    episodeId: string,
    implicitRoot: boolean,
    outputPath: string,
    { scope, act }: CutTarget,
    subtitles: SubtitleExport
  ): Promise<string> {
    return invoke("export_cut", { episodeId, implicitRoot, outputPath, scope, act: act ?? null, subtitles });
  },
  poolList(episodeId: string): Promise<PoolRow[]> {
    return invoke("pool_list", { episodeId });
  },
  poolEdit(episodeId: string, assetId: string, patch: PoolPatch): Promise<PoolRow[]> {
    return invoke("pool_edit", { episodeId, assetId, patch });
  },
  onPoolChanged(cb: (episodeId: string) => void): Promise<UnlistenFn> {
    return listen<string>("mitty:pool-changed", e => cb(e.payload));
  },
  archiveAssetToPool(id: string, episodeId: string, implicitRoot: boolean): Promise<ProjectSnapshot> {
    return invoke("archive_asset_to_pool", { id, episodeId, implicitRoot });
  },
  archiveAssetToAct(
    id: string,
    episodeId: string,
    implicitRoot: boolean,
    act: string
  ): Promise<ProjectSnapshot> {
    return invoke("archive_asset_to_act", {
      id,
      episodeId,
      implicitRoot,
      act,
    });
  },
  listMemory(projectRoot: string): Promise<MemoryIndex> {
    return invoke("project_memory", { projectRoot, request: { op: "list" } });
  },
  memoryNote(projectRoot: string, path: string, text?: string, expect?: string): Promise<MemoryNote> {
    const request = text === undefined ? { op: "get", path } : { op: "set", path, text, expect };
    return invoke("project_memory", { projectRoot, request });
  },
  createMemory(projectRoot: string, path: string, folder: boolean): Promise<MemoryIndex | MemoryNote> {
    return invoke("project_memory", { projectRoot, request: { op: folder ? "mkdir" : "create", path } });
  },
  importMemory(projectRoot: string, files: string[], into: string): Promise<MemoryIndex> {
    return invoke("project_memory", { projectRoot, request: { op: "import", files, into: into || "." } });
  },
  revealMemory(projectRoot: string, path: string): Promise<void> {
    return invoke("project_memory", { projectRoot, request: { op: "reveal", path: path || "." } });
  },
  renameMemory(projectRoot: string, oldPath: string, newPath: string): Promise<MemoryIndex> {
    return invoke("project_memory", { projectRoot, request: { op: "rename", old: oldPath, new: newPath } });
  },
  getStoryboard(episodeId: string, actId: string): Promise<StoryboardView> {
    return invoke("get_storyboard", { episodeId, actId });
  },
  saveStoryboard(episodeId: string, actId: string, revision: string, shots: StoryboardShot[], historyRestore = false): Promise<StoryboardView> {
    return invoke("save_storyboard", { episodeId, actId, revision, shots, historyRestore });
  },
  prepareStoryboardReference(episodeId: string, actId: string, shotId: string, frame: StoryboardFrame, revision: string): Promise<string> {
    return invoke("prepare_storyboard_reference", { episodeId, actId, shotId, frame, revision });
  },
  getActDraft(
    episodeId: string,
    implicitRoot: boolean,
    act: string
  ): Promise<string> {
    return invoke("get_act_draft", { episodeId, implicitRoot, act });
  },
  saveActDraft(
    episodeId: string,
    implicitRoot: boolean,
    act: string,
    content: string
  ): Promise<void> {
    return invoke("save_act_draft", { episodeId, implicitRoot, act, content });
  },
  saveAssetSrt(id: string, srtContent: string, auto = false, expected?: string): Promise<Asset> {
    return invoke("save_asset_srt", { id, srtContent, auto, expected });
  },
  importMediaFiles(
    targetRelDir: string,
    sourcePaths: string[]
  ): Promise<number> {
    return invoke("import_media_files", { targetRelDir, sourcePaths });
  },
  createBucket(
    kind: BucketKind,
    name: string,
    episodeId?: string,
    implicitRoot?: boolean
  ): Promise<ProjectStructure> {
    return invoke("create_bucket", {
      kind,
      name,
      episodeId: episodeId ?? null,
      implicitRoot: implicitRoot ?? null,
    });
  },
  renameBucket(
    kind: BucketKind,
    oldName: string,
    newName: string,
    episodeId?: string,
    implicitRoot?: boolean
  ): Promise<ProjectSnapshot> {
    return invoke("rename_bucket", {
      kind,
      oldName,
      newName,
      episodeId: episodeId ?? null,
      implicitRoot: implicitRoot ?? null,
    });
  },
  ptySpawn(projectRoot: string, cols: number, rows: number, receive: (frame: ArrayBuffer) => void): Promise<string> {
    return invoke("pty_spawn", { projectRoot, cols, rows, output: new Channel<ArrayBuffer>(receive) });
  },
  ptyWrite(sessionId: string, data: string): Promise<void> {
    return invoke("pty_write", { sessionId, data });
  },
  ptyResize(sessionId: string, cols: number, rows: number): Promise<void> {
    return invoke("pty_resize", { sessionId, cols, rows });
  },
  ptyKill(sessionId: string): Promise<void> {
    return invoke("pty_kill", { sessionId });
  },
  onAssetUpdated(cb: (asset: Asset) => void): Promise<UnlistenFn> {
    return listen<Asset>("mitty:asset-updated", (e) => cb(e.payload));
  },
  onAssetRemoved(cb: (id: string) => void): Promise<UnlistenFn> {
    return listen<string>("mitty:asset-removed", (e) => cb(e.payload));
  },
  onBoardReloaded(cb: (assets: Asset[]) => void): Promise<UnlistenFn> {
    return listen<Asset[]>("mitty:board-reloaded", (e) => cb(e.payload));
  },
  onStructureUpdated(cb: (s: ProjectStructure) => void): Promise<UnlistenFn> {
    return listen<ProjectStructure>("mitty:structure-updated", (e) =>
      cb(e.payload)
    );
  },
  onCutChanged(cb: () => void): Promise<UnlistenFn> {
    return listen("mitty:cut-changed", () => cb());
  },
  onMemoryChanged(cb: (root: string) => void): Promise<UnlistenFn> {
    return listen<string>("mitty:memory-changed", e => cb(e.payload));
  },
  onStoryboardChanged(cb: (root: string) => void): Promise<UnlistenFn> {
    return listen<string>("mitty:storyboard-changed", e => cb(e.payload));
  },
  onDraftChanged(cb: () => void): Promise<UnlistenFn> {
    return listen("mitty:draft-changed", () => cb());
  },
  onStats(cb: (stats: PipelineStats) => void): Promise<UnlistenFn> {
    return listen<PipelineStats>("mitty:stats", (e) => cb(e.payload));
  },
};

export function formatDuration(ms: number | null): string {
  if (ms === null || ms <= 0) return "";
  const totalSec = ms / 1000;
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  if (mins > 0) {
    return `${String(mins).padStart(2, "0")}:${secs.toFixed(1).padStart(4, "0")}`;
  }
  return `${secs.toFixed(1)}s`;
}

export function formatTimecode(sec: number): string {
  const s = Math.max(0, sec);
  const mins = Math.floor(s / 60);
  const rem = s - mins * 60;
  return `${String(mins).padStart(2, "0")}:${rem.toFixed(2).padStart(5, "0")}`;
}
