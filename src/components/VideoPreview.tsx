import { useCallback, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { Captions, Maximize, Minimize, Play, X } from "lucide-react";
import { thumbUrl, videoSourceUrl } from "../api";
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
  const [request, setRequest] = useState<{ id: string; src: string } | null>(null);
  const player = useRef<HTMLVideoElement>(null);
  const video = request && assets.find(a => a.mediaKind === "video" &&
    a.id === request.id && videoSourceUrl(a) === request.src);
  const close = useCallback(() => setRequest(null), []);
  const open = useCallback((asset: Asset) => {
    setRequest({ id: asset.id, src: videoSourceUrl(asset) });
  }, []);
  useLayoutEffect(() => {
    if (request && !video) close();
  }, [request, video, close]);

  return {
    open, close, id: video?.id,
    state: () => videoState(video?.id, player.current),
    dialog: video && <VideoDialog key={request.src} asset={video} src={request.src} player={player} close={close} />,
  };
}

export function VideoDialog({ asset, src, player, close, from }: {
  asset: Asset; src: string; player: RefObject<HTMLVideoElement>; close: () => void;
  /** Continue a preview that was already open in the monitor. */
  from?: { at: number; play: boolean };
}) {
  const { defaultStyle } = useSubtitleCatalog();
  const dialog = useRef<HTMLDialogElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const [show, setShow] = useState(true);
  const [expanded, setExpanded] = useState(false);
  const [aspect, setAspect] = useState(16 / 9);
  const [time, setTime] = useState(0);
  const cues = useSourceCues(asset);
  const start = useRef(from ?? { at: 0, play: true });
  const [blocked, setBlocked] = useState(false);
  const [failed, setFailed] = useState(false);

  useLayoutEffect(() => {
    const panel = dialog.current!;
    panel.showModal();
    player.current?.focus({ preventScroll: true });
    return () => panel.close();
  }, [player]);

  useLayoutEffect(() => {
    const el = player.current;
    if (!el) return;
    let active = true;
    const { at, play } = start.current;
    if (at) el.addEventListener("loadedmetadata", () => { if (active) el.currentTime = at; }, { once: true });
    el.src = src;
    if (play) void el.play().catch(error => {
      if (!active || error.name === "AbortError") return;
      if (error.name === "NotAllowedError") setBlocked(true);
      else setFailed(true);
    });
    return () => {
      active = false;
      el.pause();
      el.removeAttribute("src");
      el.load();
    };
  }, [player, src]);

  // Fullscreen belongs to the picture and its styled overlay together. WKWebView
  // can disable the Fullscreen API, so also support filling the app window.
  useLayoutEffect(() => {
    const sync = () => setExpanded(document.fullscreenElement === stage.current);
    document.addEventListener("fullscreenchange", sync);
    return () => document.removeEventListener("fullscreenchange", sync);
  }, []);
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
    if (!el || !show || !cues.length) return;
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
  }, [player, show, cues]);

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
          poster={thumbUrl(asset.thumbFile) ?? undefined} onPlaying={() => setBlocked(false)}
          onLoadedMetadata={e => {
            const { videoWidth, videoHeight } = e.currentTarget;
            if (videoWidth && videoHeight) setAspect(videoWidth / videoHeight);
          }}
          onError={() => setFailed(true)} />
        {show && !!cues.length && <SubtitleOverlay cues={activeCues(cues, time)} time={time} style={defaultStyle} aspect={aspect} />}
        {expanded && <button type="button" aria-label="Exit fullscreen" title="Exit fullscreen (Esc)"
          onClick={toggleSize}><Minimize size={18} /></button>}
      </div>
      {failed ? <p role="alert">Unable to play the original video. Check that the file is available and your system supports its format and codec.</p>
        : blocked && <p role="status">Press Play to start the video.</p>}
    </dialog>
  );
}
