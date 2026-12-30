export type MediaKind = "video" | "image" | "audio";

export type AssetStatus = "pending" | "thumb_ready" | "ready" | "error";

export type AssetTags = Record<string, string>;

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
  audioFile: string | null;
  waveform: number[] | null;
  canvasX: number;
  canvasY: number;
  picked: boolean;
  referenceRejected: boolean;
  tags: AssetTags;
  note: string;
  srtText: string | null;
  error: string | null;
}

export interface MemoryEntry {
  kind: "folder" | "note" | "file";
  path: string;
  legacy?: boolean;
}

export interface MemoryIndex {
  root: "memory";
  entries: MemoryEntry[];
  unlinked: string[];
}

export interface MemoryNote {
  legacy: boolean;
  path: string;
  source?: string;
  content: string;
  exists: boolean;
  revision: string;
  unlinked: string[];
}

export type StoryboardFrame = "start" | "end";
export type InkPoint = [number, number];

export interface StoryboardMark {
  frame: StoryboardFrame;
  tool: "pen" | "arrow";
  color: string;
  width?: number;
  points: InkPoint[];
}

export interface StoryboardShot {
  id: string;
  title: string;
  imagePath: string | null;
  endImagePath?: string | null;
  canvasX?: number;
  canvasY?: number;
  dialogue?: string;
  scene?: string;
  marks?: StoryboardMark[];
  durationMs: number;
  camera: string;
  action: string;
  sound: string;
  notes: string;
}

export interface StoryboardView {
  revision: string;
  shots: StoryboardShot[];
}

export interface EpisodeInfo {
  id: string;
  label: string;
  acts: string[];
  implicitRoot: boolean;
}

export interface ProjectStructure {
  characters: string[];
  locations: string[];
  props: string[];
  episodes: EpisodeInfo[];
  hasUnsorted: boolean;
}

export interface LocationTags {
  assignments: Record<string, string[]>;
  errors: Record<string, string>;
}

/** Frame-relative center and uniform fit, in percent. Larger z is in front. */
export interface Placement {
  x?: number;
  y?: number;
  scale?: number;
  z?: number;
}

export interface ShotLayer {
  id: string;
  assetId: string;
  assetRelPath: string;
  anchorSec: number;
  layout: Placement;
}

export interface Composition {
  base?: Placement;
  layers?: ShotLayer[];
  overrides?: Record<string, Placement>;
}

export interface ResolvedLayer extends Required<Placement> {
  id: string;
  assetId: string;
  anchorSec: number;
  manual?: Placement;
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
  fadeInSec?: number;
  fadeOutSec?: number;
  /** Decibels from the original level. Sound clips only. */
  volumeDb?: number;
  muted?: boolean;
  /** A nested clip that follows the end of its source. */
  toEnd?: boolean;
  composition?: Composition;
}

export interface ActSection {
  act: string;
  index: number;
  clipCount: number;
  cueCount: number;
  firstVideoId?: string;
  startSec: number;
  durationSec: number;
}

/** One clip's timeline summary and sidebar visibility. */
export interface ClipRow {
  name: string;
  durationSec: number;
  clipCount: number;
  children: string[];
  topLevel: boolean;
  archived?: boolean;
  hasStoryboard?: boolean;
  reorderable?: boolean;
  firstVideoId?: string;
  problem?: string;
}

export interface ClipMove {
  name: string;
  parent: string | null;
  target: string;
  targetParent: string | null;
  placement: "before" | "after" | "inside";
}

export interface ClipOutline {
  episode: string;
  clips: ClipRow[];
  original: boolean;
}

// Move a clip to the place of another visible one.
export type ReorderActs = (ep: EpisodeInfo, name: string, target: string) => void;
export type CutTarget = { scope: "episode" | "original"; act?: undefined } | { scope: "act"; act: string };
export type CutNav = { kind: "cut"; episodeId: string } & CutTarget;
export type DescriptionNav = { kind: "description"; episodeId: string; act?: string };

export interface SubtitleStyle {
  preset: "cinematic" | "retro" | "anime" | "tiktok";
  fontFamily: string;
  fontSize: number;
  fontWeight: number;
  letterSpacing: number;
  color: string;
  strokeColor: string;
  strokeWidth: number;
  shadowOpacity: number;
  opacity: number;
  backgroundOpacity: number;
  bottomPercent: number;
  animation: "none" | "fade" | "highlight";
  highlightColor: string;
}

export interface SubtitleCue {
  id: string;
  startSec: number;
  endSec: number;
  text: string;
  style?: SubtitleStyle;
}

export interface SubtitlePreset {
  id: string;
  name: string;
  languages: string[];
}

export interface SubtitleVersion {
  format: SubtitleExport;
  name: string;
  languages: string[];
}

export interface SubtitleTrack {
  language?: string;
  translations?: Record<string, SubtitleTrack>;
  inherit?: boolean;
  style: SubtitleStyle;
  cues: SubtitleCue[];
}

export interface SubtitleCatalog {
  defaultStyle: SubtitleStyle;
  presets: { name: string; style: SubtitleStyle }[];
  fadeSec: number;
  highlightEpsilon: number;
}

export type SubtitleHighlights = [number, number][];

export type SubtitleExport = "none" | "burn" | "srt";

export interface CutTimeline {
  sections?: ActSection[];
  subtitles?: SubtitleTrack;
  version: number;
  clips: TimelineClip[];
}

export type CutHistoryDirection = "undo" | "redo";

export type PlaybackSpan = [startSec: number, endSec: number, clipIndex: number];
// Rust sends clip-local [seconds, gain] points only for clips with a fade or a volume.
export type GainEnvelopes = Record<string, [seconds: number, gain: number][]>;
export type PlaybackPlan = Record<TimelineClip["track"], PlaybackSpan[]> & {
  durationSec: number;
  envelopes?: GainEnvelopes;
  /** Sound beyond A2, when nested clips overlap the outer timeline's sound. */
  voices?: Record<string, PlaybackSpan[]>;
};

/** Every nested clip opened down to its media. Only for playback. */
export interface CutProgram {
  clips: TimelineClip[];
  playback: PlaybackPlan;
  problems: string[];
}

export interface CutState {
  cut: CutTimeline;
  playback: PlaybackPlan;
  /** Present only while this timeline plays other clips. */
  program?: CutProgram;
  // An opaque handle supplied only for cuts supported by the native player.
  nativePlan?: string;
  nativeAudioOnly?: boolean;
  // Resolved once per cut revision in the same order as the export compositor.
  layers: Record<string, ResolvedLayer[]>;
  // Includes sidecar timings mapped to V1 until the first S1 edit.
  subtitles: SubtitleTrack;
  highlights: Record<string, SubtitleHighlights>;
  canUndo: boolean;
  canRedo: boolean;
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
  projectKey: string;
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

export type ActTab = "draft" | "storyboard" | "selects" | "generations";

export type LibraryTab = "all" | "visuals" | "voices" | "profile";

export type LibraryKind = "character" | "location" | "prop";
export type ProjectSection = "character" | "location" | "episode" | "ideas";
export type BucketKind = LibraryKind | "act" | "episode";

export type TrashItem =
  | { kind: "memory"; path: string; folder: boolean; legacy: boolean }
  | { kind: LibraryKind; name: string }
  | { kind: "episode"; episode: string }
  | { kind: "act"; episode: string; act: string; implicit: boolean }
  | { kind: "asset"; id: string };

export type TrashHandler = (item: TrashItem) => void;

export type NavSection =
  | { kind: "ideas" }
  | { kind: "collection"; collection: "character" | "location"; filtered?: boolean }
  | { kind: "memory"; path: string }
  | { kind: LibraryKind; name: string }
  | { kind: "generations" }
  | { kind: "pool"; episodeId: string; act?: string }
  | { kind: "act"; episodeId: string; act: string }
  | DescriptionNav
  | CutNav;
