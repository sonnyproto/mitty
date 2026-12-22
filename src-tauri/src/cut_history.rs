//! In-memory undo for editable cuts. The runtime's document lock covers the
//! disk read, atomic replacement and history change as one operation.
use crate::{edit, manifest, models::CutTimeline, project};
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, HashSet, VecDeque},
    fs,
    path::{Path, PathBuf},
    time::SystemTime,
};

const MAX_EDITS: usize = 100;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CutState {
    pub cut: CutTimeline,
    pub can_undo: bool,
    pub can_redo: bool,
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Direction {
    Undo,
    Redo,
}

#[derive(Default)]
pub struct CutHistory {
    timelines: HashMap<PathBuf, Timeline>,
}

#[derive(Default)]
struct Timeline {
    head: Option<Revision>,
    // Store original YAML, including custom fields, comments and generated IDs.
    undo: VecDeque<String>,
    redo: Vec<String>,
}

// A recreated folder can contain a byte-for-byte copy of a previous cut.
#[derive(PartialEq)]
struct Revision {
    hash: blake3::Hash,
    created: Option<SystemTime>,
    modified: Option<SystemTime>,
    #[cfg(unix)]
    inode: Option<u64>,
}

impl Revision {
    fn new(path: &Path, text: &str) -> Self {
        let meta = path.symlink_metadata().ok();
        Self {
            hash: blake3::hash(text.as_bytes()),
            created: meta.as_ref().and_then(|m| m.created().ok()),
            modified: meta.as_ref().and_then(|m| m.modified().ok()),
            #[cfg(unix)]
            inode: meta.as_ref().map(std::os::unix::fs::MetadataExt::ino),
        }
    }
}

impl Timeline {
    fn state(&self, cut: CutTimeline) -> CutState {
        CutState {
            cut,
            can_undo: !self.undo.is_empty(),
            can_redo: !self.redo.is_empty(),
        }
    }

    fn write(&mut self, path: &Path, text: &str) -> Result<(), String> {
        // The editor lease does not exclude external text editors.
        if self.head != Some(Revision::new(path, &manifest::read_text(path)?)) {
            return Err("revision conflict: the cut changed during the edit".into());
        }
        fs::create_dir_all(path.parent().ok_or("missing cut directory")?)
            .map_err(|e| format!("failed to create cut dir: {e}"))?;
        manifest::atomic_write(path, text.as_bytes())?;
        self.head = Some(Revision::new(path, text));
        Ok(())
    }
}

impl CutHistory {
    fn open(&mut self, path: &Path) -> Result<(&mut Timeline, String, CutTimeline), String> {
        let text = manifest::read_text(path)?;
        let head = Some(Revision::new(path, &text));
        let timeline = self.timelines.entry(path.to_owned()).or_default();
        if timeline.head != head {
            *timeline = Timeline {
                head,
                ..Timeline::default()
            };
        }
        let cut = manifest::parse_cut(path, &text)?;
        Ok((timeline, text, cut))
    }

    pub fn read(&mut self, path: &Path) -> Result<CutState, String> {
        let (timeline, _, cut) = self.open(path)?;
        Ok(timeline.state(cut))
    }

    pub fn edit(
        &mut self,
        path: &Path,
        change: impl FnOnce(&mut CutTimeline) -> Result<(), String>,
    ) -> Result<CutState, String> {
        let (timeline, previous, mut cut) = self.open(path)?;
        // A first append may have created the file. Undo it to a normal
        // empty cut so readers outside Mitty still see a YAML document.
        let previous = if previous.is_empty() {
            manifest::cut_text(&cut)?
        } else {
            previous
        };
        let before = project::revision(&cut);
        change(&mut cut)?;
        if project::revision(&cut) != before {
            timeline.write(path, &manifest::cut_text(&cut)?)?;
            timeline.undo.push_back(previous);
            if timeline.undo.len() > MAX_EDITS {
                timeline.undo.pop_front();
            }
            timeline.redo.clear();
        }
        Ok(timeline.state(cut))
    }

    pub fn step(
        &mut self,
        root: &Path,
        path: &Path,
        direction: Direction,
    ) -> Result<CutState, String> {
        let (timeline, previous, cut) = self.open(path)?;
        let text = match direction {
            Direction::Undo => timeline.undo.back(),
            Direction::Redo => timeline.redo.last(),
        };
        let Some(text) = text else {
            return Ok(timeline.state(cut));
        };
        let restored = manifest::parse_cut(path, text)?;
        edit::validate(&restored)?;
        // Offline clips already in the timeline should not prevent unrelated
        // edits. Do not bring back a deleted or moved source, including layers.
        let existing: HashSet<_> = sources(&cut).collect();
        for source in sources(&restored) {
            if !existing.contains(source) && !project::inside(root, source)?.is_file() {
                return Err(format!("Cannot restore missing cut source: {source}"));
            }
        }
        let text = text.clone();
        timeline.write(path, &text)?;
        match direction {
            Direction::Undo => {
                timeline.undo.pop_back();
                timeline.redo.push(previous);
            }
            Direction::Redo => {
                timeline.redo.pop();
                timeline.undo.push_back(previous);
            }
        }
        Ok(timeline.state(restored))
    }
}

fn sources(cut: &CutTimeline) -> impl Iterator<Item = &str> {
    cut.clips.iter().flat_map(|clip| {
        std::iter::once(clip.asset_rel_path.as_str()).chain(
            clip.composition
                .layers
                .iter()
                .map(|layer| layer.asset_rel_path.as_str()),
        )
    })
}

#[cfg(test)]
mod tests;
