import { FolderOpen, Plus, X, ArrowUpRight } from "lucide-react";

export interface RecentProject {
  name: string;
  path: string;
  lastOpened: number;
}

interface ProjectsHomeProps {
  recent: RecentProject[];
  errorBanner: string | null;
  onDismissError: () => void;
  onNewProject: () => void;
  onOpenFolder: () => void;
  onOpenRecent: (path: string) => void;
  onRemoveRecent: (path: string) => void;
}

export function ProjectsHome({
  recent,
  errorBanner,
  onDismissError,
  onNewProject,
  onOpenFolder,
  onOpenRecent,
  onRemoveRecent,
}: ProjectsHomeProps) {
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
              <div className="empty-kicker">MITTY · NEGATIVE ASSETS</div>
              <h1 className="projects-title">Projects</h1>
            </div>
            <div className="empty-actions">
              <button
                type="button"
                className="tb-btn tb-btn-ink tb-btn-lg"
                onClick={onNewProject}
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
                start organizing characters, environments, acts, and cuts.
              </p>
            </div>
          ) : (
            <div className="projects-grid">
              {recent.map((proj) => (
                <div
                  key={proj.path}
                  className="project-card"
                  onClick={() => onOpenRecent(proj.path)}
                >
                  <div className="project-card-top">
                    <span className="project-card-mark" />
                    <button
                      type="button"
                      className="project-card-remove"
                      title="Remove from list"
                      onClick={(e) => {
                        e.stopPropagation();
                        onRemoveRecent(proj.path);
                      }}
                    >
                      <X size={12} />
                    </button>
                  </div>
                  <div className="project-card-name">{proj.name}</div>
                  <div className="project-card-path" title={proj.path}>
                    {proj.path}
                  </div>
                  <div className="project-card-open">
                    <span>Open</span>
                    <ArrowUpRight size={12} />
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
