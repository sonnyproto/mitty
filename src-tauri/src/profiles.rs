//! Each library object owns its profile alongside its media.
//! A direct document key opens the file without adding it to project memory.
use crate::{notes, project};
use std::path::Path;

// A colon is invalid in a regular note path, so profile keys cannot shadow notes.
pub const PREFIX: &str = "profile:";
pub const FILE: &str = "profile.md";

pub fn initialize(root: &Path, rel: &str, kind: &str) -> Result<(), String> {
    let template = match kind {
        "character" => "## Identity\n\n## Appearance\n\n## Personality\n",
        "location" | "environment" => "## Description\n\n## Atmosphere\n\n## Lighting\n",
        "prop" => "## Description\n\n## Appearance\n\n## Purpose\n",
        _ => return Err("unknown library type".into()),
    };
    let dest = project::inside(root, &format!("{rel}/{FILE}"))?;
    if dest.exists() && !dest.is_file() {
        return Err(format!("not a regular profile: {rel}/{FILE}"));
    }
    notes::create_missing(&root.join(rel), FILE, template)
}

pub fn resolve(root: &Path, path: &str) -> Result<String, String> {
    let (collection, name) = path
        .strip_prefix(PREFIX)
        .and_then(|s| s.strip_suffix(".md"))
        .and_then(|s| s.split_once('/'))
        .ok_or("invalid profile link")?;
    project::check_name(name)?;
    let owner = match collection {
        "characters" | "props" => format!("assets/{collection}/{name}"),
        "locations" => project::location_dir(root, name)?,
        _ => return Err("unknown library collection".into()),
    };
    if !project::inside(root, &owner)?.is_dir() {
        return Err(format!("library folder not found: {owner}"));
    }
    Ok(format!("{owner}/{FILE}"))
}
