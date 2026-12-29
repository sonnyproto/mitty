import { useLayoutEffect, useRef } from "react";
import { useEditing } from "../control";
import { useProjectActive } from "../workspace/ProjectScope";

// A modal escapes its parent's visibility and makes the entire window inert.
// Defer notices produced by background work until their project is visible.
export function useProjectDialog({ selectInput = false } = {}) {
  const active = useProjectActive();
  const ref = useRef<HTMLDialogElement>(null);
  useEditing(active);
  useLayoutEffect(() => {
    if (!active) return;
    const panel = ref.current!;
    panel.showModal();
    if (selectInput) panel.querySelector("input")?.select();
    return () => panel.close();
  }, [active, selectInput]);
  return ref;
}
