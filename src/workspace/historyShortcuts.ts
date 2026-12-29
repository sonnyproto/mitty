export type HistoryDirection = "undo" | "redo";

type Keys = Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey">;

export function historyShortcut(event: Keys): HistoryDirection | null {
  if (event.altKey || event.ctrlKey === event.metaKey) return null;
  const key = event.key.toLowerCase();
  if (key === "z") return event.shiftKey ? "redo" : "undo";
  return key === "y" && event.ctrlKey && !event.shiftKey ? "redo" : null;
}

export function modalOpen() {
  return document.body.inert || !!document.querySelector('dialog[open], [aria-modal="true"]');
}

export function blocksPageShortcut(event: KeyboardEvent, allowRepeat = false) {
  const target = event.target instanceof Element ? event.target : document.activeElement;
  return event.defaultPrevented || (!allowRepeat && event.repeat) || event.isComposing || event.keyCode === 229 ||
    !!target?.closest("input:not(.tl-zoom-range), textarea, select, [contenteditable], [role=textbox], .terminal-panel, dialog") ||
    modalOpen();
}
