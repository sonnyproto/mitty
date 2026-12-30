//! Clip operations that touch more than one cut: the outline, grouping whole
//! clips, and moving blocks between a timeline and a new nested clip.
use crate::{
    cut_history::SharedCutState,
    edit::{self, Edit},
    manifest, media,
    models::{Asset, CutTimeline, EpisodeInfo},
    nesting, project,
    sequence::{self, Target},
    trash,
    worker::ProjectRuntime,
};
use serde::Serialize;
use std::{
    collections::{HashMap, HashSet},
    fs,
    path::Path,
    sync::Arc,
};

mod tree;
pub(crate) use tree::Placement;

// Lives with the clip so renames and episode migrations carry its sidebar state.
const ARCHIVE_MARKER: &str = ".mitty-archived";

fn is_archived(folder: &Path) -> Result<bool, String> {
    let marker = folder.join(ARCHIVE_MARKER);
    match marker.symlink_metadata() {
        Ok(meta) if meta.is_file() && meta.len() == 0 => Ok(true),
        Ok(_) => Err(format!(
            "Expected an empty regular file at {}",
            marker.display()
        )),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(e) => Err(format!("Cannot inspect {}: {e}", marker.display())),
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ClipRow {
    pub name: String,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub archived: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub has_storyboard: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub reorderable: bool,
    pub duration_sec: f64,
    pub clip_count: usize,
    /// Clips played directly by this one, in timeline order.
    pub children: Vec<String>,
    /// No other clip plays this one.
    pub top_level: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub first_video_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub problem: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Outline {
    pub episode: String,
    pub clips: Vec<ClipRow>,
    /// The separate timeline kept from older projects still has media on it.
    pub original: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Ungrouped {
    pub children: Vec<String>,
    /// False when the clip keeps a draft, media or another document.
    pub removed: bool,
}

impl ProjectRuntime {
    pub(crate) fn clip_outline(&self, ep: &EpisodeInfo) -> Result<Outline, String> {
        let mut history = self.edit_lock()?;
        let ep = self.resolve_episode(Some(&ep.id), Some(ep.implicit_root))?;
        let original = Target::Original.editable_path(&self.root, &ep)?;
        let original = !history.read_shared(&original)?.cut.clips.is_empty();
        let mut resolver = history.resolver(&self.root);
        let mut children = HashMap::new();
        let mut clips = Vec::new();
        for name in &ep.acts {
            let rel = nesting::source(&ep, name);
            // Discovery lists a first clip before its folder exists.
            let folder = project::inside(&self.root, &project::act_dir(&ep, name))?;
            let mut row = ClipRow {
                name: name.clone(),
                // A malformed marker must never hide a clip or block the outline.
                archived: is_archived(&folder).unwrap_or(false),
                has_storyboard: false,
                reorderable: false,
                duration_sec: 0.,
                clip_count: 0,
                children: Vec::new(),
                top_level: false,
                first_video_id: None,
                problem: None,
            };
            match resolver.child(&rel) {
                Ok(cut) => {
                    row.duration_sec = cut.duration_sec();
                    row.clip_count = cut.clips.len();
                    row.children = nesting::children(&cut)
                        .into_iter()
                        .filter_map(|rel| nesting::child_name(&ep, rel))
                        .map(str::to_owned)
                        .collect();
                    row.reorderable = tree::reorderable(&cut, &row.children);
                    row.has_storyboard = !row.children.is_empty()
                        && folder.join(crate::storyboard::FILE).is_file()
                        && crate::storyboard::Storyboard::read(&self.root, &ep, name)
                            .is_ok_and(|board| board.has_shots());
                    row.first_video_id = resolver.first_video(&rel);
                }
                Err(problem) if folder.is_dir() => row.problem = Some(problem),
                Err(_) => {}
            }
            children.insert(name.clone(), row.children.clone());
            clips.push(row);
        }
        let top: HashSet<_> = nesting::top_level(&ep.acts, &children)
            .into_iter()
            .collect();
        let parents = tree::parents(&children);
        for row in &mut clips {
            row.top_level = top.contains(&row.name);
            row.reorderable = row.reorderable
                && row.children.iter().all(|child| parents[child].len() == 1)
                && tree::unique_path(&parents, &row.name).is_ok();
        }
        Ok(Outline {
            episode: ep.id,
            clips,
            original,
        })
    }

    pub(crate) fn set_clip_archived(
        &self,
        ep: &EpisodeInfo,
        name: &str,
        archived: bool,
    ) -> Result<(), String> {
        let _guard = self.edit_lock()?;
        if !self.root.is_dir() || self.root.is_symlink() {
            return Err("The project folder has changed.".into());
        }
        let ep = self.resolve_episode(Some(&ep.id), Some(ep.implicit_root))?;
        project::act(&ep, Some(name))?;
        let folder = project::inside(&self.root, &project::act_dir(&ep, name))?;
        if is_archived(&folder)? == archived {
            return Ok(());
        }
        let marker = folder.join(ARCHIVE_MARKER);
        if archived {
            // A new project's first clip can still be virtual.
            if ep.acts == ["act-01"] {
                fs::create_dir_all(&folder).map_err(|e| e.to_string())?;
            }
            fs::File::create_new(&marker).map(drop)
        } else {
            fs::remove_file(&marker)
        }
        .map_err(|e| format!("Cannot update {}: {e}", marker.display()))
    }

    /// A clip from this project offered to a cut as a source.
    pub(crate) fn clip_source(&self, ep: &EpisodeInfo, key: &str) -> Result<Option<Asset>, String> {
        let normalized = key.replace('\\', "/");
        let Some(rel) = ep
            .acts
            .iter()
            .map(|name| nesting::source(ep, name))
            .find(|rel| *rel == normalized || crate::models::asset_id_for_rel_path(rel) == key)
        else {
            return Ok(None);
        };
        let mut history = self.edit_lock()?;
        let cut = history.resolver(&self.root).child(&rel)?;
        Ok(Some(nesting::as_asset(&rel, cut.duration_sec())))
    }

    pub(crate) fn check_clip_source(
        &self,
        ep: &EpisodeInfo,
        target: &Target,
        rel: &str,
    ) -> Result<(), String> {
        let dir = nesting::child_dir(rel).ok_or("expected a clip from this project")?;
        if nesting::child_name(ep, rel).is_none() || !project::inside(&self.root, dir)?.is_dir() {
            return Err(format!("The clip “{}” is missing.", nesting::label(rel)));
        }
        if let Some(outer) = target.source(ep) {
            if nesting::makes_loop(&self.root, &outer, rel)? {
                return Err(format!(
                    "“{}” cannot contain itself.",
                    nesting::label(&outer)
                ));
            }
        }
        Ok(())
    }

    fn new_clip_name(&self, ep: &EpisodeInfo, name: Option<&str>) -> Result<String, String> {
        if let Some(name) = name {
            let name = project::folder(name)?;
            if ep.acts.contains(&name)
                || project::inside(&self.root, &project::act_dir(ep, &name))?.exists()
            {
                return Err(format!("A clip named “{name}” already exists."));
            }
            return Ok(name);
        }
        // Clip 3 may still be stored under its older act-03 folder.
        for n in ep.acts.len() + 1.. {
            let name = format!("clip-{n:02}");
            if !ep.acts.contains(&name)
                && !ep.acts.contains(&format!("act-{n:02}"))
                && !project::inside(&self.root, &project::act_dir(ep, &name))?.exists()
            {
                return Ok(name);
            }
        }
        unreachable!()
    }

    // Undo only what creating the clip wrote. A folder with anything else in
    // it stays, because remove_dir never removes contents.
    fn withdraw_clip(&self, ep: &EpisodeInfo, name: &str, order: &[String]) {
        if let Ok(dir) = project::inside(&self.root, &project::act_dir(ep, name)) {
            let _ = fs::remove_file(dir.join("cut.yaml"));
            if fs::metadata(dir.join("draft.md")).is_ok_and(|meta| meta.len() == 0) {
                let _ = fs::remove_file(dir.join("draft.md"));
            }
            let _ = fs::remove_dir(dir.join("generations"));
            let _ = fs::remove_dir(dir);
        }
        let _ = sequence::save_order(&self.root, ep, order);
    }

    /// Wrap whole clips in a new one that plays them back to back.
    pub(crate) fn group_clips(
        self: &Arc<Self>,
        ep: &EpisodeInfo,
        names: &[String],
        name: Option<&str>,
    ) -> Result<String, String> {
        let mut history = self.edit_lock()?;
        let ep = self.resolve_episode(Some(&ep.id), Some(ep.implicit_root))?;
        for name in names {
            project::act(&ep, Some(name))?;
        }
        let order = sequence::ordered(&self.root, &ep)?;
        let picked: Vec<_> = order.iter().filter(|name| names.contains(name)).collect();
        if picked.len() < 2 {
            return Err("Choose at least two clips to group.".into());
        }
        let name = self.new_clip_name(&ep, name)?;
        let mut cut = CutTimeline::default();
        {
            let mut resolver = history.resolver(&self.root);
            for child in &picked {
                let rel = nesting::source(&ep, child);
                let length = resolver.child(&rel)?.duration_sec();
                tree::append(&mut cut, &rel, length)?;
            }
        }
        let mut next = order.clone();
        let at = order.iter().position(|name| name == picked[0]).unwrap_or(0);
        next.insert(at, name.clone());
        self.create("act", &name, Some(&ep))?;
        let saved = project::inside(&self.root, &nesting::source(&ep, &name))
            .and_then(|path| manifest::save_cut_file(&path, &cut))
            .and_then(|_| sequence::save_order(&self.root, &ep, &next));
        if let Err(error) = saved {
            self.withdraw_clip(&ep, &name, &order);
            return Err(error);
        }
        Ok(name)
    }

    /// Release the clips inside a group. The group itself goes to the project
    /// Trash unless it still holds a draft, media or another document.
    pub(crate) fn ungroup_clip(&self, ep: &EpisodeInfo, name: &str) -> Result<Ungrouped, String> {
        let mut history = self.edit_lock()?;
        let ep = self.resolve_episode(Some(&ep.id), Some(ep.implicit_root))?;
        project::act(&ep, Some(name))?;
        let rel = nesting::source(&ep, name);
        let path = project::inside(&self.root, &rel)?;
        let cut = history.read_shared(&path)?.cut;
        let children: Vec<String> = nesting::children(&cut)
            .into_iter()
            .filter_map(|rel| nesting::child_name(&ep, rel))
            .map(str::to_owned)
            .collect();
        if children.is_empty() {
            return Err(format!("“{name}” does not contain other clips."));
        }
        let own_media = cut
            .clips
            .iter()
            .any(|clip| nesting::child_dir(&clip.asset_rel_path).is_none());
        if own_media || cut.subtitles.as_ref().is_some_and(|s| !s.cues.is_empty()) {
            return Err(format!(
                "“{name}” also has its own media or subtitles. Open it and ungroup its blocks there."
            ));
        }
        for target in Target::editable(&ep) {
            let outer = history
                .read_shared(&target.editable_path(&self.root, &ep)?)?
                .cut;
            if outer.clips.iter().any(|clip| clip.asset_rel_path == rel) {
                let place = match &target {
                    Target::Act(name) => name.as_str(),
                    _ => "Original",
                };
                return Err(format!(
                    "“{name}” is used in “{place}”. Open that clip to ungroup it there."
                ));
            }
        }
        let order = sequence::ordered(&self.root, &ep)?;
        let removed = self.only_a_timeline(&ep, name)?;
        let mut next: Vec<_> = Vec::with_capacity(order.len());
        for clip in &order {
            if clip == name {
                if !removed {
                    next.push(clip.clone());
                }
                next.extend(children.iter().cloned());
            } else if !children.contains(clip) {
                next.push(clip.clone());
            }
        }
        if removed {
            trash::keep_in_project_trash(&self.root, &project::act_dir(&ep, name))?;
        } else {
            history.edit_shared(&path, None, |cut| {
                cut.clips.clear();
                Ok(())
            })?;
        }
        sequence::save_order(&self.root, &ep, &next)?;
        Ok(Ungrouped { children, removed })
    }

    fn only_a_timeline(&self, ep: &EpisodeInfo, name: &str) -> Result<bool, String> {
        let dir = project::inside(&self.root, &project::act_dir(ep, name))?;
        for entry in walkdir::WalkDir::new(&dir) {
            let entry = entry.map_err(|e| format!("Cannot inspect {name}: {e}"))?;
            if entry.file_type().is_dir() {
                continue;
            }
            let file = entry.path();
            let known = file == dir.join("cut.yaml") || entry.file_name() == ".DS_Store";
            let blank = entry.file_type().is_file()
                && media::classify_media(file).is_none()
                && fs::read(file).is_ok_and(|bytes| bytes.iter().all(u8::is_ascii_whitespace));
            if !known && !blank {
                return Ok(false);
            }
        }
        Ok(true)
    }

    /// Group and Ungroup on a timeline. The parent keeps one undo step.
    pub(crate) fn regroup(
        self: &Arc<Self>,
        ep: &EpisodeInfo,
        target: &Target,
        edit: &Edit,
        expect: Option<&str>,
    ) -> Result<SharedCutState, String> {
        let mut history = self.edit_lock()?;
        self.check_episode(&ep.id, ep.implicit_root)?;
        let ep = self.resolve_episode(Some(&ep.id), Some(ep.implicit_root))?;
        let path = target.editable_path(&self.root, &ep)?;
        let state = history.read_target(&self.root, &ep, target)?;
        project::check_expected(&state.revision, expect)?;
        let mut next = (*state.cut).clone();
        let mut created = None;
        match edit {
            Edit::Group { clips, name } => {
                let name = self.new_clip_name(&ep, name.as_deref())?;
                let rel = nesting::source(&ep, &name);
                let child = nesting::group::group(&mut next, clips, &rel)?;
                edit::validate(&child)?;
                edit::validate(&next)?;
                let order = sequence::ordered(&self.root, &ep)?;
                self.create("act", &name, Some(&ep))?;
                let saved = project::inside(&self.root, &rel)
                    .and_then(|path| manifest::save_cut_file(&path, &child));
                if let Err(error) = saved {
                    self.withdraw_clip(&ep, &name, &order);
                    return Err(error);
                }
                created = Some((name, order));
            }
            Edit::Ungroup { clip } => {
                let rel = edit::selected(&next, clip)?.asset_rel_path.clone();
                nesting::child_dir(&rel).ok_or("Select a nested clip to ungroup.")?;
                let child = history.resolver(&self.root).child(&rel)?;
                let captions = state
                    .program
                    .as_ref()
                    .and_then(|program| program.cut.subtitles.as_deref())
                    .cloned()
                    .unwrap_or_default();
                nesting::group::ungroup(&mut next, clip, &child, captions)?;
                edit::validate(&next)?;
            }
            _ => return Err("expected group or ungroup".into()),
        }
        let result = history.edit_shared(&path, Some(&state.revision), |cut| {
            *cut = next;
            Ok(())
        });
        match result {
            Ok(state) => {
                // The new clip has to be in the tree before anyone opens it.
                if created.is_some() {
                    if let Ok(structure) = self.structure() {
                        self.emit("mitty:structure-updated", structure);
                    }
                }
                Ok(history.present(&self.root, target.source(&ep).as_deref(), state))
            }
            Err(error) => {
                if let Some((name, order)) = created {
                    self.withdraw_clip(&ep, &name, &order);
                }
                Err(error)
            }
        }
    }
}

#[cfg(test)]
mod tests;
