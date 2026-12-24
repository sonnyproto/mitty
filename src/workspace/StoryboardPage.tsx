import { useEffect, useSyncExternalStore } from "react";
import { Storyboard } from "../components/Storyboard";
import { DrawingProvider } from "../storyboard/Marks";
import { useEditing } from "../control";
import type { EpisodeInfo } from "../types";
import type { StoryboardSession } from "./storyboardSession";
import type { Project } from "./useProject";

export function StoryboardPage({ session, project: { storyboards, assets }, episode }: {
  session: StoryboardSession;
  project: Project;
  episode: EpisodeInfo;
}) {
  const { view, dirty, error, incoming } = useSyncExternalStore(session.subscribe, session.snapshot);
  useEditing(dirty);
  useEffect(() => {
    void session.refresh();
    return () => { void storyboards.release(session); };
  }, [session, storyboards]);

  const issue = error ?? (incoming ? "Storyboard changed on disk. Your unsaved shots are still shown below." : null);
  return (
    <div className="storyboard-page" onKeyDown={event => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
        event.preventDefault();
        void session.flush();
      }
    }}>
      {issue && <div className="memory-issue" role="alert">
        <strong>{issue}</strong>
        {incoming && <details>
          <summary>Compare with saved shots</summary>
          <pre>{JSON.stringify(incoming.shots, null, 2)}</pre>
        </details>}
        <div className="memory-choices">
          {incoming ? <button className="tb-btn" onClick={() => void session.keepLocal()}>Save my version</button>
            : <button className="tb-btn" onClick={() => void session.retry()}>Retry</button>}
          {dirty && <button className="tb-btn" onClick={() => void session.refresh(true)}>Discard unsaved edits</button>}
        </div>
      </div>}
      {view ? (
        <div className="storyboard-stage">
          <DrawingProvider session={session}>
            <Storyboard episode={episode} act={session.actId} assets={assets} shots={view.shots}
              onChange={session.edit} saving={dirty && !issue} error={issue} />
          </DrawingProvider>
        </div>
      ) : !issue && <div role="status" className="sb-empty-hint">Loading storyboard…</div>}
    </div>
  );
}
