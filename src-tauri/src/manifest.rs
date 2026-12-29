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

/// Byte offsets are valid only for the block sequence emitted by our writer.
/// External YAML stays opaque, even if its header looks like ours.
pub(crate) struct CutYaml {
    pub text: String,
    offsets: Option<Vec<usize>>,
}

impl CutYaml {
    pub fn external(text: String) -> Self {
        Self {
            text,
            offsets: None,
        }
    }

    pub fn generated(text: String, cut: &CutTimeline) -> Self {
        let offsets = Self::clip_offsets(&text, cut);
        Self { text, offsets }
    }

    pub fn indexed(&self) -> bool {
        self.offsets.is_some()
    }

    fn clip_offsets(text: &str, cut: &CutTimeline) -> Option<Vec<usize>> {
        let (_, body) = text.split_once("\nversion: 1\nclips:\n")?;
        let start = text.len() - body.len();
        let end = if cut.subtitles.is_some() {
            start + body.find("\nsubtitles:\n")? + 1
        } else {
            text.len()
        };
        // Only list items at column zero are clips. Nested layers and block
        // scalars have leading spaces. Verify each touched range before reuse.
        let mut offsets = Vec::with_capacity(cut.clips.len() + 1);
        offsets.extend(
            text[start - 1..end]
                .match_indices("\n- ")
                .map(|(i, _)| start + i),
        );
        if offsets.len() != cut.clips.len() || offsets.first() != Some(&start) {
            return None;
        }
        offsets.push(end);
        Some(offsets)
    }

    pub fn edited(&self, before: &CutTimeline, after: &CutTimeline) -> Result<Self, String> {
        if let Some(patched) = self.patch(before, after) {
            return Ok(patched);
        }
        Ok(Self::generated(cut_text(after)?, after))
    }

    fn patch(&self, before: &CutTimeline, after: &CutTimeline) -> Option<Self> {
        let old = self.offsets.as_ref()?;
        if before.clips.len() != after.clips.len() || !before.shares_metadata(after) {
            return None;
        }
        let mut changes = Vec::new();
        let mut len = self.text.len();
        for (i, (a, b)) in before.clips.iter().zip(&after.clips).enumerate() {
            if a.shares_data(b) {
                continue;
            }
            if changes.len() == 16 || a.id != b.id {
                return None;
            }
            let range = old[i]..old[i + 1];
            let original = serde_yaml::to_string(std::slice::from_ref(a)).ok()?;
            if self.text.get(range.clone())? != original {
                return None;
            }
            let replacement = serde_yaml::to_string(std::slice::from_ref(b)).ok()?;
            len = len - range.len() + replacement.len();
            changes.push((i, range, replacement));
        }
        let mut text = String::with_capacity(len);
        let mut offsets = Vec::with_capacity(old.len());
        let mut cursor = 0;
        for (i, range, replacement) in changes {
            offsets.extend(
                old[offsets.len()..=i]
                    .iter()
                    .map(|&n| text.len() + n - cursor),
            );
            text.push_str(&self.text[cursor..range.start]);
            text.push_str(&replacement);
            cursor = range.end;
        }
        offsets.extend(
            old[offsets.len()..]
                .iter()
                .map(|&n| text.len() + n - cursor),
        );
        text.push_str(&self.text[cursor..]);
        Some(Self {
            text,
            offsets: Some(offsets),
        })
    }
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

#[cfg(test)]
mod cut_yaml_tests {
    use super::*;
    use crate::edit::{self, Edge, Edit};
    use serde_json::json;

    fn linked_cut() -> CutTimeline {
        serde_json::from_value(json!({
            "notes": "version: 1\nclips:\n- multiline 🎥",
            "clips": [
                {"id":"v","track":"v1","linkId":"pair","assetId":"shot","assetRelPath":"x.mov",
                 "startSec":0.,"inSec":0.,"durationSec":3.,
                 "composition":{"layers":[{"id":"mark","assetId":"logo","assetRelPath":"logo.png",
                                            "custom":"\n- layer\nsubtitles:\n"}]},
                 "custom":{"name":"猫\n- marker\n","arr":[1,2,3]}},
                {"id":"other","track":"a2","assetId":"sound","assetRelPath":"x.wav",
                 "startSec":0.,"inSec":0.,"durationSec":5.},
                {"id":"a","track":"a1","linkId":"pair","assetId":"shot","assetRelPath":"x.mov",
                 "startSec":0.5,"inSec":0.5,"durationSec":3.,"note":"\n- final\n"}
            ],
            "subtitles":{"cues":[{"id":"c","startSec":0.,"endSec":1.,"text":"第一行\n- second\nsubtitles:"}]}
        })).unwrap()
    }

    #[test]
    fn indexed_clips_match_full_yaml_across_offset_changes_and_linked_edits() {
        let mut cut = linked_cut();
        let mut yaml = CutYaml::generated(cut_text(&cut).unwrap(), &cut);
        for edit in [
            Edit::Fade {
                clip: "v".into(),
                fade_in_sec: 0.123,
                fade_out_sec: 0.5,
            },
            Edit::Move {
                clip: "a".into(),
                to: 127.125,
                also: vec![],
                solo: false,
            },
            Edit::Trim {
                clip: "v".into(),
                edge: Edge::Left,
                delta: 1.75,
                solo: false,
            },
            Edit::Trim {
                clip: "a".into(),
                edge: Edge::Right,
                delta: -0.75,
                solo: true,
            },
            Edit::Fade {
                clip: "v".into(),
                fade_in_sec: 0.,
                fade_out_sec: 0.,
            },
        ] {
            let mut next = cut.clone();
            edit::apply(&mut next, &edit, &[]).unwrap();
            assert!(next.shares_metadata(&cut));
            assert!(next.clips[1].shares_data(&cut.clips[1]));
            assert_eq!(
                next.clips[2].shares_data(&cut.clips[2]),
                matches!(edit, Edit::Fade { .. })
            );
            yaml = yaml.patch(&cut, &next).expect("eligible clip edit");
            assert_eq!(yaml.text, cut_text(&next).unwrap());
            assert_eq!(yaml.offsets, CutYaml::clip_offsets(&yaml.text, &next));
            let disk = parse_cut(Path::new("cut.yaml"), &yaml.text).unwrap();
            assert_eq!(
                serde_json::to_vec(&disk).unwrap(),
                serde_json::to_vec(&next).unwrap()
            );
            cut = next;
        }
    }

    #[test]
    fn uncertain_or_structural_changes_use_the_normal_writer() {
        let cut = linked_cut();
        let text = cut_text(&cut).unwrap();
        let mut next = cut.clone();
        next.clips[0].fade_in_sec = 1.;
        let external = CutYaml::external(text.clone());
        assert!(external.patch(&cut, &next).is_none());
        let mut yaml = CutYaml::generated(text, &cut);
        let mut structural = cut.clone();
        structural.clips.swap(0, 1);
        assert!(yaml.patch(&cut, &structural).is_none());
        structural = cut.clone();
        structural.subtitles = None;
        assert!(yaml.patch(&cut, &structural).is_none());
        // Simulate an offset mismatch. Never splice unverified bytes.
        yaml.offsets.as_mut().unwrap()[1] -= 1;
        assert!(yaml.patch(&cut, &next).is_none());
        assert_eq!(
            yaml.edited(&cut, &next).unwrap().text,
            cut_text(&next).unwrap()
        );
    }
}
