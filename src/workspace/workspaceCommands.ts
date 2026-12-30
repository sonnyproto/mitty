import { flushSync } from "react-dom";
import type { RefObject } from "react";
import { homeActivity, type TerminalControl, type WindowAction } from "../control";
import { profileOwner } from "../library";
import { LIBRARY_TAB_INSET } from "../libraryCanvas";
import { folderKey } from "../storyTree";
import type { Asset, NavSection } from "../types";
import { INITIAL_CAMERA, LIBRARY_CAMERA, type Navigation } from "./useNavigation";
import type { Project } from "./useProject";
import type { Media } from "./useMedia";

export function homeState(error: string | null) {
  return {
    projectRoot: null, nav: null, tree: [], characterTab: "all", locationTab: "all", propTab: "all",
    actTab: "generations", target: "act-01", search: "", camera: INITIAL_CAMERA, selectedId: null,
    busy: homeActivity.editing(), assets: [], voices: [], preview: null, video: null, library: null, memory: null,
    storyboard: null, transport: null, terminal: { visible: false, activeTab: null, tabs: [] }, terminalReady: false, error,
  };
}

export function workspaceCommands(
  { projectRoot, structure, assets, editing, memory, ideas, storyboards, setStructure, isCurrent }: Project,
  { nav, reconcile, actTab, libraryTab, activeEpisode, activeEpisodeId, setActiveEpisodeId, entry, expanded,
    archiveTargetAct, setArchiveTargetAct, selectedId, setSelectedId, search, setSearch, camera, setCamera,
    documentKey, libraryCanvasPath, section, ideaBoardId, libraryRef, transportRef, reflectRename, handleNavigate,
    openSection, handleExpand, actAtPlayhead }: Navigation,
  { canvasRef, scopedAssets, boardVoices }: Media,
  terminalRef: RefObject<TerminalControl>,
  errorBanner: string | null,
  setErrorBanner: (message: string | null) => void,
) {
  return (cmd: WindowAction) => {
    if (cmd.type === "state") {
      const terminal = terminalRef.current?.state();
      const board = nav.kind === "act" && actTab === "storyboard"
        ? storyboards.forAct(nav.episodeId, nav.act).snapshot() : null;
      const ideasState = nav.kind === "ideas" ? ideas.snapshot() : null;
      const activeBoard = ideasState?.boards.find(b => b.id === ideaBoardId) ?? ideasState?.boards[0];
      const video = canvasRef.current?.videoState() ?? transportRef.current?.videoState() ?? null;
      return {
        projectRoot, nav, episode: activeEpisode?.id,
        tree: structure.episodes.map(ep => ({
          id: ep.id, expanded: expanded.has(ep.id),
          acts: ep.acts.map(name => ({ name, expanded: expanded.has(folderKey(ep.id, name)) })),
        })),
        characterTab: nav.kind === "character" ? libraryTab : "all",
        locationTab: nav.kind === "location" ? libraryTab : "all",
        propTab: nav.kind === "prop" ? libraryTab : "all",
        actTab, target: archiveTargetAct, search, camera, selectedId, busy: editing(),
        assets: canvasRef.current ? scopedAssets.map(a => a.id) : [],
        voices: boardVoices.map(a => a.id),
        preview: video?.asset ?? transportRef.current?.state().source?.id ?? canvasRef.current?.current() ?? null,
        video,
        library: libraryRef.current?.state() ?? null,
        memory: memory.summary(documentKey ?? libraryCanvasPath) ?? null,
        ideas: ideasState ? {
          revision: ideasState.revision, dirty: ideasState.dirty, conflict: ideasState.conflict, error: ideasState.error,
          boardId: activeBoard?.id, boardCount: ideasState.boards.length, cardCount: activeBoard?.cards.length,
        } : null,
        storyboard: board ? {
          revision: board.view?.revision ?? null, shotCount: board.view?.shots.length ?? 0,
          dirty: board.dirty, conflict: !!board.incoming, error: board.error,
        } : null,
        transport: transportRef.current?.state() ?? null,
        terminal: terminal ?? { visible: false, activeTab: null, tabs: [] },
        terminalReady: terminal?.tabs.some(t => t.id === terminal.activeTab && t.status === "running") ?? false,
        error: errorBanner,
      };
    }
    if (cmd.type === "dismiss") return setErrorBanner(null);
    if (cmd.type === "prepare" || cmd.type === "refresh") {
      if (cmd.root !== projectRoot) throw new Error("active project changed");
      if (cmd.type === "prepare" && cmd.writes && (memory.dirty || storyboards.dirty || ideas.snapshot().dirty)) {
        throw new Error("busy: resolve unsaved document edits first");
      }
      if (cmd.type === "refresh") {
        if (cmd.structure) setStructure(cmd.structure);
        if (cmd.rename) reflectRename(cmd.rename);
        // The clip on screen can be ungrouped or deleted from the terminal.
        else if (cmd.structure) reconcile({ structure: cmd.structure, assets });
        if (cmd.structure || cmd.rename) storyboards.refresh();
        if (cmd.memory || cmd.structure) return memory.refresh();
      }
      return;
    }
    if (cmd.type === "search" && cmd.library) {
      return libraryRef.current?.search(cmd.query, cmd.kind ?? null);
    }
    if (cmd.type === "expand" || cmd.type === "collapse") {
      if (cmd.library) return libraryRef.current?.expand(cmd.library, cmd.type === "expand");
      if (cmd.memory != null && memory) {
        const folder = cmd.memory === "." ? "" : cmd.memory;
        return memory.refresh().then(() => {
          if (!isCurrent()) throw new Error("active project changed");
          if (folder && !memory.snapshot().entries.some(e => e.kind === "folder" && e.path === folder)) {
            throw new Error("unknown memory folder");
          }
          memory.expand(folder, cmd.type === "expand");
        });
      }
      const ep = cmd.episode ? structure.episodes.find(e => e.id === cmd.episode) : activeEpisode;
      if (!ep) throw new Error("unknown episode");
      if (cmd.act && !ep.acts.includes(cmd.act)) throw new Error("unknown clip");
      handleExpand(ep.id, cmd.act ?? undefined, cmd.type === "expand");
      return;
    }
    if (cmd.type === "go") {
      if (cmd.scope && cmd.view !== "cut") throw new Error("--scope is only for the cut view");
      if (cmd.view === "ideas") {
        return ideas.refresh().then(() => {
          if (!isCurrent()) throw new Error("active project changed");
          flushSync(() => handleNavigate({ kind: "ideas" }));
          return { kind: "ideas" };
        });
      }
      if (cmd.view === "memory" || cmd.view === "bible") {
        const path = cmd.view === "bible" ? "project.md" : cmd.name ?? ".";
        const owner = profileOwner(path);
        if (owner) {
          const names = owner.kind === "character" ? structure.characters :
            owner.kind === "location" ? structure.locations : structure.props;
          if (!names.includes(owner.name)) throw new Error("unknown library profile");
          handleNavigate({ kind: "memory", path });
          return owner;
        }
        return memory.refresh().then(() => {
          if (!isCurrent()) throw new Error("active project changed");
          const entry = memory.snapshot().entries.find(e => e.path === path);
          if (path === "." || entry?.kind === "folder" || (!entry && cmd.view === "bible")) {
            flushSync(() => {
              if (section !== "episode") openSection("episode");
              else libraryRef.current?.search("", null);
            });
            memory.expand(path === "." || !entry ? "" : path, true);
            return { folder: path };
          }
          if (entry?.kind !== "note") throw new Error("unknown memory note");
          const target = { kind: "memory", path } as const;
          flushSync(() => handleNavigate(target));
          return target;
        });
      }
      const ep = cmd.episode ? structure.episodes.find(e => e.id === cmd.episode) : activeEpisode;
      if (!ep) throw new Error("unknown episode");
      const { view, name } = cmd;
      let target: NavSection;
      if (view === "character") {
        if (!name || !structure.characters.includes(name)) throw new Error("unknown character");
        target = { kind: "character", name };
      } else if (view === "location" || view === "prop") {
        const folders = view === "location" ? structure.locations : structure.props;
        if (!name || !folders.includes(name)) throw new Error("unknown " + view);
        if (cmd.tab === "voices") throw new Error("voices are only available for characters");
        target = { kind: view, name };
      } else if (view === "pool") {
        if (name === "unassigned" && !cmd.act) {
          target = { kind: "pool", episodeId: ep.id };
        } else {
          const act = cmd.act ?? name ?? (ep.id === activeEpisodeId ? actAtPlayhead(ep) : ep.acts[0]);
          if (!ep.acts.includes(act)) throw new Error("unknown clip");
          target = { kind: "pool", episodeId: ep.id, act };
        }
      } else if (view === "generations") {
        target = { kind: "generations" };
      } else if (view === "description") {
        if (name || cmd.tab) throw new Error("use -e EP and optionally -c CLIP for a description");
        target = { kind: "description", episodeId: ep.id, act: cmd.act ?? undefined };
      } else if (view === "cut") {
        const scope = cmd.scope ?? (cmd.act ? "act" : "original");
        if (scope === "act") {
          const act = cmd.act ?? name ?? actAtPlayhead(ep);
          if (!ep.acts.includes(act)) throw new Error("unknown clip");
          target = { kind: "cut", episodeId: ep.id, scope, act };
        } else {
          if (cmd.act) throw new Error("only a single clip accepts --clip");
          target = { kind: "cut", episodeId: ep.id, scope };
        }
      } else {
        const act = cmd.act ?? name ?? (nav.kind === "act" && nav.episodeId === ep.id ? nav.act : ep.acts[0]);
        if (!ep.acts.includes(act)) throw new Error("unknown clip");
        target = { kind: "act", episodeId: ep.id, act };
      }
      if (cmd.act && !ep.acts.includes(cmd.act)) throw new Error("unknown clip");
      if (!("episodeId" in target)) setActiveEpisodeId(ep.id);
      if (cmd.act) setArchiveTargetAct(cmd.act);
      const tab = view === "act" ? "generations"
        : view === "draft" || view === "storyboard" || view === "selects" ? view : undefined;
      handleNavigate(target, tab, cmd.tab ?? "all");
      return target;
    }
    if (cmd.type === "terminal") {
      if (!terminalRef.current) throw new Error("terminal panel is not ready");
      return terminalRef.current.change(cmd);
    }
    if (cmd.type === "target") {
      const ep = cmd.episode ? structure.episodes.find(e => e.id === cmd.episode) : activeEpisode;
      if (!ep?.acts.includes(cmd.name)) throw new Error("unknown archive clip");
      if (nav.kind === "pool" && nav.act) throw new Error("Use ui go pool -c CLIP to change the active clip.");
      if (ep.id !== activeEpisodeId && nav.kind !== "generations") {
        throw new Error("open Unsorted with 'ui go generations' before changing the target episode");
      }
      setActiveEpisodeId(ep.id);
      return setArchiveTargetAct(cmd.name);
    }
    if (cmd.type === "play" || cmd.type === "pause" || cmd.type === "seek" || cmd.type === "layers" ||
        (transportRef.current && (cmd.type === "stop" || cmd.type === "select" || cmd.type === "preview"))) {
      if (!transportRef.current) throw new Error("navigate to cut first");
      return transportRef.current.change(cmd);
    }
    if (nav.kind === "ideas" && cmd.type === "search") return setSearch(cmd.query);
    if (!canvasRef.current) throw new Error("navigate to a canvas first");
    if (cmd.type === "search") return setSearch(cmd.query);
    if (cmd.type === "camera") {
      if (cmd.zoom != null && !(cmd.zoom >= 0.16 && cmd.zoom <= 2.4)) throw new Error("zoom must be 0.16 to 2.4");
      setCamera(cmd.x == null && cmd.y == null && cmd.zoom == null ? (entry ? LIBRARY_CAMERA : INITIAL_CAMERA) :
        { x: cmd.x ?? camera.x, y: cmd.y ?? camera.y, zoom: cmd.zoom ?? camera.zoom });
      return;
    }
    if (cmd.type === "stop") {
      return canvasRef.current.preview(null);
    }
    if (cmd.type === "select" || cmd.type === "preview") {
      const key = cmd.type === "select" ? cmd.id : cmd.asset;
      if (key == null) return setSelectedId(null);
      const matches = (a: Asset) => a.id === key || a.relPath === key;
      const matched = scopedAssets.find(matches);
      if (!matched) throw new Error("asset outside this view; navigate or clear the filter");
      setSelectedId(matched.id);
      const inset = entry || nav.kind === "pool" ? LIBRARY_TAB_INSET : 0;
      setCamera(c => ({ ...c, x: 32 - matched.canvasX * c.zoom, y: inset + 40 - matched.canvasY * c.zoom }));
      if (cmd.type === "preview") {
        return canvasRef.current.preview(matched);
      }
      return;
    }
    throw new Error("unsupported window action");
  };
}
