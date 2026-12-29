use super::{canonical_folder, AppState, Open};
use crate::{
    cut_history::OrderChange,
    location_tags,
    models::{EpisodeInfo, PipelineStats, ProjectSnapshot, ProjectStructure},
    trash,
};
use std::path::PathBuf;
use tauri::{AppHandle, Manager, State};

#[tauri::command]
pub(crate) fn get_default_location() -> String {
    #[cfg(windows)]
    {
        if let Ok(profile) = std::env::var("USERPROFILE") {
            let videos = PathBuf::from(&profile).join("Videos");
            if videos.is_dir() {
                return videos.to_string_lossy().to_string();
            }
            return profile;
        }
    }
    #[cfg(not(windows))]
    {
        if let Ok(home) = std::env::var("HOME") {
            let movies = PathBuf::from(&home).join("Movies");
            if movies.is_dir() {
                return movies.to_string_lossy().to_string();
            }
            return home;
        }
    }
    std::env::current_dir()
        .map(|p| p.to_string_lossy().to_string())
        .unwrap_or_default()
}

async fn open(request: Open, app: AppHandle) -> Result<ProjectSnapshot, String> {
    tauri::async_runtime::spawn_blocking(move || {
        app.state::<AppState>().open(request, Some(app.clone()))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(crate) async fn canonical_project_root(path: PathBuf) -> Result<PathBuf, String> {
    tauri::async_runtime::spawn_blocking(move || canonical_folder(&path))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(crate) async fn create_new_project(
    path: PathBuf,
    app: AppHandle,
) -> Result<ProjectSnapshot, String> {
    open(Open::Create(path), app).await
}

#[tauri::command]
pub(crate) async fn close_project(project_root: String, app: AppHandle) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || app.state::<AppState>().close(&project_root))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(crate) async fn open_project(path: PathBuf, app: AppHandle) -> Result<ProjectSnapshot, String> {
    open(Open::Folder(path), app).await
}

#[tauri::command]
pub(crate) async fn refresh_project(
    project_root: String,
    state: State<'_, AppState>,
) -> Result<ProjectSnapshot, String> {
    let rt = state.project(&project_root)?;
    tauri::async_runtime::spawn_blocking(move || rt.rescan(&project_root))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(crate) async fn trash_item(
    project_root: String,
    target: trash::Item,
    state: State<'_, AppState>,
    app: AppHandle,
) -> Result<Option<ProjectSnapshot>, String> {
    use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
    let rt = state.project(&project_root)?;
    tauri::async_runtime::spawn_blocking(move || {
        rt.trash(&project_root, &target, |message| {
            app.dialog()
                .message(message)
                .title("Move to Trash?")
                .kind(MessageDialogKind::Warning)
                .buttons(MessageDialogButtons::OkCancelCustom(
                    "Move to Trash".into(),
                    "Cancel".into(),
                ))
                .blocking_show()
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(crate) async fn rebuild_index(
    project_root: String,
    app: AppHandle,
) -> Result<ProjectSnapshot, String> {
    open(Open::RebuildIndex(project_root), app).await
}

#[tauri::command]
pub(crate) async fn get_stats(
    project_root: String,
    state: State<'_, AppState>,
) -> Result<PipelineStats, String> {
    let rt = state.project(&project_root)?;
    tauri::async_runtime::spawn_blocking(move || rt.stats())
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub(crate) async fn location_tags(
    project_root: String,
    change: Option<location_tags::Change>,
    state: State<'_, AppState>,
) -> Result<location_tags::LocationTags, String> {
    let rt = state.project(&project_root)?;
    tauri::async_runtime::spawn_blocking(move || rt.location_tags(change))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(crate) fn order_acts(
    project_root: String,
    episode: EpisodeInfo,
    change: OrderChange,
    state: State<'_, AppState>,
) -> Result<ProjectStructure, String> {
    state.project(&project_root)?.order_acts(&episode, change)
}

#[tauri::command]
pub(crate) fn create_bucket(
    project_root: String,
    kind: String,
    name: String,
    episode_id: Option<String>,
    implicit_root: Option<bool>,
    state: State<'_, AppState>,
) -> Result<ProjectStructure, String> {
    let rt = state.project(&project_root)?;
    let _guard = rt.edit_lock()?;
    let ep = rt.bucket_episode(&kind, episode_id.as_deref(), implicit_root)?;
    rt.create(&kind, &name, ep.as_ref())
}

#[tauri::command]
pub(crate) fn rename_bucket(
    project_root: String,
    kind: String,
    old_name: String,
    new_name: String,
    episode_id: Option<String>,
    implicit_root: Option<bool>,
    state: State<'_, AppState>,
) -> Result<ProjectSnapshot, String> {
    let rt = state.project(&project_root)?;
    let _guard = rt.edit_lock()?;
    let ep = rt.bucket_episode(&kind, episode_id.as_deref(), implicit_root)?;
    rt.rename(&kind, &old_name, &new_name, ep.as_ref())?;
    rt.snapshot()
}
