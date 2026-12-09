import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { save } from "@tauri-apps/plugin-dialog";
import {
  Play,
  Pause,
  Scissors,
  Unlink,
  Trash2,
  Download,
  Plus,
  Link2,
  Volume2,
  Film,
} from "lucide-react";
import type { Asset, CutTimeline, EpisodeInfo, TimelineClip } from "../types";
import { api, audioUrl, formatTimecode, proxyUrl, thumbUrl } from "../api";
import { activeSrtText } from "../srt";

interface CutViewProps {
  episode: EpisodeInfo;
  assets: Asset[];
  cut: CutTimeline;
  onChangeCut: (next: CutTimeline) => void;
  onTelemetryChange: (visibleCount: number, activeDecoders: number) => void;
}

const PX_PER_SEC = 76;
const MIN_CLIP_DUR = 0.2;

export function CutView({
  episode,
  assets,
  cut,
  onChangeCut,
  onTelemetryChange,
}: CutViewProps) {
  const [playhead, setPlayhead] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [selectedClipId, setSelectedClipId] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const [exportMsg, setExportMsg] = useState<string | null>(null);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const a1Ref = useRef<HTMLAudioElement | null>(null);
  const a2Ref = useRef<HTMLAudioElement | null>(null);
  const tracksScrollRef = useRef<HTMLDivElement | null>(null);

  const assetMap = useMemo(() => {
    const map = new Map<string, Asset>();
    for (const a of assets) map.set(a.id, a);
    return map;
  }, [assets]);

  const totalDuration = useMemo(() => {
    let max = 8;
    for (const c of cut.clips) {
      max = Math.max(max, c.startSec + c.durationSec + 2);
    }
    return max;
  }, [cut.clips]);

  // Active clips at current playhead
  const activeV1 = useMemo(
    () =>
      cut.clips.find(
        (c) =>
          c.track === "v1" &&
          playhead >= c.startSec &&
          playhead < c.startSec + c.durationSec
      ) ?? null,
    [cut.clips, playhead]
  );

  const activeA1 = useMemo(
    () =>
      cut.clips.find(
        (c) =>
          c.track === "a1" &&
          playhead >= c.startSec &&
          playhead < c.startSec + c.durationSec
      ) ?? null,
    [cut.clips, playhead]
  );

  const activeA2 = useMemo(
    () =>
      cut.clips.find(
        (c) =>
          c.track === "a2" &&
          playhead >= c.startSec &&
          playhead < c.startSec + c.durationSec
      ) ?? null,
    [cut.clips, playhead]
  );

  const activeSubtitle = useMemo(() => {
    if (!activeV1) return null;
    const asset = assetMap.get(activeV1.assetId);
    if (!asset?.srtText) return null;
    const sourceSec = activeV1.inSec + (playhead - activeV1.startSec);
    return activeSrtText(asset.srtText, sourceSec);
  }, [activeV1, assetMap, playhead]);

  // Report telemetry
  useEffect(() => {
    const decoders =
      (activeV1 ? 1 : 0) + (activeA1 ? 1 : 0) + (activeA2 ? 1 : 0);
    onTelemetryChange(cut.clips.length, isPlaying ? decoders : 0);
  }, [cut.clips.length, activeV1, activeA1, activeA2, isPlaying, onTelemetryChange]);

  // Playback clock (rAF drives timeline playhead smoothly)
  useEffect(() => {
    if (!isPlaying) return;
    let raf = 0;
    let last = performance.now();
    const tick = (now: number) => {
      const dt = (now - last) / 1000;
      last = now;
      setPlayhead((prev) => {
        const next = prev + dt;
        if (next >= totalDuration - 1.5) {
          setIsPlaying(false);
          return 0;
        }
        return next;
      });
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [isPlaying, totalDuration]);

  // Helper to sync a media element to its active timeline clip
  const syncElement = useCallback(
    (
      el: HTMLMediaElement | null,
      clip: TimelineClip | null,
      kind: "video" | "audio"
    ) => {
      if (!el) return;
      if (!clip) {
        if (!el.paused) el.pause();
        return;
      }
      const asset = assetMap.get(clip.assetId);
      const url =
        kind === "video"
          ? proxyUrl(asset?.proxyFile ?? null)
          : asset?.mediaKind === "audio"
          ? audioUrl(asset.audioFile)
          : proxyUrl(asset?.proxyFile ?? null);

      if (!url) {
        if (!el.paused) el.pause();
        return;
      }

      if (el.dataset.srcUrl !== url) {
        el.dataset.srcUrl = url;
        el.src = url;
      }

      const targetTime = clip.inSec + (playhead - clip.startSec);
      if (Math.abs(el.currentTime - targetTime) > (isPlaying ? 0.18 : 0.04)) {
        try {
          el.currentTime = Math.max(0, targetTime);
        } catch {
          // media metadata not loaded yet
        }
      }

      if (isPlaying && el.paused) {
        el.play().catch(() => {});
      } else if (!isPlaying && !el.paused) {
        el.pause();
      }
    },
    [assetMap, playhead, isPlaying]
  );

  // Video monitor is muted (audio comes from A1 + A2 so J-cuts & L-cuts overlap cleanly!)
  useEffect(() => {
    syncElement(videoRef.current, activeV1, "video");
    syncElement(a1Ref.current, activeA1, "audio");
    syncElement(a2Ref.current, activeA2, "audio");
  }, [activeV1, activeA1, activeA2, syncElement]);

  // Append an asset to timeline (video creates linked V1+A1 pair; audio goes to A2)
  const appendAsset = useCallback(
    (asset: Asset) => {
      const dur = Math.max(1.5, (asset.durationMs ?? 3000) / 1000);
      if (asset.mediaKind === "video") {
        const vEnd = cut.clips
          .filter((c) => c.track === "v1")
          .reduce((m, c) => Math.max(m, c.startSec + c.durationSec), 0);
        const linkId = `lnk_${Date.now().toString(36)}_${Math.random()
          .toString(36)
          .slice(2, 5)}`;
        const vClip: TimelineClip = {
          id: `v_${linkId}`,
          track: "v1",
          linkId,
          assetId: asset.id,
          assetRelPath: asset.relPath,
          startSec: Number(vEnd.toFixed(2)),
          inSec: 0,
          durationSec: Number(dur.toFixed(2)),
        };
        const aClip: TimelineClip = {
          id: `a_${linkId}`,
          track: "a1",
          linkId,
          assetId: asset.id,
          assetRelPath: asset.relPath,
          startSec: Number(vEnd.toFixed(2)),
          inSec: 0,
          durationSec: Number(dur.toFixed(2)),
        };
        onChangeCut({ ...cut, clips: [...cut.clips, vClip, aClip] });
      } else if (asset.mediaKind === "audio") {
        const a2End = cut.clips
          .filter((c) => c.track === "a2")
          .reduce((m, c) => Math.max(m, c.startSec + c.durationSec), 0);
        const aClip: TimelineClip = {
          id: `aud_${Date.now().toString(36)}`,
          track: "a2",
          linkId: null,
          assetId: asset.id,
          assetRelPath: asset.relPath,
          startSec: Number(a2End.toFixed(2)),
          inSec: 0,
          durationSec: Number(dur.toFixed(2)),
        };
        onChangeCut({ ...cut, clips: [...cut.clips, aClip] });
      }
    },
    [cut, onChangeCut]
  );

  // Split selected clip (or all clips under playhead) at playhead
  const handleSplit = useCallback(() => {
    const targets = selectedClipId
      ? cut.clips.filter((c) => {
          const sel = cut.clips.find((x) => x.id === selectedClipId);
          return (
            c.id === selectedClipId ||
            (sel?.linkId && c.linkId === sel.linkId)
          );
        })
      : cut.clips.filter(
          (c) =>
            playhead > c.startSec + MIN_CLIP_DUR &&
            playhead < c.startSec + c.durationSec - MIN_CLIP_DUR
        );

    if (targets.length === 0) return;
    const targetIds = new Set(targets.map((t) => t.id));
    const nextClips: TimelineClip[] = [];
    const splitSuffix = Date.now().toString(36).slice(-4);

    for (const c of cut.clips) {
      if (
        !targetIds.has(c.id) ||
        playhead <= c.startSec + MIN_CLIP_DUR ||
        playhead >= c.startSec + c.durationSec - MIN_CLIP_DUR
      ) {
        nextClips.push(c);
        continue;
      }
      const leftDur = Number((playhead - c.startSec).toFixed(3));
      const rightDur = Number((c.durationSec - leftDur).toFixed(3));
      nextClips.push({ ...c, durationSec: leftDur });
      nextClips.push({
        ...c,
        id: `${c.id}_r${splitSuffix}`,
        linkId: c.linkId ? `${c.linkId}_r${splitSuffix}` : null,
        startSec: Number(playhead.toFixed(3)),
        inSec: Number((c.inSec + leftDur).toFixed(3)),
        durationSec: rightDur,
      });
    }
    onChangeCut({ ...cut, clips: nextClips });
  }, [cut, onChangeCut, playhead, selectedClipId]);

  const handleUnlink = useCallback(() => {
    if (!selectedClipId) return;
    const sel = cut.clips.find((c) => c.id === selectedClipId);
    if (!sel?.linkId) return;
    const lid = sel.linkId;
    onChangeCut({
      ...cut,
      clips: cut.clips.map((c) =>
        c.linkId === lid ? { ...c, linkId: null } : c
      ),
    });
  }, [cut, onChangeCut, selectedClipId]);

  const handleDelete = useCallback(() => {
    if (!selectedClipId) return;
    const sel = cut.clips.find((c) => c.id === selectedClipId);
    if (!sel) return;
    onChangeCut({
      ...cut,
      clips: cut.clips.filter((c) =>
        sel.linkId ? c.linkId !== sel.linkId : c.id !== sel.id
      ),
    });
    setSelectedClipId(null);
  }, [cut, onChangeCut, selectedClipId]);

  // Keyboard shortcuts: Space play/pause, S split, U unlink, Backspace/Del delete
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA") return;
      if (e.code === "Space") {
        e.preventDefault();
        setIsPlaying((v) => !v);
      } else if (e.key === "s" || e.key === "S") {
        e.preventDefault();
        handleSplit();
      } else if (e.key === "u" || e.key === "U") {
        e.preventDefault();
        handleUnlink();
      } else if (e.key === "Backspace" || e.key === "Delete") {
        if (selectedClipId) {
          e.preventDefault();
          handleDelete();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [handleSplit, handleUnlink, handleDelete, selectedClipId]);

  // Drag clip body or trim left/right edges (hold Alt to unlink temporarily for J-cut / L-cut!)
  const startClipDrag = (
    e: React.PointerEvent,
    clip: TimelineClip,
    mode: "move" | "trim-left" | "trim-right"
  ) => {
    e.stopPropagation();
    setSelectedClipId(clip.id);
    const startX = e.clientX;
    const isolate = e.altKey || !clip.linkId;
    const snapClips = cut.clips;
    const affectedIds = new Set(
      isolate
        ? [clip.id]
        : snapClips.filter((c) => c.linkId === clip.linkId).map((c) => c.id)
    );

    const onMove = (ev: PointerEvent) => {
      const dt = (ev.clientX - startX) / PX_PER_SEC;
      const updated = snapClips.map((c) => {
        if (!affectedIds.has(c.id)) return c;
        const asset = assetMap.get(c.assetId);
        const maxSrc = asset?.durationMs ? asset.durationMs / 1000 : 3600;

        if (mode === "move") {
          return {
            ...c,
            startSec: Number(Math.max(0, c.startSec + dt).toFixed(3)),
          };
        }
        if (mode === "trim-left") {
          const clampedDt = Math.max(
            -c.inSec,
            Math.max(-c.startSec, Math.min(c.durationSec - MIN_CLIP_DUR, dt))
          );
          return {
            ...c,
            startSec: Number((c.startSec + clampedDt).toFixed(3)),
            inSec: Number((c.inSec + clampedDt).toFixed(3)),
            durationSec: Number((c.durationSec - clampedDt).toFixed(3)),
          };
        }
        // trim-right
        const maxDur = Math.max(MIN_CLIP_DUR, maxSrc - c.inSec);
        const nextDur = Math.min(maxDur, Math.max(MIN_CLIP_DUR, c.durationSec + dt));
        return {
          ...c,
          durationSec: Number(nextDur.toFixed(3)),
        };
      });
      onChangeCut({ ...cut, clips: updated });
    };

    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  const handleRulerScrub = (e: React.PointerEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const updateFromClientX = (cx: number) => {
      const sec = Math.max(0, (cx - rect.left) / PX_PER_SEC);
      setPlayhead(sec);
    };
    updateFromClientX(e.clientX);
    const onMove = (ev: PointerEvent) => updateFromClientX(ev.clientX);
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  const handleExport = async () => {
    try {
      const dest = await save({
        title: `Export ${episode.label} Cut`,
        defaultPath: `${episode.id}-cut.mp4`,
        filters: [{ name: "MP4 Video", extensions: ["mp4"] }],
      });
      if (!dest) return;
      setExporting(true);
      setExportMsg(null);
      await api.exportCut(episode.id, episode.implicitRoot, dest);
      setExportMsg(`Exported raw master to ${dest.split(/[/\\]/).pop()}`);
    } catch (err) {
      setExportMsg(String(err));
    } finally {
      setExporting(false);
    }
  };

  // Source bin: picked videos + all audio voice tracks
  const sourceAssets = useMemo(() => {
    const pickedVideos = assets.filter(
      (a) => a.mediaKind === "video" && a.picked
    );
    const otherVideos =
      pickedVideos.length > 0
        ? []
        : assets.filter((a) => a.mediaKind === "video").slice(0, 20);
    const audios = assets.filter((a) => a.mediaKind === "audio");
    return [...pickedVideos, ...otherVideos, ...audios];
  }, [assets]);

  const selectedClip = cut.clips.find((c) => c.id === selectedClipId) ?? null;
  const trackWidthPx = Math.max(960, Math.ceil(totalDuration * PX_PER_SEC));

  return (
    <div className="cut-layout">
      <audio ref={a1Ref} style={{ display: "none" }} />
      <audio ref={a2Ref} style={{ display: "none" }} />

      {/* Upper stage: source bin + crisp 16:9 proxy monitor */}
      <div className="cut-upper">
        <div className="cut-bin">
          <div className="cut-bin-head">
            <span>PICKS &amp; VOICES</span>
            <span className="sb-count">{sourceAssets.length}</span>
          </div>
          <div className="cut-bin-list">
            {sourceAssets.length === 0 ? (
              <div className="cut-bin-empty">
                Pick shots in Acts or add voice tracks in Characters.
              </div>
            ) : (
              sourceAssets.map((a) => (
                <button
                  key={a.id}
                  type="button"
                  className="cut-bin-item"
                  onClick={() => appendAsset(a)}
                  title={`Append ${a.relPath} to timeline`}
                >
                  {a.mediaKind === "audio" ? (
                    <Volume2 size={12} className="bin-icon-audio" />
                  ) : (
                    <Film size={12} className="bin-icon-video" />
                  )}
                  <span className="cut-bin-name">{a.name}</span>
                  <Plus size={12} className="bin-plus" />
                </button>
              ))
            )}
          </div>
        </div>

        <div className="cut-monitor-area">
          <div className="cut-monitor-frame">
            <video
              ref={videoRef}
              muted
              playsInline
              className="cut-monitor-video"
              style={{ opacity: activeV1 ? 1 : 0 }}
            />
            {!activeV1 && <div className="cut-monitor-blank">NO SIGNAL</div>}
            {activeSubtitle && (
              <div className="cut-subtitle-overlay">{activeSubtitle}</div>
            )}
          </div>

          <div className="cut-transport">
            <div className="transport-left">
              <button
                type="button"
                className="tb-btn tb-btn-ink"
                onClick={() => setIsPlaying((v) => !v)}
              >
                {isPlaying ? <Pause size={13} /> : <Play size={13} />}
                <span>{isPlaying ? "Pause" : "Play"}</span>
              </button>
              <span className="timecode">
                {formatTimecode(playhead)} / {formatTimecode(totalDuration - 2)}
              </span>
            </div>

            <div className="transport-mid">
              <button
                type="button"
                className="tb-btn"
                onClick={handleSplit}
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
                title="Unlink video & audio for J-cut / L-cut (U)"
              >
                <Unlink size={13} />
                <span>Unlink</span>
              </button>
              <button
                type="button"
                className="tb-btn"
                onClick={handleDelete}
                disabled={!selectedClipId}
                title="Remove selected clip (Delete)"
              >
                <Trash2 size={13} />
              </button>
            </div>

            <div className="transport-right">
              <span className="jl-hint">Alt + drag edge = J / L-cut</span>
              <button
                type="button"
                className="tb-btn"
                onClick={handleExport}
                disabled={exporting || cut.clips.length === 0}
                title="Render full-resolution MP4 from original source files via ffmpeg"
              >
                <Download size={13} />
                <span>{exporting ? "Exporting…" : "Export"}</span>
              </button>
            </div>
          </div>

          {exportMsg && <div className="cut-toast">{exportMsg}</div>}
        </div>
      </div>

      {/* Lower stage: 3-track timeline (V1, A1, A2) */}
      <div className="cut-timeline">
        <div className="tl-labels">
          <div className="tl-ruler-corner">TRACK</div>
          <div className="tl-label-row tl-row-v">V1</div>
          <div className="tl-label-row tl-row-a">A1</div>
          <div className="tl-label-row tl-row-a">A2</div>
        </div>

        <div className="tl-scroll" ref={tracksScrollRef}>
          <div className="tl-canvas" style={{ width: trackWidthPx }}>
            {/* Time ruler */}
            <div className="tl-ruler" onPointerDown={handleRulerScrub}>
              {Array.from({ length: Math.ceil(totalDuration) + 1 }, (_, s) => (
                <div
                  key={s}
                  className="tl-tick"
                  style={{ left: s * PX_PER_SEC }}
                >
                  <span>{s}s</span>
                </div>
              ))}
            </div>

            {/* Tracks V1, A1, A2 */}
            {(["v1", "a1", "a2"] as const).map((trackId) => (
              <div
                key={trackId}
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

                    return (
                      <div
                        key={clip.id}
                        className={`tl-clip tl-clip-${trackId}${
                          isSel ? " is-selected" : ""
                        }`}
                        style={{
                          left: clip.startSec * PX_PER_SEC,
                          width: Math.max(18, clip.durationSec * PX_PER_SEC),
                        }}
                        onPointerDown={(e) => startClipDrag(e, clip, "move")}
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
                        {trackId !== "v1" && wf && (
                          <div className="tl-clip-wf">
                            {wf.map((v, i) => (
                              <span
                                key={i}
                                style={{
                                  height: `${Math.max(12, Math.round(v * 90))}%`,
                                }}
                              />
                            ))}
                          </div>
                        )}
                        <div className="tl-clip-meta">
                          {clip.linkId && <Link2 size={10} />}
                          <span>{asset?.name ?? clip.assetRelPath}</span>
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

            {/* Playhead line */}
            <div
              className="tl-playhead"
              style={{ left: playhead * PX_PER_SEC }}
            />
          </div>
        </div>
      </div>
    </div>
  );
}
