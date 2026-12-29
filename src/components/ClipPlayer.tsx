import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useProjectActive, useProjectScope } from "../workspace/ProjectScope";
import { extraVoices, useCutAudio, useCutClock } from "../cutPlayback";
import { activeCues } from "../subtitles";
import { activeClip, fadeGain, nextSpanIndex } from "../timeline";
import type { Asset, CutState, EpisodeInfo, TimelineClip } from "../types";
import { ExtraVoice } from "./ExtraVoice";
import { PlayerBar, type SourcePlayer } from "./PlayerBar";
import { LayerStack, type LayerDiagnostics } from "./ShotLayers";
import { SubtitleOverlay } from "./SubtitleOverlay";

interface Props extends SourcePlayer {
  episode: EpisodeInfo;
  name: string;
  /** Changes whenever the clip outline is read again. */
  version: unknown;
  assets: Map<string, Asset>;
}

// Play another clip without opening it. The cut on the timeline keeps its own
// snapshot, native session and playhead.
export function ClipPlayer({ episode: { id, implicitRoot }, name, version, ...stage }: Props) {
  const { api } = useProjectScope();
  const foreground = useProjectActive();
  // A late preview_cut reply must not restart a preview after a tab switch.
  const [requested, setPlaying] = useState(foreground);
  useLayoutEffect(() => {
    if (!foreground) setPlaying(false);
  }, [foreground]);
  const [view, setView] = useState<CutState | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let current = true;
    api.previewCut(id, implicitRoot, name).then(next => {
      if (!current) return;
      setView(next);
      setError(null);
    }, reason => { if (current) setError(String(reason)); });
    return () => { current = false; };
  }, [api, id, implicitRoot, name, version]);

  if (error) return <p className="source-message" role="alert">{error}</p>;
  if (!view) return <p className="source-message" role="status">Loading clip…</p>;
  if (!view.playback.durationSec) return <p className="source-message" role="status">This clip is empty.</p>;
  return <ClipStage view={view} {...stage} playing={foreground && requested} setPlaying={setPlaying} />;
}

const ignore = () => {};

function ClipStage({ view, assets, handle, report, playing, setPlaying }: SourcePlayer & {
  view: CutState; assets: Map<string, Asset>; playing: boolean; setPlaying: (playing: boolean) => void;
}) {
  const { clipAudioUrl } = useProjectScope();
  const foreground = useProjectActive();
  const { program, layers, subtitles, highlights } = view;
  const plan = program?.playback ?? view.playback;
  const clips = program?.clips ?? view.cut.clips;
  const duration = view.playback.durationSec;
  const [playhead, advance] = useState(0);
  const [seek, setSeek] = useState(0);
  const a1 = useRef<HTMLAudioElement>(null);
  const a2 = useRef<HTMLAudioElement>(null);
  const monitor = useRef<HTMLVideoElement>(null);
  const diagnostics = useRef<LayerDiagnostics>(null);
  const goTo = useCallback((time: number) => {
    setSeek(n => n + 1);
    advance(time);
  }, []);
  const toggle = () => setPlaying(!playing);
  useImperativeHandle(handle, () => ({
    play: () => setPlaying(true), pause: () => setPlaying(false), toggle, time: () => playhead,
  }));
  useEffect(() => {
    report(playing);
    return () => report(false);
  }, [playing, report]);

  const active = (track: TimelineClip["track"]) => activeClip(clips, plan, track, playhead);
  const picture = active("v1"), first = active("a1"), second = active("a2");
  const gain = (clip: TimelineClip | null) => fadeGain(clip, playhead, plan.envelopes);
  const source = (clip: TimelineClip | null) => foreground ? clipAudioUrl(clip, assets) : null;
  const one = useCutAudio(a1, first, source(first), playing, playhead, seek, gain(first));
  const two = useCutAudio(a2, second, source(second), playing, playhead, seek, gain(second));
  useCutClock(playing, seek, playhead, duration, a1, first, a2, second, advance, setPlaying);

  const span = plan.v1[nextSpanIndex(plan.v1, playhead)];
  const next = useMemo(() => {
    if (!span) return null;
    const shot = clips[span[2]];
    return { shot, at: span[0], layers: layers[shot.id] };
  }, [span, clips, layers]);
  const shown = useMemo(() => picture ? layers[picture.id] ?? [] : [], [picture, layers]);
  const cues = activeCues(subtitles.cues, playhead);
  const problem = one.error ?? two.error ?? program?.problems[0];

  return <>
    <audio ref={a1} hidden />
    <audio ref={a2} hidden />
    {foreground && extraVoices(program, playhead).map(({ track, clip }) => <ExtraVoice key={track} clip={clip} source={source(clip)}
      playing={playing} playhead={playhead} seek={seek} gain={gain(clip)} />)}
    <div className="source-picture" onClick={toggle}>
      {/* Layer positions are percentages of the 16:9 frame. */}
      <div className="source-frame">
        <LayerStack shot={picture} layers={shown} assets={assets} opacity={picture ? gain(picture) : 0}
          monitorRef={monitor} next={next} diagnostics={diagnostics} select={ignore} edit={ignore}
          playhead={playhead} playing={playing} />
        {!!cues.length && <SubtitleOverlay cues={cues} time={playhead} style={subtitles.style} highlights={highlights} />}
      </div>
      {problem && <p className="source-problem" role="status">{problem}</p>}
    </div>
    <PlayerBar playing={playing} time={playhead} duration={duration} toggle={toggle} seek={goTo} />
  </>;
}
