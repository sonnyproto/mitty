import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { useProjectScope } from "../workspace/ProjectScope";
import { activeHighlight, subtitleOpacity, useSubtitleCatalog } from "../subtitles";
import type { SubtitleCue, SubtitleHighlights, SubtitleStyle } from "../types";
import "./SubtitleOverlay.css";

export function subtitleFont(name: string) {
  return `"${name}", "Montserrat", "PingFang SC", "Microsoft YaHei", sans-serif`;
}

// Measure the actual letterboxed picture. Typesetting at the reference size
// prevents rounding of small line heights and outlines on a reduced monitor.
export function SubtitleOverlay({ cues, time, style, highlights, aspect = 16 / 9 }: {
  cues: SubtitleCue[]; time: number; style: SubtitleStyle; aspect?: number;
  highlights?: Record<string, SubtitleHighlights>;
}) {
  const { fadeSec } = useSubtitleCatalog();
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
        opacity: subtitleOpacity(cue, s, time, fadeSec),
        backgroundColor: `rgba(0,0,0,${s.backgroundOpacity})`,
      };
      return <div className="subtitle-line" data-bottom={bottom} key={cue.id} style={css}>
        {s.animation === "highlight" ? <HighlightedWords cue={cue} color={s.highlightColor} time={time}
          ranges={highlights && Object.hasOwn(highlights, cue.text) ? highlights[cue.text] : undefined} /> : cue.text}
      </div>;
    })}
  </div>;
}

function HighlightedWords({ cue, color, time, ranges }: {
  cue: SubtitleCue; color: string; time: number; ranges?: SubtitleHighlights;
}) {
  const { api } = useProjectScope();
  const { text } = cue;
  const { highlightEpsilon } = useSubtitleCatalog();
  const [draft, setDraft] = useState<{ text: string; ranges: SubtitleHighlights }>();
  // Saved words arrive with the cut. Ask once for changed draft text, never
  // on playback ticks or timing drags. Ignore stale replies while typing.
  useEffect(() => {
    if (ranges || !text) return;
    let current = true;
    const timer = setTimeout(() => {
      void api.subtitleHighlights(text).then(result => {
        if (current) setDraft({ text, ranges: result });
      }).catch(error => console.error("Subtitle preview failed", error));
    }, 60);
    return () => { current = false; clearTimeout(timer); };
  }, [api, text, ranges]);
  const words = ranges ?? (draft?.text === text ? draft.ranges : undefined);
  const active = words && activeHighlight(cue, time, words, highlightEpsilon);
  if (!active) return text;
  const [start, end] = active;
  return <>{text.slice(0, start)}<span style={{ color }}>{text.slice(start, end)}</span>{text.slice(end)}</>;
}
