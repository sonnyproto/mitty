import type { ActSection, ActTab, Asset, DescriptionNav, EpisodeInfo, NavSection } from "./types";
import type { ClipTree } from "./clipOutline";

export type StoryKind = "episode" | "act";
export const tabLabels: Record<ActTab, string> = {
  draft: "Draft",
  storyboard: "Storyboard",
  selects: "Selects",
  generations: "Generations",
};

// Display the standard folder names like titles. Keep the actual paths for I/O.
// Older projects store clips in act-NN folders. Both read as clips.
export function folderLabel(kind: StoryKind, id: string) {
  return kind === "episode"
    ? id.replace(/^ep-(\d+)$/, "Episode $1")
    : id.replace(/^(?:act|clip)-(\d+)$/, "Clip $1");
}

export function nextFolder(kind: StoryKind, siblings: string[]) {
  const taken = new Set(siblings.map(id => folderLabel(kind, id).toLowerCase()));
  const prefix = kind === "episode" ? "ep" : "clip";
  // A custom title still occupies its place in the series.
  for (let n = siblings.length + 1; ; n++) {
    const id = `${prefix}-${String(n).padStart(2, "0")}`;
    if (!taken.has(folderLabel(kind, id).toLowerCase())) return id;
  }
}

// Project path components cannot contain '/'. Repeated act names are scoped to their episode.
export function folderKey(episode: string, act?: string) {
  return act === undefined ? episode : `${episode}/${act}`;
}

// The project backend maps these owner keys to the current physical layout.
export function descriptionKey(nav: DescriptionNav) {
  return "description:" + folderKey(nav.episodeId, nav.act);
}

export function descriptionOwner(key: string): DescriptionNav | null {
  const match = /^description:([^/]+)(?:\/([^/]+))?$/.exec(key);
  return match ? { kind: "description", episodeId: match[1], act: match[2] } : null;
}

export function descriptionTitle(act?: string) {
  return act ? "Clip Description" : "Description";
}

export function setFolderOpen(prev: Set<string>, episode: string, act: string | undefined, open: boolean) {
  const key = folderKey(episode, act);
  if (prev.has(key) === open && (!open || prev.has(episode))) return prev;
  const next = new Set(prev);
  if (open) next.add(episode).add(key);
  else next.delete(key); // Keep the children's state when their parent closes.
  return next;
}

export function renameFolder(prev: Set<string>, oldKey: string, newKey: string) {
  return new Set(Array.from(prev, key =>
    key === oldKey || key.startsWith(oldKey + "/") ? newKey + key.slice(oldKey.length) : key
  ));
}

export function actPath(ep: EpisodeInfo, act: string) {
  return (ep.implicitRoot ? "" : `episodes/${ep.id}/`) + `acts/${act}/`;
}

// Clips that play inside another one have no section of their own.
export function sectionOrder(ep: EpisodeInfo, sections: readonly ActSection[]) {
  const shown = new Set(sections.map(s => s.act));
  return shown.size ? ep.acts.filter(name => shown.has(name)) : ep.acts;
}

export function initialTab(assets: Asset[], ep: EpisodeInfo, act: string) {
  const prefix = actPath(ep, act);
  return assets.some(asset => asset.relPath.startsWith(prefix)) ? "generations" : "storyboard";
}

export function clipStart(ep: EpisodeInfo, assets: Asset[], act: string) {
  const tab = initialTab(assets, ep, act);
  return { nav: { kind: tab === "generations" ? "pool" : "act", episodeId: ep.id, act }, tab } as const;
}

// The outline arrives after the project structure. Wait for it before choosing
// a top-level clip, since the first folder may be archived or nested.
export function visibleClipStart(ep: EpisodeInfo, assets: Asset[], tree: ClipTree) {
  const act = tree.visible[0] ?? tree.top[0];
  if (!act || !tree.row(act)) return;
  if (tree.children(act).length) {
    return { nav: { kind: "cut", scope: "act", episodeId: ep.id, act }, tab: undefined } as const;
  }
  return clipStart(ep, assets, act);
}

type EpisodePage = Extract<NavSection, { episodeId: string }>;
export type EpisodeViews = Map<string, { nav: EpisodePage; tab: ActTab }>;

// A project can reuse act names across episodes. Never use the previous
// episode's selected act as a default when visiting another one.
export function episodeView(views: EpisodeViews, episode: EpisodeInfo, assets: Asset[], preferredAct?: string) {
  const last = views.get(episode.id);
  if (last && (!last.nav.act || episode.acts.includes(last.nav.act))) return last;
  const act = preferredAct && episode.acts.includes(preferredAct) ? preferredAct : episode.acts[0];
  if (act) return clipStart(episode, assets, act);
  return { nav: { kind: "cut", episodeId: episode.id, scope: "episode" } as const, tab: undefined };
}

export function renameEpisodeView(views: EpisodeViews, from: string, to: string, parent?: string) {
  const last = views.get(parent ?? from);
  if (parent == null) {
    views.delete(from);
    if (last) views.set(to, { ...last, nav: { ...last.nav, episodeId: to } });
  } else if (last?.nav.act === from) {
    views.set(parent, { ...last, nav: { ...last.nav, act: to } });
  }
}

export function pruneEpisodeViews(views: EpisodeViews, episodes: EpisodeInfo[]) {
  for (const [id, { nav }] of views) {
    const episode = episodes.find(ep => ep.id === id);
    if (!episode || (nav.act && !episode.acts.includes(nav.act))) views.delete(id);
  }
}

export function countTakes(assets: Asset[], episodes: EpisodeInfo[]) {
  const implicit = episodes.find(ep => ep.implicitRoot);
  const counts = new Map<string, { selects: number; generations: number }>();
  for (const asset of assets) {
    const match = /^(?:episodes\/([^/]+)\/)?acts\/([^/]+)\//.exec(asset.relPath);
    if (!match) continue;
    const episode = match[1] ?? implicit?.id;
    if (!episode) continue;
    const key = folderKey(episode, match[2]);
    const count = counts.get(key) ?? { selects: 0, generations: 0 };
    count.generations++;
    if (asset.picked) count.selects++;
    counts.set(key, count);
  }
  return counts;
}
