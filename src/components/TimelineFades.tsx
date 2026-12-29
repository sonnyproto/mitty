import type { TimelineClip } from "../types";
import "./TimelineFades.css";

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
