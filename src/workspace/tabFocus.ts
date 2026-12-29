// Keep focus with its editor. Changing tabs is a real blur so deferred writes
// are committed, but a later activation can continue the selection in place.
export function rememberFocus(panel: HTMLElement) {
  const field = document.activeElement;
  if (!(field instanceof HTMLElement) || !panel.contains(field)) return;
  const text = field instanceof HTMLTextAreaElement || field instanceof HTMLInputElement ? field : null;
  const start = text?.selectionStart, end = text?.selectionEnd, direction = text?.selectionDirection;
  const top = field.scrollTop, left = field.scrollLeft;
  const selection = field.isContentEditable ? window.getSelection() : null;
  const range = selection?.rangeCount ? selection.getRangeAt(0).cloneRange() : null;
  field.blur();
  return () => {
    if (!panel.contains(field) || panel.inert) return;
    field.focus({ preventScroll: true });
    if (text && start != null && end != null) text.setSelectionRange(start, end, direction ?? undefined);
    if (range && selection && field.contains(range.commonAncestorContainer)) {
      selection.removeAllRanges();
      selection.addRange(range);
    }
    field.scrollTop = top;
    field.scrollLeft = left;
  };
}
