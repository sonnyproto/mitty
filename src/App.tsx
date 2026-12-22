import { flushSync } from "react-dom";
import { useDesktopControl, editing, saving, type Edit, type PreviewControl, type TerminalControl, type TransportControl, type Renamed } from "./control";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { ProjectMemory, movedPath, noteTitle, parentFolder } from "./memory";
import { MemoryView } from "./components/MemoryView";
import { api } from "./api";
import { folderOf, isUnsorted, libraryProfilePath, librarySections, profileOwner, type LibraryControl } from "./library";
import { actPath, descriptionKey, descriptionOwner, episodeView, folderKey, folderLabel, initialTab,
  pruneEpisodeViews, renameEpisodeView, renameFolder, setFolderOpen, tabLabels, type EpisodeViews } from "./storyTree";
import type {
  ActTab,
  Asset,
  Camera,
  BucketKind,
  LibraryTab,
  CutHistoryDirection,
  CutState,
  CutTarget,
  EpisodeInfo,
  NavSection,
  PipelineStats,
  ProjectSection,
  ProjectStructure,
  TrashItem,
} from "./types";
import { ProjectsHome, type RecentProject } from "./components/ProjectsHome";
import { Sidebar } from "./components/Sidebar";
import { TopBar } from "./components/TopBar";
import { LibraryViews } from "./components/LibraryViews";
import { Canvas } from "./components/Canvas";
import { boardOrigin, libraryLayout, LIBRARY_TAB_INSET } from "./libraryCanvas";
import { DraftView } from "./components/DraftView";
import { CutSwitcher } from "./components/CutScope";
import { CutView } from "./components/CutView";
import { useSubtitleCatalog } from "./subtitles";
import { TerminalPanel } from "./components/TerminalPanel";
import { StatusHud } from "./components/StatusHud";

const INITIAL_CAMERA: Camera = { x: 24, y: 20, zoom: 1 };
const LIBRARY_CAMERA: Camera = { ...INITIAL_CAMERA, y: INITIAL_CAMERA.y + LIBRARY_TAB_INSET };

function sectionOf(nav: NavSection): ProjectSection | null {
  if (nav.kind === "character" || nav.kind === "location") return nav.kind;
  if (nav.kind === "collection") return nav.collection;
  if ("episodeId" in nav || nav.kind === "memory") return "episode";
  return null;
}

const EMPTY_STATS: PipelineStats = {
  total: 0,
  ready: 0,
  thumbReady: 0,
  pending: 0,
  errored: 0,
  rssMb: 0,
  projectRoot: null,
  watching: false,
};

const EMPTY_STRUCTURE: ProjectStructure = {
  characters: [],
  locations: [],
  props: [],
  episodes: [],
  hasUnsorted: false,
};

const RECENT_KEY = "mitty:recent-projects";
const TERMINAL_VISIBLE_KEY = "mitty:terminal-visible";

function loadTerminalVisibility() {
  try {
    return localStorage.getItem(TERMINAL_VISIBLE_KEY) !== "false";
  } catch {
    return true;
  }
}

function loadRecentProjects(): RecentProject[] {
  try {
    const raw = localStorage.getItem(RECENT_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveRecentProjects(list: RecentProject[]) {
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(list.slice(0, 12)));
  } catch {
    // ignore storage quota
  }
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

export function App() {
  const { defaultStyle } = useSubtitleCatalog();
  const emptyCut = useMemo<CutState>(() => ({
    cut: { version: 1, clips: [] }, layers: {}, highlights: {},
    playback: { durationSec: 0, v1: [], a1: [], a2: [] },
    subtitles: { style: defaultStyle, cues: [] }, canUndo: false, canRedo: false,
  }), [defaultStyle]);
  const [assets, setAssets] = useState<Asset[]>([]);
  const [recentProjects, setRecentProjects] = useState<RecentProject[]>(
    loadRecentProjects
  );
  const [structure, setStructure] = useState<ProjectStructure>(EMPTY_STRUCTURE);
  const [stats, setStats] = useState<PipelineStats>(EMPTY_STATS);
  const [activeEpisodeId, setActiveEpisodeId] = useState<string>("ep-01");
  const [nav, setNav] = useState<NavSection>({ kind: "generations" });
  const [actTab, setActTab] = useState<ActTab>("generations");
  const [libraryTab, setLibraryTab] = useState<LibraryTab>("all");
  const section = sectionOf(nav);
  const visited = useRef<{
    character?: string;
    location?: string;
  }>({});
  const episodeViews = useRef<EpisodeViews>(new Map());
  useLayoutEffect(() => {
    if (nav.kind === "character" || nav.kind === "location") visited.current[nav.kind] = nav.name;
    if ("episodeId" in nav) episodeViews.current.set(nav.episodeId, { nav, tab: actTab });
  }, [nav, actTab]);
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [draft, setDraft] = useState<{ path: string; content: string } | null>(null);
  const [archiveTargetAct, setArchiveTargetAct] = useState<string>("act-01");
  const [timeline, setTimeline] = useState<{ key: string; state: CutState } | null>(null);

  const [camera, setCamera] = useState<Camera>(INITIAL_CAMERA);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [terminalVisible, setTerminalVisible] = useState(loadTerminalVisibility);
  const [visibleCount, setVisibleCount] = useState(0);
  const [activeDecoders, setActiveDecoders] = useState(0);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const changeTerminalVisibility = (visible: boolean) => {
    setTerminalVisible(visible);
    try {
      localStorage.setItem(TERMINAL_VISIBLE_KEY, String(visible));
    } catch {
      // Keep the layout usable for this session if storage is unavailable.
    }
  };

  const memory = useMemo(() => stats.projectRoot ? new ProjectMemory(stats.projectRoot) : null, [stats.projectRoot]);
  const entry = "name" in nav ? nav : null;
  const ownerPath = entry ? libraryProfilePath(entry.kind, entry.name) : undefined;
  const profilePath = libraryTab === "profile" ? ownerPath : undefined;
  const libraryCanvasPath = libraryTab === "all" ? ownerPath : undefined;
  const documentKey = nav.kind === "memory" ? nav.path : nav.kind === "description" ? descriptionKey(nav) : profilePath;
  const isDocument = !!documentKey || (nav.kind === "act" && actTab === "draft");
  const showMediaTools = nav.kind !== "cut" && nav.kind !== "collection" && !isDocument;

  const documentTarget = useCallback((path: string): NavSection => {
    const story = descriptionOwner(path);
    if (story) {
      setActiveEpisodeId(story.episodeId);
      setExpanded(prev => setFolderOpen(prev, story.episodeId, story.act, true));
      if (story.act) setArchiveTargetAct(story.act);
      return story;
    }
    const owner = profileOwner(path);
    if (!owner) {
      memory?.expand(parentFolder(path), true);
      return { kind: "memory", path };
    }
    setLibraryTab("profile");
    return owner;
  }, [memory]);

  // Before closing, return to the first document that still needs a decision.
  const flushMemory = useCallback(async () => {
    if (!memory?.dirty) return true;
    const path = await memory.flush();
    if (!path) return true;
    setNav(documentTarget(path));
    return false;
  }, [memory, documentTarget]);

  useEffect(() => {
    if (!memory) return;
    const unwatch = memory.watch();
    const stop = getCurrentWindow().onCloseRequested(async event => {
      if (!(await flushMemory())) event.preventDefault();
    });
    return () => { unwatch(); void stop.then(unlisten => unlisten()); };
  }, [memory, flushMemory]);

  const libraryRef = useRef<LibraryControl>(null);
  const canvasRef = useRef<PreviewControl>(null);
  const transportRef = useRef<TransportControl>(null);
  const terminalRef = useRef<TerminalControl>(null);
  const reorderPending = useRef(false);

  const activeEpisode = useMemo(() => {
    return (
      structure.episodes.find((e) => e.id === activeEpisodeId) ??
      structure.episodes[0] ??
      null
    );
  }, [structure.episodes, activeEpisodeId]);

  useEffect(() => {
    if (activeEpisode && !activeEpisode.acts.includes(archiveTargetAct)) {
      setArchiveTargetAct(activeEpisode.acts[0] ?? "act-01");
    }
  }, [activeEpisode, archiveTargetAct]);

  const handleExpand = useCallback((episode: string, act: string | undefined, open: boolean) => {
    setExpanded(prev => setFolderOpen(prev, episode, act, open));
  }, []);

  // Reads can complete after switching between two acts with identical names.
  const draftPath = nav.kind === "act" && activeEpisode?.id === nav.episodeId
    ? actPath(activeEpisode, nav.act) + "draft.md" : null;
  const cutTarget = useMemo<CutTarget>(() => nav.kind === "cut" ? nav :
    nav.kind === "act" ? { scope: "act", act: nav.act } : { scope: "original" }, [nav]);
  const cutKey = JSON.stringify([stats.projectRoot, activeEpisodeId, cutTarget.scope, cutTarget.act,
    cutTarget.scope === "episode" ? activeEpisode?.acts : null]);
  const cutState = timeline?.key === cutKey ? timeline.state : emptyCut;
  const cutRead = useRef(0);
  const cutWrites = useRef(Promise.resolve());
  const draftRead = useRef(0);
  const draftWrites = useRef(Promise.resolve());
  const failedDraft = useRef<string | null>(null);
  const reloadCut = useCallback(async () => {
    const request = ++cutRead.current;
    if (!stats.projectRoot || !activeEpisode || nav.kind !== "cut" || activeEpisode.id !== nav.episodeId) return;
    if (nav.scope === "act" && !activeEpisode.acts.includes(nav.act)) return;
    // A watcher event can arrive before the save that emitted it resolves.
    await cutWrites.current;
    if (request !== cutRead.current) return;
    return api.getCut(activeEpisode.id, activeEpisode.implicitRoot, cutTarget)
      .then(state => { if (request === cutRead.current) setTimeline({ key: cutKey, state }); })
      .catch(err => {
        if (request !== cutRead.current) return;
        setTimeline(null);
        setErrorBanner(String(err));
      });
  }, [stats.projectRoot, activeEpisode, nav, cutKey, cutTarget]);

  // An external sidecar edit may update only the asset index. Ignore unrelated
  // thumbnail, waveform and canvas updates and keep manually edited S1 intact.
  const subtitleSources = useMemo(() => {
    if (nav.kind !== "cut" || (nav.scope !== "episode" && cutState.cut.subtitles)) return "";
    const ids = new Set(cutState.cut.clips.filter(c => c.track === "v1").map(c => c.assetId));
    return JSON.stringify(assets.filter(a => a.srtText && ids.has(a.id)).map(a => [a.id, a.srtText]));
  }, [nav, cutState.cut, assets]);
  useEffect(() => { void reloadCut(); }, [reloadCut, subtitleSources]);

  const handleReorder = useCallback(async (ep: EpisodeInfo, from: number, to: number) => {
    if (reorderPending.current || from === to || !ep.acts[from] || !ep.acts[to]) return;
    const names = ep.acts.slice();
    names.splice(to, 0, ...names.splice(from, 1));
    reorderPending.current = true;
    try {
      const next = await saving(api.orderActs(ep.id, names, ep.acts));
      setStructure(next);
    } catch (err) {
      setErrorBanner(String(err));
    } finally {
      reorderPending.current = false;
    }
  }, []);

  const reloadDraft = useCallback(() => {
    const request = ++draftRead.current;
    if (!stats.projectRoot || !activeEpisode || nav.kind !== "act" || !draftPath || actTab !== "draft") return;
    api
      .getActDraft(activeEpisode.id, activeEpisode.implicitRoot, nav.act)
      .then(content => {
        if (request === draftRead.current) setDraft({ path: draftPath, content });
      })
      .catch(err => { if (request === draftRead.current) setErrorBanner(String(err)); });
  }, [stats.projectRoot, activeEpisode, nav, draftPath, actTab]);

  useEffect(() => {
    reloadDraft();
  }, [reloadDraft]);

  // Keep subscriptions live while navigation changes which cut or draft
  // should be read. Re-registering asynchronously can lose entire updates.
  const readers = useRef({ reloadCut, reloadDraft, memory });
  useLayoutEffect(() => {
    readers.current = { reloadCut, reloadDraft, memory };
  }, [reloadCut, reloadDraft, memory]);

  useEffect(() => {
    let active = true;
    const subscriptions = [
      api.onAssetUpdated((updated) => {
        if (!active || !readers.current.memory) return;
        setAssets((prev) => {
          const idx = prev.findIndex((a) => a.id === updated.id);
          if (idx === -1) return [...prev, updated];
          const next = prev.slice();
          next[idx] = updated;
          return next;
        });
      }),
      api.onAssetRemoved((removedId) => {
        if (!active || !readers.current.memory) return;
        setAssets((prev) => prev.filter((a) => a.id !== removedId));
        setSelectedId((prev) => (prev === removedId ? null : prev));
      }),
      api.onBoardReloaded((reloaded) => {
        if (!active || !readers.current.memory) return;
        setAssets(reloaded);
      }),
      api.onStructureUpdated((s) => {
        if (!active || !readers.current.memory) return;
        setStructure(s);
        void readers.current.memory.refresh();
      }),
      api.onCutChanged(() => {
        if (active) void readers.current.reloadCut();
      }),
      api.onDraftChanged(() => {
        if (active) readers.current.reloadDraft();
      }),
      api.onStats((nextStats) => {
        if (!active) return;
        setStats(current => current.projectRoot === nextStats.projectRoot ? nextStats : current);
      }),
    ];

    return () => {
      active = false;
      for (const subscription of subscriptions) void subscription.then(unlisten => unlisten());
    };
  }, []);

  useEffect(() => {
    const refresh = () => {
      api.getStats().then(next => {
        setStats(current => current.projectRoot === next.projectRoot ? next : current);
      }).catch(() => {});
    };
    refresh();
    const id = window.setInterval(refresh, 2000);
    return () => window.clearInterval(id);
  }, []);

  // Only takes in the selected episode and act appear in Selects and Generations.
  const currentActAssets = useMemo(() => {
    if (nav.kind !== "act") return [];
    const ep = structure.episodes.find((e) => e.id === nav.episodeId);
    if (!ep) return [];
    const prefix = actPath(ep, nav.act);
    return assets.filter((a) => a.relPath.startsWith(prefix));
  }, [assets, nav, structure.episodes]);

  const entryMedia = useMemo(() => !entry ? [] : assets.filter(asset => {
    const folder = folderOf(asset.relPath);
    return folder?.kind === entry.kind && folder.name === entry.name;
  }), [assets, entry]);

  const character = entry?.kind === "character";
  const entryVisuals = useMemo(() => character ? entryMedia.filter(a => a.mediaKind !== "audio") : entryMedia,
    [character, entryMedia]);
  const entryVoices = useMemo(() => character ? entryMedia.filter(a => a.mediaKind === "audio") : [],
    [character, entryMedia]);

  // Capture each folder's origin on entry or when membership changes. A drag
  // should never shift the coordinate system underneath the pointer.
  const boardMembers = libraryCanvasPath ? entryMedia.map(a => a.id).sort().join("/") : "";
  const origins = useMemo(() => libraryCanvasPath ? {
    voices: boardOrigin(entryVoices), visuals: boardOrigin(entryVisuals),
  } : null, [memory, libraryCanvasPath, boardMembers]);
  const [stackedHeight, setStackedHeight] = useState(0);
  const board = useMemo(() => origins ? libraryLayout(character ? entryVoices : null, origins.voices, origins.visuals, stackedHeight)
    : null, [origins, character, entryVoices, stackedHeight]);

  // Scoped assets for Canvas
  const scopedAssets = useMemo(() => {
    const q = search.trim().toLowerCase();
    const base =
      nav.kind === "act"
        ? actTab === "selects"
          ? currentActAssets.filter((a) => a.picked)
          : currentActAssets
        : entry
        ? board ? entryMedia.map(board.place)
          : libraryTab === "voices" ? entryVoices : entryVisuals
        : nav.kind === "generations" ? assets.filter(a => isUnsorted(a.relPath)) : assets;

    if (!q) return base;
    return base.filter((a) => a.relPath.toLowerCase().includes(q) || a.note.toLowerCase().includes(q));
  }, [
    assets,
    currentActAssets,
    entryMedia,
    entry,
    board,
    entryVisuals,
    entryVoices,
    nav,
    actTab,
    libraryTab,
    search,
  ]);

  const boardVoices = useMemo(() => board && character ? scopedAssets.filter(a => a.mediaKind === "audio") : [],
    [board, character, scopedAssets]);

  const handleEdit = useCallback((edit: Edit | CutHistoryDirection) => {
    if (!activeEpisode || cutTarget.scope === "episode") return;
    const request = ++cutRead.current;
    // S1 writes replace the entire track. The next input can arrive before
    // the previous save finishes, so base each update on the latest gesture.
    if (typeof edit !== "string" && edit.op === "subtitles") {
      setTimeline(current => current?.key === cutKey ?
        { key: cutKey, state: { ...current.state, subtitles: edit.subtitles } } : current);
    }
    // Preserve input order even when Undo follows pointer-up before the save returns.
    const write: Promise<void> = saving(cutWrites.current.then(() => typeof edit === "string"
      ? api.stepCutHistory(activeEpisode.id, edit, cutTarget)
      : api.editCut(activeEpisode.id, edit, cutTarget)
    )).then(state => {
      // A waiting watcher read must not delay the new Undo/Redo state.
      if (write === cutWrites.current) setTimeline({ key: cutKey, state });
    }).catch(err => {
      setErrorBanner(String(err));
      if (request === cutRead.current) void reloadCut();
    });
    cutWrites.current = write;
  }, [activeEpisode, cutKey, cutTarget, reloadCut]);

  const handleAddToCut = useCallback((asset: Asset) => {
    handleEdit({ op: "append", asset: asset.id });
  }, [handleEdit]);

  const handleArchiveToAct = useCallback(
    async (asset: Asset) => {
      if (!activeEpisode) return;
      try {
        setErrorBanner(null);
        const targetAct = archiveTargetAct || activeEpisode.acts[0] || "act-01";
        const snapshot = await saving(api.archiveAssetToAct(
          asset.id,
          activeEpisode.id,
          activeEpisode.implicitRoot,
          targetAct
        ));
        setAssets(snapshot.assets);
        setStructure(snapshot.structure);
        setStats(snapshot.stats);
      } catch (err) {
        setErrorBanner(String(err));
      }
    },
    [activeEpisode, archiveTargetAct]
  );

  const applySnapshot = useCallback((snapshot: {
    assets: Asset[];
    structure: ProjectStructure;
    stats: PipelineStats;
  }) => {
    setAssets(snapshot.assets);
    setStructure(snapshot.structure);
    setStats(snapshot.stats);
    const firstEp = snapshot.structure.episodes[0];
    if (firstEp) {
      setActiveEpisodeId(firstEp.id);
      setArchiveTargetAct(firstEp.acts[0] ?? "act-01");
    }
    const initialNav = pickInitialNav(snapshot.structure);
    visited.current = {};
    episodeViews.current.clear();
    failedDraft.current = null;
    setNav(initialNav);
    setLibraryTab("all");
    setExpanded(initialNav.kind === "act"
      ? setFolderOpen(new Set(), initialNav.episodeId, initialNav.act, true)
      : new Set());
    setDraft(null);
    setTimeline(null);
    setSearch("");
    if (initialNav.kind === "act" && firstEp) {
      setActTab(initialTab(snapshot.assets, firstEp, initialNav.act));
    }
    setSelectedId(null);
    setCamera("name" in initialNav ? LIBRARY_CAMERA : INITIAL_CAMERA);
  }, []);

  const recordRecent = useCallback((projectPath: string) => {
    const name =
      projectPath.split(/[/\\]/).filter(Boolean).pop() ?? projectPath;
    setRecentProjects((prev) => {
      const next: RecentProject[] = [
        { name, path: projectPath, lastOpened: Date.now() },
        ...prev.filter((p) => p.path !== projectPath),
      ];
      saveRecentProjects(next);
      return next;
    });
  }, []);

  const handleRemoveRecent = useCallback((projectPath: string) => {
    setRecentProjects((prev) => {
      const next = prev.filter((p) => p.path !== projectPath);
      saveRecentProjects(next);
      return next;
    });
  }, []);

  const openProjectAt = useCallback(async (path: string, create: boolean) => {
    const snapshot = await (create ? api.createNewProject(path) : api.openProject(path));
    flushSync(() => {
      setErrorBanner(null);
      applySnapshot(snapshot);
      recordRecent(snapshot.projectRoot);
      if (create) setActTab("draft");
    });
    return { projectRoot: snapshot.projectRoot };
  }, [applySnapshot, recordRecent]);

  const handleOpenByPath = useCallback(async (path: string) => {
    try { await openProjectAt(path, false); } catch (err) { setErrorBanner(String(err)); }
  }, [openProjectAt]);

  const handleCreateProject = useCallback(async (path: string) => {
    try { await openProjectAt(path, true); } catch (err) { setErrorBanner(String(err)); }
  }, [openProjectAt]);

  const handleOpenFolder = useCallback(async () => {
    try {
      setErrorBanner(null);
      const selected = await open({
        directory: true,
        multiple: false,
        title: "Open Mitty Project Folder",
      });
      if (!selected || Array.isArray(selected)) return;
      await handleOpenByPath(selected);
    } catch (err) {
      setErrorBanner(String(err));
    }
  }, [handleOpenByPath]);

  const handleBackToProjects = useCallback(async () => {
    if (!(await flushMemory())) return;
    try {
      await cutWrites.current;
      await api.closeProject();
    } catch (err) {
      setErrorBanner(String(err));
      return;
    }
    // Publish the closed state before a CLI caller can inspect or switch projects.
    flushSync(() => {
      setAssets([]);
      setStructure(EMPTY_STRUCTURE);
      setStats(EMPTY_STATS);
      setTimeline(null);
      setDraft(null);
      setExpanded(new Set());
      setSelectedId(null);
      setSearch("");
    });
  }, [flushMemory]);

  const handleNavigate = useCallback((next: NavSection, tab?: ActTab, entryTab: LibraryTab = "all") => {
    if ("name" in next) setLibraryTab(entryTab);
    if (next.kind === "memory") next = documentTarget(next.path);
    if ("episodeId" in next) {
      setActiveEpisodeId(next.episodeId);
      handleExpand(next.episodeId, next.act, true);
      if (next.act) setArchiveTargetAct(next.act);
      if (next.kind === "act") {
        setActTab(tab ?? "generations");
      }
    }
    setNav(next);
    setSearch("");
    setSelectedId(null);
    setCamera("name" in next ? LIBRARY_CAMERA : INITIAL_CAMERA);
  }, [handleExpand, documentTarget]);

  const prepareEpisodeSwitch = useCallback(async () => {
    if (!(await flushMemory())) return false;
    // Clicking the project button blurs the current editor and starts its
    // save. Keep that editor mounted until its own writes finish.
    await Promise.all([draftWrites.current, cutWrites.current]);
    if (draftPath && failedDraft.current === draftPath) {
      setErrorBanner("The draft could not be saved. Edit it to retry before switching episodes.");
      return false;
    }
    if (editing()) {
      setErrorBanner("Finish the current edit before switching episodes.");
      return false;
    }
    return true;
  }, [draftPath, flushMemory]);

  const switchEpisode = async (episode: EpisodeInfo) => {
    if (!(await prepareEpisodeSwitch())) return;
    libraryRef.current?.search("", null);
    const destination = episodeView(episodeViews.current, episode, assets);
    handleNavigate(destination.nav, destination.tab);
  };

  const openSection = (target: ProjectSection) => {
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
    const destination = episodeView(episodeViews.current, activeEpisode, assets, archiveTargetAct);
    handleNavigate(destination.nav, destination.tab);
  };

  // A new entry may arrive from the watcher or a refresh while the collection is empty.
  useEffect(() => {
    if (nav.kind !== "collection" || nav.filtered) return;
    const [name] = nav.collection === "character" ? structure.characters : structure.locations;
    if (name) handleNavigate({ kind: nav.collection, name });
  }, [nav, structure, handleNavigate]);

  const refreshProject = useCallback(async (target?: TrashItem) => {
    if (!memory || refreshing) return;
    if (!(await flushMemory())) return;
    if (draftPath && failedDraft.current === draftPath) {
      setErrorBanner("The draft could not be saved. Edit it to retry before refreshing or deleting.");
      return;
    }
    if (editing()) {
      setErrorBanner("Finish the current edit or wait for it to save, then try again.");
      return;
    }
    // A full scan can outlive the native confirmation. Keep the selection and
    // editor stable until the new snapshot is committed, including CLI writes.
    const focused = document.activeElement;
    document.body.inert = true;
    setRefreshing(true);
    setErrorBanner(null);
    try {
      await saving((async () => {
        const snapshot = target ? await api.trashItem(memory.root, target) : await api.refreshProject(memory.root);
        if (!snapshot) return; // Cancelled.
        const { structure: next, assets: media } = snapshot;
        pruneEpisodeViews(episodeViews.current, next.episodes);
        const folders = new Set(next.episodes.flatMap(ep => [ep.id, ...ep.acts.map(act => folderKey(ep.id, act))]));
        await memory.refresh();
        const notes = memory.snapshot();
        flushSync(() => {
          setAssets(media);
          setStructure(next);
          setStats(snapshot.stats);
          setSelectedId(id => id && media.some(a => a.id === id) ? id : null);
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
              const destination = episodeView(episodeViews.current, next.episodes[0], media);
              handleNavigate(destination.nav, destination.tab);
            } else if (!ep) handleNavigate(pickInitialNav(next));
            else if (nav.act && !ep.acts.includes(nav.act)) {
              const act = ep.acts[0];
              handleNavigate(nav.kind === "description" ? { kind: "description", episodeId: ep.id, act }
                : { kind: "act", episodeId: ep.id, act }, actTab);
            }
          } else if (nav.kind === "memory" && !notes.error && !notes.entries.some(e => e.path === nav.path && e.kind === "note")) {
            const sibling = notes.entries.find(e => e.kind === "note" && parentFolder(e.path) === parentFolder(nav.path));
            handleNavigate(sibling ? { kind: "memory", path: sibling.path } : pickInitialNav(next));
          }
        });
      })());
    } catch (err) {
      setErrorBanner(String(err));
    } finally {
      document.body.inert = false;
      if (focused instanceof HTMLElement && focused.isConnected) focused.focus({ preventScroll: true });
      setRefreshing(false);
    }
  }, [memory, refreshing, flushMemory, activeEpisodeId, entry, nav, actTab, draftPath, handleNavigate]);

  const handleCreateBucket = useCallback(
    async (
      kind: BucketKind,
      name: string,
      parent?: EpisodeInfo
    ) => {
      try {
        const clean = name
          .trim()
          .replace(/[/\\:*?"<>|]/g, "")
          .replace(/^\.+/, "")
          .trim();
        if (!clean) return;
        // Creating an episode may migrate a legacy project's root documents.
        if (kind === "episode" && !(await prepareEpisodeSwitch())) return;
        const nextStruct = await saving(api.createBucket(
          kind,
          clean,
          parent?.id,
          parent?.implicitRoot
        ));
        setStructure(nextStruct);
        if (kind === "character" || kind === "location" || kind === "prop") {
          handleNavigate({ kind, name: clean });
        } else if (kind === "episode") {
          libraryRef.current?.search("", null);
          handleNavigate({ kind: "act", episodeId: clean, act: "act-01" }, "draft");
        } else if (parent) {
          handleNavigate({ kind: "act", episodeId: parent.id, act: clean }, "draft");
        }
      } catch (err) {
        setErrorBanner(String(err));
      }
    },
    [handleNavigate, prepareEpisodeSwitch]
  );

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
    setNav(prev => {
      if ("name" in prev &&
        prev.kind === kind && prev.name === oldName) return { ...prev, name: clean };
      if ("episodeId" in prev &&
        kind === "episode" && prev.episodeId === oldName) return { ...prev, episodeId: clean };
      if ((prev.kind === "act" || prev.kind === "description" || (prev.kind === "cut" && prev.scope === "act")) &&
        kind === "act" && prev.act === oldName &&
        prev.episodeId === (episode ?? activeEpisodeId)) return { ...prev, act: clean };
      return prev;
    });
  }, [activeEpisodeId, memory, nav]);

  const handleRenameBucket = useCallback(
    async (
      kind: BucketKind,
      oldName: string,
      newName: string,
      parent?: EpisodeInfo
    ) => {
      try {
        const clean = newName
          .trim()
          .replace(/[/\\:*?"<>|]/g, "")
          .replace(/^\.+/, "")
          .trim();
        if (!clean || clean === oldName) return;
        if (!(await flushMemory())) return;
        const snapshot = await saving(api.renameBucket(
          kind,
          oldName,
          clean,
          parent?.id,
          parent?.implicitRoot
        ));
        setAssets(snapshot.assets);
        setStructure(snapshot.structure);
        setStats(snapshot.stats);
        reflectRename({ kind, old: oldName, new: clean, episode: parent?.id });
      } catch (err) {
        setErrorBanner(String(err));
      }
    },
    [reflectRename, flushMemory]
  );

  const handleMoveAsset = useCallback(
    (id: string, x: number, y: number, commit: boolean) => {
      if (board) {
        const asset = scopedAssets.find(item => item.id === id);
        if (!asset) return;
        ({ x, y } = board.toBoard(asset, x, y));
      }
      setAssets((prev) =>
        prev.map((a) => (a.id === id ? { ...a, canvasX: x, canvasY: y } : a))
      );
      if (commit) {
        saving(api.updateAssetPosition(id, x, y)).catch((err) => {
          setErrorBanner(String(err));
        });
      }
    },
    [board, character, scopedAssets]
  );

  const handleSaveDraft = useCallback(
    (content: string) => {
      if (!activeEpisode || nav.kind !== "act" || !draftPath) return;
      draftRead.current++;
      setDraft({ path: draftPath, content });
      draftWrites.current = saving(draftWrites.current.then(() => api.saveActDraft(
          activeEpisode.id,
          activeEpisode.implicitRoot,
          nav.act,
          content
        )))
        .then(() => { if (failedDraft.current === draftPath) failedDraft.current = null; })
        .catch(err => { failedDraft.current = draftPath; setErrorBanner(String(err)); });
    },
    [activeEpisode, nav, draftPath]
  );

  const handleSaveSrt = useCallback((asset: Asset, srtContent: string, auto: boolean) => {
    saving(api.saveAssetSrt(asset.id, srtContent, auto))
      .then((updated) => {
        setAssets((prev) =>
          prev.map((a) => (a.id === updated.id ? updated : a))
        );
      })
      .catch((err) => setErrorBanner(String(err)));
  }, []);

  const handleImportFiles = useCallback(
    async (mode: "any" | "audio" | "visual" = "any") => {
      if (!stats.projectRoot) return;
      let targetRelDir = "generations";
      if (nav.kind === "character") {
        targetRelDir =
          mode === "audio"
            ? `assets/characters/${nav.name}/voices`
            : `assets/characters/${nav.name}`;
      } else if (nav.kind === "location" || nav.kind === "prop") {
        targetRelDir = `assets/${nav.kind === "location" ? "locations" : "props"}/${nav.name}`;
      } else if (nav.kind === "act" && activeEpisode) {
        targetRelDir = activeEpisode.implicitRoot
          ? `acts/${nav.act}/generations`
          : `episodes/${nav.episodeId}/acts/${nav.act}/generations`;
      }

      try {
        setErrorBanner(null);
        const picked = await open({
          multiple: true,
          directory: false,
          title:
            mode === "audio"
              ? "Import Voice References"
              : mode === "visual" ? "Import Visual References" : "Import Media References",
          filters:
            mode === "audio"
              ? [
                  {
                    name: "Audio",
                    extensions: ["wav", "mp3", "m4a", "aac", "flac", "ogg"],
                  },
                ]
              : [
                  {
                    name: "Media",
                    extensions: [
                      "png",
                      "jpg",
                      "jpeg",
                      "webp",
                      "mp4",
                      "mov",
                      "mkv",
                      "webm",
                      ...(mode === "any" ? ["wav", "mp3", "m4a", "flac"] : []),
                    ],
                  },
                ],
        });
        if (!picked) return;
        const paths = Array.isArray(picked) ? picked : [picked];
        if (paths.length === 0) return;
        await saving(api.importMediaFiles(targetRelDir, paths));
      } catch (err) {
        setErrorBanner(String(err));
      }
    },
    [stats.projectRoot, nav, libraryTab, activeEpisode]
  );

  const handleTogglePick = useCallback((asset: Asset) => {
    saving(api.toggleAssetPick(asset.id, !asset.picked))
      .then((updated) => {
        setAssets((prev) =>
          prev.map((a) => (a.id === updated.id ? updated : a))
        );
      })
      .catch((err) => setErrorBanner(String(err)));
  }, []);

  const handleToggleReference = useCallback((asset: Asset) => {
    saving(api.setReferenceRejected(asset.id, !asset.referenceRejected))
      .then((updated) => {
        setAssets((prev) => prev.map((a) => a.id === updated.id
          ? { ...a, referenceRejected: updated.referenceRejected } : a));
      })
      .catch((err) => setErrorBanner(String(err)));
  }, []);

  const handleTelemetry = useCallback((visible: number, decoders: number) => {
    setVisibleCount(visible);
    setActiveDecoders(decoders);
  }, []);

  const { breadcrumb, emptyHint } = useMemo(() => {
    if (!stats.projectRoot) {
      return {
        breadcrumb: "Mitty",
        emptyHint: "",
      };
    }
    if (nav.kind === "collection") return { breadcrumb: "", emptyHint: "" };
    if (nav.kind === "memory") {
      const parent = parentFolder(nav.path);
      const trail = parent ? parent.split("/") : [];
      return { breadcrumb: ["Memory", ...trail, noteTitle(nav.path)].join(" / "), emptyHint: "" };
    }
    const epPrefix = "episodeId" in nav
      ? `${folderLabel("episode", nav.episodeId)} / ` : "";
    if (nav.kind === "description") {
      const act = nav.act ? `${folderLabel("act", nav.act)} / ` : "";
      return { breadcrumb: `${epPrefix}${act}Description`, emptyHint: "" };
    }

    if (nav.kind === "character") {
      return {
        breadcrumb: nav.name,
        emptyHint:
          libraryTab === "voices"
            ? `Import or drop multiple voice references (.wav/.mp3/.m4a) into assets/characters/${nav.name}/voices/`
            : `Import or drop multiple visual appearance references (.png/.jpg/.mp4) into assets/characters/${nav.name}/visuals/`,
      };
    }
    if (nav.kind === "location" || nav.kind === "prop") {
      return {
        breadcrumb: nav.kind === "location" ? nav.name : `Props / ${nav.name}`,
        emptyHint: `Use Import to add ${nav.kind} references for ${nav.name}.`,
      };
    }
    if (nav.kind === "act") {
      const folder = activeEpisode ? actPath(activeEpisode, nav.act) : "";
      const actTitle = folderLabel("act", nav.act);
      return {
        breadcrumb: `${epPrefix}${actTitle} / ${tabLabels[actTab]}`,
        emptyHint:
          actTab === "selects"
            ? `Open Generations in ${actTitle} and select the takes you want to keep.`
            : `Drop generated takes into ${folder}generations/ or archive them from Unsorted.`,
      };
    }
    if (nav.kind === "cut") {
      return {
        breadcrumb: `${epPrefix}Cut`,
        emptyHint: "",
      };
    }
    return {
      breadcrumb: "Unsorted",
      emptyHint:
        "Drop raw AI generations anywhere in your folder or generations/.",
    };
  }, [
    stats.projectRoot,
    nav,
    actTab,
    libraryTab,
    activeEpisode,
  ]);

  // Scope switching follows the act visible in the episode monitor. An explicit
  // sidebar, dropdown or CLI selection always wins, including on an empty act.
  const actAtPlayhead = (episode: EpisodeInfo) => {
    if (nav.kind === "cut" && nav.scope === "episode" && episode.id === nav.episodeId) {
      const playing = transportRef.current?.state().act;
      if (playing && episode.acts.includes(playing)) return playing;
    }
    return episode.acts.includes(archiveTargetAct) ? archiveTargetAct : episode.acts[0];
  };
  const archiveLabel = nav.kind === "generations" ? folderLabel("act", archiveTargetAct) : null;
  const pickActionLabel = nav.kind === "act" && actTab === "generations" ? "Select" : null;

  useDesktopControl((cmd) => {
    if (cmd.type === "state") {
      const terminal = terminalRef.current?.state();
      const video = canvasRef.current?.videoState() ?? transportRef.current?.videoState() ?? null;
      return {
        projectRoot: stats.projectRoot, nav: stats.projectRoot ? nav : null, episode: activeEpisode?.id,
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
        preview: video?.asset ?? canvasRef.current?.current() ?? null,
        video,
        library: libraryRef.current?.state() ?? null,
        memory: memory?.summary(documentKey ?? libraryCanvasPath) ?? null,
        transport: transportRef.current?.state() ?? null,
        terminal: terminal ?? { visible: false, activeTab: null, tabs: [] },
        terminalReady: terminal?.tabs.some(t => t.id === terminal.activeTab && t.status === "running") ?? false,
        error: errorBanner,
      };
    }
    if (cmd.type === "recent") return recentProjects;
    if (cmd.type === "quit") {
      if (stats.projectRoot) throw new Error("close the project before quitting");
      return;
    }
    if (cmd.type === "forget") return handleRemoveRecent(cmd.path);
    if (cmd.type === "dismiss") return setErrorBanner(null);
    if (cmd.type === "open") {
      if (stats.projectRoot && stats.projectRoot !== cmd.path) {
        throw new Error("a project is open; close it explicitly before switching");
      }
      if (stats.projectRoot === cmd.path) return { projectRoot: stats.projectRoot };
      return openProjectAt(cmd.path, cmd.create);
    }
    if (!stats.projectRoot) throw new Error("open a project first");
    if (cmd.type === "prepare" || cmd.type === "refresh") {
      if (cmd.root !== stats.projectRoot) throw new Error("active project changed");
      if (cmd.type === "prepare" && cmd.writes && memory?.dirty) {
        throw new Error("busy: resolve unsaved document edits first");
      }
      if (cmd.type === "refresh") {
        if (cmd.structure) setStructure(cmd.structure);
        if (cmd.rename) reflectRename(cmd.rename);
        if (cmd.memory || cmd.structure) return memory?.refresh();
      }
      return;
    }
    if (cmd.type === "close") return handleBackToProjects();
    if (cmd.type === "search" && cmd.library) {
      return libraryRef.current?.search(cmd.query, cmd.kind ?? null);
    }
    if (cmd.type === "expand" || cmd.type === "collapse") {
      if (cmd.library) return libraryRef.current?.expand(cmd.library, cmd.type === "expand");
      if (cmd.memory != null && memory) {
        const folder = cmd.memory === "." ? "" : cmd.memory;
        return memory.refresh().then(() => {
          if (folder && !memory.snapshot().entries.some(e => e.kind === "folder" && e.path === folder)) {
            throw new Error("unknown memory folder");
          }
          memory.expand(folder, cmd.type === "expand");
        });
      }
      const ep = cmd.episode ? structure.episodes.find(e => e.id === cmd.episode) : activeEpisode;
      if (!ep) throw new Error("unknown episode");
      if (cmd.act && !ep.acts.includes(cmd.act)) throw new Error("unknown act");
      handleExpand(ep.id, cmd.act ?? undefined, cmd.type === "expand");
      return;
    }
    if (cmd.type === "go") {
      if (cmd.scope && cmd.view !== "cut") throw new Error("--scope is only for the cut view");
      if (cmd.view === "memory" || cmd.view === "bible") {
        if (!memory) throw new Error("open a project first");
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
      } else if (view === "generations") {
        target = { kind: "generations" };
      } else if (view === "description") {
        if (name || cmd.tab) throw new Error("use -e EP and optionally -a ACT for a description");
        target = { kind: "description", episodeId: ep.id, act: cmd.act ?? undefined };
      } else if (view === "cut") {
        const scope = cmd.scope ?? (cmd.act ? "act" : "original");
        if (scope === "act") {
          const act = cmd.act ?? name ?? actAtPlayhead(ep);
          if (!ep.acts.includes(act)) throw new Error("unknown act");
          target = { kind: "cut", episodeId: ep.id, scope, act };
        } else {
          if (cmd.act) throw new Error("only the act scope accepts --act");
          target = { kind: "cut", episodeId: ep.id, scope };
        }
      } else {
        const act = cmd.act ?? name ?? (nav.kind === "act" && nav.episodeId === ep.id ? nav.act : ep.acts[0]);
        if (!ep.acts.includes(act)) throw new Error("unknown act");
        target = { kind: "act", episodeId: ep.id, act };
      }
      if (cmd.act && !ep.acts.includes(cmd.act)) throw new Error("unknown act");
      if (!("episodeId" in target)) setActiveEpisodeId(ep.id);
      if (cmd.act) setArchiveTargetAct(cmd.act);
      handleNavigate(target, view === "draft" || view === "selects" ? view : undefined, cmd.tab ?? "all");
      return target;
    }
    if (cmd.type === "terminal") {
      if (!terminalRef.current) throw new Error("terminal panel is not ready");
      return terminalRef.current.change(cmd);
    }
    if (cmd.type === "target") {
      const ep = cmd.episode ? structure.episodes.find(e => e.id === cmd.episode) : activeEpisode;
      if (!ep?.acts.includes(cmd.name)) throw new Error("unknown archive act");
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
      const inset = entry ? LIBRARY_TAB_INSET : 0;
      setCamera(c => ({ ...c, x: 32 - matched.canvasX * c.zoom, y: inset + 40 - matched.canvasY * c.zoom }));
      if (cmd.type === "preview") {
        return canvasRef.current.preview(matched);
      }
      return;
    }
    throw new Error("unsupported window action");
  });

  if (!stats.projectRoot || !memory) {
    return (
      <ProjectsHome
        recent={recentProjects}
        errorBanner={errorBanner}
        onDismissError={() => setErrorBanner(null)}
        onCreateProject={handleCreateProject}
        onOpenFolder={handleOpenFolder}
        onOpenRecent={handleOpenByPath}
        onRemoveRecent={handleRemoveRecent}
      />
    );
  }

  return (
    <div className="app-shell">
      <Sidebar
        key={stats.projectRoot}
        activeEpisode={activeEpisode}
        onSwitchEpisode={switchEpisode}
        section={section}
        libraryRef={libraryRef}
        projectRoot={stats.projectRoot}
        memory={memory}
        onMemoryRename={(oldPath, newPath) => reflectRename({ kind: "memory", old: oldPath, new: newPath })}
        structure={structure}
        assets={assets}
        actTab={actTab}
        expanded={expanded}
        onExpand={handleExpand}
        onReorder={handleReorder}
        nav={nav}
        onBackToProjects={handleBackToProjects}
        refreshing={refreshing}
        onRefresh={() => void refreshProject()}
        onTrash={refreshProject}
        onNavigate={handleNavigate}
        onCreateBucket={handleCreateBucket}
        onRenameBucket={handleRenameBucket}
      />

      <div className="main-column">
        <TopBar
          section={section}
          onOpenSection={openSection}
          breadcrumb={breadcrumb}
          cutControls={nav.kind === "cut" && activeEpisode ? (
            <CutSwitcher episode={activeEpisode} nav={nav} currentAct={() => actAtPlayhead(activeEpisode)} onChange={handleNavigate} />
          ) : null}
          hasProject
          search={search}
          showSearch={showMediaTools}
          terminalVisible={terminalVisible}
          archiveTarget={
            nav.kind === "generations" && activeEpisode
              ? {
                  episodes: structure.episodes,
                  selectedEpisode: activeEpisode.id,
                  selectedAct: archiveTargetAct,
                  onChange: (episode, act) => {
                    setActiveEpisodeId(episode);
                    setArchiveTargetAct(act);
                  },
                }
              : null
          }
          onImportFiles={
            showMediaTools
              ? () => handleImportFiles(nav.kind === "character" && libraryTab === "voices" ? "audio" : "any")
              : null
          }
          onSearchChange={setSearch}
          onTerminalVisibleChange={changeTerminalVisibility}
        />

        {errorBanner && (
          <div className="error-banner" onClick={() => setErrorBanner(null)}>
            {errorBanner}
          </div>
        )}

        <div className="content-row" id="project-content" role={section ? "tabpanel" : undefined}
          aria-labelledby={section ? `section-${section}` : undefined}>
          <main className="stage-wrap">
            {entry && (
              <LibraryViews activeTab={libraryTab} visualsCount={entryVisuals.length}
                voicesCount={character ? entryVoices.length : undefined}
                onChangeTab={tab => {
                  if (tab === libraryTab) return;
                  setLibraryTab(tab);
                  setSelectedId(null);
                  setCamera(LIBRARY_CAMERA);
                }} />
            )}
            {nav.kind === "collection" && nav.filtered ? (
              <div className="collection-empty" role="status">
                <h2>No matching locations</h2>
                <button type="button" className="tb-btn tb-btn-ink"
                  onClick={() => libraryRef.current?.search("", null)}>Show all locations</button>
              </div>
            ) : nav.kind === "collection" ? (
              <div className="collection-empty">
                <h2>No {nav.collection}s yet</h2>
                <button className="tb-btn tb-btn-ink" type="button"
                  onClick={() => libraryRef.current?.startCreate(nav.collection)}>New {nav.collection}</button>
              </div>
            ) : documentKey ? (
              <MemoryView key={documentKey} memory={memory} session={memory.note(documentKey)} />
            ) : nav.kind === "cut" && activeEpisode ? (
              <CutView
                episode={activeEpisode}
                assets={assets}
                state={cutState}
                key={cutKey}
                target={nav}
                onReorder={handleReorder}
                onOpenAct={act => handleNavigate({ kind: "cut", episodeId: activeEpisode.id, scope: "act", act })}
                control={transportRef}
                onEdit={handleEdit}
                onTelemetryChange={handleTelemetry}
              />
            ) : nav.kind === "act" && actTab === "draft" && activeEpisode ? (
              draftPath && draft?.path === draftPath ? (
                <DraftView
                  key={draftPath}
                  title="Script Draft"
                  filePathLabel={draftPath}
                  content={draft.content}
                  onSave={handleSaveDraft}
                />
              ) : <div role="status" className="sb-empty-hint">Loading draft…</div>
            ) : (
              <Canvas
                libraryBoard={libraryCanvasPath && board ? {
                  memory, path: libraryCanvasPath, visualHeader: board.visualHeader,
                  left: board.left, voiceHeader: board.voiceHeader, onStack: setStackedHeight,
                  voices: character ? boardVoices.length : undefined, visuals: scopedAssets.length - boardVoices.length,
                  searching: !!search.trim(), onImport: handleImportFiles,
                  onExpand: () => setLibraryTab("profile"),
                } : undefined}
                control={canvasRef}
                assets={scopedAssets}
                camera={camera}
                selectedId={selectedId}
                emptyHint={emptyHint}
                archiveLabel={archiveLabel}
                pickActionLabel={pickActionLabel}
                cutLabel={nav.kind === "act" ? folderLabel("act", nav.act) + " cut" : "Original cut"}
                showSrtStrip={nav.kind === "act" && actTab === "selects"}
                imagePreviewEnabled={nav.kind === "character" || nav.kind === "location" || nav.kind === "prop"}
                onCameraChange={setCamera}
                onSelect={setSelectedId}
                onMoveAsset={handleMoveAsset}
                onTogglePick={handleTogglePick}
                onToggleReference={handleToggleReference}
                onTrash={refreshProject}
                onAddToCut={handleAddToCut}
                onArchiveToAct={
                  nav.kind === "generations"
                    ? handleArchiveToAct
                    : undefined
                }
                onSaveSrt={handleSaveSrt}
                onTelemetryChange={handleTelemetry}
              />
            )}

            <StatusHud
              stats={stats}
              visibleCount={visibleCount}
              activeDecoders={activeDecoders}
              zoom={showMediaTools ? camera.zoom : null}
              onResetCamera={() => setCamera(entry ? LIBRARY_CAMERA : INITIAL_CAMERA)}
            />
          </main>

          <TerminalPanel
            key={stats.projectRoot}
            control={terminalRef}
            onVisibleChange={changeTerminalVisibility}
            projectRoot={stats.projectRoot}
            visible={terminalVisible}
          />
        </div>
      </div>
    </div>
  );
}
