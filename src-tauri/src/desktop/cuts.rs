use super::AppState;
#[cfg(target_os = "macos")]
use crate::native_playback;
use crate::{
    cut_history::{CutState, Direction},
    edit, layers, media,
    models::{self, CutTimeline},
    sequence, subtitles,
    worker::ProjectRuntime,
};
use std::{collections::HashMap, path::PathBuf};
use tauri::State;

// Keep the monitor's derived data outside the editable cut, its revision and history.
#[derive(serde::Serialize)]
pub(crate) struct DesktopCutState {
    #[serde(flatten)]
    pub(crate) state: CutState,
    layers: layers::ShotLayers,
    playback: models::PlaybackPlan,
    #[cfg(target_os = "macos")]
    #[serde(flatten)]
    native: Option<native_playback::Registration>,
    pub(crate) subtitles: subtitles::SubtitleTrack,
    highlights: subtitles::HighlightMap,
}

impl DesktopCutState {
    pub(crate) fn new(rt: &ProjectRuntime, state: CutState) -> Self {
        let playback = state.cut.playback_plan();
        let subtitles = subtitles::effective_with_playback(&rt.root, &state.cut, Some(&playback));
        let highlights = subtitles::track_highlights(&subtitles);
        let layers = layers::for_monitor(&state.cut);
        Self {
            #[cfg(target_os = "macos")]
            native: rt.native_plans.register(rt, &state.cut, &playback, &layers),
            state,
            subtitles,
            highlights,
            layers,
            playback,
        }
    }
}

#[tauri::command]
pub(crate) fn get_cut(
    episode_id: String,
    implicit_root: bool,
    scope: Option<sequence::Scope>,
    act: Option<String>,
    state: State<'_, AppState>,
) -> Result<DesktopCutState, String> {
    let rt = state.active()?;
    let mut history = rt.edit_lock()?;
    let ep = rt.resolve_episode(Some(&episode_id), Some(implicit_root))?;
    rt.check_episode(&episode_id, implicit_root)?;
    let target = sequence::Target::new(&ep, scope, act.as_deref())?;
    let state = if target == sequence::Target::Episode {
        CutState {
            cut: target.read(&rt.root, &ep)?,
            can_undo: false,
            can_redo: false,
        }
    } else {
        history.read(&target.editable_path(&rt.root, &ep)?)?
    };
    Ok(DesktopCutState::new(&rt, state))
}

#[tauri::command]
pub(crate) fn step_cut_history(
    episode_id: String,
    scope: sequence::Scope,
    act: Option<String>,
    direction: Direction,
    state: State<'_, AppState>,
) -> Result<DesktopCutState, String> {
    let rt = state.active()?;
    let mut history = rt.edit_lock()?;
    let ep = rt.resolve_episode(Some(&episode_id), None)?;
    let target = sequence::Target::new(&ep, Some(scope), act.as_deref())?;
    let state = history.step(&rt.root, &target.editable_path(&rt.root, &ep)?, direction)?;
    Ok(DesktopCutState::new(&rt, state))
}

#[tauri::command]
pub(crate) fn save_cut(
    episode_id: String,
    implicit_root: bool,
    cut: CutTimeline,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let rt = state.active()?;
    let mut history = rt.edit_lock()?;
    let ep = rt.resolve_episode(Some(&episode_id), Some(implicit_root))?;
    let path = sequence::Target::Original.editable_path(&rt.root, &ep)?;
    edit::validate(&cut)?;
    history.edit(&path, |current| {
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
    episode_id: String,
    scope: sequence::Scope,
    act: Option<String>,
    edit: edit::Edit,
    state: State<'_, AppState>,
) -> Result<HashMap<String, u64>, String> {
    if !matches!(
        edit,
        edit::Edit::Trim {
            edge: edit::Edge::Right,
            ..
        }
    ) {
        return Err("expected a right trim".into());
    }
    let rt = state.active()?;
    let ep = rt.resolve_episode(Some(&episode_id), None)?;
    let target = sequence::Target::new(&ep, Some(scope), act.as_deref())?;
    let assets = rt.edit_assets(&ep, &target, &edit).await?;
    if !state.is_current(&rt) {
        return Err("active project changed".into());
    }
    Ok(assets
        .into_iter()
        .filter_map(|a| a.duration_ms.map(|ms| (a.id, ms)))
        .collect())
}

#[tauri::command]
pub(crate) async fn edit_cut(
    episode_id: String,
    scope: Option<sequence::Scope>,
    act: Option<String>,
    edit: edit::Edit,
    state: State<'_, AppState>,
) -> Result<DesktopCutState, String> {
    let rt = state.active()?;
    let ep = rt.resolve_episode(Some(&episode_id), None)?;
    let target = sequence::Target::new(&ep, scope, act.as_deref())?;
    let assets = rt.edit_assets(&ep, &target, &edit).await?;
    let state = rt.change_cut(&ep, &target, |cut| {
        if let edit::Edit::Split { at, .. } = &edit {
            if !edit::can_split(cut, *at) {
                return Ok(());
            }
        }
        edit::apply(cut, &edit, &assets)
    })?;
    Ok(DesktopCutState::new(&rt, state))
}

#[tauri::command]
pub(crate) async fn export_cut(
    episode_id: String,
    scope: Option<sequence::Scope>,
    act: Option<String>,
    implicit_root: bool,
    output_path: String,
    subtitles: Option<media::SubtitleExport>,
    state: State<'_, AppState>,
) -> Result<String, String> {
    let rt = state.active()?;
    rt.check_episode(&episode_id, implicit_root)?;
    let cut = {
        let _guard = rt.edit_lock()?;
        let ep = rt.resolve_episode(Some(&episode_id), Some(implicit_root))?;
        sequence::Target::new(&ep, scope, act.as_deref())?.read(&rt.root, &ep)?
    };
    let out = PathBuf::from(&output_path);
    media::export_master(&rt.root, &cut, &out, true, subtitles.unwrap_or_default()).await?;
    Ok(output_path)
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
