import { useLayoutEffect, useReducer, useRef, useState } from "react";
import { modalOpen, type HistoryDirection } from "./historyShortcuts";
import type { PageHistory } from "./pageHistory";
import { useProjectActive, useProjectScope } from "./ProjectScope";

type Field = HTMLInputElement | HTMLTextAreaElement;
type Typing = { field: Field; before: string; after: string; value: string };

function isNativeField(element: EventTarget | null): element is Field {
  return (element instanceof HTMLTextAreaElement || element instanceof HTMLInputElement) &&
    !element.readOnly && !element.closest(".terminal-panel, dialog, [data-history-field]") &&
    element.matches("textarea, input:is([type=text], [type=search], [type=number], :not([type]))");
}

// WebKit and Chromium can keep one undo queue across unrelated inputs. A
// toolbar command must never walk past this field's current typing session.
export function useNativeHistory() {
  const scope = useProjectScope();
  const active = useProjectActive();
  const typing = useRef<Typing | null>(null);
  const [composing, setComposing] = useState(false);
  const [, refresh] = useReducer(n => n + 1, 0);
  useLayoutEffect(() => {
    if (!active) return;
    const root = scope.element;
    const focus = () => { setComposing(false); refresh(); };
    const start = () => setComposing(true);
    const end = () => setComposing(false);
    const before = (event: InputEvent) => {
      const field = event.target;
      if (!isNativeField(field)) return;
      const last = typing.current;
      if (event.inputType === "historyUndo" || event.inputType === "historyRedo") {
        if (field !== document.activeElement || last?.field !== field || last.value !== field.value ||
          field.value === (event.inputType === "historyUndo" ? last.before : last.after)) event.preventDefault();
      } else if (last?.field !== field || last.value !== field.value) {
        typing.current = { field, before: field.value, after: field.value, value: field.value };
      }
    };
    const input = (event: Event) => {
      const last = typing.current;
      if (!last || last.field !== event.target) {
        typing.current = null;
        return;
      }
      last.value = last.field.value;
      const type = (event as InputEvent).inputType;
      if (type !== "historyUndo" && type !== "historyRedo") last.after = last.value;
      refresh();
    };
    root.addEventListener("focusin", focus);
    root.addEventListener("focusout", focus);
    root.addEventListener("compositionstart", start);
    root.addEventListener("compositionend", end);
    root.addEventListener("beforeinput", before, true);
    root.addEventListener("input", input, true);
    return () => {
      root.removeEventListener("focusin", focus);
      root.removeEventListener("focusout", focus);
      root.removeEventListener("compositionstart", start);
      root.removeEventListener("compositionend", end);
      root.removeEventListener("beforeinput", before, true);
      root.removeEventListener("input", input, true);
    };
  }, [active, scope]);

  const field = active && scope.element.contains(document.activeElement) ? document.activeElement : null;
  const last = typing.current;
  const current = last?.field === field && last.field.value === last.value;
  const run = (direction: HistoryDirection) => {
    if (current && document.activeElement === field && !modalOpen(scope.element)) document.execCommand(direction);
  };
  const native: PageHistory | null = isNativeField(field) ? {
    canUndo: current && field.value !== last.before && document.queryCommandEnabled("undo"),
    canRedo: current && field.value !== last.after && document.queryCommandEnabled("redo"),
    undo: () => run("undo"), redo: () => run("redo"),
  } : null;
  return { native, composing };
}
