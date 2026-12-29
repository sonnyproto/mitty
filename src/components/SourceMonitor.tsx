import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { Captions, Maximize2, SquareArrowOutUpRight, Volume2, X } from "lucide-react";
import { useProjectActive, useProjectScope } from "../workspace/ProjectScope";
import { clipSource, type ClipTree } from "../clipOutline";
import { folderLabel } from "../storyTree";
import { activeCues, useSubtitleCatalog } from "../subtitles";
import type { Shot } from "../shots";
import type { Asset, EpisodeInfo } from "../types";
import { ClipPlayer } from "./ClipPlayer";
import { PlayerBar, type SourceHandle, type SourcePlayer } from "./PlayerBar";
import { SubtitleOverlay } from "./SubtitleOverlay";
import { useSourceCues, VideoDialog, videoState } from "./VideoPreview";

interface Request {
  kind: "video" | "audio" | "clip";
  /** Asset ID or clip name. */
  id: string;
  src: string;
  /** Play only this part of a video. */
  shot?: Shot;
  at: number;
  play: boolean;
  large?: boolean;
}

interface Options {
  assets: Map<string, Asset>;
  /** A voice closes when it leaves this list. */
  voices: Asset[];
  episode: EpisodeInfo;
  nested: ClipTree;
  label: (asset: Asset) => string;
  openClip: (name: string) => void;
}

// One player over the cut monitor for whatever is being auditioned: a video, a
// voice or another clip. It has its own clock and never moves the cut playhead.
export function useSourceMonitor({ assets, voices, episode, nested, label, openClip }: Options) {
  const { audioUrl, videoSourceUrl } = useProjectScope();
  const foreground = useProjectActive();
  const [request, setRequest] = useState<Request | null>(null);
  const [playing, setPlaying] = useState(false);
  const handle = useRef<SourceHandle>(null);
  const player = useRef<HTMLVideoElement>(null);
  const close = useCallback(() => setRequest(null), []);

  // Resolve against the current view so removing, replacing or filtering out
  // the source also tears down its player.
  let asset: Asset | undefined;
  if (request?.kind === "video") {
    const found = assets.get(request.id);
    if (found?.mediaKind === "video" && videoSourceUrl(found) === request.src) asset = found;
  } else if (request?.kind === "audio") {
    asset = voices.find(a => a.id === request.id && audioUrl(a.audioFile) === request.src);
  }
  const current = request && (asset || (request.kind === "clip" && episode.acts.includes(request.id))) ? request : null;
  useLayoutEffect(() => {
    if (request && !current) close();
  }, [request, current, close]);

  function start(next: Pick<Request, "kind" | "id" | "src" | "shot">, toggle: boolean) {
    if (!foreground) return;
    if (current?.kind === next.kind && current.id === next.id && current.src === next.src
      && current.shot?.startSec === next.shot?.startSec && handle.current) {
      if (toggle) handle.current.toggle();
      else handle.current.play();
    } else setRequest({ ...next, at: next.shot?.startSec ?? 0, play: true });
  }
  function open(source: Asset, toggle = false, shot?: Shot) {
    const src = source.mediaKind === "video" ? videoSourceUrl(source) : audioUrl(source.audioFile);
    if (src) start({ kind: source.mediaKind === "video" ? "video" : "audio", id: source.id, src, shot }, toggle);
  }
  function resize(large: boolean) {
    const el = player.current;
    // The larger view has the whole source and its own controls.
    setRequest(old => old && { ...old, shot: undefined, large, at: el?.currentTime ?? 0, play: !!el && !el.paused });
  }

  const name = current?.kind === "clip" ? folderLabel("act", current.id) : asset ? label(asset) : "";
  const key = current ? `${current.kind}:${current.id}:${current.src}:${current.shot?.startSec ?? ""}` : "";
  const shared = { handle, report: setPlaying };
  return {
    id: current?.id ?? null, shot: current?.shot?.startSec ?? null, playing: foreground && !!current && playing, modal: !!current?.large,
    open, close,
    openClip: (clip: string, toggle = false) => start({ kind: "clip", id: clip, src: "" }, toggle),
    toggle: () => handle.current?.toggle(),
    pause: () => handle.current?.pause(),
    videoState: () => current?.kind === "video" ? videoState(current.id, player.current) : null,
    state: () => current && {
      kind: current.kind, id: current.kind === "clip" ? clipSource(episode, current.id) : current.id,
      playing: foreground && playing, time: handle.current?.time() ?? current.at, ...current.shot && { shot: current.shot },
    },
    dialog: asset && current?.large && <VideoDialog key={key} asset={asset} src={current.src} player={player}
      from={current} close={() => resize(false)} />,
    view: current && !current.large && <section className="source-monitor" aria-label="Source preview" data-source={current.kind}>
      <header>
        <span className="source-tag">{current.shot ? "Shot" : "Source"}</span>
        <strong title={asset?.relPath ?? name}>{name}</strong>
        {current.kind === "clip" && <button type="button" title={`Open ${name}`} aria-label={`Open ${name}`}
          onClick={() => openClip(current.id)}><SquareArrowOutUpRight size={14} /></button>}
        {current.kind === "video" && <button type="button" title="Larger view" aria-label="Larger view"
          onClick={() => resize(true)}><Maximize2 size={14} /></button>}
        <button type="button" title="Back to the cut (Esc)" aria-label="Close source preview" aria-keyshortcuts="Escape"
          onClick={close}><X size={16} /></button>
      </header>
      {current.kind === "clip" ? <ClipPlayer key={key} episode={episode} name={current.id} version={nested.row(current.id)}
          assets={assets} {...shared} />
        : current.kind === "video" ? <VideoSource key={key} asset={asset!} from={current} player={player} {...shared} />
        : <VoiceSource key={key} asset={asset!} from={current} {...shared} />}
    </section>,
  };
}

interface MediaProps extends SourcePlayer {
  asset: Asset;
  from: Request;
}

// Stop inside the last frame of a shot, before the next one appears.
const STOP_SEC = 0.03;

// Follow the element's own clock. Only a deliberate seek moves it.
function useMedia(player: RefObject<HTMLMediaElement>, { asset, from, handle, report }: MediaProps) {
  const foreground = useProjectActive();
  const start = useRef({ at: from.at, play: from.play });
  const first = from.shot?.startSec ?? 0, last = from.shot?.endSec ?? null;
  const [time, setTime] = useState(from.at);
  const [length, setLength] = useState((asset.durationMs ?? 0) / 1000);
  const [playing, setPlaying] = useState(false);
  const [failed, setFailed] = useState(false);

  const play = useCallback(() => {
    const el = player.current;
    if (!foreground || !el) return;
    if (el.error) el.load();
    setFailed(false);
    if (last !== null && el.currentTime >= last - STOP_SEC) el.currentTime = first;
    void el.play().catch(reason => {
      // Closing or pausing interrupts a pending request. A blocked autoplay
      // leaves the Play button ready.
      if (player.current === el && !["AbortError", "NotAllowedError"].includes(reason.name)) setFailed(true);
    });
  }, [foreground, player, first, last]);
  const toggle = useCallback(() => {
    const el = player.current;
    if (!el) return;
    if (el.paused || el.ended) play();
    else el.pause();
  }, [player, play]);
  const seek = useCallback((at: number) => {
    const next = first + Math.min(at, last === null ? Infinity : last - first - STOP_SEC / 2);
    if (player.current) player.current.currentTime = next;
    setTime(next);
  }, [player, first, last]);

  useLayoutEffect(() => {
    if (!foreground) {
      start.current.play = false;
      setPlaying(false);
      return;
    }
    const el = player.current!;
    const { at, play: autoplay } = start.current;
    let frame = 0;
    const read = () => {
      cancelAnimationFrame(frame);
      if (last !== null && !el.paused && !el.seeking && el.currentTime >= last - STOP_SEC) {
        el.pause();
        if (el.currentTime >= last) el.currentTime = last - STOP_SEC / 2;
      }
      const running = !el.paused && !el.ended;
      setTime(el.currentTime);
      setPlaying(running);
      if (running) frame = requestAnimationFrame(read);
    };
    const loaded = () => {
      if (Number.isFinite(el.duration)) setLength(el.duration);
      if (at && !el.currentTime) el.currentTime = at;
    };
    const fail = () => { if (el.error) setFailed(true); };
    const events = ["play", "playing", "pause", "ended", "timeupdate", "seeked"];
    events.forEach(name => el.addEventListener(name, read));
    el.addEventListener("loadedmetadata", loaded);
    el.addEventListener("error", fail);
    el.src = from.src;
    if (autoplay) play();
    return () => {
      if (el.readyState >= 1) start.current.at = el.currentTime;
      cancelAnimationFrame(frame);
      events.forEach(name => el.removeEventListener(name, read));
      el.removeEventListener("loadedmetadata", loaded);
      el.removeEventListener("error", fail);
      el.pause();
      el.removeAttribute("src");
      el.load();
    };
  }, [foreground, from.src, player, play, last]);

  useImperativeHandle(handle, () => ({
    play, toggle, pause: () => player.current?.pause(),
    time: () => player.current?.readyState ? player.current.currentTime : start.current.at,
  }), [player, play, toggle]);
  useEffect(() => {
    report(playing);
    return () => report(false);
  }, [playing, report]);
  const duration = Math.max(0, (last ?? length) - first);
  // Resting inside the last frame is the end of the shot.
  const shown = last !== null && !playing && time >= last - STOP_SEC ? duration : Math.max(0, time - first);
  return { failed, toggle, time, bar: <PlayerBar playing={playing} time={shown} duration={duration} toggle={toggle} seek={seek} />,
    progress: duration ? shown / duration : 0 };
}

function VideoSource({ player, ...props }: MediaProps & { player: RefObject<HTMLVideoElement> }) {
  const { thumbUrl } = useProjectScope();
  const { asset } = props;
  const media = useMedia(player, props);
  const { defaultStyle } = useSubtitleCatalog();
  const cues = useSourceCues(asset);
  const [show, setShow] = useState(true);
  const [aspect, setAspect] = useState(16 / 9);
  return <>
    <div className="source-picture" data-asset-file={asset.id} onClick={media.toggle}>
      <video ref={player} playsInline aria-label={asset.name} poster={thumbUrl(asset.thumbFile) ?? undefined}
        onLoadedMetadata={e => {
          const { videoWidth, videoHeight } = e.currentTarget;
          if (videoWidth && videoHeight) setAspect(videoWidth / videoHeight);
        }} />
      {show && !!cues.length && <SubtitleOverlay cues={activeCues(cues, media.time)} time={media.time}
        style={defaultStyle} aspect={aspect} />}
      {media.failed && <p className="source-message" role="alert">
        Unable to play the original video. Check that the file is available and your system supports its format and codec.</p>}
    </div>
    {!!cues.length && <button type="button" className="source-captions" aria-label="Subtitles" aria-pressed={show}
      title={show ? "Hide subtitles" : "Show subtitles"} onClick={() => setShow(!show)}><Captions size={16} /></button>}
    {media.bar}
  </>;
}

const BARS = 72;

function VoiceSource(props: MediaProps) {
  const { asset } = props;
  const player = useRef<HTMLAudioElement>(null);
  const media = useMedia(player, props);
  const bars = useMemo(() => {
    const samples = asset.waveform ?? [];
    const count = Math.min(BARS, samples.length);
    return Array.from({ length: count }, (_, i) => Math.max(...samples.slice(
      Math.floor(i * samples.length / count), Math.floor((i + 1) * samples.length / count))));
  }, [asset.waveform]);
  return <>
    <audio ref={player} hidden />
    <div className="source-picture source-voice" data-asset-file={asset.id} onClick={media.toggle}>
      {bars.length ? <div className="source-wave" aria-hidden>
        {bars.map((peak, i) => <span key={i} data-played={i < media.progress * bars.length}
          style={{ height: `${Math.max(6, Math.round(peak * 100))}%` }} />)}
      </div> : <Volume2 size={40} aria-hidden />}
      {media.failed && <p className="source-message" role="alert">Playback failed. Check the file and try again.</p>}
    </div>
    {media.bar}
  </>;
}
