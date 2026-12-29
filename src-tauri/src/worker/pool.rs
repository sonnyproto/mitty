//! An episode owns one numbered Generation Pool. Only editorial choices and
//! numbers go into the board. Usage comes from the saved documents each time.
use super::ProjectRuntime;
use crate::{
    cut_history::CutHistory,
    location_tags, media,
    models::{asset_id_for_rel_path, BoardManifest, EpisodeInfo, Generation},
    project,
    sequence::Target,
    storyboard::Storyboard,
};
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, HashSet},
    path::Path,
};

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct PoolPatch {
    pub title: Option<String>,
    pub model: Option<String>,
    pub group: Option<u32>,
    pub insert_version: Option<u32>,
    pub x: Option<f64>,
    pub y: Option<f64>,
    #[serde(default)]
    pub reset_position: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PoolRow {
    asset_id: String,
    number: u32,
    title: String,
    model: String,
    group: u32,
    version: u32,
    used_in: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    x: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    y: Option<f64>,
}

struct Source {
    path: String,
    data: Generation,
    online: bool,
}

fn file_title(path: &str) -> String {
    Path::new(path)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or(path)
        .to_owned()
}

struct Pool {
    episode: String,
    last: u32,
    sources: Vec<Source>,
}

impl Pool {
    fn load(board: &BoardManifest, episode: String, paths: Vec<String>) -> Result<Self, String> {
        let mut last = board.pool_counters.get(&episode).copied().unwrap_or(0);
        let mut numbers = HashSet::new();
        let mut sources = Vec::with_capacity(paths.len());
        for (path, entry) in &board.assets {
            let Some(data) = &entry.pool else { continue };
            if data.episode == episode {
                if data.number == 0 || !numbers.insert(data.number) {
                    return Err(format!(
                        "Invalid or duplicate pool number {} in board.yaml",
                        data.number
                    ));
                }
                last = last.max(data.number);
                // Temporarily offline versions retain their place on disk.
                // Only the visible projection chooses a temporary lead.
                if paths.binary_search(path).is_err() {
                    sources.push(Source {
                        path: path.clone(),
                        data: data.clone(),
                        online: false,
                    });
                }
            }
        }

        for path in paths {
            let old = board.assets.get(&path).and_then(|a| a.pool.as_ref());
            let data = if let Some(existing) = old.filter(|g| g.episode == episode) {
                existing.clone()
            } else {
                // A transfer gets a fresh number in its new episode. Preserve
                // the author's title and model, but leave the old group behind.
                last = last
                    .checked_add(1)
                    .ok_or("No more pool numbers available")?;
                Generation {
                    episode: episode.clone(),
                    number: last,
                    group: last,
                    version: 1,
                    title: old
                        .map(|g| g.title.clone())
                        .unwrap_or_else(|| file_title(&path)),
                    model: old.map(|g| g.model.clone()).unwrap_or_default(),
                    position: None,
                    extra: old.map(|g| g.extra.clone()).unwrap_or_default(),
                }
            };
            sources.push(Source {
                path,
                data,
                online: true,
            });
        }
        let mut pool = Self {
            episode,
            last,
            sources,
        };
        pool.order_versions();
        Ok(pool)
    }

    /// The first remaining version leads a stack when its old lead leaves.
    /// Source numbers never change, even when versions change order.
    fn order_versions(&mut self) {
        self.sources
            .sort_unstable_by_key(|s| (s.data.group, s.data.version, s.data.number));
        for group in self
            .sources
            .chunk_by_mut(|a, b| a.data.group == b.data.group)
        {
            let anchor = group[0].data.number;
            for (i, item) in group.iter_mut().enumerate() {
                item.data.group = anchor;
                item.data.version = i as u32 + 1;
            }
        }
        self.sources.sort_unstable_by_key(|s| s.data.number);
    }

    fn edit(&mut self, key: &str, patch: PoolPatch) -> Result<(), String> {
        let key = key.replace('\\', "/");
        let index = self
            .sources
            .iter()
            .position(|s| s.online && (s.path == key || asset_id_for_rel_path(&s.path) == key))
            .ok_or("Source is not in this episode's Generation Pool.")?;
        let source = &mut self.sources[index];
        if patch.title.is_none()
            && patch.model.is_none()
            && patch.group.is_none()
            && patch.x.is_none()
            && patch.y.is_none()
            && !patch.reset_position
        {
            return Err("Specify a title, model, group or position.".into());
        }
        if let Some(title) = patch.title {
            source.data.title = if title.trim().is_empty() {
                file_title(&source.path)
            } else {
                title.trim().to_owned()
            };
        }
        if let Some(model) = patch.model {
            source.data.model = model.trim().to_owned();
        }
        match (patch.x, patch.y, patch.reset_position) {
            (None, None, false) => {}
            (None, None, true) => source.data.position = None,
            (Some(x), Some(y), false) if x.is_finite() && y.is_finite() => {
                source.data.position = Some([x, y]);
            }
            _ => return Err("Provide both pool coordinates or reset the position.".into()),
        }
        if let Some(number) = patch.group {
            self.regroup(index, number, patch.insert_version)?;
        } else if patch.insert_version.is_some() {
            return Err("Choose a group for the requested version.".into());
        }
        Ok(())
    }

    fn regroup(&mut self, index: usize, number: u32, insert: Option<u32>) -> Result<(), String> {
        let source = &self.sources[index];
        let target = self
            .sources
            .iter()
            .find(|s| s.online && s.data.number == number)
            .ok_or("Choose a current source number in this episode.")?;
        if media::classify_media(Path::new(&source.path))
            != media::classify_media(Path::new(&target.path))
        {
            return Err("Versions must have the same media type.".into());
        }
        let detach = source.data.number == number;
        if !detach && insert.is_none() && source.data.group == target.data.group {
            return Ok(());
        }
        // Renumber the old stack first. Its former lead can now stand alone
        // or return at any position, including V1 when undoing a detach.
        let mut moved = self.sources.remove(index);
        self.order_versions();
        let group = self
            .sources
            .iter()
            .find(|s| s.data.number == number)
            .map_or(number, |s| s.data.group);
        let mut versions: Vec<_> = self
            .sources
            .iter()
            .filter(|s| s.data.group == group)
            .collect();
        versions.sort_unstable_by_key(|s| s.data.version);
        let end = versions.len() as u32 + 1;
        let version = match insert {
            None => end,
            Some(n) => versions
                .into_iter()
                .filter(|s| s.online)
                .map(|s| s.data.version)
                .chain([end])
                .enumerate()
                .find_map(|(index, version)| (index as u32 + 1 == n).then_some(version))
                .ok_or("Version order changed. Refresh the Generation Pool.")?,
        };
        for item in &mut self.sources {
            if item.data.group == group && item.data.version >= version {
                item.data.version += 1;
            }
        }
        moved.data.group = group;
        moved.data.version = version;
        self.sources.push(moved);
        self.order_versions();
        Ok(())
    }

    fn changed(&self, board: &BoardManifest) -> bool {
        board.pool_counters.get(&self.episode) != Some(&self.last)
            || self
                .sources
                .iter()
                .any(|s| board.assets.get(&s.path).and_then(|a| a.pool.as_ref()) != Some(&s.data))
    }

    fn save(&self, board: &mut BoardManifest) {
        board.pool_counters.insert(self.episode.clone(), self.last);
        for source in &self.sources {
            let entry = board.assets.entry(source.path.clone()).or_default();
            entry.pool = Some(source.data.clone());
        }
    }

    fn rows(mut self, mut usage: HashMap<String, Vec<String>>) -> Vec<PoolRow> {
        if self.sources.iter().any(|s| !s.online) {
            self.sources.retain(|s| s.online);
            self.order_versions();
        }
        self.sources
            .into_iter()
            .map(|Source { path, data, .. }| PoolRow {
                asset_id: asset_id_for_rel_path(&path),
                number: data.number,
                title: data.title,
                model: data.model,
                group: data.group,
                version: data.version,
                used_in: usage.remove(&path).unwrap_or_default(),
                x: data.position.map(|p| p[0]),
                y: data.position.map(|p| p[1]),
            })
            .collect()
    }
}

fn usage(
    root: &Path,
    history: &mut CutHistory,
    episodes: &[EpisodeInfo],
    owner: &EpisodeInfo,
) -> Result<HashMap<String, Vec<String>>, String> {
    let mut result: HashMap<String, Vec<String>> = HashMap::new();
    // Original cuts and older projects can reference another episode's files.
    for ep in episodes {
        for target in Target::editable(ep) {
            let name = match &target {
                Target::Act(act) => act.as_str(),
                _ => "Original",
            };
            let label = if ep.id == owner.id {
                name.to_owned()
            } else {
                format!("{} / {name}", ep.id)
            };
            let mut mark = |path: &str| {
                if project::in_pool(owner, path) {
                    let labels = result.entry(path.to_owned()).or_default();
                    if labels.last() != Some(&label) {
                        labels.push(label.clone());
                    }
                }
            };
            if let Target::Act(act) = &target {
                Storyboard::read(root, ep, act)?
                    .images()
                    .for_each(&mut mark);
            }
            let state = history.read_target(root, ep, &target)?;
            for clip in &state.cut.clips {
                mark(&clip.asset_rel_path);
                for layer in &clip.composition.layers {
                    mark(&layer.asset_rel_path);
                }
            }
        }
    }
    Ok(result)
}

impl ProjectRuntime {
    pub(crate) fn pool(
        &self,
        episode_id: Option<&str>,
        edit: Option<(&str, PoolPatch)>,
    ) -> Result<Vec<PoolRow>, String> {
        let mut history = self.edit_lock()?;
        let mut paths = self.db.asset_paths()?;
        let structure = crate::manifest::discover_structure(&self.root, &paths);
        let ep = project::episode(&structure, episode_id)?;
        self.check_episode(&ep.id, ep.implicit_root)?;
        paths.retain(|path| project::in_pool(&ep, path));
        if paths.is_empty() {
            return if edit.is_some() {
                Err("Source is not in this episode's Generation Pool.".into())
            } else {
                Ok(Vec::new())
            };
        }
        paths.sort_unstable();
        let usage = usage(&self.root, &mut history, &structure.episodes, &ep)?;
        let mut ids = location_tags::identities(&self.root, &structure.episodes)?;
        let id = location_tags::ensure_identity(&self.root, &ep, &mut ids)?;
        let mut pool = Pool::load(self.board()?.data(), id, paths)?;
        let editing = edit.is_some();
        if let Some((key, patch)) = edit {
            pool.edit(key, patch)?;
        }
        if pool.changed(self.board()?.data()) {
            self.edit_board(|board| pool.save(board))?;
            if editing {
                self.emit("mitty:pool-changed", &ep.id);
            }
        }
        Ok(pool.rows(usage))
    }
}

#[cfg(test)]
mod tests;
