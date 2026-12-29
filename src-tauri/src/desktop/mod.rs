//! Desktop session and command adapters. The CLI bridge shares the same active runtime.
pub(crate) mod asset_files;
pub(crate) mod assets;
pub(crate) mod clips;
pub(crate) mod cut_sync;
pub(crate) mod cuts;
pub(crate) mod documents;
pub(crate) mod ideas;
pub(crate) mod projects;
pub(crate) mod protocol;
pub(crate) mod terminal;

use crate::{bridge, models::ProjectSnapshot, worker::ProjectRuntime};
use std::{
    path::PathBuf,
    sync::{Arc, Mutex},
};
use tauri::AppHandle;

#[derive(Default)]
pub(crate) struct AppState {
    // Serialize transitions without blocking readers during the initial scan.
    transition: Mutex<()>,
    runtime: Mutex<Option<Arc<ProjectRuntime>>>,
    shells: terminal::Shells,
}

enum Open {
    Folder(PathBuf),
    RebuildIndex,
}

impl AppState {
    pub(crate) fn current_runtime(&self) -> Option<Arc<ProjectRuntime>> {
        self.runtime.lock().ok()?.clone()
    }

    fn active(&self) -> Result<Arc<ProjectRuntime>, String> {
        self.current_runtime()
            .ok_or_else(|| "no active project".into())
    }

    fn active_at(&self, root: &str) -> Result<Arc<ProjectRuntime>, String> {
        let rt = self.active()?;
        rt.require_root(root.as_ref())?;
        Ok(rt)
    }

    // A close followed by reopening the same folder still invalidates a reply.
    pub(crate) fn is_current(&self, rt: &Arc<ProjectRuntime>) -> bool {
        self.current_runtime()
            .is_some_and(|current| Arc::ptr_eq(&current, rt))
    }

    fn stop(&self, close_shells: bool) -> Result<Option<PathBuf>, String> {
        let mut current = self.runtime.lock().map_err(|e| e.to_string())?;
        if close_shells {
            self.shells.close_all();
        }
        Ok(current.take().map(|rt| {
            rt.shutdown();
            rt.root.clone()
        }))
    }

    pub(crate) fn close(&self) -> Result<(), String> {
        let _transition = self.transition.lock().map_err(|e| e.to_string())?;
        self.stop(true)?;
        Ok(())
    }

    fn open(&self, request: Open, app: AppHandle) -> Result<ProjectSnapshot, String> {
        let _transition = self.transition.lock().map_err(|e| e.to_string())?;
        let root = match &request {
            Open::Folder(path) => {
                if !path.is_dir() {
                    return Err(format!("directory does not exist: {}", path.display()));
                }
                self.stop(true)?;
                path.clone()
            }
            Open::RebuildIndex => self.stop(false)?.ok_or("no active project")?,
        };
        // Acquire ownership before removing any cached index files.
        let lease =
            ProjectRuntime::try_lease(&root)?.ok_or("project is already open in another editor")?;
        if matches!(request, Open::RebuildIndex) {
            ProjectRuntime::discard_index(&root);
        }
        let rt = ProjectRuntime::open(root, Some(app.clone()), lease)?;
        let snapshot = rt.snapshot().inspect_err(|_| rt.shutdown())?;
        let mut current = self.runtime.lock().map_err(|e| e.to_string())?;
        bridge::register(&app, &rt.root);
        *current = Some(rt);
        Ok(snapshot)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reopening_the_same_folder_invalidates_in_flight_commands() {
        let dir = tempfile::tempdir().unwrap();
        let state = AppState::default();
        let open = || {
            let root = dir.path();
            let lease = ProjectRuntime::try_lease(root).unwrap().unwrap();
            let rt = ProjectRuntime::open(root.to_owned(), None, lease).unwrap();
            *state.runtime.lock().unwrap() = Some(rt);
            state.active_at(root.to_str().unwrap()).unwrap()
        };
        assert!(state.active().is_err());
        let first = open();
        assert!(state.is_current(&first));
        assert!(state.active_at("another-project").is_err());
        state.close().unwrap();
        assert!(first.edit_lock().is_err());
        let next = open();
        assert!(!state.is_current(&first));
        assert!(state.is_current(&next));
        assert!(next.edit_lock().is_ok());
    }
}
