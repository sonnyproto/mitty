import { useEditing } from "../control";
import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  Star,
  Play,
  Square,
  Plus,
  Archive,
  Check,
  EyeOff,
  Tags,
  Subtitles,
  Loader2,
  AlertCircle,
  Volume2,
} from "lucide-react";
import type { Asset, TrashHandler } from "../types";
import { TrashButton } from "./TrashButton";
import { ImageTagList } from "./ImageTags";
import { PoolCaption, type PoolCard } from "./PoolCard";
import { VideoPlayButton } from "./VideoPreview";
import { formatDuration } from "../api";
import { useProjectScope } from "../workspace/ProjectScope";
import { previewSrtSummary } from "../srt";
import { VOICE_HEIGHT } from "../libraryCanvas";

export const NODE_WIDTH = 268;
export const NODE_HEIGHT = 198;

export function ReferenceToggle({ asset, onToggle }: {
  asset: Asset;
  onToggle: (asset: Asset) => void;
}) {
  const rejected = asset.referenceRejected;
  return (
    <button
      type="button"
      className="reference-toggle"
      aria-label={`Use ${asset.name} as a core reference`}
      aria-pressed={!rejected}
      title={rejected ? "Restore as a core reference" : "Reject and exclude from video generation"}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => {
        e.stopPropagation();
        onToggle(asset);
      }}
    >
      {rejected ? <EyeOff size={14} aria-hidden /> : <Check size={14} aria-hidden />}
      {rejected ? "Rejected" : "Core"}
    </button>
  );
}

interface AssetNodeProps {
  asset: Asset;
  poolCard?: PoolCard;
  isSelected: boolean;
  isHoveringVideo: boolean;
  voice?: { progress: number; paused?: boolean; error?: string };
  compactVoice?: boolean;
  archiveLabel?: string | null;
  pickActionLabel?: string | null;
  cutLabel: string;
  showSrtStrip?: boolean;
  onPointerDown: (e: React.PointerEvent, asset: Asset) => void;
  onMouseEnter: (asset: Asset) => void;
  onMouseLeave: (asset: Asset) => void;
  onTogglePick: (e: React.MouseEvent, asset: Asset) => void;
  onToggleReference?: (asset: Asset) => void;
  onEditTags: (image: Asset) => void;
  onTrash: TrashHandler;
  onToggleAudio: (asset: Asset) => void;
  onPlayVideo: (asset: Asset) => void;
  onAddToCut: (e: React.MouseEvent, asset: Asset) => void;
  onArchiveToAct?: (e: React.MouseEvent, asset: Asset) => void;
  onSaveSrt?: (asset: Asset, srtContent: string, auto: boolean) => void;
}

function HoverVideo({ src, failed }: { src: string; failed: (src: string) => void }) {
  const ref = useRef<HTMLVideoElement>(null);
  useLayoutEffect(() => {
    const video = ref.current!;
    video.src = src;
    return () => {
      video.pause();
      video.removeAttribute("src");
      video.load();
    };
  }, [src]);
  return <video ref={ref} aria-hidden className="block-hover-video"
    onError={e => { if (e.currentTarget.error) failed(src); }} autoPlay muted loop playsInline preload="auto" />;
}

export const AssetNode = React.memo(function AssetNode({
  asset,
  poolCard,
  isSelected,
  isHoveringVideo,
  voice,
  compactVoice,
  archiveLabel,
  pickActionLabel,
  cutLabel,
  showSrtStrip,
  onPointerDown,
  onMouseEnter,
  onMouseLeave,
  onTogglePick,
  onToggleReference,
  onEditTags,
  onTrash,
  onToggleAudio,
  onPlayVideo,
  onAddToCut,
  onArchiveToAct,
  onSaveSrt,
}: AssetNodeProps) {
  const { thumbUrl, videoSourceUrl } = useProjectScope();
  const [editingSrt, setEditingSrt] = useState(false);
  useEditing(editingSrt);
  const [srtDraft, setSrtDraft] = useState(asset.srtText ?? "");

  useEffect(() => {
    if (!editingSrt) {
      setSrtDraft(asset.srtText ?? "");
    }
  }, [asset.srtText, editingSrt]);

  const thumb = thumbUrl(asset.thumbFile);
  const hoverSrc = isHoveringVideo && asset.mediaKind === "video" ? videoSourceUrl(asset) : null;
  const [failedHover, setFailedHover] = useState<string | null>(null);
  const hoverFailed = hoverSrc && hoverSrc === failedHover;

  const isAudio = asset.mediaKind === "audio";
  const canTag = !!poolCard || asset.mediaKind === "image";
  const tags = canTag ? Object.entries(asset.tags) : [];
  const favoriteLabel = asset.picked ? "Remove from favorites" : "Add to favorites";
  const isPlayingAudio = !!voice && !voice.error && !voice.paused;
  const voiceError = voice?.error ?? (!asset.audioFile && asset.status === "error"
    ? "Preview unavailable. Check the source and refresh the project." : undefined);
  const bars = asset.waveform ?? Array.from({ length: 36 }, () => 0.18);
  const srtSummary = previewSrtSummary(asset.srtText);
  const commitSrt = (autoFormat: boolean) => {
    onSaveSrt?.(asset, srtDraft.trim(), autoFormat);
    setEditingSrt(false);
  };

  return (
    <div
      data-asset-file={asset.id}
      className={`arena-node-wrap${editingSrt ? " is-editing-srt" : ""}${
        poolCard && poolCard.versions.length > 1 ? " is-pool-stack" : ""
      }`}
      style={{
        width: NODE_WIDTH,
        transform: `translate3d(${asset.canvasX}px, ${asset.canvasY}px, 0)`,
      }}
    >
      <div
        className={`arena-block${isSelected ? " is-selected" : ""}${
          asset.picked ? " is-picked" : ""
        }${isAudio ? " is-audio" : ""}${compactVoice ? " is-voice" : ""}${poolCard ? " is-pool" : ""}`}
        data-pool-kind={poolCard ? asset.mediaKind : undefined}
        style={{ width: NODE_WIDTH, height: compactVoice ? VOICE_HEIGHT : NODE_HEIGHT }}
        onPointerDown={(e) => onPointerDown(e, asset)}
        onMouseEnter={() => { setFailedHover(null); onMouseEnter(asset); }}
        onMouseLeave={() => onMouseLeave(asset)}
      >
        <div className={`block-media${onToggleReference && asset.referenceRejected ? " is-rejected" : ""}`}>
          {isAudio ? (
            <div className="audio-well">
              <div className="audio-well-head">
                <button
                  type="button"
                  className={`audio-play-btn${
                    isPlayingAudio ? " is-playing" : ""
                  }`}
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => { e.stopPropagation(); onToggleAudio(asset); }}
                  disabled={!asset.audioFile}
                  title={isPlayingAudio ? "Stop voice track" : "Play voice track"}
                  aria-label={`${isPlayingAudio ? "Stop" : "Play"} ${asset.name}`}
                >
                  {isPlayingAudio ? (
                    <Square size={11} fill="currentColor" />
                  ) : (
                    <Play size={11} fill="currentColor" />
                  )}
                </button>
                <span className="audio-tag">
                  <Volume2 size={11} />
                  {poolCard ? "AUDIO" : compactVoice ? "VOICE" : "VOICE / AUDIO"}
                </span>
                {!poolCard && asset.durationMs !== null && (
                  <span className="audio-dur">
                    {formatDuration(asset.durationMs)}
                  </span>
                )}
              </div>
              {voiceError || !asset.audioFile ? (
                <div className="audio-message" role={voiceError ? "alert" : "status"}>
                  {voiceError ?? "Preparing voice preview…"}
                </div>
              ) : (
                <div className="waveform-bars">
                  {bars.map((v, i) => (
                    <span
                      key={i}
                      className={`wf-bar${voice && i < voice.progress * bars.length ? " is-live" : ""}`}
                      style={{ height: `${Math.max(10, Math.round(v * 100))}%` }}
                    />
                  ))}
                </div>
              )}
            </div>
          ) : thumb ? (
            <img
              src={thumb}
              alt={asset.name}
              className="block-thumb"
              draggable={false}
              decoding="async"
            />
          ) : (
            <div className="block-placeholder">
              {asset.status === "error" ? (
                <AlertCircle size={16} className="text-err" />
              ) : (
                <Loader2 size={16} className="spin text-muted" />
              )}
            </div>
          )}

          {hoverSrc && !hoverFailed && <HoverVideo src={hoverSrc} failed={setFailedHover} />}

          {asset.mediaKind === "video" && <VideoPlayButton asset={asset} onPlay={onPlayVideo} />}

          <div className="block-actions">
            <TrashButton className="block-icon-btn" label={asset.name} item={{ kind: "asset", id: asset.id }} onTrash={onTrash} />
            {canTag && <button type="button" className="block-icon-btn"
              title={poolCard ? "Edit tags" : "Edit image tags"} aria-label={`Edit tags for ${asset.name}`} aria-haspopup="dialog"
              onPointerDown={e => e.stopPropagation()} onClick={() => onEditTags(asset)}>
              <Tags size={14} aria-hidden />
            </button>}
            {archiveLabel && onArchiveToAct && (
              <button
                type="button"
                className="block-pill-btn"
                title={`Move file to ${archiveLabel}’s Generation Pool`}
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => onArchiveToAct(e, asset)}
              >
                <Archive size={11} />
                <span>→ {archiveLabel}</span>
              </button>
            )}
            {!poolCard && pickActionLabel ? (
              <button
                type="button"
                className={`block-pill-btn${asset.picked ? " is-picked" : ""}`}
                title={
                  asset.picked
                    ? "Remove from Selects"
                    : "Add to Selects"
                }
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => onTogglePick(e, asset)}
              >
                {asset.picked ? <Check size={11} /> : <Plus size={11} />}
                <span>{asset.picked ? "Selected" : pickActionLabel}</span>
              </button>
            ) : (
              <>
                {!(poolCard && archiveLabel) && (asset.mediaKind === "video" ||
                  asset.mediaKind === "audio") && (
                  <button
                    type="button"
                    className="block-icon-btn"
                    title={`Append to ${cutLabel}`}
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={(e) => onAddToCut(e, asset)}
                  >
                    <Plus size={12} />
                  </button>
                )}
                <button
                  type="button"
                  className={`block-icon-btn${poolCard ? " pool-favorite" : ""}${asset.picked ? " is-picked" : ""}`}
                  aria-label={poolCard ? `Favorite ${asset.name}` : undefined}
                  aria-pressed={poolCard ? asset.picked : undefined}
                  title={poolCard ? favoriteLabel : compactVoice ? asset.picked ? "Unpick primary voice" : "Mark primary voice"
                    : asset.picked ? "Unpick" : "Pick frame"}
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => onTogglePick(e, asset)}
                >
                  <Star
                    size={poolCard ? 15 : 11}
                    fill={asset.picked ? "currentColor" : "none"}
                  />
                </button>
              </>
            )}
          </div>

          <ImageTagList className="block-image-tags" tags={tags} pool={!!poolCard} />
          {asset.mediaKind === "video" && (!poolCard || hoverFailed || asset.status !== "ready") && (
            <div className="block-pill-bottom">
              {!poolCard && asset.durationMs !== null && (
                <span>{formatDuration(asset.durationMs)}</span>
              )}
              {hoverFailed ? <span>Hover preview unavailable</span> : asset.status !== "ready" && (
                <span className="pill-soft">
                  {asset.status === "error" ? "Indexing failed" : "Indexing…"}
                </span>
              )}
            </div>
          )}
        </div>

        {poolCard ? <PoolCaption card={poolCard} asset={asset} /> : <div className="block-caption">
          <span className="block-title" title={asset.relPath}>
            {asset.name}
          </span>
          {asset.picked && <span className="pick-dot" title="Picked" />}
          {onToggleReference && <ReferenceToggle asset={asset} onToggle={onToggleReference} />}
        </div>}
      </div>

      {/* Inline sidecar .srt subtitle strip underneath selected Act clips */}
      {showSrtStrip && onSaveSrt && (!poolCard || asset.mediaKind === "video") && (
        <div
          className="srt-strip"
          onPointerDown={(e) => e.stopPropagation()}
          onWheel={(e) => e.stopPropagation()}
        >
          {editingSrt ? (
            <div className="srt-editor-box">
              <textarea
                autoFocus
                rows={4}
                className="srt-textarea"
                placeholder={`Type dialogue lines or standard SRT…\n1\n00:00:00,000 --> 00:00:02,000\nLine here`}
                value={srtDraft}
                onChange={(e) => setSrtDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    setEditingSrt(false);
                    setSrtDraft(asset.srtText ?? "");
                  } else if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                    e.preventDefault();
                    commitSrt(true);
                  }
                }}
              />
              <div className="srt-editor-bar">
                <button
                  type="button"
                  className="srt-mini-btn"
                  title="Auto-format plain dialogue lines into timed .srt"
                  onClick={() => commitSrt(true)}
                >
                  Auto SRT
                </button>
                <div className="srt-editor-actions">
                  <button
                    type="button"
                    className="srt-mini-btn"
                    onClick={() => {
                      setEditingSrt(false);
                      setSrtDraft(asset.srtText ?? "");
                    }}
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    className="srt-mini-btn is-save"
                    onClick={() => commitSrt(false)}
                  >
                    Save .srt
                  </button>
                </div>
              </div>
            </div>
          ) : (
            <button
              type="button"
              className={`srt-preview-btn${srtSummary ? " has-srt" : ""}`}
              onClick={() => setEditingSrt(true)}
              title="Edit sidecar .srt subtitle"
            >
              <Subtitles size={11} className="srt-icon" />
              <span className="srt-preview-text">
                {srtSummary || "Add .srt subtitle…"}
              </span>
            </button>
          )}
        </div>
      )}
    </div>
  );
});
