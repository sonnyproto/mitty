//! One edit engine for pointer/keyboard actions and the command line.
use crate::models::{Asset, ClipData, CutTimeline, MediaKind, TimelineClip};
use crate::nesting;
use mitty_timeline::{
    lanes::{self, Span},
    playback::{linear, LOUDEST_DB, SILENT_DB},
    rounded, Timing, MIN_DURATION,
};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use uuid::Uuid;

impl TimelineClip {
    pub(crate) fn timing(&self) -> Timing {
        Timing {
            start_sec: self.start_sec,
            in_sec: self.in_sec,
            duration_sec: self.duration_sec,
            fade_in_sec: self.fade_in_sec,
            fade_out_sec: self.fade_out_sec,
            level: if self.muted {
                0.
            } else {
                linear(self.volume_db)
            },
        }
    }

    fn span(&self) -> Span<'_> {
        (
            &self.track,
            self.start_sec,
            self.start_sec + self.duration_sec,
        )
    }

    pub(crate) fn resize(&mut self, duration_sec: f64) {
        let mut timing = self.timing();
        timing.resize(duration_sec);
        self.set_timing(timing);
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
    /// Set one caption language. Use --remove to restore automatic inheritance.
    #[serde(rename = "subtitleLanguage", alias = "subtitle-language")]
    SubtitleLanguage {
        language: String,
        #[arg(value_name = "TRACK_JSON", value_parser = parse_subtitles, required_unless_present = "remove", conflicts_with = "remove")]
        #[serde(deserialize_with = "Deserialize::deserialize")]
        subtitles: Option<Box<crate::subtitles::SubtitleTrack>>,
        #[arg(long)]
        #[serde(skip)]
        remove: bool,
    },
    /// Label the original captions without copying automatic sidecar cues.
    #[serde(
        rename = "subtitlePrimaryLanguage",
        alias = "subtitle-primary-language"
    )]
    SubtitlePrimaryLanguage { language: String },
    /// Add linked V1+A1 for a video or another clip's cut.yaml, or A2 for a voice. Defaults to the track end.
    Append {
        asset: String,
        #[arg(long)]
        at: Option<f64>,
        /// Start inside a video or voice, in seconds of the source.
        #[arg(long = "in", value_name = "SEC")]
        #[serde(default, rename = "inSec")]
        in_sec: Option<f64>,
        /// Length to use. Defaults to the rest of the source.
        #[arg(long = "duration", value_name = "SEC")]
        #[serde(default, rename = "durationSec")]
        duration_sec: Option<f64>,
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
    /// Move the selected blocks into a new clip and play it in their place.
    Group {
        #[arg(required = true)]
        clips: Vec<String>,
        /// Folder name of the new clip. Defaults to the next free number.
        #[arg(long)]
        name: Option<String>,
    },
    /// Put a nested clip's own blocks back on this timeline.
    Ungroup { clip: String },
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
    /// Set the volume of a sound clip in decibels, or mute it. A V1 clip stands for its linked A1.
    #[command(group(clap::ArgGroup::new("change").required(true).multiple(true).args(["volume_db", "muted"])))]
    Volume {
        clip: String,
        /// From -60 (silent) to 12. Zero is the original level.
        #[arg(long = "db", value_name = "DB", allow_hyphen_values = true)]
        #[serde(default, rename = "volumeDb", skip_serializing_if = "Option::is_none")]
        volume_db: Option<f64>,
        /// Silence the clip and keep its volume for later. --muted false restores it.
        #[arg(long, value_name = "BOOL", num_args = 0..=1, default_missing_value = "true")]
        #[serde(default, skip_serializing_if = "Option::is_none")]
        muted: Option<bool>,
        /// Another clip to change in the same step. Repeat for more.
        #[arg(long, value_name = "CLIP")]
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        also: Vec<String>,
    },
    /// Remove the selected clip and its linked partner from the cut only.
    Delete {
        clip: String,
        /// Another clip to remove in the same step. Repeat for more.
        #[arg(long, value_name = "CLIP")]
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        also: Vec<String>,
    },
    /// Move to a start time in seconds, or the nearest place with room. --solo is Alt+drag.
    Move {
        clip: String,
        #[arg(long)]
        to: f64,
        /// Another clip that moves by the same amount. Repeat for more.
        #[arg(long, value_name = "CLIP")]
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        also: Vec<String>,
        #[arg(long, default_value_t = false)]
        #[serde(default)]
        solo: bool,
    },
    /// Drag an edge by signed seconds, up to the next clip. --solo makes a J/L-cut and trims a neighbour in the way.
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
    pub(crate) fn new_source(&self) -> Option<&str> {
        match self {
            Self::Append { asset, .. } => Some(asset),
            Self::Layer { command } => command.source(),
            _ => None,
        }
    }

    pub fn needs_assets(&self) -> bool {
        self.new_source().is_some()
            || matches!(
                self,
                Self::Trim {
                    edge: Edge::Right,
                    ..
                }
            )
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

pub(crate) fn selected<'a>(cut: &'a CutTimeline, id: &str) -> Result<&'a TimelineClip, String> {
    cut.clips
        .iter()
        .find(|c| c.id == id)
        .ok_or_else(|| format!("clip not found: {id}"))
}

pub(crate) fn same_group(a: &TimelineClip, b: &TimelineClip) -> bool {
    a.id == b.id || (a.link_id.is_some() && a.link_id == b.link_id)
}

fn drag_affects(selected: &TimelineClip, candidate: &TimelineClip, solo: bool) -> bool {
    selected.id == candidate.id || (!solo && same_group(selected, candidate))
}

/// The named clips with their linked partners, or only the named ones.
fn picked(
    cut: &CutTimeline,
    clip: &str,
    also: &[String],
    solo: bool,
) -> Result<HashSet<String>, String> {
    let mut ids = HashSet::new();
    let mut links = HashSet::new();
    for id in std::iter::once(clip).chain(also.iter().map(String::as_str)) {
        let c = selected(cut, id)?;
        ids.insert(c.id.clone());
        links.extend(c.link_id.as_deref().filter(|_| !solo));
    }
    let partners = cut.clips.iter().filter(|c| {
        c.link_id
            .as_deref()
            .is_some_and(|link| links.contains(link))
    });
    ids.extend(partners.map(|c| c.id.clone()));
    Ok(ids)
}

/// Linked clips stop together at the first neighbour on any of their tracks. A
/// J or L-cut runs into the next clip on purpose, so that clip gives way.
fn trim(
    cut: &mut CutTimeline,
    clip: &str,
    edge: Edge,
    delta: f64,
    solo: bool,
    duration_ms: impl Fn(&str) -> Option<u64>,
) -> Result<(), String> {
    if !delta.is_finite() {
        return Err("delta must be finite".into());
    }
    let trimmed = picked(cut, clip, &[], solo)?;
    let (own, others): (Vec<_>, Vec<_>) = cut.clips.iter().partition(|c| trimmed.contains(&c.id));
    let others: Vec<Span> = others.iter().map(|c| c.span()).collect();
    let room = if solo {
        lanes::room_beyond
    } else {
        lanes::room
    };
    let delta = own.iter().map(|c| c.span()).fold(delta, |delta, span| {
        let (left, right) = room(span, &others);
        match edge {
            Edge::Left => delta.max(left - span.1),
            Edge::Right => delta.min(right - span.2),
        }
    });
    let mut grown = Vec::new();
    for c in cut.clips.iter_mut().filter(|c| trimmed.contains(&c.id)) {
        let (from, to) = (c.start_sec, c.start_sec + c.duration_sec);
        let mut timing = c.timing();
        match edge {
            Edge::Left => timing.trim_left(delta),
            Edge::Right => {
                let source = duration_ms(&c.asset_id);
                timing.trim_right(delta, source);
                // Dragging back to the end follows the clip again.
                // An empty clip has no end to stop short of.
                if nesting::child_dir(&c.asset_rel_path).is_some() {
                    let end = timing.in_sec + timing.duration_sec;
                    c.to_end = source.is_none_or(|ms| {
                        end + 0.0005 >= std::time::Duration::from_millis(ms).as_secs_f64()
                    });
                }
            }
        }
        c.set_timing(timing);
        validate_timing(c)?;
        if solo && delta != 0. {
            grown.push((
                c.track.clone(),
                from,
                to,
                c.start_sec,
                c.start_sec + c.duration_sec,
            ));
        }
    }
    for (track, old_start, old_end, start, end) in grown {
        for c in cut.clips.iter_mut() {
            if c.track != track || trimmed.contains(&c.id) {
                continue;
            }
            let own_end = c.start_sec + c.duration_sec;
            let mut timing = c.timing();
            if start < old_start && c.start_sec <= old_start && own_end > start {
                timing.resize(rounded(start - c.start_sec));
                c.to_end = false;
            } else if end > old_end && own_end >= old_end && c.start_sec < end {
                timing.trim_left(end - c.start_sec);
            } else {
                continue;
            }
            c.set_timing(timing);
            validate_timing(c)?;
        }
    }
    // Clip IDs, sources, compositions and authored S1 are unchanged.
    Ok(())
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

fn validate_volume(c: &TimelineClip) -> Result<(), String> {
    if !(SILENT_DB..=LOUDEST_DB).contains(&c.volume_db) {
        return Err(format!(
            "volume must be from {SILENT_DB} to {LOUDEST_DB} dB: {}",
            c.id
        ));
    }
    if c.track == "v1" && (c.volume_db != 0. || c.muted) {
        return Err(format!("only sound clips have a volume: {}", c.id));
    }
    Ok(())
}

/// The clip that carries the sound of a selection. V1 itself is always silent.
fn sound_of<'a>(cut: &'a CutTimeline, id: &str) -> Result<&'a TimelineClip, String> {
    let clip = selected(cut, id)?;
    if clip.track != "v1" {
        return Ok(clip);
    }
    cut.clips
        .iter()
        .find(|c| c.track != "v1" && same_group(clip, c))
        .ok_or_else(|| format!("this clip has no linked sound: {id}"))
}

fn validate_timing(c: &TimelineClip) -> Result<(), String> {
    if c.duration_sec <= 0.0 || !c.duration_sec.is_finite() {
        return Err(format!("invalid clip id, track, or duration: {}", c.id));
    }
    time(c.start_sec)?;
    time(c.in_sec)?;
    time(c.start_sec + c.duration_sec)?;
    validate_volume(c)?;
    validate_fades(c)
}

pub fn validate(cut: &CutTimeline) -> Result<(), String> {
    check(cut, |track| matches!(track, "v1" | "a1" | "a2"))
}

/// An opened program can carry more voices than an authored cut.
pub(crate) fn validate_program(cut: &CutTimeline) -> Result<(), String> {
    check(cut, |track| {
        track == "v1"
            || track
                .strip_prefix('a')
                .is_some_and(|n| n.parse::<u32>().is_ok_and(|n| n > 0))
    })
}

fn check(cut: &CutTimeline, known: impl Fn(&str) -> bool) -> Result<(), String> {
    if let Some(track) = &cut.subtitles {
        track.validate()?;
    }
    let mut ids = std::collections::HashSet::new();
    for c in &cut.clips {
        if c.id.is_empty() || !ids.insert(&c.id) || !known(&c.track) {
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
            crate::subtitles::SubtitleTrack::replace_primary(cut, (**subtitles).clone())?;
        }
        Edit::SubtitleLanguage {
            language,
            subtitles,
            ..
        } => {
            crate::subtitles::SubtitleTrack::replace_language(cut, language, subtitles.as_deref())?;
        }
        Edit::SubtitlePrimaryLanguage { language } => {
            crate::subtitles::SubtitleTrack::label_primary(cut, language)?;
        }
        Edit::Append {
            asset,
            at,
            in_sec,
            duration_sec,
        } => {
            let a = crate::project::find_asset(assets, asset)?;
            let (prefix, tracks): (&str, &[&str]) = match a.media_kind {
                MediaKind::Video => ("lnk_", &["v1", "a1"]),
                MediaKind::Audio => ("aud_", &["a2"]),
                MediaKind::Image => {
                    return Err("the timeline accepts video or audio, not stills".into())
                }
            };
            let nested = nesting::child_dir(&a.rel_path).is_some();
            let end = cut
                .clips
                .iter()
                .filter(|c| tracks.contains(&c.track.as_str()))
                .map(|c| c.start_sec + c.duration_sec)
                .fold(0.0, f64::max);
            let start = time(at.unwrap_or(end))?;
            let key = format!("{prefix}{}", Uuid::new_v4().simple());
            // Keep source precision, including sub-second generated clips.
            let whole = a.duration_ms.filter(|n| *n > 0).unwrap_or(3000) as f64 / 1000.;
            let part = in_sec.is_some() || duration_sec.is_some();
            if part && nested {
                return Err("add the whole clip, then trim it".into());
            }
            let in_sec = rounded(time(in_sec.unwrap_or(0.))?);
            let rest = rounded(whole - in_sec);
            let duration = duration_sec.map_or(rest, rounded);
            // Allow the millisecond that the source length was rounded to.
            if part && !(duration >= MIN_DURATION.min(whole) && duration <= rest + 0.001) {
                return Err(format!(
                    "choose at least {MIN_DURATION}s inside the {whole}s source"
                ));
            }
            let duration = duration.min(rest);
            let new: Vec<Span> = tracks
                .iter()
                .map(|t| (*t, start, start + duration))
                .collect();
            let others: Vec<Span> = cut.clips.iter().map(|c| c.span()).collect();
            let start = start + lanes::fit(0., &new, &others);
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
                        in_sec,
                        duration_sec: duration,
                        fade_in_sec: 0.,
                        fade_out_sec: 0.,
                        volume_db: 0.,
                        muted: false,
                        to_end: nested,
                    }
                    .into(),
                );
            }
        }
        Edit::Layer { command } => command.apply(cut, assets)?,
        Edit::Group { .. } | Edit::Ungroup { .. } => {
            return Err("grouping needs an open project".into())
        }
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
        Edit::Volume {
            clip,
            volume_db,
            muted,
            also,
        } => {
            let ids = std::iter::once(clip)
                .chain(also)
                .map(|id| sound_of(cut, id).map(|c| c.id.clone()))
                .collect::<Result<HashSet<_>, _>>()?;
            for c in cut.clips.iter_mut().filter(|c| ids.contains(&c.id)) {
                // Hundredths are finer than anyone hears and stay readable on disk.
                let db = volume_db.map_or(c.volume_db, |db| (db * 100.).round() / 100. + 0.);
                let muted = muted.unwrap_or(c.muted);
                if (db, muted) == (c.volume_db, c.muted) {
                    continue;
                }
                c.volume_db = db;
                c.muted = muted;
                validate_volume(c)?;
            }
            return Ok(());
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
                first.to_end = false;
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
        Edit::Delete { clip, also } => {
            let gone = picked(cut, clip, also, false)?;
            cut.clips.retain(|c| !gone.contains(&c.id));
        }
        Edit::Move {
            clip,
            to,
            also,
            solo,
        } => {
            let moving = picked(cut, clip, also, *solo)?;
            let (own, others): (Vec<_>, Vec<_>) =
                cut.clips.iter().partition(|c| moving.contains(&c.id));
            let own: Vec<Span> = own.iter().map(|c| c.span()).collect();
            let others: Vec<Span> = others.iter().map(|c| c.span()).collect();
            let shift = time(*to)? - selected(cut, clip)?.start_sec;
            let shift = lanes::fit(shift, &own, &others);
            for c in cut.clips.iter_mut().filter(|c| moving.contains(&c.id)) {
                let mut timing = c.timing();
                timing.move_with(0., shift);
                c.set_timing(timing);
                validate_timing(c)?;
            }
            // Clip IDs, sources, compositions and authored S1 are unchanged.
            return Ok(());
        }
        Edit::Trim {
            clip,
            edge,
            delta,
            solo,
        } => return trim(cut, clip, *edge, *delta, *solo, duration_ms),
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
