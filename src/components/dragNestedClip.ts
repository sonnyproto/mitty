import { nestedClip } from "../clipOutline";
import { timelineTimeAtX } from "../timeline";
import type { ClipMove, TimelineClip } from "../types";

// A continuous sequence of whole children can be sorted without trimming.
// Show a single insertion bar while dragging. Rust validates the saved cut
// again on drop and moves the linked video and audio as one history step.
export function dragNestedClip(
  start: React.PointerEvent, clip: TimelineClip, parent: string, children: TimelineClip[],
  scroller: HTMLElement, scale: number, begin: () => () => void,
  seek: () => void, move: (intent: ClipMove) => void, done: () => void,
) {
  const name = nestedClip(clip.assetRelPath)!;
  const lane = (start.currentTarget as Element).closest<HTMLElement>(".tl-track")!;
  const origin = (start.currentTarget as Element).closest<HTMLElement>(".tl-clip")!;
  const marker = document.createElement("div");
  marker.className = "nested-insertion";
  const controller = new AbortController();
  const opts = { signal: controller.signal };
  let finish: (() => void) | undefined;
  let destination: ClipMove | undefined;
  function cancel() {
    controller.abort();
    marker.remove();
    origin.classList.remove("is-sorting");
    finish?.();
    done();
  }
  function locate(event: PointerEvent) {
    if (!finish) {
      if (Math.abs(event.clientX - start.clientX) <= 3) return;
      finish = begin();
      origin.classList.add("is-sorting");
      lane.append(marker);
    }
    const at = timelineTimeAtX(event.clientX, scroller, scale);
    let lo = 0, hi = children.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      const item = children[mid];
      if (item.startSec + item.durationSec / 2 <= at) lo = mid + 1;
      else hi = mid;
    }
    const before = children[lo], after = children[lo - 1];
    const target = nestedClip((before ?? after).assetRelPath)!;
    const valid = before !== clip && after !== clip;
    marker.hidden = !valid;
    marker.style.left = (before?.startSec ?? after.startSec + after.durationSec) * scale + "px";
    destination = valid ? { name, parent, target, targetParent: parent, placement: before ? "before" : "after" } : undefined;
  }
  window.addEventListener("pointermove", e => { if (e.pointerId === start.pointerId) locate(e); }, opts);
  window.addEventListener("pointerup", e => {
    if (e.pointerId !== start.pointerId) return;
    locate(e);
    cancel();
    if (!finish) seek();
    else if (destination) move(destination);
  }, opts);
  window.addEventListener("pointercancel", cancel, opts);
  window.addEventListener("blur", cancel, opts);
  window.addEventListener("keydown", e => {
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); cancel(); }
  }, { ...opts, capture: true });
  return { id: clip.id, cancel };
}
