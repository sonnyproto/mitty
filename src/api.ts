import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type {
  Asset,
  CutTimeline,
  PipelineStats,
  ProjectSnapshot,
  ProjectStructure,
} from "./types";

const isWindows =
  typeof navigator !== "undefined" && navigator.userAgent.includes("Windows");

function mediaBase(bucket: "thumb" | "proxy" | "audio", filename: string): string {
  const encoded = encodeURIComponent(filename);
  return isWindows
    ? `http://mitty.localhost/${bucket}/${encoded}`
    : `mitty://localhost/${bucket}/${encoded}`;
}

export function thumbUrl(filename: string | null): string | null {
  return filename ? mediaBase("thumb", filename) : null;
}

export function proxyUrl(filename: string | null): string | null {
  return filename ? mediaBase("proxy", filename) : null;
}

export function audioUrl(filename: string | null): string | null {
  return filename ? mediaBase("audio", filename) : null;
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
  updateAssetPosition(id: string, x: number, y: number): Promise<void> {
    return invoke("update_asset_position", { id, x, y });
  },
  toggleAssetPick(id: string, picked: boolean): Promise<Asset> {
    return invoke("toggle_asset_pick", { id, picked });
  },
  rebuildIndex(): Promise<ProjectSnapshot> {
    return invoke("rebuild_index");
  },
  getStats(): Promise<PipelineStats> {
    return invoke("get_stats");
  },
  getCut(episodeId: string, implicitRoot: boolean): Promise<CutTimeline> {
    return invoke("get_cut", { episodeId, implicitRoot });
  },
  saveCut(
    episodeId: string,
    implicitRoot: boolean,
    cut: CutTimeline
  ): Promise<void> {
    return invoke("save_cut", { episodeId, implicitRoot, cut });
  },
  exportCut(
    episodeId: string,
    implicitRoot: boolean,
    outputPath: string
  ): Promise<string> {
    return invoke("export_cut", { episodeId, implicitRoot, outputPath });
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
  saveAssetSrt(id: string, srtContent: string): Promise<Asset> {
    return invoke("save_asset_srt", { id, srtContent });
  },
  importMediaFiles(
    targetRelDir: string,
    sourcePaths: string[]
  ): Promise<number> {
    return invoke("import_media_files", { targetRelDir, sourcePaths });
  },
  createBucket(
    kind: "character" | "environment" | "act" | "episode",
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
    kind: "character" | "environment" | "act" | "episode",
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
  ptySpawn(cols: number, rows: number): Promise<void> {
    return invoke("pty_spawn", { cols, rows });
  },
  ptyWrite(data: string): Promise<void> {
    return invoke("pty_write", { data });
  },
  ptyResize(cols: number, rows: number): Promise<void> {
    return invoke("pty_resize", { cols, rows });
  },
  ptyKill(): Promise<void> {
    return invoke("pty_kill");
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
  onDraftChanged(cb: () => void): Promise<UnlistenFn> {
    return listen("mitty:draft-changed", () => cb());
  },
  onStats(cb: (stats: PipelineStats) => void): Promise<UnlistenFn> {
    return listen<PipelineStats>("mitty:stats", (e) => cb(e.payload));
  },
  onPtyData(cb: (bytes: number[]) => void): Promise<UnlistenFn> {
    return listen<number[]>("mitty:pty-data", (e) => cb(e.payload));
  },
  onPtyExit(cb: () => void): Promise<UnlistenFn> {
    return listen("mitty:pty-exit", () => cb());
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
