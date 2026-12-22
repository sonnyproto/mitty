import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import type { TimelineClip } from "./types";
import { fadeGain } from "./timeline";

type AudioRef = RefObject<HTMLAudioElement>;

// Position a streaming track only when the mapping changes, playback is
// toggled, or the user seeks. Continuous splits have the same source offset.
export function useCutAudio(ref: AudioRef, clip: TimelineClip | null, url: string | null,
  playing: boolean, playhead: number, seek: number) {
  const seeks = useRef(0);
  const [error, setError] = useState<string | null>(null);
  const position = useRef(playhead);
  useLayoutEffect(() => { position.current = playhead; }, [playhead]);
  const offset = clip ? clip.inSec - clip.startSec : 0;
  const pausedAt = playing ? null : playhead;
  const gain = clip ? fadeGain(playhead - clip.startSec, clip.durationSec, clip.fadeInSec, clip.fadeOutSec) : 1;

  // Adjust each decoder independently, including on paused seeks. Keep this
  // out of the alignment effect so a ramp never restarts or seeks the audio.
  useLayoutEffect(() => {
    const el = ref.current;
    if (el && el.volume !== gain) el.volume = gain;
  }, [ref, gain]);

  useLayoutEffect(() => {
    const el = ref.current;
    setError(null);
    if (!el || !url) return;
    const count = () => { seeks.current++; };
    const fail = () => {
      if (el.error) setError("Cannot load audio. Check the source file and codec.");
    };
    el.addEventListener("seeking", count);
    el.addEventListener("error", fail);
    el.src = url;
    return () => {
      el.removeEventListener("seeking", count);
      el.removeEventListener("error", fail);
      el.pause();
      el.removeAttribute("src");
      el.load();
    };
  }, [ref, url]);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !url) return;
    let active = true;
    if (!playing) el.pause();
    const align = () => {
      const target = Math.max(0, position.current + offset);
      if (Math.abs(el.currentTime - target) > 0.005) el.currentTime = target;
      if (playing && el.paused && target < el.duration) {
        // A pause or source change can interrupt a pending request. Never
        // retry it in a render loop or resume a source that has been replaced.
        setError(null);
        void el.play().catch(reason => {
          if (active && reason.name !== "AbortError") {
            setError("Audio playback failed. Check the source file and try again.");
          }
        });
      }
    };
    if (el.readyState >= 1) align();
    else el.addEventListener("loadedmetadata", align, { once: true });
    return () => {
      active = false;
      el.removeEventListener("loadedmetadata", align);
    };
  }, [ref, url, offset, playing, pausedAt, seek]);

  const state = () => {
    const el = ref.current;
    return el?.hasAttribute("src") ? {
      time: el.currentTime, gain: el.volume, seeks: seeks.current, paused: el.paused, error: el.error?.code ?? null,
    } : null;
  };
  return { state, error };
}

// The media clock drives the cut. Rendering can be irregular or suspended
// entirely, so also sample on native time updates and at the end of a track.
export function useCutClock(playing: boolean, seek: number, playhead: number, duration: number,
  a1: AudioRef, first: TimelineClip | null, a2: AudioRef, second: TimelineClip | null,
  advance: (at: number) => void, setPlaying: (playing: boolean) => void) {
  useLayoutEffect(() => {
    if (!playing) return;
    const tracks: { el: HTMLAudioElement; clip: TimelineClip }[] = [];
    if (first && a1.current) tracks.push({ el: a1.current, clip: first });
    if (second && a2.current) tracks.push({ el: a2.current, clip: second });
    tracks.sort((a, b) => a.clip.startSec - b.clip.startSec);
    let at = playhead;
    let last = performance.now();
    let done = false;
    function update() {
      if (done) return;
      const now = performance.now();
      const elapsed = Math.max(0, (now - last) / 1000);
      last = now;
      // Prefer the already-running track when another joins the mix. With
      // missing media or a gap, advance from elapsed time until audio returns.
      const clock = tracks.find(({ el }) => el.hasAttribute("src") &&
        !el.error && !el.ended && (!el.paused || el.readyState === 0));
      if (clock) {
        const { el, clip } = clock;
        if (el.seeking || el.readyState < 2) return;
        at = Math.max(at, clip.startSec + el.currentTime - clip.inSec);
      } else {
        at += elapsed;
      }
      // A delayed redraw must not skip into the middle of the next source.
      for (const { clip } of tracks) at = Math.min(at, clip.startSec + clip.durationSec);
      if (at >= duration) {
        done = true;
        setPlaying(false);
        advance(0);
      } else advance(at);
    }
    let frame = 0;
    function draw() {
      update();
      if (!done) frame = requestAnimationFrame(draw);
    }
    frame = requestAnimationFrame(draw);
    for (const { el } of tracks) {
      el.addEventListener("timeupdate", update);
      el.addEventListener("ended", update);
    }
    const wake = window.setInterval(() => {
      if (performance.now() - last > 100) update();
    }, 100);
    return () => {
      cancelAnimationFrame(frame);
      window.clearInterval(wake);
      for (const { el } of tracks) {
        el.removeEventListener("timeupdate", update);
        el.removeEventListener("ended", update);
      }
    };
    // playhead is the initial anchor. Subsequent updates come from the media
    // element until a seek or a change of active clips resets this clock.
  }, [playing, seek, duration, a1, first, a2, second, advance, setPlaying]);
}
