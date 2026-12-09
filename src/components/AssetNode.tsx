import React, { useEffect, useState } from "react";
import {
  Star,
  Play,
  Square,
  Plus,
  Archive,
  Check,
  Subtitles,
  Loader2,
  AlertCircle,
  Volume2,
} from "lucide-react";
import type { Asset } from "../types";
import { formatDuration, proxyUrl, thumbUrl } from "../api";
import { ensureTimedSrt, previewSrtSummary } from "../srt";

export const NODE_WIDTH = 268;
export const NODE_HEIGHT = 198;

interface AssetNodeProps {
  asset: Asset;
  isSelected: boolean;
  isPlayingProxy: boolean;
  isPlayingAudio: boolean;
  archiveLabel?: string | null;
  pickActionLabel?: string | null;
  showSrtStrip?: boolean;
  onPointerDown: (e: React.PointerEvent, asset: Asset) => void;
  onMouseEnter: (asset: Asset) => void;
  onMouseLeave: (asset: Asset) => void;
  onTogglePick: (e: React.MouseEvent, asset: Asset) => void;
  onToggleAudio: (e: React.MouseEvent, asset: Asset) => void;
  onAddToCut: (e: React.MouseEvent, asset: Asset) => void;
  onArchiveToAct?: (e: React.MouseEvent, asset: Asset) => void;
  onSaveSrt?: (asset: Asset, srtContent: string) => void;
}

export const AssetNode = React.memo(function AssetNode({
  asset,
  isSelected,
  isPlayingProxy,
  isPlayingAudio,
  archiveLabel,
  pickActionLabel,
  showSrtStrip,
  onPointerDown,
  onMouseEnter,
  onMouseLeave,
  onTogglePick,
  onToggleAudio,
  onAddToCut,
  onArchiveToAct,
  onSaveSrt,
}: AssetNodeProps) {
  const [editingSrt, setEditingSrt] = useState(false);
  const [srtDraft, setSrtDraft] = useState(asset.srtText ?? "");

  useEffect(() => {
    if (!editingSrt) {
      setSrtDraft(asset.srtText ?? "");
    }
  }, [asset.srtText, editingSrt]);

  const thumb = thumbUrl(asset.thumbFile);
  const proxy =
    isPlayingProxy && asset.mediaKind === "video"
      ? proxyUrl(asset.proxyFile)
      : null;

  const isAudio = asset.mediaKind === "audio";
  const bars = asset.waveform ?? Array.from({ length: 36 }, () => 0.18);
  const srtSummary = previewSrtSummary(asset.srtText);
  const durationSec = (asset.durationMs ?? 3000) / 1000;

  const commitSrt = (autoFormat: boolean) => {
    const finalText = autoFormat
      ? ensureTimedSrt(srtDraft, durationSec)
      : srtDraft.trim();
    setSrtDraft(finalText);
    onSaveSrt?.(asset, finalText);
    setEditingSrt(false);
  };

  return (
    <div
      className={`arena-node-wrap${editingSrt ? " is-editing-srt" : ""}`}
      style={{
        width: NODE_WIDTH,
        transform: `translate3d(${asset.canvasX}px, ${asset.canvasY}px, 0)`,
      }}
    >
      <div
        className={`arena-block${isSelected ? " is-selected" : ""}${
          asset.picked ? " is-picked" : ""
        }${isAudio ? " is-audio" : ""}`}
        style={{ width: NODE_WIDTH, height: NODE_HEIGHT }}
        onPointerDown={(e) => onPointerDown(e, asset)}
        onMouseEnter={() => onMouseEnter(asset)}
        onMouseLeave={() => onMouseLeave(asset)}
      >
        <div className="block-media">
          {isAudio ? (
            <div className="audio-well">
              <div className="audio-well-head">
                <button
                  type="button"
                  className={`audio-play-btn${
                    isPlayingAudio ? " is-playing" : ""
                  }`}
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => onToggleAudio(e, asset)}
                  disabled={!asset.audioFile}
                  title={
                    isPlayingAudio ? "Stop voice track" : "Play voice track"
                  }
                >
                  {isPlayingAudio ? (
                    <Square size={11} fill="currentColor" />
                  ) : (
                    <Play size={11} fill="currentColor" />
                  )}
                </button>
                <span className="audio-tag">
                  <Volume2 size={11} />
                  VOICE / AUDIO
                </span>
                {asset.durationMs !== null && (
                  <span className="audio-dur">
                    {formatDuration(asset.durationMs)}
                  </span>
                )}
              </div>
              <div className="waveform-bars">
                {bars.map((v, i) => (
                  <span
                    key={i}
                    className={`wf-bar${isPlayingAudio ? " is-live" : ""}`}
                    style={{ height: `${Math.max(10, Math.round(v * 100))}%` }}
                  />
                ))}
              </div>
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

          {proxy && (
            <video
              src={proxy}
              className="block-proxy-video"
              autoPlay
              muted
              loop
              playsInline
              preload="auto"
            />
          )}

          <div className="block-actions">
            {archiveLabel && onArchiveToAct && (
              <button
                type="button"
                className="block-pill-btn"
                title={`Archive generation into ${archiveLabel}`}
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => onArchiveToAct(e, asset)}
              >
                <Archive size={11} />
                <span>→ {archiveLabel}</span>
              </button>
            )}
            {pickActionLabel ? (
              <button
                type="button"
                className={`block-pill-btn${asset.picked ? " is-picked" : ""}`}
                title={
                  asset.picked
                    ? `Remove from ${pickActionLabel}`
                    : `Select clip into ${pickActionLabel}`
                }
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => onTogglePick(e, asset)}
              >
                {asset.picked ? <Check size={11} /> : <Plus size={11} />}
                <span>{asset.picked ? "In Act" : pickActionLabel}</span>
              </button>
            ) : (
              <>
                {(asset.mediaKind === "video" ||
                  asset.mediaKind === "audio") && (
                  <button
                    type="button"
                    className="block-icon-btn"
                    title="Append to Cut timeline"
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={(e) => onAddToCut(e, asset)}
                  >
                    <Plus size={12} />
                  </button>
                )}
                <button
                  type="button"
                  className={`block-icon-btn${asset.picked ? " is-picked" : ""}`}
                  title={asset.picked ? "Unpick" : "Pick frame"}
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => onTogglePick(e, asset)}
                >
                  <Star
                    size={11}
                    fill={asset.picked ? "currentColor" : "none"}
                  />
                </button>
              </>
            )}
          </div>

          {!isAudio && asset.mediaKind === "video" && (
            <div className="block-pill-bottom">
              {asset.durationMs !== null && (
                <span>{formatDuration(asset.durationMs)}</span>
              )}
              {asset.status !== "ready" && (
                <span className="pill-soft">
                  {asset.status === "thumb_ready" ? "THUMB" : "QUEUE"}
                </span>
              )}
            </div>
          )}
        </div>

        <div className="block-caption">
          <span className="block-title" title={asset.relPath}>
            {asset.name}
          </span>
          {asset.picked && <span className="pick-dot" title="Picked" />}
        </div>
      </div>

      {/* Inline sidecar .srt subtitle strip underneath selected Act clips */}
      {showSrtStrip && onSaveSrt && (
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
