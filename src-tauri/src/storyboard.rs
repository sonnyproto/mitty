//! A storyboard is an ordered set of stills and directing notes owned by one
//! act. Numbers and start times are derived from list order by the viewer.
mod reference;
use crate::{
    manifest, media,
    models::{EpisodeInfo, MediaKind},
    project,
    worker::ProjectRuntime,
};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, HashMap, HashSet, VecDeque},
    fs,
    path::{Path, PathBuf},
};

pub const FILE: &str = "storyboard.json";
type Extensions = BTreeMap<String, serde_json::Value>;

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, clap::ValueEnum)]
#[serde(rename_all = "lowercase")]
pub enum Frame {
    Start,
    End,
}

#[derive(Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
enum Tool {
    Pen,
    Arrow,
}

#[derive(Serialize, Deserialize, PartialEq)]
struct Mark {
    frame: Frame,
    tool: Tool,
    color: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    width: Option<f64>,
    points: Vec<[f64; 2]>,
}

impl Mark {
    fn validate(&self) -> Result<(), String> {
        if !self
            .color
            .strip_prefix('#')
            .is_some_and(|rgb| rgb.len() == 6 && rgb.bytes().all(|c| c.is_ascii_hexdigit()))
        {
            return Err("Choose a storyboard brush color in #RRGGBB format.".into());
        }
        if !(1.0..=16.0).contains(&self.width.unwrap_or(4.0)) {
            return Err("Storyboard brush width must be between 1 and 16.".into());
        }
        if !(1..=4096).contains(&self.points.len())
            || !self
                .points
                .iter()
                .flatten()
                .all(|v| (0.0..=1.0).contains(v))
        {
            return Err(
                "Each mark needs 1 to 4096 image points with coordinates from 0 to 1.".into(),
            );
        }
        Ok(())
    }
}

#[derive(Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct StoryboardShot {
    id: String,
    #[serde(default)]
    title: String,
    image_path: Option<String>,
    duration_ms: u32,
    #[serde(default)]
    camera: String,
    #[serde(default)]
    action: String,
    #[serde(default)]
    sound: String,
    #[serde(default)]
    notes: String,
    // Coordinates place the card on the canvas. Only array order sets timing.
    #[serde(skip_serializing_if = "Option::is_none")]
    canvas_x: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    canvas_y: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    end_image_path: Option<String>,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    dialogue: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    scene: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    marks: Vec<Mark>,
    #[serde(flatten)]
    extra: Extensions,
}

impl StoryboardShot {
    fn frames(&self) -> [Option<&str>; 2] {
        [self.image_path.as_deref(), self.end_image_path.as_deref()]
    }
}

fn image_path(rt: &ProjectRuntime, ep: &EpisodeInfo, path: &str) -> Result<PathBuf, String> {
    if !project::in_pool(ep, path) && !project::is_library_image(path, MediaKind::Image) {
        return Err(
            "Choose an image from the clip’s Generation Pool or the shared library.".into(),
        );
    }
    project::inside(&rt.root, path)
}

fn checked_image(rt: &ProjectRuntime, ep: &EpisodeInfo, path: &str) -> Result<PathBuf, String> {
    let file = image_path(rt, ep, path)?;
    if !file.is_file()
        || !rt
            .db
            .get_by_rel_path(path)?
            .is_some_and(|a| a.media_kind == MediaKind::Image && !a.reference_rejected)
    {
        return Err(format!("Storyboard image is missing or rejected: {path}"));
    }
    Ok(file)
}

#[derive(Serialize)]
pub struct StoryboardView {
    revision: String,
    shots: Vec<StoryboardShot>,
}

#[derive(Serialize, Deserialize)]
struct Document {
    version: u32,
    shots: Vec<StoryboardShot>,
    #[serde(flatten)]
    extra: Extensions,
}

pub(crate) struct Storyboard {
    path: PathBuf,
    original: Option<String>,
    document: Document,
}

// Undo can put a missing or rejected frame back on its original shot even
// after the deletion was saved. Remember only displaced assignments, never
// image data. New assignments and reference preparation still require Core.
#[derive(Default)]
pub(crate) struct FrameHistory {
    revision: String,
    removed: VecDeque<(String, usize, String)>,
}

impl FrameHistory {
    fn contains(&self, shot: &str, slot: usize, path: &str) -> bool {
        self.removed
            .iter()
            .rev()
            .any(|(id, i, image)| id == shot && *i == slot && image == path)
    }

    fn remember(&mut self, displaced: Vec<(String, usize, String)>) {
        const LIMIT: usize = 1024;
        for entry in displaced {
            if self.removed.len() == LIMIT {
                self.removed.pop_front();
            }
            self.removed.push_back(entry);
        }
    }
}

fn read_file(path: &Path) -> Result<Option<String>, String> {
    match path.symlink_metadata() {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Ok(meta) if meta.is_file() => fs::read_to_string(path)
            .map(Some)
            .map_err(|e| format!("Cannot read {}: {e}", path.display())),
        _ => Err(format!("Cannot read storyboard at {}", path.display())),
    }
}

fn validate(shots: &[StoryboardShot]) -> Result<(), String> {
    let mut ids = HashSet::new();
    let mut points = 0;
    for shot in shots {
        if shot.id.trim().is_empty() || !ids.insert(&shot.id) {
            return Err("Storyboard shots need unique nonempty IDs.".into());
        }
        if shot.duration_ms == 0 {
            return Err("Shot durationMs must be a positive integer.".into());
        }
        match (shot.canvas_x, shot.canvas_y) {
            (None, None) => {}
            (Some(x), Some(y)) if x.is_finite() && y.is_finite() => {}
            _ => return Err("Supply both finite canvasX and canvasY, or omit both.".into()),
        }
        if shot.marks.len() > 512 {
            return Err("A storyboard shot can have up to 512 marks.".into());
        }
        for mark in &shot.marks {
            mark.validate()?;
            points += mark.points.len();
            if points > 250_000 {
                return Err("A storyboard can have up to 250,000 annotation points.".into());
            }
        }
        for path in shot.frames().into_iter().flatten() {
            project::check_relative(path)?;
            if media::classify_media(Path::new(path)) != Some(MediaKind::Image) {
                return Err(format!(
                    "Expected an image for storyboard shot {}.",
                    shot.id
                ));
            }
        }
    }
    Ok(())
}

impl Storyboard {
    pub(crate) fn read(root: &Path, ep: &EpisodeInfo, act: &str) -> Result<Self, String> {
        let path = project::inside(root, &format!("{}/{FILE}", project::act_dir(ep, act)))?;
        let original = read_file(&path)?;
        let document = match &original {
            Some(text) => serde_json::from_str::<Document>(text)
                .map_err(|e| format!("Invalid {}: {e}", path.display()))?,
            None => Document {
                version: 1,
                shots: vec![],
                extra: Extensions::new(),
            },
        };
        if document.version != 1 {
            return Err(format!(
                "Unsupported storyboard version in {}",
                path.display()
            ));
        }
        validate(&document.shots)?;
        Ok(Self {
            path,
            original,
            document,
        })
    }

    fn revision(&self) -> String {
        // Scope even an empty revision to its owner. A delayed save must never
        // land in another project with the same episode and act names.
        project::revision(&(self.path.to_string_lossy(), &self.document))
    }

    fn save(&self) -> Result<(), String> {
        let mut bytes = serde_json::to_vec_pretty(&self.document).map_err(|e| e.to_string())?;
        bytes.push(b'\n');
        if read_file(&self.path)? != self.original {
            return Err("revision conflict: storyboard changed during this edit".into());
        }
        // Older projects can expose Act 01 before it has a directory.
        let parent = self.path.parent().ok_or("Missing act directory")?;
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        manifest::atomic_write(&self.path, &bytes)
    }

    pub(crate) fn has_shots(&self) -> bool {
        !self.document.shots.is_empty()
    }

    pub(crate) fn images(&self) -> impl Iterator<Item = &str> {
        self.document
            .shots
            .iter()
            .flat_map(StoryboardShot::frames)
            .flatten()
    }

    pub(crate) fn relocate(&mut self, old: &str, new: &str, folder: bool) -> Result<(), String> {
        let mut changed = false;
        for path in self
            .document
            .shots
            .iter_mut()
            .flat_map(|s| s.image_path.iter_mut().chain(&mut s.end_image_path))
        {
            if path == old || (folder && path.starts_with(old)) {
                path.replace_range(..old.len(), new);
                changed = true;
            }
        }
        if changed {
            self.save()?;
        }
        Ok(())
    }

    fn replace(
        &mut self,
        rt: &ProjectRuntime,
        ep: &EpisodeInfo,
        mut shots: Vec<StoryboardShot>,
        history: &mut FrameHistory,
        restoring: bool,
    ) -> Result<(), String> {
        validate(&shots)?;
        let mut previous: HashMap<_, _> = self.document.shots.iter().map(|s| (&s.id, s)).collect();
        let mut checked = HashSet::new();
        let mut displaced = Vec::new();
        for shot in &mut shots {
            let old = previous.remove(&shot.id);
            if let Some(old) = old {
                for (key, value) in &old.extra {
                    shot.extra
                        .entry(key.clone())
                        .or_insert_with(|| value.clone());
                }
            }
            let before = old.map_or([None, None], |s| s.frames());
            for (slot, (frame, prior)) in shot.frames().into_iter().zip(before).enumerate() {
                if frame == prior {
                    continue;
                }
                if let Some(image) = prior {
                    displaced.push((shot.id.clone(), slot, image.to_owned()));
                }
                let Some(path) = frame else { continue };
                // Check each assignment separately, allowing unchanged frames
                // to go offline or become rejected even if the other changes.
                if checked.contains(path) {
                    continue;
                }
                if restoring && history.contains(&shot.id, slot, path) {
                    image_path(rt, ep, path)?;
                    continue;
                }
                checked_image(rt, ep, path)?;
                checked.insert(path);
            }
        }
        if self.document.shots != shots {
            for shot in previous.into_values() {
                for (slot, frame) in shot.frames().into_iter().enumerate() {
                    if let Some(image) = frame {
                        displaced.push((shot.id.clone(), slot, image.to_owned()));
                    }
                }
            }
            self.document.shots = shots;
            self.save()?;
            history.remember(displaced);
        }
        Ok(())
    }
}

impl ProjectRuntime {
    pub fn storyboard(
        &self,
        episode_id: Option<&str>,
        act_id: Option<&str>,
        change: Option<(Vec<StoryboardShot>, Option<&str>)>,
    ) -> Result<StoryboardView, String> {
        self.edit_storyboard(episode_id, act_id, change, false)
    }

    pub(crate) fn edit_storyboard(
        &self,
        episode_id: Option<&str>,
        act_id: Option<&str>,
        change: Option<(Vec<StoryboardShot>, Option<&str>)>,
        restoring: bool,
    ) -> Result<StoryboardView, String> {
        let mut guard = self.edit_lock()?;
        let ep = self.resolve_episode(episode_id, None)?;
        let act = project::act(&ep, act_id)?;
        let mut board = Storyboard::read(&self.root, &ep, act)?;
        let mut revision = board.revision();
        let histories = &mut guard.storyboard_frames;
        if histories
            .get(&board.path)
            .is_some_and(|h| h.revision != revision)
        {
            histories.remove(&board.path);
        }
        if let Some((shots, expected)) = change {
            project::check_expected(&revision, expected)?;
            let history = histories.entry(board.path.clone()).or_default();
            board.replace(self, &ep, shots, history, restoring)?;
            revision = board.revision();
            history.revision.clone_from(&revision);
        }
        Ok(StoryboardView {
            revision,
            shots: board.document.shots,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn undo_after_autosave_can_only_relink_the_same_offline_frame() {
        let temp = tempfile::tempdir().unwrap();
        let root = dunce::canonicalize(temp.path()).unwrap();
        project::init(&root).unwrap();
        let plan = root.join("episodes/ep-01/acts/act-01/storyboard.json");
        let lease = ProjectRuntime::try_lease(&root).unwrap().unwrap();
        let rt = ProjectRuntime::open(root, None, lease).unwrap();
        let original = serde_json::json!({
            "id": "first", "durationMs": 1300, "notes": "Keep",
            "imagePath": "assets/locations/Station/start.png",
            "endImagePath": "assets/locations/Station/end.png"
        });
        let document = serde_json::json!({"version": 1, "shots": [original]});
        fs::write(&plan, document.to_string()).unwrap();
        let saved = rt.storyboard(None, None, None).unwrap();
        let removed = rt
            .storyboard(None, None, Some((vec![], Some(&saved.revision))))
            .unwrap();
        let restore = |shots, rev: &str, undo| {
            rt.edit_storyboard(
                None,
                None,
                Some((serde_json::from_value(shots).unwrap(), Some(rev))),
                undo,
            )
        };
        let mut swapped = original.clone();
        swapped["imagePath"] = original["endImagePath"].clone();
        let mut duplicate = original.clone();
        duplicate["id"] = "copy".into();
        for attempt in [
            serde_json::json!([swapped]),
            serde_json::json!([original, duplicate]),
        ] {
            assert!(restore(attempt, &removed.revision, true).is_err());
        }
        let shots = || document["shots"].clone();
        assert!(restore(shots(), &removed.revision, false).is_err());
        assert!(restore(shots(), &saved.revision, true).is_err());
        let restored = restore(shots(), &removed.revision, true).unwrap();
        assert_eq!(restored.revision, saved.revision);
        rt.storyboard(None, None, Some((vec![], Some(&restored.revision))))
            .unwrap();

        // An unrelated disk revision ends the old undo chain.
        fs::write(&plan, r#"{"version":1,"shots":[],"other":true}"#).unwrap();
        let external = rt.storyboard(None, None, None).unwrap();
        assert!(restore(shots(), &external.revision, true).is_err());
    }
}
