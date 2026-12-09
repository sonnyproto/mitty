import { useState } from "react";
import {
  User,
  Mountain,
  Clapperboard,
  Scissors,
  Sparkles,
  Plus,
  ArrowLeft,
  ChevronDown,
} from "lucide-react";
import type { Asset, EpisodeInfo, NavSection, ProjectStructure } from "../types";

interface SidebarProps {
  projectRoot: string;
  structure: ProjectStructure;
  assets: Asset[];
  activeEpisode: EpisodeInfo | null;
  nav: NavSection;
  onBackToProjects: () => void;
  onSelectEpisode: (epId: string) => void;
  onNavigate: (next: NavSection) => void;
  onCreateBucket: (
    kind: "character" | "environment" | "act" | "episode",
    name: string
  ) => void;
}

const isMac =
  typeof navigator !== "undefined" && /Mac/i.test(navigator.userAgent);

export function Sidebar({
  projectRoot,
  structure,
  assets,
  activeEpisode,
  nav,
  onBackToProjects,
  onSelectEpisode,
  onNavigate,
  onCreateBucket,
}: SidebarProps) {
  const [creating, setCreating] = useState<
    "character" | "environment" | "act" | "episode" | null
  >(null);
  const [draftName, setDraftName] = useState("");

  const folderName =
    projectRoot.split(/[/\\]/).filter(Boolean).pop() ?? projectRoot;

  const showEpisodes = structure.episodes.length > 1;
  const acts = activeEpisode?.acts ?? [];
  const showMultiActs = acts.length > 1;
  const soleAct = acts[0] ?? "act-01";

  const countPrefix = (prefix: string) =>
    assets.filter((a) => a.relPath.startsWith(prefix)).length;

  const actPrefix = (ep: EpisodeInfo, act: string) =>
    ep.implicitRoot ? `acts/${act}/` : `episodes/${ep.id}/acts/${act}/`;

  const unarchivedGenCount = assets.filter(
    (a) =>
      !a.relPath.startsWith("assets/characters/") &&
      !a.relPath.startsWith("assets/environments/") &&
      !a.relPath.startsWith("assets/scenes/") &&
      !a.relPath.startsWith("episodes/") &&
      !a.relPath.startsWith("acts/")
  ).length;

  const submitCreate = () => {
    const trimmed = draftName.trim();
    if (creating && trimmed) {
      onCreateBucket(creating, trimmed);
    }
    setCreating(null);
    setDraftName("");
  };

  const renderInlineInput = (
    kind: "character" | "environment" | "act" | "episode",
    placeholder: string
  ) => {
    if (creating !== kind) return null;
    return (
      <form
        className="sb-create-form"
        onSubmit={(e) => {
          e.preventDefault();
          submitCreate();
        }}
      >
        <input
          autoFocus
          className="sb-create-input"
          placeholder={placeholder}
          value={draftName}
          onChange={(e) => setDraftName(e.target.value)}
          onBlur={submitCreate}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              setCreating(null);
              setDraftName("");
            }
          }}
        />
      </form>
    );
  };

  return (
    <aside className="sidebar">
      {isMac ? (
        <div className="sb-drag-spacer" data-tauri-drag-region />
      ) : (
        <div className="sb-win-spacer" />
      )}

      <div className="sb-workspace-head">
        <button
          type="button"
          className="sb-back-btn"
          onClick={onBackToProjects}
          title="Back to Projects"
        >
          <ArrowLeft size={12} />
          <span>Projects</span>
        </button>
        <div className="sb-current-project" title={projectRoot}>
          {folderName}
        </div>
      </div>

      <nav className="sb-scroll">
          {/* PROJECT ASSETS: Characters (images + voice tracks) & Environments */}
          <div className="sb-group">
            <div className="sb-section-head">
              <span>CHARACTERS</span>
              <button
                type="button"
                className="sb-add-btn"
                title="New character folder"
                onClick={() => {
                  setCreating("character");
                  setDraftName("");
                }}
              >
                <Plus size={12} />
              </button>
            </div>
            {renderInlineInput("character", "e.g. walter")}
            {structure.characters.length === 0 ? (
              <div className="sb-empty-hint">assets/characters/</div>
            ) : (
              structure.characters.map((ch) => {
                const active = nav.kind === "character" && nav.name === ch;
                const chAssets = assets.filter((a) =>
                  a.relPath.startsWith(`assets/characters/${ch}/`)
                );
                const audioCnt = chAssets.filter(
                  (a) => a.mediaKind === "audio"
                ).length;
                return (
                  <button
                    key={ch}
                    type="button"
                    className={`sb-item${active ? " is-active" : ""}`}
                    onClick={() => onNavigate({ kind: "character", name: ch })}
                  >
                    <User size={13} className="sb-item-icon" />
                    <span className="sb-item-label">{ch}</span>
                    <span className="sb-count">
                      {chAssets.length}
                      {audioCnt > 0 ? ` · ${audioCnt}v` : ""}
                    </span>
                  </button>
                );
              })
            )}
          </div>

          <div className="sb-group">
            <div className="sb-section-head">
              <span>ENVIRONMENTS</span>
              <button
                type="button"
                className="sb-add-btn"
                title="New environment folder"
                onClick={() => {
                  setCreating("environment");
                  setDraftName("");
                }}
              >
                <Plus size={12} />
              </button>
            </div>
            {renderInlineInput("environment", "e.g. iceland")}
            {structure.environments.length === 0 ? (
              <div className="sb-empty-hint">assets/environments/</div>
            ) : (
              structure.environments.map((env) => {
                const active = nav.kind === "environment" && nav.name === env;
                const cnt =
                  countPrefix(`assets/environments/${env}/`) +
                  countPrefix(`assets/scenes/${env}/`);
                return (
                  <button
                    key={env}
                    type="button"
                    className={`sb-item${active ? " is-active" : ""}`}
                    onClick={() =>
                      onNavigate({ kind: "environment", name: env })
                    }
                  >
                    <Mountain size={13} className="sb-item-icon" />
                    <span className="sb-item-label">{env}</span>
                    <span className="sb-count">{cnt}</span>
                  </button>
                );
              })
            )}
          </div>

          <div className="sb-divider" />

          {/* EPISODE SWITCHER: hidden when <= 1 episode */}
          {showEpisodes && activeEpisode && (
            <div className="sb-group">
              <div className="sb-section-head">
                <span>EPISODE</span>
                <button
                  type="button"
                  className="sb-add-btn"
                  title="New episode"
                  onClick={() => {
                    setCreating("episode");
                    setDraftName(`ep-0${structure.episodes.length + 1}`);
                  }}
                >
                  <Plus size={12} />
                </button>
              </div>
              {renderInlineInput("episode", "e.g. ep-02")}
              <div className="sb-ep-select-wrap">
                <select
                  className="sb-ep-select"
                  value={activeEpisode.id}
                  onChange={(e) => onSelectEpisode(e.target.value)}
                >
                  {structure.episodes.map((ep) => (
                    <option key={ep.id} value={ep.id}>
                      {ep.label}
                    </option>
                  ))}
                </select>
                <ChevronDown size={12} className="sb-ep-chevron" />
              </div>
            </div>
          )}

          {/* STORY / ACTS: Single Act stays collapsed; >1 Acts expands multi-select list */}
          {activeEpisode && (
            <div className="sb-group">
              <div className="sb-section-head">
                <span>{showMultiActs ? "ACTS" : "FILM"}</span>
                <div className="sb-head-actions">
                  {!showEpisodes && (
                    <button
                      type="button"
                      className="sb-micro-btn"
                      title="Add another episode"
                      onClick={() => {
                        setCreating("episode");
                        setDraftName("ep-02");
                      }}
                    >
                      +Ep
                    </button>
                  )}
                  <button
                    type="button"
                    className="sb-micro-btn"
                    title="Add another act"
                    onClick={() => {
                      setCreating("act");
                      setDraftName(`act-0${acts.length + 1}`);
                    }}
                  >
                    +Act
                  </button>
                </div>
              </div>
              {!showEpisodes && renderInlineInput("episode", "e.g. ep-02")}
              {renderInlineInput("act", "e.g. act-02")}

              {/* Global Generations inbox (unarchived takes ready to archive into an Act) */}
              {unarchivedGenCount > 0 && (
                <button
                  type="button"
                  className={`sb-item${
                    nav.kind === "generations" ? " is-active" : ""
                  }`}
                  onClick={() => onNavigate({ kind: "generations" })}
                >
                  <Sparkles size={13} className="sb-item-icon" />
                  <span className="sb-item-label">Generations</span>
                  <span className="sb-count">{unarchivedGenCount}</span>
                </button>
              )}

              {showMultiActs ? (
                acts.map((act) => {
                  const active =
                    nav.kind === "act" &&
                    nav.episodeId === activeEpisode.id &&
                    nav.act === act;
                  const pfx = actPrefix(activeEpisode, act);
                  const inAct = assets.filter((a) => a.relPath.startsWith(pfx));
                  const pickedCnt = inAct.filter((a) => a.picked).length;
                  return (
                    <button
                      key={act}
                      type="button"
                      className={`sb-item${active ? " is-active" : ""}`}
                      onClick={() =>
                        onNavigate({
                          kind: "act",
                          episodeId: activeEpisode.id,
                          act,
                        })
                      }
                    >
                      <Clapperboard size={13} className="sb-item-icon" />
                      <span className="sb-item-label">{act}</span>
                      <span className="sb-count">
                        {pickedCnt}/{inAct.length}
                      </span>
                    </button>
                  );
                })
              ) : (
                <button
                  type="button"
                  className={`sb-item${
                    nav.kind === "act" && nav.episodeId === activeEpisode.id
                      ? " is-active"
                      : ""
                  }`}
                  onClick={() =>
                    onNavigate({
                      kind: "act",
                      episodeId: activeEpisode.id,
                      act: soleAct,
                    })
                  }
                >
                  <Clapperboard size={13} className="sb-item-icon" />
                  <span className="sb-item-label">Board</span>
                  <span className="sb-count">
                    {(() => {
                      const pfx = actPrefix(activeEpisode, soleAct);
                      const inAct = assets.filter((a) =>
                        a.relPath.startsWith(pfx)
                      );
                      return `${inAct.filter((a) => a.picked).length}/${inAct.length}`;
                    })()}
                  </span>
                </button>
              )}

              <button
                type="button"
                className={`sb-item${
                  nav.kind === "cut" && nav.episodeId === activeEpisode.id
                    ? " is-active"
                    : ""
                }`}
                onClick={() =>
                  onNavigate({ kind: "cut", episodeId: activeEpisode.id })
                }
              >
                <Scissors size={13} className="sb-item-icon" />
                <span className="sb-item-label">Cut</span>
              </button>
            </div>
          )}
        </nav>
    </aside>
  );
}
