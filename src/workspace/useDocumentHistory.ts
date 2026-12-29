import { useLayoutEffect, useRef, useState, type ChangeEvent } from "react";
import { DocumentHistory, type Caret } from "./documentHistory";
import { modalOpen, type HistoryDirection } from "./historyShortcuts";
import { usePageHistory } from "./pageHistory";
import { useProjectScope } from "./ProjectScope";

function caret(field: HTMLTextAreaElement): Caret {
  return { field: field.dataset.historyField!, start: field.selectionStart, end: field.selectionEnd };
}

export function useDocumentHistory(text: string, change: (text: string) => void, embedded = false) {
  const scope = useProjectScope();
  const [history] = useState(() => new DocumentHistory(text));
  const sheet = useRef<HTMLDivElement>(null);
  const before = useRef<Caret>();
  const restore = useRef<Caret>();
  const step = (direction: HistoryDirection) => {
    if (history.text !== text || modalOpen(scope.element)) return;
    const next = history.step(direction);
    if (!next) return;
    restore.current = next.caret;
    change(next.text);
  };
  usePageHistory({
    canUndo: history.text === text && history.canUndo,
    canRedo: history.text === text && history.canRedo,
    undo: () => step("undo"), redo: () => step("redo"),
  }, embedded);

  useLayoutEffect(() => {
    history.sync(text);
    const point = restore.current;
    restore.current = undefined;
    if (!point) return;
    const fields = sheet.current!.querySelectorAll<HTMLTextAreaElement>("textarea[data-history-field]");
    const field = Array.from(fields).find(item => item.dataset.historyField === point.field);
    field?.focus({ preventScroll: true });
    field?.setSelectionRange(point.start, point.end);
  }, [text, history]);

  useLayoutEffect(() => {
    const root = sheet.current!;
    const capture = (event: InputEvent) => {
      const field = event.target;
      if (!(field instanceof HTMLTextAreaElement)) return;
      // Native Edit menu and accessibility actions can arrive without keydown.
      if (event.inputType === "historyUndo" || event.inputType === "historyRedo") {
        event.preventDefault();
        if (field === document.activeElement && !event.isComposing) {
          step(event.inputType === "historyUndo" ? "undo" : "redo");
        }
      } else before.current = caret(field);
    };
    const boundary = () => history.breakGroup();
    root.addEventListener("beforeinput", capture);
    root.addEventListener("compositionstart", boundary);
    root.addEventListener("focusout", boundary);
    return () => {
      root.removeEventListener("beforeinput", capture);
      root.removeEventListener("compositionstart", boundary);
      root.removeEventListener("focusout", boundary);
    };
  });

  function edit(next: string, event: ChangeEvent<HTMLTextAreaElement>) {
    const input = event.nativeEvent as InputEvent;
    const after = caret(event.currentTarget);
    history.edit(next, before.current ?? after, after, input.inputType, input.timeStamp);
    before.current = undefined;
    change(next);
  }
  return { sheet, edit };
}
