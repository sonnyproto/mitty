import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Renamed, TransportControl } from "../control";
import type { ImageTag } from "../imageTags";
import { libraryProfilePath, librarySections, profileOwner, type LibraryControl } from "../library";
import type { ClipTree } from "../clipOutline";
import { LIBRARY_TAB_INSET } from "../libraryCanvas";
import { movedPath, parentFolder } from "../memory";
import { clipStart, descriptionKey, descriptionOwner, episodeView, folderKey, pruneEpisodeViews,
  renameEpisodeView, renameFolder, setFolderOpen, visibleClipStart, type EpisodeViews } from "../storyTree";
import type { ActTab, Camera, EpisodeInfo, LibraryTab, NavSection, ProjectSection, ProjectSnapshot, ProjectStructure } from "../types";
import type { Project } from "./useProject";

export const INITIAL_CAMERA: Camera = { x: 24, y: 20, zoom: 1 };
export const LIBRARY_CAMERA: Camera = { ...INITIAL_CAMERA, y: INITIAL_CAMERA.y + LIBRARY_TAB_INSET };

function sectionOf(nav: NavSection): ProjectSection | null {
  if (nav.kind === "ideas") return "ideas";
  if (nav.kind === "character" || nav.kind === "location") return nav.kind;
  if (nav.kind === "collection") return nav.collection;
  if ("episodeId" in nav || nav.kind === "memory") return "episode";
  return null;
}

function pickInitialNav(s: ProjectStructure): NavSection {
  const firstEp = s.episodes[0];
  if (firstEp && firstEp.acts.length > 0) {
    return { kind: "act", episodeId: firstEp.id, act: firstEp.acts[0] };
  }
  if (s.hasUnsorted) {
    return { kind: "generations" };
  }
  if (s.characters.length > 0) {
    return { kind: "character", name: s.characters[0] };
  }
  if (s.locations.length > 0) return { kind: "location", name: s.locations[0] };
  if (s.props.length > 0) return { kind: "prop", name: s.props[0] };
  return firstEp
    ? { kind: "cut", scope: "episode", episodeId: firstEp.id }
    : { kind: "generations" };
}

export type Navigation = ReturnType<typeof useNavigation>;

export function useEpisodeStart({ finishEpisodeStart }: Navigation, tree: ClipTree | null) {
  useLayoutEffect(() => {
    if (tree) finishEpisodeStart(tree);
  }, [tree, finishEpisodeStart]);
}

export function useNavigation({ memory, ideas, storyboards, assets, structure, created }: Project) {
  const first = structure.episodes[0];
  const [activeEpisodeId, setActiveEpisodeId] = useState(first?.id ?? "");
  const [nav, setNav] = useState<NavSection>(() => !created && first?.acts[0]
    ? clipStart(first, assets, first.acts[0]).nav : pickInitialNav(structure));
  const [actTab, setActTab] = useState<ActTab>(nav.kind === "act" ? "storyboard" : "generations");
  const pendingEpisodeStart = useRef<NavSection | null>(created ? null : nav);
  const [expanded, setExpanded] = useState(() => nav.kind === "act" || nav.kind === "pool"
    ? setFolderOpen(new Set(), nav.episodeId, nav.act, true) : new Set<string>());
  const [archiveTargetAct, setArchiveTargetAct] = useState(first?.acts[0] ?? "act-01");
  const [camera, setCamera] = useState<Camera>("name" in nav || nav.kind === "pool" ? LIBRARY_CAMERA : INITIAL_CAMERA);
  const libraryRef = useRef<LibraryControl>(null);
  const transportRef = useRef<TransportControl>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [imageTag, setImageTag] = useState<ImageTag | null>(null);
  const [libraryTab, setLibraryTab] = useState<LibraryTab>("all");
  const section = sectionOf(nav);
  const [ideaBoardId, setIdeaBoardId] = useState<string | null>(null);
  const visited = useRef<{
    character?: string;
    location?: string;
  }>({});
  const episodeViews = useRef<EpisodeViews>(new Map());
  useLayoutEffect(() => {
    if (nav.kind === "character" || nav.kind === "location") visited.current[nav.kind] = nav.name;
    if ("episodeId" in nav) episodeViews.current.set(nav.episodeId, { nav, tab: actTab === "draft" ? "storyboard" : actTab });
  }, [nav, actTab]);

  const activeEpisode = structure.episodes.find(ep => ep.id === activeEpisodeId) ?? first ?? null;

  useEffect(() => {
    if (selectedId && !assets.some(asset => asset.id === selectedId)) setSelectedId(null);
  }, [selectedId, assets]);

  useEffect(() => {
    if (activeEpisode && !activeEpisode.acts.includes(archiveTargetAct)) {
      setArchiveTargetAct(activeEpisode.acts[0] ?? "act-01");
    }
  }, [activeEpisode, archiveTargetAct]);

  const handleExpand = useCallback((episode: string, act: string | undefined, open: boolean) => {
    setExpanded(prev => setFolderOpen(prev, episode, act, open));
  }, []);

  const entry = "name" in nav ? nav : null;
  const ownerPath = entry ? libraryProfilePath(entry.kind, entry.name) : undefined;
  const profilePath = libraryTab === "profile" ? ownerPath : undefined;
  const libraryCanvasPath = libraryTab === "all" ? ownerPath : undefined;
  const documentKey = nav.kind === "memory" ? nav.path : nav.kind === "description" ? descriptionKey(nav) : profilePath;
  const isDocument = !!documentKey || (nav.kind === "act" && (actTab === "draft" || actTab === "storyboard"));
  const showMediaTools = nav.kind !== "cut" && nav.kind !== "collection" && nav.kind !== "ideas" && !isDocument;

  const handleNavigate = useCallback((next: NavSection, tab?: ActTab, entryTab: LibraryTab = "all") => {
    pendingEpisodeStart.current = null;
    if (next.kind === "memory") {
      const owner = descriptionOwner(next.path) ?? profileOwner(next.path);
      if (owner) {
        next = owner;
        entryTab = "profile";
      } else memory.expand(parentFolder(next.path), true);
    }
    if ("name" in next) setLibraryTab(entryTab);
    if ("episodeId" in next) {
      setActiveEpisodeId(next.episodeId);
      handleExpand(next.episodeId, next.act, true);
      if (next.act) setArchiveTargetAct(next.act);
      if (next.kind === "pool") setActTab("generations");
      if (next.kind === "act") setActTab(tab ?? "storyboard");
    }
    setNav(next);
    setSearch("");
    setImageTag(null);
    setSelectedId(null);
    setCamera("name" in next || next.kind === "pool" ? LIBRARY_CAMERA : INITIAL_CAMERA);
  }, [handleExpand, memory]);

  // Only a provisional first visit may redirect after the outline loads.
  // Any intervening click or explicit CLI navigation takes precedence.
  const finishEpisodeStart = useCallback((tree: ClipTree) => {
    if (pendingEpisodeStart.current !== nav || !activeEpisode ||
        (nav.kind !== "act" && nav.kind !== "pool") || nav.episodeId !== activeEpisode.id) return;
    const start = visibleClipStart(activeEpisode, assets, tree);
    if (!start) return;
    pendingEpisodeStart.current = null;
    if (start.nav.act !== nav.act || start.nav.kind !== nav.kind) handleNavigate(start.nav, start.tab);
  }, [activeEpisode, assets, handleNavigate, nav]);

  // Before closing, return to the first document that still needs a decision.
  const flushDocuments = useCallback(async () => {
    if (ideas.snapshot().dirty) {
      try { await ideas.flush(); }
      catch { handleNavigate({ kind: "ideas" }); return false; }
    }
    const board = await storyboards.flush();
    if (board) {
      handleNavigate({ kind: "act", episodeId: board.episodeId, act: board.actId }, "storyboard");
      return false;
    }
    if (!memory?.dirty) return true;
    const path = await memory.flush();
    if (!path) return true;
    handleNavigate({ kind: "memory", path });
    return false;
  }, [memory, ideas, storyboards, handleNavigate]);

  useEffect(() => memory.watch(), [memory]);

  const visitEpisode = (episode: EpisodeInfo, media = assets, preferredAct?: string) => {
    const destination = episodeView(episodeViews.current, episode, media, preferredAct);
    handleNavigate(destination.nav, destination.tab);
    if (destination !== episodeViews.current.get(episode.id)) pendingEpisodeStart.current = destination.nav;
  };

  const switchEpisode = (episode: EpisodeInfo) => {
    libraryRef.current?.search("", null);
    visitEpisode(episode);
  };

  const openSection = (target: ProjectSection) => {
    if (target === "ideas") {
      if (nav.kind !== "ideas") handleNavigate({ kind: "ideas" });
      return;
    }
    libraryRef.current?.search("", null);
    if (target !== "episode") libraryRef.current?.expand(target, true);
    if (section === target && nav.kind !== "memory") {
      if ("episodeId" in nav) handleExpand(nav.episodeId, nav.act, true);
      return;
    }
    if (target !== "episode") {
      const names = target === "character" ? structure.characters : structure.locations;
      const last = visited.current[target];
      const name = last && names.includes(last) ? last : names[0];
      handleNavigate(name ? { kind: target, name } : { kind: "collection", collection: target });
      return;
    }
    if (!activeEpisode) return handleNavigate({ kind: "generations" });
    visitEpisode(activeEpisode, assets, archiveTargetAct);
  };

  // A new entry may arrive from the watcher or a refresh while the collection is empty.
  useEffect(() => {
    if (nav.kind !== "collection" || nav.filtered) return;
    const [name] = nav.collection === "character" ? structure.characters : structure.locations;
    if (name) handleNavigate({ kind: nav.collection, name });
  }, [nav, structure, handleNavigate]);

  const reflectRename = useCallback(({ kind, old: oldName, new: clean, episode }: Renamed) => {
    if (kind === "memory") {
      memory?.reflectRename(oldName, clean);
      setNav(prev => prev.kind === "memory"
        ? { kind: "memory", path: movedPath(prev.path, oldName, clean) } : prev);
      if (nav.kind === "memory" && movedPath(nav.path, oldName, clean) !== nav.path) {
        memory?.expand(parentFolder(movedPath(nav.path, oldName, clean)), true);
      }
      return;
    }
    if (kind === "episode") {
      renameEpisodeView(episodeViews.current, oldName, clean);
      setExpanded(prev => renameFolder(prev, oldName, clean));
      setActiveEpisodeId(prev => prev === oldName ? clean : prev);
    } else if (kind === "act") {
      const parent = episode ?? activeEpisodeId;
      renameEpisodeView(episodeViews.current, oldName, clean, parent);
      setExpanded(prev => renameFolder(prev, folderKey(parent, oldName), folderKey(parent, clean)));
      if (parent === activeEpisodeId) setArchiveTargetAct(prev => prev === oldName ? clean : prev);
    }
    if ((kind === "character" || kind === "location") && visited.current[kind] === oldName) {
      visited.current[kind] = clean;
    }
    setNav(prev => {
      if ("name" in prev &&
        prev.kind === kind && prev.name === oldName) return { ...prev, name: clean };
      if ("episodeId" in prev &&
        kind === "episode" && prev.episodeId === oldName) return { ...prev, episodeId: clean };
      if ((prev.kind === "act" || prev.kind === "pool" || prev.kind === "description" || (prev.kind === "cut" && prev.scope === "act")) &&
        kind === "act" && prev.act === oldName &&
        prev.episodeId === (episode ?? activeEpisodeId)) return { ...prev, act: clean };
      return prev;
    });
  }, [activeEpisodeId, memory, nav]);

  function reconcile({ structure: next, assets: media }: Pick<ProjectSnapshot, "structure" | "assets">) {
    const notes = memory.snapshot();
    pruneEpisodeViews(episodeViews.current, next.episodes);
    const folders = new Set(next.episodes.flatMap(ep => [ep.id, ...ep.acts.map(act => folderKey(ep.id, act))]));
    if (!next.episodes.some(ep => ep.id === activeEpisodeId)) setActiveEpisodeId(next.episodes[0]?.id ?? "");
    setExpanded(old => new Set([...old].filter(key => folders.has(key))));
    if (entry) {
      const names = next[librarySections.find(section => section.kind === entry.kind)!.key];
      if (!names.includes(entry.name)) {
        handleNavigate(names.length ? { kind: entry.kind, name: names[0] }
          : entry.kind === "prop" ? pickInitialNav(next) : { kind: "collection", collection: entry.kind });
      }
    } else if ("episodeId" in nav) {
      const ep = next.episodes.find(e => e.id === nav.episodeId);
      if (!ep && next.episodes[0]) {
        visitEpisode(next.episodes[0], media);
      } else if (!ep) handleNavigate(pickInitialNav(next));
      else if (nav.act && !ep.acts.includes(nav.act)) {
        if (nav.kind === "description") handleNavigate({ kind: "description", episodeId: ep.id, act: ep.acts[0] });
        else visitEpisode(ep, media);
      }
    } else if (nav.kind === "memory" && !notes.error && !notes.entries.some(e => e.path === nav.path && e.kind === "note")) {
      const sibling = notes.entries.find(e => e.kind === "note" && parentFolder(e.path) === parentFolder(nav.path));
      handleNavigate(sibling ? { kind: "memory", path: sibling.path } : pickInitialNav(next));
    }
  }

  // Scope switching follows the act visible in the episode monitor. An explicit
  // sidebar, dropdown or CLI selection always wins, including on an empty act.
  const actAtPlayhead = (episode: EpisodeInfo) => {
    if (nav.kind === "cut" && nav.scope === "episode" && episode.id === nav.episodeId) {
      const playing = transportRef.current?.state().act;
      if (playing && episode.acts.includes(playing)) return playing;
    }
    return episode.acts.includes(archiveTargetAct) ? archiveTargetAct : episode.acts[0];
  };

  return {
    single: structure.episodes.length < 2, activeEpisode, activeEpisodeId, setActiveEpisodeId, archiveTargetAct, setArchiveTargetAct,
    nav, actTab, libraryTab, setLibraryTab, section, ideaBoardId, setIdeaBoardId, expanded, entry, documentKey, libraryCanvasPath,
    showMediaTools, camera, setCamera, selectedId, setSelectedId, search, setSearch, imageTag, setImageTag, libraryRef, transportRef,
    handleExpand, handleNavigate, finishEpisodeStart, flushDocuments, switchEpisode, openSection, reflectRename, reconcile, actAtPlayhead,
  };
}
