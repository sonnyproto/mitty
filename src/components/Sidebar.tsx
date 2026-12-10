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
  Pencil,
} from "lucide-react";
import type { Asset, EpisodeInfo, NavSection, ProjectStructure } from "../types";

type BucketKind = "character" | "environment" | "act" | "episode";

interface SidebarProps {
  projectRoot: string;
  structure: ProjectStructure;
  assets: Asset[];
  activeEpisode: EpisodeInfo | null;
  nav: NavSection;
  onBackToProjects: () => void;
  onSelectEpisode: (epId: string) => void;
  onNavigate: (next: NavSection) => void;
  onCreateBucket: (kind: BucketKind, name: string) => void;
  onRenameBucket: (kind: BucketKind, oldName: string, newName: string) => void;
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
  onRenameBucket,
}: SidebarProps) {
  const [creating, setCreating] = useState<BucketKind | null>(null);
  const [draftName, setDraftName] = useState("");
  const [renaming, setRenaming] = useState<{
    kind: BucketKind;
    oldName: string;
  } | null>(null);
  const [renameDraft, setRenameDraft] = useState("");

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

  const beginRename = (kind: BucketKind, oldName: string) => {
    setCreating(null);
    setRenaming({ kind, oldName });
    setRenameDraft(oldName);
  };

  const submitRename = () => {
    const trimmed = renameDraft.trim();
    if (renaming && trimmed && trimmed !== renaming.oldName) {
      onRenameBucket(renaming.kind, renaming.oldName, trimmed);
    }
    setRenaming(null);
    setRenameDraft("");
  };

  const renderInlineCreate = (kind: BucketKind, placeholder: string) => {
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

  const renderInlineRename = (kind: BucketKind, oldName: string) => {
    if (renaming?.kind !== kind || renaming.oldName !== oldName) return null;
    return (
      <form
        className="sb-create-form"
        onSubmit={(e) => {
          e.preventDefault();
          submitRename();
        }}
      >
        <input
          autoFocus
          className="sb-create-input"
          value={renameDraft}
          onChange={(e) => setRenameDraft(e.target.value)}
          onBlur={submitRename}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              setRenaming(null);
              setRenameDraft("");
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
        {/* PROJECT ASSETS: Characters & Environments */}
        <div className="sb-group">
          <div className="sb-section-head">
            <span>CHARACTERS</span>
            <button
              type="button"
              className="sb-add-btn"
              title="New character"
              onClick={() => {
                setCreating("character");
                setDraftName("");
              }}
            >
              <Plus size={12} />
            </button>
          </div>
          {renderInlineCreate("character", "Character name")}
          {structure.characters.length === 0 ? (
            <div className="sb-empty-hint">None yet</div>
          ) : (
            structure.characters.map((ch) => {
              if (renaming?.kind === "character" && renaming.oldName === ch) {
                return (
                  <div key={ch}>{renderInlineRename("character", ch)}</div>
                );
              }
              const active = nav.kind === "character" && nav.name === ch;
              const chAssets = assets.filter((a) =>
                a.relPath.startsWith(`assets/characters/${ch}/`)
              );
              const audioCnt = chAssets.filter(
                (a) => a.mediaKind === "audio"
              ).length;
              return (
                <div key={ch} className="sb-item-row">
                  <button
                    type="button"
                    className={`sb-item${active ? " is-active" : ""}`}
                    onClick={() => onNavigate({ kind: "character", name: ch })}
                    onDoubleClick={() => beginRename("character", ch)}
                  >
                    <User size={13} className="sb-item-icon" />
                    <span className="sb-item-label">{ch}</span>
                    <span className="sb-count">
                      {chAssets.length}
                      {audioCnt > 0 ? ` · ${audioCnt}v` : ""}
                    </span>
                  </button>
                  <button
                    type="button"
                    className="sb-rename-btn"
                    title="Rename character"
                    onClick={() => beginRename("character", ch)}
                  >
                    <Pencil size={11} />
                  </button>
                </div>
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
              title="New environment"
              onClick={() => {
                setCreating("environment");
                setDraftName("");
              }}
            >
              <Plus size={12} />
            </button>
          </div>
          {renderInlineCreate("environment", "Environment name")}
          {structure.environments.length === 0 ? (
            <div className="sb-empty-hint">None yet</div>
          ) : (
            structure.environments.map((env) => {
              if (
                renaming?.kind === "environment" &&
                renaming.oldName === env
              ) {
                return (
                  <div key={env}>{renderInlineRename("environment", env)}</div>
                );
              }
              const active = nav.kind === "environment" && nav.name === env;
              const cnt =
                countPrefix(`assets/environments/${env}/`) +
                countPrefix(`assets/scenes/${env}/`);
              return (
                <div key={env} className="sb-item-row">
                  <button
                    type="button"
                    className={`sb-item${active ? " is-active" : ""}`}
                    onClick={() =>
                      onNavigate({ kind: "environment", name: env })
                    }
                    onDoubleClick={() => beginRename("environment", env)}
                  >
                    <Mountain size={13} className="sb-item-icon" />
                    <span className="sb-item-label">{env}</span>
                    <span className="sb-count">{cnt}</span>
                  </button>
                  <button
                    type="button"
                    className="sb-rename-btn"
                    title="Rename environment"
                    onClick={() => beginRename("environment", env)}
                  >
                    <Pencil size={11} />
                  </button>
                </div>
              );
            })
          )}
        </div>

        <div className="sb-divider" />

        {/* EPISODE SWITCHER: hidden when <= 1 episode; arbitrary names + renameable */}
        {showEpisodes && activeEpisode && (
          <div className="sb-group">
            <div className="sb-section-head">
              <span>EPISODE</span>
              <div className="sb-head-actions">
                <button
                  type="button"
                  className="sb-add-btn"
                  title="Rename episode"
                  onClick={() => beginRename("episode", activeEpisode.id)}
                >
                  <Pencil size={11} />
                </button>
                <button
                  type="button"
                  className="sb-add-btn"
                  title="New episode"
                  onClick={() => {
                    setCreating("episode");
                    setDraftName("");
                  }}
                >
                  <Plus size={12} />
                </button>
              </div>
            </div>
            {renderInlineCreate("episode", "Episode name")}
            {renaming?.kind === "episode" &&
            renaming.oldName === activeEpisode.id ? (
              renderInlineRename("episode", activeEpisode.id)
            ) : (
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
            )}
          </div>
        )}

        {/* STORY / ACTS: Single Act stays compact; >1 Acts expands multi-select */}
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
                      setDraftName("");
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
                    setDraftName("");
                  }}
                >
                  +Act
                </button>
              </div>
            </div>
            {!showEpisodes && renderInlineCreate("episode", "Episode name")}
            {renderInlineCreate("act", "Act name")}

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
                if (renaming?.kind === "act" && renaming.oldName === act) {
                  return <div key={act}>{renderInlineRename("act", act)}</div>;
                }
                const active =
                  nav.kind === "act" &&
                  nav.episodeId === activeEpisode.id &&
                  nav.act === act;
                const pfx = actPrefix(activeEpisode, act);
                const inAct = assets.filter((a) => a.relPath.startsWith(pfx));
                const pickedCnt = inAct.filter((a) => a.picked).length;
                return (
                  <div key={act} className="sb-item-row">
                    <button
                      type="button"
                      className={`sb-item${active ? " is-active" : ""}`}
                      onClick={() =>
                        onNavigate({
                          kind: "act",
                          episodeId: activeEpisode.id,
                          act,
                        })
                      }
                      onDoubleClick={() => beginRename("act", act)}
                    >
                      <Clapperboard size={13} className="sb-item-icon" />
                      <span className="sb-item-label">{act}</span>
                      <span className="sb-count">
                        {pickedCnt}/{inAct.length}
                      </span>
                    </button>
                    <button
                      type="button"
                      className="sb-rename-btn"
                      title="Rename act"
                      onClick={() => beginRename("act", act)}
                    >
                      <Pencil size={11} />
                    </button>
                  </div>
                );
              })
            ) : renaming?.kind === "act" && renaming.oldName === soleAct ? (
              renderInlineRename("act", soleAct)
            ) : (
              <div className="sb-item-row">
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
                  onDoubleClick={() => beginRename("act", soleAct)}
                >
                  <Clapperboard size={13} className="sb-item-icon" />
                  <span className="sb-item-label">
                    {soleAct === "act-01" ? "Board" : soleAct}
                  </span>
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
                <button
                  type="button"
                  className="sb-rename-btn"
                  title="Rename act"
                  onClick={() => beginRename("act", soleAct)}
                >
                  <Pencil size={11} />
                </button>
              </div>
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
