import { useCallback, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { ask, open } from "@tauri-apps/plugin-dialog";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { homeApi } from "./api";
import { ProjectsHome } from "./components/ProjectsHome";
import { ProjectTabs } from "./components/ProjectTabs";
import { checkBusy, homeActivity, useDesktopControl } from "./control";
import { useRecentProjects } from "./workspace/preferences";
import { newTab, ProjectView, type Tab } from "./workspace/ProjectView";
import { activate, adjacent, withoutTab, type OpenTabs } from "./workspace/projectTabs";
import { createOpenQueue, readSession, restoreTabs, saveSession, tabOrder } from "./workspace/tabSession";
import { rememberFocus } from "./workspace/tabFocus";
import { useTabShortcuts } from "./workspace/useTabShortcuts";
import { homeState } from "./workspace/workspaceCommands";

export function App() {
  const [view, setView] = useState<OpenTabs<Tab>>({ tabs: [], active: null });
  const current = useRef(view);
  const { recentProjects, recordRecent, handleRemoveRecent } = useRecentProjects();
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [queue] = useState(createOpenQueue);
  const [session] = useState(readSession);
  const [warnings, setWarnings] = useState<string[]>([]);
  const restoring = useRef(session.roots.length > 0);
  const chosen = useRef(false);
  const closed = useRef(new Set<string>());
  const opening = () => restoring.current || queue.pending;
  const closing = useRef(false);
  const removingActive = useRef<Promise<void>>();
  const find = (root: string) => current.current.tabs.find(tab => tab.scope.root === root);

  const gesture = useTabShortcuts({
    cycle: step => select(adjacent(current.current, step)),
    close: () => {
      const { active, tabs } = current.current;
      const tab = active ?? tabs.at(-1);
      if (tab) requestClose(tab);
      else if (!blocked() && !opening()) void getCurrentWindow().destroy();
    },
    beforeExit: async () => {
      if (blocked() || opening()) return false;
      closing.current = true;
      try {
        if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
        for (const tab of current.current.tabs) {
          if (!await canClose(tab)) return false;
        }
        return true;
      } finally { closing.current = false; }
    },
  });

  function blocked() {
    const panel = current.current.active?.scope.element;
    return closing.current || gesture.current.composing || gesture.current.pointer ||
      !!(panel ?? document.querySelector(".welcome-shell"))?.querySelector('dialog[open], [aria-modal=true], .modal-backdrop');
  }

  function persist() {
    const { tabs, active } = current.current;
    saveSession({ roots: tabs.map(tab => tab.scope.root), activeRoot: active?.scope.root ?? null });
  }

  function commit(next: OpenTabs<Tab>) {
    const previous = current.current.active;
    if (previous && previous !== next.active) {
      previous.restore = rememberFocus(previous.scope.element);
    }
    current.current = next;
    flushSync(() => setView(next));
    if (!restoring.current) persist();
    if (next.active && next.active !== previous) {
      next.active.restore?.();
      next.active.restore = undefined;
    }
  }

  function select(tab: Tab | null) {
    if (blocked()) return;
    chosen.current = true;
    if (tab !== current.current.active) commit(activate(current.current, tab));
  }
  const onHome = useCallback(() => select(null), []);

  async function canClose(tab: Tab) {
    const { scope, workspace } = tab;
    try {
      if (!await workspace.current?.prepareClose()) {
        commit(activate(current.current, tab));
        return false;
      }
      const { programs, exports } = await scope.api.projectActivity();
      const count = exports || Number(scope.exporting);
      if (count || programs.length) {
        const detail = [
          count && (count === 1 ? "1 export" : count + " exports"),
          programs.length && "Terminal programs — " + programs.join(", "),
        ].filter(Boolean).join("\n");
        if (!await ask(scope.root + "\n\nStill running\n" + detail + "\n\nClose this project anyway?",
          { title: "Close project?", kind: "warning", okLabel: "Close project", cancelLabel: "Cancel" })) return false;
      }
      return true;
    } catch (error) {
      workspace.current?.report(String(error));
      commit(activate(current.current, tab));
      return false;
    }
  }

  async function close(tab: Tab) {
    if (blocked()) throw new Error("Finish the current interaction before closing a project.");
    closing.current = true;
    try {
      if (current.current.active === tab) tab.restore = rememberFocus(tab.scope.element);
      if (!await canClose(tab)) return false;
      const removal = tab.scope.api.closeProject().then(() => {
        if (restoring.current) closed.current.add(tab.scope.root);
        commit(withoutTab(current.current, tab));
      });
      if (current.current.active === tab) removingActive.current = removal;
      await removal;
      return true;
    } finally {
      removingActive.current = undefined;
      closing.current = false;
      if (current.current.active === tab) tab.restore?.();
    }
  }

  function requestClose(tab: Tab) {
    if (!blocked()) void close(tab).catch(error => {
      tab.workspace.current?.report(String(error));
    });
  }

  async function loadTab(path: string, create: boolean, restoringTab: boolean) {
    const root = find(path) ? path : await homeApi.canonicalProjectRoot(path).catch(error => {
      if (!create) throw error;
      return path;
    });
    const existing = find(root);
    if (restoringTab && (existing || closed.current.has(root))) return root;
    const tab = existing ?? newTab(await (create ? homeApi.createNewProject(root) : homeApi.openProject(root)), create);
    const next = activate(current.current, tab);
    if (restoring.current && !existing) {
      const compare = tabOrder(session.roots);
      next.tabs.sort((a, b) => compare(a.scope.root, b.scope.root));
    }
    // A restore may fill a vacant foreground once. After any successful
    // choice, including Projects, no remaining job can steal that focus.
    if (restoringTab ? chosen.current || !session.activeRoot || blocked() : !create && blocked()) {
      next.active = current.current.active;
    } else {
      chosen.current = true;
    }
    commit(next);
    if (!restoringTab) {
      setErrorBanner(null);
      if (!existing) recordRecent(tab.scope.root);
    }
    return tab.scope.root;
  }

  function openProjectAt(path: string, create: boolean, fromHome = false) {
    return queue.enqueue(async () => {
      if (blocked() && !(create && fromHome && !closing.current)) {
        throw new Error("Finish the current interaction before switching projects.");
      }
      return { projectRoot: await loadTab(path, create, false) };
    });
  }

  useEffect(() => {
    if (!restoring.current) return;
    let live = true;
    // Defer the first job until StrictMode's setup/cleanup cycle is over.
    queueMicrotask(async () => {
      if (!live) return;
      const failures = await restoreTabs(session, root => queue.enqueue(async () => {
        await loadTab(root, false, true);
      }, true));
      restoring.current = false;
      closed.current.clear();
      persist();
      setWarnings(failures);
    });
    return () => { live = false; };
  }, [session, queue]);

  async function openFromHome(path: string, create = false) {
    try { await openProjectAt(path, create, true); } catch (err) { setErrorBanner(String(err)); }
  }

  async function handleOpenFolder() {
    try {
      setErrorBanner(null);
      const selected = await open({ directory: true, multiple: false, title: "Open Mitty Project Folder" });
      if (selected && !Array.isArray(selected)) await openFromHome(selected);
    } catch (err) { setErrorBanner(String(err)); }
  }

  useDesktopControl(cmd => {
    const { tabs, active } = current.current;
    if (cmd.type === "activeProject") {
      // Rust removes the runtime before waiting for its PTYs to terminate.
      // A foreground query in that interval must see the committed successor.
      const foreground = () => ({ projectRoot: current.current.active?.scope.root ?? null });
      return removingActive.current?.then(foreground) ?? foreground();
    }
    if (cmd.type === "recent") return recentProjects;
    if (cmd.type === "forget") return handleRemoveRecent(cmd.path);
    if (cmd.type === "quit") {
      if (tabs.length || opening()) throw new Error("close the project before quitting");
      checkBusy(cmd, homeActivity.editing());
      return;
    }
    if (cmd.type === "open") return openProjectAt(cmd.path, cmd.create);
    const root = cmd.projectRoot ?? ("root" in cmd ? cmd.root : null);
    const tab = root ? find(root) : active;
    if (root && !tab) throw new Error("Project is not open.");
    if (cmd.type === "state") {
      const state = tab ? tab.workspace.current?.command(cmd) : homeState(errorBanner);
      if (!state || typeof state !== "object") throw new Error("Project is still opening.");
      return {
        ...state,
        projects: tabs.map(item => ({
          root: item.scope.root, active: item === active, busy: item.scope.editing(),
        })),
      };
    }
    if (tab && cmd.type === "close") return close(tab).then(closed => {
      if (!closed) throw new Error("Project remains open. Check the workspace before closing.");
    });
    if (tab !== active && (cmd.type === "play" || cmd.type === "preview")) {
      throw new Error("Use ui open PATH to bring this project to the foreground first.");
    }
    checkBusy(cmd, (tab?.scope ?? homeActivity).editing());
    if (tab?.workspace.current) return tab.workspace.current.command(cmd);
    if (cmd.type === "dismiss") return setErrorBanner(null);
    throw new Error("open a project first");
  });

  return <>
    <ProjectTabs items={view.tabs.map(tab => tab.scope)} current={view.active?.scope.root}
      select={root => select(root ? find(root) ?? null : null)} close={root => { const tab = find(root); if (tab) requestClose(tab); }} />
    <main className="project-stage">
      {view.tabs.map(tab => <ProjectView key={tab.scope.root} tab={tab} active={tab === view.active} onHome={onHome} />)}
      {!view.active && <ProjectsHome
        recent={recentProjects}
        errorBanner={errorBanner}
        onDismissError={() => setErrorBanner(null)}
        onCreateProject={path => openFromHome(path, true)}
        onOpenFolder={handleOpenFolder}
        onOpenRecent={path => openFromHome(path)}
        onRemoveRecent={handleRemoveRecent}
      />}
    </main>
    {!!warnings.length && <aside className="restore-warning" role="alert">
      <span>Could not reopen the following projects.{"\n"}{warnings.join("\n")}</span>
      <button type="button" onClick={() => setWarnings([])}>Dismiss</button>
    </aside>}
  </>;
}
