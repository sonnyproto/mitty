import { editing, useEditing, type Edit, type LayerEdit, type TransportControl } from "../control";
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useImperativeHandle, useRef, useState } from "react";
import { save } from "@tauri-apps/plugin-dialog";
import {
  Play,
  Pause,
  Scissors,
  Undo2,
  Redo2,
  Unlink,
  Trash2,
  Captions,
  Plus,
  Link2,
  Layers,
  Rows3,
  PanelsLeftBottom,
} from "lucide-react";
import type { Asset, CutHistoryDirection, CutState, CutTimeline, CutNav, EpisodeInfo, TimelineClip, ReorderActs, SubtitleExport } from "../types";
import { actPath, folderLabel } from "../storyTree";
import { ActOrder } from "./CutScope";
import { EpisodeLane } from "./EpisodeLane";
import { api, audioUrl, formatTimecode, thumbUrl, videoSourceUrl } from "../api";
import { LayerPanel, LayerStack } from "./ShotLayers";
import { useVideoPreview, VideoPlayButton } from "./VideoPreview";
import { CutSourceBin, useBinVoice } from "./CutSourceBin";
import { clipDragPreview, dragSnapshot, type DragEdit } from "../clipDrag";
import { useCutAudio, useCutClock } from "../cutPlayback";
import { useNativePlayback } from "../nativePlayback";
import { activeCues } from "../subtitles";
import { SubtitleOverlay } from "./SubtitleOverlay";
import { SubtitleInspector, SubtitleLane, useSubtitleEditor } from "./SubtitleEditor";
import { CutExport } from "./CutExport";
import { activeClip, END_MARGIN, fadeGain, timelineTimeAtX, timelineZoomShortcut } from "../timeline";
import { TimeRuler, TimelineZoomControls, useTimelineZoom } from "./TimelineZoom";
import { FadeRamps, TimelineFades } from "./TimelineFades";

interface CutViewProps {
  episode: EpisodeInfo;
  target: CutNav;
  onOpenAct: (name: string) => void;
  onReorder: ReorderActs;
  assets: Asset[];
  state: CutState;
  onEdit: (edit: Edit | CutHistoryDirection) => void;
  control: React.Ref<TransportControl>;
  onTelemetryChange: (visibleCount: number, activeDecoders: number) => void;
}

const CLICK_SLOP_PX = 2;

function cutDuration(cut: CutTimeline) {
  return cut.clips.reduce((end, clip) => Math.max(end, clip.startSec + clip.durationSec), 0);
}

export function CutView({
  episode,
  assets,
  state: { cut: savedCut, playback, nativePlan, nativeAudioOnly = false, layers: layersByClip, subtitles, highlights, canUndo, canRedo },
  target,
  onOpenAct,
  onReorder,
  onEdit,
  control,
  onTelemetryChange,
}: CutViewProps) {
  const assembled = target.scope === "episode";
  const [showTracks, setShowTracks] = useState(false);
  const grouped = assembled && !showTracks;
  const exportLabel = assembled ? "episode" : target.act ? folderLabel("act", target.act) : "original cut";
  const [selectedClipId, setSelectedClipId] = useState<string | null>(null);
  const [dragView, setDragView] = useState<{ base: CutTimeline; id: string; cut: CutTimeline } | null>(null);
  // A fresh cut carries a new playback plan and layer map, even before effects run.
  const preview = dragView?.base === savedCut && dragView.id === selectedClipId ? dragView.cut : null;
  const cut = preview ?? savedCut;
  const [playhead, advance] = useState(0);
  const [seek, setSeek] = useState(0);
  const setPlayhead = useCallback((time: number) => {
    setSeek(n => n + 1);
    advance(time);
  }, []);
  const [isPlaying, setIsPlaying] = useState(false);
  const rewind = useCallback(() => {
    setIsPlaying(false);
    setPlayhead(0);
  }, [setPlayhead]);
  const video = useVideoPreview(assets);
  const playVideo = (asset: Asset) => {
    setIsPlaying(false);
    video.open(asset);
  };
  const [exporting, setExporting] = useState(false);
  useEditing(preview !== null || exporting);
  const [exportMsg, setExportMsg] = useState<string | null>(null);

  const [focus, setFocus] = useState<{ clip: string; id: string } | null>(null);
  const a1Ref = useRef<HTMLAudioElement | null>(null);
  const a2Ref = useRef<HTMLAudioElement | null>(null);
  const monitorRef = useRef<HTMLVideoElement>(null);
  const pointerDown = useRef(false);

  const assetMap = useMemo(() => {
    const map = new Map<string, Asset>();
    for (const a of assets) map.set(a.id, a);
    return map;
  }, [assets]);

  // Moving or trimming the last clip must not change the scale mid-drag.
  const savedDuration = playback.durationSec;
  const contentDuration = preview ? cutDuration(preview) : savedDuration;
  const timeline = useTimelineZoom(savedDuration, playhead, pointerDown);
  const { scale, scrollRef, change: changeZoom } = timeline;
  // Keep the CLI's editing margin and allow it to restore a pointer seek
  // anywhere in the visible timeline, without lengthening the actual cut.
  const totalDuration = Math.max(8, contentDuration + 2, timeline.width / scale);
  const startPlayback = useCallback(() => {
    if (!contentDuration) return;
    if (playhead >= contentDuration) {
      setPlayhead(0);
      if (scrollRef.current) scrollRef.current.scrollLeft = 0;
    }
    setIsPlaying(true);
  }, [contentDuration, playhead, scrollRef, setPlayhead]);
  const togglePlayback = useCallback(() => {
    if (isPlaying) setIsPlaying(false);
    else startPlayback();
  }, [isPlaying, startPlayback]);
  const sections = assembled ? savedCut.sections ?? [] : [];
  const section = sections.find(s => playhead >= s.startSec && playhead < s.startSec + s.durationSec);

  const plan = preview ? null : playback;
  const activeV1 = activeClip(cut.clips, plan, "v1", playhead);
  const activeA1 = activeClip(cut.clips, plan, "a1", playhead);
  const activeA2 = activeClip(cut.clips, plan, "a2", playhead);

  const editor = useSubtitleEditor(subtitles, savedDuration, playhead, () => {
    setSelectedClipId(null);
    setFocus(null);
    setIsPlaying(false);
  }, time => {
    setPlayhead(time);
    timeline.reveal(time);
  }, assembled ? undefined : onEdit);
  const captions = playhead < contentDuration ? activeCues(editor.track.cues, playhead) : [];
  const activeSubtitle = captions.map(c => c.text).join("\n") || null;

  const layers = useMemo(() => activeV1 ? layersByClip[activeV1.id] : [], [activeV1, layersByClip]);
  const videoOpacity = activeV1 ? fadeGain(playhead - activeV1.startSec, activeV1.durationSec,
    activeV1.fadeInSec, activeV1.fadeOutSec) : 0;
  const selectedLayer = focus && !isPlaying && activeV1?.id === focus.clip
    ? layers.find(l => l.id === focus.id) ?? layers.at(-1)
    : undefined;
  useEffect(() => {
    if (isPlaying || focus?.clip !== activeV1?.id) setFocus(null);
  }, [focus?.clip, activeV1?.id, isPlaying]);

  function selectLayer(id: string) {
    if (!activeV1) throw new Error("seek to a V1 shot first");
    editor.close();
    setIsPlaying(false);
    setFocus({ clip: activeV1.id, id });
  }
  const editLayer = (command: LayerEdit) => onEdit({ op: "layer", command });

  // The monitor is muted. Only A1 and A2 contribute to the mix.
  function audioSource(clip: TimelineClip | null) {
    const asset = clip && assetMap.get(clip.assetId);
    if (asset?.mediaKind === "video") return videoSourceUrl(asset);
    return asset?.mediaKind === "audio" ? audioUrl(asset.audioFile) : null;
  }
  // Drag previews have a tentative plan. On layered cuts the native mixer
  // stays active while the muted DOM compositor draws and edits the picture.
  const previewInWebView = !!preview || (!!selectedLayer && !nativeAudioOnly);
  const native = useNativePlayback(previewInWebView ? undefined : nativePlan, nativeAudioOnly,
    playhead, isPlaying, seek, contentDuration, advance, rewind);
  const webPlaying = !native.active && isPlaying;
  const a1Clock = useCutAudio(a1Ref, activeA1, native.active ? null : audioSource(activeA1), webPlaying, playhead, seek);
  const a2Clock = useCutAudio(a2Ref, activeA2, native.active ? null : audioSource(activeA2), webPlaying, playhead, seek);
  useCutClock(webPlaying, seek, playhead, contentDuration, a1Ref, activeA1, a2Ref, activeA2, advance, setIsPlaying);

  // Act bins include the selected act and shared references. The original
  // timeline keeps its project-wide source bin for existing edits.
  const [allVoices, setAllVoices] = useState(false);
  const sourceAssets = useMemo(() => {
    if (assembled) return [];
    const prefix = target.act ? actPath(episode, target.act) : null;
    const pool = prefix ? assets.filter(asset =>
      asset.relPath.startsWith(prefix) || asset.relPath.startsWith("assets/")) : assets;
    const pickedVideos = pool.filter(a => a.mediaKind === "video" && a.picked);
    const otherVideos = pickedVideos.length ? [] : pool.filter(a => a.mediaKind === "video").slice(0, 20);
    const voices = pool.filter(a => a.mediaKind === "audio" && (allVoices || a.picked));
    return [...pickedVideos, ...otherVideos, ...voices];
  }, [assets, assembled, episode, target.act, allVoices]);
  const voice = useBinVoice(sourceAssets, isPlaying || !!video.id || !!selectedLayer || !!editor.selected);
  const { id: voiceId, stop: stopVoice } = voice;
  const previewSource = (asset: Asset) => {
    if (asset.mediaKind === "video") return playVideo(asset);
    setIsPlaying(false);
    voice.toggle(asset);
  };

  // Report telemetry
  useEffect(() => {
    const decoders =
      layers.filter(l => assetMap.get(l.assetId)?.mediaKind === "video").length +
      (activeA1 ? 1 : 0) + (activeA2 ? 1 : 0);
    onTelemetryChange(cut.clips.length, video.id || voiceId ? 1 : isPlaying ? decoders : 0);
  }, [cut.clips.length, layers, assetMap, activeA1, activeA2, isPlaying, video.id, voiceId, onTelemetryChange]);

  // Both keyboard and CLI edits use the Rust timeline engine.
  const appendAsset = useCallback((asset: Asset) => {
    onEdit({ op: "append", asset: asset.id });
  }, [onEdit]);

  const handleSplit = useCallback(() => {
    if (editor.selected) return;
    onEdit({ op: "split", clip: selectedClipId, at: playhead });
  }, [onEdit, playhead, selectedClipId, editor.selected]);

  const handleUnlink = useCallback(() => {
    if (selectedClipId && cut.clips.find(c => c.id === selectedClipId)?.linkId) {
      onEdit({ op: "unlink", clip: selectedClipId });
    }
  }, [cut, selectedClipId, onEdit]);

  const handleDelete = useCallback(() => {
    if (!selectedClipId) return;
    onEdit({ op: "delete", clip: selectedClipId });
    setSelectedClipId(null);
  }, [selectedClipId, onEdit]);

  useEffect(() => {
    if (selectedClipId && !cut.clips.some(c => c.id === selectedClipId)) setSelectedClipId(null);
  }, [selectedClipId, cut]);

  function monitorState() {
    const el = monitorRef.current;
    return el ? {
      time: el.currentTime, paused: el.paused, muted: el.muted, readyState: el.readyState, seeking: el.seeking,
      videoWidth: el.videoWidth, videoHeight: el.videoHeight, error: el.error?.code ?? null,
    } : null;
  }

  useImperativeHandle(control, () => ({
    videoState: video.state,
    state: () => ({
      playhead, playing: isPlaying, selectedClipId, subtitle: activeSubtitle,
      scope: target.scope, act: target.act ?? section?.act ?? null, duration: contentDuration,
      canUndo, canRedo,
      sections,
      clips: cut.clips.map(c => c.id),
      selectedLayerId: selectedLayer?.id ?? null,
      backend: native.picture ? "native" : native.active ? "native-audio" : "webview", native: native.state(),
      audio: { a1: a1Clock.state(), a2: a2Clock.state() },
      monitor: monitorState(), videoOpacity,
      layers,
      active: { v1: activeV1?.id ?? null, a1: activeA1?.id ?? null, a2: activeA2?.id ?? null },
    }),
    change(cmd) {
      if (cmd.type === "preview") {
        const asset = assets.find(a => a.id === cmd.asset || a.relPath === cmd.asset);
        if (asset?.mediaKind !== "video" || !(selectedLayer || sourceAssets.includes(asset) ||
            Object.values(layersByClip).some(stack => stack.some(l => l.assetId === asset.id)))) {
          throw new Error("video outside this cut");
        }
        playVideo(asset);
        return;
      }
      if (video.id) {
        video.close();
        if (cmd.type === "stop") return;
      }
      if (voiceId && (cmd.type === "stop" || cmd.type === "pause")) {
        stopVoice();
        return;
      }
      switch (cmd.type) {
        case "layers": {
          if (cmd.close) { setFocus(null); break; }
          if (assembled) throw new Error("open an act to edit its layers");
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
          if (cmd.id && !cut.clips.some(c => c.id === cmd.id)) throw new Error("unknown clip id");
          editor.close();
          if (assembled && cmd.id) setShowTracks(true);
          setSelectedClipId(cmd.id);
          break;
        default: throw new Error("unknown transport operation");
      }
    },
  }));

  // Clip, ruler and layer drags must finish before history can replace their data.
  useEffect(() => {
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
    };
  }, []);

  const stepHistory = useCallback((direction: CutHistoryDirection) => {
    if (assembled || video.id || preview || exporting || pointerDown.current) return;
    // While a save is in flight the button state still reflects the previous edit.
    if (!(direction === "undo" ? canUndo : canRedo) && !editing()) return;
    setIsPlaying(false);
    stopVoice();
    onEdit(direction);
  }, [assembled, video.id, preview, exporting, canUndo, canRedo, onEdit, stopVoice]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (video.id || e.defaultPrevented || e.isComposing || document.body.inert || pointerDown.current) return;
      const target = e.target instanceof Element ? e.target : document.activeElement;
      if (target?.closest("input:not(.tl-zoom-range), textarea, select, [contenteditable], [role=textbox], .terminal-panel, dialog")) return;
      if (e.altKey || (e.ctrlKey && e.metaKey)) return;
      const zoom = timelineZoomShortcut(e);
      if (zoom) {
        e.preventDefault();
        changeZoom(zoom);
        return;
      }
      if (e.ctrlKey || e.metaKey) {
        if (assembled) return;
        const key = e.key.toLowerCase();
        if (key !== "z" && !(key === "y" && e.ctrlKey && !e.shiftKey)) return;
        e.preventDefault();
        if (!e.repeat) stepHistory(key === "y" || e.shiftKey ? "redo" : "undo");
        return;
      }
      const tag = target?.tagName;
      if (voiceId && e.key === "Escape") { stopVoice(); return; }
      if (editor.selected && e.key === "Escape") { editor.close(); return; }
      if (selectedLayer && e.key === "Escape") { setFocus(null); return; }
      if (selectedLayer && (e.code !== "Space" || tag === "BUTTON")) return;
      if (e.code === "Space") {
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
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [assembled, contentDuration, handleSplit, handleUnlink, handleDelete, selectedClipId, selectedLayer,
    video.id, voiceId, stopVoice, stepHistory, changeZoom, togglePlayback, editor]);

  const seekAtX = (clientX: number) => {
    const viewport = scrollRef.current;
    if (!viewport) return;
    setIsPlaying(false);
    setPlayhead(timelineTimeAtX(clientX, viewport, scale));
  };

  // A replacement cut or unmount invalidates both the gesture and any late reply.
  const clipDrag = useRef<{ id: string; cancel: () => void } | null>(null);
  useLayoutEffect(() => () => clipDrag.current?.cancel(), [savedCut]);
  useLayoutEffect(() => {
    if (clipDrag.current && clipDrag.current.id !== selectedClipId) clipDrag.current.cancel();
  }, [selectedClipId]);

  // Drag clip body or trim left/right edges (hold Alt to unlink temporarily for J-cut / L-cut!)
  const startClipDrag = (
    e: React.PointerEvent,
    clip: TimelineClip,
    mode: "move" | "trim-left" | "trim-right"
  ) => {
    e.stopPropagation();
    if (e.button !== 0 || clipDrag.current) return;
    editor.close();
    setSelectedClipId(clip.id);
    if (assembled) {
      seekAtX(e.clientX);
      return;
    }
    const scroller = scrollRef.current!;
    const startX = e.clientX + scroller.scrollLeft;
    const solo = e.altKey;
    const snapshot = dragSnapshot(savedCut, clip, assetMap);
    const showPreview = (cut: CutTimeline) => setDragView({ base: savedCut, id: clip.id, cut });
    const drag = clipDragPreview(savedCut, edit => api.previewClipDrag(snapshot, edit, target), showPreview);
    let edit: DragEdit | null = null;
    const onMove = (ev: PointerEvent) => {
      if (ev.pointerId !== e.pointerId) return;
      const dx = ev.clientX + scroller.scrollLeft - startX;
      if (!edit) {
        if (Math.abs(dx) <= CLICK_SLOP_PX) return;
        setIsPlaying(false);
        showPreview(savedCut); // Guard history while the first preview is in flight.
      }
      const delta = dx / scale;
      edit = mode === "move"
        ? { op: "move", clip: clip.id, to: Math.max(0, clip.startSec + delta), solo }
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
      else if (Math.abs(ev.clientX - e.clientX) <= CLICK_SLOP_PX) seekAtX(e.clientX);
    };
    clipDrag.current = { id: clip.id, cancel };
    window.addEventListener("blur", cancel);
    window.addEventListener("pointercancel", onUp);
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  const handleScrub = (e: React.PointerEvent<HTMLDivElement>) => {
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
  };

  const handleExport = async (format: SubtitleExport) => {
    try {
      const base = target.act ? `${episode.id}-${target.act}-cut` :
        `${episode.id}-${assembled ? "episode" : "original"}`;
      const srt = format === "srt";
      setExporting(true);
      const dest = await save({
        title: `Export ${folderLabel("episode", episode.id)} · ${exportLabel}`,
        defaultPath: base + (srt ? ".srt" : format === "burn" ? "-subtitled.mp4" : ".mp4"),
        filters: [srt ? { name: "SubRip subtitles", extensions: ["srt"] } : { name: "MP4 Video", extensions: ["mp4"] }],
      });
      if (!dest) return;
      setExportMsg(null);
      await api.exportCut(episode.id, episode.implicitRoot, dest, target, format);
      setExportMsg(`Exported ${dest.split(/[/\\]/).pop()}`);
    } catch (err) {
      setExportMsg(String(err));
    } finally {
      setExporting(false);
    }
  };

  const selectedClip = cut.clips.find((c) => c.id === selectedClipId) ?? null;
  const selectedStart = selectedClip?.startSec ?? editor.selected?.startSec;
  const selectedAct = assembled && selectedStart !== undefined ? sections.find(s =>
    selectedStart >= s.startSec && selectedStart < s.startSec + s.durationSec
  )?.act : undefined;
  const trackWidthPx = Math.max(timeline.width,
    Math.round(Math.max(savedDuration, contentDuration) * scale) + END_MARGIN,
    Math.ceil(playhead * scale) + 6);

  return (
    <div className={`cut-layout${assembled ? " is-assembled" : ""}${grouped ? " is-grouped" : ""}${native.picture ? " is-native" : ""}`}>
      {video.dialog}
      {!native.active && <>
        <audio ref={a1Ref} style={{ display: "none" }} />
        <audio ref={a2Ref} style={{ display: "none" }} />
      </>}

      {/* Upper stage: source bin + 16:9 monitor */}
      <div className="cut-upper">
        {editor.selected ? (
          <SubtitleInspector editor={editor} cue={editor.selected}
            onEditAct={selectedAct ? () => onOpenAct(selectedAct) : undefined} />
        ) : assembled ? (
          <ActOrder episode={episode} sections={sections} time={playhead}
            reorder={onReorder} edit={onOpenAct} seek={time => {
              setIsPlaying(false);
              setPlayhead(time);
              timeline.reveal(time, 20);
            }} />
        ) : activeV1 && selectedLayer ? (
          <LayerPanel key={activeV1.id} shot={activeV1} layers={layers} assets={assetMap}
            playVideo={playVideo}
            selected={selectedLayer} select={selectLayer} edit={editLayer} close={() => setFocus(null)} />
        ) : (
          <CutSourceBin sources={sourceAssets} allVoices={allVoices} setAllVoices={setAllVoices}
            voice={voice} onPreview={previewSource} onAppend={appendAsset} exportLabel={exportLabel} />
        )}
        <div className="cut-monitor-area">
          <div className="cut-monitor-space">
            <div className="cut-monitor-frame" ref={native.frame}>
              {native.picture ? (
                <div className="cut-native-fade" style={{ opacity: native.ready ? 1 - videoOpacity : 1 }} />
              ) : activeV1 ? (
                <LayerStack shot={activeV1} layers={layers} assets={assetMap} selected={selectedLayer}
                  opacity={videoOpacity} monitorRef={monitorRef}
                  select={selectLayer} edit={editLayer} playhead={playhead} playing={isPlaying && (!native.active || native.ready)} />
              ) : <div className="cut-monitor-blank">
                {!cut.clips.length ? (assembled ? "Choose an act to start editing" : "Add a clip to the timeline") : ""}
              </div>}
              {!!captions.length && <SubtitleOverlay highlights={highlights} cues={captions} time={playhead} style={editor.track.style} />}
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
              {activeV1 && (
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
                onClick={handleUnlink}
                disabled={!selectedClip?.linkId}
                aria-label="Unlink"
                title="Unlink video & audio for J-cut / L-cut (U)"
              >
                <Unlink size={13} />
                <span>Unlink</span>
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
              {!assembled && <span className="jl-hint">Alt + drag edge = J / L-cut</span>}
              <CutExport label={assembled ? "episode" : target.act ? "act" : "original"}
                exporting={exporting} disabled={!cut.clips.length}
                captions={subtitles.cues.some(c => c.startSec < savedDuration)} run={handleExport} />
            </div>
          </div>

          {(a1Clock.error || a2Clock.error) && <div role="alert" className="cut-toast">{a1Clock.error || a2Clock.error}</div>}
          {exportMsg && <div className="cut-toast">{exportMsg}</div>}
        </div>
      </div>

      {/* All tracks share the same ruler, scroll position and zoom. */}
      <div className="tl-toolbar">
        {!assembled && (
          <div className="tl-history" role="group" aria-label="Timeline history">
            <button type="button" aria-label="Undo" title="Undo (Ctrl+Z or ⌘Z)"
              aria-keyshortcuts="Control+Z Meta+Z" disabled={!canUndo || !!preview || exporting}
              onClick={() => stepHistory("undo")}><Undo2 size={15} /></button>
            <button type="button" aria-label="Redo" title="Redo (Ctrl+Shift+Z, ⌘⇧Z or Ctrl+Y)"
              aria-keyshortcuts="Control+Shift+Z Meta+Shift+Z Control+Y" disabled={!canRedo || !!preview || exporting}
              onClick={() => stepHistory("redo")}><Redo2 size={15} /></button>
          </div>
        )}
        {assembled && <button type="button" className="episode-track-toggle"
          title={grouped ? "Inspect individual tracks" : "Group tracks by act"}
          onClick={() => {
            editor.close();
            setSelectedClipId(null);
            setShowTracks(!showTracks);
          }}>
          {grouped ? <Rows3 size={14} /> : <PanelsLeftBottom size={14} />}
          {grouped ? "Show tracks" : "Show acts"}
        </button>}
        {grouped ? <span className="episode-lane-hint">Drag acts to reorder · Double-click to edit</span> : <>
          <TimelineFades clip={selectedClip} disabled={!!preview || exporting} onEdit={assembled ? undefined : onEdit}
            act={selectedAct} onOpenAct={onOpenAct} />
          <button type="button" className="tl-subtitles" title="Subtitles" aria-label="Subtitles"
            aria-pressed={!!editor.selected} disabled={!subtitles.cues.length && (assembled || !savedDuration)}
            onClick={editor.toggle}><Captions size={15} /><span>Subtitles</span></button>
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
          {grouped ? <div className="tl-label-row episode-lane-label">ACTS</div> : <>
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
            <TimeRuler timeline={timeline} onPointerDown={handleScrub} />

            {grouped ? (
              <EpisodeLane episode={episode} sections={sections}
                assets={assetMap} current={section?.act} scale={scale}
                scroller={scrollRef} scrub={handleScrub} pause={() => setIsPlaying(false)}
                seek={time => { setIsPlaying(false); setPlayhead(time); }} edit={onOpenAct} reorder={onReorder} />
            ) : <>
            {assembled && sections.filter(s => s.durationSec > 0).map(s => (
              <div className="tl-act-boundary" key={s.act}
                style={{ left: s.startSec * scale, width: s.durationSec * scale }}>
                <span>{folderLabel("act", s.act)}</span>
              </div>
            ))}
            <SubtitleLane editor={editor} scale={scale} scroller={scrollRef} scrub={handleScrub} seek={seekAtX} />
            {/* Tracks V1, A1, A2 */}
            {(["v1", "a1", "a2"] as const).map((trackId) => (
              <div
                key={trackId}
                onPointerDown={handleScrub}
                className={`tl-track ${
                  trackId === "v1" ? "tl-row-v" : "tl-row-a"
                }`}
              >
                {cut.clips
                  .filter((c) => c.track === trackId)
                  .map((clip) => {
                    const asset = assetMap.get(clip.assetId);
                    const isSel =
                      selectedClipId === clip.id ||
                      Boolean(
                        selectedClip?.linkId &&
                          selectedClip.linkId === clip.linkId
                      );
                    const thumb =
                      trackId === "v1"
                        ? thumbUrl(asset?.thumbFile ?? null)
                        : null;
                    const wf = asset?.waveform ?? null;
                    const clipWidth = clip.durationSec * scale;
                    const smallVideo = trackId === "v1" && asset?.mediaKind === "video" && clipWidth < 32;

                    return (
                      <div
                        key={clip.id}
                        title={smallVideo ? `Double-click to play video · ${clip.assetRelPath}` : clip.assetRelPath}
                        className={`tl-clip tl-clip-${trackId}${
                          isSel ? " is-selected" : ""
                        }`}
                        style={{
                          left: clip.startSec * scale,
                          width: clipWidth,
                        }}
                        onPointerDown={(e) => startClipDrag(e, clip, "move")}
                        onDoubleClick={smallVideo ? e => {
                          if (e.target === e.currentTarget) playVideo(asset);
                        } : undefined}
                      >
                        <div
                          className="tl-handle tl-handle-l"
                          onPointerDown={(e) =>
                            startClipDrag(e, clip, "trim-left")
                          }
                        />
                        {thumb && (
                          <img
                            src={thumb}
                            alt=""
                            className="tl-clip-thumb"
                            draggable={false}
                          />
                        )}
                        {trackId === "v1" && asset?.mediaKind === "video" &&
                          <VideoPlayButton asset={asset} onPlay={playVideo} />}
                        {trackId !== "v1" && wf && clipWidth >= 12 &&
                          <ClipWaveform samples={wf} width={clipWidth} />}
                        <FadeRamps clip={clip} />
                        <div className="tl-clip-meta">
                          {clip.linkId && <Link2 size={10} />}
                          <span>{asset?.name || clip.assetRelPath.split("/").pop()}</span>
                        </div>
                        <div
                          className="tl-handle tl-handle-r"
                          onPointerDown={(e) =>
                            startClipDrag(e, clip, "trim-right")
                          }
                        />
                      </div>
                    );
                  })}
              </div>
            ))}

            </>}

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

// Preserve peaks when the clip is too short to show every waveform bar.
const ClipWaveform = React.memo(function ClipWaveform({ samples, width }: { samples: number[]; width: number }) {
  const count = Math.min(samples.length, Math.max(1, Math.floor((width - 12) / 3)));
  return <div className="tl-clip-wf">
    {Array.from({ length: count }, (_, i) => {
      const start = Math.floor(i * samples.length / count);
      const end = Math.floor((i + 1) * samples.length / count);
      const peak = Math.max(...samples.slice(start, end));
      return <span key={i} style={{ height: `${Math.max(12, Math.round(peak * 90))}%` }} />;
    })}
  </div>;
});
