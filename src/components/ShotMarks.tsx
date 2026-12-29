import { Scissors } from "lucide-react";
import { useProjectScope } from "../workspace/ProjectScope";
import { MAX_PICTURES, shotMarks, shotSpans, stripPicture, type Shots } from "../shots";
import type { TimelineClip } from "../types";

/** Splits one clip at one cut. The time counts from the start of the clip. */
export type SplitShot = (clip: TimelineClip, offsetSec: number) => void;

interface Props {
  clip: TimelineClip;
  shots: Shots;
  scale: number;
  /** Visible part of the clip, in seconds from its start. */
  from: number;
  to: number;
}

// Every shot opens with its own picture, so one long take reads as several.
export function ShotPictures({ clip, shots, scale, from, to }: Props) {
  const { thumbUrl } = useProjectScope();
  const strip = thumbUrl(shots.strip);
  if (!strip || !shots.cuts.length) return null;
  return <>{shotSpans(clip, shots.cuts).filter(span => span.picture < MAX_PICTURES && span.to >= from && span.from <= to)
    .map(span => <i key={span.picture} className="tl-shot-picture" aria-hidden
      style={{ left: span.from * scale, maxWidth: (span.to - span.from) * scale, ...stripPicture(strip, span.picture, shots.cuts.length + 1) }} />)}</>;
}

const BUTTON_PX = 24;

// The scissors split only where they stand. The line lets the pointer through,
// so clicking beside them still selects and seeks.
export function ShotMarks({ clip, shots, scale, from, to, split }: Props & { split: SplitShot }) {
  let taken = -Infinity;
  return <>{shotMarks(clip, shots.cuts).map(at => {
    const x = at * scale;
    // Zoom in to reach a cut whose button would cover its neighbour.
    const room = x - taken >= BUTTON_PX;
    if (room) taken = x;
    if (at < from || at > to) return null;
    return <span key={at} className="tl-shot-cut" style={{ left: x }}>
      {room && <button type="button" className="tl-shot-mark" title="Split here, between two shots"
        aria-label={`Split at the cut ${at.toFixed(2)} seconds into this clip`}
        onPointerDown={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()}
        onClick={event => {
          event.stopPropagation();
          // The second half of a double-click has nothing left to split.
          if (event.detail < 2) split(clip, at);
        }}><Scissors size={13} aria-hidden /></button>}
    </span>;
  })}</>;
}
