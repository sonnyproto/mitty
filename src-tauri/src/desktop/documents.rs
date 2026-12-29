use super::AppState;
use crate::cli;
use crate::storyboard::{Frame, StoryboardShot, StoryboardView};
use tauri::State;

#[tauri::command]
pub(crate) fn project_memory(
    project_root: String,
    request: cli::MemoryAction,
    state: State<'_, AppState>,
) -> Result<serde_json::Value, String> {
    let rt = state.project(&project_root)?;
    rt.memory(&request)
}

#[tauri::command]
pub(crate) fn get_act_draft(
    project_root: String,
    episode_id: String,
    implicit_root: bool,
    act: String,
    state: State<'_, AppState>,
) -> Result<String, String> {
    let rt = state.project(&project_root)?;
    rt.draft(&episode_id, implicit_root, &act, None, None)
}

#[tauri::command]
pub(crate) fn save_act_draft(
    project_root: String,
    episode_id: String,
    implicit_root: bool,
    act: String,
    content: String,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let rt = state.project(&project_root)?;
    rt.draft(&episode_id, implicit_root, &act, Some(&content), None)
        .map(|_| ())
}

#[tauri::command]
pub(crate) fn get_storyboard(
    project_root: String,
    episode_id: String,
    act_id: String,
    state: State<'_, AppState>,
) -> Result<StoryboardView, String> {
    state
        .project(&project_root)?
        .storyboard(Some(&episode_id), Some(&act_id), None)
}

#[tauri::command]
pub(crate) fn save_storyboard(
    project_root: String,
    episode_id: String,
    act_id: String,
    revision: String,
    shots: Vec<StoryboardShot>,
    history_restore: Option<bool>,
    state: State<'_, AppState>,
) -> Result<StoryboardView, String> {
    state.project(&project_root)?.edit_storyboard(
        Some(&episode_id),
        Some(&act_id),
        Some((shots, Some(&revision))),
        history_restore.unwrap_or(false),
    )
}

#[tauri::command]
pub(crate) async fn prepare_storyboard_reference(
    project_root: String,
    episode_id: String,
    act_id: String,
    shot_id: String,
    frame: Frame,
    revision: String,
    state: State<'_, AppState>,
) -> Result<std::path::PathBuf, String> {
    let rt = state.project(&project_root)?;
    let worker = rt.clone();
    let path = tauri::async_runtime::spawn_blocking(move || {
        worker.prepare_storyboard_reference(
            Some(&episode_id),
            Some(&act_id),
            &shot_id,
            frame,
            Some(&revision),
        )
    })
    .await
    .map_err(|e| e.to_string())??;
    if !state.is_open(&rt) {
        return Err("project session changed".into());
    }
    crate::notes::reveal_in_file_manager(&path)?;
    Ok(path)
}
