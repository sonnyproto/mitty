//! S1 owns cut-time captions. Until the first explicit edit, project visible
//! V1 and independent A2 sidecars into cut time without changing source files.
use crate::{
    manifest,
    models::{CutTimeline, PlaybackPlan, TimelineClip},
    project,
};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    path::Path,
    sync::{Arc, LazyLock},
};
use unicode_script::{Script, UnicodeScript};
use unicode_segmentation::UnicodeSegmentation;

mod languages;
pub(crate) use languages::validate_language;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct SubtitleStyle {
    pub preset: String,
    pub font_family: String,
    /// Spatial values in pixels at 1080p unless explicitly in percent.
    pub font_size: f64,
    pub font_weight: u16,
    pub letter_spacing: f64,
    pub color: String,
    pub stroke_color: String,
    pub stroke_width: f64,
    pub shadow_opacity: f64,
    pub opacity: f64,
    pub background_opacity: f64,
    pub bottom_percent: f64,
    pub animation: String,
    pub highlight_color: String,
    #[serde(flatten)]
    pub extra: BTreeMap<String, serde_json::Value>,
}

impl Default for SubtitleStyle {
    fn default() -> Self {
        Self {
            preset: "cinematic".into(),
            font_family: "Montserrat".into(),
            font_size: 48.,
            font_weight: 600,
            letter_spacing: 0.,
            color: "#FFFFFF".into(),
            stroke_color: "#000000".into(),
            stroke_width: 2.5,
            shadow_opacity: 0.65,
            opacity: 1.,
            background_opacity: 0.,
            bottom_percent: 8.,
            animation: "none".into(),
            highlight_color: "#FFD54A".into(),
            extra: BTreeMap::new(),
        }
    }
}

#[derive(Serialize)]
struct Preset {
    name: &'static str,
    style: SubtitleStyle,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SubtitleCatalog {
    default_style: SubtitleStyle,
    presets: [Preset; 4],
    fade_sec: f64,
    highlight_epsilon: f64,
}

// Both the source player and S1 start with the same Cinematic style as YAML.
static CATALOG: LazyLock<SubtitleCatalog> = LazyLock::new(|| SubtitleCatalog {
    default_style: SubtitleStyle::default(),
    presets: [
        Preset {
            name: "Cinematic",
            style: SubtitleStyle::default(),
        },
        Preset {
            name: "Retro Yellow",
            style: SubtitleStyle {
                preset: "retro".into(),
                font_family: "Georgia".into(),
                color: "#FFD85E".into(),
                font_size: 54.,
                font_weight: 700,
                stroke_width: 3.,
                shadow_opacity: 0.85,
                ..Default::default()
            },
        },
        Preset {
            name: "Anime",
            style: SubtitleStyle {
                preset: "anime".into(),
                font_size: 56.,
                font_weight: 800,
                stroke_width: 8.,
                stroke_color: "#211B46".into(),
                letter_spacing: 1.,
                shadow_opacity: 0.45,
                animation: "fade".into(),
                ..Default::default()
            },
        },
        Preset {
            name: "TikTok",
            style: SubtitleStyle {
                preset: "tiktok".into(),
                font_size: 72.,
                font_weight: 900,
                stroke_width: 9.,
                letter_spacing: -1.,
                bottom_percent: 19.,
                animation: "highlight".into(),
                highlight_color: "#46FFE1".into(),
                ..Default::default()
            },
        },
    ],
    fade_sec: 0.2,
    highlight_epsilon: 1e-9,
});

#[tauri::command]
pub(crate) fn subtitle_catalog() -> &'static SubtitleCatalog {
    &CATALOG
}

pub(crate) fn fade_edge(cue: &SubtitleCue) -> f64 {
    CATALOG.fade_sec.min((cue.end_sec - cue.start_sec) / 2.)
}

pub(crate) fn highlight_index(cue: &SubtitleCue, time: f64, words: usize) -> usize {
    let elapsed = time - cue.start_sec;
    (elapsed * words as f64 / (cue.end_sec - cue.start_sec) + CATALOG.highlight_epsilon).floor()
        as usize
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SubtitleCue {
    pub id: String,
    pub start_sec: f64,
    pub end_sec: f64,
    pub text: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub style: Option<SubtitleStyle>,
    #[serde(flatten, default)]
    pub extra: BTreeMap<String, serde_json::Value>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct SubtitleTrack {
    #[serde(default)]
    pub style: SubtitleStyle,
    pub cues: Vec<SubtitleCue>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub language: Option<String>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub translations: BTreeMap<String, SubtitleTrack>,
    /// The base is still automatic. Only the label or translations were edited.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub inherit: bool,
    #[serde(flatten, default)]
    pub extra: BTreeMap<String, serde_json::Value>,
}

impl SubtitleStyle {
    fn validate(&self) -> Result<(), String> {
        if !CATALOG
            .presets
            .iter()
            .any(|p| p.style.preset == self.preset)
            || !matches!(self.animation.as_str(), "none" | "fade" | "highlight")
        {
            return Err("unknown subtitle preset or animation".into());
        }
        if self.font_family.trim().is_empty()
            || self.font_family.chars().count() > 128
            || !self
                .font_family
                .chars()
                .all(|c| c.is_alphanumeric() || " .-_".contains(c))
        {
            return Err("invalid subtitle font family".into());
        }
        for color in [&self.color, &self.stroke_color, &self.highlight_color] {
            if !color
                .strip_prefix('#')
                .is_some_and(|s| s.len() == 6 && s.bytes().all(|b| b.is_ascii_hexdigit()))
            {
                return Err("subtitle colors must use #RRGGBB".into());
            }
        }
        for (name, value, min, max) in [
            ("fontSize", self.font_size, 8., 240.),
            ("fontWeight", f64::from(self.font_weight), 100., 900.),
            ("letterSpacing", self.letter_spacing, -10., 50.),
            ("strokeWidth", self.stroke_width, 0., 20.),
            ("bottomPercent", self.bottom_percent, 0., 95.),
            ("opacity", self.opacity, 0., 1.),
            ("backgroundOpacity", self.background_opacity, 0., 1.),
            ("shadowOpacity", self.shadow_opacity, 0., 1.),
        ] {
            if !(min..=max).contains(&value) {
                return Err(format!("subtitle {name} must be between {min} and {max}"));
            }
        }
        Ok(())
    }
}

// Layout uses UTF-8 byte offsets. Unspaced CJK advances by grapheme,
// including any emoji sequences and combining marks in the phrase.
pub(crate) fn word_starts(text: &str) -> Vec<usize> {
    let mut words = Vec::new();
    let mut gap = true;
    for (offset, c) in text.char_indices() {
        if gap && !c.is_whitespace() {
            words.push(offset);
        }
        gap = c.is_whitespace();
    }
    if words.len() == 1
        && text.chars().any(|c| {
            matches!(
                c.script(),
                Script::Han | Script::Hiragana | Script::Katakana | Script::Hangul
            )
        })
    {
        words = text
            .grapheme_indices(true)
            .filter(|(_, s)| !s.trim().is_empty())
            .map(|(i, _)| i)
            .collect();
    }
    words
}

// The DOM slices UTF-16 strings. Convert each byte exactly once and keep
// whitespace outside the highlighted span, including leading and final gaps.
#[tauri::command]
pub(crate) fn subtitle_highlights(text: &str) -> Vec<(usize, usize)> {
    let starts = word_starts(text);
    let mut cursor = 0;
    let mut offset = 0;
    starts
        .iter()
        .enumerate()
        .map(|(i, &start)| {
            let next = starts.get(i + 1).copied().unwrap_or(text.len());
            let word = text[start..next].trim_end();
            offset += text[cursor..start].encode_utf16().count();
            let begin = offset;
            offset += word.encode_utf16().count();
            cursor = start + word.len();
            (begin, offset)
        })
        .collect()
}

pub(crate) type HighlightMap = HashMap<String, Vec<(usize, usize)>>;

// A read-only projection keyed by text can also be reused during timing drags.
// Never serialize these derived offsets into S1, YAML or undo history.
pub(crate) fn track_highlights(track: &SubtitleTrack) -> HighlightMap {
    let mut highlights = HighlightMap::new();
    for (_, track) in track.tracks() {
        for cue in &track.cues {
            if cue.style.as_ref().unwrap_or(&track.style).animation == "highlight"
                && !highlights.contains_key(&cue.text)
            {
                highlights.insert(cue.text.clone(), subtitle_highlights(&cue.text));
            }
        }
    }
    highlights
}

fn valid_text(text: &str) -> bool {
    !text.trim().is_empty()
        && !text
            .lines()
            .any(|line| line.trim().is_empty() || line.contains('\r'))
        && !text
            .chars()
            .any(|c| c.is_control() && !matches!(c, '\t' | '\n' | '\r'))
}

impl SubtitleTrack {
    fn validate_cues(&self) -> Result<(), String> {
        self.style.validate()?;
        let mut ids = HashSet::new();
        for cue in &self.cues {
            if cue.id.trim().is_empty() || !ids.insert(&cue.id) {
                return Err(format!("empty or duplicate subtitle id: {}", cue.id));
            }
            if !cue.start_sec.is_finite()
                || !cue.end_sec.is_finite()
                || cue.start_sec < 0.
                || cue.end_sec <= cue.start_sec
            {
                return Err(format!("expected a positive subtitle interval: {}", cue.id));
            }
            if !valid_text(&cue.text) {
                return Err(format!(
                    "subtitle text cannot include empty lines or control characters: {}",
                    cue.id
                ));
            }
            if let Some(style) = &cue.style {
                style.validate()?;
            }
        }
        Ok(())
    }

    // An unrelated trim can hide part of an existing cue. Preserve that text
    // and timing through subsequent edits without allowing S1 to extend a cut.
    fn check_cue_duration(&self, end: f64, previous: Option<&Self>) -> Result<(), String> {
        let previous: HashMap<_, _> = previous
            .into_iter()
            .flat_map(|s| &s.cues)
            .map(|c| (&c.id, (c.start_sec, c.end_sec)))
            .collect();
        for cue in &self.cues {
            if cue.end_sec > end.next_up()
                && previous.get(&cue.id) != Some(&(cue.start_sec, cue.end_sec))
            {
                return Err(format!(
                    "subtitle extends past cut duration ({end}s): {}",
                    cue.id
                ));
            }
        }
        Ok(())
    }
}

fn timestamp(raw: &str) -> Option<f64> {
    let (clock, fraction) = raw.trim().split_once([',', '.'])?;
    let mut fields = clock.split(':');
    let hours = fields.next()?;
    let minutes = fields.next()?;
    let seconds = fields.next()?;
    if fields.next().is_some()
        || !(1..=2).contains(&hours.len())
        || minutes.len() != 2
        || seconds.len() != 2
        || !(1..=3).contains(&fraction.len())
        || ![hours, minutes, seconds, fraction]
            .iter()
            .all(|s| s.bytes().all(|b| b.is_ascii_digit()))
    {
        return None;
    }
    let h: u32 = hours.parse().ok()?;
    let m: u32 = minutes.parse().ok()?;
    let s: u32 = seconds.parse().ok()?;
    if m >= 60 || s >= 60 {
        return None;
    }
    let ms = fraction.parse::<u32>().ok()? * 10u32.pow(3 - fraction.len() as u32);
    Some(f64::from(((h * 60 + m) * 60 + s) * 1000 + ms) / 1000.)
}

// A source cue has no authored style or extension fields. Keep its position
// among valid SRT blocks for stable IDs even if the file is out of order.
struct SourceCue {
    ordinal: usize,
    start_sec: f64,
    end_sec: f64,
    text: String,
    latest_end: f64,
}

impl SourceCue {
    // A balanced interval tree in the start-sorted slice. Each midpoint
    // records the latest end in its subtree, including long overlapping cues.
    fn index(cues: &mut [Self]) -> f64 {
        if cues.is_empty() {
            return 0.;
        }
        let (left, rest) = cues.split_at_mut(cues.len() / 2);
        let (cue, right) = rest.split_first_mut().unwrap();
        cue.latest_end = cue.end_sec.max(Self::index(left)).max(Self::index(right));
        cue.latest_end
    }

    fn intersect(
        cues: &[Self],
        offset: usize,
        start: f64,
        end: f64,
        at: impl Fn(f64) -> f64 + Copy,
        hits: &mut Vec<usize>,
    ) {
        let middle = cues.len() / 2;
        let Some(cue) = cues.get(middle) else { return };
        // Use the same mapping as the final trim. Inverting it can introduce
        // a different rounding error near an exact cut boundary.
        if at(cues[0].start_sec) >= end || at(cue.latest_end) <= start {
            return;
        }
        Self::intersect(&cues[..middle], offset, start, end, at, hits);
        if at(cue.start_sec) < end {
            if at(cue.end_sec) > start {
                hits.push(offset + middle);
            }
            Self::intersect(
                &cues[middle + 1..],
                offset + middle + 1,
                start,
                end,
                at,
                hits,
            );
        }
    }
}

fn parse_srt(raw: &str) -> Vec<SourceCue> {
    let raw = raw.trim_start_matches('\u{feff}');
    let normalized;
    let raw = if raw.contains('\r') {
        normalized = raw.replace("\r\n", "\n").replace('\r', "\n");
        &normalized
    } else {
        raw
    };
    let lines: Vec<_> = raw.lines().map(str::trim).collect();
    let mut cues: Vec<_> = lines
        .split(|line| line.is_empty())
        .filter_map(|block| {
            let mut lines = block.iter();
            let (start, end) = lines.find_map(|line| line.split_once("-->"))?;
            let start_sec = timestamp(start)?;
            let end_sec = timestamp(end.split_whitespace().next()?)?;
            let text = lines.as_slice().join("\n");
            (end_sec > start_sec && valid_text(&text)).then_some((start_sec, end_sec, text))
        })
        .enumerate()
        .map(|(ordinal, (start_sec, end_sec, text))| SourceCue {
            ordinal,
            start_sec,
            end_sec,
            text,
            latest_end: end_sec,
        })
        .collect();
    cues.sort_unstable_by(|a, b| a.start_sec.total_cmp(&b.start_sec));
    SourceCue::index(&mut cues);
    cues
}

pub(crate) fn uses_sidecar(clip: &TimelineClip) -> bool {
    clip.track == "v1" || (clip.track == "a2" && clip.link_id.is_none())
}

pub fn effective(root: &Path, cut: &CutTimeline) -> SubtitleTrack {
    Arc::unwrap_or_clone(effective_with_playback(root, cut, None))
}

pub(crate) fn effective_with_playback(
    root: &Path,
    cut: &CutTimeline,
    playback: Option<&PlaybackPlan>,
) -> Arc<SubtitleTrack> {
    match &cut.subtitles {
        Some(track) if !track.inherit => track.clone(),
        authored => {
            let mut result = sidecars(root, cut, playback);
            if let Some(track) = authored {
                result.language.clone_from(&track.language);
                result.translations.clone_from(&track.translations);
            }
            Arc::new(result)
        }
    }
}

fn sidecars(root: &Path, cut: &CutTimeline, playback: Option<&PlaybackPlan>) -> SubtitleTrack {
    let mut track = SubtitleTrack::default();
    let mut cache = HashMap::new();
    let mut fragments = HashMap::new();
    let mut hits = Vec::new();
    // Use the same visible and audible intervals as playback. Linked A1
    // partners share their picture's source and must never duplicate its cues.
    let (video, voice);
    let (v1, a2) = if let Some(plan) = playback {
        (&plan.v1, &plan.a2)
    } else {
        video = cut.track_spans("v1");
        voice = cut.track_spans("a2");
        (&video, &voice)
    };
    for &(start, end, clip_index) in v1.iter().chain(a2) {
        let clip = &cut.clips[clip_index];
        if !uses_sidecar(clip) || crate::nesting::child_dir(&clip.asset_rel_path).is_some() {
            continue; // A nested clip brings its own captions.
        }
        let source = cache.entry(&clip.asset_rel_path).or_insert_with(|| {
            project::inside(root, &clip.asset_rel_path)
                .ok()
                .and_then(|p| manifest::load_sidecar_srt(&p))
                .map(|s| parse_srt(&s))
                .unwrap_or_default()
        });
        if source.is_empty() {
            continue;
        }
        // The same file can occur in several clips. A higher priority V1
        // shot can also split one occurrence into multiple visible fragments.
        let fragment = fragments.entry(&clip.id).or_insert(0usize);
        let at = |t| clip.start_sec + (t - clip.in_sec);
        SourceCue::intersect(source, 0, start, end, at, &mut hits);
        // V1 spans are ordered and disjoint. Only sort this fragment's hits,
        // preserving file order when the trim makes multiple starts coincide.
        hits.sort_unstable_by(|&a, &b| {
            let a = &source[a];
            let b = &source[b];
            start
                .max(at(a.start_sec))
                .total_cmp(&start.max(at(b.start_sec)))
                .then(a.ordinal.cmp(&b.ordinal))
        });
        for index in hits.drain(..) {
            let cue = &source[index];
            let start_sec = start.max(at(cue.start_sec));
            let end_sec = end.min(at(cue.end_sec));
            if end_sec - start_sec > 1e-9 {
                track.cues.push(SubtitleCue {
                    id: format!("srt:{}:{fragment}:{}", clip.id, cue.ordinal),
                    start_sec,
                    end_sec,
                    text: cue.text.clone(),
                    ..Default::default()
                });
            }
        }
        *fragment += 1;
    }
    if !a2.is_empty() && !v1.is_empty() {
        track
            .cues
            .sort_by(|a, b| a.start_sec.total_cmp(&b.start_sec));
    }
    track
}

#[cfg(test)]
mod tests;
