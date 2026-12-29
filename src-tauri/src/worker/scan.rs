//! Full scans and live watcher updates register originals through the same path.
use super::{processing::thumbnail_name, ProjectRuntime};
use crate::{
    manifest, media,
    models::{asset_id_for_rel_path, Asset, AssetStatus, MediaKind},
};
use std::{
    collections::HashSet,
    path::{Path, PathBuf},
    sync::Arc,
};
use walkdir::WalkDir;

struct Discovery {
    asset: Asset,
    needs_work: bool,
    added_editorial: bool,
}

impl ProjectRuntime {
    pub(super) fn normalize_rel_path(&self, abs_path: &Path) -> Option<String> {
        let rel = abs_path.strip_prefix(&self.root).ok()?;
        let parts: Vec<String> = rel
            .components()
            .map(|c| c.as_os_str().to_string_lossy().to_string())
            .collect();
        Some(parts.join("/"))
    }

    pub fn full_scan(
        self: &Arc<Self>,
        process: bool,
    ) -> Result<Vec<tauri::async_runtime::JoinHandle<()>>, String> {
        let mut jobs = vec![];
        let mut discovered_rel_paths = HashSet::new();
        let mut to_process: Vec<(Asset, PathBuf)> = Vec::new();
        let mut manifest_dirty = false;

        let mut entries: Vec<PathBuf> = WalkDir::new(&self.root)
            .follow_links(false)
            .into_iter()
            .filter_entry(|e| {
                if e.depth() == 0 {
                    return true;
                }
                e.path()
                    .strip_prefix(&self.root)
                    .map(|rel| !media::should_ignore_path(rel))
                    .unwrap_or(false)
            })
            .filter_map(Result::ok)
            .filter(|e| e.file_type().is_file())
            .map(|e| e.into_path())
            .filter(|p| media::classify_media(p).is_some())
            .collect();

        entries.sort();

        for abs_path in entries {
            let Some(rel_path) = self.normalize_rel_path(&abs_path) else {
                continue;
            };
            discovered_rel_paths.insert(rel_path.clone());
            if let Some(Discovery {
                asset,
                needs_work,
                added_editorial,
            }) = self.register_file(&abs_path, &rel_path, process)?
            {
                if added_editorial {
                    manifest_dirty = true;
                }
                if needs_work {
                    to_process.push((asset, abs_path));
                }
            }
        }

        let removed = self.db.prune_missing(&discovered_rel_paths)?;
        self.desktop_cut.sources_changed();
        for id in removed {
            self.emit("mitty:asset-removed", id);
        }

        if manifest_dirty {
            self.persist_manifest()?;
        }
        if process {
            for (asset, abs_path) in to_process {
                jobs.push(self.enqueue_processing(asset, abs_path));
            }
        }
        self.emit("mitty:stats", self.stats());
        Ok(jobs)
    }

    /// Register only the new files. Importing into a board must not trigger
    /// a recursive rescan and re-probe of every take in the production.
    pub(crate) fn index_imports(
        self: &Arc<Self>,
        paths: Vec<String>,
    ) -> Result<Vec<Asset>, String> {
        let mut assets = Vec::with_capacity(paths.len());
        let mut manifest_dirty = false;
        for rel in paths {
            let path = crate::project::inside(&self.root, &rel)?;
            let Discovery {
                asset,
                needs_work,
                added_editorial,
            } = self
                .register_file(&path, &rel, true)?
                .ok_or_else(|| format!("Cannot index imported media: {rel}"))?;
            manifest_dirty |= added_editorial;
            self.emit("mitty:asset-updated", &asset);
            if self.app.is_some() && needs_work {
                drop(self.enqueue_processing(asset.clone(), path));
            }
            assets.push(asset);
        }
        if manifest_dirty {
            self.persist_manifest()?;
        }
        if self.app.is_some() {
            self.emit("mitty:stats", self.stats());
        }
        Ok(assets)
    }

    fn register_file(
        &self,
        abs_path: &Path,
        rel_path: &str,
        retry_errors: bool,
    ) -> Result<Option<Discovery>, String> {
        if abs_path.is_symlink() {
            return Ok(None);
        }
        let Some(kind) = media::classify_media(abs_path) else {
            return Ok(None);
        };
        let Ok(meta) = std::fs::metadata(abs_path) else {
            return Ok(None);
        };
        if !meta.is_file() {
            return Ok(None);
        }

        let size_bytes = meta.len();
        let mtime_ms = media::mtime_ms(&meta);

        let id = asset_id_for_rel_path(rel_path);
        let name = abs_path
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_else(|| rel_path.to_string());

        let (editorial, added_editorial) = self.board()?.discover(rel_path);

        let existing = self
            .db
            .get_by_rel_path(rel_path)?
            .filter(|a| a.mtime_ms == mtime_ms && a.size_bytes == size_bytes);
        let expected_thumb = thumbnail_name(
            &id,
            mtime_ms,
            size_bytes,
            kind,
            existing.as_ref().and_then(|a| a.thumb_file.as_deref()),
        );
        let expected_audio = format!("{id}_{mtime_ms}.m4a");

        let thumb_exists = kind != MediaKind::Audio
            && manifest::thumbs_dir(&self.root)
                .join(&expected_thumb)
                .metadata()
                .map(|m| m.len() > 0)
                .unwrap_or(false);
        let audio_exists = kind == MediaKind::Audio
            && manifest::audio_cache_dir(&self.root)
                .join(&expected_audio)
                .metadata()
                .map(|m| m.len() > 0)
                .unwrap_or(false);

        let srt_text = manifest::load_sidecar_srt(abs_path);

        if let Some(mut existing) = existing {
            if self.jobs.processing(&existing)? {
                return Ok(Some(Discovery {
                    asset: existing,
                    needs_work: true,
                    added_editorial,
                }));
            }
            let cache_ok = match kind {
                MediaKind::Image | MediaKind::Video => thumb_exists,
                MediaKind::Audio => audio_exists && existing.waveform.is_some(),
            };
            if (existing.status == AssetStatus::Ready && cache_ok)
                || (!retry_errors && existing.status == AssetStatus::Error)
            {
                if existing.picked != editorial.picked
                    || existing.reference_rejected != editorial.reference_rejected
                    || existing.tags != editorial.tags
                    || existing.note != editorial.note
                    || existing.canvas_x != editorial.x
                    || existing.canvas_y != editorial.y
                    || existing.srt_text != srt_text
                {
                    existing.picked = editorial.picked;
                    existing.reference_rejected = editorial.reference_rejected;
                    existing.tags = editorial.tags;
                    existing.note = editorial.note;
                    existing.canvas_x = editorial.x;
                    existing.canvas_y = editorial.y;
                    existing.srt_text = srt_text;
                    self.db.upsert_discovered(&existing)?;
                }
                return Ok(Some(Discovery {
                    asset: existing,
                    needs_work: false,
                    added_editorial,
                }));
            }
        }

        let initial_status = match kind {
            MediaKind::Image | MediaKind::Video if thumb_exists => AssetStatus::ThumbReady,
            MediaKind::Audio if audio_exists => AssetStatus::ThumbReady,
            _ => AssetStatus::Pending,
        };

        let asset = Asset {
            id,
            rel_path: rel_path.to_string(),
            name,
            media_kind: kind,
            status: initial_status,
            width: None,
            height: None,
            duration_ms: None,
            fps: None,
            size_bytes,
            mtime_ms,
            thumb_file: if thumb_exists {
                Some(expected_thumb)
            } else {
                None
            },
            audio_file: if audio_exists {
                Some(expected_audio)
            } else {
                None
            },
            waveform: None,
            canvas_x: editorial.x,
            canvas_y: editorial.y,
            picked: editorial.picked,
            reference_rejected: editorial.reference_rejected,
            tags: editorial.tags,
            note: editorial.note,
            srt_text,
            error: None,
        };

        self.db.upsert_discovered(&asset)?;
        Ok(Some(Discovery {
            asset,
            needs_work: true,
            added_editorial,
        }))
    }

    pub(super) fn handle_media_path(self: &Arc<Self>, abs_path: PathBuf) {
        let Some(rel_path) = self.normalize_rel_path(&abs_path) else {
            return;
        };

        let idea = crate::ideas::is_media(&rel_path);
        if !abs_path.exists() {
            if let Ok(Some(removed_id)) = self.db.remove_by_rel_path(&rel_path) {
                self.emit("mitty:asset-removed", removed_id);
                self.emit("mitty:stats", self.stats());
                if !idea {
                    self.desktop_cut.sources_changed();
                    if let Ok(structure) = self.structure() {
                        self.emit("mitty:structure-updated", structure);
                    }
                }
            }
            return;
        }

        // The watcher can also see imports that the command already indexed.
        // Ideas never alter production folders or invalidate the live cut.
        if idea {
            let _ = self.index_imports(vec![rel_path]);
            return;
        }

        if let Ok(Some(Discovery {
            asset,
            needs_work,
            added_editorial,
        })) = self.register_file(&abs_path, &rel_path, true)
        {
            if added_editorial {
                let _ = self.persist_manifest();
            }
            self.desktop_cut.sources_changed();
            self.emit("mitty:asset-updated", &asset);
            self.emit("mitty:stats", self.stats());
            if let Ok(structure) = self.structure() {
                self.emit("mitty:structure-updated", structure);
            }
            if needs_work {
                drop(self.enqueue_processing(asset, abs_path));
            }
        }
    }
}
