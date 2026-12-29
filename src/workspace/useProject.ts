import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { api } from "../api";
import { IdeasSession } from "../ideas/session";
import { ideasApi } from "../ideas/api";
import { isIdeaMedia } from "../library";
import { ProjectMemory } from "../memory";
import { saving, type WindowAction } from "../control";
import { ProjectStoryboards } from "./storyboardSession";
import type { Asset, PipelineStats, ProjectSnapshot, ProjectStructure } from "../types";
import { receiveAsset } from "./assets";

export interface WorkspaceControl {
  command: (cmd: WindowAction) => unknown;
  reloadCut: () => void;
  reloadDraft: () => void;
}

type Session = ProjectSnapshot & { memory: ProjectMemory; ideas: IdeasSession; storyboards: ProjectStoryboards; created: boolean };
export type Project = NonNullable<ReturnType<typeof useProject>["project"]>;

// Keep one subscription across navigation. A fresh memory store identifies
// an open session, including when the same folder is closed and reopened.
export function useProject() {
  const workspace = useRef<WorkspaceControl>(null);
  const [session, setSession] = useState<Session | null>(null);
  const memory = session?.memory;
  const storyboards = session?.storyboards;
  const ideas = session?.ideas;
  // Separate inspiration originals at the session boundary, including watcher updates.
  const media = useMemo(() => {
    const assets: Asset[] = [], ideaAssets: Asset[] = [];
    for (const item of session?.assets ?? []) {
      (isIdeaMedia(item.relPath) ? ideaAssets : assets).push(item);
    }
    return { assets, ideaAssets };
  }, [session?.assets]);
  const current = useRef(memory);
  useLayoutEffect(() => { current.current = memory; }, [memory]);
  const isCurrent = useCallback(() => !!memory && current.current === memory, [memory]);
  const patch = useCallback((source: ProjectMemory | undefined, change: (prev: Session) => Partial<ProjectSnapshot>) => {
    if (source) setSession(prev => prev && prev.memory === source ? { ...prev, ...change(prev) } : prev);
  }, []);
  const setAssets = useCallback((edit: (assets: Asset[]) => Asset[]) => {
    patch(memory, prev => ({ assets: edit(prev.assets) }));
  }, [patch, memory]);
  const setStructure = useCallback((structure: ProjectStructure) => patch(memory, () => ({ structure })), [patch, memory]);
  const applySnapshot = useCallback((snapshot: ProjectSnapshot) => {
    if (snapshot.projectRoot === memory?.root) patch(memory, () => snapshot);
  }, [patch, memory]);

  useEffect(() => {
    if (!ideas) return;
    let active = true;
    const changed = ideasApi.watch(root => {
      if (active && current.current?.root === root && ideas.snapshot().revision !== null) void ideas.refresh();
    });
    return () => { active = false; void changed.then(unlisten => unlisten()); };
  }, [ideas]);

  useEffect(() => {
    if (!storyboards) return;
    let active = true;
    const changed = api.onStoryboardChanged(root => {
      if (active && current.current?.root === root) storyboards.refresh();
    });
    void changed.then(() => { if (active) storyboards.refresh(); });
    return () => {
      active = false;
      void changed.then(unlisten => unlisten());
    };
  }, [storyboards]);

  useEffect(() => {
    let active = true;
    const publish = (change: (prev: Session) => Partial<ProjectSnapshot>, source = current.current) => {
      if (active) patch(source, change);
    };
    const stats = (next: PipelineStats, source = current.current) => {
      if (next.projectRoot === source?.root) publish(() => ({ stats: next }), source);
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
      api.onStats(stats),
    ];
    const poll = window.setInterval(() => {
      const source = current.current;
      if (source) void api.getStats().then(next => stats(next, source)).catch(() => {});
    }, 2000);
    return () => {
      active = false;
      window.clearInterval(poll);
      for (const subscription of subscriptions) void subscription.then(unlisten => unlisten());
    };
  }, [patch]);

  return {
    workspace,
    project: session && { ...session, ...media, setAssets, setStructure, applySnapshot, isCurrent },
    open: (snapshot: ProjectSnapshot, created: boolean) =>
      setSession({
        ...snapshot, created, memory: new ProjectMemory(snapshot.projectRoot),
        ideas: new IdeasSession({
          load: () => ideasApi.load(snapshot.projectRoot),
          save: (boards, revision) => saving(ideasApi.save(snapshot.projectRoot, boards, revision)),
        }),
        storyboards: new ProjectStoryboards({
          getStoryboard: api.getStoryboard,
          saveStoryboard: (...args) => saving(api.saveStoryboard(...args)),
        }),
      }),
    close: () => setSession(null),
  };
}
