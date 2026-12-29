import { memo, useCallback, type MouseEvent, type PointerEvent, type PointerEventHandler } from "react";
import { Group, Link2, SquareArrowOutUpRight, VolumeX } from "lucide-react";
import { useProjectScope } from "../workspace/ProjectScope";
import { nestedClip, type ClipTree } from "../clipOutline";
import { FADE_GRIP_MIN_WIDTH, fadeGrips } from "../fadeDrag";
import { folderLabel } from "../storyTree";
import type { Asset, TimelineClip } from "../types";
import type { TimelineIndex, TimelineWindow } from "../timelineWindow";
import { timelineTimeAtX } from "../timeline";
import { shotMarks } from "../shots";
import { volumeLabel, type GainEdge } from "../volume";
import { visiblePart } from "../waveform";
import { ClipWaveform } from "./ClipWaveform";
import { useTimelineEvent } from "./useTimelineEvent";
import { useLaneItems } from "./useLaneItems";
import { FadeRamps } from "./TimelineFades";
import { VolumeLine } from "./TimelineVolume";
import { ShotMarks, ShotPictures, type SplitShot } from "./ShotMarks";
import { useShots } from "./useShots";
import { VideoPlayButton } from "./VideoPreview";

interface Actions {
  startDrag: (event: PointerEvent, clip: TimelineClip, mode: "move" | "trim-left" | "trim-right") => void;
  /** Absent where a timeline only shows its fades and volumes. */
  startGain?: (event: PointerEvent<HTMLElement>, clip: TimelineClip, edge: GainEdge) => void;
  resetVolume?: (clip: TimelineClip) => void;
  /** Present while the cuts inside each video are marked. */
  splitShot?: SplitShot;
  playVideo: (asset: Asset) => void;
  openClip: (name: string) => void;
}

interface GainHint {
  clip: TimelineClip;
  edge: GainEdge;
  /** Pointer position on the timeline, in pixels. */
  x?: number;
}

interface Props extends Actions {
  track: TimelineClip["track"];
  index: TimelineIndex<TimelineClip>;
  assets: ReadonlyMap<string, Asset>;
  nested: ClipTree;
  viewport: TimelineWindow;
  /** Drawn at any scroll position and with their timing from a drag. */
  pinned: readonly TimelineClip[];
  selected: ReadonlySet<string>;
  /** A press on empty track. */
  scrub: PointerEventHandler<HTMLDivElement>;
  /** Where a source from the bin would land on this lane. */
  drop?: { at: number; durationSec: number } | null;
  /** The fade or volume under the pointer, on this lane. */
  gain?: GainHint | null;
}

export const ClipLane = memo(function ClipLane({ track, index, assets, nested, viewport, pinned, selected, scrub, drop, gain, startDrag, startGain, resetVolume, splitShot, playVideo, openClip }: Props) {
  const focusable = useCallback((clip: TimelineClip) =>
    clip.track === "v1" && (!!nestedClip(clip.assetRelPath) || assets.get(clip.assetId)?.mediaKind === "video"), [assets]);
  const { items, ...focus } = useLaneItems(index, viewport, pinned, focusable);
  function resolve(e: MouseEvent, clip: TimelineClip) {
    if (clip.durationSec * viewport.scale >= 1) return clip;
    const el = e.currentTarget.closest<HTMLElement>(".tl-scroll")!;
    return index.hit(clip, timelineTimeAtX(e.clientX, el, viewport.scale), viewport.scale);
  }
  // Always hit-test the latest committed index without invalidating every
  // mounted clip's memoized actions when just one clip changes.
  const drag = useTimelineEvent<Parameters<Actions["startDrag"]>>((e, clip, mode) => {
    startDrag(e, resolve(e, clip), mode);
  });
  const doubleClick = useTimelineEvent((e: MouseEvent, clip: TimelineClip) => {
    const target = resolve(e, clip);
    const inner = nestedClip(target.assetRelPath);
    if (inner) {
      if (!(e.target as Element).closest("button")) openClip(inner);
      return;
    }
    if (e.target !== e.currentTarget) return;
    const source = assets.get(target.assetId);
    if (source?.mediaKind === "video") playVideo(source);
  });
  return <div className={`tl-track ${track === "v1" ? "tl-row-v" : "tl-row-a"}`} data-track={track} onPointerDown={scrub} {...focus}>
    {items.map(clip => {
      const inner = nestedClip(clip.assetRelPath);
      const [from, to] = visiblePart(clip, viewport);
      const shared = { clip, selected: selected.has(clip.id), scale: viewport.scale, startDrag: drag, startGain, resetVolume, splitShot, playVideo, openClip, doubleClick,
        from, to };
      if (!inner) return <Clip key={clip.id} {...shared} asset={assets.get(clip.assetId)} />;
      const first = nested.row(inner)?.firstVideoId;
      return <Clip key={clip.id} {...shared} inner={inner} asset={first ? assets.get(first) : undefined} />;
    })}
    {drop && <div className="tl-drop" style={{ left: drop.at * viewport.scale, width: drop.durationSec * viewport.scale }} />}
    {gain && <GainBubble {...gain} scale={viewport.scale} />}
  </div>;
});

// A nested clip has no asset of its own. Its first picture stands in for it.
const Clip = memo(function Clip({ clip, asset, inner, selected, scale, from, to, startDrag, startGain, resetVolume, splitShot, playVideo, openClip, doubleClick }: Actions & {
  clip: TimelineClip; asset?: Asset; inner?: string; selected: boolean; scale: number;
  from: number; to: number;
  doubleClick: (event: MouseEvent, clip: TimelineClip) => void;
}) {
  const { thumbUrl } = useProjectScope();
  const picture = clip.track === "v1";
  const width = clip.durationSec * scale;
  const video = picture && !inner && asset?.mediaKind === "video";
  const label = inner && folderLabel("act", inner);
  const smallVideo = video && width < 32;
  const thumb = picture && thumbUrl(asset?.thumbFile ?? null);
  const handles = width > 14;
  const found = useShots(splitShot && video ? asset : undefined);
  const shots = found && typeof found === "object" ? found : null;
  // Keep the name inside the first shot, clear of the next picture.
  const [cut] = shots ? shotMarks(clip, shots.cuts) : [];
  const nameWidth = cut === undefined ? undefined : cut * scale - 84;
  return <div data-lane-id={clip.id} data-asset-file={inner ? undefined : asset?.id} data-nested={inner}
    title={label ? `${label} · Double-click to open` : smallVideo ? `Double-click to play video · ${clip.assetRelPath}` : clip.assetRelPath}
    className={`tl-clip tl-clip-${clip.track}${inner ? " is-nested" : ""}${selected ? " is-selected" : ""}`}
    style={{ left: clip.startSec * scale, width }}
    onPointerDown={e => startDrag(e, clip, "move")}
    onDoubleClick={smallVideo || inner ? e => doubleClick(e, clip) : undefined}>
    {handles && <div className="tl-handle tl-handle-l" onPointerDown={e => startDrag(e, clip, "trim-left")} />}
    {thumb && width >= 2 && <img src={thumb} alt="" className="tl-clip-thumb" draggable={false} />}
    {shots && <ShotPictures clip={clip} shots={shots} scale={scale} from={from} to={to} />}
    {video && <VideoPlayButton asset={asset} onPlay={playVideo} inline />}
    {picture && inner && <button type="button" className="video-play" title={`Open ${label}`} aria-label={`Open ${label}`}
      onPointerDown={event => event.stopPropagation()} onClick={event => { event.stopPropagation(); openClip(inner); }}>
      <SquareArrowOutUpRight size={13} aria-hidden />
    </button>}
    {picture ? <FadeRamps clip={clip} /> : width >= 6 && to > from &&
      <ClipWaveform track={clip.track === "a2" ? "a2" : "a1"} asset={inner ? undefined : asset}
        inSec={clip.inSec} durationSec={clip.durationSec} fadeInSec={clip.fadeInSec} fadeOutSec={clip.fadeOutSec} volumeDb={clip.volumeDb} muted={clip.muted}
        from={from} to={to} scale={scale} />}
    {width > (picture ? 130 : 64) && !(nameWidth! < 40) && <div className="tl-clip-meta" style={{ maxWidth: nameWidth }}>
      {inner ? <Group size={12} aria-hidden /> : clip.linkId && <Link2 size={10} />}
      <span>{label ?? (asset?.name || clip.assetRelPath.split("/").pop())}</span>
      {clip.muted ? <span className="tl-clip-level" title="Muted"><VolumeX size={12} aria-label="Muted" /></span>
        : !!clip.volumeDb && <span className="tl-clip-level">{volumeLabel(clip.volumeDb)}</span>}
    </div>}
    {!picture && width >= 24 && <VolumeLine clip={clip} start={startGain} reset={resetVolume} />}
    {found === "loading" && <i className="tl-shot-scan" aria-hidden />}
    {shots && splitShot && <ShotMarks clip={clip} shots={shots} scale={scale} from={from} to={to} split={splitShot} />}
    {startGain && width >= FADE_GRIP_MIN_WIDTH && <FadeGripPair clip={clip} width={width} scale={scale} startGain={startGain} />}
    {handles && <div className="tl-handle tl-handle-r" onPointerDown={e => startDrag(e, clip, "trim-right")} />}
  </div>;
});

// Pointer only. `mitty cut fade` sets exact values.
function FadeGripPair({ clip, width, scale, startGain }: {
  clip: TimelineClip; width: number; scale: number; startGain: NonNullable<Actions["startGain"]>;
}) {
  const at = fadeGrips(clip, width, scale);
  return <>{(["in", "out"] as const).map(edge => <div key={edge} className={`tl-fade-grip is-${edge}`}
    style={{ left: at[edge] }} title={`Drag to fade ${edge}`}
    onPointerDown={e => startGain(e, clip, edge)} onDoubleClick={e => e.stopPropagation()} />)}</>;
}

function GainBubble({ clip, edge, x, scale }: GainHint & { scale: number }) {
  if (edge === "level") return <div className="tl-fade-bubble" style={{ left: x }}>{volumeLabel(clip.volumeDb ?? 0)}</div>;
  const left = clip.startSec * scale + fadeGrips(clip, clip.durationSec * scale, scale)[edge];
  const seconds = (edge === "in" ? clip.fadeInSec : clip.fadeOutSec) ?? 0;
  return <div className="tl-fade-bubble" style={{ left }}>Fade {edge} {seconds.toFixed(2)} s</div>;
}
