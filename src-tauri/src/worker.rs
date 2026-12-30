//! The project owns its writer lease, edit history, index and background work.
mod board;
pub(crate) mod pool;
mod processing;
mod relocate;
mod scan;
mod watch;

use crate::cut_history::CutHistory;
use crate::db::IndexDb;
use crate::manifest;
use crate::memory::current_process_rss_mb;
use crate::models::{PipelineStats, ProjectSnapshot, ProjectStructure};
use crate::watcher::ProjectWatcher;
use board::Board;
use processing::MediaJobs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter};

#[derive(Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct ProjectEvent<'a, T> {
    project_root: &'a Path,
    payload: T,
}

pub struct ProjectRuntime {
    jobs: MediaJobs,
    exports: AtomicUsize,
    pub root: PathBuf,
    // Stable cache namespace, separate from IDs saved in a project's cuts.
    pub(crate) project_key: String,
    pub db: IndexDb,
    board: Mutex<Board>,
    watcher: Mutex<Option<ProjectWatcher>>,
    documents: Mutex<CutHistory>,
    pub(crate) desktop_cut: crate::desktop::cut_sync::CutCache,
    #[cfg(any(target_os = "macos", test))]
    pub(crate) native_plans: crate::native_playback::Plans,
    app: Option<AppHandle>,
    lease: Mutex<Option<std::fs::File>>,
    cancelled: AtomicBool,
}

impl ProjectRuntime {
    /// Keep one editor per project. Other processes route commands to the owner.
    pub fn try_lease(root: &Path) -> Result<Option<std::fs::File>, String> {
        crate::project::check_private_dirs(root)?;
        manifest::ensure_project_dirs(root)?;
        let f = std::fs::OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(manifest::mitty_dir(root).join("editor.lock"))
            .map_err(|e| e.to_string())?;
        match f.try_lock() {
            Ok(()) => Ok(Some(f)),
            Err(std::fs::TryLockError::WouldBlock) => Ok(None),
            Err(std::fs::TryLockError::Error(e)) => Err(format!("project lock: {e}")),
        }
    }

    /// Only called with the project lease held and the previous runtime shut down.
    pub(crate) fn discard_index(root: &Path) {
        let path = manifest::index_db_path(root);
        let _ = std::fs::remove_file(&path);
        let _ = std::fs::remove_file(path.with_extension("db-wal"));
        let _ = std::fs::remove_file(path.with_extension("db-shm"));
    }

    pub fn open(
        root: PathBuf,
        app: Option<AppHandle>,
        lease: std::fs::File,
    ) -> Result<Arc<Self>, String> {
        let runtime = Arc::new(Self {
            board: Mutex::new(Board::open(&root)?),
            db: IndexDb::open(&manifest::index_db_path(&root))?,
            project_key: blake3::hash(root.to_string_lossy().as_bytes()).to_hex()[..16].to_owned(),
            root,
            app,
            documents: Mutex::new(CutHistory::default()),
            desktop_cut: Default::default(),
            #[cfg(any(target_os = "macos", test))]
            native_plans: Default::default(),
            jobs: MediaJobs::new(),
            exports: AtomicUsize::new(0),
            lease: Mutex::new(Some(lease)),
            watcher: Mutex::new(None),
            cancelled: AtomicBool::new(false),
        });

        if runtime.app.is_some() {
            runtime.watch()?;
        }
        Ok(runtime)
    }

    pub fn emit<T: serde::Serialize + Clone>(&self, name: &str, payload: T) {
        if let Some(app) = &self.app {
            if !self.cancelled.load(Ordering::Relaxed) {
                let _ = app.emit(
                    name,
                    ProjectEvent {
                        project_root: &self.root,
                        payload,
                    },
                );
            }
        }
    }

    pub fn shutdown(&self) {
        self.cancelled.store(true, Ordering::Relaxed);
        self.jobs.cancel();
        if let Some(app) = &self.app {
            #[cfg(target_os = "macos")]
            crate::native_playback::mac::shutdown_project(app, self);
            crate::bridge::unregister(app, &self.root);
        }
        if let Ok(mut g) = self.watcher.lock() {
            g.take();
        }
        // A CLI write that passed the cancellation check must finish before
        // another process can acquire the lease.
        let _guard = self.documents.lock();
        if let Ok(mut g) = self.lease.lock() {
            if let Some(lease) = g.take() {
                // A child between fork and exec can still hold a duplicate
                // descriptor. Closing our handle alone would leave it locked.
                if let Err(e) = lease.unlock() {
                    eprintln!("Mitty could not unlock the project on shutdown: {e}");
                }
            }
        }
    }

    pub(crate) fn active_exports(&self) -> usize {
        self.exports.load(Ordering::Relaxed)
    }

    // Both connected CLI and monitor exports belong to this runtime. A dropped
    // future must release its count just like a successful or failed render.
    pub(crate) fn start_export(&self) -> impl Drop + '_ {
        struct Export<'a>(&'a AtomicUsize);
        impl Drop for Export<'_> {
            fn drop(&mut self) {
                self.0.fetch_sub(1, Ordering::Relaxed);
            }
        }
        self.exports.fetch_add(1, Ordering::Relaxed);
        Export(&self.exports)
    }

    pub(crate) async fn export_cut(
        &self,
        state: &crate::cut_history::SharedCutState,
        path: &Path,
        overwrite: bool,
        mode: crate::media::SubtitleExport,
    ) -> Result<PathBuf, String> {
        let version = crate::media::SubtitleVersion::primary(mode);
        Ok(self
            .export_versions(state, path, overwrite, &[version])
            .await?
            .remove(0))
    }

    pub(crate) async fn export_versions(
        &self,
        state: &crate::cut_history::SharedCutState,
        path: &Path,
        overwrite: bool,
        versions: &[crate::media::SubtitleVersion],
    ) -> Result<Vec<PathBuf>, String> {
        let _export = self.start_export();
        crate::media::export_state(
            &self.root,
            state,
            path,
            overwrite,
            versions,
            &self.cancelled,
        )
        .await
    }

    pub fn stats(&self) -> PipelineStats {
        let (total, ready, thumb_ready, pending, errored) =
            self.db.counts().unwrap_or((0, 0, 0, 0, 0));
        PipelineStats {
            total,
            ready,
            thumb_ready,
            pending,
            errored,
            rss_mb: current_process_rss_mb(),
            project_root: Some(self.root.to_string_lossy().to_string()),
            watching: self.app.is_some() && !self.cancelled.load(Ordering::Relaxed),
        }
    }

    pub fn structure(&self) -> Result<ProjectStructure, String> {
        Ok(manifest::discover_structure(
            &self.root,
            &self.db.asset_paths()?,
        ))
    }

    pub fn snapshot(&self) -> Result<ProjectSnapshot, String> {
        let assets = self.db.list_assets(None, false)?;
        let rels: Vec<String> = assets.iter().map(|a| a.rel_path.clone()).collect();
        let structure = manifest::discover_structure(&self.root, &rels);
        Ok(ProjectSnapshot {
            project_root: self.root.to_string_lossy().to_string(),
            project_key: self.project_key.clone(),
            structure,
            assets,
            stats: self.stats(),
        })
    }

    pub fn edit_lock(&self) -> Result<std::sync::MutexGuard<'_, CutHistory>, String> {
        let guard = self.documents.lock().map_err(|e| e.to_string())?;
        if self.cancelled.load(Ordering::Relaxed) {
            return Err("busy: project closed".into());
        }
        self.refresh_board()?;
        Ok(guard)
    }
}
