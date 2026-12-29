import { createRef, memo, useCallback, useLayoutEffect } from "react";
import { createPortal } from "react-dom";
import type { ProjectSnapshot } from "../types";
import { PageHistoryProvider } from "./pageHistory";
import { createProjectScope, ProjectActive, ProjectScope } from "./ProjectScope";
import { useProject, type WorkspaceControl } from "./useProject";
import { Workspace } from "./Workspace";

export function newTab(snapshot: ProjectSnapshot, created: boolean) {
  const scope = createProjectScope(snapshot);
  scope.element.addEventListener("play", event => {
    if (scope.element.inert && event.target instanceof HTMLMediaElement) event.target.pause();
  }, true);
  return {
    scope, created, workspace: createRef<WorkspaceControl>(),
    initial: snapshot as ProjectSnapshot | undefined,
    restore: undefined as (() => void) | undefined,
  };
}

export type Tab = ReturnType<typeof newTab>;
type Props = { tab: Tab; onHome: () => void };

// Only the mounted session retains the media index after the first commit.
const Session = memo(function Session({ tab, onHome }: Props) {
  const project = useProject(tab.initial!, tab.created, tab.workspace);
  useLayoutEffect(() => { tab.initial = undefined; }, [tab]);
  return <PageHistoryProvider>
    <Workspace project={project} control={tab.workspace} onHome={onHome} />
  </PageHistoryProvider>;
});

export const ProjectView = memo(function ProjectView({ tab, active, onHome }: Props & { active: boolean }) {
  const { scope } = tab;
  const attach = useCallback((host: HTMLDivElement | null) => {
    if (host) host.append(scope.element);
    else scope.element.remove();
  }, [scope]);
  useLayoutEffect(() => {
    scope.element.inert = !active || scope.refreshing;
    scope.element.setAttribute("aria-hidden", String(!active));
    if (!active) {
      scope.element.querySelectorAll("audio,video").forEach(media => (media as HTMLMediaElement).pause());
    }
  }, [scope, active]);
  return <>
    <div ref={attach} />
    {createPortal(<ProjectScope.Provider value={scope}>
      <ProjectActive.Provider value={active}>
        <Session tab={tab} onHome={onHome} />
      </ProjectActive.Provider>
    </ProjectScope.Provider>, scope.element)}
  </>;
});
