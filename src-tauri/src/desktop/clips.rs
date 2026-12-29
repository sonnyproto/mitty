//! The clip outline and whole-clip grouping used by the sidebar.
use super::AppState;
use crate::{
    clips::{Outline, Ungrouped},
    models::{EpisodeInfo, ProjectStructure},
};
use serde::Serialize;
use tauri::State;

#[derive(Serialize)]
pub(crate) struct Grouped {
    clip: String,
    structure: ProjectStructure,
}

#[derive(Serialize)]
pub(crate) struct Released {
    #[serde(flatten)]
    result: Ungrouped,
    structure: ProjectStructure,
}

#[tauri::command]
pub(crate) async fn clip_outline(
    project_root: String,
    episode: EpisodeInfo,
    state: State<'_, AppState>,
) -> Result<Outline, String> {
    state.project(&project_root)?.clip_outline(&episode)
}

#[tauri::command]
pub(crate) async fn set_clip_archived(
    project_root: String,
    episode: EpisodeInfo,
    name: String,
    archived: bool,
    state: State<'_, AppState>,
) -> Result<(), String> {
    state
        .project(&project_root)?
        .set_clip_archived(&episode, &name, archived)
}

#[tauri::command]
pub(crate) async fn group_clips(
    project_root: String,
    episode: EpisodeInfo,
    names: Vec<String>,
    state: State<'_, AppState>,
) -> Result<Grouped, String> {
    let rt = state.project(&project_root)?;
    let clip = rt.group_clips(&episode, &names, None)?;
    Ok(Grouped {
        clip,
        structure: rt.structure()?,
    })
}

#[tauri::command]
pub(crate) async fn ungroup_clip(
    project_root: String,
    episode: EpisodeInfo,
    name: String,
    state: State<'_, AppState>,
) -> Result<Released, String> {
    let rt = state.project(&project_root)?;
    let result = rt.ungroup_clip(&episode, &name)?;
    Ok(Released {
        result,
        structure: rt.structure()?,
    })
}
