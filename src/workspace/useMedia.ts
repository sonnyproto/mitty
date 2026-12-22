import { useCallback, useMemo, useRef, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { api } from "../api";
import { saving, type PreviewControl } from "../control";
import { folderOf, isUnsorted } from "../library";
import { boardOrigin, libraryLayout } from "../libraryCanvas";
import { actPath } from "../storyTree";
import type { Asset } from "../types";
import { changeAsset } from "./assets";
import type { Navigation } from "./useNavigation";
import type { Project } from "./useProject";

type Field = "picked" | "referenceRejected" | "srtText";
type ReportError = (message: string | null) => void;

export type Media = ReturnType<typeof useMedia>;

export function useMedia(
  { assets, structure, memory, applySnapshot, setAssets, isCurrent }: Project,
  { activeEpisode, nav, actTab, entry, libraryTab, libraryCanvasPath, search, archiveTargetAct }: Navigation,
  setErrorBanner: ReportError,
) {
  const canvasRef = useRef<PreviewControl>(null);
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
        applySnapshot(snapshot);
      } catch (err) {
        setErrorBanner(String(err));
      }
    },
    [activeEpisode, archiveTargetAct, applySnapshot, setErrorBanner]
  );

  const handleMoveAsset = useCallback(
    (id: string, x: number, y: number, commit: boolean) => {
      if (board) {
        const asset = scopedAssets.find(item => item.id === id);
        if (!asset) return;
        ({ x, y } = board.toBoard(asset, x, y));
      }
      setAssets(prev => changeAsset(prev, id, { canvasX: x, canvasY: y }));
      if (commit) {
        saving(api.updateAssetPosition(id, x, y)).catch((err) => {
          setErrorBanner(String(err));
        });
      }
    },
    [board, scopedAssets, setAssets, setErrorBanner]
  );

  // Keep unrelated media fields independent when writes resolve out of order.
  const pending = useRef(new Map<string, Promise<Asset>>());
  const saveField = useCallback((id: string, field: Field, work: Promise<Asset>) => {
    const key = id + "/" + field;
    pending.current.set(key, work);
    void saving(work).then(updated => {
      if (pending.current.get(key) !== work) return;
      setAssets(prev => changeAsset(prev, id, { [field]: updated[field] }));
    }).catch(err => setErrorBanner(String(err))).finally(() => {
      if (pending.current.get(key) === work) pending.current.delete(key);
    });
  }, [setAssets, setErrorBanner]);

  const handleSaveSrt = useCallback((asset: Asset, content: string, auto: boolean) =>
    saveField(asset.id, "srtText", api.saveAssetSrt(asset.id, content, auto)), [saveField]);
  const handleTogglePick = useCallback((asset: Asset) =>
    saveField(asset.id, "picked", api.toggleAssetPick(asset.id, !asset.picked)), [saveField]);
  const handleToggleReference = useCallback((asset: Asset) =>
    saveField(asset.id, "referenceRejected", api.setReferenceRejected(asset.id, !asset.referenceRejected)), [saveField]);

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
      } else if (nav.kind === "act" && activeEpisode) {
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

  return {
    canvasRef, scopedAssets, entryVisuals, entryVoices, character, board, boardVoices, setStackedHeight,
    handleImportFiles, handleMoveAsset, handleSaveSrt, handleTogglePick, handleToggleReference, handleArchiveToAct,
  };
}
