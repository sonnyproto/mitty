pub(crate) use super::cut_sync::DesktopCutState;
use super::AppState;
use crate::{
    cut_history::Direction,
    edit, media,
    models::{self, CutTimeline},
    sequence,
};
use std::{collections::HashMap, path::PathBuf};
use tauri::{ipc::Response, State};

#[tauri::command]
pub(crate) async fn get_cut(
    project_root: String,
    episode_id: String,
    implicit_root: bool,
    scope: Option<sequence::Scope>,
    act: Option<String>,
    base: Option<String>,
    state: State<'_, AppState>,
) -> Result<Response, String> {
    let rt = state.project(&project_root)?;
    let mut history = rt.edit_lock()?;
    let ep = rt.resolve_episode(Some(&episode_id), Some(implicit_root))?;
    rt.check_episode(&episode_id, implicit_root)?;
    let target = sequence::Target::new(&ep, scope, act.as_deref())?;
    let state = history.read_target(&rt.root, &ep, &target)?;
    rt.desktop_cut
        .reply(&rt, &ep, target, state, base.as_deref())
}

/// Read another clip for the source player. The open timeline keeps its own
/// snapshot, history and native plan.
#[tauri::command]
pub(crate) async fn preview_cut(
    project_root: String,
    episode_id: String,
    implicit_root: bool,
    act: String,
    state: State<'_, AppState>,
) -> Result<Response, String> {
    let rt = state.project(&project_root)?;
    let cut = {
        let mut history = rt.edit_lock()?;
        let ep = rt.resolve_episode(Some(&episode_id), Some(implicit_root))?;
        rt.check_episode(&episode_id, implicit_root)?;
        let target = sequence::Target::new(&ep, Some(sequence::Scope::Act), Some(&act))?;
        history.read_target(&rt.root, &ep, &target)?
    };
    serde_json::to_string(&DesktopCutState::preview(&rt, cut))
        .map(Response::new)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub(crate) async fn step_cut_history(
    project_root: String,
    episode_id: String,
    scope: sequence::Scope,
    act: Option<String>,
    direction: Direction,
    expect: Option<String>,
    base: Option<String>,
    state: State<'_, AppState>,
) -> Result<Response, String> {
    let rt = state.project(&project_root)?;
    let mut history = rt.edit_lock()?;
    let ep = rt.resolve_episode(Some(&episode_id), None)?;
    let target = sequence::Target::new(&ep, Some(scope), act.as_deref())?;
    let state = history.step_shared(
        &rt.root,
        &target.editable_path(&rt.root, &ep)?,
        direction,
        expect.as_deref(),
    )?;
    let state = history.present(&rt.root, target.source(&ep).as_deref(), state);
    rt.desktop_cut
        .reply(&rt, &ep, target, state, base.as_deref())
}

#[tauri::command]
pub(crate) fn save_cut(
    project_root: String,
    episode_id: String,
    implicit_root: bool,
    cut: CutTimeline,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let rt = state.project(&project_root)?;
    let mut history = rt.edit_lock()?;
    let ep = rt.resolve_episode(Some(&episode_id), Some(implicit_root))?;
    let path = sequence::Target::Original.editable_path(&rt.root, &ep)?;
    edit::validate(&cut)?;
    history.edit_shared(&path, None, |current| {
        let existing: std::collections::HashSet<_> = crate::cut_history::sources(current).collect();
        for rel in crate::cut_history::sources(&cut) {
            if !existing.contains(rel) {
                crate::ideas::require_production(rel)?;
                crate::project::check_source_episode(&ep, rel)?;
            }
        }
        *current = cut;
        Ok(())
    })?;
    Ok(())
}

#[derive(serde::Serialize)]
pub(crate) struct DragPreview {
    clips: Vec<models::TimelineClip>,
    envelopes: models::GainEnvelopes,
}

/// Only the linked candidates travel over IPC. Include empty curves so a
/// preview that trims away the last fade can override the saved envelope.
#[tauri::command]
pub(crate) fn preview_clip_drag(
    clips: Vec<models::TimelineClip>,
    durations_ms: HashMap<String, u64>,
    edit: edit::Edit,
) -> Result<DragPreview, String> {
    let clips = edit::preview_clip_drag(clips, durations_ms, edit)?;
    let envelopes = clips
        .iter()
        .map(|clip| (clip.id.clone(), clip.timing().gain_envelope()))
        .collect();
    Ok(DragPreview { clips, envelopes })
}

// One preflight for a right-edge gesture with unknown source lengths.
// Resolve against the open project's cut, using the same assets as commit.
#[tauri::command]
pub(crate) async fn resolve_trim_durations(
    project_root: String,
    episode_id: String,
    scope: sequence::Scope,
    act: Option<String>,
    edit: edit::Edit,
    state: State<'_, AppState>,
) -> Result<HashMap<String, u64>, String> {
    let rt = state.project(&project_root)?;
    if !matches!(
        edit,
        edit::Edit::Trim {
            edge: edit::Edge::Right,
            ..
        }
    ) {
        return Err("expected a right trim".into());
    }
    let ep = rt.resolve_episode(Some(&episode_id), None)?;
    let target = sequence::Target::new(&ep, Some(scope), act.as_deref())?;
    let assets = rt.edit_assets(&ep, &target, &edit).await?;
    if !state.is_open(&rt) {
        return Err("project session changed".into());
    }
    Ok(assets
        .into_iter()
        .filter_map(|a| a.duration_ms.map(|ms| (a.id, ms)))
        .collect())
}

#[tauri::command]
pub(crate) async fn edit_cut(
    project_root: String,
    episode_id: String,
    scope: Option<sequence::Scope>,
    act: Option<String>,
    edit: edit::Edit,
    expect: Option<String>,
    base: Option<String>,
    state: State<'_, AppState>,
) -> Result<Response, String> {
    let rt = state.project(&project_root)?;
    let ep = rt.resolve_episode(Some(&episode_id), None)?;
    let target = sequence::Target::new(&ep, scope, act.as_deref())?;
    let assets = rt.edit_assets(&ep, &target, &edit).await?;
    if !state.is_open(&rt) {
        return Err("project session changed".into());
    }
    let state = if let edit::Edit::Split { at, .. } = &edit {
        rt.change_cut_shared(&ep, &target, expect.as_deref(), |cut| {
            if !edit::can_split(cut, *at) {
                return Ok(());
            }
            rt.apply_cut_edit(&ep, &target, cut, &edit, &assets)
        })?
    } else {
        rt.edit_cut_shared(&ep, &target, &edit, &assets, expect.as_deref())?
    };
    rt.desktop_cut
        .reply(&rt, &ep, target, state, base.as_deref())
}

fn export_snapshot(
    rt: &crate::worker::ProjectRuntime,
    episode_id: &str,
    implicit_root: bool,
    scope: Option<sequence::Scope>,
    act: Option<&str>,
) -> Result<crate::cut_history::SharedCutState, String> {
    let mut history = rt.edit_lock()?;
    let ep = rt.resolve_episode(Some(episode_id), Some(implicit_root))?;
    rt.check_episode(episode_id, implicit_root)?;
    let target = sequence::Target::new(&ep, scope, act)?;
    history.read_target(&rt.root, &ep, &target)
}

#[tauri::command]
pub(crate) async fn export_cut(
    project_root: String,
    episode_id: String,
    scope: Option<sequence::Scope>,
    act: Option<String>,
    implicit_root: bool,
    output_path: String,
    subtitles: Option<media::SubtitleExport>,
    state: State<'_, AppState>,
) -> Result<String, String> {
    let rt = state.project(&project_root)?;
    let cut = export_snapshot(&rt, &episode_id, implicit_root, scope, act.as_deref())?;
    let out = PathBuf::from(&output_path);
    let mode = subtitles.unwrap_or_default();
    rt.export_cut(&cut, &out, true, mode).await?;
    Ok(output_path)
}

#[tauri::command]
pub(crate) async fn export_subtitle_versions(
    project_root: String,
    episode_id: String,
    scope: Option<sequence::Scope>,
    act: Option<String>,
    implicit_root: bool,
    output_path: String,
    versions: Vec<media::SubtitleVersion>,
    state: State<'_, AppState>,
) -> Result<Vec<String>, String> {
    let rt = state.project(&project_root)?;
    let cut = export_snapshot(&rt, &episode_id, implicit_root, scope, act.as_deref())?;
    let paths = rt
        .export_versions(&cut, &PathBuf::from(output_path), true, &versions)
        .await?;
    Ok(paths
        .into_iter()
        .map(|path| path.to_string_lossy().into_owned())
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn preview_curves_follow_trims_and_stay_out_of_authored_clips() {
        let mut cut: CutTimeline = serde_json::from_value(json!({"clips":[
          {"id":"picture","track":"v1","linkId":"pair","assetId":"take","assetRelPath":"take.mov",
           "startSec":2.,"durationSec":5.,"inSec":0.,"fadeInSec":3.,"fadeOutSec":2.},
          {"id":"voice","track":"a1","linkId":"pair","assetId":"take","assetRelPath":"take.mov",
           "startSec":2.,"durationSec":5.,"inSec":0.,"fadeOutSec":2.},
          {"id":"bed","track":"a2","linkId":"pair","assetId":"take","assetRelPath":"take.mov",
           "startSec":2.,"durationSec":5.,"inSec":0.}
        ]}))
        .unwrap();
        let trim = edit::Edit::Trim {
            clip: "picture".into(),
            edge: edit::Edge::Right,
            delta: -3.,
            solo: false,
        };
        let preview =
            preview_clip_drag(cut.clips.clone(), Default::default(), trim.clone()).unwrap();
        edit::apply(&mut cut, &trim, &[]).unwrap();
        let plan = cut.playback_plan();
        assert_eq!(preview.envelopes["picture"], [(0., 0.), (2., 1.)]);
        assert_eq!(preview.envelopes["voice"], [(0., 1.), (2., 0.)]);
        assert!(preview.envelopes["bed"].is_empty());
        assert!(!plan.envelopes.contains_key("bed"));
        assert_eq!(plan.envelopes["picture"], preview.envelopes["picture"]);
        assert_eq!(plan.envelopes["voice"], preview.envelopes["voice"]);
        assert_eq!(json!(preview.clips), json!(cut.clips));
        assert!(!json!(cut).to_string().contains("envelopes"));
    }
}
