//! A single monitor snapshot per open project. The authored revision protects
//! writes. The separate snapshot token also covers history, sidecars and the
//! opaque native registration, none of which belongs in a cut file.
use crate::{
    cut_history::SharedCutState,
    layers,
    models::{CutTimeline, EpisodeInfo, PlaybackPlan, TimelineClip},
    sequence::Target,
    subtitles::{self, SubtitleCue},
    worker::ProjectRuntime,
};
use mitty_timeline::playback::{GainEnvelope, Span};
use serde::Serialize;
use std::{collections::BTreeMap, path::Path, sync::Mutex};
use tauri::ipc::Response;
use uuid::Uuid;

#[derive(Default)]
pub(crate) struct CutCache(Mutex<Option<Monitor>>);

struct Monitor {
    episode: String,
    implicit: bool,
    target: Target,
    sources_changed: bool,
    sidecars_changed: bool,
    view: DesktopCutState,
}

#[derive(Serialize)]
pub(crate) struct DesktopCutState {
    snapshot: String,
    #[serde(flatten)]
    pub(crate) state: SharedCutState,
    layers: layers::ShotLayers,
    playback: PlaybackPlan,
    #[cfg(target_os = "macos")]
    #[serde(flatten)]
    native: Option<crate::native_playback::Registration>,
    pub(crate) subtitles: std::sync::Arc<subtitles::SubtitleTrack>,
    highlights: subtitles::HighlightMap,
    #[serde(skip_serializing_if = "Option::is_none")]
    program: Option<ProgramView>,
}

/// What the monitor plays while this timeline contains other clips. The
/// authored blocks and their spans above still drive the timeline itself.
#[derive(Serialize)]
struct ProgramView {
    clips: Vec<TimelineClip>,
    playback: PlaybackPlan,
    problems: Vec<String>,
}

// A splice uses coordinates in the previous array, never in a partially
// applied result. Moving across many clips transmits the two ends only.
type Splice<T> = (usize, usize, Vec<T>);

fn splices<T: PartialEq + Clone>(
    old: &[T],
    new: &[T],
    start: impl Fn(&T) -> f64,
) -> Vec<Splice<T>> {
    let (mut i, mut j) = (0, 0);
    let mut result = vec![];
    while i < old.len() || j < new.len() {
        if old.get(i) == new.get(j) {
            i += 1;
            j += 1;
            continue;
        }
        let (from, first) = (i, j);
        while old.get(i) != new.get(j) {
            match (old.get(i), new.get(j)) {
                (Some(a), Some(b)) if start(a) < start(b) => i += 1,
                (Some(a), Some(b)) if start(a) > start(b) => j += 1,
                (Some(_), Some(_)) => {
                    i += 1;
                    j += 1;
                }
                (Some(_), None) => i = old.len(),
                (None, Some(_)) => j = new.len(),
                (None, None) => break,
            }
        }
        result.push((from, i - from, new[first..j].to_vec()));
    }
    result
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Patch<'a> {
    base: &'a str,
    snapshot: &'a str,
    revision: &'a str,
    can_undo: bool,
    can_redo: bool,
    #[cfg(target_os = "macos")]
    #[serde(flatten)]
    native: Option<&'a crate::native_playback::Registration>,
    clip_count: usize,
    clips: Vec<(usize, &'a TimelineClip)>,
    duration_sec: f64,
    spans: BTreeMap<&'static str, Vec<Splice<Span>>>,
    envelopes: Vec<(&'a str, Option<&'a GainEnvelope>)>,
    cues: Vec<Splice<SubtitleCue>>,
}

// Only patch snapshots whose indices, layer dependencies and authored S1
// still match. Structural edits, extensions and replacement tracks use the
// full reader. Never guess which clips an edit (or a connected CLI) touched.
fn changed_clips(old: &CutTimeline, new: &CutTimeline) -> Option<Vec<usize>> {
    if old.clips.len() != new.clips.len() || !old.same_metadata(new) {
        return None;
    }
    let mut changed = vec![];
    for (i, (a, b)) in old.clips.iter().zip(&new.clips).enumerate() {
        if a == b {
            continue;
        }
        if a.id != b.id
            || a.track != b.track
            || a.asset_id != b.asset_id
            || a.asset_rel_path != b.asset_rel_path
            || a.composition != b.composition
            || changed.len() >= 64
        {
            return None;
        }
        changed.push(i);
    }
    Some(changed)
}

impl DesktopCutState {
    pub(crate) fn new(rt: &ProjectRuntime, state: impl Into<SharedCutState>) -> Self {
        Self::build(rt, state.into(), true)
    }

    /// A clip shown in the source player. It plays in the WebView, so it must
    /// not push the open timeline's plan out of the native registry.
    pub(crate) fn preview(rt: &ProjectRuntime, state: SharedCutState) -> Self {
        Self::build(rt, state, false)
    }

    #[cfg_attr(not(target_os = "macos"), allow(unused_variables))]
    fn build(rt: &ProjectRuntime, state: SharedCutState, native: bool) -> Self {
        #[cfg(target_os = "macos")]
        let register = |cut: &CutTimeline, playback: &PlaybackPlan, layers: &layers::ShotLayers| {
            native
                .then(|| rt.native_plans.register(rt, cut, playback, layers))
                .flatten()
        };
        let playback = state.cut.playback_plan();
        let mut layers = layers::for_monitor(&state.cut);
        if let Some(program) = &state.program {
            let subtitles = program.cut.subtitles.clone().unwrap_or_default();
            #[cfg(target_os = "macos")]
            let native = {
                let opened = layers::for_monitor(&program.cut);
                let native = register(&program.cut, &program.playback, &opened);
                layers.extend(opened);
                native
            };
            #[cfg(not(target_os = "macos"))]
            layers.extend(layers::for_monitor(&program.cut));
            return Self {
                snapshot: Uuid::new_v4().to_string(),
                #[cfg(target_os = "macos")]
                native,
                highlights: subtitles::track_highlights(&subtitles),
                subtitles,
                layers,
                playback,
                program: Some(ProgramView {
                    clips: program.cut.clips.clone(),
                    playback: program.playback.clone(),
                    problems: program.problems.clone(),
                }),
                state,
            };
        }
        let subtitles = subtitles::effective_with_playback(&rt.root, &state.cut, Some(&playback));
        let highlights = subtitles::track_highlights(&subtitles);
        Self {
            snapshot: Uuid::new_v4().to_string(),
            #[cfg(target_os = "macos")]
            native: register(&state.cut, &playback, &layers),
            state,
            subtitles,
            highlights,
            layers,
            playback,
            program: None,
        }
    }

    // A child can change without touching this file or its revision.
    fn same_program(&self, state: &SharedCutState) -> bool {
        let old = &self.state;
        old.revision == state.revision
            && old.can_undo == state.can_undo
            && old.can_redo == state.can_redo
            && old.cut.clips == state.cut.clips
            && old.program == state.program
    }

    fn update(
        &mut self,
        rt: &ProjectRuntime,
        state: SharedCutState,
        sources_changed: bool,
        sidecars_changed: bool,
        base: &str,
    ) -> Result<String, String> {
        if self.state.program.is_some() || state.program.is_some() {
            if !sources_changed && self.same_program(&state) {
                return encode(&serde_json::json!({ "unchanged": base }));
            }
            *self = Self::new(rt, state);
            return encode(self);
        }
        let old = &self.state;
        let changed = if state.revision != old.revision {
            let Some(indices) = changed_clips(&old.cut, &state.cut) else {
                *self = Self::new(rt, state);
                return encode(self);
            };
            indices
        } else {
            vec![]
        };
        let mut spans = BTreeMap::new();
        let mut envelopes = vec![];
        let cut = &state.cut;
        let mut caption_mapping = false;
        if !changed.is_empty() {
            let plan = &mut self.playback;
            for (track, saved) in [
                ("v1", &mut plan.v1),
                ("a1", &mut plan.a1),
                ("a2", &mut plan.a2),
            ] {
                if changed.iter().any(|&i| {
                    let a = &old.cut.clips[i];
                    let b = &cut.clips[i];
                    a.track == track
                        && (a.start_sec != b.start_sec || a.duration_sec != b.duration_sec)
                }) {
                    let next = cut.track_spans(track);
                    if *saved != next {
                        spans.insert(track, splices(saved, &next, |s| s.0));
                        *saved = next;
                    }
                }
            }
            for &i in &changed {
                let a = &old.cut.clips[i];
                let b = &cut.clips[i];
                caption_mapping |= subtitles::uses_sidecar(a) != subtitles::uses_sidecar(b)
                    || (subtitles::uses_sidecar(b)
                        && (a.start_sec != b.start_sec || a.in_sec != b.in_sec));
                let points = b.timing().gain_envelope();
                if plan
                    .envelopes
                    .get(&b.id)
                    .map(Vec::as_slice)
                    .unwrap_or_default()
                    != points
                {
                    if points.is_empty() {
                        plan.envelopes.remove(&b.id);
                    } else {
                        plan.envelopes.insert(b.id.clone(), points);
                    }
                    envelopes.push(i);
                }
            }
            if changed.iter().any(|&i| {
                let a = &old.cut.clips[i];
                let b = &cut.clips[i];
                a.start_sec + a.duration_sec != b.start_sec + b.duration_sec
            }) {
                plan.duration_sec = cut.duration_sec();
            }
        }
        // Authored S1 is fixed in cut time. Sidecars always use the default
        // non-highlighted style, so timing changes leave highlight maps intact.
        let mut cues = vec![];
        if cut.subtitles.as_ref().is_none_or(|s| s.inherit)
            && (sources_changed
                || sidecars_changed
                || caption_mapping
                || spans.contains_key("v1")
                || spans.contains_key("a2"))
        {
            let next = subtitles::effective_with_playback(&rt.root, cut, Some(&self.playback));
            cues = splices(&self.subtitles.cues, &next.cues, |cue| cue.start_sec);
            self.subtitles = next;
        }
        let modified = state.revision != old.revision
            || state.can_undo != old.can_undo
            || state.can_redo != old.can_redo
            || !cues.is_empty();
        #[cfg(target_os = "macos")]
        let modified = if sources_changed
            || crate::native_playback::needs_registration(&old.cut, cut, &changed)
        {
            let native = rt
                .native_plans
                .register(rt, cut, &self.playback, &self.layers);
            let different = self.native != native;
            self.native = native;
            modified || different
        } else {
            modified
        };
        if !modified {
            return encode(&serde_json::json!({ "unchanged": base }));
        }

        self.state = state;
        self.snapshot = Uuid::new_v4().to_string();
        let clips = &self.state.cut.clips;
        encode(&Patch {
            base,
            snapshot: &self.snapshot,
            revision: &self.state.revision,
            can_undo: self.state.can_undo,
            can_redo: self.state.can_redo,
            #[cfg(target_os = "macos")]
            native: self.native.as_ref(),
            clip_count: clips.len(),
            clips: changed.into_iter().map(|i| (i, &clips[i])).collect(),
            duration_sec: self.playback.duration_sec,
            spans,
            envelopes: envelopes
                .into_iter()
                .map(|i| {
                    let id = clips[i].id.as_str();
                    (id, self.playback.envelopes.get(id))
                })
                .collect(),
            cues,
        })
    }
}

fn encode(data: &impl Serialize) -> Result<String, String> {
    serde_json::to_string(data).map_err(|e| e.to_string())
}

impl CutCache {
    pub(crate) fn sources_changed(&self) {
        if let Ok(mut cache) = self.0.lock() {
            if let Some(monitor) = cache.as_mut() {
                monitor.sources_changed = true;
            }
        }
    }

    // The sidecar may have just been removed or belong to an offline clip.
    // Match its relative name without opening it or depending on the index.
    pub(crate) fn sidecar_changed(&self, relative: &Path) -> bool {
        let Ok(mut cache) = self.0.lock() else {
            return false;
        };
        let Some(monitor) = cache.as_mut() else {
            return false;
        };
        let state = &monitor.view.state;
        if monitor.target != Target::Episode
            && state.program.is_none()
            && state.cut.subtitles.as_ref().is_some_and(|s| !s.inherit)
        {
            return false;
        }
        let cut = state.program.as_ref().map_or(&*state.cut, |p| &p.cut);
        let changed = cut.clips.iter().any(|clip| {
            let media = Path::new(&clip.asset_rel_path);
            // Nested voices can end up on extra lanes after flattening.
            (subtitles::uses_sidecar(clip) || state.program.is_some())
                && media.file_stem() == relative.file_stem()
                && media.parent() == relative.parent()
        });
        monitor.sidecars_changed |= changed;
        changed
    }

    pub(crate) fn reply(
        &self,
        rt: &ProjectRuntime,
        ep: &EpisodeInfo,
        target: Target,
        state: SharedCutState,
        base: Option<&str>,
    ) -> Result<Response, String> {
        // Serialize borrowed projections once, while their snapshot is stable.
        let mut cache = self.0.lock().map_err(|e| e.to_string())?;
        if let (Some(monitor), Some(base)) = (cache.as_mut(), base) {
            if monitor.episode == ep.id
                && monitor.implicit == ep.implicit_root
                && monitor.target == target
                && monitor.view.snapshot == base
            {
                let dirty = std::mem::take(&mut monitor.sources_changed);
                let sidecars = std::mem::take(&mut monitor.sidecars_changed);
                return monitor
                    .view
                    .update(rt, state, dirty, sidecars, base)
                    .map(Response::new);
            }
        }
        let view = DesktopCutState::new(rt, state);
        let json = encode(&view)?;
        *cache = Some(Monitor {
            episode: ep.id.clone(),
            implicit: ep.implicit_root,
            target,
            sources_changed: false,
            sidecars_changed: false,
            view,
        });
        Ok(Response::new(json))
    }
}

#[cfg(test)]
mod tests;
