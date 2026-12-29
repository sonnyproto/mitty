import { useEffect, useState, useSyncExternalStore } from "react";
import { Check, CircleAlert, ContactRound, Maximize2 } from "lucide-react";
import { noteTitle, type NoteSession, type ProjectMemory } from "../memory";
import { useEditing } from "../control";
import { useDocumentHistory } from "../workspace/useDocumentHistory";
import { profileOwner } from "../library";
import { descriptionOwner, descriptionTitle } from "../storyTree";
import { profileFields, ProfileFields } from "./ProfileFields";

export function MemoryView({ memory, session, onExpand }: {
  memory: ProjectMemory;
  session: NoteSession;
  onExpand?: () => void;
}) {
  const { doc, text, error, incoming, writing } = useSyncExternalStore(session.subscribe, session.snapshot);
  useEditing(session.dirty);

  useEffect(() => {
    void session.refresh();
    return () => { void memory.release(session); };
  }, [memory, session]);

  const editor = useDocumentHistory(text, value => session.edit(value), !!onExpand);
  const [markdown, setMarkdown] = useState(false);
  const owner = profileOwner(session.path);
  const story = descriptionOwner(session.path);
  const projectNote = !owner && !story;
  const form = owner && doc ? profileFields(text, owner.kind) : null;
  const title = story ? descriptionTitle(story.act) : noteTitle(session.path);
  const placeholder = !story ? "Write a note…" : story.act
    ? "In a few sentences, describe what happens, who is involved and why this clip matters."
    : "Summarize the story in a few sentences. What changes from the opening to the end?";
  const heading = form?.header.trim().replace(/^# /, "");
  const subtitle = heading?.startsWith(title + " · ") ? heading.slice(title.length + 3) : heading;
  const fullPath = doc?.source ?? (story ? title : doc?.legacy || owner ? session.path : "memory/" + session.path);
  const status = incoming ? "Review changes" : error ? "Sync failed" : !doc ? "Loading…"
    : session.dirty ? "Saving…" : doc.exists ? "Synced" : story ? "New description" : owner ? "New profile" : "Not found";
  return (
    <div className="draft-page memory-page">
      <div className="draft-sheet" ref={editor.sheet}
        onBlur={() => { if (!error) void session.flush(); }}
        onKeyDown={e => {
          if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
            e.preventDefault();
            if (!writing) void session.flush();
          }
        }}>
        <div className="draft-meta">
          {onExpand ? <span className="board-profile-label" title={fullPath}><ContactRound size={16} /> Profile</span>
            : <code title={fullPath}>{fullPath}</code>}
          <span className="memory-status" role="status">
            {status === "Synced" && <Check size={13} />} {status}
          </span>
          {onExpand && <button type="button" className="tb-btn tb-icon" title="Expand profile"
            aria-label="Expand profile" onClick={onExpand}><Maximize2 size={14} /></button>}
        </div>
        <div className="profile-heading">
          <h1 className="draft-heading">{title}</h1>
          {form && !onExpand && <button type="button" className="tb-btn" onClick={() => setMarkdown(!markdown)}>
            {markdown ? "Show fields" : "Edit Markdown"}
          </button>}
        </div>
        {subtitle && !markdown && subtitle !== title && (
          <div className="profile-subtitle">{subtitle}</div>
        )}
        {doc && !doc.exists && projectNote && (
          <div className="memory-note">This file was moved or removed. Choose a note in Memory.</div>
        )}
        {doc?.legacy && (
          <div className="memory-note">This note is still in the project root. Rename it to move it into memory/.</div>
        )}
        {doc?.exists && projectNote && doc.unlinked.length > 0 && (
          <div className="memory-note">To help agents find these notes, reference memory/ in {doc.unlinked.join(" and ")}.</div>
        )}
        {error && <div className="memory-issue" role="alert">
          <span>{error}</span>
          <div className="memory-choices">
            <button className="tb-btn" onClick={() => session.dirty && !incoming ? void session.flush() : void session.refresh()}>Retry</button>
            {session.dirty && !incoming && !writing && (
              <button className="tb-btn" onClick={() => session.discardFailedEdit()}>Discard unsaved edits</button>
            )}
          </div>
        </div>}
        {incoming && <div className="memory-issue" role="alert">
          <strong><CircleAlert size={15} /> {story ? "Description" : "Note"} {incoming.exists ? "changed on disk" : "moved or removed"}</strong>
          <p>Your edits are still below. Compare both versions before choosing which to save.</p>
          <details>
            <summary>View disk version</summary>
            <pre>{incoming.content || "(empty)"}</pre>
          </details>
          <div className="memory-choices">
            <button type="button" className="tb-btn" onClick={() => session.resolve(false)}>Use disk version</button>
            <button type="button" className="tb-btn tb-btn-ink" onClick={() => session.resolve(true)}>Save my version</button>
          </div>
        </div>}
        {form && !markdown ? <ProfileFields form={form} onEdit={editor.edit} /> :
        doc && (doc.exists || !projectNote || session.dirty) && <textarea
          aria-label={title}
          className="draft-editor" data-history-field="markdown"
          placeholder={placeholder}
          value={text}
          onChange={event => editor.edit(event.target.value, event)}
        />}
      </div>
    </div>
  );
}
