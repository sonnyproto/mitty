import { Search, Terminal, Plus, X } from "lucide-react";
import type { ActTab, CharacterTab } from "../types";

interface TopBarProps {
  breadcrumb: string;
  hasProject: boolean;
  search: string;
  showSearch: boolean;
  agentOpen: boolean;
  actTabs?: {
    activeTab: ActTab;
    selectsCount: number;
    generationsCount: number;
    onChangeTab: (tab: ActTab) => void;
  } | null;
  characterTabs?: {
    activeTab: CharacterTab;
    visualsCount: number;
    voicesCount: number;
    onChangeTab: (tab: CharacterTab) => void;
  } | null;
  archiveTarget?: {
    acts: string[];
    selectedAct: string;
    onChangeAct: (act: string) => void;
  } | null;
  onImportFiles?: (() => void) | null;
  onSearchChange: (val: string) => void;
  onToggleAgent: () => void;
}

export function TopBar({
  breadcrumb,
  hasProject,
  search,
  showSearch,
  agentOpen,
  actTabs,
  characterTabs,
  archiveTarget,
  onImportFiles,
  onSearchChange,
  onToggleAgent,
}: TopBarProps) {
  return (
    <header className="topbar" data-tauri-drag-region>
      <div className="topbar-left" data-tauri-drag-region>
        <span className="breadcrumb" data-tauri-drag-region>
          {breadcrumb}
        </span>

        {actTabs && (
          <div className="seg-tabs">
            <button
              type="button"
              className={`seg-tab${
                actTabs.activeTab === "draft" ? " is-active" : ""
              }`}
              onClick={() => actTabs.onChangeTab("draft")}
            >
              Draft
            </button>
            <button
              type="button"
              className={`seg-tab${
                actTabs.activeTab === "selects" ? " is-active" : ""
              }`}
              onClick={() => actTabs.onChangeTab("selects")}
            >
              Selects <span>{actTabs.selectsCount}</span>
            </button>
            <button
              type="button"
              className={`seg-tab${
                actTabs.activeTab === "generations" ? " is-active" : ""
              }`}
              onClick={() => actTabs.onChangeTab("generations")}
            >
              Generations <span>{actTabs.generationsCount}</span>
            </button>
          </div>
        )}

        {characterTabs && (
          <div className="seg-tabs">
            <button
              type="button"
              className={`seg-tab${
                characterTabs.activeTab === "all" ? " is-active" : ""
              }`}
              onClick={() => characterTabs.onChangeTab("all")}
            >
              All{" "}
              <span>
                {characterTabs.visualsCount + characterTabs.voicesCount}
              </span>
            </button>
            <button
              type="button"
              className={`seg-tab${
                characterTabs.activeTab === "visuals" ? " is-active" : ""
              }`}
              onClick={() => characterTabs.onChangeTab("visuals")}
            >
              Visuals <span>{characterTabs.visualsCount}</span>
            </button>
            <button
              type="button"
              className={`seg-tab${
                characterTabs.activeTab === "voices" ? " is-active" : ""
              }`}
              onClick={() => characterTabs.onChangeTab("voices")}
            >
              Voices <span>{characterTabs.voicesCount}</span>
            </button>
          </div>
        )}

        {archiveTarget && archiveTarget.acts.length > 1 && (
          <label className="archive-target-wrap">
            <span>Archive to</span>
            <select
              className="archive-target-select"
              value={archiveTarget.selectedAct}
              onChange={(e) => archiveTarget.onChangeAct(e.target.value)}
            >
              {archiveTarget.acts.map((act) => (
                <option key={act} value={act}>
                  {act}
                </option>
              ))}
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
              placeholder="Filter…"
              value={search}
              onChange={(e) => onSearchChange(e.target.value)}
              disabled={!hasProject}
            />
            {search && (
              <button
                type="button"
                className="search-clear"
                onClick={() => onSearchChange("")}
              >
                <X size={11} />
              </button>
            )}
          </div>
        )}

        <button
          type="button"
          className={`tb-btn${agentOpen ? " is-active" : ""}`}
          onClick={onToggleAgent}
          title="Toggle embedded terminal (Claude Code / agy)"
        >
          <Terminal size={13} />
          <span>Terminal</span>
        </button>
      </div>
    </header>
  );
}
