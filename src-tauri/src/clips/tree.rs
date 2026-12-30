//! Sidebar edits move references, never a child's files or its own timeline.
use super::*;
use crate::{cut_history::OrderChange, models::TimelineClip};
use serde::Deserialize;
use std::path::PathBuf;

mod transaction;

#[derive(Clone, Copy, PartialEq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Placement {
    Before,
    After,
    Inside,
}

type Links = HashMap<String, Vec<String>>;

pub(super) fn parents(children: &Links) -> Links {
    let mut parents = Links::new();
    for (name, children) in children {
        for child in children {
            parents.entry(child.clone()).or_default().push(name.clone());
        }
    }
    parents
}

// A row repeated under two parents represents the same editable timeline.
// Changing just one occurrence would unexpectedly change the other.
pub(super) fn unique_path<'a>(parents: &'a Links, mut name: &'a str) -> Result<(), String> {
    let mut seen = HashSet::new();
    while let Some(outer) = parents.get(name) {
        if !seen.insert(name) {
            return Err(format!("“{name}” cannot contain itself."));
        }
        let [parent] = outer.as_slice() else {
            return Err(format!(
                "“{name}” has several parents. Edit its references on the timeline."
            ));
        };
        name = parent;
    }
    Ok(())
}

// Only move whole, linked V1+A1 pairs in a continuous sequence. Rebuilding
// trimmed blocks, J-cuts, repeats, gaps or a mix would lose editorial choices.
pub(super) fn reorderable(cut: &CutTimeline, children: &[String]) -> bool {
    if children.is_empty()
        || cut.clips.len() != children.len() * 2
        || cut.subtitles.as_ref().is_some_and(|s| !s.cues.is_empty())
    {
        return false;
    }
    let mut blocks: Vec<_> = cut.clips.iter().collect();
    blocks.sort_by(|a, b| {
        a.start_sec
            .total_cmp(&b.start_sec)
            .then(a.track.cmp(&b.track))
    });
    let mut links = HashSet::new();
    let mut start = 0.;
    for (pair, name) in blocks.chunks_exact(2).zip(children) {
        let (audio, video) = (pair[0], pair[1]);
        if audio.track != "a1"
            || video.track != "v1"
            || audio.link_id.is_none()
            || audio.link_id != video.link_id
            || !links.insert(&video.link_id)
            || audio.asset_rel_path != video.asset_rel_path
            || nesting::label(&video.asset_rel_path) != name
            || audio.start_sec != video.start_sec
            || audio.duration_sec != video.duration_sec
            || (video.start_sec - start).abs() > 0.0005
            || pair.iter().any(|c| {
                !c.to_end
                    || c.in_sec != 0.
                    || c.fade_in_sec != 0.
                    || c.fade_out_sec != 0.
                    || c.volume_db != 0.
                    || c.muted
                    || !c.extra.is_empty()
                    || !c.composition.empty()
            })
        {
            return false;
        }
        start = video.start_sec + video.duration_sec;
    }
    true
}

pub(super) fn append(cut: &mut CutTimeline, rel: &str, length: f64) -> Result<(), String> {
    let source = nesting::as_asset(rel, length);
    let append = Edit::Append {
        asset: source.id.clone(),
        at: Some(cut.duration_sec()),
        in_sec: None,
        duration_sec: None,
    };
    edit::apply(cut, &append, &[source])
}

fn position(names: &[String], name: &str) -> Result<usize, String> {
    names.iter().position(|n| n == name).ok_or_else(conflict)
}

fn conflict() -> String {
    "revision conflict: the clip tree changed. Refresh before moving clips.".into()
}

fn insert(
    names: &mut Vec<String>,
    name: &str,
    target: &str,
    placement: Placement,
) -> Result<(), String> {
    let index = match placement {
        Placement::Inside => names.len(),
        edge => position(names, target)? + usize::from(edge == Placement::After),
    };
    names.insert(index, name.to_owned());
    Ok(())
}

struct Tree {
    cuts: HashMap<String, SharedCutState>,
    children: Links,
    parents: Links,
}

impl Tree {
    fn read(
        root: &Path,
        ep: &EpisodeInfo,
        history: &mut crate::cut_history::CutHistory,
    ) -> Result<Self, String> {
        let mut cuts = HashMap::new();
        let mut children = Links::new();
        for name in &ep.acts {
            let rel = nesting::source(ep, name);
            let state = history.read_shared(&project::inside(root, &rel)?)?;
            let names = nesting::children(&state.cut)
                .into_iter()
                .filter_map(|path| nesting::child_name(ep, path))
                .map(str::to_owned)
                .collect();
            children.insert(name.clone(), names);
            cuts.insert(name.clone(), state);
        }
        let parents = parents(&children);
        Ok(Self {
            cuts,
            children,
            parents,
        })
    }

    fn check(&self, name: &str, expected: Option<&str>) -> Result<(), String> {
        unique_path(&self.parents, name)?;
        if self.parents.get(name).map(|names| names[0].as_str()) != expected {
            return Err(conflict());
        }
        edit::validate(&self.cuts[name].cut)
    }

    fn siblings(&self, name: &str) -> Result<Vec<String>, String> {
        let children = &self.children[name];
        if !reorderable(&self.cuts[name].cut, children)
            || children.iter().any(|c| self.parents[c].len() != 1)
        {
            return Err(format!(
                "“{name}” has its own edits or shared clips. Move these blocks on its timeline."
            ));
        }
        Ok(children.clone())
    }
}

// Preserve the IDs of every block that stays in this timeline. A new child
// gets a new linked pair and follows the child's duration, including when an
// initially empty clip receives its first shot.
fn arrange(
    original: &CutTimeline,
    ep: &EpisodeInfo,
    children: &[String],
    mut length: impl FnMut(&str) -> Result<f64, String>,
) -> Result<CutTimeline, String> {
    let mut cut = original.clone();
    let mut old: HashMap<String, Vec<TimelineClip>> = HashMap::new();
    for clip in std::mem::take(&mut cut.clips) {
        old.entry(clip.asset_rel_path.clone())
            .or_default()
            .push(clip);
    }
    let mut start = 0.;
    for child in children {
        let rel = nesting::source(ep, child);
        if let Some(mut pair) = old.remove(&rel) {
            for c in &mut pair {
                c.start_sec = start;
            }
            start = mitty_timeline::rounded(start + pair[0].duration_sec);
            cut.clips.extend(pair);
        } else {
            append(&mut cut, &rel, length(child)?)?;
            start = cut.duration_sec();
        }
    }
    edit::validate(&cut)?;
    Ok(cut)
}

impl ProjectRuntime {
    pub(crate) fn move_clip(
        &self,
        previous: &EpisodeInfo,
        name: &str,
        parent: Option<&str>,
        target: &str,
        target_parent: Option<&str>,
        placement: Placement,
    ) -> Result<Option<String>, String> {
        let mut history = self.edit_lock()?;
        if !self.root.is_dir() || self.root.is_symlink() {
            return Err(conflict());
        }
        let ep = self.resolve_episode(Some(&previous.id), Some(previous.implicit_root))?;
        if ep.acts != previous.acts || sequence::ordered(&self.root, &ep)? != previous.acts {
            return Err(conflict());
        }
        if name == target {
            return Err("Choose a different clip.".into());
        }
        for item in [name, target] {
            project::act(&ep, Some(item))?;
            let folder = project::inside(&self.root, &project::act_dir(&ep, item))?;
            if !folder.is_dir() || is_archived(&folder)? {
                return Err(conflict());
            }
        }
        let tree = Tree::read(&self.root, &ep, &mut history)?;
        tree.check(name, parent)?;
        tree.check(target, target_parent)?;
        let inside = placement == Placement::Inside;
        let pair = inside && tree.children[target].is_empty();
        let destination = if inside && !pair {
            Some(target)
        } else {
            target_parent
        };
        if let Some(outer) = destination {
            if nesting::makes_loop(
                &self.root,
                &nesting::source(&ep, outer),
                &nesting::source(&ep, name),
            )? {
                return Err(format!("“{name}” cannot contain itself."));
            }
        }
        let mut order = ep.acts.clone();
        if !inside && parent.is_none() && destination.is_none() {
            order.retain(|item| item != name);
            insert(&mut order, name, target, placement)?;
            self.order_acts_locked(&mut history, &ep, OrderChange::Set(order))?;
            return Ok(None);
        }

        let mut lists = Links::new();
        if let Some(from) = parent {
            let mut items = tree.siblings(from)?;
            items.retain(|n| n != name);
            lists.insert(from.to_owned(), items);
        }
        let mut changes = HashMap::new();
        let new_group = if pair {
            let group = self.new_clip_name(&ep, None)?;
            let rel = nesting::source(&ep, &group);
            if tree
                .cuts
                .values()
                .any(|s| s.cut.clips.iter().any(|c| c.asset_rel_path == rel))
            {
                return Err(format!(
                    "“{group}” is already referenced. Resolve the missing clip first."
                ));
            }
            let mut children = vec![target.to_owned(), name.to_owned()];
            if parent == target_parent {
                let siblings = parent.map_or(&order, |p| &tree.children[p]);
                if position(siblings, name)? < position(siblings, target)? {
                    children.swap(0, 1);
                }
            }
            let mut cut = CutTimeline::default();
            let mut resolver = history.resolver(&self.root);
            for child in &children {
                let rel = nesting::source(&ep, child);
                append(&mut cut, &rel, resolver.child(&rel)?.duration_sec())?;
            }
            order.insert(position(&order, target)?, group.clone());
            Some((group, cut))
        } else {
            None
        };

        if inside && !pair && parent != destination {
            // Appending doesn't disturb earlier material, even on a mixed cut.
            let mut cut = (*tree.cuts[target].cut).clone();
            let rel = nesting::source(&ep, name);
            append(
                &mut cut,
                &rel,
                history.resolver(&self.root).child(&rel)?.duration_sec(),
            )?;
            changes.insert(target.to_owned(), cut);
        } else if let Some(to) = destination {
            let mut items = match lists.remove(to) {
                Some(items) => items,
                None => tree.siblings(to)?,
            };
            if let Some((group, _)) = &new_group {
                let index = position(&items, target)?;
                items[index] = group.clone();
            } else {
                insert(&mut items, name, target, placement)?;
            }
            lists.insert(to.to_owned(), items);
        } else if !pair {
            order.retain(|item| item != name);
            insert(&mut order, name, target, placement)?;
        }

        for (outer, children) in lists {
            if children == tree.children[&outer] {
                continue;
            }
            let mut resolver = history.resolver(&self.root);
            let shown = resolver.child(&nesting::source(&ep, &outer))?;
            let cut = arrange(&shown, &ep, &children, |child| {
                if let Some((_, cut)) = new_group.as_ref().filter(|(group, _)| group == child) {
                    Ok(cut.duration_sec())
                } else {
                    Ok(resolver.child(&nesting::source(&ep, child))?.duration_sec())
                }
            })?;
            changes.insert(outer, cut);
        }

        // A single cut stays undoable in its own timeline. A wider operation
        // must never leave one parent's undo stack able to replay half a move.
        if new_group.is_none() && order == ep.acts && changes.len() == 1 {
            let (outer, cut) = changes.into_iter().next().unwrap();
            let path = project::inside(&self.root, &nesting::source(&ep, &outer))?;
            history.edit_shared(&path, Some(&tree.cuts[&outer].revision), |current| {
                *current = cut;
                Ok(())
            })?;
            return Ok(None);
        }
        let mut files = vec![];
        for (outer, cut) in changes {
            let path = project::inside(&self.root, &nesting::source(&ep, &outer))?;
            files.push(transaction::Change::cut(path, &tree.cuts[&outer], &cut)?);
        }
        if order != ep.acts {
            files.push(transaction::Change::order(&self.root, &ep, &order)?);
        }
        let group = new_group.as_ref().map(|(group, _)| group.clone());
        let folder = new_group
            .map(|(name, cut)| {
                let path = project::inside(&self.root, &project::act_dir(&ep, &name))?;
                transaction::Folder::prepare(path, &cut)
            })
            .transpose()?;
        transaction::commit(files, folder)?;
        Ok(group)
    }
}
