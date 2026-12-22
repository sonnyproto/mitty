import { useMemo, useRef, useState, type PointerEventHandler, type RefObject } from "react";
import { AudioLines, Clapperboard, GripVertical } from "lucide-react";
import { thumbUrl } from "../api";
import { useEditing } from "../control";
import { episodeBlocks, episodeDrop } from "../episodeBlocks";
import { folderLabel } from "../storyTree";
import { timelineTimeAtX } from "../timeline";
import type { ActSection, Asset, EpisodeInfo, ReorderActs, SubtitleCue, TimelineClip } from "../types";
import "./EpisodeLane.css";

interface Props {
  episode: EpisodeInfo;
  sections: ActSection[];
  clips: TimelineClip[];
  cues: SubtitleCue[];
  assets: Map<string, Asset>;
  current?: string;
  scale: number;
  scroller: RefObject<HTMLDivElement>;
  scrub: PointerEventHandler<HTMLDivElement>;
  pause: () => void;
  seek: (time: number) => void;
  edit: (act: string) => void;
  reorder: ReorderActs;
}

interface Gesture { pointer: number; act: string; startX: number; moved: boolean }
interface Preview { act: string; x: number; drop: ReturnType<typeof episodeDrop> }

export function EpisodeLane({ episode, sections, clips, cues, assets, current, scale, scroller,
  scrub, pause, seek, edit, reorder }: Props) {
  const blocks = useMemo(() => episodeBlocks(sections, clips, cues).filter(b => b.durationSec > 0),
    [sections, clips, cues]);
  const gesture = useRef<Gesture | null>(null);
  const [preview, update] = useState<Preview | null>(null);
  useEditing(!!preview);

  function cancel(pointer: number) {
    if (gesture.current?.pointer !== pointer) return;
    gesture.current = null;
    update(null);
  }

  return <div className="tl-track episode-lane" role="group" aria-label="Act cuts" onPointerDown={scrub}>
    {!blocks.length && <span className="episode-lane-empty">Add clips in an Act cut to build the episode.</span>}
    {blocks.map(block => {
      const { act, startSec, durationSec, firstVideoId, clipCount, cueCount } = block;
      const label = folderLabel("act", act);
      const duration = Number(durationSec.toFixed(2)) + "s";
      const count = `${clipCount} ${clipCount === 1 ? "clip" : "clips"}` +
        (cueCount ? ` · ${cueCount} ${cueCount === 1 ? "subtitle" : "subtitles"}` : "");
      const poster = firstVideoId ? thumbUrl(assets.get(firstVideoId)?.thumbFile ?? null) : null;
      return <button key={act} type="button" className="episode-block"
        title={`${label} · ${duration} · ${count}\nDrag to reorder · Double-click to edit`}
        aria-label={`${label}, ${duration}, ${count}`} aria-current={current === act ? "time" : undefined}
        data-moving={preview?.act === act} style={{ left: startSec * scale, width: durationSec * scale }}
        onPointerDown={e => {
          e.stopPropagation();
          if (e.button !== 0 || !e.isPrimary || gesture.current) return;
          pause();
          gesture.current = { pointer: e.pointerId, act, startX: e.clientX, moved: false };
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerMove={e => {
          const drag = gesture.current;
          if (!drag || drag.pointer !== e.pointerId || (!drag.moved && Math.abs(e.clientX - drag.startX) <= 3)) return;
          drag.moved = true;
          const viewport = scroller.current!;
          const bounds = viewport.getBoundingClientRect();
          if (e.clientX < bounds.left + 18) viewport.scrollLeft -= 14;
          else if (e.clientX > bounds.right - 18) viewport.scrollLeft += 14;
          const at = timelineTimeAtX(e.clientX, viewport, scale);
          update({ act, x: at * scale, drop: episodeDrop(episode.acts, sections, drag.act, at) });
        }}
        onPointerUp={e => {
          const drag = gesture.current;
          if (!drag || drag.pointer !== e.pointerId) return;
          cancel(e.pointerId);
          const at = timelineTimeAtX(e.clientX, scroller.current!, scale);
          if (!drag.moved) {
            if (Math.abs(e.clientX - drag.startX) <= 3) seek(at);
            return;
          }
          const drop = episodeDrop(episode.acts, sections, drag.act, at);
          if (drop) reorder(episode, episode.acts.indexOf(drag.act), drop.index);
        }}
        onLostPointerCapture={e => cancel(e.pointerId)}
        onPointerCancel={e => cancel(e.pointerId)}
        onKeyDown={e => { if (e.key === "Escape" && gesture.current) cancel(gesture.current.pointer); }}
        onClick={e => { if (!e.detail) seek(startSec); }}
        onDoubleClick={() => edit(act)}>
        <span className="episode-block-cover">
          {poster ? <img src={poster} alt="" draggable={false} /> :
            firstVideoId ? <Clapperboard size={21} /> : <AudioLines size={21} />}
        </span>
        <span className="episode-block-info">
          <strong>{label}</strong>
          <span>{duration}</span>
          <small>{count}</small>
        </span>
        <GripVertical size={14} aria-hidden />
      </button>;
    })}
    {preview?.drop && <div className="episode-drop" style={{ left: preview.drop.timeSec * scale }} />}
    {preview && <div className="episode-drag-label" style={{ left: preview.x }}>{folderLabel("act", preview.act)}</div>}
  </div>;
}
