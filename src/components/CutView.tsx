import { useSubtitleTracks } from "../workspace/useSubtitleTracks";
import { captionSampler } from "../subtitleTracks";
import { SubtitleMenu } from "./SubtitleMenu";
import { useEditing, type Edit, type LayerEdit, type TransportControl } from "../control";
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useImperativeHandle, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { open, save } from "@tauri-apps/plugin-dialog";
import {
  Play,
  Pause,
  Scissors,
  Trash2,
  Plus,
  Layers,
  Rows3,
  PanelsLeftBottom,
  Group,
  Ungroup,
  SquareSplitHorizontal,
} from "lucide-react";
import type { ActSection, Asset, ClipMove, CutHistoryDirection, CutTimeline, CutNav, GainEnvelopes, EpisodeInfo, TimelineClip, ReorderActs, SubtitleVersion } from "../types";
import { isUnsorted } from "../library";
import { clipSource, nestedClip, type ClipTree } from "../clipOutline";
import { matchesPoolSearch, poolLabel, type PoolRow } from "../pool";
import { dragFade } from "../fadeDrag";
import { lineHeight, volumeAt, type GainEdge } from "../volume";
import { dropEdges, dropsOn, dropTime, shotRange, snapShift, type BinSource } from "../sourceDrag";
import { clipsInBox, laneFitter } from "../lanes";
import type { Shot } from "../shots";
import { folderLabel } from "../storyTree";
import { ActOrder } from "./CutScope";
import { dragNestedClip } from "./dragNestedClip";
import { EpisodeLane } from "./EpisodeLane";
import { formatTimecode } from "../api";
import { useProjectActive, useProjectScope } from "../workspace/ProjectScope";
import { modalOpen } from "../workspace/historyShortcuts";
import { LayerPanel, LayerStack, type LayerDiagnostics } from "./ShotLayers";
import { ExtraVoice } from "./ExtraVoice";
import { useSourceMonitor } from "./SourceMonitor";
import { CutSourceBin } from "./CutSourceBin";
import { clipDragPreview, dragSnapshot, type DragEdit } from "../clipDrag";
import { extraVoices, programClip, useCutAudio, useCutClock } from "../cutPlayback";
import { useNativePlayback } from "../nativePlayback";
import { TimelineIndex } from "../timelineWindow";
import type { IndexedCut } from "../workspace/cutSync";
import { usePageHistory } from "../workspace/pageHistory";
import { useShotVisibility } from "../workspace/preferences";
import { ClipLane } from "./ClipLane";
import { useTimelineEvent } from "./useTimelineEvent";
import { useShotCount } from "./useShots";
import { SubtitleOverlay } from "./SubtitleOverlay";
import { SubtitleInspector, SubtitleLane, useSubtitleEditor } from "./SubtitleEditor";
import { CutExport } from "./CutExport";
import { activeClip, END_MARGIN, fadeGain, nextSpanIndex, timelineTimeAtX, timelineZoomShortcut } from "../timeline";
import { TimeRuler, TimelineZoomControls, useTimelineZoom } from "./TimelineZoom";

interface CutViewProps {
  episode: EpisodeInfo;
  nested: ClipTree;
  single: boolean;
  target: CutNav;
  onOpenAct: (name: string) => void;
  onReorder: ReorderActs;
  onMoveClip: (move: ClipMove) => void;
  assets: Asset[];
  poolRows: Map<string, PoolRow>;
  state: IndexedCut;
  onEdit: (edit: Edit | CutHistoryDirection) => void;
  historyPending: () => boolean;
  control: React.Ref<TransportControl>;
  onTelemetryChange: (visibleCount: number, activeDecoders: number) => void;
}

const CLICK_SLOP_PX = 2;
// A shaky click on a source must still open its preview.
const SOURCE_SLOP_PX = 5;

interface SourceDrop extends BinSource {
  x: number;
  y: number;
  /** Start on the timeline, or null while the pointer is elsewhere. */
  at: number | null;
}

const TRACKS = ["v1", "a1", "a2"] as const;
const EMPTY_SECTIONS: ActSection[] = [];
const EMPTY_CLIPS: TimelineClip[] = [];

export function CutView({
  episode, nested, single,
  assets, poolRows,
  state: { cut: savedCut, clipIndex: clips, playback, program, nativePlan, nativeAudioOnly = false, layers: layersByClip, subtitles, highlights, canUndo, canRedo },
  target,
  onOpenAct,
  onReorder,
  onMoveClip,
  onEdit,
  historyPending,
  control,
  onTelemetryChange,
}: CutViewProps) {
  const scope = useProjectScope();
  const { api, clipAudioUrl } = scope;
  const foreground = useProjectActive();
  const assembled = target.scope === "episode";
  const [showTracks, setShowTracks] = useState(false);
  const grouped = assembled && !showTracks;
  const exportLabel = assembled ? single ? "all clips" : "episode" : target.act ? folderLabel("act", target.act) : "original cut";
  const [selectedClipId, setSelectedClipId] = useState<string | null>(null);
  // More clips picked with Shift or Command, for grouping and deleting.
  const [also, setAlso] = useState<string[]>([]);
  const [dragView, setDragView] = useState<{ base: CutTimeline; id: string; clips: TimelineClip[]; envelopes?: GainEnvelopes } | null>(null);
  // A gesture only replaces selected/linked candidates. A different snapshot
  // or selection invalidates even a late reply before the cleanup effect runs.
  const preview = dragView?.base === savedCut && dragView.id === selectedClipId ? dragView.clips : null;
  const selected = useMemo(() => {
    const clip = selectedClipId && clips.byId.get(selectedClipId);
    const selection = preview ?? (clip ? clips.linked(clip) : EMPTY_CLIPS);
    const track = (id: TimelineClip["track"]) => {
      const items = selection.filter(c => c.track === id);
      return items.length ? items : EMPTY_CLIPS;
    };
    return { v1: track("v1"), a1: track("a1"), a2: track("a2"),
      clip: selection.find(c => c.id === selectedClipId) ?? null };
  }, [clips, preview, selectedClipId]);
  const selectedClip = selected.clip;
  const picks = useMemo(() => [...new Set([selectedClipId, ...also])].filter((id): id is string => !!id && clips.byId.has(id)),
    [also, selectedClipId, clips]);
  // A fade or volume in progress only changes what the lanes draw. The monitor
  // and the native player keep the saved cut until the pointer is released.
  const [gainView, setGainView] = useState<{ base: CutTimeline; clips: TimelineClip[]; edge: GainEdge; x?: number; held: boolean } | null>(null);
  const adjusting = gainView?.base === savedCut ? gainView : null;
  const gainHeld = !!adjusting?.held;
  const marked = useMemo(() => new Set(picks.flatMap(id => clips.linked(clips.byId.get(id)!).map(clip => clip.id))), [picks, clips]);
  const lanes = useMemo(() => {
    if (!adjusting && picks.length < 2) return selected;
    const all = new Map(picks.flatMap(id => clips.linked(clips.byId.get(id)!)).map(clip => [clip.id, clip]));
    for (const clip of preview ?? []) all.set(clip.id, clip);
    for (const clip of adjusting?.clips ?? []) all.set(clip.id, clip);
    const track = (id: TimelineClip["track"]) => [...all.values()].filter(clip => clip.track === id);
    return { v1: track("v1"), a1: track("a1"), a2: track("a2") };
  }, [picks, selected, clips, adjusting, preview]);
  const sounds = useMemo(() => [...marked].map(id => clips.byId.get(id)!).filter(clip => clip.track !== "v1"), [marked, clips]);
  const [playhead, advance] = useState(0);
  const [seek, setSeek] = useState(0);
  const setPlayhead = useCallback((time: number) => {
    setSeek(n => n + 1);
    advance(time);
  }, []);
  const [playRequested, setIsPlaying] = useState(false);
  const isPlaying = foreground && playRequested;
  useLayoutEffect(() => {
    if (!foreground) setIsPlaying(false);
  }, [foreground]);
  const rewind = useCallback(() => {
    setIsPlaying(false);
    setPlayhead(0);
  }, [setPlayhead]);
  const [exporting, setExporting] = useState(false);
  const [drop, setDrop] = useState<SourceDrop | null>(null);
  const [box, setBox] = useState<React.CSSProperties | null>(null);
  useEditing(preview !== null || drop !== null || gainHeld || box !== null);
  const [exportMsg, setExportMsg] = useState<string | null>(null);

  const [focus, setFocus] = useState<{ clip: string; id: string } | null>(null);
  const a1Ref = useRef<HTMLAudioElement | null>(null);
  const a2Ref = useRef<HTMLAudioElement | null>(null);
  const monitorRef = useRef<HTMLVideoElement>(null);
  const compositor = useRef<LayerDiagnostics>(null);
  const pointerDown = useRef(false);

  const assetMap = useMemo(() => {
    const map = new Map<string, Asset>();
    for (const a of assets) map.set(a.id, a);
    return map;
  }, [assets]);

  // Every version remains addressable. Stacking changes only the pool canvas.
  const [allVoices, setAllVoices] = useState(false);
  const [binSearch, setBinSearch] = useState("");
  const canChoose = useCallback((a: Asset) => (!target.act && isUnsorted(a.relPath)) || poolRows.has(a.id)
    || a.relPath.startsWith("assets/"), [target.act, poolRows]);
  const sourceAssets = useMemo(() => {
    if (assembled) return [];
    const pool = assets.filter(a => canChoose(a) && a.mediaKind !== "image"
      && (a.mediaKind !== "audio" || allVoices || a.picked)
      && (!binSearch.trim() || matchesPoolSearch(a, poolRows.get(a.id), binSearch)));
    return pool.sort((a, b) => Number(a.mediaKind === "audio") - Number(b.mediaKind === "audio")
      || Number(b.picked) - Number(a.picked)
      || (poolRows.get(a.id)?.number ?? Infinity) - (poolRows.get(b.id)?.number ?? Infinity));
  }, [assets, assembled, canChoose, poolRows, binSearch, allVoices]);
  const sourceClips = useMemo(() => {
    if (!target.act) return [];
    const search = binSearch.trim().toLowerCase();
    return nested.sources(target.act).map(name => ({ name, source: clipSource(episode, name), row: nested.row(name) }))
      .filter(({ name }) => !search || folderLabel("act", name).toLowerCase().includes(search));
  }, [nested, target.act, binSearch, episode]);
  const insertClip = useCallback((asset: string) => onEdit({ op: "append", asset }), [onEdit]);
  const source = useSourceMonitor({ assets: assetMap, voices: sourceAssets, episode, nested, openClip: onOpenAct,
    label: asset => {
      const row = poolRows.get(asset.id);
      return row ? poolLabel(row) : asset.name;
    } });
  const { id: sourceId, close: closeSource } = source;
  // Audition a source. The cut waits where it is.
  const playVideo = useTimelineEvent((asset: Asset) => {
    setIsPlaying(false);
    source.open(asset);
  });
  const previewSource = useTimelineEvent((asset: Asset, shot?: Shot) => {
    setIsPlaying(false);
    source.open(asset, true, shot);
  });
  const previewClip = useTimelineEvent((name: string) => {
    setIsPlaying(false);
    source.openClip(name, true);
  });

  // Moving or trimming the last clip must not change the scale mid-drag.
  const savedDuration = playback.durationSec;
  const contentDuration = preview ? clips.duration(preview) : savedDuration;
  const timeline = useTimelineZoom(savedDuration, playhead, pointerDown);
  const { scale, scrollRef, viewport, change: changeZoom, reveal } = timeline;
  // Keep the CLI's editing margin and allow it to restore a pointer seek
  // anywhere in the visible timeline, without lengthening the actual cut.
  const totalDuration = Math.max(8, contentDuration + 2, timeline.width / scale);
  const startPlayback = useCallback(() => {
    if (!foreground || !contentDuration) return;
    if (playhead >= contentDuration) {
      setPlayhead(0);
      if (scrollRef.current) scrollRef.current.scrollLeft = 0;
    }
    closeSource();
    setIsPlaying(true);
  }, [foreground, contentDuration, playhead, scrollRef, setPlayhead, closeSource]);
  const togglePlayback = useCallback(() => {
    if (isPlaying) setIsPlaying(false);
    else startPlayback();
  }, [isPlaying, startPlayback]);
  const sections = assembled && savedCut.sections || EMPTY_SECTIONS;
  const blocks = useMemo(() => new TimelineIndex(sections.filter(s => s.durationSec > 0)), [sections]);
  const section = assembled ? blocks.at(playhead)[0] : undefined;

  function active(track: TimelineClip["track"]) {
    if (preview && selected[track].length) return clips[track].at(playhead, selected[track])[0] ?? null;
    return activeClip(savedCut.clips, playback, track, playhead);
  }
  const activeV1 = active("v1");
  const activeA1 = active("a1");
  const activeA2 = active("a2");
  // The timeline shows a nested clip as one block. The monitor plays the
  // media inside it, taken from the flattened program.
  function played(clip: TimelineClip | null, track: TimelineClip["track"]) {
    if (!program) return clip;
    if (!preview) return programClip(program, track, playhead);
    if (!clip || !nestedClip(clip.assetRelPath)) return clip;
    const saved = clips.byId.get(clip.id);
    return saved ? programClip(program, track, playhead, { saved, shown: clip }) : null;
  }
  const picture = played(activeV1, "v1");
  const soundA1 = played(activeA1, "a1");
  const soundA2 = played(activeA2, "a2");
  const innerClip = activeV1 && nestedClip(activeV1.assetRelPath);
  const plan = program?.playback ?? playback;
  const planClips = program?.clips ?? savedCut.clips;

  const selectSubtitle = useCallback(() => {
    setSelectedClipId(null);
    setAlso([]);
    setFocus(null);
    setIsPlaying(false);
    closeSource();
  }, [closeSource]);
  const seekSubtitle = useCallback((time: number) => {
    setPlayhead(time);
    reveal(time);
  }, [setPlayhead, reveal]);
  const cc = useSubtitleTracks(JSON.stringify([episode.id, target.scope, target.act]), subtitles, onEdit, setExportMsg);
  const editor = useSubtitleEditor(cc.tracks[cc.editing], savedDuration, playhead, selectSubtitle, seekSubtitle,
    assembled ? undefined : cc.edit);
  useLayoutEffect(() => { editor.close(); }, [cc.editing]);
  const sample = useMemo(() => captionSampler(cc.tracks, cc.preview, cc.editing, editor.index),
    [cc.tracks, cc.preview, cc.editing, editor.index]);
  const { cues: captions, text: activeSubtitle } = sample(playhead < contentDuration ? playhead : -1, editor.draft);

  // Follow the next visible V1 span, including through gaps and overlaps.
  // The saved playback plan is invalid for a tentative drag.
  const nextSpan = preview ? null : plan.v1[nextSpanIndex(plan.v1, playhead)];
  const upcoming = useMemo(() => {
    if (!nextSpan) return null;
    const shot = planClips[nextSpan[2]];
    return { shot, at: nextSpan[0], layers: layersByClip[shot.id] };
  }, [nextSpan, planClips, layersByClip]);
  const layers = useMemo(() => picture ? layersByClip[picture.id] ?? [] : [], [picture, layersByClip]);
  const gain = (clip: TimelineClip | null) =>
    fadeGain(clip, playhead, plan.envelopes, preview ? dragView?.envelopes : undefined);
  const videoOpacity = picture ? gain(picture) : 0;
  // A shot covered in the middle plays as two pieces. Its layers belong to the
  // shot itself, so edit through the authored block.
  const selectedLayer = focus && !isPlaying && !innerClip && activeV1?.id === focus.clip
    ? layers.find(l => l.id === focus.id) ?? layers.at(-1)
    : undefined;
  useEffect(() => {
    if (focus && (isPlaying || focus.clip !== activeV1?.id)) setFocus(prev => prev === focus ? null : prev);
  }, [focus, activeV1?.id, isPlaying]);

  function selectLayer(id: string) {
    if (!activeV1) throw new Error("seek to a V1 shot first");
    if (innerClip) throw new Error("open the nested clip to adjust its layers");
    editor.close();
    closeSource();
    setIsPlaying(false);
    setFocus({ clip: activeV1.id, id });
  }
  const editLayer = (command: LayerEdit) => onEdit({ op: "layer", command });

  // The monitor is muted. Only A1 and A2 contribute to the mix.
  const audioSource = (clip: TimelineClip | null) => clipAudioUrl(clip, assetMap);
  // Drag previews have a tentative plan. On layered cuts the native mixer
  // stays active while the muted WebView compositor draws and edits the picture.
  const previewInWebView = !!preview || (!!selectedLayer && !nativeAudioOnly);
  const native = useNativePlayback(previewInWebView ? undefined : nativePlan, nativeAudioOnly,
    playhead, isPlaying, seek, contentDuration, advance, rewind);
  const webAudio = foreground && !native.active;
  const webPlaying = webAudio && isPlaying;
  const a1Clock = useCutAudio(a1Ref, soundA1, webAudio ? audioSource(soundA1) : null, webPlaying, playhead, seek, gain(soundA1));
  const a2Clock = useCutAudio(a2Ref, soundA2, webAudio ? audioSource(soundA2) : null, webPlaying, playhead, seek, gain(soundA2));
  useCutClock(webPlaying, seek, playhead, contentDuration, a1Ref, soundA1, a2Ref, soundA2, advance, setIsPlaying);
  const voices = webAudio ? extraVoices(program, playhead) : [];

  // Report telemetry
  useEffect(() => {
    const decoders =
      layers.filter(l => assetMap.get(l.assetId)?.mediaKind === "video").length +
      (soundA1 ? 1 : 0) + (soundA2 ? 1 : 0);
    onTelemetryChange(savedCut.clips.length, foreground && sourceId ? 1 : isPlaying ? decoders : 0);
  }, [foreground, savedCut.clips.length, layers, assetMap, soundA1, soundA2, isPlaying, sourceId, onTelemetryChange]);

  // Both keyboard and CLI edits use the Rust timeline engine.
  const appendAsset = useCallback((asset: Asset, shot?: Shot) => {
    onEdit({ op: "append", asset: asset.id, ...shotRange(shot) });
  }, [onEdit]);

  const handleSplit = useCallback(() => {
    if (editor.selected) return;
    onEdit({ op: "split", clip: selectedClipId, at: playhead });
  }, [onEdit, playhead, selectedClipId, editor.selected]);

  // Mark the cuts inside every visible video. A mark splits only its own clip,
  // only there, as one edit.
  const { showShots, changeShowShots } = useShotVisibility();
  const marking = showShots && !assembled;
  const shotCount = useShotCount(clips.v1.items, assetMap, marking);
  const splitShot = useTimelineEvent((clip: TimelineClip, offsetSec: number) => {
    if (clipDrag.current || historyPending()) return;
    setIsPlaying(false);
    onEdit({ op: "split", clip: clip.id, at: clip.startSec + offsetSec });
  });

  const handleUnlink = useCallback(() => {
    if (selectedClipId && clips.byId.get(selectedClipId)?.linkId) {
      onEdit({ op: "unlink", clip: selectedClipId });
    }
  }, [clips, selectedClipId, onEdit]);

  const handleDelete = useCallback(() => {
    const [clip, ...rest] = picks;
    if (clip) onEdit({ op: "delete", clip, ...rest.length && { also: rest } });
    setSelectedClipId(null);
    setAlso([]);
  }, [picks, onEdit]);

  useEffect(() => {
    if (selectedClipId && !clips.byId.has(selectedClipId)) setSelectedClipId(null);
    setAlso(old => old.every(id => clips.byId.has(id)) ? old : old.filter(id => clips.byId.has(id)));
  }, [selectedClipId, clips]);

  // Grouping moves the picked blocks into a new clip and leaves one in place.
  const canGroup = !assembled && !!target.act && !editor.selected && picks.length > 0;
  const selectedInner = picks.length === 1 && selectedClip && nestedClip(selectedClip.assetRelPath);
  const handleGroup = useCallback(() => {
    if (!canGroup) return;
    setIsPlaying(false);
    onEdit({ op: "group", clips: picks });
  }, [canGroup, picks, onEdit]);
  const handleUngroup = useCallback(() => {
    if (assembled || !selectedInner || !selectedClipId) return;
    setIsPlaying(false);
    onEdit({ op: "ungroup", clip: selectedClipId });
  }, [assembled, selectedInner, selectedClipId, onEdit]);

  function monitorState() {
    const el = monitorRef.current;
    return el ? {
      time: el.currentTime, paused: el.paused, muted: el.muted, readyState: el.readyState, seeking: el.seeking,
      videoWidth: el.videoWidth, videoHeight: el.videoHeight, error: el.error?.code ?? null,
    } : null;
  }

  useImperativeHandle(control, () => ({
    videoState: source.videoState,
    state: () => ({
      playhead, playing: isPlaying, selectedClipId, subtitle: activeSubtitle,
      scope: target.scope, act: target.act ?? section?.act ?? null, duration: contentDuration,
      canUndo, canRedo,
      sections,
      clips: savedCut.clips.map(c => c.id),
      timeline: {
        mountedClips: scrollRef.current?.querySelectorAll(".tl-clip-v1, .tl-clip-a1, .tl-clip-a2").length ?? 0,
        detailedWaveforms: scrollRef.current?.querySelectorAll('.tl-clip-wf[data-detailed="true"]').length ?? 0,
        mountedCues: scrollRef.current?.querySelectorAll(".tl-clip-s1").length ?? 0,
        mountedActs: scrollRef.current?.querySelectorAll(".episode-block, .tl-act-boundary").length ?? 0,
        totalClips: savedCut.clips.length, totalCues: editor.track.cues.length, totalActs: blocks.items.length,
        startSec: viewport.start, endSec: viewport.end, pixelsPerSecond: scale,
      },
      selectedLayerId: selectedLayer?.id ?? null,
      source: source.state(),
      backend: native.picture ? "native" : native.active ? "native-audio" : "webview", native: native.state(),
      audio: { a1: a1Clock.state(), a2: a2Clock.state() },
      monitor: monitorState(), videoOpacity, compositor: compositor.current?.state() ?? null,
      layers,
      picture: picture?.id ?? null, problems: program?.problems ?? [],
      active: { v1: activeV1?.id ?? null, a1: activeA1?.id ?? null, a2: activeA2?.id ?? null },
    }),
    change(cmd) {
      if (!foreground && (cmd.type === "play" || cmd.type === "preview")) {
        throw new Error("Open this project with ui open before playback.");
      }
      if (cmd.type === "preview") {
        const inner = sourceClips.find(clip => clip.source === cmd.asset);
        if (inner) {
          setIsPlaying(false);
          source.openClip(inner.name);
          return;
        }
        const asset = assets.find(a => a.id === cmd.asset || a.relPath === cmd.asset);
        const video = asset?.mediaKind === "video" && ((selectedLayer && canChoose(asset)) ||
          Object.values(layersByClip).some(stack => stack.some(l => l.assetId === asset.id)));
        if (!asset || !(video || sourceAssets.includes(asset))) throw new Error("source outside this cut");
        if (asset.mediaKind === "audio" && !asset.audioFile) throw new Error("voice preview is not ready");
        playVideo(asset);
        return;
      }
      if (sourceId) {
        if (cmd.type === "pause") return source.pause();
        closeSource();
        if (cmd.type === "stop") return;
      }
      switch (cmd.type) {
        case "layers": {
          if (cmd.close) { setFocus(null); break; }
          if (assembled) throw new Error("open a clip to edit its layers");
          const id = cmd.id ?? layers.at(-1)?.id ?? "base";
          if (activeV1 && !layers.some(l => l.id === id)) throw new Error("unknown layer id");
          selectLayer(id);
          break;
        }
        case "play": startPlayback(); break;
        case "pause": setIsPlaying(false); break;
        case "stop": rewind(); break;
        case "seek": {
          if (!Number.isFinite(cmd.at) || cmd.at < 0 || cmd.at > totalDuration) throw new Error("playhead outside the timeline");
          setPlayhead(cmd.at);
          timeline.reveal(cmd.at);
          break;
        }
        case "select":
          if (cmd.id && !clips.byId.has(cmd.id)) throw new Error("unknown clip id");
          editor.close();
          if (assembled && cmd.id) setShowTracks(true);
          setSelectedClipId(cmd.id);
          setAlso([]);
          break;
        default: throw new Error("unknown transport operation");
      }
    },
  }));

  // Clip, ruler and layer drags must finish before history can replace their data.
  useLayoutEffect(() => {
    if (!foreground) return;
    const begin = () => { pointerDown.current = true; };
    const end = () => { pointerDown.current = false; };
    window.addEventListener("pointerdown", begin, true);
    window.addEventListener("pointerup", end, true);
    window.addEventListener("pointercancel", end, true);
    window.addEventListener("blur", end);
    return () => {
      window.removeEventListener("pointerdown", begin, true);
      window.removeEventListener("pointerup", end, true);
      window.removeEventListener("pointercancel", end, true);
      window.removeEventListener("blur", end);
      end();
    };
  }, [foreground]);

  const stepHistory = useCallback((direction: CutHistoryDirection) => {
    if (source.modal || preview || exporting || gainHeld || pointerDown.current) return;
    // While a save is in flight the button state still reflects the previous edit.
    if (!(direction === "undo" ? canUndo : canRedo) && !historyPending()) return;
    setIsPlaying(false);
    onEdit(direction);
  }, [source.modal, preview, exporting, gainHeld, canUndo, canRedo, historyPending, onEdit]);

  usePageHistory(source.modal || preview || exporting || gainHeld ? null : {
    canUndo, canRedo,
    undo: () => stepHistory("undo"),
    redo: () => stepHistory("redo"),
    shortcut: stepHistory,
  });

  const onKeyDown = useTimelineEvent((e: KeyboardEvent) => {
    if (source.modal || e.defaultPrevented || e.isComposing || modalOpen(scope.element) || pointerDown.current) return;
    const target = e.target instanceof Element ? e.target : document.activeElement;
    if (target?.closest("input:not(.tl-zoom-range, .source-seek), textarea, select, [contenteditable], [role=textbox], .terminal-panel, dialog")) return;
    if (e.altKey || (e.ctrlKey && e.metaKey)) return;
    const zoom = timelineZoomShortcut(e);
    if (zoom) {
      e.preventDefault();
      changeZoom(zoom);
      return;
    }
    if (e.key.toLowerCase() === "a" && (e.ctrlKey || e.metaKey) && !assembled) {
      e.preventDefault();
      editor.close();
      pick(clipsInBox(savedCut.clips));
      return;
    }
    if (e.key.toLowerCase() === "g" && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      if (e.shiftKey) handleUngroup();
      else handleGroup();
      return;
    }
    if (e.ctrlKey || e.metaKey) return;
    const tag = target?.tagName;
    if (sourceId && e.key === "Escape") { closeSource(); return; }
    if (editor.selected && e.key === "Escape") { editor.close(); return; }
    if (selectedLayer && e.key === "Escape") { setFocus(null); return; }
    if (picks.length > 1 && e.key === "Escape") { pick([]); return; }
    if (selectedLayer && (e.code !== "Space" || tag === "BUTTON")) return;
    if (e.code === "Space" && sourceId && tag !== "BUTTON") {
      e.preventDefault();
      source.toggle();
    } else if (e.code === "Space") {
      if (!contentDuration || tag === "BUTTON") return;
      e.preventDefault();
      togglePlayback();
    } else if (assembled) return;
    else if (e.key === "s" || e.key === "S") {
      e.preventDefault();
      handleSplit();
    } else if (e.key === "u" || e.key === "U") {
      e.preventDefault();
      handleUnlink();
    } else if (e.key === "Backspace" || e.key === "Delete") {
      if (editor.selected) {
        e.preventDefault();
        editor.remove();
      } else if (selectedClipId) {
        e.preventDefault();
        handleDelete();
      }
    }
  });
  useLayoutEffect(() => {
    if (!foreground) return;
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [foreground, onKeyDown]);

  const pause = useCallback(() => setIsPlaying(false), []);
  const seekTime = useCallback((time: number) => {
    setIsPlaying(false);
    closeSource();
    setPlayhead(time);
  }, [setPlayhead, closeSource]);
  const jumpToAct = useCallback((time: number) => {
    seekTime(time);
    reveal(time, 20);
  }, [seekTime, reveal]);
  const seekAtX = useCallback((clientX: number) => {
    if (scrollRef.current) seekTime(timelineTimeAtX(clientX, scrollRef.current, scale));
  }, [scrollRef, scale, seekTime]);

  // A replacement cut or unmount invalidates both the gesture and any late reply.
  const clipDrag = useRef<{ id: string; cancel: () => void } | null>(null);
  useLayoutEffect(() => () => clipDrag.current?.cancel(), [savedCut]);
  useLayoutEffect(() => {
    if (clipDrag.current && clipDrag.current.id !== selectedClipId) clipDrag.current.cancel();
  }, [selectedClipId]);

  // Drag clip body or trim left/right edges (hold Alt to unlink temporarily for J-cut / L-cut!)
  const startClipDrag = useTimelineEvent((
    e: React.PointerEvent,
    clip: TimelineClip,
    mode: "move" | "trim-left" | "trim-right"
  ) => {
    e.stopPropagation();
    if (e.button !== 0 || clipDrag.current) return;
    editor.close();
    if (!assembled && (e.shiftKey || e.metaKey || e.ctrlKey)) {
      const linked = new Set(clips.linked(clip).map(item => item.id));
      const rest = picks.filter(id => !linked.has(id));
      const next = rest.length === picks.length ? [...rest, clip.id] : rest;
      setSelectedClipId(next.at(-1) ?? null);
      setAlso(next.slice(0, -1));
      return;
    }
    // Dragging one of several picked clips takes the others along.
    const own = clips.linked(clip);
    const rest = mode === "move" && !assembled && own.some(c => picks.includes(c.id))
      ? picks.filter(id => !own.some(c => c.id === id)) : [];
    setSelectedClipId(clip.id);
    setAlso(rest);
    if (assembled) {
      seekAtX(e.clientX);
      return;
    }
    const scroller = scrollRef.current!;
    if (mode === "move" && clip.track === "v1" && !rest.length && !e.altKey && target.act &&
        nested.row(target.act)?.reorderable && nestedClip(clip.assetRelPath)) {
      const children = savedCut.clips.filter(item => item.track === "v1").sort((a, b) => a.startSec - b.startSec);
      if (children.length > 1 && children.includes(clip) && children.every(item => nestedClip(item.assetRelPath))) {
        clipDrag.current = dragNestedClip(e, clip, target.act, children, scroller, scale,
          () => { setIsPlaying(false); closeSource(); return scope.begin(); },
          () => { setAlso([]); seekAtX(e.clientX); }, onMoveClip, () => { clipDrag.current = null; });
        return;
      }
    }
    const startX = e.clientX + scroller.scrollLeft;
    const solo = e.altKey;
    const group = (id: string) => { const c = clips.byId.get(id)!; return solo ? [c] : clips.linked(c); };
    const moving = [...new Map([clip.id, ...rest].flatMap(group).map(c => [c.id, c])).values()];
    const ids = new Set(moving.map(c => c.id));
    const others = mode === "move" ? savedCut.clips.filter(c => !ids.has(c.id)) : [];
    const fit = laneFitter(moving, others);
    const edges = dropEdges(others, playhead);
    // A trim meets the clips on either side of it.
    const beside = mode === "move" ? [] : moving.flatMap(c => {
      const { before, after } = clips[c.track].neighbours(c);
      return [before, after].filter((n): n is TimelineClip => !!n && !ids.has(n.id));
    });
    const candidates = { ...savedCut, clips: [...moving, ...new Set(beside)] };
    const snapshot = dragSnapshot(candidates.clips, ids, assetMap);
    const showPreview = (cut: CutTimeline, envelopes?: GainEnvelopes) =>
      setDragView({ base: savedCut, id: clip.id, clips: cut.clips, envelopes });
    const drag = clipDragPreview(candidates, edit => api.previewClipDrag(snapshot, edit, target), showPreview);
    let edit: DragEdit | null = null;
    const onMove = (ev: PointerEvent) => {
      if (ev.pointerId !== e.pointerId) return;
      const dx = ev.clientX + scroller.scrollLeft - startX;
      if (!edit) {
        if (Math.abs(dx) <= CLICK_SLOP_PX) return;
        setIsPlaying(false);
        closeSource();
        showPreview(candidates); // Guard history while the first preview is in flight.
      }
      const delta = dx / scale;
      edit = mode === "move"
        ? { op: "move", clip: clip.id, to: Math.max(0, clip.startSec + fit(snapShift(delta, moving, edges, scale))), solo,
            ...rest.length && { also: rest } }
        : { op: "trim", clip: clip.id, edge: mode === "trim-left" ? "left" : "right", delta, solo };
      drag.update(edit);
    };

    const cancel = () => {
      drag.close();
      clipDrag.current = null;
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      window.removeEventListener("blur", cancel);
      setDragView(null);
    };
    const onUp = (ev: PointerEvent) => {
      if (ev.pointerId !== e.pointerId) return;
      cancel();
      if (ev.type === "pointercancel") return;
      if (edit) onEdit(edit);
      else if (Math.abs(ev.clientX - e.clientX) <= CLICK_SLOP_PX) {
        setAlso([]);
        seekAtX(e.clientX);
      }
    };
    clipDrag.current = { id: clip.id, cancel };
    window.addEventListener("blur", cancel);
    window.addEventListener("pointercancel", onUp);
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  });

  // Fade grips and the volume line follow the pointer on their own clip. Letting
  // go anywhere saves one edit. Escape or a cancelled pointer restores the clip.
  const startGainDrag = useTimelineEvent((e: React.PointerEvent<HTMLElement>, clip: TimelineClip, edge: GainEdge) => {
    const level = edge === "level";
    // The volume line crosses the whole clip, so picking more clips still works on it.
    if (level && (e.shiftKey || e.metaKey || e.ctrlKey || e.altKey)) return startClipDrag(e, clip, "move");
    e.stopPropagation();
    if (e.button !== 0 || clipDrag.current) return;
    editor.close();
    // One of several picked sounds takes the others along.
    const together = level && marked.has(clip.id);
    const targets = together ? [clip, ...sounds.filter(c => c.id !== clip.id)] : [clip];
    if (!together) {
      setSelectedClipId(clip.id);
      setAlso([]);
    }
    const { pointerId, clientX, clientY, currentTarget: grip } = e;
    const scroller = scrollRef.current!;
    const startX = clientX + scroller.scrollLeft;
    const room = level ? grip.parentElement!.clientHeight : 0;
    let height = lineHeight(clip.volumeDb ?? 0);
    let y = clientY;
    let next = targets;
    let x = timelineTimeAtX(clientX, scroller, scale) * scale;
    let frame = 0;
    const show = (held = true) => setGainView({ base: savedCut, clips: next, edge, x, held });
    const follow = (ev: PointerEvent) => {
      if (edge !== "level") {
        const dx = ev.clientX + scroller.scrollLeft - startX;
        if (next === targets && Math.abs(dx) <= CLICK_SLOP_PX) return;
        next = [{ ...clip, ...dragFade(clip, edge, dx, scale) }];
        return;
      }
      if (next === targets && Math.abs(ev.clientY - clientY) <= CLICK_SLOP_PX) return;
      height += (y - ev.clientY) / room / (ev.shiftKey ? 8 : 1);
      y = ev.clientY;
      x = timelineTimeAtX(ev.clientX, scroller, scale) * scale;
      const volumeDb = volumeAt(height, room, ev.shiftKey);
      next = targets.map(c => ({ ...c, volumeDb, muted: false }));
    };
    const onMove = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      const [dx, dy] = [Math.abs(ev.clientX - clientX), Math.abs(ev.clientY - clientY)];
      // Sideways moves the clip, as it does anywhere else on it.
      if (level && next === targets && dx > CLICK_SLOP_PX && dx > dy) {
        cancel();
        if (grip.hasPointerCapture(pointerId)) grip.releasePointerCapture(pointerId);
        startClipDrag(e, clip, "move");
        return;
      }
      follow(ev);
      if (level && next === targets) return;
      frame ||= requestAnimationFrame(() => { frame = 0; show(); });
    };
    const release = () => {
      cancelAnimationFrame(frame);
      clipDrag.current = null;
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      window.removeEventListener("keydown", onKey, true);
    };
    const cancel = () => { release(); setGainView(null); };
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key !== "Escape") return;
      ev.preventDefault();
      ev.stopPropagation();
      cancel();
    };
    const onUp = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      if (ev.type === "pointercancel") return cancel();
      follow(ev);
      const [{ fadeInSec = 0, fadeOutSec = 0, volumeDb = 0 }, ...rest] = next;
      if (level) {
        if (next === targets) {
          // A plain click lands on the clip under the line.
          cancel();
          setSelectedClipId(clip.id);
          setAlso([]);
          seekAtX(clientX);
          return;
        }
        if (targets.every(c => !c.muted && (c.volumeDb ?? 0) === volumeDb)) return cancel();
      } else if (fadeInSec === (clip.fadeInSec ?? 0) && fadeOutSec === (clip.fadeOutSec ?? 0)) return cancel();
      release();
      onEdit(level ? { op: "volume", clip: clip.id, volumeDb, muted: false, ...rest.length && { also: rest.map(c => c.id) } }
        : { op: "fade", clip: clip.id, fadeInSec, fadeOutSec });
      // Keep the new shape on screen until the save replaces the cut or fails.
      show(false);
      const settle = () => {
        if (historyPending()) requestAnimationFrame(settle);
        else setGainView(view => view?.clips === next ? null : view);
      };
      requestAnimationFrame(settle);
    };
    clipDrag.current = { id: together ? selectedClipId! : clip.id, cancel };
    grip.setPointerCapture(pointerId);
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    window.addEventListener("keydown", onKey, true);
    if (!level) show();
  });
  const resetVolume = useTimelineEvent((clip: TimelineClip) => {
    if (clip.volumeDb || clip.muted) onEdit({ op: "volume", clip: clip.id, volumeDb: 0, muted: false });
  });

  // Rows of the source bin land where they are dropped. The lanes follow from
  // the kind of source, so the pointer only has to choose a time.
  const sourceDrag = useRef<(() => void) | null>(null);
  useLayoutEffect(() => () => sourceDrag.current?.(), []);
  const dragSource = useTimelineEvent((e: React.PointerEvent, item: BinSource) => {
    if (e.button !== 0 || !e.isPrimary || sourceDrag.current) return;
    const { pointerId, clientX, clientY } = e;
    const edges = dropEdges(savedCut.clips, playhead);
    const fit = laneFitter(TRACKS.filter(track => dropsOn(item, track))
      .map(track => ({ track, startSec: 0, durationSec: item.durationSec })), savedCut.clips);
    let point: { x: number; y: number } | null = null;
    let frame = 0;
    const locate = ({ x, y }: { x: number; y: number }) => {
      const scroller = scrollRef.current!;
      const box = scroller.parentElement!.getBoundingClientRect();
      if (x < box.left || x > box.right || y < box.top || y > box.bottom) return null;
      return fit(dropTime(timelineTimeAtX(x, scroller, scale), item.durationSec, edges, scale));
    };
    const draw = () => {
      frame = 0;
      const { x, y } = point!;
      const scroller = scrollRef.current!;
      const { left, right } = scroller.getBoundingClientRect();
      const before = scroller.scrollLeft;
      const at = locate(point!);
      // Hold the pointer at either end to reach the rest of a long cut.
      if (at !== null) scroller.scrollLeft += x > right - 18 ? 12 : x < left + 18 ? -12 : 0;
      setDrop({ ...item, x, y, at });
      if (scroller.scrollLeft !== before) frame = requestAnimationFrame(draw);
    };
    const onMove = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      if (!point) {
        if (Math.hypot(ev.clientX - clientX, ev.clientY - clientY) <= SOURCE_SLOP_PX) return;
        document.body.dataset.sourceDrag = "";
      }
      point = { x: ev.clientX, y: ev.clientY };
      frame ||= requestAnimationFrame(draw);
    };
    const cancel = () => {
      cancelAnimationFrame(frame);
      sourceDrag.current = null;
      delete document.body.dataset.sourceDrag;
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("blur", cancel);
      setDrop(null);
    };
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key !== "Escape" || !point) return;
      ev.preventDefault();
      ev.stopPropagation();
      cancel();
    };
    const onUp = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      cancel();
      if (!point) return;
      // Letting go over the same row is still a drag, not a click on it.
      const swallow = (click: MouseEvent) => { click.stopPropagation(); click.preventDefault(); };
      window.addEventListener("click", swallow, true);
      window.setTimeout(() => window.removeEventListener("click", swallow, true));
      const at = ev.type === "pointerup" ? locate({ x: ev.clientX, y: ev.clientY }) : null;
      if (at !== null) onEdit({ op: "append", asset: item.asset, at, ...shotRange(item.shot) });
    };
    sourceDrag.current = cancel;
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("blur", cancel);
  });

  // Drag over empty track to pick every clip the box touches. A plain click
  // clears the selection and moves the playhead. The ruler still scrubs.
  const pick = useCallback((ids: string[]) => {
    setSelectedClipId(ids.at(-1) ?? null);
    setAlso(ids.slice(0, -1));
  }, []);
  const boxDrag = useRef<(() => void) | null>(null);
  useLayoutEffect(() => () => boxDrag.current?.(), [savedCut, scale]);
  const startBox = useTimelineEvent((e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || boxDrag.current || clipDrag.current) return;
    const { pointerId, clientX, clientY } = e;
    const scroller = scrollRef.current!;
    const canvas = e.currentTarget.closest<HTMLElement>(".tl-canvas")!;
    const adding = e.shiftKey || e.metaKey || e.ctrlKey;
    const before = picks;
    const kept = adding ? picks : [];
    const linked = new Set(kept.flatMap(id => clips.linked(clips.byId.get(id)!).map(c => c.id)));
    const origin = canvas.getBoundingClientRect();
    const x0 = clientX - origin.left, y0 = clientY - origin.top;
    let point = { x: clientX, y: clientY };
    let moved = false;
    let shown = before.join();
    let frame = 0;
    const draw = () => {
      frame = 0;
      const view = scroller.getBoundingClientRect();
      const from = scroller.scrollLeft;
      scroller.scrollLeft += point.x > view.right - 18 ? 12 : point.x < view.left + 18 ? -12 : 0;
      const area = canvas.getBoundingClientRect();
      const x1 = Math.max(0, Math.min(point.x, view.right) - area.left);
      const y1 = Math.max(0, Math.min(point.y - area.top, area.height));
      const [left, right, top, bottom] = [Math.min(x0, x1), Math.max(x0, x1), Math.min(y0, y1), Math.max(y0, y1)];
      setBox({ left, top, width: right - left, height: bottom - top });
      const inside = [...canvas.querySelectorAll<HTMLElement>("[data-track]")].flatMap(lane => {
        const { top: laneTop, bottom: laneBottom } = lane.getBoundingClientRect();
        if (laneBottom - area.top <= top || laneTop - area.top >= bottom) return [];
        return clips[lane.dataset.track as TimelineClip["track"]].between(left / scale, right / scale);
      });
      const next = [...kept, ...clipsInBox(inside.filter(c => !linked.has(c.id)))];
      if (next.join() !== shown) {
        shown = next.join();
        pick(next);
      }
      if (scroller.scrollLeft !== from) frame = requestAnimationFrame(draw);
    };
    const onMove = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      if (!moved) {
        if (Math.hypot(ev.clientX - clientX, ev.clientY - clientY) <= SOURCE_SLOP_PX) return;
        moved = true;
        editor.close();
      }
      point = { x: ev.clientX, y: ev.clientY };
      frame ||= requestAnimationFrame(draw);
    };
    const cancel = () => {
      cancelAnimationFrame(frame);
      boxDrag.current = null;
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("blur", cancel);
      setBox(null);
    };
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key !== "Escape" || !moved) return;
      ev.preventDefault();
      ev.stopPropagation();
      cancel();
      pick(before);
    };
    const onUp = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      if (moved) {
        point = { x: ev.clientX, y: ev.clientY };
        cancelAnimationFrame(frame);
        draw();
      }
      cancel();
      if (moved) return;
      if (!adding) pick([]);
      seekAtX(clientX);
    };
    boxDrag.current = cancel;
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("blur", cancel);
  });

  const handleScrub = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    seekAtX(e.clientX);
    const onMove = (ev: PointerEvent) => {
      if (ev.pointerId === e.pointerId) seekAtX(ev.clientX);
    };
    const onUp = (ev: PointerEvent) => {
      if (ev.pointerId !== e.pointerId) return;
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  }, [seekAtX]);

  const handleExport = async (versions: SubtitleVersion[]) => {
    if (!versions.length) return;
    const { format, languages } = versions[0];
    // Navigation can unmount this cut while the export continues in Rust.
    if (scope.exporting) return setExportMsg("This project is already exporting.");
    scope.exporting = true;
    try {
      const name = target.act ? folderLabel("act", target.act) : assembled ? single ? "All clips" : "episode" : "original";
      const base = single ? name : `${episode.id}-${name}`;
      const srt = format === "srt";
      setExporting(true);
      const batch = versions.length > 1;
      const dest = batch ? await open({ directory: true, multiple: false, title: "Export " + versions.length + " versions" }) : await save({
        title: single ? `Export ${exportLabel}` : `Export ${folderLabel("episode", episode.id)} · ${exportLabel}`,
        defaultPath: base + (languages.length ? "-" + languages.join("-") : "") + (srt ? ".srt" : ".mp4"),
        filters: [srt ? { name: "SubRip subtitles", extensions: ["srt"] } : { name: "MP4 Video", extensions: ["mp4"] }],
      });
      if (!dest) return;
      setExportMsg(null);
      const paths = await api.exportSubtitleVersions(episode.id, episode.implicitRoot, dest, target,
        versions.map(v => ({ ...v, name: v.format === "none" ? base : base + "-" + v.name })));
      setExportMsg(batch ? `Exported ${paths.length} files to ${dest}` : `Exported ${dest.split(/[/\\]/).pop()}`);
    } catch (err) {
      setExportMsg(String(err));
    } finally {
      scope.exporting = false;
      setExporting(false);
    }
  };

  const selectedStart = selectedClip?.startSec ?? editor.selected?.startSec;
  const selectedAct = assembled && selectedStart !== undefined ? blocks.at(selectedStart)[0]?.act : undefined;
  const openSelectedAct = useCallback(() => { if (selectedAct) onOpenAct(selectedAct); }, [onOpenAct, selectedAct]);
  const boundaries = useMemo(() => assembled && !grouped && blocks.visible(viewport).map(s => (
    <div className="tl-act-boundary" key={s.act}
      style={{ left: s.startSec * scale, width: s.durationSec * scale }}>
      <span>{folderLabel("act", s.act)}</span>
    </div>
  )), [assembled, grouped, blocks, viewport, scale]);
  const dropped = drop && drop.at !== null ? { ...drop, at: drop.at } : null;
  const trackWidthPx = Math.max(timeline.width,
    Math.round(Math.max(savedDuration, contentDuration) * scale) + END_MARGIN,
    Math.ceil(playhead * scale) + 6);

  return (
    <div className={`cut-layout${assembled ? " is-assembled" : ""}${grouped ? " is-grouped" : ""}${native.picture ? " is-native" : ""}`}>
      {source.dialog}
      {drop && createPortal(<div className="source-ghost" data-over={drop.at !== null}
        style={{ transform: `translate(${drop.x}px, ${drop.y}px)` }}>
        <span>{drop.label}</span>{drop.at !== null && <small>{formatTimecode(drop.at)}</small>}
      </div>, scope.portalHost)}
      {webAudio && <>
        <audio ref={a1Ref} style={{ display: "none" }} />
        <audio ref={a2Ref} style={{ display: "none" }} />
        {voices.map(({ track, clip }) => <ExtraVoice key={track} clip={clip} source={audioSource(clip)}
          playing={webPlaying} playhead={playhead} seek={seek} gain={gain(clip)} />)}
      </>}

      {/* Upper stage: source bin + 16:9 monitor */}
      <div className="cut-upper">
        {editor.selected ? (
          <SubtitleInspector editor={editor} cue={editor.selected}
            onEditAct={selectedAct ? openSelectedAct : undefined} />
        ) : assembled ? (
          <ActOrder episode={episode} sections={sections} current={section?.act}
            reorder={onReorder} edit={onOpenAct} seek={jumpToAct} />
        ) : activeV1 && selectedLayer ? (
          <LayerPanel canChoose={canChoose} poolRows={poolRows} key={activeV1.id} shot={activeV1} layers={layers} assets={assetMap}
            playVideo={playVideo}
            selected={selectedLayer} select={selectLayer} edit={editLayer} close={() => setFocus(null)} />
        ) : (
          <CutSourceBin poolRows={poolRows} search={binSearch} setSearch={setBinSearch} episodePool={!!target.act}
            clips={sourceClips} onInsert={insertClip} onOpen={onOpenAct} onPreviewClip={previewClip}
            sources={sourceAssets} allVoices={allVoices} setAllVoices={setAllVoices}
            current={sourceId} currentShot={source.shot} playing={source.playing} onPreview={previewSource} onDrag={dragSource} onAppend={appendAsset} exportLabel={exportLabel} />
        )}
        <div className="cut-monitor-area">
          <div className="cut-monitor-space">
            <div className="cut-monitor-frame" ref={native.frame}>
              {native.picture ? (
                <div className="cut-native-fade" style={{ opacity: native.ready ? 1 - videoOpacity : 1 }} />
              ) : <>
                <LayerStack shot={selectedLayer ? activeV1 : picture} layers={layers} assets={assetMap} selected={selectedLayer}
                  opacity={videoOpacity} monitorRef={monitorRef} next={upcoming} diagnostics={compositor}
                  select={selectLayer} edit={editLayer} playhead={playhead} playing={isPlaying && (!native.active || native.ready)} />
                {!savedCut.clips.length && <div className="cut-monitor-blank">
                  {assembled ? "Choose a clip to start editing" : "Add media or another clip"}
                </div>}
              </>}
              {!!captions.length && <SubtitleOverlay highlights={highlights} cues={captions} time={playhead} style={editor.track.style} />}
              {source.view}
            </div>
          </div>

          <div className="cut-transport">
            <div className="transport-left">
              <button
                type="button"
                className="tb-btn tb-btn-ink"
                aria-label={isPlaying ? "Pause" : "Play"}
                disabled={!contentDuration}
                onClick={togglePlayback}
              >
                {isPlaying ? <Pause size={13} /> : <Play size={13} />}
                <span>{isPlaying ? "Pause" : "Play"}</span>
              </button>
              <span className="timecode">
                {formatTimecode(playhead)} / {formatTimecode(contentDuration)}
              </span>
            </div>

            {assembled ? (
              section && <button type="button" className="tb-btn edit-current-act"
                title={`Edit ${folderLabel("act", section.act)}`} onClick={() => onOpenAct(section.act)}>
                <Scissors size={13} /><span>{folderLabel("act", section.act)}</span>
              </button>
            ) : <div className="transport-mid">
              {activeV1 && !innerClip && !!layers.length && (
                <button type="button" className="tb-btn layer-toggle" title="Adjust shot layers"
                  aria-label="Shot layers" aria-pressed={!!selectedLayer}
                  onClick={() => selectedLayer ? setFocus(null) : selectLayer(layers.at(-1)!.id)}>
                  <Layers size={14} />
                </button>
              )}
              <button
                type="button"
                className="tb-btn"
                onClick={handleSplit}
                disabled={!!editor.selected}
                aria-label="Split"
                title="Split at playhead (S)"
              >
                <Scissors size={13} />
                <span>Split</span>
              </button>
              <button
                type="button"
                className="tb-btn"
                onClick={editor.selected ? editor.remove : handleDelete}
                disabled={(!selectedClipId && !editor.selected) || !!selectedLayer}
                aria-label={editor.selected ? "Remove selected subtitle" : "Remove selected clip"}
                title={editor.selected ? "Remove selected subtitle (Delete)" : "Remove selected clip (Delete)"}
              >
                <Trash2 size={13} />
              </button>
            </div>}

            <div className="transport-right">
              <SubtitleMenu {...cc} readOnly={assembled} authored={Object.keys(savedCut.subtitles?.translations ?? {})} />
              <CutExport label={assembled ? single ? "all clips" : "episode" : target.act ? "clip" : "original"}
                exporting={exporting} disabled={!savedCut.clips.length}
                tracks={cc.tracks} presets={cc.presets} preview={cc.preview} duration={savedDuration} run={handleExport} />
            </div>
          </div>

          {(a1Clock.error || a2Clock.error) && <div role="alert" className="cut-toast">{a1Clock.error || a2Clock.error}</div>}
          {!!program?.problems.length && <div role="status" className="cut-toast is-problem">{program.problems[0]}</div>}
          {exportMsg && <div className="cut-toast">{exportMsg}</div>}
        </div>
      </div>

      {/* All tracks share the same ruler, scroll position and zoom. */}
      <div className="tl-toolbar">
        {assembled && <button type="button" className="episode-track-toggle"
          title={grouped ? "Inspect individual tracks" : "Show one block per clip"}
          onClick={() => {
            editor.close();
            setSelectedClipId(null);
            setAlso([]);
            setShowTracks(!showTracks);
          }}>
          {grouped ? <Rows3 size={14} /> : <PanelsLeftBottom size={14} />}
          {grouped ? "Show tracks" : "Show clips"}
        </button>}
        {grouped ? <span className="episode-lane-hint">Drag clips to reorder · Double-click to edit</span> : <>
          {!assembled && <button type="button" className="tl-group tl-shots" aria-label="Shots" aria-pressed={showShots}
            data-found={shotCount.count > 0}            aria-busy={shotCount.loading} disabled={!clips.v1.items.length} onClick={() => changeShowShots(!showShots)}
            title={!showShots ? "Show the shots inside each video"
              : shotCount.loading ? "Finding cuts…"
              : shotCount.count ? "Click the scissors between two shots to split there. Click here to hide them."
              : shotCount.failed ? "Could not read a video. Click twice to try again." : "No cuts left to split"}>
            <SquareSplitHorizontal size={14} /><span>Shots</span>
            {showShots && <b>{shotCount.loading ? "…" : shotCount.count}</b>}</button>}
          {!assembled && (selectedInner ? (
            <button type="button" className="tl-group" aria-label="Ungroup" onClick={handleUngroup}
              title="Ungroup into this timeline (⌘⇧G or Ctrl+Shift+G)"><Ungroup size={14} /><span>Ungroup</span></button>
          ) : (
            <button type="button" className="tl-group" aria-label="Group" disabled={!canGroup} onClick={handleGroup}
              title="Group the selection into a new clip (⌘G or Ctrl+G). Shift-click to select more.">
              <Group size={14} /><span>Group</span>{picks.length > 1 && <b>{picks.length}</b>}</button>
          ))}
        </>}
        <TimelineZoomControls timeline={timeline} />
      </div>
      <div className="cut-timeline" onPointerDownCapture={() => {
        // Save the focused subtitle field before a track selection can unmount it.
        const field = document.activeElement;
        if (field instanceof HTMLElement && field.closest(".subtitle-inspector")) field.blur();
      }}>
        <div className="tl-labels">
          <div className="tl-ruler-corner">{grouped ? "TIME" : "TRACK"}</div>
          {grouped ? <div className="tl-label-row episode-lane-label">CLIPS</div> : <>
            <div className="tl-label-row tl-row-s">S1
              {!assembled && <button type="button" aria-label="Add subtitle" title="Add subtitle at playhead"
                disabled={!savedDuration} onClick={editor.add}><Plus size={14} /></button>}
            </div>
            <div className="tl-label-row tl-row-v">V1</div>
            <div className="tl-label-row tl-row-a">A1</div>
            <div className="tl-label-row tl-row-a">A2</div>
          </>}
        </div>

        <div className="tl-scroll" ref={scrollRef}>
          <div className="tl-canvas" style={{ width: trackWidthPx }}>
            <TimeRuler viewport={viewport} onPointerDown={handleScrub} />
            {grouped ? (
              <EpisodeLane episode={episode} sections={sections} blocks={blocks}
                assets={assetMap} current={section?.act} viewport={viewport}
                scroller={scrollRef} scrub={handleScrub} pause={pause}
                seek={seekTime} edit={onOpenAct} reorder={onReorder} />
            ) : <>
              {boundaries}
              <SubtitleLane editor={editor} viewport={viewport} scroller={scrollRef} scrub={assembled ? handleScrub : startBox} seek={seekAtX} />
              {TRACKS.map(track => (
                <ClipLane key={track} track={track} index={clips[track]} assets={assetMap}
                  viewport={viewport} pinned={lanes[track]} selected={marked} startDrag={startClipDrag}
                  startGain={assembled ? undefined : startGainDrag} resetVolume={assembled ? undefined : resetVolume}
                  splitShot={marking && track === "v1" ? splitShot : undefined}
                  gain={gainHeld && adjusting!.clips[0].track === track ? { clip: adjusting!.clips[0], edge: adjusting!.edge, x: adjusting!.x } : null}
                  nested={nested} openClip={onOpenAct} scrub={assembled ? handleScrub : startBox} playVideo={playVideo}
                  drop={dropped && dropsOn(dropped, track) ? dropped : null} />
              ))}
            </>}
            {box && <div className="tl-box" style={box} />}

            {/* Playhead line */}
            <div
              className="tl-playhead"
              style={{ left: playhead * scale }}
            />
          </div>
        </div>
      </div>
    </div>
  );
}
