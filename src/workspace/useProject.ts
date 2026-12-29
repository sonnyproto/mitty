import { type RefObject, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useProjectActive, useProjectScope } from "./ProjectScope";
import { IdeasSession } from "../ideas/session";
import { isIdeaMedia } from "../library";
import { ProjectMemory } from "../memory";
import type { WindowAction } from "../control";
import { ProjectStoryboards } from "./storyboardSession";
import type { Asset, PipelineStats, ProjectSnapshot, ProjectStructure } from "../types";
import { receiveAsset } from "./assets";

export interface WorkspaceControl {
  prepareClose: () => Promise<boolean>;
  report: (message: string) => void;
  command: (cmd: WindowAction) => unknown;
  reloadCut: () => void;
  reloadDraft: () => void;
}

type Session = ProjectSnapshot & { memory: ProjectMemory; ideas: IdeasSession; storyboards: ProjectStoryboards; created: boolean };
export type Project = ReturnType<typeof useProject>;

// Keep one subscription across navigation. A fresh memory store identifies
// an open session, including when the same folder is closed and reopened.
export function useProject(snapshot: ProjectSnapshot, created: boolean, workspace: RefObject<WorkspaceControl>) {
  const scope = useProjectScope();
  const foreground = useProjectActive();
  const { api, ideasApi, saving, editing, root } = scope;
  const [session, setSession] = useState<Session>(() => ({
    ...snapshot, created, memory: new ProjectMemory(scope, root),
    ideas: new IdeasSession({
      load: () => ideasApi.load(root),
      save: (boards, revision) => saving(ideasApi.save(root, boards, revision)),
    }),
    storyboards: new ProjectStoryboards({
      getStoryboard: api.getStoryboard,
      saveStoryboard: (...args) => saving(api.saveStoryboard(...args)),
    }),
  }));
  const { memory, storyboards, ideas } = session;
  // Separate inspiration originals at the session boundary, including watcher updates.
  const media = useMemo(() => {
    const assets: Asset[] = [], ideaAssets: Asset[] = [];
    for (const item of session.assets) {
      (isIdeaMedia(item.relPath) ? ideaAssets : assets).push(item);
    }
    return { assets, ideaAssets };
  }, [session.assets]);
  const current = useRef<ProjectMemory>();
  useLayoutEffect(() => {
    current.current = memory;
    return () => { current.current = undefined; };
  }, [memory]);
  const isCurrent = useCallback(() => current.current === memory, [memory]);
  const patch = useCallback((source: ProjectMemory | undefined, change: (prev: Session) => Partial<ProjectSnapshot>) => {
    if (source) setSession(prev => prev.memory === source ? { ...prev, ...change(prev) } : prev);
  }, []);
  const setAssets = useCallback((edit: (assets: Asset[]) => Asset[]) => {
    patch(memory, prev => ({ assets: edit(prev.assets) }));
  }, [patch, memory]);
  const setStructure = useCallback((structure: ProjectStructure) => patch(memory, () => ({ structure })), [patch, memory]);
  const applySnapshot = useCallback((snapshot: ProjectSnapshot) => {
    if (snapshot.projectRoot === memory.root) patch(memory, () => snapshot);
  }, [patch, memory]);

  useEffect(() => {
    let active = true;
    const changed = ideasApi.watch(root => {
      if (active && current.current?.root === root && ideas.snapshot().revision !== null) void ideas.refresh();
    });
    return () => { active = false; void changed.then(unlisten => unlisten()); };
  }, [ideas, ideasApi]);

  useEffect(() => {
    let active = true;
    const changed = api.onStoryboardChanged(root => {
      if (active && current.current?.root === root) storyboards.refresh();
    });
    void changed.then(() => { if (active) storyboards.refresh(); });
    return () => {
      active = false;
      void changed.then(unlisten => unlisten());
    };
  }, [storyboards, api]);

  useEffect(() => {
    let active = true;
    const publish = (change: (prev: Session) => Partial<ProjectSnapshot>, source = current.current) => {
      if (active) patch(source, change);
    };
    const subscriptions = [
      api.onAssetUpdated(asset => publish(prev => ({ assets: receiveAsset(prev.assets, asset) }))),
      api.onAssetRemoved(id => publish(prev => ({ assets: prev.assets.filter(asset => asset.id !== id) }))),
      api.onBoardReloaded(assets => publish(() => ({ assets }))),
      api.onStructureUpdated(structure => {
        publish(() => ({ structure }));
        if (active) void current.current?.refresh();
      }),
      api.onCutChanged(() => { if (active) workspace.current?.reloadCut(); }),
      api.onDraftChanged(() => { if (active) workspace.current?.reloadDraft(); }),
    ];
    return () => {
      active = false;
      for (const subscription of subscriptions) void subscription.then(unlisten => unlisten());
    };
  }, [patch, api, workspace]);

  useEffect(() => {
    if (!foreground) return;
    let live = true;
    let revision = 0;
    const publish = (stats: PipelineStats) => {
      if (!live || stats.projectRoot !== root) return;
      revision++;
      // RSS fluctuations are invisible in the workspace. Avoid rerendering
      // an entire timeline when the displayed processing counts are stable.
      setSession(prev => {
        const old = prev.stats;
        return old.ready === stats.ready && old.total === stats.total && old.pending === stats.pending &&
          old.thumbReady === stats.thumbReady && old.errored === stats.errored && old.watching === stats.watching
          ? prev : { ...prev, stats };
      });
    };
    const refresh = () => {
      const request = revision;
      void api.getStats().then(stats => { if (request === revision) publish(stats); }).catch(() => {});
    };
    const subscription = api.onStats(publish);
    // Coalesce rapid switches before asking SQLite to count a whole project.
    const first = window.setTimeout(refresh, 60);
    const poll = window.setInterval(refresh, 2000);
    return () => {
      live = false;
      window.clearTimeout(first);
      window.clearInterval(poll);
      void subscription.then(stop => stop());
    };
  }, [api, foreground, root]);

  return { ...session, ...media, setAssets, setStructure, applySnapshot, isCurrent, editing };
}
