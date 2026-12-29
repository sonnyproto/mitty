//! Filesystem operations used by both the Tauri commands and the agent CLI.
use crate::cut_history::SharedCutState;
use crate::descriptions;
use crate::edit::{self, Edit};
use crate::manifest;
use crate::media;
use crate::models::{Asset, EpisodeInfo, MediaKind, ProjectStructure};
use crate::sequence::{self, Target};
use crate::worker::ProjectRuntime;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;

pub fn check_name(name: &str) -> Result<(), String> {
    if name.is_empty()
        || name.starts_with('.')
        || name.contains(['/', '\\', ':', '\0'])
        || name.trim().is_empty()
    {
        Err(format!("invalid project path component: {name:?}"))
    } else {
        Ok(())
    }
}

pub fn check_relative(rel: &str) -> Result<(), String> {
    for part in rel.split('/') {
        check_name(part)?;
    }
    Ok(())
}

/// No implicit traversal through symlinked project subdirectories on writes.
pub fn inside(root: &Path, rel: &str) -> Result<PathBuf, String> {
    check_relative(rel)?;
    let mut target = root.to_owned();
    for part in rel.split('/') {
        target.push(part);
        if target.is_symlink() {
            return Err(format!("symbolic link in project path: {rel}"));
        }
    }
    Ok(target)
}

pub fn check_private_dirs(root: &Path) -> Result<(), String> {
    for p in [
        ".mitty",
        ".mitty/cache",
        ".mitty/cache/audio",
        ".mitty/cache/thumbs",
        ".mitty/index.db",
        ".mitty/board.yaml",
        ".mitty/cut.yaml",
        ".mitty/editor.lock",
    ] {
        if root.join(p).is_symlink() {
            return Err(format!("symlink in project metadata: {p}"));
        }
    }
    Ok(())
}

// New episodes, new acts and the default tree share the same empty contents.
// Initializing an existing folder must never truncate an authored draft.
fn ensure_act(root: &Path, rel: &str) -> Result<(), String> {
    let draft = inside(root, &format!("{rel}/draft.md"))?;
    fs::create_dir_all(inside(root, &format!("{rel}/generations"))?)
        .map_err(|e| format!("create act: {e}"))?;
    if !draft.exists() {
        fs::File::create_new(draft).map_err(|e| e.to_string())?;
    }
    Ok(())
}

pub fn init(root: &Path) -> Result<(), String> {
    check_private_dirs(root)?;
    // Reopening or initializing an old project must not shadow its root acts.
    for rel in ["assets/characters", "assets/locations", "assets/props"] {
        fs::create_dir_all(inside(root, rel)?).map_err(|e| e.to_string())?;
    }
    if !root.join("acts").is_dir()
        && !root.join(ROOT_POOL).is_dir()
        && !root.join("episodes").read_dir().is_ok_and(|rd| {
            rd.flatten()
                .any(|d| d.path().is_dir() && !d.file_name().to_string_lossy().starts_with('.'))
        })
    {
        ensure_act(root, "episodes/ep-01/acts/act-01")?;
    }
    manifest::ensure_project_dirs(root)?;
    crate::notes::init(root)
}

pub fn find_asset<'a>(assets: &'a [Asset], key: &str) -> Result<&'a Asset, String> {
    let normalized = key.replace('\\', "/");
    let asset = assets
        .iter()
        .find(|a| a.id == key || a.rel_path == normalized)
        .ok_or_else(|| format!("asset not found (use an id or project-relative path): {key}"))?;
    crate::ideas::require_production(&asset.rel_path)?;
    Ok(asset)
}

pub fn episode(structure: &ProjectStructure, id: Option<&str>) -> Result<EpisodeInfo, String> {
    match id {
        Some(id) => structure
            .episodes
            .iter()
            .find(|e| e.id == id)
            .cloned()
            .ok_or_else(|| format!("episode not found: {id}")),
        None if structure.episodes.len() == 1 => Ok(structure.episodes[0].clone()),
        None => Err("choose an episode with --episode".into()),
    }
}

pub fn act<'a>(ep: &'a EpisodeInfo, name: Option<&'a str>) -> Result<&'a str, String> {
    match name {
        Some(a) if ep.acts.iter().any(|n| n == a) => Ok(a),
        Some(a) => Err(format!("act not found in {}: {a}", ep.id)),
        None if ep.acts.len() == 1 => Ok(&ep.acts[0]),
        None => Err("choose an act with --act".into()),
    }
}

pub fn act_dir(ep: &EpisodeInfo, act: &str) -> String {
    if ep.implicit_root {
        format!("acts/{act}")
    } else {
        format!("episodes/{}/acts/{act}", ep.id)
    }
}

// Root generations/ is the project-wide Unsorted inbox in both layouts.
pub const ROOT_POOL: &str = "episode-generations";

pub fn pool_dir(ep: &EpisodeInfo) -> String {
    if ep.implicit_root {
        ROOT_POOL.into()
    } else {
        format!("episodes/{}/generations", ep.id)
    }
}

/// A pool is a view over the episode's own media and its old act folders.
/// Never move or rename existing takes just because a project was opened.
pub fn in_pool(ep: &EpisodeInfo, rel: &str) -> bool {
    let (path, pool) = if ep.implicit_root {
        (rel, ROOT_POOL)
    } else {
        let Some((id, path)) = rel
            .strip_prefix("episodes/")
            .and_then(|s| s.split_once('/'))
        else {
            return false;
        };
        if id != ep.id {
            return false;
        }
        (path, "generations")
    };
    let Some((owner, rest)) = path.split_once('/') else {
        return false;
    };
    (owner == pool && !rest.is_empty())
        || (owner == "acts"
            && rest
                .split_once('/')
                .is_some_and(|(act, file)| !file.is_empty() && ep.acts.iter().any(|s| s == act)))
}

pub(crate) fn episode_media(rel: &str) -> bool {
    matches!(
        rel.split_once('/'),
        Some(("episodes" | "acts" | ROOT_POOL, _))
    )
}

/// Shared library and Unsorted sources stay usable in every cut. Existing
/// cross-episode references remain playable, but cannot be newly assigned.
pub(crate) fn check_source_episode(ep: &EpisodeInfo, rel: &str) -> Result<(), String> {
    if episode_media(rel) && !in_pool(ep, rel) {
        return Err(format!(
            "Choose media from this episode's Generation Pool: {rel}"
        ));
    }
    Ok(())
}

// Old projects may still store a location under either earlier folder name.
// Keep its real path when adding media so its board and timeline ids stay valid.
pub const LOCATION_ROOTS: [&str; 3] = ["assets/locations", "assets/environments", "assets/scenes"];

pub fn is_unsorted(rel: &str) -> bool {
    !crate::ideas::is_media(rel)
        && !episode_media(rel)
        && !["assets/characters/", "assets/props/"]
            .iter()
            .any(|prefix| rel.starts_with(prefix))
        && location_relative(rel).is_none()
}

pub fn location_relative(rel: &str) -> Option<&str> {
    LOCATION_ROOTS
        .iter()
        .find_map(|prefix| rel.strip_prefix(prefix)?.strip_prefix('/'))
}

pub fn is_library_image(rel: &str, kind: MediaKind) -> bool {
    kind == MediaKind::Image
        && rel
            .strip_prefix("assets/characters/")
            .or_else(|| rel.strip_prefix("assets/props/"))
            .or_else(|| location_relative(rel))
            .and_then(|path| path.split_once('/'))
            .is_some_and(|(name, file)| !name.is_empty() && !file.is_empty())
}

fn existing_location(root: &Path, name: &str) -> Result<Option<String>, String> {
    check_name(name)?;
    let mut found = None;
    for base in LOCATION_ROOTS {
        let rel = format!("{base}/{name}");
        if inside(root, &rel)?.is_dir() {
            if found.is_some() {
                return Err(format!("multiple location folders named {name}. Resolve duplicate folders before editing"));
            }
            found = Some(rel);
        }
    }
    Ok(found)
}

pub fn location_dir(root: &Path, name: &str) -> Result<String, String> {
    Ok(existing_location(root, name)?.unwrap_or_else(|| format!("assets/locations/{name}")))
}

pub(crate) fn folder(raw: &str) -> Result<String, String> {
    let clean: String = raw
        .trim()
        .chars()
        .filter(|c| !matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|'))
        .collect();
    let clean = clean.trim().trim_start_matches('.').trim();
    check_name(clean)?;
    Ok(clean.to_string())
}

pub fn import(root: &Path, target: &str, sources: &[PathBuf]) -> Result<Vec<String>, String> {
    // Both the GUI and CLI can supply the current spelling for an older location.
    let resolved;
    let target = if let Some(name) = location_relative(target) {
        resolved = location_dir(root, name)?;
        resolved.as_str()
    } else {
        target
    };
    let dir = if target.is_empty() {
        root.to_owned()
    } else {
        inside(root, target)?
    };
    // A delayed desktop import must not recreate a deleted episode/act or
    // silently create a second pool after an implicit episode migrated.
    let board = if target == ROOT_POOL || episode_media(target) {
        let structure = manifest::discover_structure(root, &[]);
        if !structure.episodes.iter().any(|ep| {
            target == pool_dir(ep)
                || ep
                    .acts
                    .iter()
                    .any(|act| target == format!("{}/generations", act_dir(ep, act)))
        }) {
            return Err("Generation Pool moved. Refresh the project before importing.".into());
        }
        // Keep an offline take's title, memberships and edits attached to its
        // original path even if a new import happens to have the same name.
        Some(manifest::read_manifest(root)?)
    } else {
        None
    };
    let character = target.starts_with("assets/characters/") && target.split('/').count() == 3;
    let mut added = vec![];
    for src in sources {
        let Some(kind) = media::classify_media(src) else {
            continue;
        };
        let subdir = if character {
            let sub = if kind == MediaKind::Audio {
                "voices"
            } else {
                "visuals"
            };
            inside(root, &format!("{target}/{sub}"))?
        } else {
            dir.clone()
        };
        fs::create_dir_all(&subdir).map_err(|e| e.to_string())?;
        let Some(name) = src.file_name() else {
            continue;
        };
        let mut dst = subdir.join(name);
        if dst == *src {
            continue;
        }
        let stem = src.file_stem().unwrap_or_default().to_string_lossy();
        let ext = src.extension().unwrap_or_default().to_string_lossy();
        // Reserve a new destination even when agents import identically named takes.
        let mut n = 2;
        let mut input = fs::File::open(src).map_err(|e| format!("{}: {e}", src.display()))?;
        let mut file = loop {
            // Do not attach an unrelated orphaned subtitle to this take.
            let sidecar = manifest::sidecar_srt_path(&dst);
            let occupied = board.as_ref().is_some_and(|board| {
                let name = dst.file_name().unwrap_or_default().to_string_lossy();
                board.assets.contains_key(&format!("{target}/{name}"))
            });
            if occupied || sidecar.try_exists().map_err(|e| e.to_string())? || sidecar.is_symlink()
            {
                dst = subdir.join(format!("{stem}_{n}.{ext}"));
                n += 1;
                continue;
            }
            match fs::File::create_new(&dst) {
                Ok(f) => break f,
                Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
                    dst = subdir.join(format!("{stem}_{n}.{ext}"));
                    n += 1;
                }
                Err(e) => return Err(format!("{}: {e}", dst.display())),
            }
        };
        if let Err(e) = std::io::copy(&mut input, &mut file) {
            drop(file);
            let _ = fs::remove_file(&dst);
            return Err(format!("copy {}: {e}", src.display()));
        }
        added.push(
            dst.strip_prefix(root)
                .map_err(|e| e.to_string())?
                .to_string_lossy()
                .replace('\\', "/"),
        );
    }
    Ok(added)
}

impl ProjectRuntime {
    pub(crate) fn require_root(&self, expected: &Path) -> Result<(), String> {
        if self.root != expected {
            return Err("active project changed".into());
        }
        Ok(())
    }

    /// Resolve against current folders, including legacy episodes that may have migrated.
    pub(crate) fn resolve_episode(
        &self,
        id: Option<&str>,
        implicit: Option<bool>,
    ) -> Result<EpisodeInfo, String> {
        let ep = episode(&self.structure()?, id)?;
        if implicit.is_some_and(|expected| expected != ep.implicit_root) {
            return Err("episode layout changed".into());
        }
        Ok(ep)
    }

    pub(crate) fn bucket_episode(
        &self,
        kind: &str,
        id: Option<&str>,
        implicit: Option<bool>,
    ) -> Result<Option<EpisodeInfo>, String> {
        (kind == "act")
            .then(|| self.resolve_episode(id, implicit))
            .transpose()
    }

    pub fn check_episode(&self, id: &str, implicit: bool) -> Result<(), String> {
        check_name(id)?;
        if !implicit {
            inside(&self.root, &format!("episodes/{id}/cut.yaml"))?;
        }
        Ok(())
    }

    fn migrate_legacy(self: &Arc<Self>, name: &str) -> Result<(), String> {
        let rel = format!("episodes/{name}");
        let dest = inside(&self.root, &rel)?;
        if dest.exists() {
            return Err(format!("episode already exists: {name}"));
        }
        let old_cut = manifest::cut_path(&self.root, "ep-01", true);
        let new_cut = manifest::cut_path(&self.root, name, false);
        let description = inside(&self.root, descriptions::ROOT_FILE)?;
        if description.exists() && !description.is_file() {
            return Err(format!("not a regular file: {}", descriptions::ROOT_FILE));
        }
        let acts = inside(&self.root, "acts")?;
        let pool = inside(&self.root, ROOT_POOL)?;
        for dir in [&acts, &pool] {
            if dir.try_exists().map_err(|e| e.to_string())? && !dir.is_dir() {
                return Err(format!("Expected an episode folder: {}", dir.display()));
            }
        }
        self.check_relocation("acts", &format!("{rel}/acts"))?;
        self.check_relocation(ROOT_POOL, &format!("{rel}/generations"))?;
        // Once the destination exists, discovery no longer sees the implicit
        // episode. Check all of its act documents before moving anything.
        self.verify_documents()?;
        fs::create_dir_all(&dest).map_err(|e| e.to_string())?;
        let mut moved = Vec::new();
        let migrate = (|| {
            for (from, to) in [
                (old_cut, new_cut),
                (description, dest.join(descriptions::FILE)),
                (acts, dest.join("acts")),
                (pool, dest.join("generations")),
            ] {
                if from.try_exists().map_err(|e| e.to_string())? {
                    fs::rename(&from, &to).map_err(|e| e.to_string())?;
                    moved.push((from, to));
                }
            }
            Ok::<_, String>(())
        })();
        if let Err(e) = migrate {
            for (from, to) in moved.into_iter().rev() {
                let _ = fs::rename(to, from);
            }
            let _ = fs::remove_dir(&dest);
            return Err(e);
        }
        // Both directories must be in place before enumerating documents.
        // Repoint offline references too, even if the pool is absent.
        self.relocate_prefix("acts", &format!("{rel}/acts"))?;
        self.relocate_prefix(ROOT_POOL, &format!("{rel}/generations"))?;
        if !dest.join("acts/act-01").exists()
            && episode(&self.structure()?, Some(name))?.acts == ["act-01"]
        {
            ensure_act(&self.root, &format!("{rel}/acts/act-01"))?;
        }
        Ok(())
    }

    pub fn create(
        self: &Arc<Self>,
        kind: &str,
        name: &str,
        ep: Option<&EpisodeInfo>,
    ) -> Result<ProjectStructure, String> {
        let name = folder(name)?;
        let rel = match kind {
            "character" => format!("assets/characters/{name}"),
            "location" | "environment" => location_dir(&self.root, &name)?,
            "prop" => format!("assets/props/{name}"),
            "act" => {
                let ep = ep.ok_or("missing episode")?;
                let mut order = sequence::ordered(&self.root, ep)?;
                // Discovery exposes an empty Act 01 even before its first file is saved.
                let first = act_dir(ep, "act-01");
                if name != "act-01"
                    && ep.acts == ["act-01"]
                    && !inside(&self.root, &first)?.exists()
                {
                    ensure_act(&self.root, &first)?;
                }
                ensure_act(&self.root, &act_dir(ep, &name))?;
                if !order.contains(&name) {
                    order.push(name);
                    sequence::save_order(&self.root, ep, &order)?;
                }
                return self.structure();
            }
            "episode" => {
                let structure = self.structure()?;
                if structure.episodes.iter().any(|e| e.implicit_root) {
                    self.migrate_legacy("ep-01")?;
                }
                if !inside(&self.root, &format!("episodes/{name}"))?.exists() {
                    ensure_act(&self.root, &format!("episodes/{name}/acts/act-01"))?;
                }
                return self.structure();
            }
            _ => return Err(format!("unknown folder kind: {kind}")),
        };
        let dest = inside(&self.root, &rel)?;
        let new_folder = !dest.exists();
        fs::create_dir_all(&dest).map_err(|e| format!("create folder: {e}"))?;
        if let Err(error) = crate::profiles::initialize(&self.root, &rel, kind) {
            if new_folder {
                let _ = fs::remove_dir(dest);
            }
            return Err(error);
        }
        self.structure()
    }

    pub fn rename(
        self: &Arc<Self>,
        kind: &str,
        old: &str,
        new: &str,
        ep: Option<&EpisodeInfo>,
    ) -> Result<(), String> {
        check_name(old)?;
        let new = folder(new)?;
        if old == new {
            return Ok(());
        }
        let mut reordered = None;
        let dir = match kind {
            "character" => format!("assets/characters/{old}"),
            "location" | "environment" => {
                let source = location_dir(&self.root, old)?;
                if existing_location(&self.root, &new)?.is_some() {
                    return Err(format!("location already exists: {new}"));
                }
                source
            }
            "prop" => format!("assets/props/{old}"),
            "act" => {
                let ep = ep.ok_or("missing episode")?;
                let dir = act_dir(ep, act(ep, Some(old))?);
                let mut order = sequence::ordered(&self.root, ep)?;
                if let Some(name) = order.iter_mut().find(|name| name.as_str() == old) {
                    name.clone_from(&new);
                }
                reordered = Some((ep, order));
                if old == "act-01" && !inside(&self.root, &dir)?.exists() {
                    return ensure_act(&self.root, &act_dir(ep, &new));
                }
                dir
            }
            "episode" => {
                let resolved = episode(&self.structure()?, Some(old))?;
                if resolved.implicit_root {
                    return self.migrate_legacy(&new);
                }
                format!("episodes/{old}")
            }
            _ => return Err(format!("unknown folder kind: {kind}")),
        };
        let (base, _) = dir.rsplit_once('/').ok_or("missing folder parent")?;
        self.rename_folder_prefix(&dir, &format!("{base}/{new}"))?;
        if let Some((ep, order)) = reordered {
            sequence::save_order(&self.root, ep, &order)?;
        }
        Ok(())
    }

    pub(crate) fn original_revision(&self, id: &str) -> Option<crate::db::SourceRevision> {
        let revision = self.db.source_revision(id)?;
        let rel = Path::new(&revision.rel_path);
        (crate::models::asset_id_for_rel_path(&revision.rel_path) == id
            && revision.kind != MediaKind::Image
            && media::classify_media(rel) == Some(revision.kind)
            && !media::should_ignore_path(rel))
        .then_some(revision)
    }

    /// Resolve only current indexed audio/video originals, never a supplied path.
    pub(crate) fn indexed_original(
        &self,
        id: &str,
        revision: &crate::db::SourceRevision,
    ) -> Option<PathBuf> {
        if self.original_revision(id).as_ref() != Some(revision) {
            return None;
        }
        let path = inside(&self.root, &revision.rel_path).ok()?;
        let meta = path.symlink_metadata().ok()?;
        (meta.is_file()
            && meta.len() == revision.size_bytes
            && media::mtime_ms(&meta) == revision.mtime_ms)
            .then_some(path)
    }

    pub async fn edit_assets(
        &self,
        ep: &EpisodeInfo,
        target: &Target,
        edit: &Edit,
    ) -> Result<Vec<Asset>, String> {
        if !edit.needs_assets() {
            return Ok(Vec::new());
        }
        if let Edit::Trim { clip, solo, .. } = edit {
            let cut = self
                .edit_lock()?
                .read_shared(&target.editable_path(&self.root, ep)?)?
                .cut;
            let mut assets = Vec::new();
            for id in edit::trim_sources(&cut, clip, *solo)? {
                if let Some(clip) = self.clip_source(ep, id)? {
                    assets.push(clip);
                    continue;
                }
                let Some(mut asset) = self.db.get_asset(id)? else {
                    // Keep legacy offline clips editable without guessing paths.
                    continue;
                };
                if asset.media_kind != MediaKind::Image && asset.duration_ms.unwrap_or(0) == 0 {
                    asset.duration_ms = Some(self.trim_duration(&asset).await?);
                }
                assets.push(asset);
            }
            return Ok(assets);
        }
        if let Some(key) = edit.new_source() {
            if let Some(clip) = self.clip_source(ep, key)? {
                return Ok(vec![clip]);
            }
            let mut a = match self.db.get_asset(key)? {
                Some(asset) => asset,
                None => self
                    .db
                    .get_by_rel_path(&key.replace('\\', "/"))?
                    .ok_or_else(|| {
                        format!("asset not found (use an id or project-relative path): {key}")
                    })?,
            };
            crate::ideas::require_production(&a.rel_path)?;
            check_source_episode(ep, &a.rel_path)?;
            if a.duration_ms.is_none() && a.media_kind != MediaKind::Image {
                a.duration_ms = media::probe_media(&inside(&self.root, &a.rel_path)?)
                    .await?
                    .duration_ms;
            }
            return Ok(vec![a]);
        }
        Ok(Vec::new())
    }

    /// A source may have moved while probing duration. Recheck the indexed
    /// original under the document lock before committing an assignment.
    pub(crate) fn apply_cut_edit(
        &self,
        ep: &EpisodeInfo,
        target: &Target,
        cut: &mut crate::models::CutTimeline,
        edit: &Edit,
        assets: &[Asset],
    ) -> Result<(), String> {
        if let Some(key) = edit.new_source() {
            let asset = find_asset(assets, key)?;
            if crate::nesting::child_dir(&asset.rel_path).is_some() {
                self.check_clip_source(ep, target, &asset.rel_path)?;
                return edit::apply(cut, edit, assets);
            }
            check_source_episode(ep, &asset.rel_path)?;
            let path = inside(&self.root, &asset.rel_path)?;
            if !path.symlink_metadata().is_ok_and(|file| {
                file.is_file()
                    && file.len() == asset.size_bytes
                    && media::mtime_ms(&file) == asset.mtime_ms
            }) {
                return Err("Cut source changed. Refresh the project and try again.".into());
            }
        }
        edit::apply(cut, edit, assets)
    }

    pub(crate) fn read_cut_shared(
        &self,
        ep: &EpisodeInfo,
        target: &Target,
        expect: Option<&str>,
    ) -> Result<SharedCutState, String> {
        let mut history = self.edit_lock()?;
        self.check_episode(&ep.id, ep.implicit_root)?;
        let state = history.read_target(&self.root, ep, target)?;
        check_expected(&state.revision, expect)?;
        Ok(state)
    }

    #[cfg(test)]
    pub fn edit_cut(
        self: &Arc<Self>,
        ep: &EpisodeInfo,
        target: &Target,
        edit: &Edit,
        assets: &[Asset],
        expect: Option<&str>,
    ) -> Result<crate::cut_history::CutState, String> {
        self.edit_cut_shared(ep, target, edit, assets, expect)
            .map(Into::into)
    }

    pub(crate) fn edit_cut_shared(
        self: &Arc<Self>,
        ep: &EpisodeInfo,
        target: &Target,
        edit: &Edit,
        assets: &[Asset],
        expect: Option<&str>,
    ) -> Result<SharedCutState, String> {
        if matches!(edit, Edit::Group { .. } | Edit::Ungroup { .. }) {
            return self.regroup(ep, target, edit, expect);
        }
        self.change_cut_shared(ep, target, expect, |cut| {
            self.apply_cut_edit(ep, target, cut, edit, assets)
        })
    }

    pub(crate) fn change_cut_shared(
        &self,
        ep: &EpisodeInfo,
        target: &Target,
        expect: Option<&str>,
        change: impl FnOnce(&mut crate::models::CutTimeline) -> Result<(), String>,
    ) -> Result<SharedCutState, String> {
        let mut history = self.edit_lock()?;
        self.check_episode(&ep.id, ep.implicit_root)?;
        let current = self.resolve_episode(Some(&ep.id), Some(ep.implicit_root))?;
        let path = target.editable_path(&self.root, &current)?;
        let source = target.source(&current);
        history.edit_presented(&self.root, source.as_deref(), &path, expect, change)
    }

    pub fn draft(
        &self,
        episode_id: &str,
        implicit_root: bool,
        act_name: &str,
        content: Option<&str>,
        expect: Option<&str>,
    ) -> Result<String, String> {
        let _guard = self.edit_lock()?;
        let ep = self.resolve_episode(Some(episode_id), Some(implicit_root))?;
        let act = act(&ep, Some(act_name))?;
        let path = inside(&self.root, &format!("{}/draft.md", act_dir(&ep, act)))?;
        let old = manifest::read_text(&path)?;
        check_revision(&old, expect)?;
        if let Some(text) = content {
            manifest::save_act_draft(&self.root, &ep.id, ep.implicit_root, act, text)?;
            Ok(text.to_string())
        } else {
            Ok(old)
        }
    }
}

pub fn revision<T: serde::Serialize + ?Sized>(value: &T) -> String {
    // Keep the existing JSON byte stream and revision, without retaining a
    // second full timeline or document just to hash it.
    let mut writer = std::io::BufWriter::new(blake3::Hasher::new());
    serde_json::to_writer(&mut writer, value).expect("serializable project value");
    writer
        .into_inner()
        .expect("in-memory hash")
        .finalize()
        .to_hex()
        .to_string()
}

pub fn check_revision<T: serde::Serialize + ?Sized>(
    value: &T,
    expected: Option<&str>,
) -> Result<(), String> {
    if expected.is_none() {
        return Ok(());
    }
    check_expected(&revision(value), expected)
}

pub(crate) fn check_expected(current: &str, expected: Option<&str>) -> Result<(), String> {
    if expected.is_some_and(|v| current != v) {
        return Err("revision conflict: reread the document before editing".into());
    }
    Ok(())
}
