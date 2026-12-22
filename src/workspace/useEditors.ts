import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { api } from "../api";
import { saving, type Edit } from "../control";
import { actPath } from "../storyTree";
import { useSubtitleCatalog } from "../subtitles";
import type { Asset, CutHistoryDirection, CutState, CutTarget } from "../types";
import type { Navigation } from "./useNavigation";
import type { Project } from "./useProject";

type ReportError = (message: string) => void;

export function useCut({ projectRoot, assets }: Project, { activeEpisode, nav }: Navigation, setErrorBanner: ReportError) {
  const { defaultStyle } = useSubtitleCatalog();
  const emptyCut = useMemo<CutState>(() => ({
    cut: { version: 1, clips: [] }, layers: {}, highlights: {},
    playback: { durationSec: 0, v1: [], a1: [], a2: [] },
    subtitles: { style: defaultStyle, cues: [] }, canUndo: false, canRedo: false,
  }), [defaultStyle]);
  const [timeline, setTimeline] = useState<{ key: string; state: CutState } | null>(null);
  const cutTarget = useMemo<CutTarget>(() => nav.kind === "cut" ? nav :
    nav.kind === "act" ? { scope: "act", act: nav.act } : { scope: "original" }, [nav]);
  const cutKey = JSON.stringify([projectRoot, activeEpisode?.id, cutTarget.scope, cutTarget.act,
    cutTarget.scope === "episode" ? activeEpisode?.acts : null]);
  const cutState = timeline?.key === cutKey ? timeline.state : emptyCut;
  const cutRead = useRef(0);
  const cutWrites = useRef(Promise.resolve());
  const currentKey = useRef(cutKey);
  useLayoutEffect(() => {
    currentKey.current = cutKey;
    return () => { cutRead.current++; };
  }, [cutKey]);
  const reloadCut = useCallback(async () => {
    const request = ++cutRead.current;
    if (!activeEpisode || nav.kind !== "cut" || activeEpisode.id !== nav.episodeId) return;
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
  }, [activeEpisode, nav, cutKey, cutTarget]);

  // An external sidecar edit may update only the asset index. Ignore unrelated
  // thumbnail, waveform and canvas updates and keep manually edited S1 intact.
  const subtitleSources = useMemo(() => {
    if (nav.kind !== "cut" || (nav.scope !== "episode" && cutState.cut.subtitles)) return "";
    const ids = new Set(cutState.cut.clips.filter(c => c.track === "v1").map(c => c.assetId));
    return JSON.stringify(assets.filter(a => a.srtText && ids.has(a.id)).map(a => [a.id, a.srtText]));
  }, [nav, cutState.cut, assets]);
  useEffect(() => { void reloadCut(); }, [reloadCut, subtitleSources]);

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
      if (write === cutWrites.current && currentKey.current === cutKey) setTimeline({ key: cutKey, state });
    }).catch(err => {
      setErrorBanner(String(err));
      if (request === cutRead.current) void reloadCut();
    });
    cutWrites.current = write;
  }, [activeEpisode, cutKey, cutTarget, reloadCut]);

  const handleAddToCut = useCallback((asset: Asset) => {
    handleEdit({ op: "append", asset: asset.id });
  }, [handleEdit]);

  return { cutKey, cutState, cutWrites, handleEdit, handleAddToCut, reloadCut };
}

export function useDraft({ activeEpisode, nav, actTab }: Navigation, setErrorBanner: ReportError) {
  const [draft, setDraft] = useState<{ path: string; content: string } | null>(null);
  // Reads can complete after switching between two acts with identical names.
  const draftPath = nav.kind === "act" && activeEpisode?.id === nav.episodeId
    ? actPath(activeEpisode, nav.act) + "draft.md" : null;
  const draftRead = useRef(0);
  const draftWrites = useRef(Promise.resolve());
  const failedDraft = useRef<string | null>(null);
  const reloadDraft = useCallback(async () => {
    const request = ++draftRead.current;
    if (!activeEpisode || nav.kind !== "act" || !draftPath || actTab !== "draft") return;
    // Never replace a local edit with a watcher read racing its own save.
    await draftWrites.current;
    if (request !== draftRead.current || failedDraft.current === draftPath) return;
    try {
      const content = await api.getActDraft(activeEpisode.id, activeEpisode.implicitRoot, nav.act);
      if (request === draftRead.current) setDraft({ path: draftPath, content });
    } catch (err) {
      if (request === draftRead.current) setErrorBanner(String(err));
    }
  }, [activeEpisode, nav, draftPath, actTab]);

  useEffect(() => {
    void reloadDraft();
    return () => { draftRead.current++; };
  }, [reloadDraft]);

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

  return { draftPath, draft, draftWrites, failedDraft, reloadDraft, handleSaveDraft };
}
