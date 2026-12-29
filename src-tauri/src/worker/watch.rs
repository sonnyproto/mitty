//! Start observing before discovery, then drain queued changes under the document lock.
use super::ProjectRuntime;
use crate::{
    manifest,
    models::Asset,
    watcher::{ProjectWatcher, WatchSignal},
};
use std::{
    path::PathBuf,
    sync::{atomic::Ordering, Arc},
};
use tokio::sync::mpsc;

impl ProjectRuntime {
    pub(super) fn watch(self: &Arc<Self>) -> Result<(), String> {
        let (tx, mut rx) = mpsc::unbounded_channel();
        let watcher = ProjectWatcher::start(self.root.clone(), tx)?;
        *self.watcher.lock().map_err(|e| e.to_string())? = Some(watcher);
        self.full_scan(true)?;

        let weak = Arc::downgrade(self);
        tauri::async_runtime::spawn(async move {
            while let Some(signal) = rx.recv().await {
                let Some(rt) = weak.upgrade() else {
                    break;
                };
                let Ok(_guard) = rt.documents.lock() else {
                    break;
                };
                // Shutdown may have acquired and released the writer lock while we waited.
                if rt.cancelled.load(Ordering::Relaxed) {
                    break;
                }
                match signal {
                    WatchSignal::Media(path) => rt.handle_media_path(path),
                    WatchSignal::Srt(path) => rt.handle_srt_path(path),
                    WatchSignal::BoardManifest => {
                        let _ = rt.refresh_board();
                    }
                    WatchSignal::CutManifest => rt.emit("mitty:cut-changed", ()),
                    WatchSignal::Memory => rt.emit("mitty:memory-changed", &rt.root),
                    WatchSignal::Draft => rt.emit("mitty:draft-changed", ()),
                    WatchSignal::Ideas => rt.emit("mitty:ideas-changed", &rt.root),
                    WatchSignal::Storyboard => rt.emit("mitty:storyboard-changed", &rt.root),
                    WatchSignal::Structure => {
                        if let Ok(structure) = rt.structure() {
                            rt.emit("mitty:structure-updated", structure);
                        }
                    }
                }
            }
        });
        Ok(())
    }

    fn refresh_sidecar(&self, path: &std::path::Path) {
        if path
            .strip_prefix(&self.root)
            .is_ok_and(|relative| self.desktop_cut.sidecar_changed(relative))
        {
            self.emit("mitty:cut-changed", ());
        }
    }

    fn handle_srt_path(&self, srt_path: PathBuf) {
        self.refresh_sidecar(&srt_path);
        let Some(parent) = srt_path.parent() else {
            return;
        };
        let Some(stem) = srt_path.file_stem() else {
            return;
        };
        let Ok(assets) = self.db.list_assets(None, false) else {
            return;
        };
        let srt_text = if srt_path.exists() {
            manifest::load_sidecar_srt(&srt_path)
        } else {
            None
        };
        for asset in assets {
            let abs = self.root.join(&asset.rel_path);
            if abs.parent() == Some(parent) && abs.file_stem() == Some(stem) {
                if let Ok(Some(updated)) = self.db.update_srt(&asset.id, srt_text.as_deref()) {
                    self.emit("mitty:asset-updated", &updated);
                }
            }
        }
    }

    pub fn save_asset_srt(&self, id: &str, srt_content: &str) -> Result<Asset, String> {
        let asset = self.db.get_asset(id)?.ok_or("asset not found")?;
        crate::ideas::require_production(&asset.rel_path)?;
        let abs = crate::project::inside(&self.root, &asset.rel_path)?;
        if manifest::sidecar_srt_path(&abs).is_symlink() {
            return Err("symbolic link in subtitle path".into());
        }
        let saved = manifest::save_sidecar_srt(&abs, srt_content)?;
        self.refresh_sidecar(&manifest::sidecar_srt_path(&abs));
        self.db
            .update_srt(id, saved.as_deref())?
            .ok_or_else(|| "asset not found".to_string())
    }
}
