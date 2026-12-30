import { useState } from "react";
import { flushSync } from "react-dom";
import { useProjectScope } from "./ProjectScope";
import type { BucketKind, ClipMove, EpisodeInfo, TrashItem } from "../types";
import type { useCut, useDraft } from "./useEditors";
import type { Navigation } from "./useNavigation";
import type { Project } from "./useProject";

function cleanName(name: string) {
  return name.trim().replace(/[/\\:*?"<>|]/g, "").replace(/^\.+/, "").trim();
}

export function useProjectActions(
  { projectRoot, assets, memory, ideas, storyboards, applySnapshot, setStructure, isCurrent }: Project,
  { nav, activeEpisode, libraryRef, handleExpand, handleNavigate, flushDocuments, reflectRename, reconcile, switchEpisode: navigateEpisode }: Navigation,
  { cutWrites, orderWrites, handleReorder, reloadCut }: ReturnType<typeof useCut>,
  { draftWrites, failedDraft, draftPath }: ReturnType<typeof useDraft>,
  setErrorBanner: (message: string | null) => void,
) {
  const scope = useProjectScope();
  const { api, saving, editing, element } = scope;
  const [refreshing, setRefreshing] = useState(false);

  async function prepare(action: string) {
    if (!(await flushDocuments())) return false;
    // A blur triggered by the navigation button may still have a save in flight.
    await Promise.all([draftWrites.current, cutWrites.current, orderWrites.pending]);
    if (!isCurrent()) return false;
    if (draftPath && failedDraft.current === draftPath) {
      setErrorBanner("The draft could not be saved. Edit it to retry before " + action + ".");
      return false;
    }
    if (editing()) {
      setErrorBanner("Finish the current edit or wait for it to save, then try again.");
      return false;
    }
    return true;
  }

  async function switchEpisode(episode: EpisodeInfo) {
    if (await prepare("switching episodes")) navigateEpisode(episode);
  }

  async function refreshProject(target?: TrashItem) {
    if (refreshing || !(await prepare("refreshing or deleting"))) return;
    // A full scan can outlive the native confirmation. Keep the selection and
    // editor stable until the new snapshot is committed, including CLI writes.
    const focused = document.activeElement;
    scope.refreshing = element.inert = true;
    setRefreshing(true);
    setErrorBanner(null);
    try {
      await saving((async () => {
        const snapshot = target ? await api.trashItem(memory.root, target) : await api.refreshProject(memory.root);
        if (!snapshot) return; // Cancelled.
        await memory.refresh();
        storyboards.refresh();
        if (ideas.snapshot().revision !== null) await ideas.refresh();
        if (!isCurrent()) return;
        flushSync(() => {
          applySnapshot(snapshot);
          reconcile(snapshot);
        });
      })());
    } catch (err) {
      setErrorBanner(String(err));
    } finally {
      scope.refreshing = false;
      element.inert = element.getAttribute("aria-hidden") === "true";
      if (!element.inert && focused instanceof HTMLElement && element.contains(focused)) focused.focus({ preventScroll: true });
      setRefreshing(false);
    }
  }

  async function handleCreateBucket(kind: BucketKind, name: string, parent?: EpisodeInfo) {
    const clean = cleanName(name);
    if (!clean) return;
    try {
      // Creating an episode may migrate a legacy project's root documents.
      if (kind === "episode" && !(await prepare("switching episodes"))) return;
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
        handleNavigate({ kind: "act", episodeId: clean, act: "act-01" }, "storyboard");
      } else if (parent) {
        handleNavigate({ kind: "act", episodeId: parent.id, act: clean }, "storyboard");
      }
    } catch (err) {
      setErrorBanner(String(err));
    }
  }

  async function handleRenameBucket(kind: BucketKind, oldName: string, newName: string, parent?: EpisodeInfo) {
    const clean = cleanName(newName);
    if (!clean || clean === oldName || !(await prepare("renaming"))) return;
    try {
      const snapshot = await saving(api.renameBucket(kind, oldName, clean, parent?.id, parent?.implicitRoot));
      flushSync(() => {
        applySnapshot(snapshot);
        reflectRename({ kind, old: oldName, new: clean, episode: parent?.id });
      });
      storyboards.refresh();
    } catch (err) {
      setErrorBanner(String(err));
    }
  }

  async function handleMoveClip(move: ClipMove) {
    if (!activeEpisode || !(await prepare("moving clips"))) return;
    setErrorBanner(null);
    try {
      const { group, structure } = await saving(api.moveClip(activeEpisode, move));
      if (!isCurrent()) return;
      const episodeId = activeEpisode.id;
      const destination = move.placement === "inside" ? move.target : move.targetParent;
      flushSync(() => {
        setStructure(structure);
        if (group) handleNavigate({ kind: "cut", episodeId, scope: "act", act: group });
        else if (destination) handleExpand(episodeId, destination, true);
      });
      if (!group) void reloadCut();
    } catch (err) {
      if (isCurrent()) setErrorBanner(String(err));
    }
  }

  // A group is a new clip that plays the chosen ones back to back.
  async function handleGroupClips(names: string[]) {
    if (!activeEpisode || !(await prepare("grouping clips"))) return;
    try {
      const { clip, structure } = await saving(api.groupClips(projectRoot, activeEpisode, names));
      if (!isCurrent()) return;
      flushSync(() => {
        setStructure(structure);
        handleNavigate({ kind: "cut", episodeId: activeEpisode.id, scope: "act", act: clip });
      });
    } catch (err) {
      setErrorBanner(String(err));
    }
  }

  async function handleUngroupClip(name: string) {
    if (!activeEpisode || !(await prepare("ungrouping clips"))) return;
    try {
      const { children, removed, structure } = await saving(api.ungroupClip(projectRoot, activeEpisode, name));
      if (!isCurrent()) return;
      flushSync(() => {
        setStructure(structure);
        if (!removed) return;
        const open = "episodeId" in nav && nav.act === name;
        if (open && children[0]) handleNavigate({ kind: "cut", episodeId: activeEpisode.id, scope: "act", act: children[0] });
        else reconcile({ structure, assets });
      });
    } catch (err) {
      setErrorBanner(String(err));
    }
  }

  return { refreshing, refreshProject, handleMoveClip, handleGroupClips, handleUngroupClip,
    prepare, handleCreateBucket, handleRenameBucket, handleReorder, switchEpisode };
}
