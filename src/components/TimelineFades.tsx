import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import { useEditing, type Edit } from "../control";
import { folderLabel } from "../storyTree";
import type { TimelineClip } from "../types";
import "./TimelineFades.css";

interface FadeActions {
  onEdit?: (edit: Edit) => void;
  act?: string;
  onOpenAct: (act: string) => void;
}

// Trimming can leave a value like 0.19999999999999998. Keep the original
// precision when editing only the other edge.
const displaySeconds = (value: number) => String(Number(value.toPrecision(12)));

export function TimelineFades({ clip, disabled, ...actions }: FadeActions & {
  clip: TimelineClip | null;
  disabled: boolean;
}) {
  const anchor = useRef<HTMLButtonElement>(null);
  const [target, setTarget] = useState<string | null>(null);
  const open = target === clip?.id;
  const track = clip?.track.toUpperCase();
  const label = track ? `${track} fades` : "Fades";
  return <>
    <button ref={anchor} type="button" className="tl-fades" disabled={!clip || disabled}
      aria-haspopup="dialog" aria-expanded={open} aria-label={label}
      title={clip ? `${actions.onEdit ? "Edit" : "View"} ${label}` : "Select a clip to adjust fades"}
      data-active={!!(clip?.fadeInSec || clip?.fadeOutSec)} onClick={() => clip && setTarget(clip.id)}>
      <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path d="M1 13 5 3h6l4 10" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
        <path d="M1 13h14" stroke="currentColor" strokeOpacity=".45" />
      </svg>
      <span>Fades</span>
      {track && <b>{track}</b>}
    </button>
    {open && clip && createPortal(
      <FadePanel key={[clip.id, clip.durationSec, clip.fadeInSec, clip.fadeOutSec].join("/")}
        anchor={anchor} clip={clip} close={() => setTarget(null)} {...actions} />, document.body
    )}
  </>;
}

function FadePanel({ clip, anchor, close, onEdit, act, onOpenAct }: FadeActions & {
  clip: TimelineClip;
  anchor: RefObject<HTMLButtonElement>;
  close: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const { durationSec, fadeInSec: savedIn = 0, fadeOutSec: savedOut = 0 } = clip;
  const [start, setStart] = useState(displaySeconds(savedIn));
  const [end, setEnd] = useState(displaySeconds(savedOut));
  const fadeInSec = start === displaySeconds(savedIn) ? savedIn : Number(start);
  const fadeOutSec = end === displaySeconds(savedOut) ? savedOut : Number(end);
  const total = fadeInSec + fadeOutSec;
  const changed = fadeInSec !== savedIn || fadeOutSec !== savedOut;
  const invalid = [start, end].some(s => !s || !Number.isFinite(Number(s)) || Number(s) < 0);
  // Match the timeline's allowance for rounding when 0.1 + 0.2 fills a 0.3s clip.
  const error = invalid ? "Enter zero or a positive duration."
    : total - durationSec > Number.EPSILON * durationSec ? `Both fades must fit within ${durationSec} s.` : "";

  useEditing(true);
  useLayoutEffect(() => {
    const panel = dialog.current!;
    const place = () => {
      const rect = anchor.current!.getBoundingClientRect();
      panel.style.left = `${Math.max(8, Math.min(rect.left, innerWidth - panel.offsetWidth - 8))}px`;
      panel.style.top = `${Math.max(8, rect.top - panel.offsetHeight - 8)}px`;
    };
    panel.showModal();
    place();
    const observer = new ResizeObserver(place);
    observer.observe(panel);
    window.addEventListener("resize", place);
    return () => {
      window.removeEventListener("resize", place);
      observer.disconnect();
      panel.close();
    };
  }, [anchor]);

  const track = clip.track.toUpperCase();
  const title = `${track} ${clip.track === "v1" ? "picture" : "audio"} fades`;
  return (
    <dialog ref={dialog} className="tl-fade-panel" aria-label={title}
      onCancel={e => { e.preventDefault(); close(); }} onKeyDown={e => e.stopPropagation()}
      onClick={e => { if (e.target === e.currentTarget) close(); }}>
      <form noValidate onSubmit={e => {
        e.preventDefault();
        if (!onEdit || !changed || error) return;
        onEdit({ op: "fade", clip: clip.id, fadeInSec, fadeOutSec });
        close();
      }}>
        <header><strong>{title}</strong><span>{durationSec} s</span></header>
        <div className="tl-fade-name" title={clip.assetRelPath}>{clip.assetRelPath.split("/").pop()}</div>
        {onEdit ? <>
          <FadeField label="Fade in" value={start} change={setStart} remaining={durationSec - fadeOutSec} />
          <FadeField label="Fade out" value={end} change={setEnd} remaining={durationSec - fadeInSec} />
          {error && <div role="alert">{error}</div>}
          <footer>
            <button type="button" className="tb-btn" onClick={() => { setStart("0"); setEnd("0"); }}>Reset</button>
            <button type="button" className="tb-btn" onClick={close}>Cancel</button>
            <button type="submit" className="tb-btn tb-btn-ink" disabled={!changed || !!error}>Apply</button>
          </footer>
        </> : <>
          <div className="tl-fade-values">Fade in {start} s · Fade out {end} s</div>
          <div>Episode is read-only.</div>
          <footer>
            <button type="button" className="tb-btn" onClick={close}>Close</button>
            {act && <button type="button" className="tb-btn tb-btn-ink" onClick={() => {
              close();
              onOpenAct(act);
            }}><span title={act}>Edit {folderLabel("act", act)}</span></button>}
          </footer>
        </>}
      </form>
    </dialog>
  );
}

function FadeField({ label, value, change, remaining }: {
  label: string;
  value: string;
  change: (value: string) => void;
  remaining: number;
}) {
  const max = Math.max(0, Number(remaining.toFixed(9)));
  return <div className="tl-fade-field">
    <span>{label}</span>
    <input type="range" aria-label={`${label} duration`} min={0} max={max} step={0.01}
      value={Math.min(Number(value), max)} disabled={!max} aria-valuetext={`${value} seconds`}
      onChange={e => change(e.currentTarget.value)} />
    <input type="number" aria-label={`${label} seconds`} min={0} max={max} step="any"
      value={value} onChange={e => change(e.currentTarget.value)} />
    <span>s</span>
  </div>;
}

export function FadeRamps({ clip: { fadeInSec = 0, fadeOutSec = 0, durationSec } }: { clip: TimelineClip }) {
  if (!fadeInSec && !fadeOutSec) return null;
  return <>
    {[fadeInSec, fadeOutSec].map((seconds, i) => seconds > 0 &&
      <svg key={i} className={`tl-fade-ramp ${i ? "is-out" : "is-in"}`} aria-hidden="true"
        width={`${100 * seconds / durationSec}%`} viewBox="0 0 100 10" preserveAspectRatio="none">
        <path d="M0 9 100 1v8Z" fill="currentColor" opacity=".18" />
        <path d="M0 9 100 1" stroke="currentColor" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
      </svg>)}
  </>;
}
