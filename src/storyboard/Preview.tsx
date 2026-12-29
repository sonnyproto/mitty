import { memo, useLayoutEffect, useState } from "react";
import { useProjectActive } from "../workspace/ProjectScope";
import { Pause, Play, SkipBack, SkipForward, VolumeX, X } from "lucide-react";
import { Still, sourceKey, aspectOf } from "./Still";
import { DrawingLayer } from "./Marks";
import { PreviewImages } from "./previewImages";
import type { Asset, StoryboardFrame, StoryboardShot } from "../types";
import { useProjectDialog } from "../components/useProjectDialog";
import { frameAt, shotLabel, timecode, type sequence } from "./sequence";

interface PreviewProps {
  shots: StoryboardShot[];
  images: Map<string, Asset>;
  timing: ReturnType<typeof sequence>;
  close: () => void;
}

// Key each slot by the image revision, not the playhead. At the cut the
// standby image becomes visible with its existing decoded pixels and request.
const PreviewFrames = memo(function PreviewFrames({ images, shot, frame, next }: {
  images: Map<string, Asset>; shot: StoryboardShot; frame: StoryboardFrame; next?: string | null;
}) {
  const [loader] = useState(() => new PreviewImages());
  const path = frame === "end" ? shot.endImagePath! : shot.imagePath;
  const paths = next && next !== path && images.has(next) ? [path, next] : [path];
  return <>{paths.map((name, i) => {
    const asset = images.get(name ?? "");
    return <div key={sourceKey(asset)} className="board-frame" hidden={i > 0}>
      <Still asset={asset} path={name} loader={loader} preview>
        {i === 0 && !!shot.marks?.length &&
          <DrawingLayer shot={shot} frame={frame} aspect={aspectOf(asset)} />}
      </Still>
    </div>;
  })}</>;
});

export function Preview({ shots, images, timing, close }: PreviewProps) {
  const foreground = useProjectActive();
  const ref = useProjectDialog();
  const { duration, indexAt, starts } = timing;
  const [time, setTime] = useState(0);
  const [playing, setPlaying] = useState(true);
  const index = indexAt(time);
  const shot = shots[index];
  const frame = frameAt(shot, time - starts[index]);
  function seek(ms: number) {
    setPlaying(false);
    setTime(ms);
  }
  function toggle() {
    if (time >= duration) setTime(0);
    setPlaying(!playing);
  }

  useLayoutEffect(() => {
    if (!foreground) {
      setPlaying(false);
      return;
    }
    if (!playing) return;
    const start = performance.now() - time;
    let frame: number;
    const tick = () => {
      const ms = Math.floor(performance.now() - start);
      setTime(Math.min(duration, ms));
      if (ms >= duration) setPlaying(false);
      else frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [foreground, playing, duration]);

  return <dialog ref={ref} className="board-preview" aria-label="Storyboard preview"
    onCancel={e => { e.preventDefault(); close(); }} onKeyDown={e => {
      e.stopPropagation();
      if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
      if (e.key === " ") {
        e.preventDefault();
        if (!e.repeat) toggle();
      } else if (!(e.target instanceof HTMLInputElement)) {
        if (e.key === "ArrowLeft" && index) seek(starts[index - 1]);
        if (e.key === "ArrowRight" && index + 1 < shots.length) seek(starts[index + 1]);
      }
    }}>
    <header>
      <strong>{shotLabel(timing.numbers[index])}</strong>
      <VolumeX size={16} aria-label="Silent preview" />
      <button aria-label="Close preview" onClick={close}><X size={19} /></button>
    </header>
    <PreviewFrames images={images} shot={shot} frame={frame}
      next={frame === "start" && shot.endImagePath || shots[index + 1]?.imagePath} />
    <footer>
      <button aria-label="Previous shot" disabled={!index} onClick={() => seek(starts[index - 1])}>
        <SkipBack size={16} />
      </button>
      <button aria-label={playing ? "Pause" : "Play"} aria-keyshortcuts="Space" onClick={toggle}>
        {playing ? <Pause size={18} fill="currentColor" /> : <Play size={18} fill="currentColor" />}
      </button>
      <button aria-label="Next shot" disabled={index + 1 === shots.length} onClick={() => seek(starts[index + 1])}>
        <SkipForward size={16} />
      </button>
      <input type="range" min={0} max={duration} step={1} value={Math.min(time, duration)}
        aria-label="Preview time" aria-valuetext={timecode(time)} onChange={e => seek(e.target.valueAsNumber)} />
      <code>{timecode(time)} / {timecode(duration)}</code>
    </footer>
  </dialog>;
}
