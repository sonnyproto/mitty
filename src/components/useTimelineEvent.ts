import { useCallback, useLayoutEffect, useRef } from "react";

// Timeline controls need the latest committed playhead and selection, but
// neither should invalidate every clip or rebind listeners on every frame.
export function useTimelineEvent<Args extends unknown[]>(handler: (...args: Args) => void) {
  const latest = useRef(handler);
  useLayoutEffect(() => { latest.current = handler; });
  return useCallback((...args: Args) => latest.current(...args), []);
}
