import { useEditing } from "../control";
import { useDocumentHistory } from "../workspace/useDocumentHistory";
import { useCallback, useEffect, useRef, useState } from "react";

interface DraftViewProps {
  title: string;
  filePathLabel: string;
  content: string;
  onSave: (next: string) => void;
}

export function DraftView({
  title,
  filePathLabel,
  content,
  onSave,
}: DraftViewProps) {
  const [draft, setDraft] = useState(content);
  const [savedState, setSavedState] = useState<"saved" | "saving">("saved");
  useEditing(savedState === "saving");
  const queued = useRef<{ timer: number; save: () => void } | null>(null);

  // A debounced save is tied to its original act. Flush before changing
  // views and never replace text being typed with an older watcher response.
  const flush = useCallback(() => {
    const next = queued.current;
    if (!next) return;
    queued.current = null;
    window.clearTimeout(next.timer);
    next.save();
  }, []);

  useEffect(() => () => flush(), [filePathLabel, flush]);
  useEffect(() => {
    if (queued.current) return;
    setDraft(content);
    setSavedState("saved");
  }, [content, filePathLabel]);

  const handleChange = (val: string) => {
    setDraft(val);
    setSavedState("saving");
    if (queued.current) window.clearTimeout(queued.current.timer);
    queued.current = {
      timer: window.setTimeout(flush, 320),
      save: () => {
        onSave(val);
        setSavedState("saved");
      },
    };
  };

  const editor = useDocumentHistory(draft, handleChange);
  return (
    <div className="draft-page">
      <div className="draft-sheet" ref={editor.sheet}>
        <div className="draft-meta">
          <code title={filePathLabel}>{filePathLabel}</code>
          <span className="draft-status">
            {savedState === "saving" ? "Saving…" : "Synced"}
          </span>
        </div>
        <h1 className="draft-heading">{title}</h1>
        <textarea
          className="draft-editor" data-history-field="markdown"
          aria-label={title}
          placeholder={"Write scene beats, dialogue, shot prompts, or rough notes…\n\nEdits from Codex and Claude Code appear here automatically."}
          value={draft}
          onChange={event => editor.edit(event.target.value, event)}
          onBlur={flush}
        />
      </div>
    </div>
  );
}
