import { useMemo, useState, type FocusEvent } from "react";
import type { TimelineIndex, TimelineWindow } from "../timelineWindow";
import type { ActSection, SubtitleCue, TimelineClip } from "../types";

// Preserve native Tab/Shift+Tab traversal across a window boundary. Retain
// the focused control and its two neighbours even if scrolling hides them.
export function useLaneItems<T extends TimelineClip | SubtitleCue | ActSection>(
  index: TimelineIndex<T>, viewport: TimelineWindow, pinned: readonly T[],
  focusable?: (item: T) => boolean,
) {
  const [focus, setFocus] = useState<string>();
  const visible = useMemo(() => index.visible(viewport), [index, viewport]);
  const neighbours = useMemo(() => {
    const item = index.get(focus);
    if (!item || !focus) return [];
    const result = [item];
    for (const step of [-1, 1]) {
      for (let i = index.position(focus) + step; index.items[i]; i += step) {
        if (!focusable || focusable(index.items[i])) {
          result.push(index.items[i]);
          break;
        }
      }
    }
    return result;
  }, [focus, index, focusable]);
  const items = useMemo(() => {
    // A selected item can be both focused and moving. Its tentative timing wins.
    const keep = neighbours.filter(item => !pinned.some(pin =>
      ("act" in item ? item.act : item.id) === ("act" in pin ? pin.act : pin.id)));
    return index.project(visible, keep.concat(pinned));
  }, [index, visible, neighbours, pinned]);
  return {
    items,
    onFocus(event: FocusEvent) {
      setFocus((event.target as Element).closest<HTMLElement>("[data-lane-id]")?.dataset.laneId);
    },
    onBlur() { setFocus(undefined); },
  };
}
