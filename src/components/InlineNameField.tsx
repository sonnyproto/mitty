import { useLayoutEffect, useRef, useState } from "react";

export function folderNameError(name: string, siblings: string[], current?: string, label = (id: string) => id) {
  const value = label(name).toLowerCase();
  if (siblings.some(id => id !== current && label(id).toLowerCase() === value)) return "That name is already in use.";
  return /^[.]|[\\/:*?"<>|]/.test(name) ? "Use a valid folder name." : "";
}

interface Props {
  className: string;
  label: string;
  initial?: string;
  placeholder?: string;
  submitLabel?: string;
  cancelInitialOnBlur?: boolean;
  resolve: (input: string) => { name: string; error: string };
  onSave: (name: string) => void | Promise<void>;
  onCancel: () => void;
}

// Enter, blur and Escape can occur in the same turn. Only the first can
// finish the edit. A failed asynchronous save leaves the field editable.
export function InlineNameField({
  className, label, placeholder, initial = "", submitLabel, cancelInitialOnBlur, resolve, onSave, onCancel,
}: Props) {
  const input = useRef<HTMLInputElement>(null);
  const finished = useRef(false);
  const [value, setValue] = useState(initial);
  const [failure, setFailure] = useState("");
  const trimmed = value.trim();
  const result = resolve(trimmed);
  const error = trimmed && (result.error || failure);
  const finish = async (cancel = false) => {
    if (finished.current) return;
    finished.current = true;
    if (cancel || error || !trimmed || !result.name) return onCancel();
    try {
      await onSave(result.name);
    } catch (err) {
      finished.current = false;
      setFailure(String(err));
      input.current?.focus();
    }
  };
  useLayoutEffect(() => {
    input.current?.focus();
    input.current?.select();
    input.current?.scrollIntoView({ block: "nearest" });
  }, []);

  return (
    <form className={className} onSubmit={event => {
      event.preventDefault();
      if (!error && (trimmed || !submitLabel)) void finish();
    }}>
      <input ref={input} className="sb-create-input" value={value}
        aria-label={label} placeholder={placeholder} aria-invalid={!!error}
        title="Enter to save, Escape to cancel"
        onChange={event => { setValue(event.target.value); setFailure(""); }}
        onBlur={submitLabel ? undefined : () => void finish(cancelInitialOnBlur && trimmed === initial)}
        onKeyDown={event => {
          if (event.key === "Escape" && !event.nativeEvent.isComposing) {
            event.preventDefault();
            void finish(true);
          }
        }} />
      {error && <div className="tree-error" role="alert">{error}</div>}
      {submitLabel && <footer>
        <button type="button" className="tb-btn" onClick={() => void finish(true)}>Cancel</button>
        <button type="submit" className="tb-btn tb-btn-ink" disabled={!trimmed || !!error}>{submitLabel}</button>
      </footer>}
    </form>
  );
}
