import { useEditing } from "../control";
import { useEffect, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { FolderOpen, Plus, X, ArrowUpRight, Folder } from "lucide-react";
import { api } from "../api";

export interface RecentProject {
  name: string;
  path: string;
  lastOpened: number;
}

interface ProjectsHomeProps {
  recent: RecentProject[];
  errorBanner: string | null;
  onDismissError: () => void;
  onCreateProject: (fullPath: string) => Promise<void>;
  onOpenFolder: () => void;
  onOpenRecent: (path: string) => void;
  onRemoveRecent: (path: string) => void;
}

const LOCATION_KEY = "mitty:last-location";

function joinDir(base: string, child: string): string {
  const sep = base.includes("\\") ? "\\" : "/";
  const trimmedBase = base.replace(/[/\\]+$/, "");
  const cleanChild = child.trim().replace(/[/\\]+/g, "-");
  if (!trimmedBase) return cleanChild;
  if (!cleanChild) return trimmedBase;
  return `${trimmedBase}${sep}${cleanChild}`;
}

export function ProjectsHome({
  recent,
  errorBanner,
  onDismissError,
  onCreateProject,
  onOpenFolder,
  onOpenRecent,
  onRemoveRecent,
}: ProjectsHomeProps) {
  const [modalOpen, setModalOpen] = useState(false);
  const [projectName, setProjectName] = useState("");
  const [location, setLocation] = useState<string>(() => {
    try {
      return localStorage.getItem(LOCATION_KEY) ?? "";
    } catch {
      return "";
    }
  });
  const [creating, setCreating] = useState(false);
  useEditing(modalOpen || creating);

  useEffect(() => {
    if (!location) {
      api
        .getDefaultLocation()
        .then((dir) => {
          if (dir) setLocation(dir);
        })
        .catch(() => {});
    }
  }, [location]);

  useEffect(() => {
    if (!modalOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setModalOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [modalOpen]);

  const handleChooseLocation = async () => {
    const picked = await open({
      directory: true,
      multiple: false,
      defaultPath: location || undefined,
      title: "Choose Project Location",
    });
    if (!picked || Array.isArray(picked)) return;
    setLocation(picked);
    try {
      localStorage.setItem(LOCATION_KEY, picked);
    } catch {
      // ignore
    }
  };

  const fullPath = joinDir(location, projectName);
  const canCreate = projectName.trim().length > 0 && location.trim().length > 0 && !creating;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canCreate) return;
    setCreating(true);
    try {
      localStorage.setItem(LOCATION_KEY, location);
    } catch {
      // ignore
    }
    try {
      await onCreateProject(fullPath);
      setModalOpen(false);
      setProjectName("");
    } finally {
      setCreating(false);
    }
  };

  return (
    <div className="welcome-shell">
      <div className="welcome-drag-bar" data-tauri-drag-region />

      {errorBanner && (
        <div className="error-banner" onClick={onDismissError}>
          {errorBanner}
        </div>
      )}

      <div className="projects-page">
        <div className="projects-container">
          <div className="projects-header">
            <div>
              <div className="mitty-brand">
                <svg
                  className="mitty-logo-svg"
                  width="22"
                  height="22"
                  viewBox="0 0 24 24"
                  fill="none"
                  aria-hidden="true"
                >
                  <rect
                    x="1"
                    y="1"
                    width="22"
                    height="22"
                    rx="6"
                    fill="#0B57D0"
                  />
                  <path
                    d="M7 16.5V7.8L12 13L17 7.8V16.5"
                    stroke="#FFFFFF"
                    strokeWidth="2.2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
                <span className="mitty-brand-word">Mitty</span>
              </div>
              <h1 className="projects-title">Projects</h1>
            </div>
            <div className="empty-actions">
              <button
                type="button"
                className="tb-btn tb-btn-ink tb-btn-lg"
                onClick={() => {
                  setProjectName("");
                  setModalOpen(true);
                }}
              >
                <Plus size={14} />
                <span>New Project</span>
              </button>
              <button
                type="button"
                className="tb-btn tb-btn-lg"
                onClick={onOpenFolder}
              >
                <FolderOpen size={14} />
                <span>Open Folder</span>
              </button>
            </div>
          </div>

          {recent.length === 0 ? (
            <div className="projects-empty-box">
              <p className="projects-quote">
                &ldquo;Beautiful things don&apos;t ask for attention.&rdquo;
              </p>
              <p className="projects-sub">
                Create a new film project or open an existing local folder to
                start organizing episodes, characters and locations.
              </p>
            </div>
          ) : (
            <div className="projects-grid">
              {recent.map((proj, idx) => (
                <div
                  key={proj.path}
                  className="project-card"
                  onClick={() => onOpenRecent(proj.path)}
                >
                  <div className="project-card-top">
                    <span className={`project-card-mark mark-tone-${idx % 4}`}>
                      {proj.name.slice(0, 1).toUpperCase()}
                    </span>
                    <button
                      type="button"
                      className="project-card-remove"
                      title="Remove from list"
                      onClick={(e) => {
                        e.stopPropagation();
                        onRemoveRecent(proj.path);
                      }}
                    >
                      <X size={13} />
                    </button>
                  </div>
                  <div className="project-card-name">{proj.name}</div>
                  <div className="project-card-path" title={proj.path}>
                    {proj.path}
                  </div>
                  <div className="project-card-open">
                    <span>Open workspace</span>
                    <ArrowUpRight size={13} />
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* M3 Expressive New Project Dialog */}
      {modalOpen && (
        <div
          className="modal-backdrop"
          onClick={() => setModalOpen(false)}
        >
          <form
            className="modal-card"
            onClick={(e) => e.stopPropagation()}
            onSubmit={handleSubmit}
          >
            <div className="modal-head">
              <h2 className="modal-title">New project</h2>
              <button
                type="button"
                className="term-icon-btn"
                onClick={() => setModalOpen(false)}
              >
                <X size={15} />
              </button>
            </div>

            <div className="modal-field">
              <label className="modal-label" htmlFor="mitty-proj-name">
                Project name
              </label>
              <input
                id="mitty-proj-name"
                autoFocus
                type="text"
                className="modal-input"
                placeholder="e.g. summer-film"
                value={projectName}
                onChange={(e) => setProjectName(e.target.value)}
              />
            </div>

            <div className="modal-field">
              <span className="modal-label">Location</span>
              <div className="modal-loc-row">
                <div className="modal-loc-path" title={location}>
                  <Folder size={13} className="modal-loc-icon" />
                  <span>{location || "Choose a folder…"}</span>
                </div>
                <button
                  type="button"
                  className="tb-btn"
                  onClick={handleChooseLocation}
                >
                  Change
                </button>
              </div>
              {projectName.trim() && location && (
                <div className="modal-preview" title={fullPath}>
                  Creates <code>{fullPath}</code>
                </div>
              )}
            </div>

            <div className="modal-footer">
              <button
                type="button"
                className="tb-btn"
                onClick={() => setModalOpen(false)}
              >
                Cancel
              </button>
              <button
                type="submit"
                className="tb-btn tb-btn-ink"
                disabled={!canCreate}
              >
                {creating ? "Creating…" : "Create"}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
