import type { PoolRow, PoolPatch } from "./pool";
import type { CutCursor, CutUpdate } from "./workspace/cutSync";
import type { Edit } from "./control";
import { prepareTrim, type DragEdit, type DragPreview, type DragSnapshot } from "./clipDrag";
import { Channel, invoke } from "@tauri-apps/api/core";
import { projectEvents, type ProjectEvent } from "./projectEvents";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type {
  Asset,
  AssetTags,
  BucketKind,
  ClipOutline,
  ClipMove,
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
  SubtitlePreset,
  SubtitleVersion,
  SubtitleExport,
  SubtitleHighlights,
  TrashItem,
} from "./types";
import type { Shots } from "./shots";

export const homeApi = {
  getDefaultLocation(): Promise<string> {
    return invoke("get_default_location");
  },
  createNewProject(path: string): Promise<ProjectSnapshot> {
    return invoke<ProjectSnapshot>("create_new_project", { path });
  },
  canonicalProjectRoot(path: string): Promise<string> {
    return invoke("canonical_project_root", { path });
  },
  openProject(path: string): Promise<ProjectSnapshot> {
    return invoke<ProjectSnapshot>("open_project", { path });
  },
  prepareWhisper(download: boolean): Promise<string | null> {
    return invoke("prepare_whisper", { download });
  },
  subtitleCatalog(): Promise<SubtitleCatalog> {
    return invoke("subtitle_catalog");
  },
};

const subscribe = projectEvents((name, dispatch) =>
  listen<ProjectEvent<unknown>>(name, ({ payload }) => dispatch(payload)));

export function projectApi(root: string) {
  function invokeProject<T>(name: string, args: Record<string, unknown> = {}): Promise<T> {
    if (args.projectRoot !== undefined && args.projectRoot !== root) return Promise.reject(new Error("Project changed"));
    return invoke(name, { ...args, projectRoot: root });
  }
  function listenProject<T>(name: string, receive: (value: T) => void): Promise<UnlistenFn> {
    return subscribe(root, name, receive);
  }

  return {
    invokeProject,
    listenProject,
    projectActivity(): Promise<{ programs: string[]; exports: number }> {
      return invokeProject("project_activity");
    },
    closeProject(): Promise<void> {
      return invokeProject<void>("close_project");
    },
    assetFilePath(id: string): Promise<string> {
      return invokeProject("asset_file_path", { id });
    },
    waveformLevels({ id, mtimeMs, sizeBytes }: Asset): Promise<ArrayBuffer> {
      return invokeProject("waveform_levels", { id, mtimeMs, sizeBytes });
    },
    assetShots({ id, mtimeMs, sizeBytes }: Asset): Promise<Shots> {
      return invokeProject("asset_shots", { id, mtimeMs, sizeBytes });
    },
    revealAsset(id: string): Promise<void> {
      return invokeProject("reveal_asset", { id });
    },
    openAssetWith(id: string): Promise<void> {
      return invokeProject("open_asset_with", { id });
    },
    updateAssetPosition(id: string, x: number, y: number): Promise<void> {
      return invokeProject("update_asset_position", { id, x, y });
    },
    toggleAssetPick(id: string, picked: boolean): Promise<Asset> {
      return invokeProject("toggle_asset_pick", { id, picked });
    },
    setReferenceRejected(id: string, rejected: boolean): Promise<Asset> {
      return invokeProject("set_reference_rejected", { id, rejected });
    },
    setAssetTags(id: string, tags: AssetTags, expectedTags: AssetTags): Promise<Asset> {
      return invokeProject("set_asset_tags", { id, tags, expectedTags });
    },
    rebuildIndex(): Promise<ProjectSnapshot> {
      return invokeProject("rebuild_index");
    },
    refreshProject(projectRoot: string): Promise<ProjectSnapshot> {
      return invokeProject("refresh_project", { projectRoot });
    },
    locationTags(projectRoot: string, change?: { name: string; episodes: string[]; previous: string[] }): Promise<LocationTags> {
      return invokeProject("location_tags", { projectRoot, change: change ?? null });
    },
    trashItem(projectRoot: string, target: TrashItem): Promise<ProjectSnapshot | null> {
      return invokeProject("trash_item", { projectRoot, target });
    },
    getStats(): Promise<PipelineStats> {
      return invokeProject("get_stats");
    },
    orderActs(projectRoot: string, episode: EpisodeInfo, change: string[] | CutHistoryDirection): Promise<ProjectStructure> {
      return invokeProject("order_acts", { projectRoot, episode, change });
    },
    clipOutline(projectRoot: string, episode: EpisodeInfo): Promise<ClipOutline> {
      return invokeProject("clip_outline", { projectRoot, episode });
    },
    setClipArchived(episode: EpisodeInfo, name: string, archived: boolean): Promise<void> {
      return invokeProject("set_clip_archived", { episode, name, archived });
    },
    moveClip(episode: EpisodeInfo, move: ClipMove): Promise<{ group: string | null; structure: ProjectStructure }> {
      return invokeProject("move_clip", { episode, ...move });
    },
    groupClips(projectRoot: string, episode: EpisodeInfo, names: string[]): Promise<{ clip: string; structure: ProjectStructure }> {
      return invokeProject("group_clips", { projectRoot, episode, names });
    },
    ungroupClip(projectRoot: string, episode: EpisodeInfo, name: string): Promise<{ children: string[]; removed: boolean; structure: ProjectStructure }> {
      return invokeProject("ungroup_clip", { projectRoot, episode, name });
    },
    getCut(episodeId: string, implicitRoot: boolean, { scope, act }: CutTarget, cursor?: CutCursor): Promise<CutUpdate> {
      return invokeProject("get_cut", { episodeId, implicitRoot, scope, act: act ?? null, base: cursor?.snapshot });
    },
    /** Read a clip for the source player without replacing the open timeline. */
    previewCut(episodeId: string, implicitRoot: boolean, act: string): Promise<CutState> {
      return invokeProject("preview_cut", { episodeId, implicitRoot, act });
    },
    async previewClipDrag(snapshot: DragSnapshot, edit: DragEdit, target: CutNav): Promise<DragPreview> {
      const ready = prepareTrim(snapshot, edit, () => invokeProject("resolve_trim_durations", {
        episodeId: target.episodeId, scope: target.scope, act: target.act ?? null, edit,
      }));
      if (ready) await ready;
      const { clips, durationsMs } = snapshot;
      return invoke("preview_clip_drag", { clips, durationsMs, edit });
    },
    editCut(episodeId: string, edit: Edit, { scope, act }: CutTarget, cursor?: CutCursor): Promise<CutUpdate> {
      return invokeProject("edit_cut", { episodeId, edit, scope, act: act ?? null, base: cursor?.snapshot, expect: cursor?.revision });
    },
    stepCutHistory(episodeId: string, direction: CutHistoryDirection, { scope, act }: CutTarget, cursor?: CutCursor): Promise<CutUpdate> {
      return invokeProject("step_cut_history", { episodeId, scope, act: act ?? null, direction, base: cursor?.snapshot, expect: cursor?.revision });
    },
    saveCut(
      episodeId: string,
      implicitRoot: boolean,
      cut: CutTimeline
    ): Promise<void> {
      return invokeProject("save_cut", { episodeId, implicitRoot, cut });
    },
    layerImage(relPath: string): Promise<string> {
      return invokeProject("layer_image", { relPath });
    },
    subtitleHighlights(text: string): Promise<SubtitleHighlights> {
      return invoke("subtitle_highlights", { text });
    },
    subtitlePresets(): Promise<{ revision: string; presets: SubtitlePreset[] }> {
      return invokeProject("subtitle_presets");
    },
    saveSubtitlePresets(presets: SubtitlePreset[], expect: string): Promise<{ revision: string; presets: SubtitlePreset[] }> {
      return invokeProject("save_subtitle_presets", { presets, expect });
    },
    exportSubtitleVersions(episodeId: string, implicitRoot: boolean, outputPath: string,
      { scope, act }: CutTarget, versions: SubtitleVersion[]): Promise<string[]> {
      return invokeProject("export_subtitle_versions", { episodeId, implicitRoot, outputPath, scope, act: act ?? null, versions });
    },
    exportCut(
      episodeId: string,
      implicitRoot: boolean,
      outputPath: string,
      { scope, act }: CutTarget,
      subtitles: SubtitleExport
    ): Promise<string> {
      return invokeProject("export_cut", { episodeId, implicitRoot, outputPath, scope, act: act ?? null, subtitles });
    },
    poolList(episodeId: string): Promise<PoolRow[]> {
      return invokeProject("pool_list", { episodeId });
    },
    poolEdit(episodeId: string, assetId: string, patch: PoolPatch): Promise<PoolRow[]> {
      return invokeProject("pool_edit", { episodeId, assetId, patch });
    },
    onPoolChanged(cb: (episodeId: string) => void): Promise<UnlistenFn> {
      return listenProject<string>("mitty:pool-changed", cb);
    },
    archiveAssetToPool(id: string, episodeId: string, implicitRoot: boolean): Promise<ProjectSnapshot> {
      return invokeProject("archive_asset_to_pool", { id, episodeId, implicitRoot });
    },
    archiveAssetToAct(
      id: string,
      episodeId: string,
      implicitRoot: boolean,
      act: string
    ): Promise<ProjectSnapshot> {
      return invokeProject("archive_asset_to_act", {
        id,
        episodeId,
        implicitRoot,
        act,
      });
    },
    listMemory(projectRoot: string): Promise<MemoryIndex> {
      return invokeProject("project_memory", { projectRoot, request: { op: "list" } });
    },
    memoryNote(projectRoot: string, path: string, text?: string, expect?: string): Promise<MemoryNote> {
      const request = text === undefined ? { op: "get", path } : { op: "set", path, text, expect };
      return invokeProject("project_memory", { projectRoot, request });
    },
    createMemory(projectRoot: string, path: string, folder: boolean): Promise<MemoryIndex | MemoryNote> {
      return invokeProject("project_memory", { projectRoot, request: { op: folder ? "mkdir" : "create", path } });
    },
    importMemory(projectRoot: string, files: string[], into: string): Promise<MemoryIndex> {
      return invokeProject("project_memory", { projectRoot, request: { op: "import", files, into: into || "." } });
    },
    revealMemory(projectRoot: string, path: string): Promise<void> {
      return invokeProject("project_memory", { projectRoot, request: { op: "reveal", path: path || "." } });
    },
    renameMemory(projectRoot: string, oldPath: string, newPath: string): Promise<MemoryIndex> {
      return invokeProject("project_memory", { projectRoot, request: { op: "rename", old: oldPath, new: newPath } });
    },
    getStoryboard(episodeId: string, actId: string): Promise<StoryboardView> {
      return invokeProject("get_storyboard", { episodeId, actId });
    },
    saveStoryboard(episodeId: string, actId: string, revision: string, shots: StoryboardShot[], historyRestore = false): Promise<StoryboardView> {
      return invokeProject("save_storyboard", { episodeId, actId, revision, shots, historyRestore });
    },
    prepareStoryboardReference(episodeId: string, actId: string, shotId: string, frame: StoryboardFrame, revision: string): Promise<string> {
      return invokeProject("prepare_storyboard_reference", { episodeId, actId, shotId, frame, revision });
    },
    getActDraft(
      episodeId: string,
      implicitRoot: boolean,
      act: string
    ): Promise<string> {
      return invokeProject("get_act_draft", { episodeId, implicitRoot, act });
    },
    saveActDraft(
      episodeId: string,
      implicitRoot: boolean,
      act: string,
      content: string
    ): Promise<void> {
      return invokeProject("save_act_draft", { episodeId, implicitRoot, act, content });
    },
    saveAssetSrt(id: string, srtContent: string, auto = false, expected?: string): Promise<Asset> {
      return invokeProject("save_asset_srt", { id, srtContent, auto, expected });
    },
    importMediaFiles(
      targetRelDir: string,
      sourcePaths: string[]
    ): Promise<number> {
      return invokeProject("import_media_files", { targetRelDir, sourcePaths });
    },
    createBucket(
      kind: BucketKind,
      name: string,
      episodeId?: string,
      implicitRoot?: boolean
    ): Promise<ProjectStructure> {
      return invokeProject("create_bucket", {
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
      return invokeProject("rename_bucket", {
        kind,
        oldName,
        newName,
        episodeId: episodeId ?? null,
        implicitRoot: implicitRoot ?? null,
      });
    },
    ptySpawn(projectRoot: string, cols: number, rows: number, receive: (frame: ArrayBuffer) => void): Promise<string> {
      return invokeProject("pty_spawn", { projectRoot, cols, rows, output: new Channel<ArrayBuffer>(receive) });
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
      return listenProject<Asset>("mitty:asset-updated", cb);
    },
    onAssetRemoved(cb: (id: string) => void): Promise<UnlistenFn> {
      return listenProject<string>("mitty:asset-removed", cb);
    },
    onBoardReloaded(cb: (assets: Asset[]) => void): Promise<UnlistenFn> {
      return listenProject<Asset[]>("mitty:board-reloaded", cb);
    },
    onStructureUpdated(cb: (s: ProjectStructure) => void): Promise<UnlistenFn> {
      return listenProject<ProjectStructure>("mitty:structure-updated", cb);
    },
    onCutChanged(cb: () => void): Promise<UnlistenFn> {
      return listenProject("mitty:cut-changed", cb);
    },
    onMemoryChanged(cb: (root: string) => void): Promise<UnlistenFn> {
      return listenProject<string>("mitty:memory-changed", cb);
    },
    onStoryboardChanged(cb: (root: string) => void): Promise<UnlistenFn> {
      return listenProject<string>("mitty:storyboard-changed", cb);
    },
    onDraftChanged(cb: () => void): Promise<UnlistenFn> {
      return listenProject("mitty:draft-changed", cb);
    },
    onStats(cb: (stats: PipelineStats) => void): Promise<UnlistenFn> {
      return listenProject<PipelineStats>("mitty:stats", cb);
    },
  };
}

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
