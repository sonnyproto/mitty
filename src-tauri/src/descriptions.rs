//! Short, owner-scoped documents. Only an explicit get opens the full text.
use crate::{manifest, models::EpisodeInfo, models::ProjectStructure, project};
use serde_json::{json, Value};
use std::{
    fs::File,
    io::{ErrorKind, Read},
    path::Path,
};

pub const PREFIX: &str = "description:";
pub const FILE: &str = "description.md";
pub const ROOT_FILE: &str = "episode-description.md";
const PAGE: usize = 20;
const PREVIEW: usize = 240;

pub fn key(ep: &EpisodeInfo, act: Option<&str>) -> Result<String, String> {
    let mut key = format!("{PREFIX}{}", ep.id);
    if let Some(name) = act {
        key.push('/');
        key.push_str(project::act(ep, Some(name))?);
    }
    Ok(key)
}

fn source(ep: &EpisodeInfo, act: Option<&str>) -> String {
    match act {
        Some(name) => format!("{}/{FILE}", project::act_dir(ep, name)),
        None if ep.implicit_root => ROOT_FILE.to_owned(),
        None => format!("episodes/{}/{FILE}", ep.id),
    }
}

// Resolve the logical owner again under the edit lock. Never trust an old
// layout or recreate a renamed folder from a stale editor's file path.
pub fn resolve(root: &Path, key: &str) -> Result<String, String> {
    let owner = key.strip_prefix(PREFIX).ok_or("invalid description key")?;
    let (id, act) = owner
        .split_once('/')
        .map_or((owner, None), |(id, a)| (id, Some(a)));
    project::check_name(id)?;
    let structure = manifest::discover_structure(root, &[]);
    let ep = project::episode(&structure, Some(id))?;
    if let Some(name) = act {
        project::act(&ep, Some(name))?;
    }
    Ok(source(&ep, act))
}

fn preview(root: &Path, ep: &EpisodeInfo, act: Option<&str>) -> Result<Value, String> {
    let path = project::inside(root, &source(ep, act))?;
    let mut bytes = Vec::new();
    // A Unicode scalar takes at most four bytes. Read one extra byte to
    // detect truncation without loading arbitrarily long Markdown files.
    match File::open(&path) {
        Ok(file) => {
            file.take((4 * PREVIEW + 1) as u64)
                .read_to_end(&mut bytes)
                .map_err(|e| format!("cannot read {}: {e}", path.display()))?;
        }
        Err(e) if e.kind() == ErrorKind::NotFound => {}
        Err(e) => return Err(format!("cannot open {}: {e}", path.display())),
    }
    let text = String::from_utf8_lossy(&bytes);
    let mut chars = text.chars();
    let summary: String = chars.by_ref().take(PREVIEW).collect();
    Ok(json!({"episode":ep.id,"act":act,"summary":summary,"truncated":chars.next().is_some()}))
}

pub fn list(
    root: &Path,
    structure: &ProjectStructure,
    episode: Option<&str>,
    offset: usize,
) -> Result<Value, String> {
    let (items, count) = if let Some(id) = episode {
        let ep = project::episode(structure, Some(id))?;
        let items = ep
            .acts
            .iter()
            .skip(offset)
            .take(PAGE)
            .map(|name| preview(root, &ep, Some(name)))
            .collect::<Result<Vec<_>, _>>()?;
        (items, ep.acts.len())
    } else {
        let items = structure
            .episodes
            .iter()
            .skip(offset)
            .take(PAGE)
            .map(|ep| preview(root, ep, None))
            .collect::<Result<Vec<_>, _>>()?;
        (items, structure.episodes.len())
    };
    let end = offset + items.len();
    Ok(json!({"items":items, "nextOffset":(end < count).then_some(end)}))
}
