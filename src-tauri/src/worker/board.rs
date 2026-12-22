//! The board and its on-disk revision change under one lock.
//! Callers already hold the document lock except during initial discovery.
use super::ProjectRuntime;
use crate::{
    manifest,
    models::{Asset, AssetEditorial, BoardManifest},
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

    /// Call with the project edit lock held. Commit the board first, so a
    /// failed restore can never expose a rejected image to a generation job.
    pub fn set_reference_rejected(&self, id: &str, rejected: bool) -> Result<Asset, String> {
        let asset = self.db.get_asset(id)?.ok_or("asset not found")?;
        if !crate::project::is_library_image(&asset.rel_path, asset.media_kind) {
            return Err("choose an image in Characters, Locations or Props".into());
        }
        if asset.reference_rejected == rejected {
            return Ok(asset);
        }
        self.check_board_revision()?;
        let mut board = self.board()?;
        let entry = board
            .data
            .assets
            .entry(asset.rel_path.clone())
            .or_insert_with(|| AssetEditorial {
                x: asset.canvas_x,
                y: asset.canvas_y,
                picked: asset.picked,
                note: asset.note.clone(),
                ..Default::default()
            });
        entry.reference_rejected = rejected;
        let hash = match manifest::save_manifest(&self.root, &board.data) {
            Ok(hash) => hash,
            Err(e) => {
                board
                    .data
                    .assets
                    .get_mut(&asset.rel_path)
                    .unwrap()
                    .reference_rejected = asset.reference_rejected;
                return Err(e);
            }
        };
        // Leave the old hash on cache failure so the next edit reloads the board.
        let updated = self.db.set_reference_rejected(id, rejected)?;
        board.revision = Some(hash);
        drop(board);
        self.emit("mitty:asset-updated", &updated);
        Ok(updated)
    }
}
