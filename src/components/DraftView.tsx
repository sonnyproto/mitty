import { useEffect, useRef, useState } from "react";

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
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    setDraft(content);
    setSavedState("saved");
  }, [content, filePathLabel]);

  const handleChange = (val: string) => {
    setDraft(val);
    setSavedState("saving");
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
    }
    timerRef.current = window.setTimeout(() => {
      onSave(val);
      setSavedState("saved");
    }, 320);
  };

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
    };
  }, []);

  return (
    <div className="draft-page">
      <div className="draft-sheet">
        <div className="draft-meta">
          <code>{filePathLabel}</code>
          <span className="draft-status">
            {savedState === "saving" ? "Saving…" : "Synced"}
          </span>
        </div>
        <h1 className="draft-heading">{title}</h1>
        <textarea
          className="draft-editor"
          placeholder={`Write scene beats, dialogue ideas, shot prompts, or rough notes…\n\nClaude Code can edit ${filePathLabel} directly and changes appear live.`}
          value={draft}
          onChange={(e) => handleChange(e.target.value)}
        />
      </div>
    </div>
  );
}
