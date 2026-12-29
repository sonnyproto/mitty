import type { Asset, LibraryKind, LocationTags, ProjectStructure } from "./types";

export const librarySections = [
  { kind: "character", key: "characters", title: "Characters" },
  { kind: "location", key: "locations", title: "Locations" },
  { kind: "prop", key: "props", title: "Props" },
] as const;

export function libraryProfilePath(kind: LibraryKind, name: string) {
  return `profile:${kind}s/${name}.md`;
}

export function profileOwner(path: string) {
  const section = librarySections.find(({ key }) => path.startsWith("profile:" + key + "/"));
  if (!section || !path.endsWith(".md")) return;
  return { kind: section.kind, name: path.slice(path.indexOf("/") + 1, -3) };
}

// Only the name and type identify a library entry. A legacy location can
// remain in its original directory, and a prop may share its display name.
const roots: Readonly<Record<string, LibraryKind | undefined>> = {
  characters: "character", locations: "location", environments: "location",
  scenes: "location", props: "prop",
};

export function folderOf(relPath: string) {
  if (!relPath.startsWith("assets/")) return;
  const [, root, name] = relPath.split("/", 3);
  const kind = Object.hasOwn(roots, root) ? roots[root] : undefined;
  if (kind && name) return { kind, name };
}

export function isReferenceImage({ mediaKind, relPath }: Asset) {
  return mediaKind === "image" && !!folderOf(relPath) && relPath.split("/", 4).length === 4;
}

function inStory(relPath: string) {
  return relPath.startsWith("episode-generations/") || relPath.startsWith("episodes/") || relPath.startsWith("acts/");
}

export function isIdeaMedia(relPath: string) {
  return relPath.startsWith("ideas/media/");
}

export function isUnsorted(relPath: string) {
  return !isIdeaMedia(relPath) && !inStory(relPath) && !folderOf(relPath);
}

// A single pass per asset update. Typing and expanding sections never rescan the media.
export function libraryCounts(assets: Asset[]) {
  const counts = new Map<string, { total: number; voices: number }>();
  let unsorted = 0;
  for (const asset of assets) {
    const folder = folderOf(asset.relPath);
    if (!folder) {
      if (!inStory(asset.relPath) && !isIdeaMedia(asset.relPath)) unsorted++;
      continue;
    }
    const key = folder.kind + "/" + folder.name;
    const count = counts.get(key) ?? { total: 0, voices: 0 };
    count.total++;
    if (folder.kind === "character" && asset.mediaKind === "audio") count.voices++;
    counts.set(key, count);
  }
  return { counts, unsorted };
}

// Episode IDs are folder names. A slash can never collide with a real ID.
export const UNTAGGED = "/";

export function assignedEpisodes(tags: LocationTags, name: string) {
  return Object.hasOwn(tags.assignments, name) ? tags.assignments[name] : [];
}

export function matchLibrary(structure: ProjectStructure, query: string, kind: LibraryKind | null,
  episode = "", tags?: LocationTags) {
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const groups = { characters: [] as string[], locations: [] as string[], props: [] as string[] };
  for (const section of librarySections) {
    if ((kind && kind !== section.kind) || (episode && section.kind !== "location")) continue;
    const names = structure[section.key];
    groups[section.key] = !terms.length ? names : names.filter(name => {
      const lower = name.toLowerCase();
      return terms.every(term => lower.includes(term));
    });
  }
  if (episode && tags) {
    groups.locations = groups.locations.filter(name => {
      if (Object.hasOwn(tags.errors, name)) return false;
      const ids = assignedEpisodes(tags, name);
      return episode === UNTAGGED ? !ids.length : ids.includes(episode);
    });
  }
  return groups;
}

export interface LibraryControl {
  startCreate(kind: LibraryKind): void;
  search(query: string, kind: LibraryKind | null): ReturnType<typeof matchLibrary>;
  expand(kind: LibraryKind, open: boolean): void;
  state(): { query: string; kind: LibraryKind | null; collapsed: LibraryKind[]; count: number };
}
