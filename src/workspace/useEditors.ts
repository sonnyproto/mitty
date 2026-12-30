import { projectSubtitleEdit } from "../subtitleTracks";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useProjectScope } from "./ProjectScope";
import { type Edit } from "../control";
import { actPath } from "../storyTree";
import { useSubtitleCatalog } from "../subtitles";
import type { Asset, CutHistoryDirection, CutTarget, EpisodeInfo } from "../types";
import { indexClips } from "../timelineWindow";
import { ActOrderQueue, CutProjection, type CutCursor, type IndexedCut } from "./cutSync";
import type { Navigation } from "./useNavigation";
import type { Project } from "./useProject";

type ReportError = (message: string) => void;

export function useCut({ projectRoot, memory, isCurrent, setStructure }: Project, { activeEpisode, nav, archiveTargetAct }: Navigation,
  setErrorBanner: ReportError, saved: () => void) {
  const { api, saving } = useProjectScope();
  const { defaultStyle } = useSubtitleCatalog();
  const emptyCut = useMemo<IndexedCut>(() => ({
    clipIndex: indexClips([]),
    cut: { version: 1, clips: [] }, layers: {}, highlights: {},
    playback: { durationSec: 0, v1: [], a1: [], a2: [] },
    subtitles: { style: defaultStyle, cues: [] }, canUndo: false, canRedo: false,
  }), [defaultStyle]);
  const [timeline, setTimeline] = useState<{ projection: CutProjection; state: IndexedCut } | null>(null);
  const cutTarget = useMemo<CutTarget>(() => nav.kind === "cut" ? nav :
    nav.kind === "pool" ? { scope: "act", act: nav.act ?? archiveTargetAct } :
    nav.kind === "act" ? { scope: "act", act: nav.act } : { scope: "original" }, [nav, archiveTargetAct]);
  const cutKey = JSON.stringify([projectRoot, activeEpisode?.id, activeEpisode?.implicitRoot, cutTarget.scope, cutTarget.act,
    cutTarget.scope === "episode" ? activeEpisode?.acts : null]);
  const projection = useMemo(() => new CutProjection(), [cutKey, memory]);
  const cutState = timeline?.projection === projection ? timeline.state : emptyCut;
  const cutRead = useRef(0);
  const reading = useRef(Promise.resolve());
  const cutWrites = useRef(Promise.resolve());
  const orderWrites = useMemo(() => new ActOrderQueue(), [memory]);
  const pendingEdit = useRef<CutProjection | null>(null);
  // An unrelated save (including a cut the user just left) must never enable
  // a shortcut against a timeline that hasn't finished loading.
  const historyPending = useCallback(() => cutTarget.scope === "episode"
    ? !!orderWrites.pending : pendingEdit.current === projection, [cutTarget.scope, orderWrites, projection]);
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
    await Promise.all([writes, reading.current, orderWrites.pending]);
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
  }, [activeEpisode, nav, projection, publish, cutTarget, isCurrent, orderWrites]);

  // Rust notifies this view when a referenced V1 sidecar changes. No scan
  // of the media board or subtitle text is needed on clip or asset updates.
  useEffect(() => { void reloadCut(); }, [reloadCut]);

  // The same order file backs the sidebar, Act Order and the episode lane.
  const changeOrder = useCallback((ep: EpisodeInfo, change: string[] | CutHistoryDirection) => {
    void saving(orderWrites.submit(ep, change, async (base, edit) => {
      if (!isCurrent()) return;
      const next = await api.orderActs(projectRoot, base, edit);
      if (!isCurrent()) return;
      setStructure(next);
      return next;
    })).catch(err => {
      if (!isCurrent()) return;
      setErrorBanner(String(err));
      if (current.current === projection) void reloadCut();
    });
  }, [projectRoot, orderWrites, isCurrent, setStructure, projection, reloadCut]);

  // Clips inside a group keep their own places in the saved list, so name
  // both ends instead of counting visible rows.
  const handleReorder = useCallback((ep: EpisodeInfo, name: string, target: string) => {
    const from = ep.acts.indexOf(name), to = ep.acts.indexOf(target);
    if (from === to || from < 0 || to < 0) return;
    const names = ep.acts.slice();
    names.splice(to, 0, ...names.splice(from, 1));
    changeOrder(ep, names);
  }, [changeOrder]);

  const handleEdit = useCallback((edit: Edit | CutHistoryDirection) => {
    if (!activeEpisode) return;
    if (typeof edit === "string" && (nav.kind !== "cut" || activeEpisode.id !== nav.episodeId || current.current !== projection)) return;
    if (cutTarget.scope === "episode") {
      if (typeof edit === "string") changeOrder(activeEpisode, edit);
      return;
    }
    const request = ++cutRead.current;
    // S1 writes replace the entire track. The next input can arrive before
    // the previous save finishes, so base each update on the latest gesture.
    if (typeof edit !== "string" && (edit.op === "subtitles" || edit.op === "subtitleLanguage" || edit.op === "subtitlePrimaryLanguage")) {
      setTimeline(current => current?.projection === projection ?
        { projection, state: { ...current.state, subtitles: projectSubtitleEdit(current.state.subtitles, edit) } } : current);
    }
    // Preserve input order even when Undo follows pointer-up before the save returns.
    pendingEdit.current = projection;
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
      if (state) saved();
    }).catch(err => {
      if (!isCurrent()) return;
      setErrorBanner(String(err));
      if (request === cutRead.current) void reloadCut();
    }).finally(() => {
      if (write === cutWrites.current) pendingEdit.current = null;
    });
    cutWrites.current = write;
  }, [activeEpisode, nav, projection, publish, cutTarget, reloadCut, isCurrent, changeOrder, saved]);

  const handleAddToCut = useCallback((asset: Asset) => {
    handleEdit({ op: "append", asset: asset.id });
  }, [handleEdit]);

  return { cutKey, cutState, cutWrites, handleEdit, handleAddToCut, reloadCut, orderWrites, handleReorder, historyPending };
}

export function useDraft({ activeEpisode, nav, actTab }: Navigation, setErrorBanner: ReportError) {
  const { api, saving } = useProjectScope();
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
