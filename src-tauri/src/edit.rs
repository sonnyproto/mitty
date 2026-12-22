//! One edit engine for pointer/keyboard actions and the command line.
use crate::models::{Asset, ClipData, CutTimeline, MediaKind, TimelineClip};
use mitty_timeline::{rounded, Timing};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

impl TimelineClip {
    pub(crate) fn timing(&self) -> Timing {
        Timing {
            start_sec: self.start_sec,
            in_sec: self.in_sec,
            duration_sec: self.duration_sec,
            fade_in_sec: self.fade_in_sec,
            fade_out_sec: self.fade_out_sec,
        }
    }

    fn set_timing(&mut self, timing: Timing) {
        self.start_sec = timing.start_sec;
        self.in_sec = timing.in_sec;
        self.duration_sec = timing.duration_sec;
        self.fade_in_sec = timing.fade_in_sec;
        self.fade_out_sec = timing.fade_out_sec;
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, clap::ValueEnum)]
#[serde(rename_all = "lowercase")]
pub enum Edge {
    Left,
    Right,
}

#[derive(Debug, Clone, Serialize, Deserialize, clap::Subcommand)]
#[serde(tag = "op", rename_all = "kebab-case")]
pub enum Edit {
    /// Replace the cut's S1 track with a JSON object containing style and cues.
    Subtitles {
        #[arg(value_name = "TRACK_JSON", value_parser = parse_subtitles)]
        subtitles: Box<crate::subtitles::SubtitleTrack>,
    },
    /// Add linked V1+A1 for a video, or A2 for a voice. Defaults to the track end.
    Append {
        asset: String,
        #[arg(long)]
        at: Option<f64>,
    },
    /// Position, resize, reorder or replace visual layers on a V1 shot.
    Layer {
        #[command(subcommand)]
        command: crate::layers::LayerEdit,
    },
    /// Split a clip and its linked partner, or everything crossing the playhead.
    Split {
        clip: Option<String>,
        #[arg(long)]
        at: f64,
    },
    /// Break all links in the selected pair.
    Unlink { clip: String },
    /// Set both fades on this clip only. Use zero to clear an edge.
    Fade {
        clip: String,
        #[arg(long = "in", value_name = "SEC")]
        #[serde(rename = "fadeInSec")]
        fade_in_sec: f64,
        #[arg(long = "out", value_name = "SEC")]
        #[serde(rename = "fadeOutSec")]
        fade_out_sec: f64,
    },
    /// Remove the selected clip and its linked partner from the cut only.
    Delete { clip: String },
    /// Move to an absolute start time in seconds. --solo is Alt+drag.
    Move {
        clip: String,
        #[arg(long)]
        to: f64,
        #[arg(long, default_value_t = false)]
        #[serde(default)]
        solo: bool,
    },
    /// Drag a left or right edge by signed seconds. --solo makes a J/L-cut.
    Trim {
        clip: String,
        edge: Edge,
        #[arg(long, allow_hyphen_values = true)]
        delta: f64,
        #[arg(long, default_value_t = false)]
        #[serde(default)]
        solo: bool,
    },
}

fn parse_subtitles(raw: &str) -> Result<Box<crate::subtitles::SubtitleTrack>, String> {
    serde_json::from_str(raw).map_err(|e| format!("invalid S1 track JSON: {e}"))
}

impl Edit {
    pub fn needs_assets(&self) -> bool {
        match self {
            Self::Append { .. }
            | Self::Trim {
                edge: Edge::Right, ..
            } => true,
            Self::Layer { command } => command.source().is_some(),
            _ => false,
        }
    }
}

// The desktop split shortcut silently ignores gaps and positions near an edge.
// CLI requests still report why a split could not be made.
pub fn can_split(cut: &CutTimeline, at: f64) -> bool {
    cut.clips.iter().any(|c| c.timing().split(at).is_some())
}

fn time(t: f64) -> Result<f64, String> {
    if t.is_finite() && t >= 0.0 {
        Ok(t)
    } else {
        Err("expected a non-negative finite timeline time in seconds".into())
    }
}

fn selected<'a>(cut: &'a CutTimeline, id: &str) -> Result<&'a TimelineClip, String> {
    cut.clips
        .iter()
        .find(|c| c.id == id)
        .ok_or_else(|| format!("clip not found: {id}"))
}

fn same_group(a: &TimelineClip, b: &TimelineClip) -> bool {
    a.id == b.id || (a.link_id.is_some() && a.link_id == b.link_id)
}

fn drag_affects(selected: &TimelineClip, candidate: &TimelineClip, solo: bool) -> bool {
    selected.id == candidate.id || (!solo && same_group(selected, candidate))
}

pub(crate) fn trim_sources<'a>(
    cut: &'a CutTimeline,
    clip: &str,
    solo: bool,
) -> Result<std::collections::BTreeSet<&'a str>, String> {
    let sel = selected(cut, clip)?;
    Ok(cut
        .clips
        .iter()
        .filter(|candidate| drag_affects(sel, candidate, solo))
        .map(|candidate| candidate.asset_id.as_str())
        .collect())
}

pub(crate) fn validate_fades(c: &TimelineClip) -> Result<(), String> {
    let (start, end) = (c.fade_in_sec, c.fade_out_sec);
    if !start.is_finite() || !end.is_finite() || start < 0.0 || end < 0.0 {
        return Err(format!(
            "fades must be finite, non-negative seconds: {}",
            c.id
        ));
    }
    // Decimal seconds such as 0.1 + 0.2 can overshoot by one rounding step.
    if start + end > c.duration_sec.next_up() || !(start + end).is_finite() {
        return Err(format!("combined fades exceed clip duration: {}", c.id));
    }
    Ok(())
}

fn validate_timing(c: &TimelineClip) -> Result<(), String> {
    if c.duration_sec <= 0.0 || !c.duration_sec.is_finite() {
        return Err(format!("invalid clip id, track, or duration: {}", c.id));
    }
    time(c.start_sec)?;
    time(c.in_sec)?;
    time(c.start_sec + c.duration_sec)?;
    validate_fades(c)
}

pub fn validate(cut: &CutTimeline) -> Result<(), String> {
    if let Some(track) = &cut.subtitles {
        track.validate()?;
    }
    let mut ids = std::collections::HashSet::new();
    for c in &cut.clips {
        if c.id.is_empty() || !ids.insert(&c.id) || !matches!(c.track.as_str(), "v1" | "a1" | "a2")
        {
            return Err(format!("invalid clip id, track, or duration: {}", c.id));
        }
        validate_timing(c)?;
        crate::project::check_relative(&c.asset_rel_path)?;
        c.composition.validate(&c.track)?;
    }
    Ok(())
}

/// A preview has no project handle. Reapply each pointer position to the original
/// clips and use only the durations already known to the monitor.
pub fn preview_clip_drag(
    clips: Vec<TimelineClip>,
    durations_ms: std::collections::HashMap<String, u64>,
    edit: Edit,
) -> Result<Vec<TimelineClip>, String> {
    if !matches!(edit, Edit::Move { .. } | Edit::Trim { .. }) {
        return Err("a clip drag must be a move or trim".into());
    }
    let mut cut = CutTimeline {
        clips,
        ..Default::default()
    };
    apply_with_durations(&mut cut, &edit, &[], |id| durations_ms.get(id).copied())?;
    Ok(cut.clips)
}

pub fn apply(cut: &mut CutTimeline, edit: &Edit, assets: &[Asset]) -> Result<(), String> {
    apply_with_durations(cut, edit, assets, |id| {
        assets
            .iter()
            .find(|a| a.id == id)
            .and_then(|a| a.duration_ms)
    })
}

fn apply_with_durations(
    cut: &mut CutTimeline,
    edit: &Edit,
    assets: &[Asset],
    duration_ms: impl Fn(&str) -> Option<u64>,
) -> Result<(), String> {
    validate(cut)?;
    match edit {
        Edit::Subtitles { subtitles } => {
            subtitles.check_duration(cut)?;
            cut.subtitles = Some((**subtitles).clone().into());
        }
        Edit::Append { asset, at } => {
            let a = crate::project::find_asset(assets, asset)?;
            let (prefix, tracks): (&str, &[&str]) = match a.media_kind {
                MediaKind::Video => ("lnk_", &["v1", "a1"]),
                MediaKind::Audio => ("aud_", &["a2"]),
                MediaKind::Image => {
                    return Err("the timeline accepts video or audio, not stills".into())
                }
            };
            let end = cut
                .clips
                .iter()
                .filter(|c| c.track == tracks[0])
                .map(|c| c.start_sec + c.duration_sec)
                .fold(0.0, f64::max);
            let start = time(at.unwrap_or(end))?;
            let key = format!("{prefix}{}", Uuid::new_v4().simple());
            // Keep source precision, including sub-second generated clips.
            let duration = a.duration_ms.filter(|n| *n > 0).unwrap_or(3000) as f64 / 1000.;
            for &track in tracks {
                cut.clips.push(
                    ClipData {
                        extra: Default::default(),
                        composition: Default::default(),
                        id: match track {
                            "v1" => format!("v_{key}"),
                            "a1" => format!("a_{key}"),
                            _ => key.clone(),
                        },
                        track: track.into(),
                        link_id: (tracks.len() == 2).then(|| key.clone()),
                        asset_id: a.id.clone(),
                        asset_rel_path: a.rel_path.clone(),
                        start_sec: rounded(start),
                        in_sec: 0.,
                        duration_sec: rounded(duration),
                        fade_in_sec: 0.,
                        fade_out_sec: 0.,
                    }
                    .into(),
                );
            }
        }
        Edit::Layer { command } => command.apply(cut, assets)?,
        Edit::Fade {
            clip,
            fade_in_sec,
            fade_out_sec,
        } => {
            let c = cut
                .clips
                .iter_mut()
                .find(|c| c.id == *clip)
                .ok_or_else(|| format!("clip not found: {clip}"))?;
            c.fade_in_sec = *fade_in_sec;
            c.fade_out_sec = *fade_out_sec;
            // The full input passed validation. Only this clip's fades changed.
            return validate_fades(c);
        }
        Edit::Split { clip, at } => {
            let at = time(*at)?;
            let sel = clip.as_deref().map(|id| selected(cut, id)).transpose()?;
            let suffix = format!("_r{}", Uuid::new_v4().simple());
            let mut next = Vec::with_capacity(cut.clips.len() + 3);
            for c in &cut.clips {
                let split = c
                    .timing()
                    .split(at)
                    .filter(|_| sel.is_none_or(|s| same_group(s, c)));
                let Some((left, right)) = split else {
                    next.push(c.clone());
                    continue;
                };
                let mut first = c.clone();
                first.set_timing(left);
                next.push(first);
                let mut second = c.clone();
                second.id = format!("{}{suffix}", c.id);
                second.link_id = c.link_id.as_ref().map(|id| format!("{id}{suffix}"));
                second.set_timing(right);
                next.push(second);
            }
            if next.len() == cut.clips.len() {
                return Err(format!(
                    "no clip can be split here (leave over {}s on each side)",
                    mitty_timeline::MIN_DURATION
                ));
            }
            cut.clips = next;
        }
        Edit::Unlink { clip } => {
            let link = selected(cut, clip)?
                .link_id
                .clone()
                .ok_or("clip is already unlinked")?;
            for c in &mut cut.clips {
                if c.link_id.as_ref() == Some(&link) {
                    c.link_id = None;
                }
            }
        }
        Edit::Delete { clip } => {
            let sel = selected(cut, clip)?.clone();
            cut.clips.retain(|c| !same_group(&sel, c));
        }
        Edit::Move { clip, solo, .. } | Edit::Trim { clip, solo, .. } => {
            let sel = selected(cut, clip)?.clone();
            for c in &mut cut.clips {
                if !drag_affects(&sel, c, *solo) {
                    continue;
                }
                let mut timing = c.timing();
                match *edit {
                    Edit::Move { to, .. } => timing.move_with(sel.start_sec, time(to)?),
                    Edit::Trim { delta, edge, .. } => {
                        if !delta.is_finite() {
                            return Err("delta must be finite".into());
                        }
                        match edge {
                            Edge::Left => timing.trim_left(delta),
                            Edge::Right => timing.trim_right(delta, duration_ms(&c.asset_id)),
                        }
                    }
                    _ => unreachable!(),
                }
                c.set_timing(timing);
                validate_timing(c)?;
            }
            // Clip IDs, sources, compositions and authored S1 are unchanged.
            return Ok(());
        }
    }
    validate(cut)
}

pub(crate) fn timestamp(sec: f64) -> String {
    let ms = (sec.max(0.) * 1000.).round() as u64;
    format!(
        "{:02}:{:02}:{:02},{:03}",
        ms / 3_600_000,
        ms / 60_000 % 60,
        ms / 1000 % 60,
        ms % 1000
    )
}

/// Format plain dialogue just as the Auto SRT button does. Keep timed input intact.
pub fn auto_srt(text: &str, duration_ms: Option<u64>) -> String {
    let text = text.trim();
    if text.is_empty() || text.contains("-->") {
        return text.into();
    }
    let lines: Vec<_> = text
        .lines()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .collect();
    let total = duration_ms.filter(|n| *n > 0).unwrap_or(3000).max(1200) as f64 / 1000.;
    let step = total / lines.len() as f64;
    lines
        .iter()
        .enumerate()
        .map(|(i, line)| {
            let start = step * i as f64;
            let end = ((i + 1) as f64 * step - 0.04).min(total).max(start + 0.2);
            format!(
                "{}\n{} --> {}\n{line}",
                i + 1,
                timestamp(start),
                timestamp(end)
            )
        })
        .collect::<Vec<_>>()
        .join("\n\n")
}

#[cfg(test)]
mod tests;
