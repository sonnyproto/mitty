use mitty_timeline::playback::{visible_spans, GainEnvelope, Span};
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    ops::{Deref, DerefMut},
    sync::Arc,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MediaKind {
    Video,
    Image,
    Audio,
}

impl MediaKind {
    pub fn as_str(&self) -> &'static str {
        match self {
            MediaKind::Video => "video",
            MediaKind::Image => "image",
            MediaKind::Audio => "audio",
        }
    }

    pub fn from_str(s: &str) -> Self {
        match s {
            "image" => MediaKind::Image,
            "audio" => MediaKind::Audio,
            _ => MediaKind::Video,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AssetStatus {
    Pending,
    ThumbReady,
    Ready,
    Error,
}

impl AssetStatus {
    pub fn as_str(&self) -> &'static str {
        match self {
            AssetStatus::Pending => "pending",
            AssetStatus::ThumbReady => "thumb_ready",
            AssetStatus::Ready => "ready",
            AssetStatus::Error => "error",
        }
    }

    pub fn from_str(s: &str) -> Self {
        match s {
            "thumb_ready" => AssetStatus::ThumbReady,
            "ready" => AssetStatus::Ready,
            "error" => AssetStatus::Error,
            _ => AssetStatus::Pending,
        }
    }
}

pub type AssetTags = BTreeMap<String, String>;

pub(crate) fn tag_text(text: &str) -> Result<&str, String> {
    let text = text.trim();
    if text.is_empty() {
        return Err("Image tag keys and values cannot be blank.".into());
    }
    Ok(text)
}

pub(crate) fn tag_key(key: &str) -> Result<&str, String> {
    if key.contains('=') {
        return Err("Image tag keys cannot contain '='.".into());
    }
    tag_text(key)
}

pub(crate) fn normalized_tags(tags: AssetTags) -> Result<AssetTags, String> {
    let mut result = AssetTags::new();
    for (key, value) in tags {
        let key = tag_key(&key)?;
        let value = tag_text(&value)?;
        if result.insert(key.to_owned(), value.to_owned()).is_some() {
            return Err(format!("Duplicate image tag key: {key}"));
        }
    }
    Ok(result)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Asset {
    pub id: String,
    pub rel_path: String,
    pub name: String,
    pub media_kind: MediaKind,
    pub status: AssetStatus,
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub duration_ms: Option<u64>,
    pub fps: Option<f64>,
    pub size_bytes: u64,
    pub mtime_ms: i64,
    pub thumb_file: Option<String>,
    pub audio_file: Option<String>,
    pub waveform: Option<Vec<f32>>,
    pub canvas_x: f64,
    pub canvas_y: f64,
    pub picked: bool,
    #[serde(default)]
    pub reference_rejected: bool,
    #[serde(default)]
    pub tags: AssetTags,
    pub note: String,
    pub srt_text: Option<String>,
    pub error: Option<String>,
}

/// Editorial metadata persisted in plain-text `.mitty/board.yaml`
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct AssetEditorial {
    // Retain extension fields written by agents and newer compatible editors.
    #[serde(flatten, default)]
    pub extra: BTreeMap<String, serde_json::Value>,
    pub x: f64,
    pub y: f64,
    #[serde(default)]
    pub picked: bool,
    // Old boards and new imports are core references by default. Keep this
    // independent of take selection and starred voices.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub reference_rejected: bool,
    #[serde(default, skip_serializing_if = "AssetTags::is_empty")]
    pub tags: AssetTags,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub note: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pool: Option<Generation>,
}

/// Authored metadata follows the source through renames and legacy act moves.
/// The episode UUID distinguishes moving a source to a different pool.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Generation {
    pub episode: String,
    pub number: u32,
    pub title: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub model: String,
    pub group: u32,
    pub version: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub position: Option<[f64; 2]>,
    #[serde(flatten, default)]
    pub extra: BTreeMap<String, serde_json::Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BoardManifest {
    // Retain extension fields written by agents and newer compatible editors.
    #[serde(flatten, default)]
    pub extra: BTreeMap<String, serde_json::Value>,
    #[serde(default = "default_version")]
    pub version: u32,
    #[serde(default)]
    pub assets: BTreeMap<String, AssetEditorial>,
    /// Last number issued per episode UUID, including deleted originals.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub pool_counters: BTreeMap<String, u32>,
}

fn default_version() -> u32 {
    1
}

impl Default for BoardManifest {
    fn default() -> Self {
        Self {
            version: 1,
            extra: BTreeMap::new(),
            assets: BTreeMap::new(),
            pool_counters: BTreeMap::new(),
        }
    }
}

/// An edit owns its candidate and shares every untouched clip with readers.
/// Keep the wrapper transparent in both the YAML and the JSON revision.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(transparent)]
pub struct TimelineClip(Arc<ClipData>);

impl TimelineClip {
    pub(crate) fn shares_data(&self, other: &Self) -> bool {
        Arc::ptr_eq(&self.0, &other.0)
    }
}

impl From<ClipData> for TimelineClip {
    fn from(clip: ClipData) -> Self {
        Self(Arc::new(clip))
    }
}

impl Deref for TimelineClip {
    type Target = ClipData;

    fn deref(&self) -> &ClipData {
        &self.0
    }
}

impl DerefMut for TimelineClip {
    fn deref_mut(&mut self) -> &mut ClipData {
        Arc::make_mut(&mut self.0)
    }
}

impl PartialEq for TimelineClip {
    fn eq(&self, other: &Self) -> bool {
        self.shares_data(other) || self.0 == other.0
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClipData {
    #[serde(default, skip_serializing_if = "crate::layers::Composition::empty")]
    pub composition: crate::layers::Composition,
    // Retain extension fields written by agents and newer compatible editors.
    #[serde(flatten, default)]
    pub extra: BTreeMap<String, serde_json::Value>,
    pub id: String,
    /// "v1", "a1", or "a2"
    pub track: String,
    /// Shared link group id between paired video + audio clips (None if unlinked)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub link_id: Option<String>,
    pub asset_id: String,
    pub asset_rel_path: String,
    pub start_sec: f64,
    pub in_sec: f64,
    pub duration_sec: f64,
    // Fades belong to this clip, even when its position is linked to a partner.
    #[serde(default, skip_serializing_if = "is_zero")]
    pub fade_in_sec: f64,
    #[serde(default, skip_serializing_if = "is_zero")]
    pub fade_out_sec: f64,
    /// Decibels above or below the source, on sound clips only.
    #[serde(default, skip_serializing_if = "is_zero")]
    pub volume_db: f64,
    /// Silent for now. The volume above stays for later.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub muted: bool,
    /// This block plays another clip through to its end, however long it gets.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub to_end: bool,
}

fn is_zero(value: &f64) -> bool {
    *value == 0.0
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CutTimeline {
    // Retain extension fields written by agents and newer compatible editors.
    #[serde(flatten, default)]
    pub extra: Arc<BTreeMap<String, serde_json::Value>>,
    #[serde(default = "default_version")]
    pub version: u32,
    #[serde(default)]
    pub clips: Vec<TimelineClip>,
    /// Absent follows V1 sidecars. An authored empty track stays empty.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub subtitles: Option<Arc<crate::subtitles::SubtitleTrack>>,
}

impl PartialEq for CutTimeline {
    fn eq(&self, other: &Self) -> bool {
        self.same_metadata(other) && self.clips == other.clips
    }
}

impl Default for CutTimeline {
    fn default() -> Self {
        Self {
            version: 1,
            extra: Default::default(),
            clips: Vec::new(),
            subtitles: None,
        }
    }
}

pub(crate) type GainEnvelopes = BTreeMap<String, GainEnvelope>;

/// Derived for a particular cut snapshot. Indices address its clips directly.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PlaybackPlan {
    pub duration_sec: f64,
    pub v1: Vec<Span>,
    pub a1: Vec<Span>,
    pub a2: Vec<Span>,
    // Nested clips can bring more voices than A1 and A2. Authored cuts cannot.
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub voices: BTreeMap<String, Vec<Span>>,
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub envelopes: GainEnvelopes,
}

impl CutTimeline {
    /// The clip writer may reuse these fields verbatim only if neither was
    /// replaced. Pointer equality also distinguishes signed zeros in extras.
    pub(crate) fn shares_metadata(&self, other: &Self) -> bool {
        self.version == other.version
            && Arc::ptr_eq(&self.extra, &other.extra)
            && match (&self.subtitles, &other.subtitles) {
                (None, None) => true,
                (Some(a), Some(b)) => Arc::ptr_eq(a, b),
                _ => false,
            }
    }

    pub(crate) fn same_metadata(&self, other: &Self) -> bool {
        self.shares_metadata(other)
            || (self.version == other.version
                && self.extra == other.extra
                && self.subtitles == other.subtitles)
    }

    pub(crate) fn track_spans(&self, track: &str) -> Vec<Span> {
        visible_spans(
            self.clips
                .iter()
                .enumerate()
                .filter(|(_, c)| c.track == track)
                .map(|(index, c)| (c.start_sec, c.start_sec + c.duration_sec, index)),
        )
    }

    pub(crate) fn playback_plan(&self) -> PlaybackPlan {
        PlaybackPlan {
            duration_sec: self.duration_sec(),
            v1: self.track_spans("v1"),
            a1: self.track_spans("a1"),
            a2: self.track_spans("a2"),
            voices: self.sound_tracks()[2..]
                .iter()
                .map(|track| ((*track).to_owned(), self.track_spans(track)))
                .collect(),
            envelopes: self
                .clips
                .iter()
                .filter_map(|clip| {
                    let points = clip.timing().gain_envelope();
                    (!points.is_empty()).then(|| (clip.id.clone(), points))
                })
                .collect(),
        }
    }

    /// Every sound lane, in mixing order.
    pub(crate) fn sound_tracks(&self) -> Vec<&str> {
        let mut tracks = vec!["a1", "a2"];
        let more: std::collections::BTreeSet<_> = self
            .clips
            .iter()
            .map(|clip| clip.track.as_str())
            .filter(|track| !matches!(*track, "v1" | "a1" | "a2"))
            .collect();
        tracks.extend(more);
        tracks
    }

    pub fn duration_sec(&self) -> f64 {
        self.clips
            .iter()
            .map(|c| c.start_sec + c.duration_sec)
            .fold(0., f64::max)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EpisodeInfo {
    pub id: String,
    pub label: String,
    pub acts: Vec<String>,
    /// True when the project puts `acts/` directly at root without `episodes/`
    pub implicit_root: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ProjectStructure {
    pub characters: Vec<String>,
    #[serde(alias = "environments")]
    pub locations: Vec<String>,
    #[serde(default)]
    pub props: Vec<String>,
    pub episodes: Vec<EpisodeInfo>,
    pub has_unsorted: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PipelineStats {
    pub total: usize,
    pub ready: usize,
    pub thumb_ready: usize,
    pub pending: usize,
    pub errored: usize,
    pub rss_mb: f64,
    pub project_root: Option<String>,
    pub watching: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectSnapshot {
    pub project_root: String,
    pub project_key: String,
    pub structure: ProjectStructure,
    pub assets: Vec<Asset>,
    pub stats: PipelineStats,
}

pub fn asset_id_for_rel_path(rel_path: &str) -> String {
    let hash = blake3::hash(rel_path.as_bytes());
    hash.to_hex()[..16].to_string()
}
