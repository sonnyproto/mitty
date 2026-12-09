export type MediaKind = "video" | "image" | "audio";

export type AssetStatus = "pending" | "thumb_ready" | "ready" | "error";

export interface Asset {
  id: string;
  relPath: string;
  name: string;
  mediaKind: MediaKind;
  status: AssetStatus;
  width: number | null;
  height: number | null;
  durationMs: number | null;
  fps: number | null;
  sizeBytes: number;
  mtimeMs: number;
  thumbFile: string | null;
  proxyFile: string | null;
  audioFile: string | null;
  waveform: number[] | null;
  canvasX: number;
  canvasY: number;
  picked: boolean;
  note: string;
  srtText: string | null;
  error: string | null;
}

export interface EpisodeInfo {
  id: string;
  label: string;
  acts: string[];
  implicitRoot: boolean;
}

export interface ProjectStructure {
  characters: string[];
  environments: string[];
  episodes: EpisodeInfo[];
  hasUnsorted: boolean;
}

export interface TimelineClip {
  id: string;
  track: "v1" | "a1" | "a2";
  linkId?: string | null;
  assetId: string;
  assetRelPath: string;
  startSec: number;
  inSec: number;
  durationSec: number;
}

export interface CutTimeline {
  version: number;
  clips: TimelineClip[];
}

export interface PipelineStats {
  total: number;
  ready: number;
  thumbReady: number;
  pending: number;
  errored: number;
  rssMb: number;
  projectRoot: string | null;
  watching: boolean;
}

export interface ProjectSnapshot {
  projectRoot: string;
  structure: ProjectStructure;
  assets: Asset[];
  stats: PipelineStats;
}

export interface Camera {
  x: number;
  y: number;
  zoom: number;
}

export type ActTab = "draft" | "selects" | "generations";

export type CharacterTab = "all" | "visuals" | "voices";

export type NavSection =
  | { kind: "character"; name: string }
  | { kind: "environment"; name: string }
  | { kind: "generations" }
  | { kind: "act"; episodeId: string; act: string }
  | { kind: "cut"; episodeId: string };

export interface AgentChunkEvent {
  runId: string;
  text: string;
  isErr: boolean;
}

export interface AgentDoneEvent {
  runId: string;
  ok: boolean;
  error: string | null;
}
