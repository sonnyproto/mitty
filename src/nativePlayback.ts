import { useProjectActive, useProjectScope } from "./workspace/ProjectScope";
import { listen } from "@tauri-apps/api/event";
import { useLayoutEffect, useRef, useState } from "react";

interface PlayerSample {
  seq: number;
  time: number;
  playing: boolean;
  status: "loading" | "ready" | "ended" | "error";
  error?: string;
  width?: number;
  height?: number;
  seeks: number;
}

type Rect = Pick<DOMRect, "x" | "y" | "width" | "height">;
type Intent = { time: number; playing: boolean; seek: number };

// WKWebView sits above AVPlayerLayer. Keep the two opaque surfaces around the
// picture aligned even when the sidebar, terminal or inspector changes size.
function observeFrame(frame: HTMLElement, move: (rect: Rect) => void) {
  const layout = frame.closest<HTMLElement>(".cut-layout")!;
  let last: Rect | undefined;
  let observing = true;
  const measure = () => {
    if (!observing) return;
    const { x, y, width, height } = frame.getBoundingClientRect();
    for (const surface of [document.body, layout]) {
      const bounds = surface.getBoundingClientRect();
      const inset = [y - bounds.y, bounds.right - x - width, bounds.bottom - y - height, x - bounds.x];
      surface.style.setProperty("--monitor-inset", inset.map(n => n + "px").join(" "));
    }
    if (last && last.x === x && last.y === y && last.width === width && last.height === height) return;
    last = { x, y, width, height };
    move(last);
  };
  const observer = new ResizeObserver(measure);
  for (let el: HTMLElement | null = frame; el; el = el.parentElement) observer.observe(el);
  measure();
  return () => {
    observing = false;
    observer.disconnect();
    document.body.style.removeProperty("--monitor-inset");
    layout.style.removeProperty("--monitor-inset");
  };
}

interface Player {
  change(intent: Intent): void;
  sample: PlayerSample | null;
}

export function useNativePlayback(token: string | undefined, audioOnly: boolean, time: number, playing: boolean, seek: number,
  duration: number, advance: (time: number) => void, rewind: () => void) {
  const { api } = useProjectScope();
  const foreground = useProjectActive();
  const frame = useRef<HTMLDivElement>(null);
  const current = useRef<Player | null>(null);
  const [failure, setFailure] = useState<{ plan: string; error: string }>();
  const [ready, setReady] = useState(false);
  // Without a plan the old session and the transparent monitor opening are
  // released in the layout cleanup, before another tab can acquire them.
  const plan = foreground && token && failure?.plan !== token ? token : undefined;

  useLayoutEffect(() => {
    if (!plan) return;
    const session = crypto.getRandomValues(new Uint32Array(4)).join("-");
    let seq = 0;
    let intent = { time, playing, seek };
    let displayed = time;
    // A DOM composite needs only the native clock and mix. Keep the native
    // surface hidden and do not measure or alter the window background.
    let rect: Rect = { x: 0, y: 0, width: 0, height: 0 };
    let opened = false;
    let animation = 0;
    let pausedAtClock = false;
    let timeout = 0;
    let unsubscribe: (() => void) | undefined;
    setReady(false);

    const fail = (error: unknown) => {
      if (current.current !== player) return;
      setFailure({ plan, error: String(error) });
    };
    function waitForClock() {
      window.clearTimeout(timeout);
      timeout = window.setTimeout(() => fail("Native player did not respond"), 8000);
    }
    function send(command: object) {
      void api.invokeProject("native_playback", { command: { session, ...command } }).catch(fail);
    }
    const player: Player = {
      sample: null,
      change(next) {
        const reposition = next.seek !== intent.seek;
        if (!reposition && next.playing === intent.playing) return;
        cancelAnimationFrame(animation);
        pausedAtClock = !reposition && !next.playing;
        intent = next;
        displayed = next.time;
        player.sample = null;
        if (next.playing && next.time >= duration) return rewind();
        waitForClock();
        if (opened) send({ op: "transport", seq: ++seq, time: next.time, playing: next.playing, seek: reposition });
      },
    };
    current.current = player;
    const disconnect = audioOnly ? undefined : observeFrame(frame.current!, next => {
      rect = next;
      if (opened) send({ op: "rect", rect });
    });

    // Subscribe before opening, including for paused first frames and very
    // short clips. Never open a session whose view has already gone away.
    waitForClock();
    const subscription = listen<PlayerSample & { session: string }>("native-playback", ({ payload }) => {
      if (current.current !== player || payload.session !== session || payload.seq !== seq) return;
      const { session: _, ...sample } = payload;
      cancelAnimationFrame(animation);
      player.sample = sample;
      if (sample.status === "error") return fail(sample.error ?? "Native playback failed");
      if (sample.status === "ended") return rewind();
      if (sample.status !== "ready") return;
      window.clearTimeout(timeout);
      setReady(true);
      if (!intent.playing) {
        // Explicit seeks can be beyond the last frame. Preserve the pointer's
        // timeline value even if the player clamps its own position.
        if (pausedAtClock && !sample.playing) advance(sample.time);
        return;
      }
      // The player reports every 100ms. Refresh captions and the ruler locally
      // between samples, freezing if the decoder stalls. Hidden windows can
      // suspend animation frames, so publish each actual sample immediately.
      const anchor = performance.now();
      function draw() {
        const dt = sample.playing ? (performance.now() - anchor) / 1000 : 0;
        displayed = Math.max(displayed, Math.min(duration, sample.time + Math.min(dt, 0.15)));
        advance(displayed);
        if (sample.playing && dt < 0.15 && displayed < duration) animation = requestAnimationFrame(draw);
      }
      draw();
    });
    void subscription.then(unlisten => {
      if (current.current !== player) return unlisten();
      opened = true;
      send({ op: "open", seq, plan, rect, time: intent.time, playing: intent.playing });
      unsubscribe = unlisten;
    }).catch(fail);

    return () => {
      current.current = null;
      cancelAnimationFrame(animation);
      window.clearTimeout(timeout);
      unsubscribe?.();
      disconnect?.();
      if (opened) send({ op: "close" });
    };
    // A plan owns one session across all playhead and transport updates.
  }, [api, plan, audioOnly, duration, advance, rewind]);

  // Sample time only on a transport action. Normal playback must not issue
  // commands in response to the player's own clock.
  useLayoutEffect(() => {
    current.current?.change({ time, playing, seek });
  }, [playing, seek]);

  return {
    frame, active: !!plan, picture: !!plan && !audioOnly, ready,
    state: () => current.current?.sample ?? (token && failure?.plan === token
      ? { status: "error", error: failure.error } : null),
  };
}
