import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { api } from "../api";
import { saving, type Edit } from "../control";
import { actPath } from "../storyTree";
import { useSubtitleCatalog } from "../subtitles";
import type { Asset, CutHistoryDirection, CutTarget } from "../types";
import { indexClips } from "../timelineWindow";
import { CutProjection, type CutCursor, type IndexedCut } from "./cutSync";
import type { Navigation } from "./useNavigation";
import type { Project } from "./useProject";

type ReportError = (message: string) => void;

export function useCut({ projectRoot, memory, isCurrent }: Project, { activeEpisode, nav }: Navigation, setErrorBanner: ReportError) {
  const { defaultStyle } = useSubtitleCatalog();
  const emptyCut = useMemo<IndexedCut>(() => ({
    clipIndex: indexClips([]),
    cut: { version: 1, clips: [] }, layers: {}, highlights: {},
    playback: { durationSec: 0, v1: [], a1: [], a2: [] },
    subtitles: { style: defaultStyle, cues: [] }, canUndo: false, canRedo: false,
  }), [defaultStyle]);
  const [timeline, setTimeline] = useState<{ projection: CutProjection; state: IndexedCut } | null>(null);
  const cutTarget = useMemo<CutTarget>(() => nav.kind === "cut" ? nav :
    nav.kind === "act" ? { scope: "act", act: nav.act } : { scope: "original" }, [nav]);
  const cutKey = JSON.stringify([projectRoot, activeEpisode?.id, activeEpisode?.implicitRoot, cutTarget.scope, cutTarget.act,
    cutTarget.scope === "episode" ? activeEpisode?.acts : null]);
  const projection = useMemo(() => new CutProjection(), [cutKey, memory]);
  const cutState = timeline?.projection === projection ? timeline.state : emptyCut;
  const cutRead = useRef(0);
  const reading = useRef(Promise.resolve());
  const cutWrites = useRef(Promise.resolve());
  const current = useRef<CutProjection | null>(projection);
  useLayoutEffect(() => {
    current.current = projection;
    return () => { current.current = null; cutRead.current++; };
  }, [projection]);
  const publish = useCallback((state: IndexedCut) => {
    if (current.current !== projection) return;
    setTimeline(prev => prev?.projection === projection && prev.state === state ? prev : { projection, state });
  }, [projection]);
  const reloadCut = useCallback(async () => {
    const request = ++cutRead.current;
    if (!activeEpisode || nav.kind !== "cut" || activeEpisode.id !== nav.episodeId) return;
    if (nav.scope === "act" && !activeEpisode.acts.includes(nav.act)) return;
    // A CLI notification can be followed by its watcher event. Wait for the
    // in-flight read and use its token instead of asking twice from one base.
    const writes = cutWrites.current;
    await Promise.all([writes, reading.current]);
    if (request !== cutRead.current || current.current !== projection) return;
    const get = (cursor?: CutCursor) =>
      api.getCut(activeEpisode.id, activeEpisode.implicitRoot, cutTarget, cursor);
    reading.current = projection.receive(get, get, () =>
      current.current === projection && cutWrites.current === writes && isCurrent()
    ).then(state => {
      if (state && request === cutRead.current) publish(state);
    }).catch(err => {
      if (request !== cutRead.current) return;
      setTimeline(null);
      setErrorBanner(String(err));
    });
    return reading.current;
  }, [activeEpisode, nav, projection, publish, cutTarget, isCurrent]);

  // Rust notifies this view when a referenced V1 sidecar changes. No scan
  // of the media board or subtitle text is needed on clip or asset updates.
  useEffect(() => { void reloadCut(); }, [reloadCut]);

  const handleEdit = useCallback((edit: Edit | CutHistoryDirection) => {
    if (!activeEpisode || cutTarget.scope === "episode") return;
    const request = ++cutRead.current;
    // S1 writes replace the entire track. The next input can arrive before
    // the previous save finishes, so base each update on the latest gesture.
    if (typeof edit !== "string" && edit.op === "subtitles") {
      setTimeline(current => current?.projection === projection ?
        { projection, state: { ...current.state, subtitles: edit.subtitles } } : current);
    }
    // Preserve input order even when Undo follows pointer-up before the save returns.
    const write: Promise<void> = saving(cutWrites.current.then(() => {
      if (!isCurrent()) return;
      return projection.receive(
        cursor => typeof edit === "string"
          ? api.stepCutHistory(activeEpisode.id, edit, cutTarget, cursor)
          : api.editCut(activeEpisode.id, edit, cutTarget, cursor),
        () => api.getCut(activeEpisode.id, activeEpisode.implicitRoot, cutTarget),
        isCurrent,
      );
    })).then(state => {
      // A waiting watcher read must not delay the new Undo/Redo state.
      if (state && write === cutWrites.current) publish(state);
    }).catch(err => {
      if (!isCurrent()) return;
      setErrorBanner(String(err));
      if (request === cutRead.current) void reloadCut();
    });
    cutWrites.current = write;
  }, [activeEpisode, projection, publish, cutTarget, reloadCut, isCurrent]);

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
