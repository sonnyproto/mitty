use super::{AppState, Open};
use crate::{
    cut_history::OrderChange,
    location_tags,
    memory::current_process_rss_mb,
    models::{EpisodeInfo, PipelineStats, ProjectSnapshot, ProjectStructure},
    project, trash,
};
use std::path::PathBuf;
use tauri::{AppHandle, State};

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

#[tauri::command]
pub(crate) fn create_new_project(
    path: String,
    state: State<'_, AppState>,
    app: AppHandle,
) -> Result<ProjectSnapshot, String> {
    project::init(std::path::Path::new(&path))?;
    open_project(path, state, app)
}

#[tauri::command]
pub(crate) fn close_project(state: State<'_, AppState>) {
    let _ = state.close();
}

#[tauri::command]
pub(crate) fn open_project(
    path: String,
    state: State<'_, AppState>,
    app: AppHandle,
) -> Result<ProjectSnapshot, String> {
    state.open(Open::Folder(path.into()), app)
}

#[tauri::command]
pub(crate) async fn refresh_project(
    project_root: String,
    state: State<'_, AppState>,
) -> Result<ProjectSnapshot, String> {
    let rt = state.active()?;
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
    let rt = state.active()?;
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
pub(crate) fn rebuild_index(
    state: State<'_, AppState>,
    app: AppHandle,
) -> Result<ProjectSnapshot, String> {
    state.open(Open::RebuildIndex, app)
}

#[tauri::command]
pub(crate) fn get_stats(state: State<'_, AppState>) -> PipelineStats {
    if let Some(rt) = state.current_runtime() {
        rt.stats()
    } else {
        PipelineStats {
            total: 0,
            ready: 0,
            thumb_ready: 0,
            pending: 0,
            errored: 0,
            rss_mb: current_process_rss_mb(),
            project_root: None,
            watching: false,
        }
    }
}

#[tauri::command]
pub(crate) async fn location_tags(
    project_root: String,
    change: Option<location_tags::Change>,
    state: State<'_, AppState>,
) -> Result<location_tags::LocationTags, String> {
    let rt = state.active_at(&project_root)?;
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
    state.active_at(&project_root)?.order_acts(&episode, change)
}

#[tauri::command]
pub(crate) fn create_bucket(
    kind: String,
    name: String,
    episode_id: Option<String>,
    implicit_root: Option<bool>,
    state: State<'_, AppState>,
) -> Result<ProjectStructure, String> {
    let rt = state.active()?;
    let _guard = rt.edit_lock()?;
    let ep = rt.bucket_episode(&kind, episode_id.as_deref(), implicit_root)?;
    rt.create(&kind, &name, ep.as_ref())
}

#[tauri::command]
pub(crate) fn rename_bucket(
    kind: String,
    old_name: String,
    new_name: String,
    episode_id: Option<String>,
    implicit_root: Option<bool>,
    state: State<'_, AppState>,
) -> Result<ProjectSnapshot, String> {
    let rt = state.active()?;
    let _guard = rt.edit_lock()?;
    let ep = rt.bucket_episode(&kind, episode_id.as_deref(), implicit_root)?;
    rt.rename(&kind, &old_name, &new_name, ep.as_ref())?;
    rt.snapshot()
}
