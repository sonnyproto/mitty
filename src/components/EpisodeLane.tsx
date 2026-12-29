import { memo, useLayoutEffect, useMemo, useRef, useState, type PointerEvent, type PointerEventHandler, type RefObject } from "react";
import { AudioLines, Clapperboard, GripVertical } from "lucide-react";
import { useProjectScope } from "../workspace/ProjectScope";
import { useEditing } from "../control";
import { episodeDrag, type episodeDrop } from "../episodeBlocks";
import { folderLabel, sectionOrder } from "../storyTree";
import { timelineTimeAtX } from "../timeline";
import type { TimelineIndex, TimelineWindow } from "../timelineWindow";
import type { ActSection, Asset, EpisodeInfo, ReorderActs } from "../types";
import { useLaneItems } from "./useLaneItems";
import { useTimelineEvent } from "./useTimelineEvent";
import "./EpisodeLane.css";

interface Props {
  episode: EpisodeInfo;
  sections: ActSection[];
  blocks: TimelineIndex<ActSection>;
  assets: Map<string, Asset>;
  current?: string;
  viewport: TimelineWindow;
  scroller: RefObject<HTMLDivElement>;
  scrub: PointerEventHandler<HTMLDivElement>;
  pause: () => void;
  seek: (time: number) => void;
  edit: (act: string) => void;
  reorder: ReorderActs;
}

interface Gesture {
  pointer: number; act: string; startX: number; moved: boolean;
  order: ReturnType<typeof episodeDrag>; frame?: number; x: number;
}
interface Preview { x: number; drop: ReturnType<typeof episodeDrop> }

export const EpisodeLane = memo(function EpisodeLane({ episode, sections, blocks, assets, current, viewport, scroller,
  scrub, pause, seek, edit, reorder }: Props) {
  const { thumbUrl } = useProjectScope();
  const names = useMemo(() => sectionOrder(episode, sections), [episode, sections]);
  const gesture = useRef<Gesture | null>(null);
  const [held, hold] = useState<ActSection | null>(null);
  const [preview, update] = useState<Preview | null>(null);
  const { scale } = viewport;
  const pinned = useMemo(() => held ? [held] : [], [held]);
  const { items, ...focus } = useLaneItems(blocks, viewport, pinned);
  useEditing(!!preview);

  function cancel(pointer: number) {
    const drag = gesture.current;
    if (!drag || drag.pointer !== pointer) return;
    if (drag.frame !== undefined) cancelAnimationFrame(drag.frame);
    gesture.current = null;
    hold(null);
    update(null);
  }
  useLayoutEffect(() => () => {
    if (gesture.current) cancel(gesture.current.pointer);
  }, [sections, episode.acts]);

  const hit = (block: ActSection, x: number) => blocks.hit(block, timelineTimeAtX(x, scroller.current!, scale), scale);
  const down = useTimelineEvent((e: PointerEvent<HTMLButtonElement>, block: ActSection) => {
    e.stopPropagation();
    if (e.button !== 0 || !e.isPrimary || gesture.current) return;
    pause();
    hold(block);
    const { act } = hit(block, e.clientX);
    gesture.current = { pointer: e.pointerId, act, startX: e.clientX, x: e.clientX, moved: false,
      order: episodeDrag(names, sections, act) };
    e.currentTarget.setPointerCapture(e.pointerId);
  });
  const moving = preview && held?.act;
  const buttons = useMemo(() => items.map(block => {
    const { act, startSec, durationSec, firstVideoId, clipCount, cueCount } = block;
    const label = folderLabel("act", act);
    const duration = Number(durationSec.toFixed(2)) + "s";
    const count = `${clipCount} ${clipCount === 1 ? "item" : "items"}` +
      (cueCount ? ` · ${cueCount} ${cueCount === 1 ? "subtitle" : "subtitles"}` : "");
    const poster = firstVideoId ? thumbUrl(assets.get(firstVideoId)?.thumbFile ?? null) : null;
    return <button key={act} type="button" className="episode-block" data-lane-id={act}
      title={`${label} · ${duration} · ${count}\nDrag to reorder · Double-click to edit`}
      aria-label={`${label}, ${duration}, ${count}`} aria-current={current === act ? "time" : undefined}
      data-moving={moving === act} style={{ left: startSec * scale, width: durationSec * scale }}
      onPointerDown={e => down(e, block)}
      onClick={e => { if (!e.detail) seek(startSec); }}
      onDoubleClick={e => edit(hit(block, e.clientX).act)}>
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
  }), [items, assets, current, moving, scale, down, seek, edit, blocks, scroller, thumbUrl]);

  return <div className="tl-track episode-lane" role="group" aria-label="Clips" onPointerDown={scrub} {...focus}
    onPointerMove={e => {
      const drag = gesture.current;
      if (!drag || drag.pointer !== e.pointerId || (!drag.moved && Math.abs(e.clientX - drag.startX) <= 3)) return;
      drag.moved = true;
      drag.x = e.clientX;
      drag.frame ??= requestAnimationFrame(() => {
        drag.frame = undefined;
        const el = scroller.current!;
        const bounds = el.getBoundingClientRect();
        if (drag.x < bounds.left + 18) el.scrollLeft -= 14;
        else if (drag.x > bounds.right - 18) el.scrollLeft += 14;
        const at = timelineTimeAtX(drag.x, el, scale);
        update({ x: at * scale, drop: drag.order?.drop(at) ?? null });
      });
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
      const drop = drag.order?.drop(at);
      if (drop) reorder(episode, drag.act, names[drop.index]);
    }}
    onLostPointerCapture={e => cancel(e.pointerId)}
    onPointerCancel={e => cancel(e.pointerId)}
    onKeyDown={e => { if (e.key === "Escape" && gesture.current) cancel(gesture.current.pointer); }}>
    {!blocks.items.length && <span className="episode-lane-empty">Add media to a clip to build the episode.</span>}
    {buttons}
    {preview?.drop && <div className="episode-drop" style={{ left: preview.drop.timeSec * scale }} />}
    {preview && held && <div className="episode-drag-label" style={{ left: preview.x }}>{folderLabel("act", gesture.current?.act ?? held.act)}</div>}
  </div>;
});
