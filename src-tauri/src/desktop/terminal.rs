use super::AppState;
use crate::pty::PtySession;
use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{Arc, Mutex},
};
use tauri::State;

#[derive(Default)]
pub(super) struct Shells {
    sessions: Mutex<HashMap<String, Arc<PtySession>>>,
}

impl Shells {
    fn shell(&self, id: &str) -> Result<Arc<PtySession>, String> {
        self.sessions
            .lock()
            .map_err(|e| e.to_string())?
            .get(id)
            .cloned()
            .ok_or_else(|| "terminal is not running".into())
    }

    pub(super) fn close_all(&self) {
        // Terminate outside the registry lock. Closing a shell can wait for a child.
        let sessions = self
            .sessions
            .lock()
            .map(|mut shells| std::mem::take(&mut *shells));
        drop(sessions);
    }

    fn register(&self, session: Arc<PtySession>) -> Result<String, String> {
        let id = uuid::Uuid::new_v4().to_string();
        self.sessions
            .lock()
            .map_err(|e| e.to_string())?
            .insert(id.clone(), session);
        Ok(id)
    }

    fn close(&self, id: &str) -> Result<(), String> {
        let session = self.sessions.lock().map_err(|e| e.to_string())?.remove(id);
        drop(session);
        Ok(())
    }
}

#[tauri::command]
pub(crate) async fn pty_spawn(
    project_root: PathBuf,
    cols: u16,
    rows: u16,
    output: tauri::ipc::Channel<tauri::ipc::Response>,
    state: State<'_, AppState>,
) -> Result<String, String> {
    // Hold the project lock through registration so closing a project cannot
    // strand a just-created shell or start it in the next project's directory.
    let runtime = state.runtime.lock().map_err(|e| e.to_string())?;
    let rt = runtime.as_ref().ok_or("open a project folder first")?;
    rt.require_root(&project_root)?;
    let session = PtySession::spawn(rt.root.clone(), cols, rows, output)?;
    state.shells.register(session)
}

#[tauri::command]
pub(crate) fn pty_write(
    session_id: String,
    data: String,
    state: State<'_, AppState>,
) -> Result<(), String> {
    state.shells.shell(&session_id)?.write(&data)
}

#[tauri::command]
pub(crate) fn pty_resize(
    session_id: String,
    cols: u16,
    rows: u16,
    state: State<'_, AppState>,
) -> Result<(), String> {
    state.shells.shell(&session_id)?.resize(cols, rows)
}

#[tauri::command]
pub(crate) async fn pty_kill(session_id: String, state: State<'_, AppState>) -> Result<(), String> {
    state.shells.close(&session_id)
}
