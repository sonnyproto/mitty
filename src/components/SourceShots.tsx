import { useEffect, useRef, useState, type PointerEvent } from "react";
import { ChevronDown, ChevronUp, Pause, Plus } from "lucide-react";
import { useProjectScope } from "../workspace/ProjectScope";
import { seconds } from "../clipOutline";
import { MAX_PICTURES, shotsOf, stripPicture, type Shot } from "../shots";
import { UNKNOWN_SEC, type BinSource } from "../sourceDrag";
import type { Asset } from "../types";
import { useShots } from "./useShots";

const PREVIEWS = 3;

interface Props {
  asset: Asset;
  label: string;
  /** Start of the shot open in the monitor. */
  current: number | null;
  playing: boolean;
  onPreview: (asset: Asset, shot: Shot) => void;
  onDrag: (event: PointerEvent, source: BinSource) => void;
  onAppend: (asset: Asset, shot: Shot) => void;
  exportLabel: string;
}

// Shown under a video with more than one shot. Each can be played and placed
// on its own. Rows further down the list wait until they are scrolled into view.
export function SourceShots({ asset, label, current, playing, onPreview, onDrag, onAppend, exportLabel }: Props) {
  const { thumbUrl } = useProjectScope();
  const place = useRef<HTMLDivElement>(null);
  const [seen, setSeen] = useState(false);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (seen) return;
    const watch = new IntersectionObserver(entries => { if (entries.some(e => e.isIntersecting)) setSeen(true); }, { rootMargin: "80px" });
    watch.observe(place.current!);
    return () => watch.disconnect();
  }, [seen]);
  const shots = useShots(seen ? asset : undefined);
  const found = shots && typeof shots === "object" && shots.cuts.length ? shots : null;
  if (!found) return <div ref={place} className="bin-shots-place" />;

  const strip = thumbUrl(found.strip);
  const list = shotsOf(found, asset.durationMs ? asset.durationMs / 1000 : null);
  const picture = (i: number) => strip && i < MAX_PICTURES ? stripPicture(strip, i, list.length) : undefined;
  return <div ref={place} className="bin-shots" data-open={open}>
    <button type="button" className="bin-shots-head" aria-expanded={open} onClick={() => setOpen(!open)}
      aria-label={`${open ? "Hide" : "Show"} the ${list.length} shots of ${label}`}
      title={open ? "Hide the shots" : "Show each shot, to play or place it on its own"}>
      {!open && list.slice(0, PREVIEWS).map((shot, i) => <i key={shot.startSec} className="bin-shot-picture" style={picture(i)} />)}
      <span>{list.length} shots</span>
      {open ? <ChevronUp size={14} aria-hidden /> : <ChevronDown size={14} aria-hidden />}
    </button>
    {open && <ol aria-label={`Shots of ${label}`}>{list.map((shot, i) => {
      const name = `Shot ${i + 1}`;
      const active = current === shot.startSec, live = active && playing;
      const length = shot.endSec === null ? null : shot.endSec - shot.startSec;
      const add = `Append ${name.toLowerCase()} of ${label} to ${exportLabel}`;
      return <li key={shot.startSec} className="source-row">
        <button type="button" className={`cut-bin-item${active ? " is-open" : ""}`}
          aria-label={`${live ? "Pause" : "Play"} ${name.toLowerCase()} of ${label}`}
          title={`${live ? "Pause" : "Play"} only this shot\nDrag to the timeline`}
          onPointerDown={event => onDrag(event, { asset: asset.id, label: `${label} · ${name}`, kind: "video",
            durationSec: length ?? UNKNOWN_SEC, shot })}
          onClick={() => onPreview(asset, shot)}>
          <i className="bin-shot-picture" style={picture(i)}>{live && <Pause size={14} fill="currentColor" aria-hidden />}</i>
          <span className="cut-bin-name">{name}</span>
          {length !== null && <small>{seconds(length)}</small>}
        </button>
        <button type="button" className="bin-plus" title={add} aria-label={add}
          onKeyDown={event => { if (event.repeat && event.key === "Enter") event.preventDefault(); }}
          onClick={event => {
            if (event.detail) event.currentTarget.blur();
            onAppend(asset, shot);
          }}><Plus size={15} aria-hidden /></button>
      </li>;
    })}</ol>}
  </div>;
}
