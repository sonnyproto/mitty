use super::AppState;
use crate::cli;
use tauri::State;

#[tauri::command]
pub(crate) fn project_memory(
    project_root: String,
    request: cli::MemoryAction,
    state: State<'_, AppState>,
) -> Result<serde_json::Value, String> {
    let rt = state.active_at(&project_root)?;
    rt.memory(&request)
}

#[tauri::command]
pub(crate) fn get_act_draft(
    episode_id: String,
    implicit_root: bool,
    act: String,
    state: State<'_, AppState>,
) -> Result<String, String> {
    let Some(rt) = state.current_runtime() else {
        return Ok(String::new());
    };
    rt.draft(&episode_id, implicit_root, &act, None, None)
}

#[tauri::command]
pub(crate) fn save_act_draft(
    episode_id: String,
    implicit_root: bool,
    act: String,
    content: String,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let rt = state.active()?;
    rt.draft(&episode_id, implicit_root, &act, Some(&content), None)
        .map(|_| ())
}
