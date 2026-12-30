//! The clip outline and whole-clip grouping used by the sidebar.
use super::AppState;
use crate::{
    clips::{Outline, Placement, Ungrouped},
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
pub(crate) struct Moved {
    group: Option<String>,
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
#[allow(clippy::too_many_arguments)]
pub(crate) async fn move_clip(
    project_root: String,
    episode: EpisodeInfo,
    name: String,
    parent: Option<String>,
    target: String,
    target_parent: Option<String>,
    placement: Placement,
    state: State<'_, AppState>,
) -> Result<Moved, String> {
    let rt = state.project(&project_root)?;
    let group = rt.move_clip(
        &episode,
        &name,
        parent.as_deref(),
        &target,
        target_parent.as_deref(),
        placement,
    )?;
    Ok(Moved {
        group,
        structure: rt.structure()?,
    })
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
