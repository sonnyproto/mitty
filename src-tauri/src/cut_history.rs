//! Session-owned editable cuts. The runtime's document lock covers checking
//! the file, replacing it atomically and publishing the next snapshot.
mod orders;
use crate::{
    edit, manifest,
    models::{CutTimeline, EpisodeInfo, TimelineClip},
    nesting::{self, Program, Resolver},
    project,
    sequence::{self, Target},
};
pub(crate) use orders::OrderChange;
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, HashSet, VecDeque},
    fs,
    path::{Path, PathBuf},
    sync::Arc,
    time::SystemTime,
};

const MAX_EDITS: usize = 100;
const MAX_RESIDENT_CUTS: usize = 32;
// Budget for the YAML buffers. The active cut always fits, even on its own.
const MAX_RESIDENT_YAML: usize = 8 * 1024 * 1024;
const MAX_RESTORED_CLIPS: usize = 64;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CutState {
    pub cut: CutTimeline,
    pub can_undo: bool,
    pub can_redo: bool,
}

/// The CLI and desktop can keep reading this snapshot after releasing the lock.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SharedCutState {
    pub cut: Arc<CutTimeline>,
    pub revision: String,
    pub can_undo: bool,
    pub can_redo: bool,
    #[serde(skip)]
    pub changed: bool,
    /// Present only while this cut plays other clips.
    #[serde(skip)]
    pub program: Option<Arc<Program>>,
}

impl From<CutState> for SharedCutState {
    fn from(state: CutState) -> Self {
        Self {
            revision: project::revision(&state.cut),
            cut: Arc::new(state.cut),
            can_undo: state.can_undo,
            can_redo: state.can_redo,
            changed: false,
            program: None,
        }
    }
}

impl From<SharedCutState> for CutState {
    fn from(state: SharedCutState) -> Self {
        Self {
            cut: Arc::unwrap_or_clone(state.cut),
            can_undo: state.can_undo,
            can_redo: state.can_redo,
        }
    }
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Direction {
    Undo,
    Redo,
}

#[derive(Default)]
pub struct CutHistory {
    // A read-only tour of a project must not retain every parsed act. Only
    // edited cuts keep their undo/redo stacks beyond the most recent views.
    recent: VecDeque<Resident>,
    pub(crate) storyboard_frames: HashMap<PathBuf, crate::storyboard::FrameHistory>,
    inactive: HashMap<PathBuf, Timeline>,
    orders: HashMap<PathBuf, orders::OrderHistory>,
}

struct Resident {
    path: PathBuf,
    history: Timeline,
    yaml: manifest::CutYaml,
    cut: Arc<CutTimeline>,
    revision: String,
}

struct Timeline {
    head: Revision,
    undo: VecDeque<Step>,
    redo: Vec<Step>,
}

/// Exact YAML is authoritative, including comments and generated IDs.
/// A small clip replacement also lets common undo/redo steps reuse the
/// resident model. Other edits only retain their YAML difference.
struct Step {
    yaml: Splice<u8>,
    indexed: bool,
    clips: Option<Splice<TimelineClip>>,
    revision: String,
}

impl Step {
    fn reverse(item: &Resident, cut: &CutTimeline, text: &str) -> Self {
        let before = &item.cut;
        let clips = if before.same_metadata(cut) {
            Splice::between(&cut.clips, &before.clips, MAX_RESTORED_CLIPS)
        } else {
            None
        };
        Self {
            yaml: Splice::between(text.as_bytes(), item.yaml.text.as_bytes(), usize::MAX).unwrap(),
            indexed: item.yaml.indexed(),
            clips,
            revision: item.revision.clone(),
        }
    }

    fn restore(&self, item: &Resident, text: &str) -> Result<(CutTimeline, String), String> {
        if let Some(clips) = &self.clips {
            let restored = CutTimeline {
                clips: clips.apply(&item.cut.clips),
                version: item.cut.version,
                extra: item.cut.extra.clone(),
                subtitles: item.cut.subtitles.clone(),
            };
            let revision = project::revision(&restored);
            if revision == self.revision {
                return Ok((restored, revision));
            }
        }
        let restored = manifest::parse_cut(&item.path, text)?;
        let revision = project::revision(&restored);
        Ok((restored, revision))
    }
}

struct Splice<T> {
    start: usize,
    remove: usize,
    insert: Box<[T]>,
}

impl<T: PartialEq + Clone> Splice<T> {
    fn between(from: &[T], to: &[T], limit: usize) -> Option<Self> {
        let start = from.iter().zip(to).take_while(|(a, b)| a == b).count();
        let from = &from[start..];
        let to = &to[start..];
        let suffix = from
            .iter()
            .rev()
            .zip(to.iter().rev())
            .take_while(|(a, b)| a == b)
            .count();
        let inserted = &to[..to.len() - suffix];
        (inserted.len() <= limit).then(|| Self {
            start,
            remove: from.len() - suffix,
            insert: inserted.into(),
        })
    }

    fn apply(&self, from: &[T]) -> Vec<T> {
        let mut result = Vec::with_capacity(from.len() - self.remove + self.insert.len());
        result.extend_from_slice(&from[..self.start]);
        result.extend_from_slice(&self.insert);
        result.extend_from_slice(&from[self.start + self.remove..]);
        result
    }
}

// A recreated folder can contain a byte-for-byte copy of a previous cut.
// This file identity is distinct from the canonical JSON revision clients see.
#[derive(PartialEq)]
struct Revision {
    hash: blake3::Hash,
    created: Option<SystemTime>,
    modified: Option<SystemTime>,
    #[cfg(unix)]
    inode: Option<u64>,
}

impl Revision {
    fn new(path: &Path, hash: blake3::Hash) -> Self {
        let meta = path.symlink_metadata().ok();
        Self {
            hash,
            created: meta.as_ref().and_then(|m| m.created().ok()),
            modified: meta.as_ref().and_then(|m| m.modified().ok()),
            #[cfg(unix)]
            inode: meta.as_ref().map(std::os::unix::fs::MetadataExt::ino),
        }
    }

    // Always check content, even for same-size edits with preserved timestamps.
    // Stream a warm read without allocating another file-sized buffer.
    fn read(path: &Path) -> Result<Self, String> {
        let mut hasher = blake3::Hasher::new();
        match fs::File::open(path).and_then(|file| hasher.update_reader(file)) {
            Ok(_) => {}
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(format!("cannot read {}: {e}", path.display())),
        }
        Ok(Self::new(path, hasher.finalize()))
    }
}

impl Resident {
    fn state(&self, changed: bool) -> SharedCutState {
        SharedCutState {
            cut: Arc::clone(&self.cut),
            revision: self.revision.clone(),
            can_undo: !self.history.undo.is_empty(),
            can_redo: !self.history.redo.is_empty(),
            changed,
            program: None,
        }
    }

    fn write(
        &mut self,
        cut: CutTimeline,
        revision: String,
        yaml: manifest::CutYaml,
    ) -> Result<Step, String> {
        let text = &yaml.text;
        let reverse = Step::reverse(self, &cut, text);
        // The editor lease does not exclude external text editors.
        if self.history.head != Revision::read(&self.path)? {
            return Err("revision conflict: the cut changed during the edit".into());
        }
        fs::create_dir_all(self.path.parent().ok_or("missing cut directory")?)
            .map_err(|e| format!("failed to create cut dir: {e}"))?;
        manifest::atomic_write(&self.path, text.as_bytes())?;
        self.history.head = Revision::new(&self.path, blake3::hash(text.as_bytes()));
        self.yaml = yaml;
        self.cut = Arc::new(cut);
        self.revision = revision;
        Ok(reverse)
    }
}

impl CutHistory {
    fn load(&mut self, path: &Path) -> Result<Resident, String> {
        if let Some(i) = self.recent.iter().position(|item| item.path == path) {
            let head = Revision::read(path)?;
            let item = self.recent.remove(i).unwrap();
            if item.history.head == head {
                return Ok(item);
            }
            // Any external change, even invalid YAML, invalidates the old steps.
        }
        let mut text = manifest::read_text(path)?;
        let head = Revision::new(path, blake3::hash(text.as_bytes()));
        let history = self
            .inactive
            .remove(path)
            .filter(|history| history.head == head)
            .unwrap_or_else(|| Timeline {
                head,
                undo: VecDeque::new(),
                redo: Vec::new(),
            });
        let cut = manifest::parse_cut(path, &text)?;
        // Undo the first append to a valid empty document.
        if text.is_empty() {
            text = manifest::cut_text(&cut)?;
        }
        Ok(Resident {
            path: path.to_owned(),
            history,
            yaml: manifest::CutYaml::external(text),
            revision: project::revision(&cut),
            cut: Arc::new(cut),
        })
    }

    fn retire(&mut self, item: Resident) {
        if !item.history.undo.is_empty() || !item.history.redo.is_empty() {
            self.inactive.insert(item.path, item.history);
        }
    }

    fn fits(&self, additional: usize) -> bool {
        let used: usize = self
            .recent
            .iter()
            .map(|item| item.yaml.text.capacity())
            .sum();
        self.recent.len() <= MAX_RESIDENT_CUTS && used + additional <= MAX_RESIDENT_YAML
    }

    fn trim(&mut self) {
        while self.recent.len() > 1 && !self.fits(0) {
            let old = self.recent.pop_front().unwrap();
            self.retire(old);
        }
    }

    fn open(&mut self, path: &Path) -> Result<&mut Resident, String> {
        let item = self.load(path)?;
        self.recent.push_back(item);
        self.trim();
        Ok(self.recent.back_mut().unwrap())
    }

    fn assembly_act(&mut self, path: &Path) -> Result<Arc<CutTimeline>, String> {
        // A sequential scan of a long episode must not evict its first acts
        // (or the active edit) on every traversal.
        let item = self.load(path)?;
        let cut = Arc::clone(&item.cut);
        if self.recent.is_empty()
            || (self.recent.len() < MAX_RESIDENT_CUTS && self.fits(item.yaml.text.capacity()))
        {
            self.recent.push_back(item);
        } else {
            self.retire(item);
        }
        Ok(cut)
    }

    pub fn read_shared(&mut self, path: &Path) -> Result<SharedCutState, String> {
        Ok(self.open(path)?.state(false))
    }

    pub fn read_target(
        &mut self,
        root: &Path,
        ep: &EpisodeInfo,
        target: &Target,
    ) -> Result<SharedCutState, String> {
        if *target != Target::Episode {
            let state = self.read_shared(&target.editable_path(root, ep)?)?;
            return Ok(self.present(root, target.source(ep).as_deref(), state));
        }
        // Recompute order and sidecar-dependent captions from current acts.
        let names = sequence::ordered(root, ep)?;
        let (can_undo, can_redo) = self.order_status(root, ep, &names)?;
        let (cut, program) = sequence::assemble(root, ep, names, |path| self.assembly_act(path))?;
        let mut state = SharedCutState::from(CutState {
            cut,
            can_undo,
            can_redo,
        });
        state.program = program.map(Arc::new);
        Ok(state)
    }

    pub(crate) fn resolver<'a>(&'a mut self, root: &'a Path) -> Resolver<'a> {
        Resolver::new(root, |path| self.assembly_act(path))
    }

    /// Show nested blocks at their current length and open them for playback.
    /// The revision still names the saved file.
    pub(crate) fn present(
        &mut self,
        root: &Path,
        source: Option<&str>,
        mut state: SharedCutState,
    ) -> SharedCutState {
        if nesting::has_children(&state.cut) {
            let mut resolver = self.resolver(root);
            state.cut = resolver.open(source, state.cut);
            state.program = Some(Arc::new(resolver.program(source, &state.cut)));
        }
        state
    }

    /// Edit a cut the way the monitor shows it. A gesture that changes nothing
    /// never saves the new lengths on its own.
    pub(crate) fn edit_presented(
        &mut self,
        root: &Path,
        source: Option<&str>,
        path: &Path,
        expect: Option<&str>,
        change: impl FnOnce(&mut CutTimeline) -> Result<(), String>,
    ) -> Result<SharedCutState, String> {
        let saved = self.read_shared(path)?.cut;
        let state = if nesting::has_children(&saved) {
            let lengths = self.resolver(root).lengths(&saved);
            self.edit_shared(path, expect, |cut| {
                let saved = cut.clone();
                nesting::settle(cut, |rel| lengths.get(rel).copied());
                let shown = cut.clone();
                change(cut)?;
                if *cut == shown {
                    *cut = saved;
                }
                Ok(())
            })?
        } else {
            self.edit_shared(path, expect, change)?
        };
        Ok(self.present(root, source, state))
    }

    #[cfg(test)]
    pub fn read(&mut self, path: &Path) -> Result<CutState, String> {
        self.read_shared(path).map(Into::into)
    }

    #[cfg(test)]
    pub fn edit(
        &mut self,
        path: &Path,
        change: impl FnOnce(&mut CutTimeline) -> Result<(), String>,
    ) -> Result<CutState, String> {
        self.edit_shared(path, None, change).map(Into::into)
    }

    pub fn edit_shared(
        &mut self,
        path: &Path,
        expect: Option<&str>,
        change: impl FnOnce(&mut CutTimeline) -> Result<(), String>,
    ) -> Result<SharedCutState, String> {
        let item = self.open(path)?;
        project::check_expected(&item.revision, expect)?;
        // A failed edit may have already mutated its candidate. Publish only
        // after the file replacement succeeds and leave all readers untouched.
        let mut cut = (*item.cut).clone();
        change(&mut cut)?;
        manifest::check_cut_version(cut.version)?;
        let revision = project::revision(&cut);
        if revision == item.revision {
            return Ok(item.state(false));
        }
        let yaml = item.yaml.edited(&item.cut, &cut)?;
        let reverse = item.write(cut, revision, yaml)?;
        item.history.undo.push_back(reverse);
        if item.history.undo.len() > MAX_EDITS {
            item.history.undo.pop_front();
        }
        item.history.redo.clear();
        let state = item.state(true);
        self.trim();
        Ok(state)
    }

    #[cfg(test)]
    pub fn step(
        &mut self,
        root: &Path,
        path: &Path,
        direction: Direction,
    ) -> Result<CutState, String> {
        self.step_shared(root, path, direction, None)
            .map(Into::into)
    }

    pub fn step_shared(
        &mut self,
        root: &Path,
        path: &Path,
        direction: Direction,
        expect: Option<&str>,
    ) -> Result<SharedCutState, String> {
        let item = self.open(path)?;
        project::check_expected(&item.revision, expect)?;
        let step = match direction {
            Direction::Undo => item.history.undo.back(),
            Direction::Redo => item.history.redo.last(),
        };
        let Some(step) = step else {
            return Ok(item.state(false));
        };
        // Byte splice boundaries can be inside a UTF-8 code point.
        let text = String::from_utf8(step.yaml.apply(item.yaml.text.as_bytes()))
            .map_err(|e| format!("invalid cut history: {e}"))?;
        let (restored, revision) = step.restore(item, &text)?;
        edit::validate(&restored)?;
        // Offline clips already in the timeline should not prevent unrelated
        // edits. Do not bring back a deleted or moved source, including layers.
        let existing: HashSet<_> = sources(&item.cut).collect();
        for source in sources(&restored) {
            // A clip that is still empty has a folder but no timeline yet.
            let path = project::inside(root, nesting::child_dir(source).unwrap_or(source))?;
            if !existing.contains(source) && !path.is_file() && !path.is_dir() {
                return Err(format!("Cannot restore missing cut source: {source}"));
            }
        }
        let yaml = if step.indexed {
            manifest::CutYaml::generated(text, &restored)
        } else {
            manifest::CutYaml::external(text)
        };
        let reverse = item.write(restored, revision, yaml)?;
        match direction {
            Direction::Undo => {
                item.history.undo.pop_back();
                item.history.redo.push(reverse);
            }
            Direction::Redo => {
                item.history.redo.pop();
                item.history.undo.push_back(reverse);
            }
        }
        let state = item.state(true);
        self.trim();
        Ok(state)
    }
}

pub(crate) fn sources(cut: &CutTimeline) -> impl Iterator<Item = &str> {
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
