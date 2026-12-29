//! A clip can play other clips. Its cut stores one block per child, whose
//! source is the child's own cut.yaml. Playback and export use a flattened
//! program derived from the current children. It is never written back.
use crate::{
    edit, manifest,
    models::{
        asset_id_for_rel_path, Asset, AssetStatus, CutTimeline, EpisodeInfo, MediaKind,
        PlaybackPlan, TimelineClip,
    },
    project,
    subtitles::{self, SubtitleCue, SubtitleTrack},
};
use mitty_timeline::{
    playback::{combined_envelope, Gain},
    rounded, MIN_DURATION,
};
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    path::Path,
    sync::Arc,
};

pub(crate) mod group;

const FILE: &str = "/cut.yaml";
// Repeated clips multiply at every level. Stop well before a small project
// file can exhaust the monitor or an ffmpeg command line.
const MAX_PIECES: usize = 20_000;
const EPSILON: f64 = 0.0005;

/// The folder of the clip that a timeline block plays. None for ordinary media.
pub(crate) fn child_dir(rel: &str) -> Option<&str> {
    let dir = rel.strip_suffix(FILE)?;
    let mut parts = dir.split('/');
    let valid = match (parts.next(), parts.next(), parts.next(), parts.next()) {
        (Some("acts"), Some(_), None, None) => true,
        (Some("episodes"), Some(_), Some("acts"), Some(_)) => parts.next().is_none(),
        _ => false,
    };
    valid.then_some(dir)
}

pub(crate) fn source(ep: &EpisodeInfo, name: &str) -> String {
    format!("{}{FILE}", project::act_dir(ep, name))
}

/// The current episode's clip played by this source.
pub(crate) fn child_name<'a>(ep: &'a EpisodeInfo, rel: &str) -> Option<&'a str> {
    child_dir(rel)?;
    ep.acts
        .iter()
        .find(|name| source(ep, name) == rel)
        .map(String::as_str)
}

pub(crate) fn label(rel: &str) -> &str {
    child_dir(rel)
        .and_then(|dir| dir.rsplit('/').next())
        .unwrap_or(rel)
}

pub(crate) fn has_children(cut: &CutTimeline) -> bool {
    cut.clips
        .iter()
        .any(|clip| child_dir(&clip.asset_rel_path).is_some())
}

/// Direct children in timeline order, without repeats.
pub(crate) fn children(cut: &CutTimeline) -> Vec<&str> {
    let mut blocks: Vec<_> = cut
        .clips
        .iter()
        .filter(|clip| child_dir(&clip.asset_rel_path).is_some())
        .collect();
    blocks.sort_by(|a, b| a.start_sec.total_cmp(&b.start_sec));
    let mut seen = HashSet::new();
    blocks
        .into_iter()
        .map(|clip| clip.asset_rel_path.as_str())
        .filter(|rel| seen.insert(*rel))
        .collect()
}

/// The edit engine only needs a source's path, kind and length.
pub(crate) fn as_asset(rel: &str, duration_sec: f64) -> Asset {
    Asset {
        id: asset_id_for_rel_path(rel),
        rel_path: rel.to_owned(),
        name: label(rel).to_owned(),
        media_kind: MediaKind::Video,
        status: AssetStatus::Ready,
        width: None,
        height: None,
        // An empty clip has no length of its own yet.
        duration_ms: (duration_sec > 0.).then(|| (duration_sec * 1000.).round() as u64),
        fps: None,
        size_bytes: 0,
        mtime_ms: 0,
        thumb_file: None,
        audio_file: None,
        waveform: None,
        canvas_x: 0.,
        canvas_y: 0.,
        picked: false,
        reference_rejected: false,
        tags: Default::default(),
        note: String::new(),
        srt_text: None,
        error: None,
    }
}

/// Clips that no other clip plays, in project order. A hand-written loop has
/// no outermost clip, so keep its first member visible.
pub(crate) fn top_level(names: &[String], children: &HashMap<String, Vec<String>>) -> Vec<String> {
    let inside: HashSet<&String> = children
        .iter()
        .flat_map(|(name, inner)| inner.iter().filter(move |child| *child != name))
        .collect();
    let mut reached = HashSet::new();
    let mut result = HashSet::new();
    let mut open = |name: &String| {
        if !reached.insert(name.clone()) {
            return false;
        }
        let mut next = vec![name.clone()];
        while let Some(name) = next.pop() {
            for child in children.get(&name).into_iter().flatten() {
                if reached.insert(child.clone()) {
                    next.push(child.clone());
                }
            }
        }
        true
    };
    for outer in [true, false] {
        for name in names {
            if inside.contains(name) != outer && open(name) {
                result.insert(name.clone());
            }
        }
    }
    names
        .iter()
        .filter(|name| result.contains(*name))
        .cloned()
        .collect()
}

/// A block that reaches the end of its clip keeps reaching it. Later items on
/// the timeline make room, along with their linked partners and authored S1.
pub(crate) fn settle(cut: &mut CutTimeline, length: impl Fn(&str) -> Option<f64>) {
    let mut blocks: Vec<_> = (0..cut.clips.len())
        .filter(|&i| {
            let clip = &cut.clips[i];
            clip.to_end && child_dir(&clip.asset_rel_path).is_some()
        })
        .collect();
    blocks.sort_by(|&a, &b| cut.clips[a].start_sec.total_cmp(&cut.clips[b].start_sec));
    for i in blocks {
        let clip = &cut.clips[i];
        let Some(total) = length(&clip.asset_rel_path).filter(|total| *total > 0.) else {
            continue;
        };
        let duration = rounded(total - clip.in_sec).max(MIN_DURATION);
        let delta = rounded(duration - clip.duration_sec);
        if delta == 0. {
            continue;
        }
        let end = clip.start_sec + clip.duration_sec;
        let picture = clip.track == "v1";
        cut.clips[i].resize(duration);
        // The linked A1 has the same source. Only the picture moves the rest.
        if picture {
            ripple(cut, i, end, delta);
        }
    }
}

fn ripple(cut: &mut CutTimeline, block: usize, from: f64, delta: f64) {
    let owner = cut.clips[block].clone();
    let mut anchors = HashMap::new();
    for clip in cut.clips.iter().filter(|clip| clip.track == "v1") {
        if let Some(link) = &clip.link_id {
            anchors.insert(link.clone(), clip.start_sec);
        }
    }
    let moving: Vec<_> = (0..cut.clips.len())
        .filter(|&i| {
            let clip = &cut.clips[i];
            // A J-cut starts before its picture and still belongs to it.
            let anchor = clip.link_id.as_ref().and_then(|link| anchors.get(link));
            i != block
                && !edit::same_group(&owner, clip)
                && *anchor.unwrap_or(&clip.start_sec) >= from - EPSILON
        })
        .collect();
    let first = moving
        .iter()
        .map(|&i| cut.clips[i].start_sec)
        .fold(f64::INFINITY, f64::min);
    let shift = delta.max(-first);
    for i in moving {
        let clip = &mut cut.clips[i];
        clip.start_sec = rounded(clip.start_sec + shift);
    }
    if cut
        .subtitles
        .as_ref()
        .is_some_and(|track| track.cues.iter().any(|c| c.start_sec >= from - EPSILON))
    {
        for cue in &mut Arc::make_mut(cut.subtitles.as_mut().unwrap()).cues {
            if cue.start_sec >= from - EPSILON {
                cue.start_sec = rounded((cue.start_sec + delta).max(0.));
                cue.end_sec = rounded(cue.end_sec + delta).max(cue.start_sec);
            }
        }
    }
}

/// Media only, with every clip opened. Each piece is visible in full, so its
/// lane needs no further overlap rules. A child's second voice may need a
/// lane beyond A2 when the outer timeline already has sound there.
#[derive(Debug, PartialEq)]
pub(crate) struct Program {
    pub cut: CutTimeline,
    pub playback: PlaybackPlan,
    pub gains: BTreeMap<String, Vec<Gain>>,
    pub problems: Vec<String>,
}

impl Program {
    pub(crate) fn check(&self) -> Result<(), String> {
        match self.problems.first() {
            Some(problem) => Err(problem.clone()),
            None => edit::validate_program(&self.cut),
        }
    }

    pub(crate) fn new(
        cut: CutTimeline,
        gains: BTreeMap<String, Vec<Gain>>,
        problems: Vec<String>,
        duration_sec: f64,
    ) -> Self {
        let mut playback = cut.playback_plan();
        playback.duration_sec = duration_sec;
        for clip in &cut.clips {
            if let Some(gains) = gains.get(&clip.id) {
                let points = combined_envelope(gains, clip.duration_sec);
                if !points.is_empty() {
                    playback.envelopes.insert(clip.id.clone(), points);
                }
            }
        }
        Self {
            cut,
            playback,
            gains,
            problems,
        }
    }
}

#[derive(Clone)]
struct Piece {
    clip: TimelineClip,
    gains: Vec<Gain>,
}

impl Piece {
    fn end(&self) -> f64 {
        self.clip.start_sec + self.clip.duration_sec
    }

    /// The part inside a window of the child's own time, on the outer clock.
    fn window(&self, from: f64, to: f64, start: f64, prefix: &str) -> Option<Self> {
        let begin = self.clip.start_sec.max(from);
        let duration = self.end().min(to) - begin;
        if duration <= 1e-6 {
            return None;
        }
        let skipped = begin - self.clip.start_sec;
        let mut piece = self.clone();
        let clip = &mut *piece.clip;
        clip.id.insert_str(0, prefix);
        clip.start_sec = (start + begin - from).max(0.);
        clip.in_sec += skipped;
        clip.duration_sec = duration;
        for gain in &mut piece.gains {
            gain.offset_sec += skipped;
        }
        Some(piece)
    }
}

/// Lanes are V1, A1, A2, then as many extra voices as the children need.
#[derive(Default)]
struct Flat {
    lanes: Vec<Vec<Piece>>,
    captions: SubtitleTrack,
    problems: Vec<String>,
}

type Read<'a> = Box<dyn FnMut(&Path) -> Result<Arc<CutTimeline>, String> + 'a>;

pub(crate) struct Resolver<'a> {
    root: &'a Path,
    read: Read<'a>,
    settled: HashMap<String, Result<Arc<CutTimeline>, String>>,
    flat: HashMap<String, Arc<Flat>>,
    // Clips being opened, outermost first.
    path: Vec<String>,
}

impl<'a> Resolver<'a> {
    pub(crate) fn new(
        root: &'a Path,
        read: impl FnMut(&Path) -> Result<Arc<CutTimeline>, String> + 'a,
    ) -> Self {
        Self {
            root,
            read: Box::new(read),
            settled: HashMap::new(),
            flat: HashMap::new(),
            path: Vec::new(),
        }
    }

    fn within<T>(&mut self, rel: &str, open: impl FnOnce(&mut Self) -> T) -> Result<T, String> {
        if self.path.iter().any(|outer| outer == rel) {
            return Err(format!("“{}” cannot contain itself.", label(rel)));
        }
        self.path.push(rel.to_owned());
        let result = open(self);
        self.path.pop();
        Ok(result)
    }

    /// The child's cut with its own blocks at their current lengths.
    pub(crate) fn child(&mut self, rel: &str) -> Result<Arc<CutTimeline>, String> {
        if let Some(saved) = self.settled.get(rel) {
            return saved.clone();
        }
        let result = self.within(rel, |this| {
            let dir = child_dir(rel).ok_or("expected a clip from this project")?;
            if !project::inside(this.root, dir)?.is_dir() {
                return Err(format!("The clip “{}” is missing.", label(rel)));
            }
            let cut = (this.read)(&project::inside(this.root, rel)?)?;
            edit::validate(&cut).map_err(|e| format!("{}: {e}", label(rel)))?;
            Ok(this.settle(cut))
        })?;
        self.settled.insert(rel.to_owned(), result.clone());
        result
    }

    /// Resolve an outer cut. Name its own source to recognize a loop.
    pub(crate) fn open(&mut self, rel: Option<&str>, cut: Arc<CutTimeline>) -> Arc<CutTimeline> {
        match rel {
            Some(rel) => self.within(rel, |this| this.settle(cut.clone())),
            None => Ok(self.settle(cut.clone())),
        }
        .unwrap_or(cut)
    }

    fn settle(&mut self, cut: Arc<CutTimeline>) -> Arc<CutTimeline> {
        let following: HashSet<_> = cut
            .clips
            .iter()
            .filter(|clip| clip.to_end)
            .map(|clip| clip.asset_rel_path.as_str())
            .filter(|rel| child_dir(rel).is_some())
            .collect();
        if following.is_empty() {
            return cut;
        }
        // A missing clip keeps the space it had.
        let lengths: HashMap<_, _> = following
            .into_iter()
            .filter_map(|rel| Some((rel, self.child(rel).ok()?.duration_sec())))
            .collect();
        let mut next = (*cut).clone();
        settle(&mut next, |rel| lengths.get(rel).copied());
        if next.clips == cut.clips {
            cut
        } else {
            Arc::new(next)
        }
    }

    /// Lengths used to settle a cut inside an edit, while the editor holds it.
    pub(crate) fn lengths(&mut self, cut: &CutTimeline) -> HashMap<String, f64> {
        children(cut)
            .into_iter()
            .filter_map(|rel| Some((rel.to_owned(), self.child(rel).ok()?.duration_sec())))
            .collect()
    }

    pub(crate) fn program(&mut self, rel: Option<&str>, cut: &CutTimeline) -> Program {
        let flat = match rel {
            Some(rel) => self.within(rel, |this| this.flatten(cut)),
            None => Ok(self.flatten(cut)),
        }
        .unwrap_or_default();
        let mut result = CutTimeline {
            subtitles: Some(Arc::new(flat.captions)),
            ..Default::default()
        };
        let mut gains = BTreeMap::new();
        for (lane, pieces) in flat.lanes.into_iter().enumerate() {
            let track = match lane {
                0 => "v1".to_owned(),
                n => format!("a{n}"),
            };
            for mut piece in pieces {
                piece.clip.track.clone_from(&track);
                if !piece.gains.is_empty() {
                    gains.insert(piece.clip.id.clone(), piece.gains);
                }
                result.clips.push(piece.clip);
            }
        }
        Program::new(result, gains, flat.problems, cut.duration_sec())
    }

    /// The first picture in the clip, however deep it is.
    pub(crate) fn first_video(&mut self, rel: &str) -> Option<String> {
        let flat = self.flat(rel).ok()?;
        let pieces = flat.lanes.first()?;
        let first = pieces
            .iter()
            .min_by(|a, b| a.clip.start_sec.total_cmp(&b.clip.start_sec))?;
        Some(first.clip.asset_id.clone())
    }

    fn flat(&mut self, rel: &str) -> Result<Arc<Flat>, String> {
        if let Some(flat) = self.flat.get(rel) {
            return Ok(flat.clone());
        }
        let cut = self.child(rel)?;
        let flat = Arc::new(self.within(rel, |this| this.flatten(&cut))?);
        self.flat.insert(rel.to_owned(), flat.clone());
        Ok(flat)
    }

    fn flatten(&mut self, cut: &CutTimeline) -> Flat {
        let mut flat = Flat {
            lanes: vec![Vec::new(); 3],
            captions: subtitles::effective(self.root, cut),
            problems: Vec::new(),
        };
        let mut count = 0;
        let mut extra: Vec<Vec<Piece>> = Vec::new();
        for (lane, track) in ["v1", "a1", "a2"].into_iter().enumerate() {
            let mut seen: HashMap<usize, usize> = HashMap::new();
            for (start, end, index) in cut.track_spans(track) {
                let item = &cut.clips[index];
                let part = seen.entry(index).or_default();
                let prefix = format!("{}:{}~{part}/", item.id.len(), item.id);
                *part += 1;
                let envelope = item.timing().gain_envelope();
                let own_gain = |at: f64| {
                    (!envelope.is_empty()).then(|| Gain {
                        points: envelope.clone(),
                        offset_sec: at - item.start_sec,
                    })
                };
                let from = item.in_sec + start - item.start_sec;
                if child_dir(&item.asset_rel_path).is_none() {
                    let mut clip = item.clone();
                    if start != item.start_sec || end != item.start_sec + item.duration_sec {
                        clip.id = prefix + &item.id;
                        clip.start_sec = start;
                        clip.in_sec = from;
                        clip.duration_sec = end - start;
                    }
                    clip.link_id = None;
                    clip.fade_in_sec = 0.;
                    clip.fade_out_sec = 0.;
                    clip.volume_db = 0.;
                    clip.muted = false;
                    flat.lanes[lane].push(Piece {
                        clip,
                        gains: own_gain(start).into_iter().collect(),
                    });
                    count += 1;
                    continue;
                }
                let child = match self.flat(&item.asset_rel_path) {
                    Ok(child) => child,
                    Err(problem) => {
                        if !flat.problems.contains(&problem) {
                            flat.problems.push(problem);
                        }
                        continue;
                    }
                };
                for problem in &child.problems {
                    if !flat.problems.contains(problem) {
                        flat.problems.push(problem.clone());
                    }
                }
                let to = from + end - start;
                let mut open = |pieces: &[Piece]| -> Vec<Piece> {
                    let mut opened: Vec<_> = pieces
                        .iter()
                        .filter_map(|piece| piece.window(from, to, start, &prefix))
                        .collect();
                    for piece in &mut opened {
                        piece.gains.extend(own_gain(piece.clip.start_sec));
                    }
                    count += opened.len();
                    opened
                };
                if lane == 0 {
                    flat.lanes[0].extend(open(&child.lanes[0]));
                    if cut.subtitles.is_none() {
                        project_captions(&mut flat.captions, &child, from, to, start, &prefix);
                    }
                } else {
                    flat.lanes[lane].extend(open(&child.lanes[1]));
                    extra.extend(
                        child.lanes[2..]
                            .iter()
                            .map(|pieces| open(pieces))
                            .filter(|pieces| !pieces.is_empty()),
                    );
                }
                if count > MAX_PIECES {
                    flat.problems
                        .push("These nested clips repeat too many times to play.".into());
                    return flat;
                }
            }
        }
        // Reuse A2 wherever the outer timeline leaves it free.
        for pieces in extra {
            let free = |lane: &[Piece]| {
                pieces.iter().all(|a| {
                    lane.iter().all(|b| {
                        a.end() <= b.clip.start_sec + 1e-6 || b.end() <= a.clip.start_sec + 1e-6
                    })
                })
            };
            match (2..flat.lanes.len()).find(|&lane| free(&flat.lanes[lane])) {
                Some(lane) => flat.lanes[lane].extend(pieces),
                None => flat.lanes.push(pieces),
            }
        }
        for lane in &mut flat.lanes {
            lane.sort_by(|a, b| a.clip.start_sec.total_cmp(&b.clip.start_sec));
        }
        flat.captions
            .cues
            .sort_by(|a, b| a.start_sec.total_cmp(&b.start_sec));
        flat
    }
}

fn project_captions(
    captions: &mut SubtitleTrack,
    child: &Flat,
    from: f64,
    to: f64,
    start: f64,
    prefix: &str,
) {
    for cue in &child.captions.cues {
        let (begin, end) = (cue.start_sec.max(from), cue.end_sec.min(to));
        if end - begin <= 1e-9 {
            continue;
        }
        captions.cues.push(SubtitleCue {
            id: format!("{prefix}{}", cue.id),
            start_sec: start + begin - from,
            end_sec: start + end - from,
            style: Some(
                cue.style
                    .clone()
                    .unwrap_or_else(|| child.captions.style.clone()),
            ),
            ..cue.clone()
        });
    }
}

/// Would playing `inner` inside `outer` make a clip contain itself?
pub(crate) fn makes_loop(root: &Path, outer: &str, inner: &str) -> Result<bool, String> {
    let mut seen = HashSet::new();
    let mut next = vec![inner.to_owned()];
    while let Some(rel) = next.pop() {
        if rel == outer {
            return Ok(true);
        }
        if seen.insert(rel.clone()) {
            let cut = manifest::read_cut_file(&project::inside(root, &rel)?)?;
            next.extend(children(&cut).into_iter().map(str::to_owned));
        }
    }
    Ok(false)
}

#[cfg(test)]
mod tests;
