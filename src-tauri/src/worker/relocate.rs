//! Keep editorial data, cut references and the index together when originals move.
mod act_media;
use super::{processing::thumbnail_name, ProjectRuntime};
use crate::{
    manifest,
    models::{asset_id_for_rel_path, Asset, AssetStatus},
    nesting, project,
    sequence::Target,
    storyboard::Storyboard,
};
use std::{path::PathBuf, sync::Arc};

impl ProjectRuntime {
    /// The cache is disposable. Keep using a valid old cache on a sharing
    /// violation (e.g. a Windows player currently has the audio file open).
    fn relocate_cache(&self, asset: &mut Asset, new_id: &str) {
        let relocate = |dir: PathBuf, old: Option<String>, candidate: String| -> Option<String> {
            let old = old?;
            crate::project::check_name(&old).ok()?;
            let from = dir.join(&old);
            if !from.is_file() || from.is_symlink() {
                return None;
            }
            let to = dir.join(&candidate);
            if !to.is_symlink() && std::fs::rename(from, to).is_ok() {
                Some(candidate)
            } else {
                Some(old)
            }
        };
        asset.thumb_file = relocate(
            manifest::thumbs_dir(&self.root),
            asset.thumb_file.take(),
            thumbnail_name(
                new_id,
                asset.mtime_ms,
                asset.size_bytes,
                asset.media_kind,
                None,
            ),
        );
        asset.audio_file = relocate(
            manifest::audio_cache_dir(&self.root),
            asset.audio_file.take(),
            format!("{new_id}_{}.m4a", asset.mtime_ms),
        );
    }

    fn reindex_move(self: &Arc<Self>, mut asset: Asset, rel_path: String) -> Result<Asset, String> {
        let id = asset_id_for_rel_path(&rel_path);
        self.relocate_cache(&mut asset, &id);
        self.db.remove_by_rel_path(&asset.rel_path)?;
        let old_id = std::mem::replace(&mut asset.id, id);
        asset.rel_path = rel_path;
        self.db.upsert_discovered(&asset)?;
        if self.app.is_some() && asset.status != AssetStatus::Ready {
            drop(self.enqueue_processing(asset.clone(), self.root.join(&asset.rel_path)));
        }
        self.emit("mitty:asset-removed", old_id);
        self.emit("mitty:asset-updated", &asset);
        Ok(asset)
    }
    /// Repoint every episode that uses a relocated media asset, including
    /// cross-episode references and archived generations already in the cut.
    fn rewrite_references(&self, old: &str, new: &str, folder: bool) -> Result<(), String> {
        for ep in self.structure()?.episodes {
            for target in Target::editable(&ep) {
                if let Target::Act(act) = &target {
                    // When retiring an act the original folder is still
                    // present. Leave its own documents intact for recovery.
                    if folder && old.strip_suffix('/') == Some(project::act_dir(&ep, act).as_str())
                    {
                        continue;
                    }
                    Storyboard::read(&self.root, &ep, act)?.relocate(old, new, folder)?;
                }
                let mut cut = target.read(&self.root, &ep)?;
                let mut changed = false;
                for c in &mut cut.clips {
                    let mut repoint = |id: &mut String, path: &mut String| {
                        if (folder && path.starts_with(old)) || path == old {
                            let next = format!("{new}{}", &path[old.len()..]);
                            // Retiring a clip moves its media, never the clip a
                            // block plays. Its use is reported instead.
                            if nesting::child_dir(path).is_some()
                                && nesting::child_dir(&next).is_none()
                            {
                                return;
                            }
                            *path = next;
                            *id = asset_id_for_rel_path(path);
                            changed = true;
                        }
                    };
                    let c = &mut **c;
                    repoint(&mut c.asset_id, &mut c.asset_rel_path);
                    for layer in &mut c.composition.layers {
                        repoint(&mut layer.asset_id, &mut layer.asset_rel_path);
                    }
                }
                if changed {
                    target.save(&self.root, &ep, &cut)?;
                }
            }
        }
        Ok(())
    }

    pub fn verify_documents(&self) -> Result<(), String> {
        for ep in self.structure()?.episodes {
            self.check_episode(&ep.id, ep.implicit_root)?;
            for target in Target::editable(&ep) {
                if let Target::Act(act) = &target {
                    Storyboard::read(&self.root, &ep, act)?;
                }
                target.read(&self.root, &ep)?;
            }
        }
        Ok(())
    }

    /// Explicit -a requests from earlier clients keep the old disk layout.
    /// New episode-level archives use the same move and cache handling.
    pub fn archive_to_act(
        self: &Arc<Self>,
        id: &str,
        episode_id: &str,
        implicit_root: bool,
        act: &str,
    ) -> Result<Asset, String> {
        let ep = self.resolve_episode(Some(episode_id), Some(implicit_root))?;
        project::act(&ep, Some(act))?;
        self.archive(
            id,
            &ep,
            &format!("{}/generations", project::act_dir(&ep, act)),
        )
    }

    pub fn archive_to_pool(
        self: &Arc<Self>,
        id: &str,
        episode_id: &str,
        implicit_root: bool,
    ) -> Result<Asset, String> {
        let ep = self.resolve_episode(Some(episode_id), Some(implicit_root))?;
        self.archive(id, &ep, &project::pool_dir(&ep))
    }

    fn archive(
        self: &Arc<Self>,
        id: &str,
        ep: &crate::models::EpisodeInfo,
        target: &str,
    ) -> Result<Asset, String> {
        self.verify_documents()?;
        let target_dir = project::inside(&self.root, target)?;
        let mut asset = self.db.get_asset(id)?.ok_or("asset not found")?;
        crate::ideas::require_production(&asset.rel_path)?;
        project::check_source_episode(ep, &asset.rel_path)?;
        let src_abs = crate::project::inside(&self.root, &asset.rel_path)?;
        if !src_abs.is_file() {
            return Err("source file missing on disk".to_string());
        }

        std::fs::create_dir_all(&target_dir)
            .map_err(|e| format!("failed to create Generation Pool: {e}"))?;

        let file_name = src_abs
            .file_name()
            .ok_or_else(|| "invalid filename".to_string())?
            .to_string_lossy()
            .to_string();
        let mut dst_abs = target_dir.join(&file_name);
        if dst_abs == src_abs {
            return Ok(asset);
        }
        let old_srt = manifest::sidecar_srt_path(&src_abs);
        if old_srt.is_symlink() || (old_srt.exists() && !old_srt.is_file()) {
            return Err("Cannot move a redirected or non-file subtitle.".into());
        }
        let stem = src_abs.file_stem().unwrap_or_default().to_string_lossy();
        let ext = src_abs.extension().unwrap_or_default().to_string_lossy();
        // A matching offline board entry or orphaned subtitle also reserves a name.
        let mut n = 2usize;
        let new_rel = loop {
            let rel = self
                .normalize_rel_path(&dst_abs)
                .ok_or("invalid archive path")?;
            let sidecar = manifest::sidecar_srt_path(&dst_abs);
            if !dst_abs.try_exists().map_err(|e| e.to_string())?
                && !dst_abs.is_symlink()
                && !sidecar.try_exists().map_err(|e| e.to_string())?
                && !sidecar.is_symlink()
                && !self.board()?.contains_prefix(&rel)
            {
                break rel;
            }
            dst_abs = target_dir.join(format!("{stem}_{n}.{ext}"));
            n += 1;
        };

        std::fs::rename(&src_abs, &dst_abs).map_err(|e| format!("failed to archive media: {e}"))?;

        // Also move sidecar .srt if one already exists
        if old_srt.is_file() {
            if let Err(e) = std::fs::rename(&old_srt, manifest::sidecar_srt_path(&dst_abs)) {
                let _ = std::fs::rename(&dst_abs, &src_abs);
                return Err(format!("cannot move subtitle: {e}"));
            }
        }

        self.rewrite_references(&asset.rel_path, &new_rel, false)?;
        (asset.canvas_x, asset.canvas_y) = self.board()?.archive(&asset.rel_path, &new_rel);
        self.persist_manifest()?;
        if let Some(name) = dst_abs.file_name() {
            asset.name = name.to_string_lossy().into_owned();
        }
        let moved_asset = self.reindex_move(asset, new_rel)?;
        if let Ok(s) = self.structure() {
            self.emit("mitty:structure-updated", s);
        }
        Ok(moved_asset)
    }

    /// Renames a library, act or episode folder on disk,
    /// migrating cache files (zero re-encode), board.yaml keys, SQLite rows, and cut.yaml paths.
    pub fn rename_folder_prefix(
        self: &Arc<Self>,
        old_rel_dir: &str,
        new_rel_dir: &str,
    ) -> Result<(), String> {
        let old_clean = old_rel_dir.trim_matches('/');
        let new_clean = new_rel_dir.trim_matches('/');
        if old_clean == new_clean {
            return Ok(());
        }
        self.verify_documents()?;
        self.check_relocation(old_clean, new_clean)?;
        let old_abs = crate::project::inside(&self.root, old_clean)?;
        let new_abs = crate::project::inside(&self.root, new_clean)?;
        if !old_abs.is_dir() {
            return Err(format!("folder not found: {old_clean}"));
        }
        if new_abs.exists() {
            return Err(format!("target already exists: {new_clean}"));
        }

        std::fs::rename(&old_abs, &new_abs).map_err(|e| format!("failed to rename folder: {e}"))?;

        self.relocate_prefix(old_clean, new_clean)
    }

    /// A missing folder can still own a numbered take on the board.
    /// Refuse to overwrite that history when renaming a different owner.
    pub(crate) fn check_relocation(&self, old: &str, new: &str) -> Result<(), String> {
        let board = self.board()?;
        let assets = &board.data().assets;
        let prefix = format!("{old}/");
        for path in assets.keys().filter_map(|path| path.strip_prefix(&prefix)) {
            let target = format!("{new}/{path}");
            if assets.contains_key(&target) {
                return Err(format!(
                    "A saved media entry already uses {target}. Choose another name."
                ));
            }
        }
        Ok(())
    }

    pub(crate) fn relocate_prefix(
        self: &Arc<Self>,
        old_clean: &str,
        new_clean: &str,
    ) -> Result<(), String> {
        let old_prefix = format!("{old_clean}/");
        let new_prefix = format!("{new_clean}/");

        self.board()?.rename_prefix(&old_prefix, &new_prefix);
        self.persist_manifest()?;
        for asset in self.db.list_assets(None, false)? {
            if let Some(suffix) = asset.rel_path.strip_prefix(&old_prefix) {
                let new_rel = format!("{new_prefix}{suffix}");
                self.reindex_move(asset, new_rel)?;
            }
        }

        self.rewrite_references(&old_prefix, &new_prefix, true)?;
        let structure = self.structure()?;
        self.emit("mitty:structure-updated", &structure);
        Ok(())
    }
}
