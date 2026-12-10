import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { api } from "./api";
import type {
  ActTab,
  Asset,
  Camera,
  CharacterTab,
  CutTimeline,
  NavSection,
  PipelineStats,
  ProjectStructure,
} from "./types";
import { ProjectsHome, type RecentProject } from "./components/ProjectsHome";
import { Sidebar } from "./components/Sidebar";
import { TopBar } from "./components/TopBar";
import { Canvas } from "./components/Canvas";
import { VoiceStrip } from "./components/VoiceStrip";
import { DraftView } from "./components/DraftView";
import { CutView } from "./components/CutView";
import { TerminalPanel } from "./components/TerminalPanel";
import { StatusHud } from "./components/StatusHud";

const INITIAL_CAMERA: Camera = { x: 24, y: 20, zoom: 1 };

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
  environments: [],
  episodes: [],
  hasUnsorted: false,
};

const EMPTY_CUT: CutTimeline = { version: 1, clips: [] };
const RECENT_KEY = "mitty:recent-projects";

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
  if (s.environments.length > 0) {
    return { kind: "environment", name: s.environments[0] };
  }
  return firstEp
    ? { kind: "cut", episodeId: firstEp.id }
    : { kind: "generations" };
}

export function App() {
  const [assets, setAssets] = useState<Asset[]>([]);
  const [recentProjects, setRecentProjects] = useState<RecentProject[]>(
    loadRecentProjects
  );
  const [structure, setStructure] = useState<ProjectStructure>(EMPTY_STRUCTURE);
  const [stats, setStats] = useState<PipelineStats>(EMPTY_STATS);
  const [activeEpisodeId, setActiveEpisodeId] = useState<string>("ep-01");
  const [nav, setNav] = useState<NavSection>({ kind: "generations" });
  const [actTab, setActTab] = useState<ActTab>("generations");
  const [characterTab, setCharacterTab] = useState<CharacterTab>("all");
  const [actDraft, setActDraft] = useState<string>("");
  const [archiveTargetAct, setArchiveTargetAct] = useState<string>("act-01");
  const [cut, setCut] = useState<CutTimeline>(EMPTY_CUT);

  const [camera, setCamera] = useState<Camera>(INITIAL_CAMERA);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [agentOpen, setAgentOpen] = useState(true);
  const [visibleCount, setVisibleCount] = useState(0);
  const [activeDecoders, setActiveDecoders] = useState(0);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);

  const cutSaveTimerRef = useRef<number | null>(null);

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

  const reloadCut = useCallback(() => {
    if (!stats.projectRoot || !activeEpisode) return;
    api
      .getCut(activeEpisode.id, activeEpisode.implicitRoot)
      .then(setCut)
      .catch(() => {});
  }, [stats.projectRoot, activeEpisode]);

  useEffect(() => {
    reloadCut();
  }, [reloadCut]);

  const reloadDraft = useCallback(() => {
    if (!stats.projectRoot || !activeEpisode || nav.kind !== "act") return;
    api
      .getActDraft(activeEpisode.id, activeEpisode.implicitRoot, nav.act)
      .then(setActDraft)
      .catch(() => {});
  }, [stats.projectRoot, activeEpisode, nav]);

  useEffect(() => {
    reloadDraft();
  }, [reloadDraft]);

  useEffect(() => {
    let active = true;
    const unlisteners: Array<() => void> = [];

    (async () => {
      const u1 = await api.onAssetUpdated((updated) => {
        if (!active) return;
        setAssets((prev) => {
          const idx = prev.findIndex((a) => a.id === updated.id);
          if (idx === -1) return [...prev, updated];
          const next = prev.slice();
          next[idx] = updated;
          return next;
        });
      });
      const u2 = await api.onAssetRemoved((removedId) => {
        if (!active) return;
        setAssets((prev) => prev.filter((a) => a.id !== removedId));
        setSelectedId((prev) => (prev === removedId ? null : prev));
      });
      const u3 = await api.onBoardReloaded((reloaded) => {
        if (!active) return;
        setAssets(reloaded);
      });
      const u4 = await api.onStructureUpdated((s) => {
        if (!active) return;
        setStructure(s);
      });
      const u5 = await api.onCutChanged(() => {
        if (!active) return;
        reloadCut();
      });
      const u6 = await api.onDraftChanged(() => {
        if (!active) return;
        reloadDraft();
      });
      const u7 = await api.onStats((nextStats) => {
        if (!active) return;
        setStats(nextStats);
      });
      unlisteners.push(u1, u2, u3, u4, u5, u6, u7);
    })();

    return () => {
      active = false;
      unlisteners.forEach((fn) => fn());
    };
  }, [reloadCut, reloadDraft]);

  useEffect(() => {
    const refresh = () => {
      api.getStats().then(setStats).catch(() => {});
    };
    refresh();
    const id = window.setInterval(refresh, 2000);
    return () => window.clearInterval(id);
  }, []);

  // All assets belonging to the currently active Act (for Selects vs Generations tabs)
  const currentActAssets = useMemo(() => {
    if (nav.kind !== "act") return [];
    const ep = structure.episodes.find((e) => e.id === nav.episodeId);
    const prefix = ep?.implicitRoot
      ? `acts/${nav.act}/`
      : `episodes/${nav.episodeId}/acts/${nav.act}/`;
    return assets.filter((a) => a.relPath.startsWith(prefix));
  }, [assets, nav, structure.episodes]);

  const actSelectsCount = useMemo(
    () => currentActAssets.filter((a) => a.picked).length,
    [currentActAssets]
  );

  // All assets belonging to the currently active Character (multiple visual refs + multiple voice refs)
  const currentCharacterAssets = useMemo(() => {
    if (nav.kind !== "character") return [];
    const prefix = `assets/characters/${nav.name}/`;
    return assets.filter((a) => a.relPath.startsWith(prefix));
  }, [assets, nav]);

  const characterVisuals = useMemo(
    () => currentCharacterAssets.filter((a) => a.mediaKind !== "audio"),
    [currentCharacterAssets]
  );

  const characterVoices = useMemo(
    () => currentCharacterAssets.filter((a) => a.mediaKind === "audio"),
    [currentCharacterAssets]
  );

  // Scoped assets for Canvas
  const scopedAssets = useMemo(() => {
    const q = search.trim().toLowerCase();
    const base =
      nav.kind === "act"
        ? actTab === "selects"
          ? currentActAssets.filter((a) => a.picked)
          : currentActAssets
        : nav.kind === "character"
        ? characterTab === "voices"
          ? characterVoices
          : characterVisuals
        : assets.filter((a) => {
            if (nav.kind === "environment") {
              return (
                a.relPath.startsWith(`assets/environments/${nav.name}/`) ||
                a.relPath.startsWith(`assets/scenes/${nav.name}/`)
              );
            }
            if (nav.kind === "generations") {
              return (
                !a.relPath.startsWith("assets/characters/") &&
                !a.relPath.startsWith("assets/environments/") &&
                !a.relPath.startsWith("assets/scenes/") &&
                !a.relPath.startsWith("episodes/") &&
                !a.relPath.startsWith("acts/")
              );
            }
            return true;
          });

    if (!q) return base;
    return base.filter((a) => a.relPath.toLowerCase().includes(q));
  }, [
    assets,
    currentActAssets,
    characterVisuals,
    characterVoices,
    nav,
    actTab,
    characterTab,
    search,
  ]);

  const handleChangeCut = useCallback(
    (next: CutTimeline) => {
      setCut(next);
      if (!activeEpisode) return;
      if (cutSaveTimerRef.current !== null) {
        window.clearTimeout(cutSaveTimerRef.current);
      }
      cutSaveTimerRef.current = window.setTimeout(() => {
        api
          .saveCut(activeEpisode.id, activeEpisode.implicitRoot, next)
          .catch((err) => setErrorBanner(String(err)));
      }, 220);
    },
    [activeEpisode]
  );

  const handleAddToCut = useCallback(
    (asset: Asset) => {
      if (!activeEpisode) return;
      const dur = Math.max(1.5, (asset.durationMs ?? 3000) / 1000);
      if (asset.mediaKind === "video") {
        const vEnd = cut.clips
          .filter((c) => c.track === "v1")
          .reduce((m, c) => Math.max(m, c.startSec + c.durationSec), 0);
        const linkId = `lnk_${Date.now().toString(36)}`;
        handleChangeCut({
          ...cut,
          clips: [
            ...cut.clips,
            {
              id: `v_${linkId}`,
              track: "v1",
              linkId,
              assetId: asset.id,
              assetRelPath: asset.relPath,
              startSec: Number(vEnd.toFixed(2)),
              inSec: 0,
              durationSec: Number(dur.toFixed(2)),
            },
            {
              id: `a_${linkId}`,
              track: "a1",
              linkId,
              assetId: asset.id,
              assetRelPath: asset.relPath,
              startSec: Number(vEnd.toFixed(2)),
              inSec: 0,
              durationSec: Number(dur.toFixed(2)),
            },
          ],
        });
      } else if (asset.mediaKind === "audio") {
        const a2End = cut.clips
          .filter((c) => c.track === "a2")
          .reduce((m, c) => Math.max(m, c.startSec + c.durationSec), 0);
        handleChangeCut({
          ...cut,
          clips: [
            ...cut.clips,
            {
              id: `aud_${Date.now().toString(36)}`,
              track: "a2",
              linkId: null,
              assetId: asset.id,
              assetRelPath: asset.relPath,
              startSec: Number(a2End.toFixed(2)),
              inSec: 0,
              durationSec: Number(dur.toFixed(2)),
            },
          ],
        });
      }
    },
    [activeEpisode, cut, handleChangeCut]
  );

  const handleArchiveToAct = useCallback(
    async (asset: Asset) => {
      if (!activeEpisode) return;
      try {
        setErrorBanner(null);
        const targetAct = archiveTargetAct || activeEpisode.acts[0] || "act-01";
        const snapshot = await api.archiveAssetToAct(
          asset.id,
          activeEpisode.id,
          activeEpisode.implicitRoot,
          targetAct
        );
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
    setNav(initialNav);
    if (initialNav.kind === "act" && firstEp) {
      const pfx = firstEp.implicitRoot
        ? `acts/${initialNav.act}/`
        : `episodes/${initialNav.episodeId}/acts/${initialNav.act}/`;
      const hasSelects = snapshot.assets.some(
        (a) => a.relPath.startsWith(pfx) && a.picked
      );
      setActTab(hasSelects ? "selects" : "generations");
    }
    setSelectedId(null);
    setCamera(INITIAL_CAMERA);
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

  const handleOpenByPath = useCallback(
    async (projectPath: string) => {
      try {
        setErrorBanner(null);
        const snapshot = await api.openProject(projectPath);
        applySnapshot(snapshot);
        recordRecent(projectPath);
      } catch (err) {
        setErrorBanner(String(err));
      }
    },
    [applySnapshot, recordRecent]
  );

  const handleCreateProject = useCallback(
    async (fullPath: string) => {
      try {
        setErrorBanner(null);
        const snapshot = await api.createNewProject(fullPath);
        applySnapshot(snapshot);
        recordRecent(fullPath);
        setActTab("draft");
      } catch (err) {
        setErrorBanner(String(err));
      }
    },
    [applySnapshot, recordRecent]
  );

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
    try {
      await api.closeProject();
    } catch {
      // ignore
    }
    setAssets([]);
    setStructure(EMPTY_STRUCTURE);
    setStats(EMPTY_STATS);
    setCut(EMPTY_CUT);
    setActDraft("");
    setSelectedId(null);
    setSearch("");
  }, []);

  const handleCreateBucket = useCallback(
    async (
      kind: "character" | "environment" | "act" | "episode",
      name: string
    ) => {
      try {
        const clean = name
          .trim()
          .replace(/[/\\:*?"<>|]/g, "")
          .replace(/^\.+/, "")
          .trim();
        if (!clean) return;
        const nextStruct = await api.createBucket(
          kind,
          clean,
          activeEpisode?.id,
          activeEpisode?.implicitRoot
        );
        setStructure(nextStruct);
        if (kind === "character") {
          setNav({ kind: "character", name: clean });
        } else if (kind === "environment") {
          setNav({ kind: "environment", name: clean });
        } else if (kind === "episode") {
          setActiveEpisodeId(clean);
          setNav({ kind: "act", episodeId: clean, act: "act-01" });
          setActTab("draft");
        } else if (kind === "act" && activeEpisode) {
          setNav({ kind: "act", episodeId: activeEpisode.id, act: clean });
          setActTab("draft");
        }
        setCamera(INITIAL_CAMERA);
      } catch (err) {
        setErrorBanner(String(err));
      }
    },
    [activeEpisode]
  );

  const handleRenameBucket = useCallback(
    async (
      kind: "character" | "environment" | "act" | "episode",
      oldName: string,
      newName: string
    ) => {
      try {
        const clean = newName
          .trim()
          .replace(/[/\\:*?"<>|]/g, "")
          .replace(/^\.+/, "")
          .trim();
        if (!clean || clean === oldName) return;
        const snapshot = await api.renameBucket(
          kind,
          oldName,
          clean,
          activeEpisode?.id,
          activeEpisode?.implicitRoot
        );
        setAssets(snapshot.assets);
        setStructure(snapshot.structure);
        setStats(snapshot.stats);
        if (kind === "character" && nav.kind === "character" && nav.name === oldName) {
          setNav({ kind: "character", name: clean });
        } else if (
          kind === "environment" &&
          nav.kind === "environment" &&
          nav.name === oldName
        ) {
          setNav({ kind: "environment", name: clean });
        } else if (kind === "episode") {
          if (activeEpisodeId === oldName) setActiveEpisodeId(clean);
          if (nav.kind === "act" && nav.episodeId === oldName) {
            setNav({ ...nav, episodeId: clean });
          } else if (nav.kind === "cut" && nav.episodeId === oldName) {
            setNav({ kind: "cut", episodeId: clean });
          }
        } else if (kind === "act") {
          if (archiveTargetAct === oldName) setArchiveTargetAct(clean);
          if (nav.kind === "act" && nav.act === oldName) {
            setNav({ ...nav, act: clean });
          }
        }
      } catch (err) {
        setErrorBanner(String(err));
      }
    },
    [activeEpisode, activeEpisodeId, archiveTargetAct, nav]
  );

  const handleSelectEpisode = useCallback(
    (epId: string) => {
      setActiveEpisodeId(epId);
      const ep = structure.episodes.find((e) => e.id === epId);
      if (ep && ep.acts.length > 0) {
        setNav({ kind: "act", episodeId: epId, act: ep.acts[0] });
        setArchiveTargetAct(ep.acts[0]);
      } else {
        setNav({ kind: "cut", episodeId: epId });
      }
      setCamera(INITIAL_CAMERA);
    },
    [structure.episodes]
  );

  const handleNavigate = useCallback(
    (next: NavSection) => {
      setNav(next);
      if (next.kind === "act" && activeEpisode) {
        const pfx = activeEpisode.implicitRoot
          ? `acts/${next.act}/`
          : `episodes/${next.episodeId}/acts/${next.act}/`;
        const hasSelects = assets.some(
          (a) => a.relPath.startsWith(pfx) && a.picked
        );
        setActTab(hasSelects ? "selects" : "generations");
      }
      setSelectedId(null);
      setCamera(INITIAL_CAMERA);
    },
    [activeEpisode, assets]
  );

  const handleMoveAsset = useCallback(
    (id: string, x: number, y: number, commit: boolean) => {
      setAssets((prev) =>
        prev.map((a) => (a.id === id ? { ...a, canvasX: x, canvasY: y } : a))
      );
      if (commit) {
        api.updateAssetPosition(id, x, y).catch((err) => {
          setErrorBanner(String(err));
        });
      }
    },
    []
  );

  const handleSaveDraft = useCallback(
    (content: string) => {
      setActDraft(content);
      if (!activeEpisode || nav.kind !== "act") return;
      api
        .saveActDraft(
          activeEpisode.id,
          activeEpisode.implicitRoot,
          nav.act,
          content
        )
        .catch((err) => setErrorBanner(String(err)));
    },
    [activeEpisode, nav]
  );

  const handleSaveSrt = useCallback((asset: Asset, srtContent: string) => {
    api
      .saveAssetSrt(asset.id, srtContent)
      .then((updated) => {
        setAssets((prev) =>
          prev.map((a) => (a.id === updated.id ? updated : a))
        );
      })
      .catch((err) => setErrorBanner(String(err)));
  }, []);

  const handleImportFiles = useCallback(
    async (mode: "any" | "audio" = "any") => {
      if (!stats.projectRoot) return;
      let targetRelDir = "generations";
      if (nav.kind === "character") {
        targetRelDir =
          mode === "audio"
            ? `assets/characters/${nav.name}/voices`
            : `assets/characters/${nav.name}`;
      } else if (nav.kind === "environment") {
        targetRelDir = `assets/environments/${nav.name}`;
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
              : "Import Media References",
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
                      "wav",
                      "mp3",
                      "m4a",
                      "flac",
                    ],
                  },
                ],
        });
        if (!picked) return;
        const paths = Array.isArray(picked) ? picked : [picked];
        if (paths.length === 0) return;
        await api.importMediaFiles(targetRelDir, paths);
      } catch (err) {
        setErrorBanner(String(err));
      }
    },
    [stats.projectRoot, nav, characterTab, activeEpisode]
  );

  const handleTogglePick = useCallback((asset: Asset) => {
    api
      .toggleAssetPick(asset.id, !asset.picked)
      .then((updated) => {
        setAssets((prev) =>
          prev.map((a) => (a.id === updated.id ? updated : a))
        );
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
    const showEp = structure.episodes.length > 1;
    const epPrefix = showEp && activeEpisode ? `${activeEpisode.label} / ` : "";
    const showMultiActs = (activeEpisode?.acts.length ?? 0) > 1;

    if (nav.kind === "character") {
      return {
        breadcrumb: `Characters / ${nav.name}`,
        emptyHint:
          characterTab === "voices"
            ? `Import or drop multiple voice references (.wav/.mp3/.m4a) into assets/characters/${nav.name}/voices/`
            : `Import or drop multiple visual appearance references (.png/.jpg/.mp4) into assets/characters/${nav.name}/visuals/`,
      };
    }
    if (nav.kind === "environment") {
      return {
        breadcrumb: `Environments / ${nav.name}`,
        emptyHint: `Drop environment references into assets/environments/${nav.name}/`,
      };
    }
    if (nav.kind === "act") {
      const folder = activeEpisode?.implicitRoot
        ? `acts/${nav.act}/`
        : `episodes/${nav.episodeId}/acts/${nav.act}/`;
      const actTitle = showMultiActs ? nav.act : "Board";
      return {
        breadcrumb: `${epPrefix}${actTitle}`,
        emptyHint:
          actTab === "selects"
            ? `No clips selected into ${actTitle} yet — switch to Generations tab and promote clips.`
            : `Drop generated takes into ${folder}generations/ or archive them from Generations.`,
      };
    }
    if (nav.kind === "cut") {
      return {
        breadcrumb: `${epPrefix}Cut`,
        emptyHint: "",
      };
    }
    return {
      breadcrumb: "Generations",
      emptyHint:
        "Drop raw AI generations anywhere in your folder or generations/.",
    };
  }, [
    stats.projectRoot,
    nav,
    actTab,
    characterTab,
    activeEpisode,
    structure.episodes.length,
  ]);

  const showMultiActs = (activeEpisode?.acts.length ?? 0) > 1;
  const archiveLabel =
    nav.kind === "generations"
      ? showMultiActs
        ? archiveTargetAct
        : "Act"
      : null;
  const pickActionLabel =
    nav.kind === "act" && actTab === "generations"
      ? showMultiActs
        ? `→ ${nav.act}`
        : "→ Act"
      : null;

  if (!stats.projectRoot) {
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
        projectRoot={stats.projectRoot}
        structure={structure}
        assets={assets}
        activeEpisode={activeEpisode}
        nav={nav}
        onBackToProjects={handleBackToProjects}
        onSelectEpisode={handleSelectEpisode}
        onNavigate={handleNavigate}
        onCreateBucket={handleCreateBucket}
        onRenameBucket={handleRenameBucket}
      />

      <div className="main-column">
        <TopBar
          breadcrumb={breadcrumb}
          hasProject
          search={search}
          showSearch={
            nav.kind !== "cut" && !(nav.kind === "act" && actTab === "draft")
          }
          agentOpen={agentOpen}
          actTabs={
            nav.kind === "act"
              ? {
                  activeTab: actTab,
                  selectsCount: actSelectsCount,
                  generationsCount: currentActAssets.length,
                  onChangeTab: setActTab,
                }
              : null
          }
          characterTabs={
            nav.kind === "character"
              ? {
                  activeTab: characterTab,
                  visualsCount: characterVisuals.length,
                  voicesCount: characterVoices.length,
                  onChangeTab: setCharacterTab,
                }
              : null
          }
          archiveTarget={
            nav.kind === "generations" && activeEpisode
              ? {
                  acts: activeEpisode.acts,
                  selectedAct: archiveTargetAct,
                  onChangeAct: setArchiveTargetAct,
                }
              : null
          }
          onImportFiles={
            nav.kind !== "cut" && !(nav.kind === "act" && actTab === "draft")
              ? () => handleImportFiles("any")
              : null
          }
          onSearchChange={setSearch}
          onToggleAgent={() => setAgentOpen((v) => !v)}
        />

        {errorBanner && (
          <div className="error-banner" onClick={() => setErrorBanner(null)}>
            {errorBanner}
          </div>
        )}

        <div className="content-row">
          <main className="stage-wrap">
            {nav.kind === "cut" && activeEpisode ? (
              <CutView
                episode={activeEpisode}
                assets={assets}
                cut={cut}
                onChangeCut={handleChangeCut}
                onTelemetryChange={handleTelemetry}
              />
            ) : nav.kind === "act" && actTab === "draft" && activeEpisode ? (
              <DraftView
                title={showMultiActs ? `${nav.act} — Draft` : "Script Draft"}
                filePathLabel={
                  activeEpisode.implicitRoot
                    ? `acts/${nav.act}/draft.md`
                    : `episodes/${nav.episodeId}/acts/${nav.act}/draft.md`
                }
                content={actDraft}
                onSave={handleSaveDraft}
              />
            ) : (
              <div className="canvas-column">
                {nav.kind === "character" && characterTab === "all" && (
                  <VoiceStrip
                    voices={characterVoices}
                    onTogglePick={handleTogglePick}
                    onAddToCut={handleAddToCut}
                    onImportVoices={() => handleImportFiles("audio")}
                  />
                )}
                <div className="canvas-slot">
                  <Canvas
                    assets={scopedAssets}
                    camera={camera}
                    selectedId={selectedId}
                    emptyHint={emptyHint}
                    archiveLabel={archiveLabel}
                    pickActionLabel={pickActionLabel}
                    showSrtStrip={nav.kind === "act" && actTab === "selects"}
                    onCameraChange={setCamera}
                    onSelect={setSelectedId}
                    onMoveAsset={handleMoveAsset}
                    onTogglePick={handleTogglePick}
                    onAddToCut={handleAddToCut}
                    onArchiveToAct={
                      nav.kind === "generations"
                        ? handleArchiveToAct
                        : undefined
                    }
                    onSaveSrt={handleSaveSrt}
                    onTelemetryChange={handleTelemetry}
                  />
                </div>
              </div>
            )}

            <StatusHud
              stats={stats}
              visibleCount={visibleCount}
              activeDecoders={activeDecoders}
              zoom={
                nav.kind === "cut" || (nav.kind === "act" && actTab === "draft")
                  ? null
                  : camera.zoom
              }
              onResetCamera={() => setCamera(INITIAL_CAMERA)}
            />
          </main>

          <TerminalPanel
            projectRoot={stats.projectRoot}
            visible={agentOpen}
          />
        </div>
      </div>
    </div>
  );
}
