import { useId, useRef } from "react";
import { Clapperboard, Lightbulb, MapPin, Plus, Redo2, Search, Settings, Terminal, Undo2, UsersRound, X } from "lucide-react";
import { folderLabel } from "../storyTree";
import type { EpisodeInfo, ProjectSection } from "../types";
import { useHistoryControls } from "../workspace/pageHistory";

function HistoryControls() {
  const history = useHistoryControls();
  return (
    <div className="page-history" role="group" aria-label="Edit history"
      onMouseDown={event => event.preventDefault()}>
      <button type="button" className="tb-btn tb-icon" aria-label="Undo" title="Undo (⌘Z or Ctrl+Z)"
        aria-keyshortcuts="Meta+Z Control+Z" disabled={!history?.canUndo} onClick={() => history?.undo()}>
        <Undo2 size={17} aria-hidden />
      </button>
      <button type="button" className="tb-btn tb-icon" aria-label="Redo" title="Redo (⌘⇧Z, Ctrl+Shift+Z or Ctrl+Y)"
        aria-keyshortcuts="Meta+Shift+Z Control+Shift+Z Control+Y" disabled={!history?.canRedo} onClick={() => history?.redo()}>
        <Redo2 size={17} aria-hidden />
      </button>
    </div>
  );
}

const sections = [
  { id: "episode", label: "Clips", icon: Clapperboard },
  { id: "character", label: "Characters", icon: UsersRound },
  { id: "location", label: "Locations", icon: MapPin },
  { id: "ideas", label: "Ideas", icon: Lightbulb },
] as const;

interface TopBarProps {
  contentId: string;
  section: ProjectSection | null;
  episodes: boolean;
  onOpenSection: (section: ProjectSection) => void;
  breadcrumb: string;
  cutControls?: React.ReactNode;
  hasProject: boolean;
  search: string;
  showSearch: boolean;
  terminalVisible: boolean;
  archiveTarget?: {
    episodes: EpisodeInfo[];
    selectedEpisode: string;
    selectedAct: string;
    onChange: (episode: string, act: string) => void;
  } | null;
  onImportFiles?: (() => void) | null;
  onSearchChange: (val: string) => void;
  onTerminalVisibleChange: (visible: boolean) => void;
}

export function TopBar({
  contentId,
  section,
  episodes,
  onOpenSection,
  breadcrumb,
  cutControls,
  hasProject,
  search,
  showSearch,
  terminalVisible,
  archiveTarget,
  onImportFiles,
  onSearchChange,
  onTerminalVisibleChange,
}: TopBarProps) {
  const settings = useRef<HTMLDialogElement>(null);
  const settingsTitleId = useId();
  const terminalHintId = useId();
  const showArchiveTarget = archiveTarget && archiveTarget.episodes.some(ep => ep.acts.length);
  return (
    <header className={`topbar${cutControls || showArchiveTarget ? " has-context" : ""}`} data-tauri-drag-region>
      <div className="project-tabs" role="tablist" aria-label="Project sections">
        {sections.map(({ id, label, icon: Icon }, i) => (
          <button key={id} type="button" id={`${contentId}-${id}`} role="tab"
            aria-controls={contentId} aria-selected={section === id}
            tabIndex={section === id || (!section && i === 0) ? 0 : -1}
            onClick={() => onOpenSection(id)}
            onKeyDown={event => {
              if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
              const index = event.key === "Home" ? 0 : event.key === "End" ? sections.length - 1
                : event.key === "ArrowLeft" ? (i + sections.length - 1) % sections.length
                : event.key === "ArrowRight" ? (i + 1) % sections.length : null;
              if (index === null) return;
              event.preventDefault();
              const next = sections[index].id;
              document.getElementById(`${contentId}-${next}`)?.focus();
              onOpenSection(next);
            }}>
            <Icon size={18} aria-hidden /> {id === "episode" && episodes ? "Episodes" : label}
          </button>
        ))}
      </div>
      <div className="topbar-left" data-tauri-drag-region>
        <span className="breadcrumb" title={breadcrumb} data-tauri-drag-region>
          {breadcrumb}
        </span>

        {cutControls}
        {showArchiveTarget && (
          <label className="archive-target-wrap">
            <span>Move to</span>
            <select className="archive-target-select" aria-label="Destination clip"
              value={JSON.stringify([archiveTarget.selectedEpisode, archiveTarget.selectedAct])}
              onChange={event => {
                const [episode, act] = JSON.parse(event.target.value);
                archiveTarget.onChange(episode, act);
              }}>
              {archiveTarget.episodes.map(ep => <optgroup key={ep.id} label={folderLabel("episode", ep.id)}>
                {ep.acts.map(act => <option key={act} value={JSON.stringify([ep.id, act])}>
                  {episodes ? folderLabel("episode", ep.id) + " / " : ""}{folderLabel("act", act)}
                </option>)}
              </optgroup>)}
            </select>
          </label>
        )}
      </div>

      <div className="topbar-right">
        {onImportFiles && (
          <button
            type="button"
            className="tb-btn"
            onClick={onImportFiles}
            title="Import image, video, or audio reference files into this folder"
          >
            <Plus size={12} />
            <span>Import</span>
          </button>
        )}

        {showSearch && (
          <div className="search-wrap">
            <Search size={12} className="search-icon" />
            <input
              type="text"
              className="search-input"
              placeholder={section === "ideas" ? "Find in idea bank…" : "Filter media…"}
              aria-label={section === "ideas" ? "Find in idea bank" : "Filter media in this view"}
              value={search}
              onChange={(e) => onSearchChange(e.target.value)}
              disabled={!hasProject}
            />
            {search && (
              <button
                type="button"
                className="search-clear"
                aria-label={section === "ideas" ? "Clear idea bank search" : "Clear media filter"}
                onClick={() => onSearchChange("")}
              >
                <X size={11} />
              </button>
            )}
          </div>
        )}

        <HistoryControls />
        <button
          type="button"
          className={`tb-btn${terminalVisible ? " is-active" : ""}`}
          onClick={() => onTerminalVisibleChange(!terminalVisible)}
          title="Show or hide terminal tabs" aria-pressed={terminalVisible}
        >
          <Terminal size={13} />
          <span>Terminal</span>
        </button>
        <button
          type="button" className="tb-btn tb-icon" title="Settings"
          aria-label="Settings" aria-haspopup="dialog"
          onClick={() => settings.current?.showModal()}
        >
          <Settings size={16} />
        </button>
      </div>
      <dialog
        className="settings-dialog" ref={settings} aria-labelledby={settingsTitleId}
        onKeyDown={event => event.stopPropagation()}
        onClick={event => {
          if (event.target === event.currentTarget) event.currentTarget.close();
        }}
      >
        <div className="settings-content">
          <div className="settings-header">
            <h2 id={settingsTitleId}>Settings</h2>
            <button type="button" className="tb-btn tb-icon" aria-label="Close settings"
              onClick={() => settings.current?.close()}>
              <X size={16} />
            </button>
          </div>
          <h3>Layout</h3>
          <label className="settings-row">
            <span>
              Show terminal on the right
              <small id={terminalHintId}>Hiding the panel keeps your shells running.</small>
            </span>
            <input type="checkbox" role="switch" checked={terminalVisible}
              aria-label="Show terminal on the right" aria-describedby={terminalHintId}
              onChange={event => onTerminalVisibleChange(event.currentTarget.checked)} />
          </label>
        </div>
      </dialog>
    </header>
  );
}
