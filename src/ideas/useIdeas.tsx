import { lazy, Suspense, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import type { Camera } from "../types";
import type { Project } from "../workspace/useProject";
import type { Navigation } from "../workspace/useNavigation";
import { usePageHistory } from "../workspace/pageHistory";
import { useProjectActive } from "../workspace/ProjectScope";
import { IdeasSidebar } from "./IdeasSidebar";

const IdeasPage = lazy(() => import("./IdeasPage"));

export function useIdeas(project: Project, navigation: Navigation) {
  const foreground = useProjectActive();
  const { ideas, ideaAssets } = project;
  const { nav, ideaBoardId, setIdeaBoardId, setSearch } = navigation;
  const visible = nav.kind === "ideas";
  const state = useSyncExternalStore(ideas.subscribe, ideas.snapshot);
  const [browse, setBrowse] = useState(false);
  const [busy, setBusy] = useState(false);
  const [gesture, setGesture] = useState(false);
  const cameras = useRef(new Map<string, Camera>());
  const active = state.boards.find(b => b.id === ideaBoardId) ?? state.boards[0];
  const locked = busy || gesture || state.conflict;

  useLayoutEffect(() => {
    if (!visible) {
      setGesture(false);
      setBrowse(false);
      return;
    }
    if (!foreground) return;
    const refresh = () => void ideas.refresh();
    refresh();
    window.addEventListener("focus", refresh);
    return () => {
      window.removeEventListener("focus", refresh);
      if (ideas.snapshot().dirty) void ideas.flush().catch(() => {});
    };
  }, [visible, foreground, ideas]);

  function choose(id: string) {
    setIdeaBoardId(id);
    setSearch("");
  }

  function step(direction: "undo" | "redo") {
    const before = ideas.snapshot().boards;
    ideas[direction]();
    // A project-wide undo may restore a deleted board or change another one.
    const next = ideas.snapshot().boards;
    const changed = next.find(b => !before.includes(b));
    if (changed && changed.id !== active?.id) choose(changed.id);
  }
  usePageHistory(visible && !locked ? {
    canUndo: state.canUndo, canRedo: state.canRedo, undo: () => step("undo"), redo: () => step("redo"),
  } : null);

  if (!visible) return null;
  return {
    title: active?.name,
    sidebar: <IdeasSidebar session={ideas} boards={state.boards} active={active} locked={locked}
      choose={choose} browse={() => setBrowse(true)} fileCount={ideaAssets.length} />,
    page: <div className="ideas-page">
      {(state.conflict || state.error) && <div role="alert" className="ideas-error">
        <span>{state.conflict ? "Ideas changed on disk. Choose which version to keep." : state.error}</span>
        {state.conflict ? <>
          <button type="button" className="tb-btn" onClick={() => void ideas.reload()}>Use disk version</button>
          <button type="button" className="tb-btn" onClick={() => void ideas.overwrite().catch(() => {})}>Keep my changes</button>
        </> : <button type="button" className="tb-btn"
          onClick={() => void (state.dirty ? ideas.flush() : ideas.refresh()).catch(() => {})}>Retry</button>}
      </div>}
      <Suspense fallback={<div className="sb-empty-hint" role="status">Loading canvas…</div>}>
        {active ? <IdeasPage project={project} board={active} navigation={navigation}
        browse={browse} closeBrowser={() => setBrowse(false)}
        cameras={cameras.current} busy={busy} setBusy={setBusy} locked={locked} setGesture={setGesture} />
        : state.loading && <div className="sb-empty-hint" role="status">Loading ideas…</div>}
      </Suspense>
    </div>,
  };
}
