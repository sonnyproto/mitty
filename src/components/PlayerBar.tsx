import type { Ref } from "react";
import { Pause, Play } from "lucide-react";
import { formatTimecode } from "../api";

/** What the bin, keyboard and CLI can ask of whichever source is open. */
export interface SourceHandle {
  play: () => void;
  pause: () => void;
  toggle: () => void;
  time: () => number;
}

export interface SourcePlayer {
  handle: Ref<SourceHandle>;
  report: (playing: boolean) => void;
}

export function PlayerBar({ playing, time, duration, toggle, seek }: {
  playing: boolean; time: number; duration: number; toggle: () => void; seek: (time: number) => void;
}) {
  const at = Math.min(time, duration);
  const label = `${formatTimecode(at)} / ${formatTimecode(duration)}`;
  return <div className="source-bar">
    <button type="button" aria-label={playing ? "Pause preview" : "Play preview"} disabled={!duration} onClick={toggle}>
      {playing ? <Pause size={14} fill="currentColor" /> : <Play size={14} fill="currentColor" />}
    </button>
    <input type="range" className="source-seek" aria-label="Preview position" aria-valuetext={label}
      min={0} max={duration || 1} step={0.01} value={at} disabled={!duration}
      onChange={e => seek(Number(e.target.value))} />
    <span className="timecode">{label}</span>
  </div>;
}
