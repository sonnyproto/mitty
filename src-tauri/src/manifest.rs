use crate::models::{BoardManifest, CutTimeline, EpisodeInfo, ProjectStructure};
use serde::de::DeserializeOwned;
use std::collections::BTreeSet;
use std::fs;
use std::io::{ErrorKind, Write};
use std::path::{Path, PathBuf};

/// A missing file is a new document. Broken or unreadable documents must never
/// be treated as empty and overwritten by a subsequent edit.
pub fn read_text(path: &Path) -> Result<String, String> {
    match fs::read_to_string(path) {
        Ok(s) => Ok(s),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(String::new()),
        Err(e) => Err(format!("cannot read {}: {e}", path.display())),
    }
}

fn yaml<T: DeserializeOwned + Default>(path: &Path) -> Result<T, String> {
    parse_yaml(path, &read_text(path)?)
}

fn parse_yaml<T: DeserializeOwned + Default>(path: &Path, raw: &str) -> Result<T, String> {
    if raw.trim().is_empty() {
        return Ok(T::default());
    }
    serde_yaml::from_str(raw).map_err(|e| format!("cannot parse {}: {e}", path.display()))
}

pub fn atomic_write(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let dir = path.parent().ok_or("missing parent directory")?;
    let mut tmp = tempfile::NamedTempFile::new_in(dir).map_err(|e| e.to_string())?;
    tmp.write_all(bytes).map_err(|e| e.to_string())?;
    tmp.persist(path)
        .map_err(|e| format!("cannot replace {}: {e}", path.display()))?;
    Ok(())
}

pub fn mitty_dir(project_root: &Path) -> PathBuf {
    project_root.join(".mitty")
}

pub fn board_path(project_root: &Path) -> PathBuf {
    mitty_dir(project_root).join("board.yaml")
}

pub fn index_db_path(project_root: &Path) -> PathBuf {
    mitty_dir(project_root).join("index.db")
}

pub fn thumbs_dir(project_root: &Path) -> PathBuf {
    mitty_dir(project_root).join("cache").join("thumbs")
}

pub fn audio_cache_dir(project_root: &Path) -> PathBuf {
    mitty_dir(project_root).join("cache").join("audio")
}

pub fn cut_path(project_root: &Path, episode_id: &str, implicit_root: bool) -> PathBuf {
    if implicit_root {
        mitty_dir(project_root).join("cut.yaml")
    } else {
        project_root
            .join("episodes")
            .join(episode_id)
            .join("cut.yaml")
    }
}

pub fn act_draft_path(
    project_root: &Path,
    episode_id: &str,
    implicit_root: bool,
    act: &str,
) -> PathBuf {
    if implicit_root {
        project_root.join("acts").join(act).join("draft.md")
    } else {
        project_root
            .join("episodes")
            .join(episode_id)
            .join("acts")
            .join(act)
            .join("draft.md")
    }
}

pub fn save_act_draft(
    project_root: &Path,
    episode_id: &str,
    implicit_root: bool,
    act: &str,
    content: &str,
) -> Result<(), String> {
    let path = act_draft_path(project_root, episode_id, implicit_root, act);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("failed to create act dir: {e}"))?;
    }
    atomic_write(&path, content.as_bytes())
}

pub fn sidecar_srt_path(media_abs_path: &Path) -> PathBuf {
    media_abs_path.with_extension("srt")
}

pub fn load_sidecar_srt(media_abs_path: &Path) -> Option<String> {
    let path = sidecar_srt_path(media_abs_path);
    if path.is_symlink() {
        return None;
    }
    let raw = fs::read_to_string(path).ok()?;
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(raw)
    }
}

pub fn save_sidecar_srt(media_abs_path: &Path, content: &str) -> Result<Option<String>, String> {
    let path = sidecar_srt_path(media_abs_path);
    if content.trim().is_empty() {
        if let Err(e) = fs::remove_file(&path) {
            if e.kind() != ErrorKind::NotFound {
                return Err(format!("failed to remove subtitle: {e}"));
            }
        }
        return Ok(None);
    }
    atomic_write(&path, content.as_bytes())?;
    Ok(Some(content.to_string()))
}

pub fn ensure_project_dirs(project_root: &Path) -> Result<(), String> {
    fs::create_dir_all(thumbs_dir(project_root))
        .map_err(|e| format!("failed to create thumbs dir: {e}"))?;
    fs::create_dir_all(audio_cache_dir(project_root))
        .map_err(|e| format!("failed to create audio cache dir: {e}"))?;
    Ok(())
}

pub fn read_manifest(project_root: &Path) -> Result<BoardManifest, String> {
    let b: BoardManifest = yaml(&board_path(project_root))?;
    if b.version != 1 {
        return Err(format!("unsupported board version {}", b.version));
    }
    Ok(b)
}

pub fn save_manifest(project_root: &Path, manifest: &BoardManifest) -> Result<String, String> {
    ensure_project_dirs(project_root)?;
    let path = board_path(project_root);
    let yaml = serde_yaml::to_string(manifest)
        .map_err(|e| format!("failed to serialize board.yaml: {e}"))?;
    let header = "# Mitty board manifest — plain-text source of truth (safe for git & AI agents)\n";
    let content = format!("{header}{yaml}");
    let content_hash = blake3::hash(content.as_bytes()).to_hex().to_string();
    atomic_write(&path, content.as_bytes())?;
    Ok(content_hash)
}

pub fn hash_manifest_file(project_root: &Path) -> Option<String> {
    let bytes = fs::read(board_path(project_root)).ok()?;
    Some(blake3::hash(&bytes).to_hex().to_string())
}

pub fn read_cut(
    project_root: &Path,
    episode_id: &str,
    implicit_root: bool,
) -> Result<CutTimeline, String> {
    read_cut_file(&cut_path(project_root, episode_id, implicit_root))
}

pub fn read_cut_file(path: &Path) -> Result<CutTimeline, String> {
    parse_cut(path, &read_text(path)?)
}

pub(crate) fn check_cut_version(version: u32) -> Result<(), String> {
    if version != 1 {
        return Err(format!("unsupported cut version {version}"));
    }
    Ok(())
}

pub fn parse_cut(path: &Path, raw: &str) -> Result<CutTimeline, String> {
    let cut: CutTimeline = parse_yaml(path, raw)?;
    check_cut_version(cut.version)?;
    if let Some(track) = &cut.subtitles {
        track.validate()?;
    }
    Ok(cut)
}

pub fn save_cut(
    project_root: &Path,
    episode_id: &str,
    implicit_root: bool,
    cut: &CutTimeline,
) -> Result<(), String> {
    save_cut_file(&cut_path(project_root, episode_id, implicit_root), cut)
}

pub fn save_cut_file(path: &Path, cut: &CutTimeline) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("failed to create cut dir: {e}"))?;
    }
    atomic_write(path, cut_text(cut)?.as_bytes())
}

pub fn cut_text(cut: &CutTimeline) -> Result<String, String> {
    let mut bytes = "# Mitty Cut Timeline — tracks: v1, a1, a2 (J-cut/L-cut via linkId), s1\n"
        .as_bytes()
        .to_vec();
    serde_yaml::to_writer(&mut bytes, cut)
        .map_err(|e| format!("failed to serialize cut.yaml: {e}"))?;
    String::from_utf8(bytes).map_err(|e| format!("failed to encode cut.yaml: {e}"))
}

fn list_subdirs(dir: &Path) -> Vec<String> {
    let Ok(rd) = fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut names = BTreeSet::new();
    for entry in rd.flatten() {
        let Ok(ft) = entry.file_type() else { continue };
        if !ft.is_dir() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().to_string();
        if !name.starts_with('.') {
            names.insert(name);
        }
    }
    names.into_iter().collect()
}

fn humanize_slug(slug: &str) -> String {
    slug.to_string()
}

/// Discovers the project library, `episodes/*/acts/*`,
/// or root `acts/*` (shown under the same default episode in legacy projects).
pub fn discover_structure(project_root: &Path, asset_rel_paths: &[String]) -> ProjectStructure {
    let mut characters: BTreeSet<String> =
        list_subdirs(&project_root.join("assets").join("characters"))
            .into_iter()
            .collect();
    let mut locations: BTreeSet<String> = crate::project::LOCATION_ROOTS
        .iter()
        .flat_map(|base| list_subdirs(&project_root.join(base)))
        .collect();
    let mut props: BTreeSet<String> = list_subdirs(&project_root.join("assets/props"))
        .into_iter()
        .collect();

    let ep_dir = project_root.join("episodes");
    let ep_dirs = list_subdirs(&ep_dir);

    let mut episodes: Vec<EpisodeInfo> = Vec::new();
    if !ep_dirs.is_empty() {
        for ep_id in ep_dirs {
            let act_dirs = list_subdirs(&ep_dir.join(&ep_id).join("acts"));
            episodes.push(EpisodeInfo {
                label: humanize_slug(&ep_id),
                id: ep_id,
                acts: if act_dirs.is_empty() {
                    vec!["act-01".to_string()]
                } else {
                    act_dirs
                },
                implicit_root: false,
            });
        }
    } else {
        let root_acts = list_subdirs(&project_root.join("acts"));
        episodes.push(EpisodeInfo {
            id: "ep-01".to_string(),
            label: "Episode 01".to_string(),
            acts: if root_acts.is_empty() {
                vec!["act-01".to_string()]
            } else {
                root_acts
            },
            implicit_root: true,
        });
    }

    for ep in &mut episodes {
        if let Ok(ordered) = crate::sequence::ordered(project_root, ep) {
            ep.acts = ordered;
        }
    }

    // Check whether any media lives outside structured folders
    let mut has_unsorted = false;
    for rel in asset_rel_paths {
        has_unsorted |= crate::project::is_unsorted(rel);
        // Include indexed media even while directory events are arriving.
        let (names, rest) = if let Some(path) = rel.strip_prefix("assets/characters/") {
            (&mut characters, path)
        } else if let Some(path) = crate::project::location_relative(rel) {
            (&mut locations, path)
        } else if let Some(path) = rel.strip_prefix("assets/props/") {
            (&mut props, path)
        } else {
            continue;
        };
        if let Some((folder, _)) = rest.split_once('/') {
            names.insert(folder.to_owned());
        }
    }

    ProjectStructure {
        characters: characters.into_iter().collect(),
        locations: locations.into_iter().collect(),
        props: props.into_iter().collect(),
        episodes,
        has_unsorted,
    }
}
