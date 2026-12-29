//! Optional links from a shared location to episodes. An episode's identity
//! travels with its acts, including when a legacy root episode is migrated.
use crate::{manifest, models::EpisodeInfo, project, worker::ProjectRuntime};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    fs,
    path::{Path, PathBuf},
};
use uuid::Uuid;

pub const TAG_FILE: &str = "mitty-episodes.json";
pub const ID_FILE: &str = "mitty-episode-id";

#[derive(Default, Serialize, Deserialize)]
struct Tags {
    episodes: Vec<String>,
    #[serde(flatten, default)]
    extra: BTreeMap<String, serde_json::Value>,
}

#[derive(Serialize, Default)]
pub struct LocationTags {
    assignments: BTreeMap<String, Vec<String>>,
    errors: BTreeMap<String, String>,
}

#[derive(Deserialize)]
pub struct Change {
    name: String,
    episodes: Vec<String>,
    previous: Vec<String>,
}

fn read(path: &Path) -> Result<Option<String>, String> {
    match path.symlink_metadata() {
        Ok(meta) if meta.is_file() => fs::read_to_string(path)
            .map(Some)
            .map_err(|e| e.to_string()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        _ => Err(format!("Cannot read episode tags from {}", path.display())),
    }
}

fn marker(root: &Path, episode: &EpisodeInfo) -> Result<PathBuf, String> {
    let acts = if episode.implicit_root {
        "acts".into()
    } else {
        format!("episodes/{}/acts", episode.id)
    };
    project::inside(root, &format!("{acts}/{ID_FILE}"))
}

fn tags_path(root: &Path, name: &str) -> Result<PathBuf, String> {
    let owner = project::location_dir(root, name)?;
    let path = project::inside(root, &format!("{owner}/{TAG_FILE}"))?;
    if !root.join(owner).is_dir() {
        return Err("This location moved. Refresh the project.".into());
    }
    Ok(path)
}

fn load(path: &Path) -> Result<Tags, String> {
    match read(path)? {
        Some(raw) => {
            let tags: Tags =
                serde_json::from_str(&raw).map_err(|e| format!("Invalid {TAG_FILE}: {e}"))?;
            if tags.episodes.iter().any(|s| Uuid::parse_str(s).is_err()) {
                return Err(format!("Invalid episode identity in {TAG_FILE}"));
            }
            Ok(tags)
        }
        None => Ok(Tags::default()),
    }
}

pub(crate) fn identities(
    root: &Path,
    episodes: &[EpisodeInfo],
) -> Result<HashMap<String, String>, String> {
    let mut ids = HashMap::new();
    let mut unique = HashSet::new();
    for ep in episodes {
        if let Some(raw) = read(&marker(root, ep)?)? {
            let id = raw.trim();
            if Uuid::parse_str(id).is_err() || !unique.insert(id.to_owned()) {
                return Err(format!("Invalid or duplicate {ID_FILE} for {}", ep.id));
            }
            ids.insert(ep.id.clone(), id.to_owned());
        }
    }
    Ok(ids)
}

/// Shared by location links and permanent generation numbers. The marker
/// moves with acts/ when an implicit episode gains a folder.
pub(crate) fn ensure_identity(
    root: &Path,
    ep: &EpisodeInfo,
    ids: &mut HashMap<String, String>,
) -> Result<String, String> {
    if let Some(id) = ids.get(&ep.id) {
        return Ok(id.clone());
    }
    let file = marker(root, ep)?;
    let dir = file.parent().ok_or("Missing acts directory")?;
    fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let id = Uuid::new_v4().to_string();
    // Never replace an identity added by an external edit.
    let mut tmp = tempfile::NamedTempFile::new_in(dir).map_err(|e| e.to_string())?;
    use std::io::Write;
    writeln!(tmp, "{id}").map_err(|e| e.to_string())?;
    tmp.persist_noclobber(file).map_err(|e| e.to_string())?;
    ids.insert(ep.id.clone(), id.clone());
    Ok(id)
}

fn resolve(tags: &Tags, ids: &HashMap<String, String>) -> Vec<String> {
    let mut episodes: Vec<_> = ids
        .iter()
        .filter(|(_, id)| tags.episodes.contains(id))
        .map(|(name, _)| name.clone())
        .collect();
    episodes.sort();
    episodes
}

impl ProjectRuntime {
    pub fn location_tags(&self, change: Option<Change>) -> Result<LocationTags, String> {
        let _guard = self.edit_lock()?;
        let structure = self.structure()?;
        let mut ids = identities(&self.root, &structure.episodes)?;
        if let Some(change) = change {
            if !structure.locations.contains(&change.name) {
                return Err("Unknown location. Refresh the project.".into());
            }
            let path = tags_path(&self.root, &change.name)?;
            let mut tags = load(&path)?;
            let current = resolve(&tags, &ids);
            if current != change.previous {
                return Err("Episode tags changed. Refresh and try again.".into());
            }
            let requested = change
                .episodes
                .iter()
                .map(|name| project::episode(&structure, Some(name)))
                .collect::<Result<Vec<_>, _>>()?;
            if requested.len() != change.episodes.iter().collect::<HashSet<_>>().len() {
                return Err("Duplicate episode tag".into());
            }
            if current != change.episodes {
                tags.episodes.clear();
                for ep in requested {
                    tags.episodes
                        .push(ensure_identity(&self.root, &ep, &mut ids)?);
                }
                let json = serde_json::to_string_pretty(&tags).map_err(|e| e.to_string())?;
                manifest::atomic_write(&path, format!("{json}\n").as_bytes())?;
            }
        }

        let mut result = LocationTags::default();
        for name in structure.locations {
            match tags_path(&self.root, &name).and_then(|path| load(&path)) {
                Ok(tags) if !tags.episodes.is_empty() => {
                    result.assignments.insert(name, resolve(&tags, &ids));
                }
                Ok(_) => {}
                Err(error) => {
                    result.errors.insert(name, error);
                }
            }
        }
        Ok(result)
    }
}

#[cfg(test)]
mod tests;
