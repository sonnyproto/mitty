import { useCallback, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { Captions, Maximize, Minimize, Play, X } from "lucide-react";
import { useProjectActive, useProjectScope } from "../workspace/ProjectScope";
import { parseSrt } from "../srt";
import { activeCues, useSubtitleCatalog } from "../subtitles";
import { SubtitleOverlay } from "./SubtitleOverlay";
import type { Asset } from "../types";

type PlayVideo = (asset: Asset) => void;

// In a cut the source opens in the monitor. Elsewhere it opens a dialog.
export function VideoPlayButton({ asset, onPlay, inline }: { asset: Asset; onPlay: PlayVideo; inline?: boolean }) {
  return (
    <button type="button" className="video-play" title={`Play video · ${asset.relPath}`}
      aria-haspopup={inline ? undefined : "dialog"} aria-label={`Play video ${asset.name}`}
      onPointerDown={event => event.stopPropagation()}
      onClick={event => { event.stopPropagation(); onPlay(asset); }}>
      <Play size={16} fill="currentColor" aria-hidden />
    </button>
  );
}

// Keep preview independent of the row's append, select or replace action.
export function SourceRow({ asset, onPlay, children }: {
  asset?: Asset; onPlay: PlayVideo; children: ReactNode;
}) {
  return (
    <div className="source-row" data-asset-file={asset?.id}>
      {asset?.mediaKind === "video" && <VideoPlayButton asset={asset} onPlay={onPlay} inline />}
      {children}
    </div>
  );
}

export function videoState(asset: string | undefined, el: HTMLVideoElement | null) {
  return asset && el ? {
    asset, time: el.currentTime, duration: el.duration, paused: el.paused,
    videoWidth: el.videoWidth, videoHeight: el.videoHeight,
    muted: el.muted, ended: el.ended, error: el.error?.code ?? null,
  } : null;
}

// Sidecar captions of a source on its own clock.
export function useSourceCues(asset: Asset) {
  return useMemo(() => parseSrt(asset.srtText).filter(c => c.endSec > c.startSec)
    .map((c, index) => ({ ...c, id: String(index) })), [asset.srtText]);
}

// Resolve against the current view so filtering, removing or replacing the
// source also tears down the player. Indexing can update the poster in place.
export function useVideoPreview(assets: Asset[]) {
  const { videoSourceUrl } = useProjectScope();
  const [request, setRequest] = useState<{ id: string; src: string } | null>(null);
  const player = useRef<HTMLVideoElement>(null);
  const video = request && assets.find(a => a.mediaKind === "video" &&
    a.id === request.id && videoSourceUrl(a) === request.src);
  const close = useCallback(() => setRequest(null), []);
  const open = useCallback((asset: Asset) => {
    setRequest({ id: asset.id, src: videoSourceUrl(asset) });
  }, [videoSourceUrl]);
  useLayoutEffect(() => {
    if (request && !video) close();
  }, [request, video, close]);

  return {
    open, close, id: video?.id,
    state: () => videoState(video?.id, player.current),
    dialog: video && <VideoDialog key={request.src} asset={video} src={request.src} player={player} close={close} />,
  };
}

// Dialog previews share the same lifetime, including the audio in Ideas.
// A returning project reloads the source at its last clock position, paused.
export function useDialogMedia(player: RefObject<HTMLMediaElement>, src: string, from?: { at: number; play: boolean }) {
  const foreground = useProjectActive();
  const start = useRef({ at: from?.at ?? 0, play: from?.play ?? true });
  const [blocked, setBlocked] = useState(false);
  const [failed, setFailed] = useState(false);
  useLayoutEffect(() => {
    if (!foreground) {
      start.current.play = false;
      return;
    }
    const el = player.current;
    if (!el) return;
    let active = true;
    const { at, play } = start.current;
    const restore = () => { el.currentTime = at; };
    const playing = () => setBlocked(false);
    const fail = () => { if (el.error) setFailed(true); };
    if (at) el.addEventListener("loadedmetadata", restore, { once: true });
    el.addEventListener("playing", playing);
    el.addEventListener("error", fail);
    el.src = src;
    if (play) void el.play().catch(error => {
      if (!active || error.name === "AbortError") return;
      if (error.name === "NotAllowedError") setBlocked(true);
      else setFailed(true);
    });
    return () => {
      active = false;
      if (el.readyState >= 1) start.current.at = el.currentTime;
      el.removeEventListener("loadedmetadata", restore);
      el.removeEventListener("playing", playing);
      el.removeEventListener("error", fail);
      el.pause();
      el.removeAttribute("src");
      el.load();
    };
  }, [foreground, player, src]);
  return { blocked, failed };
}

export function VideoDialog({ asset, src, player, close, from }: {
  asset: Asset; src: string; player: RefObject<HTMLVideoElement>; close: () => void;
  /** Continue a preview that was already open in the monitor. */
  from?: { at: number; play: boolean };
}) {
  const { thumbUrl } = useProjectScope();
  const foreground = useProjectActive();
  const { defaultStyle } = useSubtitleCatalog();
  const dialog = useRef<HTMLDialogElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const [show, setShow] = useState(true);
  const [expanded, setExpanded] = useState(false);
  const [aspect, setAspect] = useState(16 / 9);
  const [time, setTime] = useState(0);
  const cues = useSourceCues(asset);

  useLayoutEffect(() => {
    if (!foreground) return;
    const panel = dialog.current!;
    panel.showModal();
    player.current?.focus({ preventScroll: true });
    return () => panel.close();
  }, [foreground, player]);
  const { blocked, failed } = useDialogMedia(player, src, from);

  // Fullscreen belongs to the picture and its styled overlay together. WKWebView
  // can disable the Fullscreen API, so also support filling the app window.
  useLayoutEffect(() => {
    if (!foreground) return;
    const sync = () => setExpanded(document.fullscreenElement === stage.current);
    document.addEventListener("fullscreenchange", sync);
    return () => document.removeEventListener("fullscreenchange", sync);
  }, [foreground]);
  function toggleSize() {
    if (expanded) {
      if (document.fullscreenElement === stage.current) void document.exitFullscreen();
      else setExpanded(false);
    } else if (document.fullscreenEnabled && stage.current?.requestFullscreen) {
      void stage.current.requestFullscreen().catch(() => setExpanded(true));
    } else setExpanded(true);
  }

  // Keep the source player independent of the cut playhead, even when paused
  // and scrubbing. Use the media clock for precise subtitle boundaries.
  useLayoutEffect(() => {
    const el = player.current;
    if (!foreground || !el || !show || !cues.length) return;
    let frame: number;
    const tick = () => {
      cancelAnimationFrame(frame);
      setTime(el!.currentTime);
      if (!el!.paused) frame = requestAnimationFrame(tick);
    };
    tick();
    const events = ["play", "pause", "timeupdate", "seeking", "seeked"];
    events.forEach(name => el.addEventListener(name, tick));
    return () => {
      cancelAnimationFrame(frame);
      events.forEach(name => el.removeEventListener(name, tick));
    };
  }, [foreground, player, show, cues]);

  return (
    <dialog className={`video-preview${expanded ? " is-expanded" : ""}`} aria-label="Video preview" ref={dialog}
      onCancel={event => { event.preventDefault(); expanded ? toggleSize() : close(); }}
      onKeyDown={event => event.stopPropagation()}>
      <div className="video-preview-header">
        <span title={asset.relPath}>{asset.name}</span>
        {!!cues.length && <button type="button" aria-pressed={show} aria-label="Subtitles"
          title={show ? "Hide subtitles" : "Show subtitles"} onClick={() => setShow(!show)}>
          <Captions size={19} />
        </button>}
        <button type="button" aria-label="Fullscreen" title="Fullscreen" onClick={toggleSize}><Maximize size={17} /></button>
        <button type="button" aria-label="Close video preview" title="Close video preview (Esc)"
          aria-keyshortcuts="Escape" onClick={close}><X size={20} /></button>
      </div>
      <div ref={stage} className="source-stage" data-asset-file={asset.id} hidden={failed}>
        <video ref={player} controls controlsList="nofullscreen" playsInline tabIndex={0} aria-label={asset.name}
          poster={thumbUrl(asset.thumbFile) ?? undefined}
          onLoadedMetadata={e => {
            const { videoWidth, videoHeight } = e.currentTarget;
            if (videoWidth && videoHeight) setAspect(videoWidth / videoHeight);
          }} />
        {show && !!cues.length && <SubtitleOverlay cues={activeCues(cues, time)} time={time} style={defaultStyle} aspect={aspect} />}
        {expanded && <button type="button" aria-label="Exit fullscreen" title="Exit fullscreen (Esc)"
          onClick={toggleSize}><Minimize size={18} /></button>}
      </div>
      {failed ? <p role="alert">Unable to play the original video. Check that the file is available and your system supports its format and codec.</p>
        : blocked && <p role="status">Press Play to start the video.</p>}
    </dialog>
  );
}
