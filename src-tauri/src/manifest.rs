use crate::models::{BoardManifest, CutTimeline, EpisodeInfo, ProjectStructure};
use std::collections::BTreeSet;
use std::fs;
use std::path::{Path, PathBuf};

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

pub fn proxies_dir(project_root: &Path) -> PathBuf {
    mitty_dir(project_root).join("cache").join("proxies")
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

pub fn load_act_draft(
    project_root: &Path,
    episode_id: &str,
    implicit_root: bool,
    act: &str,
) -> String {
    let path = act_draft_path(project_root, episode_id, implicit_root, act);
    fs::read_to_string(path).unwrap_or_default()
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
    let tmp = path.with_extension("md.tmp");
    fs::write(&tmp, content.as_bytes()).map_err(|e| format!("failed to write draft.md: {e}"))?;
    fs::rename(&tmp, &path).map_err(|e| format!("failed to commit draft.md: {e}"))?;
    Ok(())
}

pub fn sidecar_srt_path(media_abs_path: &Path) -> PathBuf {
    media_abs_path.with_extension("srt")
}

pub fn load_sidecar_srt(media_abs_path: &Path) -> Option<String> {
    let raw = fs::read_to_string(sidecar_srt_path(media_abs_path)).ok()?;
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
        let _ = fs::remove_file(&path);
        return Ok(None);
    }
    let tmp = path.with_extension("srt.tmp");
    fs::write(&tmp, content.as_bytes()).map_err(|e| format!("failed to write srt: {e}"))?;
    fs::rename(&tmp, &path).map_err(|e| format!("failed to commit srt: {e}"))?;
    Ok(Some(content.to_string()))
}

pub fn ensure_project_dirs(project_root: &Path) -> Result<(), String> {
    fs::create_dir_all(thumbs_dir(project_root))
        .map_err(|e| format!("failed to create thumbs dir: {e}"))?;
    fs::create_dir_all(proxies_dir(project_root))
        .map_err(|e| format!("failed to create proxies dir: {e}"))?;
    fs::create_dir_all(audio_cache_dir(project_root))
        .map_err(|e| format!("failed to create audio cache dir: {e}"))?;
    Ok(())
}

pub fn load_manifest(project_root: &Path) -> BoardManifest {
    let path = board_path(project_root);
    match fs::read_to_string(&path) {
        Ok(raw) => serde_yaml::from_str::<BoardManifest>(&raw).unwrap_or_default(),
        Err(_) => BoardManifest::default(),
    }
}

pub fn save_manifest(project_root: &Path, manifest: &BoardManifest) -> Result<String, String> {
    ensure_project_dirs(project_root)?;
    let path = board_path(project_root);
    let tmp = path.with_extension("yaml.tmp");
    let yaml = serde_yaml::to_string(manifest)
        .map_err(|e| format!("failed to serialize board.yaml: {e}"))?;
    let header = "# Mitty board manifest — plain-text source of truth (safe for git & AI agents)\n";
    let content = format!("{header}{yaml}");
    let content_hash = blake3::hash(content.as_bytes()).to_hex().to_string();
    fs::write(&tmp, content.as_bytes())
        .map_err(|e| format!("failed to write temp board.yaml: {e}"))?;
    fs::rename(&tmp, &path)
        .map_err(|e| format!("failed to commit board.yaml: {e}"))?;
    Ok(content_hash)
}

pub fn hash_manifest_file(project_root: &Path) -> Option<String> {
    let bytes = fs::read(board_path(project_root)).ok()?;
    Some(blake3::hash(&bytes).to_hex().to_string())
}

pub fn load_cut(project_root: &Path, episode_id: &str, implicit_root: bool) -> CutTimeline {
    let path = cut_path(project_root, episode_id, implicit_root);
    match fs::read_to_string(&path) {
        Ok(raw) => serde_yaml::from_str::<CutTimeline>(&raw).unwrap_or_default(),
        Err(_) => CutTimeline::default(),
    }
}

pub fn save_cut(
    project_root: &Path,
    episode_id: &str,
    implicit_root: bool,
    cut: &CutTimeline,
) -> Result<(), String> {
    let path = cut_path(project_root, episode_id, implicit_root);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("failed to create cut dir: {e}"))?;
    }
    let tmp = path.with_extension("yaml.tmp");
    let yaml =
        serde_yaml::to_string(cut).map_err(|e| format!("failed to serialize cut.yaml: {e}"))?;
    let header = "# Mitty Cut Timeline — tracks: v1, a1, a2 (J-cut/L-cut via linkId)\n";
    fs::write(&tmp, format!("{header}{yaml}").as_bytes())
        .map_err(|e| format!("failed to write temp cut.yaml: {e}"))?;
    fs::rename(&tmp, &path).map_err(|e| format!("failed to commit cut.yaml: {e}"))?;
    Ok(())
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
    slug.split(['-', '_'])
        .filter(|s| !s.is_empty())
        .map(|part| {
            let mut chars = part.chars();
            match chars.next() {
                None => String::new(),
                Some(first) => first.to_uppercase().collect::<String>() + chars.as_str(),
            }
        })
        .collect::<Vec<_>>()
        .join(" ")
}

/// Discovers `assets/characters/*`, `assets/environments/*`, `episodes/*/acts/*`,
/// or root `acts/*` (mapped to a single implicit episode so single-episode UI stays clean).
pub fn discover_structure(project_root: &Path, asset_rel_paths: &[String]) -> ProjectStructure {
    let mut characters: BTreeSet<String> = list_subdirs(&project_root.join("assets").join("characters"))
        .into_iter()
        .collect();
    let mut environments: BTreeSet<String> =
        list_subdirs(&project_root.join("assets").join("environments"))
            .into_iter()
            .collect();

    // Also accept `assets/scenes/*` as environments for convenience
    for s in list_subdirs(&project_root.join("assets").join("scenes")) {
        environments.insert(s);
    }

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

    // Check whether any media lives outside structured folders
    let mut has_unsorted = false;
    for rel in asset_rel_paths {
        let in_assets = rel.starts_with("assets/characters/")
            || rel.starts_with("assets/environments/")
            || rel.starts_with("assets/scenes/");
        let in_ep = rel.starts_with("episodes/") || rel.starts_with("acts/");
        if !in_assets && !in_ep {
            has_unsorted = true;
            break;
        }
        // Also discover character/environment names from paths if present
        if let Some(rest) = rel.strip_prefix("assets/characters/") {
            if let Some((folder, _)) = rest.split_once('/') {
                characters.insert(folder.to_string());
            }
        } else if let Some(rest) = rel
            .strip_prefix("assets/environments/")
            .or_else(|| rel.strip_prefix("assets/scenes/"))
        {
            if let Some((folder, _)) = rest.split_once('/') {
                environments.insert(folder.to_string());
            }
        }
    }

    ProjectStructure {
        characters: characters.into_iter().collect(),
        environments: environments.into_iter().collect(),
        episodes,
        has_unsorted,
    }
}
