import { useCallback, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { api } from "../api";
import { editing, saving } from "../control";
import type { BucketKind, EpisodeInfo, TrashItem } from "../types";
import type { useCut, useDraft } from "./useEditors";
import type { Navigation } from "./useNavigation";
import type { Project } from "./useProject";

function cleanName(name: string) {
  return name.trim().replace(/[/\\:*?"<>|]/g, "").replace(/^\.+/, "").trim();
}

export function useProjectActions(
  { memory, storyboards, applySnapshot, setStructure, isCurrent }: Project,
  { libraryRef, handleNavigate, flushDocuments, reflectRename, reconcile, switchEpisode: navigateEpisode }: Navigation,
  { cutWrites }: ReturnType<typeof useCut>,
  { draftWrites, failedDraft, draftPath }: ReturnType<typeof useDraft>,
  setErrorBanner: (message: string | null) => void,
  onClose: () => void,
) {
  const reorderPending = useRef(false);
  const [refreshing, setRefreshing] = useState(false);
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
  }, [setStructure, setErrorBanner]);

  async function prepare(action: string) {
    if (!(await flushDocuments())) return false;
    // A blur triggered by the navigation button may still have a save in flight.
    await Promise.all([draftWrites.current, cutWrites.current]);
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

  async function handleBackToProjects() {
    if (!(await prepare("closing the project"))) return;
    try {
      await saving(api.closeProject());
      if (isCurrent()) flushSync(onClose);
    } catch (err) {
      setErrorBanner(String(err));
    }
  }

  async function switchEpisode(episode: EpisodeInfo) {
    if (await prepare("switching episodes")) navigateEpisode(episode);
  }

  async function refreshProject(target?: TrashItem) {
    if (refreshing || !(await prepare("refreshing or deleting"))) return;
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
        await memory.refresh();
        storyboards.refresh();
        if (!isCurrent()) return;
        flushSync(() => {
          applySnapshot(snapshot);
          reconcile(snapshot);
        });
      })());
    } catch (err) {
      setErrorBanner(String(err));
    } finally {
      document.body.inert = false;
      if (focused instanceof HTMLElement && focused.isConnected) focused.focus({ preventScroll: true });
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
        handleNavigate({ kind: "act", episodeId: clean, act: "act-01" }, "draft");
      } else if (parent) {
        handleNavigate({ kind: "act", episodeId: parent.id, act: clean }, "draft");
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

  return { refreshing, refreshProject, handleBackToProjects, handleCreateBucket, handleRenameBucket, handleReorder, switchEpisode };
}
