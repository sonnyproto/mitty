import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { useProjectScope } from "./ProjectScope";
import { type PreviewControl } from "../control";
import { filterMedia, imageTagOptions } from "../imageTags";
import { folderOf, isUnsorted } from "../library";
import { boardOrigin, libraryLayout } from "../libraryCanvas";
import { usePool } from "./usePool";
import { type PoolPatch, type PoolCards } from "../pool";
import { actPath } from "../storyTree";
import type { Asset, AssetTags } from "../types";
import { changeAsset } from "./assets";
import { MediaHistory, type CardEdit } from "./mediaHistory";
import { usePageHistory } from "./pageHistory";
import type { Navigation } from "./useNavigation";
import type { Project } from "./useProject";

type ReportError = (message: string | null) => void;

export type Media = ReturnType<typeof useMedia>;

export function useMedia(
  project: Project, navigation: Navigation, setErrorBanner: ReportError,
) {
  const { api, saving } = useProjectScope();
  const { assets, structure, memory, applySnapshot, setAssets, isCurrent } = project;
  const { activeEpisode, nav, actTab, entry, libraryTab, libraryCanvasPath, search, imageTag, showMediaTools } = navigation;
  const pool = usePool(project, navigation, setErrorBanner);
  const canvasRef = useRef<PreviewControl>(null);
  // Keep existing CLI act and selects views addressable.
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
  const viewAssets = useMemo(() => {
    if (nav.kind === "ideas") return [];
    if (nav.kind === "pool") return pool.assets;
    if (nav.kind === "act") return actTab === "selects" ? currentActAssets.filter(a => a.picked) : currentActAssets;
    if (entry) return board ? entryMedia.map(board.place) : libraryTab === "voices" ? entryVoices : entryVisuals;
    return nav.kind === "generations" ? assets.filter(a => isUnsorted(a.relPath)) : assets;
  }, [
    assets,
    currentActAssets,
    pool.assets,
    entryMedia,
    entry,
    board,
    entryVisuals,
    entryVoices,
    nav,
    actTab,
    libraryTab,
  ]);

  const filterImages = showMediaTools && !(entry && libraryTab === "voices");
  const activeTag = filterImages ? imageTag : null;
  const tagOptions = useMemo(() => filterImages ? imageTagOptions(viewAssets, pool.open) : new Map<string, string[]>(),
    [filterImages, viewAssets, pool.open]);
  const filtered = useMemo(() => filterMedia(viewAssets, search, activeTag), [viewAssets, search, activeTag]);

  const scopedAssets = pool.open ? pool.cards : filtered;
  const boardVoices = useMemo(() => board && character ? scopedAssets.filter(a => a.mediaKind === "audio") : [],
    [board, character, scopedAssets]);

  const target = navigation.archiveTargetAct;
  const handleArchiveToAct = useCallback(
    async (asset: Asset) => {
      if (!activeEpisode?.acts.includes(target)) return;
      try {
        setErrorBanner(null);
        const snapshot = await saving(api.archiveAssetToAct(asset.id, activeEpisode.id, activeEpisode.implicitRoot, target));
        applySnapshot(snapshot);
      } catch (err) {
        setErrorBanner(String(err));
      }
    },
    [activeEpisode, target, api, saving, applySnapshot, setErrorBanner]
  );

  const scope = nav.kind === "pool" ? "pool/" + nav.episodeId + "/" + (nav.act ?? "") : nav.kind === "act" ? "act/" + nav.episodeId + "/" + nav.act
    : entry ? entry.kind + "/" + entry.name : "generations";
  const history = useMemo(() => new MediaHistory(), [memory]);
  const [drag, setDrag] = useState<{ id: string; canvasX: number; canvasY: number } | null>(null);
  useLayoutEffect(() => setDrag(null), [scope, libraryTab, actTab, showMediaTools]);
  const cards = useMemo(() => drag ? changeAsset(scopedAssets, drag.id, drag) : scopedAssets, [drag, scopedAssets]);
  const queue = useRef(Promise.resolve());
  const [writes, setWrites] = useState(0);

  // Record only acknowledged edits. Source captions may have been auto-timed
  // in Rust, so redo must use the returned captions rather than the raw input.
  const persist = useCallback((asset: Asset, patch: CardEdit, replay = false, auto = false) => {
    const { id } = asset;
    setWrites(n => n + 1);
    const write = async () => {
      if (!isCurrent()) return;
      if ("pool" in patch) {
        const before = pool.byId.get(id);
        const rows = await pool.save(id, patch.pool);
        const updated = rows.find(row => row.assetId === id);
        if (updated && before && !replay && isCurrent()) {
          const final = { ...patch.pool };
          if (final.title != null) final.title = updated.title;
          if (final.model != null) final.model = updated.model;
          if (final.group != null) final.group = updated.group;
          history.record(scope, asset, { pool: final }, before, pool.byId, rows);
        }
        return;
      }
      let saved: CardEdit;
      if ("canvasX" in patch) {
        await api.updateAssetPosition(id, patch.canvasX, patch.canvasY);
        saved = patch;
      } else if ("picked" in patch) {
        saved = { picked: (await api.toggleAssetPick(id, patch.picked)).picked };
      } else if ("referenceRejected" in patch) {
        saved = { referenceRejected: (await api.setReferenceRejected(id, patch.referenceRejected)).referenceRejected };
      } else if ("tags" in patch) {
        saved = { tags: (await api.setAssetTags(id, patch.tags, asset.tags)).tags };
      } else {
        saved = { srtText: (await api.saveAssetSrt(id, patch.srtText ?? "", auto, asset.srtText ?? "")).srtText };
      }
      if (!isCurrent()) return;
      if (!replay) history.record(scope, asset, saved);
      setAssets(prev => changeAsset(prev, id, saved, "tags" in patch ? asset.tags : undefined));
    };
    const request = saving(queue.current.then(write));
    queue.current = request.catch(err => {
      // The open editor keeps the draft and shows its own save errors.
      if (("tags" in patch || ("pool" in patch && patch.pool.x == null && !patch.pool.resetPosition)) && !replay) return;
      history.forget(id);
      if (isCurrent()) setErrorBanner(String(err));
    }).finally(() => setWrites(n => n - 1));
    return request;
  }, [isCurrent, history, scope, setAssets, setErrorBanner, pool.byId, pool.save]);

  const handleMoveAsset = useCallback((id: string, x: number, y: number, commit: boolean | "cancel") => {
    const asset = assets.find(item => item.id === id);
    if (commit) setDrag(null);
    if (!asset || commit === "cancel") return;
    if (pool.open) {
      if (pool.sort !== "manual") return;
      const anchor = assets.find(a => a.id === pool.anchorIds.get(id));
      if (commit && anchor) {
        void persist(anchor, { pool: { x, y } });
        if (pool.filtered) {
          pool.setFilter("all");
          pool.setKind("all");
          navigation.setSearch("");
          navigation.setImageTag(null);
        }
      }
      else if (!commit) setDrag({ id, canvasX: x, canvasY: y });
      return;
    }
    if (board) ({ x, y } = board.toBoard(asset, x, y));
    const position = { canvasX: x, canvasY: y };
    if (commit) persist(asset, position);
    else {
      const point = board ? board.place({ ...asset, ...position }) : position;
      setDrag({ id, canvasX: point.canvasX, canvasY: point.canvasY });
    }
  }, [assets, board, persist, pool.open, pool.sort, pool.anchorIds, pool.filtered, pool.setFilter, pool.setKind, navigation.setSearch, navigation.setImageTag]);

  const handleSaveSrt = useCallback((asset: Asset, content: string, auto: boolean) =>
    persist(asset, { srtText: content }, false, auto), [persist]);
  const handleTogglePick = useCallback((asset: Asset) =>
    persist(asset, { picked: !asset.picked }), [persist]);
  const handleToggleReference = useCallback((asset: Asset) =>
    persist(asset, { referenceRejected: !asset.referenceRejected }), [persist]);
  const handleSaveTags = useCallback((asset: Asset, tags: AssetTags) =>
    persist(asset, { tags }), [persist]);

  const step = (direction: "undo" | "redo") => {
    const change = history.step(scope, assets, direction, pool.byId);
    if (change) persist(change.asset, change.patch, true);
  };
  usePageHistory(showMediaTools && !drag && !writes ? {
    canUndo: history.can(scope, assets, "undo", pool.byId),
    canRedo: history.can(scope, assets, "redo", pool.byId),
    undo: () => step("undo"), redo: () => step("redo"),
  } : null);

  const handleImportFiles = useCallback(
    async (mode: "any" | "audio" | "visual" = "any") => {
      let targetRelDir = "generations";
      if (nav.kind === "character") {
        targetRelDir =
          mode === "audio"
            ? `assets/characters/${nav.name}/voices`
            : `assets/characters/${nav.name}`;
      } else if (nav.kind === "location" || nav.kind === "prop") {
        targetRelDir = `assets/${nav.kind === "location" ? "locations" : "props"}/${nav.name}`;
      } else if ((nav.kind === "pool" || nav.kind === "act") && activeEpisode) {
        if (!nav.act || !activeEpisode.acts.includes(nav.act)) return;
        targetRelDir = actPath(activeEpisode, nav.act) + "generations";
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
        if (!picked || !isCurrent()) return;
        const paths = Array.isArray(picked) ? picked : [picked];
        if (paths.length === 0) return;
        await saving(api.importMediaFiles(targetRelDir, paths));
      } catch (err) {
        setErrorBanner(String(err));
      }
    },
    [nav, activeEpisode, isCurrent, setErrorBanner]
  );

  const edit = useCallback(async (id: string, patch: PoolPatch) => {
    const asset = assets.find(a => a.id === id);
    if (!asset) throw new Error("This generation is no longer available.");
    await persist(asset, { pool: patch });
  }, [assets, persist]);
  const poolCards = useMemo<PoolCards | undefined>(() => pool.open ? {
    sort: pool.sort, rows: pool.rows, assets: pool.assets, matching: pool.matching, active: pool.active, setVersion: pool.setVersion, edit,
  } : undefined, [pool.open, pool.sort, pool.rows, pool.assets, pool.matching, pool.active, pool.setVersion, edit]);

  return {
    pool, poolCards, canvasRef, scopedAssets: cards, entryVisuals, entryVoices, character, board, boardVoices, setStackedHeight,
    activeTag, tagOptions, handleSaveTags,
    handleImportFiles, handleMoveAsset, handleSaveSrt, handleTogglePick, handleToggleReference, handleArchiveToAct,
  };
}
