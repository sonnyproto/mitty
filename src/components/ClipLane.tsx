import { memo, useCallback, type MouseEvent, type PointerEvent, type PointerEventHandler } from "react";
import { Link2 } from "lucide-react";
import { thumbUrl } from "../api";
import type { Asset, TimelineClip } from "../types";
import type { TimelineIndex, TimelineWindow } from "../timelineWindow";
import { timelineTimeAtX } from "../timeline";
import { useTimelineEvent } from "./useTimelineEvent";
import { useLaneItems } from "./useLaneItems";
import { FadeRamps } from "./TimelineFades";
import { VideoPlayButton } from "./VideoPreview";

interface Actions {
  startDrag: (event: PointerEvent, clip: TimelineClip, mode: "move" | "trim-left" | "trim-right") => void;
  playVideo: (asset: Asset) => void;
}

interface Props extends Actions {
  track: TimelineClip["track"];
  index: TimelineIndex<TimelineClip>;
  assets: ReadonlyMap<string, Asset>;
  viewport: TimelineWindow;
  selected: readonly TimelineClip[];
  scrub: PointerEventHandler<HTMLDivElement>;
}

export const ClipLane = memo(function ClipLane({ track, index, assets, viewport, selected, scrub, startDrag, playVideo }: Props) {
  const focusable = useCallback((clip: TimelineClip) =>
    clip.track === "v1" && assets.get(clip.assetId)?.mediaKind === "video", [assets]);
  const { items, ...focus } = useLaneItems(index, viewport, selected, focusable);
  const active = new Set(selected);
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
    if (e.target !== e.currentTarget) return;
    const source = assets.get(resolve(e, clip).assetId);
    if (source?.mediaKind === "video") playVideo(source);
  });
  return <div className={`tl-track ${track === "v1" ? "tl-row-v" : "tl-row-a"}`} onPointerDown={scrub} {...focus}>
    {items.map(clip => <Clip key={clip.id} clip={clip} asset={assets.get(clip.assetId)} selected={active.has(clip)}
      scale={viewport.scale} startDrag={drag} playVideo={playVideo} doubleClick={doubleClick} />)}
  </div>;
});

const Clip = memo(function Clip({ clip, asset, selected, scale, startDrag, playVideo, doubleClick }: Actions & {
  clip: TimelineClip; asset?: Asset; selected: boolean; scale: number;
  doubleClick: (event: MouseEvent, clip: TimelineClip) => void;
}) {
  const picture = clip.track === "v1";
  const width = clip.durationSec * scale;
  const video = picture && asset?.mediaKind === "video";
  const smallVideo = video && width < 32;
  const thumb = picture && thumbUrl(asset?.thumbFile ?? null);
  const handles = width > 14;
  return <div data-lane-id={clip.id}
    title={smallVideo ? `Double-click to play video · ${clip.assetRelPath}` : clip.assetRelPath}
    className={`tl-clip tl-clip-${clip.track}${selected ? " is-selected" : ""}`}
    style={{ left: clip.startSec * scale, width }}
    onPointerDown={e => startDrag(e, clip, "move")}
    onDoubleClick={smallVideo ? e => doubleClick(e, clip) : undefined}>
    {handles && <div className="tl-handle tl-handle-l" onPointerDown={e => startDrag(e, clip, "trim-left")} />}
    {thumb && width >= 2 && <img src={thumb} alt="" className="tl-clip-thumb" draggable={false} />}
    {video && <VideoPlayButton asset={asset} onPlay={playVideo} />}
    {!picture && asset?.waveform && width >= 12 && <ClipWaveform samples={asset.waveform} width={width} />}
    <FadeRamps clip={clip} />
    {width > (picture ? 130 : 64) && <div className="tl-clip-meta">
      {clip.linkId && <Link2 size={10} />}
      <span>{asset?.name || clip.assetRelPath.split("/").pop()}</span>
    </div>}
    {handles && <div className="tl-handle tl-handle-r" onPointerDown={e => startDrag(e, clip, "trim-right")} />}
  </div>;
});

// Preserve peaks when the clip is too short to show every waveform bar.
const ClipWaveform = memo(function ClipWaveform({ samples, width }: { samples: number[]; width: number }) {
  const count = Math.min(samples.length, Math.max(1, Math.floor((width - 12) / 3)));
  return <div className="tl-clip-wf">
    {Array.from({ length: count }, (_, i) => {
      const start = Math.floor(i * samples.length / count);
      const end = Math.floor((i + 1) * samples.length / count);
      let peak = 0;
      for (let j = start; j < end; j++) peak = Math.max(peak, samples[j]);
      return <span key={i} style={{ height: `${Math.max(12, Math.round(peak * 90))}%` }} />;
    })}
  </div>;
});
