use super::AppState;
use crate::{
    edit, manifest, media,
    models::{self, Asset, ProjectSnapshot},
    project,
};
use std::path::PathBuf;
use tauri::State;

#[tauri::command]
pub(crate) fn update_asset_position(
    id: String,
    x: f64,
    y: f64,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let rt = state.active()?;
    let _guard = rt.edit_lock()?;
    rt.update_position(&id, x, y)
}

#[tauri::command]
pub(crate) fn toggle_asset_pick(
    id: String,
    picked: bool,
    state: State<'_, AppState>,
) -> Result<Asset, String> {
    let rt = state.active()?;
    let _guard = rt.edit_lock()?;
    rt.update_editorial(&id, Some(picked), None)
}

#[tauri::command]
pub(crate) fn set_reference_rejected(
    id: String,
    rejected: bool,
    state: State<'_, AppState>,
) -> Result<Asset, String> {
    let rt = state.active()?;
    let _guard = rt.edit_lock()?;
    rt.set_reference_rejected(&id, rejected)
}

#[tauri::command]
pub(crate) async fn layer_image(
    rel_path: String,
    state: State<'_, AppState>,
) -> Result<String, String> {
    let rt = state.active()?;
    let source = project::inside(&rt.root, &rel_path)?;
    let asset = rt
        .db
        .get_by_rel_path(&rel_path)?
        .ok_or("layer image not found")?;
    if asset.media_kind != models::MediaKind::Image {
        return Err("expected an image layer".into());
    }
    let name = format!(
        "{}_{}_layer.png",
        models::asset_id_for_rel_path(&rel_path),
        asset.mtime_ms
    );
    media::layer_image(&source, &manifest::thumbs_dir(&rt.root).join(&name)).await?;
    Ok(name)
}

#[tauri::command]
pub(crate) fn save_asset_srt(
    id: String,
    srt_content: String,
    auto: Option<bool>,
    state: State<'_, AppState>,
) -> Result<Asset, String> {
    let rt = state.active()?;
    let _guard = rt.edit_lock()?;
    let content = if auto.unwrap_or(false) {
        let assets = rt.db.list_assets(None, false)?;
        edit::auto_srt(&srt_content, project::find_asset(&assets, &id)?.duration_ms)
    } else {
        srt_content
    };
    rt.save_asset_srt(&id, &content)
}

#[tauri::command]
pub(crate) fn archive_asset_to_act(
    id: String,
    episode_id: String,
    implicit_root: bool,
    act: String,
    state: State<'_, AppState>,
) -> Result<ProjectSnapshot, String> {
    let rt = state.active()?;
    let _guard = rt.edit_lock()?;
    rt.archive_to_act(&id, &episode_id, implicit_root, &act)?;
    rt.snapshot()
}

#[tauri::command]
pub(crate) fn import_media_files(
    target_rel_dir: String,
    source_paths: Vec<String>,
    state: State<'_, AppState>,
) -> Result<usize, String> {
    let rt = state.active()?;
    let _guard = rt.edit_lock()?;
    project::import(
        &rt.root,
        &target_rel_dir,
        &source_paths
            .into_iter()
            .map(PathBuf::from)
            .collect::<Vec<_>>(),
    )
    .map(|v| v.len())
}
