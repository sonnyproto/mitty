//! The same document and media operations are shared with the CLI.
use super::AppState;
use crate::{
    ideas::{IdeaBoard, IdeasView},
    models::Asset,
    worker::ProjectRuntime,
};
use std::{path::PathBuf, sync::Arc};
use tauri::State;

async fn run<T: Send + 'static>(
    state: State<'_, AppState>,
    root: String,
    task: impl FnOnce(Arc<ProjectRuntime>) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    let rt = state.active_at(&root)?;
    let worker = rt.clone();
    let result = tauri::async_runtime::spawn_blocking(move || task(worker))
        .await
        .map_err(|e| e.to_string())??;
    if !state.is_current(&rt) {
        return Err("active project changed".into());
    }
    Ok(result)
}

#[tauri::command]
pub(crate) async fn get_ideas(
    state: State<'_, AppState>,
    project_root: String,
) -> Result<IdeasView, String> {
    run(state, project_root, |rt| rt.ideas(None)).await
}

#[tauri::command]
pub(crate) async fn save_ideas(
    state: State<'_, AppState>,
    project_root: String,
    boards: Vec<IdeaBoard>,
    expected_revision: String,
) -> Result<IdeasView, String> {
    run(state, project_root, move |rt| {
        rt.ideas(Some((boards, Some(&expected_revision))))
    })
    .await
}

#[tauri::command]
pub(crate) async fn import_idea_files(
    state: State<'_, AppState>,
    project_root: String,
    paths: Vec<PathBuf>,
) -> Result<Vec<Asset>, String> {
    run(state, project_root, move |rt| rt.import_ideas(&paths)).await
}

#[tauri::command]
pub(crate) async fn paste_idea_image(
    state: State<'_, AppState>,
    project_root: String,
    bytes: Vec<u8>,
    extension: String,
) -> Result<Vec<Asset>, String> {
    run(state, project_root, move |rt| {
        rt.paste_idea_image(&bytes, &extension)
    })
    .await
}
