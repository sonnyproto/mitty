import { useLayoutEffect, useMemo, useRef, type CSSProperties } from "react";
import { highlightParts, subtitleOpacity } from "../subtitles";
import type { SubtitleCue, SubtitleStyle } from "../types";
import "./SubtitleOverlay.css";

export function subtitleFont(name: string) {
  return `"${name}", "Montserrat", "PingFang SC", "Microsoft YaHei", sans-serif`;
}

// Measure the actual letterboxed picture. Typesetting at the reference size
// prevents rounding of small line heights and outlines on a reduced monitor.
export function SubtitleOverlay({ cues, time, style, aspect = 16 / 9 }: {
  cues: SubtitleCue[]; time: number; style: SubtitleStyle; aspect?: number;
}) {
  const surface = useRef<HTMLDivElement>(null);
  const width = 1080 * aspect;
  useLayoutEffect(() => {
    const frame = surface.current!;
    const parent = frame.parentElement!;
    const resize = () => {
      const scale = Math.min(parent.clientWidth / width, parent.clientHeight / 1080);
      frame.style.transform = `translate(-50%, -50%) scale(${scale})`;
    };
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(parent);
    return () => observer.disconnect();
  }, [width]);

  // Stack simultaneous captions only where their boxes would intersect.
  useLayoutEffect(() => {
    const nodes = Array.from(surface.current!.children) as HTMLElement[];
    if (nodes.length < 2) return;
    const stack = () => {
      let top = 0;
      for (const node of nodes) {
        const bottom = Math.max(Number(node.dataset.bottom), top ? top + 0.4 * parseFloat(node.style.fontSize) : 0);
        node.style.bottom = bottom + "px";
        top = bottom + node.offsetHeight;
      }
    };
    stack();
    const observer = new ResizeObserver(stack);
    nodes.forEach(node => observer.observe(node));
    return () => {
      observer.disconnect();
      for (const node of nodes) node.style.bottom = node.dataset.bottom + "px";
    };
  }, [cues, style]);

  return <div ref={surface} className="subtitle-surface" style={{ width }}>
    {cues.map(cue => {
      const s = cue.style ?? style;
      const bottom = s.bottomPercent * 10.8;
      const css: CSSProperties = {
        bottom, color: s.color, fontFamily: subtitleFont(s.fontFamily), fontSize: s.fontSize,
        fontWeight: s.fontWeight, letterSpacing: s.letterSpacing,
        WebkitTextStroke: `${s.strokeWidth}px ${s.strokeColor}`,
        textShadow: s.shadowOpacity ? `0 .06em .12em rgba(0,0,0,${s.shadowOpacity})` : "none",
        opacity: subtitleOpacity(cue, s, time),
        backgroundColor: `rgba(0,0,0,${s.backgroundOpacity})`,
      };
      return <div className="subtitle-line" data-bottom={bottom} key={cue.id} style={css}>
        {s.animation === "highlight" ? <HighlightedWords text={cue.text} color={s.highlightColor}
          progress={(time - cue.startSec) / (cue.endSec - cue.startSec)} /> : cue.text}
      </div>;
    })}
  </div>;
}

function HighlightedWords({ text, color, progress }: { text: string; color: string; progress: number }) {
  const parts = useMemo(() => highlightParts(text), [text]);
  const active = Math.floor(progress * parts.filter(p => p.trim()).length);
  let word = 0;
  return <>{parts.map((part, i) => part.trim() && word++ === active
    ? <span key={i} style={{ color }}>{part}</span> : part)}</>;
}
