import { blocksPageShortcut } from "../workspace/historyShortcuts.ts";

// A canvas selection survives focus moving into the sidebar. Delete should
// only act on that selection while the board itself is the keyboard target.
export function removeShotShortcut(event: KeyboardEvent, board: HTMLElement | null, workspace: HTMLElement) {
  if (!board || (event.key !== "Delete" && event.key !== "Backspace") ||
      event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || blocksPageShortcut(event, workspace)) return false;
  const target = event.target instanceof Element ? event.target : document.activeElement;
  return target === document.body || board.contains(target);
}
