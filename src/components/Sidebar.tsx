import { MemoryTree } from "./MemoryTree";
import type { ProjectMemory } from "../memory";
import { EpisodeTree, type EpisodeTreeProps } from "./EpisodeTree";
import { EpisodeSwitcher } from "./EpisodeSwitcher";
import { useEffect, useMemo, useState, type ReactNode, type Ref } from "react";
import { Sparkles, ArrowLeft, RefreshCw } from "lucide-react";
import { libraryCounts, type LibraryControl } from "../library";
import type { ClipTree } from "../clipOutline";
import { LibraryBrowser } from "./LibraryBrowser";
import type { Asset, BucketKind, EpisodeInfo, ProjectSection, ProjectStructure } from "../types";

interface SidebarProps extends Omit<EpisodeTreeProps, "episode" | "episodes" | "clips" | "onCreateBucket" | "onRenameBucket"> {
  activeEpisode: EpisodeInfo | null;
  clips: ClipTree | null;
  assets: Asset[];
  onSwitchEpisode: (episode: EpisodeInfo) => void;
  projectRoot: string;
  section: ProjectSection | null;
  ideasSidebar?: ReactNode;
  libraryRef: Ref<LibraryControl>;
  memory: ProjectMemory;
  onMemoryRename: (oldPath: string, newPath: string) => void;
  structure: ProjectStructure;
  onBackToProjects: () => void;
  onRefresh: () => void;
  refreshing: boolean;
  onCreateBucket: (kind: BucketKind, name: string, parent?: EpisodeInfo) => void;
  onRenameBucket: (kind: BucketKind, oldName: string, newName: string, parent?: EpisodeInfo) => void;
}

export function Sidebar({
  projectRoot,
  activeEpisode,
  onSwitchEpisode,
  section,
  ideasSidebar,
  libraryRef,
  memory,
  onMemoryRename,
  structure,
  clips, poolCounts, unassignedCount,
  onMoveClip,
  onGroup,
  onUngroup,
  onSetArchived,
  assets,
  actTab,
  expanded,
  onExpand,
  onReorder,
  nav,
  onBackToProjects,
  onRefresh,
  refreshing,
  onTrash,
  onNavigate,
  onCreateBucket,
  onRenameBucket,
}: SidebarProps) {
  const { counts, unsorted: unarchivedGenCount } = useMemo(() => libraryCounts(assets), [assets]);
  // Shared items leave the current directory in place.
  const [lastSection, setLastSection] = useState<Exclude<ProjectSection, "ideas">>("episode");
  useEffect(() => { if (section && section !== "ideas") setLastSection(section); }, [section]);
  const directory = section && section !== "ideas" ? section : lastSection;
  const folderName =
    projectRoot.split(/[/\\]/).filter(Boolean).pop() ?? projectRoot;

  return (
    <aside className="sidebar">
      <div className="sb-workspace-head">
        <div className="sb-project-line">
          <button type="button" className="sb-back-btn" onClick={onBackToProjects} title="Back to Projects">
            <ArrowLeft size={13} aria-hidden /> All projects
          </button>
          <button type="button" className="sb-refresh" title="Refresh project"
            aria-label="Refresh project" aria-busy={refreshing} disabled={refreshing} onClick={onRefresh}>
            <RefreshCw size={15} aria-hidden />
          </button>
        </div>
        {structure.episodes.length > 1 && (
          <EpisodeSwitcher project={folderName} projectRoot={projectRoot} active={activeEpisode}
            episodes={structure.episodes} choose={onSwitchEpisode} create={name => onCreateBucket("episode", name)} />
        )}
      </div>

      {section === "ideas" ? ideasSidebar : <LibraryBrowser projectRoot={projectRoot} control={libraryRef} structure={structure} counts={counts} nav={nav}
        section={directory}
        episodes={directory === "episode" && <>
          {activeEpisode && clips && <EpisodeTree key={activeEpisode.id}
            episode={activeEpisode}
            episodes={structure.episodes}
            clips={clips}
            onMoveClip={onMoveClip}
            onGroup={onGroup}
            onUngroup={onUngroup}
            onSetArchived={onSetArchived}
            poolCounts={poolCounts}
            unassignedCount={unassignedCount}
            nav={nav}
            actTab={actTab}
            expanded={expanded}
            onExpand={onExpand}
            onReorder={onReorder}
            onNavigate={onNavigate}
            onCreateBucket={onCreateBucket}
            onRenameBucket={onRenameBucket}
            onTrash={onTrash}
          />}
          <div className="sb-divider" />
          <MemoryTree
            key={memory.root}
            memory={memory}
            selected={nav.kind === "memory" ? nav.path : undefined}
            onOpen={path => onNavigate({ kind: "memory", path })}
            onRename={onMemoryRename}
            onTrash={onTrash}
          />
        </>}
        navigate={onNavigate} create={onCreateBucket} rename={onRenameBucket} onTrash={onTrash}>
        {(unarchivedGenCount > 0 || nav.kind === "generations") && (
          <button
            type="button"
            className={`sb-item${nav.kind === "generations" ? " is-active" : ""}`}
            aria-current={nav.kind === "generations" ? "page" : undefined}
            onClick={() => onNavigate({ kind: "generations" })}
            title="Unsorted generations across the project"
          >
            <Sparkles size={14} className="sb-item-icon" />
            <span className="sb-item-label">Unsorted</span>
            <span className="sb-count">{unarchivedGenCount}</span>
          </button>
        )}
      </LibraryBrowser>}
    </aside>
  );
}
