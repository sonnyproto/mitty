//! Desktop project sessions. Only the UI decides which workspace is visible.
pub(crate) mod asset_files;
pub(crate) mod assets;
pub(crate) mod captions;
pub(crate) mod clips;
pub(crate) mod cut_sync;
pub(crate) mod cuts;
pub(crate) mod documents;
pub(crate) mod ideas;
#[cfg(target_os = "macos")]
pub(crate) mod menu;
pub(crate) mod projects;
pub(crate) mod protocol;
pub(crate) mod terminal;

use crate::{bridge, cli, models::ProjectSnapshot, project, worker::ProjectRuntime};
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{Arc, Mutex, MutexGuard},
};
use tauri::AppHandle;

struct OpenProject {
    runtime: Arc<ProjectRuntime>,
    shells: terminal::Shells,
}

#[derive(Default)]
pub(crate) struct AppState {
    // Serialize lifecycle changes without holding the lookup lock during I/O.
    transition: Mutex<()>,
    projects: Mutex<HashMap<PathBuf, OpenProject>>,
}

enum Open {
    Folder(PathBuf),
    Create(PathBuf),
    RebuildIndex(String),
}

fn canonical_folder(path: &Path) -> Result<PathBuf, String> {
    if !path.is_dir() {
        return Err(format!("directory does not exist: {}", path.display()));
    }
    cli::canonical(path)
}

impl AppState {
    fn projects(&self) -> Result<MutexGuard<'_, HashMap<PathBuf, OpenProject>>, String> {
        self.projects.lock().map_err(|e| e.to_string())
    }

    pub(crate) fn has_projects(&self) -> bool {
        self.projects()
            .map_or(true, |projects| !projects.is_empty())
    }

    pub(crate) fn project(&self, root: &str) -> Result<Arc<ProjectRuntime>, String> {
        self.projects()?
            .get(Path::new(root))
            .map(|project| project.runtime.clone())
            .ok_or_else(|| "project is not open".into())
    }

    fn media_project(&self, key: &str) -> Option<Arc<ProjectRuntime>> {
        self.projects()
            .ok()?
            .values()
            .find(|project| project.runtime.project_key == key)
            .map(|project| project.runtime.clone())
    }

    // Closing and reopening the same folder must invalidate outstanding replies.
    pub(crate) fn is_open(&self, rt: &Arc<ProjectRuntime>) -> bool {
        self.projects().is_ok_and(|projects| {
            projects
                .get(&rt.root)
                .is_some_and(|project| Arc::ptr_eq(&project.runtime, rt))
        })
    }

    fn remove(&self, root: &str) -> Result<OpenProject, String> {
        self.projects()?
            .remove(Path::new(root))
            .ok_or_else(|| "project is not open".into())
    }

    fn close(&self, root: &str) -> Result<(), String> {
        let project = {
            let _transition = self.transition.lock().map_err(|e| e.to_string())?;
            let project = self.remove(root)?;
            project.runtime.shutdown();
            project
        };
        // Dropping shells can wait for children. Neither lock is held here.
        drop(project);
        Ok(())
    }

    pub(crate) fn close_all(&self) -> Result<(), String> {
        let _transition = self.transition.lock().map_err(|e| e.to_string())?;
        let projects = std::mem::take(&mut *self.projects()?);
        for project in projects.values() {
            project.runtime.shutdown();
        }
        drop(_transition);
        drop(projects);
        Ok(())
    }

    fn open(&self, request: Open, app: Option<AppHandle>) -> Result<ProjectSnapshot, String> {
        let transition = self.transition.lock().map_err(|e| e.to_string())?;
        let (root, shells) = match &request {
            Open::Folder(path) | Open::Create(path) => {
                if matches!(request, Open::Create(_)) {
                    std::fs::create_dir_all(path).map_err(|e| e.to_string())?;
                }
                let root = canonical_folder(path)?;
                // Normal tab selection never calls open. A repeated open after
                // a WebView reload needs new channels, but keeps the edit history.
                let existing = self
                    .projects()?
                    .get_mut(&root)
                    .map(|project| (project.runtime.clone(), std::mem::take(&mut project.shells)));
                if let Some((rt, old_shells)) = existing {
                    let snapshot = rt.snapshot();
                    drop(transition);
                    drop(old_shells);
                    return snapshot;
                }
                (root, terminal::Shells::default())
            }
            Open::RebuildIndex(expected) => {
                let project = self.remove(expected)?;
                let root = project.runtime.root.clone();
                project.runtime.shutdown();
                (root, project.shells)
            }
        };
        let lease =
            ProjectRuntime::try_lease(&root)?.ok_or("project is already open in another editor")?;
        match request {
            Open::Create(_) => project::init(&root)?,
            Open::RebuildIndex(_) => ProjectRuntime::discard_index(&root),
            Open::Folder(_) => (),
        }
        let runtime = ProjectRuntime::open(root.clone(), app.clone(), lease)?;
        let snapshot = runtime.snapshot().inspect_err(|_| runtime.shutdown())?;
        self.projects()?
            .insert(root.clone(), OpenProject { runtime, shells });
        if let Some(app) = app {
            bridge::register(&app, &root);
        }
        Ok(snapshot)
    }
}

#[cfg(test)]
mod tests;
