import { createActivity } from "./workspace/activity";
import { ProjectScope } from "./workspace/ProjectScope";
import { useContext, useEffect, useLayoutEffect, useRef } from "react";
import { flushSync } from "react-dom";
import { listen } from "@tauri-apps/api/event";
import { invoke } from "@tauri-apps/api/core";
import type { Shot } from "./shots";
import type { ActSection, Asset, BucketKind, LibraryTab, LibraryKind, CutTarget, Placement, ProjectStructure, ResolvedLayer, SubtitleTrack } from "./types";

export type LayerEdit = { clip: string; id: string } & (
  | { action: "add" | "replace"; asset: string }
  | ({ action: "set"; manual: boolean } & Placement)
  | { action: "reset" | "remove" }
);

export type Edit =
  | { op: "subtitleLanguage"; language: string; subtitles: SubtitleTrack | null }
  | { op: "subtitlePrimaryLanguage"; language: string }
  | { op: "subtitles"; subtitles: SubtitleTrack }
  | { op: "layer"; command: LayerEdit }
  | { op: "append"; asset: string; at?: number; inSec?: number; durationSec?: number }
  | { op: "split"; clip: string | null; at: number }
  | { op: "fade"; clip: string; fadeInSec: number; fadeOutSec: number }
  | { op: "volume"; clip: string; volumeDb?: number; muted?: boolean; also?: string[] }
  | { op: "unlink" | "ungroup"; clip: string }
  | { op: "delete"; clip: string; also?: string[] }
  | { op: "group"; clips: string[] }
  | { op: "move"; clip: string; to: number; solo: boolean; also?: string[] }
  | { op: "trim"; clip: string; edge: "left" | "right"; delta: number; solo: boolean };

export interface Renamed {
  kind: BucketKind | "memory";
  old: string;
  new: string;
  episode?: string;
}

export type WindowAction = (
  | { type: "activeProject" | "state" | "recent" | "close" | "quit" | "dismiss" }
  | { type: "prepare"; root: string; writes: boolean }
  | { type: "refresh"; root: string; rename?: Renamed; memory?: boolean; structure?: ProjectStructure }
  | { type: "open"; path: string; create: boolean }
  | { type: "forget"; path: string }
  | { type: "expand" | "collapse"; memory?: string; library?: LibraryKind }
  | { type: "target"; name: string }
  | { type: "go"; scope?: "act" | "episode" | "original"; view: "ideas" | "memory" | "bible" | LibraryKind | "pool" | "generations" | "description" | "draft" | "storyboard" | "act" | "selects" | "cut"; name?: string; tab?: LibraryTab }
  | { type: "search"; query: string; library?: boolean; kind?: LibraryKind }
  | { type: "camera"; x?: number; y?: number; zoom?: number }
  | { type: "preview"; asset: string }
  | { type: "select"; id: string | null }
  | { type: "layers"; id?: string | null; close: boolean }
  | { type: "seek"; at: number }
  | { type: "play" | "pause" | "stop" }
  | TerminalCommand
) & { projectRoot?: string | null; episode?: string; act?: string };

interface VideoPreviewState {
  asset: string;
  time: number;
  duration: number | null;
  videoWidth: number;
  videoHeight: number;
  paused: boolean;
  muted: boolean;
  ended: boolean;
  error: number | null;
}

export interface PreviewControl {
  preview: (asset: Asset | null) => Promise<void>;
  current: () => string | null;
  videoState: () => VideoPreviewState | null;
}

export interface TerminalCommand {
  type: "terminal";
  mode?: "show" | "hide" | "list" | "new" | "select" | "rename" | "close";
  tab?: number;
  name?: string;
  width?: number;
  input?: string;
  enter?: boolean;
}

export interface TerminalTab {
  id: number;
  name: string;
  status: "starting" | "running" | "exited" | "failed";
}

export interface TerminalState {
  visible: boolean;
  width: number;
  activeTab: number | null;
  tabs: TerminalTab[];
}

export interface TerminalControl {
  change: (cmd: TerminalCommand) => TerminalState | Promise<void>;
  state: () => TerminalState;
}

export interface TransportControl {
  videoState: () => VideoPreviewState | null;
  change: (cmd: WindowAction) => void;
  state: () => {
    playhead: number;
    playing: boolean;
    scope: CutTarget["scope"];
    canUndo: boolean;
    canRedo: boolean;
    act: string | null;
    duration: number;
    sections: ActSection[];
    selectedClipId: string | null;
    subtitle: string | null;
    selectedLayerId: string | null;
    /** Whatever the source player over the monitor has open. */
    source?: { kind: "video" | "audio" | "clip"; id: string; playing: boolean; time: number; shot?: Shot } | null;
    layers: ResolvedLayer[];
    clips: string[];
    timeline?: {
      mountedClips: number; detailedWaveforms: number; mountedCues: number; mountedActs: number;
      totalClips: number; totalCues: number; totalActs: number;
      startSec: number; endSec: number; pixelsPerSecond: number;
    };
    active: Record<"v1" | "a1" | "a2", string | null>;
  };
}

// Refuse to race editor gestures or deferred saves. The caller can refresh
// and retry on an explicit 'busy' error; never replay a timed-out mutation.
export const homeActivity = createActivity();

export function useEditing(active: boolean) {
  const activity = useContext(ProjectScope) ?? homeActivity;
  useLayoutEffect(() => {
    if (active) return activity.begin();
  }, [active, activity]);
}

export function checkBusy(command: WindowAction, busy: boolean) {
  const listing = command.type === "terminal" && command.mode === "list" && command.width == null;
  if (busy && !listing && !["state", "recent", "refresh", "dismiss"].includes(command.type)) {
    throw new Error("busy: finish the current edit or wait for the pending save");
  }
}

interface Envelope { id: string; command: WindowAction }

// Keep a single registration across renders (including transport playback).
export function useDesktopControl(handle: (cmd: WindowAction) => unknown) {
  const latest = useRef(handle);
  useLayoutEffect(() => { latest.current = handle; });
  useEffect(() => {
    let active = true;
    const subscription = listen<Envelope>("mitty:control", async ({ payload: { id, command } }) => {
      if (!active) return;
      let result: unknown = null;
      let error: string | null = null;
      try {
        // Commit synchronous selection/navigation before acknowledging it.
        result = await flushSync(() => latest.current(command)) ?? { applied: true };
      } catch (e) { error = e instanceof Error ? e.message : String(e); }
      await invoke("control_reply", { id, result, error });
    });
    void subscription.then(() => {
      if (active) void invoke("control_ready").catch(err => console.error("Mitty CLI unavailable", err));
    });
    return () => {
      active = false;
      void subscription.then(unlisten => unlisten());
    };
  }, []);
}
