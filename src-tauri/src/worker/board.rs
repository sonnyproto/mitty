//! The board and its on-disk revision change under one lock.
//! Callers already hold the document lock except during initial discovery.
use super::ProjectRuntime;
use crate::{
    manifest,
    models::{normalized_tags, Asset, AssetEditorial, AssetTags, BoardManifest, MediaKind},
};
use std::{path::Path, sync::MutexGuard};

const GRID_COLS: usize = 5;
const GRID_STEP_X: f64 = 304.0;
const GRID_STEP_Y: f64 = 236.0;
const GRID_ORIGIN_X: f64 = 56.0;
const GRID_ORIGIN_Y: f64 = 48.0;

pub(super) struct Board {
    data: BoardManifest,
    revision: Option<String>,
}

impl Board {
    pub(super) fn data(&self) -> &BoardManifest {
        &self.data
    }

    pub(super) fn contains_prefix(&self, rel: &str) -> bool {
        self.data
            .assets
            .keys()
            .any(|path| Path::new(path).starts_with(rel))
    }

    pub(super) fn open(root: &Path) -> Result<Self, String> {
        Ok(Self {
            data: manifest::read_manifest(root)?,
            revision: manifest::hash_manifest_file(root),
        })
    }

    // Each owner has its own canvas and starts at the top left.
    fn next_grid_position(&self, rel_path: &str) -> (f64, f64) {
        let bucket = rel_path.rsplit_once('/').map(|(dir, _)| dir).unwrap_or("");
        let idx = self
            .data
            .assets
            .keys()
            .filter(|k| k.rsplit_once('/').map(|(d, _)| d).unwrap_or("") == bucket)
            .count();
        let col = idx % GRID_COLS;
        let row = idx / GRID_COLS;
        (
            GRID_ORIGIN_X + col as f64 * GRID_STEP_X,
            GRID_ORIGIN_Y + row as f64 * GRID_STEP_Y,
        )
    }

    pub(super) fn discover(&mut self, path: &str) -> (AssetEditorial, bool) {
        if let Some(existing) = self.data.assets.get(path) {
            return (existing.clone(), false);
        }
        // Ideas positions belong to cards, not the production asset board.
        if crate::ideas::is_media(path) {
            return (AssetEditorial::default(), false);
        }
        let (x, y) = self.next_grid_position(path);
        let entry = AssetEditorial {
            x,
            y,
            ..Default::default()
        };
        self.data.assets.insert(path.to_owned(), entry.clone());
        (entry, true)
    }

    pub(super) fn archive(&mut self, old: &str, new: &str) -> (f64, f64) {
        let mut entry = self.data.assets.remove(old).unwrap_or_default();
        let position = self.next_grid_position(new);
        (entry.x, entry.y) = position;
        self.data.assets.insert(new.to_owned(), entry);
        position
    }

    pub(super) fn rename_prefix(&mut self, old: &str, new: &str) {
        let assets = &mut self.data.assets;
        let keys: Vec<_> = assets
            .keys()
            .filter(|key| key.starts_with(old))
            .cloned()
            .collect();
        for key in keys {
            if let Some(entry) = assets.remove(&key) {
                assets.insert(format!("{new}{}", &key[old.len()..]), entry);
            }
        }
    }
}

impl ProjectRuntime {
    /// Stage board-only changes and publish them only after the atomic save.
    pub(super) fn edit_board(&self, update: impl FnOnce(&mut BoardManifest)) -> Result<(), String> {
        self.check_board_revision()?;
        let mut board = self.board()?;
        let mut data = board.data.clone();
        update(&mut data);
        board.revision = Some(manifest::save_manifest(&self.root, &data)?);
        board.data = data;
        Ok(())
    }

    /// An explicit deletion retires the number and any earlier edits from
    /// before the first pool visit. Temporarily offline sources keep both.
    pub(crate) fn forget_pool(&self, rel: &str, is_dir: bool) -> Result<(), String> {
        if !crate::project::episode_media(rel) || !self.board()?.contains_prefix(rel) {
            return Ok(());
        }
        self.edit_board(|data| {
            data.assets
                .retain(|path, _| path != rel && !(is_dir && Path::new(path).starts_with(rel)));
        })?;
        Ok(())
    }

    pub(super) fn board(&self) -> Result<MutexGuard<'_, Board>, String> {
        self.board.lock().map_err(|e| e.to_string())
    }

    pub(super) fn refresh_board(&self) -> Result<bool, String> {
        let revision = manifest::hash_manifest_file(&self.root);
        if self.board()?.revision == revision {
            return Ok(false);
        }
        let data = manifest::read_manifest(&self.root)?;
        self.db.sync_from_manifest(&data)?;
        *self.board()? = Board { data, revision };
        self.emit("mitty:board-reloaded", self.db.list_assets(None, false)?);
        Ok(true)
    }

    fn check_board_revision(&self) -> Result<(), String> {
        if self.refresh_board()? {
            return Err("revision conflict: board changed during the edit".into());
        }
        Ok(())
    }

    pub(super) fn persist_manifest(&self) -> Result<(), String> {
        self.check_board_revision()?;
        let mut board = self.board()?;
        board.revision = Some(manifest::save_manifest(&self.root, &board.data)?);
        Ok(())
    }

    pub fn update_position(&self, id: &str, x: f64, y: f64) -> Result<(), String> {
        let Some(asset) = self.db.update_position(id, x, y)? else {
            return Err("asset not found".to_string());
        };
        {
            let mut guard = self.board()?;
            let entry = guard.data.assets.entry(asset.rel_path).or_default();
            entry.x = x.round();
            entry.y = y.round();
        }
        self.persist_manifest()?;
        Ok(())
    }

    pub fn update_editorial(
        &self,
        id: &str,
        picked: Option<bool>,
        note: Option<String>,
    ) -> Result<Asset, String> {
        let Some(asset) = self.db.update_editorial(id, picked, note.as_deref())? else {
            return Err("asset not found".to_string());
        };
        {
            let mut guard = self.board()?;
            let entry = guard.data.assets.entry(asset.rel_path.clone()).or_default();
            entry.picked = asset.picked;
            entry.note = asset.note.clone();
        }
        self.persist_manifest()?;
        Ok(asset)
    }

    pub fn set_reference_rejected(&self, id: &str, rejected: bool) -> Result<Asset, String> {
        let mut asset = self.db.get_asset(id)?.ok_or("asset not found")?;
        if !crate::project::is_library_image(&asset.rel_path, asset.media_kind) {
            return Err("choose an image in Characters, Locations or Props".into());
        }
        if asset.reference_rejected == rejected {
            return Ok(asset);
        }
        asset.reference_rejected = rejected;
        self.save_image_metadata(asset)
    }

    pub fn set_asset_tags(
        &self,
        id: &str,
        tags: AssetTags,
        expected_tags: &AssetTags,
    ) -> Result<Asset, String> {
        let mut asset = self.db.get_asset(id)?.ok_or("asset not found")?;
        crate::ideas::require_production(&asset.rel_path)?;
        if asset.media_kind != MediaKind::Image
            && !self
                .structure()?
                .episodes
                .iter()
                .any(|ep| crate::project::in_pool(ep, &asset.rel_path))
        {
            return Err("Choose an image or a Generation Pool asset to edit tags.".into());
        }
        if &asset.tags != expected_tags {
            return Err(
                "revision conflict: asset tags changed. Reopen the tags to edit them.".into(),
            );
        }
        let tags = normalized_tags(tags)?;
        if asset.tags == tags {
            return Ok(asset);
        }
        asset.tags = tags;
        self.save_image_metadata(asset)
    }

    /// Call with the project edit lock held. Commit the board first, so a
    /// failed restore can never expose a rejected image to a generation job.
    fn save_image_metadata(&self, asset: Asset) -> Result<Asset, String> {
        self.check_board_revision()?;
        let mut board = self.board()?;
        let mut entry = board
            .data
            .assets
            .get(&asset.rel_path)
            .cloned()
            .unwrap_or_else(|| AssetEditorial {
                x: asset.canvas_x,
                y: asset.canvas_y,
                picked: asset.picked,
                note: asset.note.clone(),
                ..Default::default()
            });
        entry.reference_rejected = asset.reference_rejected;
        entry.tags = asset.tags.clone();
        let previous = board.data.assets.insert(asset.rel_path.clone(), entry);
        let hash = match manifest::save_manifest(&self.root, &board.data) {
            Ok(hash) => hash,
            Err(e) => {
                if let Some(previous) = previous {
                    board.data.assets.insert(asset.rel_path, previous);
                } else {
                    board.data.assets.remove(&asset.rel_path);
                }
                return Err(e);
            }
        };
        // Leave the old hash on cache failure so the next edit reloads the board.
        let updated = self.db.set_image_metadata(&asset)?;
        board.revision = Some(hash);
        drop(board);
        self.emit("mitty:asset-updated", &updated);
        Ok(updated)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn image_tags_compare_the_saved_tags_without_overwriting_other_edits() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        let path = "generations/portrait.png";
        std::fs::create_dir_all(root.join("generations")).unwrap();
        std::fs::write(root.join(path), b"placeholder").unwrap();
        let lease = ProjectRuntime::try_lease(root).unwrap().unwrap();
        let rt = ProjectRuntime::open(root.to_owned(), None, lease).unwrap();
        rt.full_scan(false).unwrap();
        let image = rt.db.get_by_rel_path(path).unwrap().unwrap();
        let original = AssetTags::from([("画风".into(), "动漫".into())]);
        {
            let _guard = rt.edit_lock().unwrap();
            rt.set_asset_tags(&image.id, original.clone(), &image.tags)
                .unwrap();
        }

        let mut external = manifest::read_manifest(root).unwrap();
        let entry = external.assets.get_mut(path).unwrap();
        entry.note = "Keep this note".into();
        entry.picked = true;
        manifest::save_manifest(root, &external).unwrap();
        let edited = AssetTags::from([("画风".into(), "真人".into())]);
        {
            let _guard = rt.edit_lock().unwrap();
            let updated = rt
                .set_asset_tags(&image.id, edited.clone(), &original)
                .unwrap();
            assert!(updated.picked);
            assert_eq!(updated.note, "Keep this note");
            let duplicate =
                AssetTags::from([("画风".into(), "A".into()), ("画风 ".into(), "B".into())]);
            assert!(rt.set_asset_tags(&image.id, duplicate, &edited).is_err());
        }

        let mut external = manifest::read_manifest(root).unwrap();
        assert_eq!(external.assets[path].tags, edited);
        assert_eq!(external.assets[path].note, "Keep this note");
        external.assets.get_mut(path).unwrap().tags =
            AssetTags::from([("light".into(), "☀".into())]);
        let hash = manifest::save_manifest(root, &external).unwrap();
        {
            let _guard = rt.edit_lock().unwrap();
            let conflict = rt.set_asset_tags(&image.id, original, &edited).unwrap_err();
            assert!(conflict.starts_with("revision conflict"));
            assert_eq!(manifest::hash_manifest_file(root), Some(hash));
            assert_eq!(
                rt.snapshot().unwrap().assets[0].tags,
                external.assets[path].tags
            );
        }
        external.assets.remove(path);
        manifest::save_manifest(root, &external).unwrap();
        let _guard = rt.edit_lock().unwrap();
        assert!(rt.snapshot().unwrap().assets[0].tags.is_empty());
    }
}
