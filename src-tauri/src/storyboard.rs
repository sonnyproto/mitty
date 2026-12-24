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
    collections::{BTreeMap, HashMap, HashSet},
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

fn checked_image(rt: &ProjectRuntime, act_dir: &str, path: &str) -> Result<PathBuf, String> {
    if !Path::new(path).starts_with(act_dir) && !project::is_library_image(path, MediaKind::Image) {
        return Err("Choose an image in this act or the shared library.".into());
    }
    let file = project::inside(&rt.root, path)?;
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
        act_dir: &str,
        mut shots: Vec<StoryboardShot>,
    ) -> Result<(), String> {
        validate(&shots)?;
        let previous: HashMap<_, _> = self.document.shots.iter().map(|s| (&s.id, s)).collect();
        let mut checked = HashSet::new();
        for shot in &mut shots {
            let old = previous.get(&shot.id);
            if let Some(old) = old {
                for (key, value) in &old.extra {
                    shot.extra
                        .entry(key.clone())
                        .or_insert_with(|| value.clone());
                }
            }
            let before = old.map_or([None, None], |s| s.frames());
            for (frame, prior) in shot.frames().into_iter().zip(before) {
                let Some(path) = frame else { continue };
                // Check each assignment separately, allowing unchanged frames
                // to go offline or become rejected even if the other changes.
                if prior == Some(path) || !checked.insert(path) {
                    continue;
                }
                checked_image(rt, act_dir, path)?;
            }
        }
        if self.document.shots != shots {
            self.document.shots = shots;
            self.save()?;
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
        let _guard = self.edit_lock()?;
        let ep = self.resolve_episode(episode_id, None)?;
        let act = project::act(&ep, act_id)?;
        let mut board = Storyboard::read(&self.root, &ep, act)?;
        if let Some((shots, expected)) = change {
            project::check_expected(&board.revision(), expected)?;
            board.replace(self, &project::act_dir(&ep, act), shots)?;
        }
        Ok(StoryboardView {
            revision: board.revision(),
            shots: board.document.shots,
        })
    }
}
