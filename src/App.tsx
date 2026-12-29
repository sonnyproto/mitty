import { useRef, useState } from "react";
import { flushSync } from "react-dom";
import { open } from "@tauri-apps/plugin-dialog";
import { api } from "./api";
import { ProjectsHome } from "./components/ProjectsHome";
import { saving, useDesktopControl } from "./control";
import { PageHistoryProvider } from "./workspace/pageHistory";
import { useRecentProjects } from "./workspace/preferences";
import { useProject } from "./workspace/useProject";
import { Workspace } from "./workspace/Workspace";
import { homeState } from "./workspace/workspaceCommands";

export function App() {
  const { project, open: publishProject, close, workspace } = useProject();
  const { recentProjects, recordRecent, handleRemoveRecent } = useRecentProjects();
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const opening = useRef(false);

  async function openProjectAt(path: string, create: boolean) {
    if (opening.current) throw new Error("A project is already opening.");
    if (workspace.current) throw new Error("Close the current project before switching.");
    opening.current = true;
    try {
      const snapshot = await saving(create ? api.createNewProject(path) : api.openProject(path));
      // The next desktop command must see the new tree, even on a rapid reopen.
      flushSync(() => {
        setErrorBanner(null);
        publishProject(snapshot, create);
        recordRecent(snapshot.projectRoot);
      });
      return { projectRoot: snapshot.projectRoot };
    } finally {
      opening.current = false;
    }
  }

  async function openFromHome(path: string, create = false) {
    try { await openProjectAt(path, create); } catch (err) { setErrorBanner(String(err)); }
  }

  async function handleOpenFolder() {
    try {
      setErrorBanner(null);
      const selected = await open({
        directory: true,
        multiple: false,
        title: "Open Mitty Project Folder",
      });
      if (!selected || Array.isArray(selected)) return;
      await openFromHome(selected);
    } catch (err) {
      setErrorBanner(String(err));
    }
  }

  useDesktopControl(cmd => {
    const root = project?.projectRoot;
    if (cmd.type === "recent") return recentProjects;
    if (cmd.type === "forget") return handleRemoveRecent(cmd.path);
    if (cmd.type === "quit") {
      if (root) throw new Error("close the project before quitting");
      return;
    }
    if (cmd.type === "open") {
      if (root && root !== cmd.path) throw new Error("a project is open; close it explicitly before switching");
      return root ? { projectRoot: root } : openProjectAt(cmd.path, cmd.create);
    }
    if (workspace.current) return workspace.current.command(cmd);
    if (cmd.type === "state") return homeState(errorBanner);
    if (cmd.type === "dismiss") return setErrorBanner(null);
    throw new Error("open a project first");
  });

  if (project) return (
    <PageHistoryProvider key={project.projectRoot}>
      <Workspace project={project} control={workspace} onClose={close} />
    </PageHistoryProvider>
  );
  return (
    <ProjectsHome
      recent={recentProjects}
      errorBanner={errorBanner}
      onDismissError={() => setErrorBanner(null)}
      onCreateProject={path => openFromHome(path, true)}
      onOpenFolder={handleOpenFolder}
      onOpenRecent={path => openFromHome(path)}
      onRemoveRecent={handleRemoveRecent}
    />
  );
}
