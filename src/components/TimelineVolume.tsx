import type { PointerEvent } from "react";
import type { TimelineClip } from "../types";
import { lineHeight, type GainEdge } from "../volume";
import "./TimelineVolume.css";

/** The volume of one clip, across its waveform. */
export function VolumeLine({ clip, start, reset }: {
  clip: TimelineClip;
  start?: (event: PointerEvent<HTMLElement>, clip: TimelineClip, edge: GainEdge) => void;
  reset?: (clip: TimelineClip) => void;
}) {
  const { volumeDb = 0, muted } = clip;
  return <div className="tl-volume">
    <div className="tl-volume-line" data-muted={!!muted} data-changed={volumeDb !== 0} data-fixed={!start}
      style={{ bottom: `${100 * lineHeight(volumeDb)}%` }}
      title={start ? "Drag up or down to change the volume. Double-click for the original level." : undefined}
      onPointerDown={start && (e => start(e, clip, "level"))}
      onDoubleClick={reset && (e => { e.stopPropagation(); reset(clip); })} />
  </div>;
}
