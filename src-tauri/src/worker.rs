use crate::db::IndexDb;
use crate::manifest;
use crate::media;
use crate::memory::current_process_rss_mb;
use crate::models::{
    asset_id_for_rel_path, Asset, AssetEditorial, AssetStatus, BoardManifest, MediaKind,
    PipelineStats, ProjectSnapshot, ProjectStructure,
};
use crate::watcher::{ProjectWatcher, WatchSignal};
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::UNIX_EPOCH;
use tauri::{AppHandle, Emitter};
use tokio::sync::{mpsc, Semaphore};
use walkdir::WalkDir;

const GRID_COLS: usize = 5;
const GRID_STEP_X: f64 = 304.0;
const GRID_STEP_Y: f64 = 236.0;
const GRID_ORIGIN_X: f64 = 56.0;
const GRID_ORIGIN_Y: f64 = 48.0;

pub struct ProjectRuntime {
    pub root: PathBuf,
    pub db: Arc<IndexDb>,
    pub manifest: Arc<Mutex<BoardManifest>>,
    last_manifest_hash: Arc<Mutex<Option<String>>>,
    _watcher: ProjectWatcher,
    cancelled: Arc<AtomicBool>,
    thumb_sem: Arc<Semaphore>,
    proxy_sem: Arc<Semaphore>,
}

impl ProjectRuntime {
    pub fn start(root: PathBuf, app: AppHandle) -> Result<Arc<Self>, String> {
        manifest::ensure_project_dirs(&root)?;
        let db = Arc::new(IndexDb::open(&manifest::index_db_path(&root))?);
        let board = manifest::load_manifest(&root);
        let initial_hash = manifest::hash_manifest_file(&root);

        let (watch_tx, mut watch_rx) = mpsc::unbounded_channel::<WatchSignal>();
        let watcher = ProjectWatcher::start(root.clone(), watch_tx)?;

        let runtime = Arc::new(Self {
            root: root.clone(),
            db,
            manifest: Arc::new(Mutex::new(board)),
            last_manifest_hash: Arc::new(Mutex::new(initial_hash)),
            _watcher: watcher,
            cancelled: Arc::new(AtomicBool::new(false)),
            thumb_sem: Arc::new(Semaphore::new(4)),
            proxy_sem: Arc::new(Semaphore::new(2)),
        });

        runtime.full_scan(&app)?;

        let rt_watch = runtime.clone();
        let app_watch = app.clone();
        tauri::async_runtime::spawn(async move {
            while let Some(signal) = watch_rx.recv().await {
                if rt_watch.cancelled.load(Ordering::Relaxed) {
                    break;
                }
                match signal {
                    WatchSignal::MediaChanged(abs_path) => {
                        rt_watch.handle_media_path(abs_path, &app_watch);
                    }
                    WatchSignal::SrtChanged(srt_path) => {
                        rt_watch.handle_srt_path(srt_path, &app_watch);
                    }
                    WatchSignal::BoardManifestChanged => {
                        rt_watch.handle_external_manifest_change(&app_watch);
                    }
                    WatchSignal::CutManifestChanged => {
                        let _ = app_watch.emit("mitty:cut-changed", ());
                    }
                    WatchSignal::DraftChanged => {
                        let _ = app_watch.emit("mitty:draft-changed", ());
                    }
                    WatchSignal::StructureChanged => {
                        if let Ok(structure) = rt_watch.structure() {
                            let _ = app_watch.emit("mitty:structure-updated", structure);
                        }
                    }
                }
            }
        });

        Ok(runtime)
    }

    pub fn shutdown(&self) {
        self.cancelled.store(true, Ordering::Relaxed);
    }

    pub fn stats(&self) -> PipelineStats {
        let (total, ready, thumb_ready, pending, errored) = self
            .db
            .counts()
            .unwrap_or((0, 0, 0, 0, 0));
        PipelineStats {
            total,
            ready,
            thumb_ready,
            pending,
            errored,
            rss_mb: current_process_rss_mb(),
            project_root: Some(self.root.to_string_lossy().to_string()),
            watching: !self.cancelled.load(Ordering::Relaxed),
        }
    }

    pub fn structure(&self) -> Result<ProjectStructure, String> {
        let assets = self.db.list_assets(None, false)?;
        let rels: Vec<String> = assets.into_iter().map(|a| a.rel_path).collect();
        Ok(manifest::discover_structure(&self.root, &rels))
    }

    pub fn snapshot(&self) -> Result<ProjectSnapshot, String> {
        let assets = self.db.list_assets(None, false)?;
        let rels: Vec<String> = assets.iter().map(|a| a.rel_path.clone()).collect();
        let structure = manifest::discover_structure(&self.root, &rels);
        Ok(ProjectSnapshot {
            project_root: self.root.to_string_lossy().to_string(),
            structure,
            assets,
            stats: self.stats(),
        })
    }

    fn persist_manifest(&self) -> Result<(), String> {
        let manifest_guard = self.manifest.lock().map_err(|e| e.to_string())?;
        let hash = manifest::save_manifest(&self.root, &manifest_guard)?;
        drop(manifest_guard);
        if let Ok(mut h) = self.last_manifest_hash.lock() {
            *h = Some(hash);
        }
        Ok(())
    }

    fn handle_external_manifest_change(&self, app: &AppHandle) {
        let current_hash = manifest::hash_manifest_file(&self.root);
        let is_self_write = self
            .last_manifest_hash
            .lock()
            .ok()
            .map(|h| *h == current_hash)
            .unwrap_or(false);
        if is_self_write {
            return;
        }

        let reloaded = manifest::load_manifest(&self.root);
        if self.db.sync_from_manifest(&reloaded).is_ok() {
            if let Ok(mut guard) = self.manifest.lock() {
                *guard = reloaded;
            }
            if let Ok(mut h) = self.last_manifest_hash.lock() {
                *h = current_hash;
            }
            if let Ok(assets) = self.db.list_assets(None, false) {
                let _ = app.emit("mitty:board-reloaded", assets);
            }
        }
    }

    /// Computes initial contact-sheet grid position scoped per folder bucket
    /// so each Character / Environment / Act starts neatly at top-left!
    fn next_grid_position(manifest: &BoardManifest, rel_path: &str) -> (f64, f64) {
        let bucket = rel_path.rsplit_once('/').map(|(dir, _)| dir).unwrap_or("");
        let idx = manifest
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

    fn normalize_rel_path(&self, abs_path: &Path) -> Option<String> {
        let rel = abs_path.strip_prefix(&self.root).ok()?;
        let parts: Vec<String> = rel
            .components()
            .map(|c| c.as_os_str().to_string_lossy().to_string())
            .collect();
        Some(parts.join("/"))
    }

    pub fn full_scan(self: &Arc<Self>, app: &AppHandle) -> Result<(), String> {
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
            if let Some((asset, needs_work, added_editorial)) =
                self.register_file(&abs_path, &rel_path)?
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
        for id in removed {
            let _ = app.emit("mitty:asset-removed", id);
        }

        if manifest_dirty {
            let _ = self.persist_manifest();
        }

        for (asset, abs_path) in to_process {
            self.enqueue_processing(asset, abs_path, app.clone());
        }

        let _ = app.emit("mitty:stats", self.stats());
        Ok(())
    }

    fn register_file(
        &self,
        abs_path: &Path,
        rel_path: &str,
    ) -> Result<Option<(Asset, bool, bool)>, String> {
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
        let mtime_ms = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as i64)
            .unwrap_or(0);

        let id = asset_id_for_rel_path(rel_path);
        let name = abs_path
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_else(|| rel_path.to_string());

        let (editorial, added_editorial) = {
            let mut guard = self.manifest.lock().map_err(|e| e.to_string())?;
            if let Some(existing) = guard.assets.get(rel_path) {
                (existing.clone(), false)
            } else {
                let (x, y) = Self::next_grid_position(&guard, rel_path);
                let ed = AssetEditorial {
                    x,
                    y,
                    picked: false,
                    note: String::new(),
                };
                guard.assets.insert(rel_path.to_string(), ed.clone());
                (ed, true)
            }
        };

        let expected_thumb = format!("{id}_{mtime_ms}.jpg");
        let expected_proxy = format!("{id}_{mtime_ms}.mp4");
        let expected_audio = format!("{id}_{mtime_ms}.m4a");

        let thumb_exists = kind != MediaKind::Audio
            && manifest::thumbs_dir(&self.root)
                .join(&expected_thumb)
                .metadata()
                .map(|m| m.len() > 0)
                .unwrap_or(false);
        let proxy_exists = kind == MediaKind::Video
            && manifest::proxies_dir(&self.root)
                .join(&expected_proxy)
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

        if let Some(existing) = self.db.get_by_rel_path(rel_path)? {
            let cache_ok = match kind {
                MediaKind::Image => thumb_exists,
                MediaKind::Video => thumb_exists && proxy_exists,
                MediaKind::Audio => audio_exists && existing.waveform.is_some(),
            };
            if existing.mtime_ms == mtime_ms
                && existing.size_bytes == size_bytes
                && existing.status == AssetStatus::Ready
                && existing.srt_text == srt_text
                && cache_ok
            {
                return Ok(Some((existing, false, added_editorial)));
            }
        }

        let initial_status = match kind {
            MediaKind::Image if thumb_exists => AssetStatus::ThumbReady,
            MediaKind::Video if thumb_exists => AssetStatus::ThumbReady,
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
            proxy_file: if proxy_exists {
                Some(expected_proxy)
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
            note: editorial.note,
            srt_text,
            error: None,
        };

        self.db.upsert_discovered(&asset)?;
        Ok(Some((asset, true, added_editorial)))
    }

    fn handle_srt_path(&self, srt_path: PathBuf, app: &AppHandle) {
        let Some(parent) = srt_path.parent() else { return };
        let Some(stem) = srt_path.file_stem() else { return };
        let Ok(assets) = self.db.list_assets(None, false) else { return };
        let srt_text = if srt_path.exists() {
            manifest::load_sidecar_srt(&srt_path)
        } else {
            None
        };
        for asset in assets {
            let abs = self.root.join(&asset.rel_path);
            if abs.parent() == Some(parent) && abs.file_stem() == Some(stem) {
                if let Ok(Some(updated)) = self.db.update_srt(&asset.id, srt_text.as_deref()) {
                    let _ = app.emit("mitty:asset-updated", &updated);
                }
            }
        }
    }

    pub fn save_asset_srt(&self, id: &str, srt_content: &str) -> Result<Asset, String> {
        let assets = self.db.list_assets(None, false)?;
        let Some(asset) = assets.into_iter().find(|a| a.id == id) else {
            return Err("asset not found".to_string());
        };
        let abs = self.root.join(&asset.rel_path);
        let saved = manifest::save_sidecar_srt(&abs, srt_content)?;
        self.db
            .update_srt(id, saved.as_deref())?
            .ok_or_else(|| "asset not found".to_string())
    }

    fn handle_media_path(self: &Arc<Self>, abs_path: PathBuf, app: &AppHandle) {
        let Some(rel_path) = self.normalize_rel_path(&abs_path) else {
            return;
        };

        if !abs_path.exists() {
            if let Ok(Some(removed_id)) = self.db.remove_by_rel_path(&rel_path) {
                let _ = app.emit("mitty:asset-removed", removed_id);
                let _ = app.emit("mitty:stats", self.stats());
                if let Ok(structure) = self.structure() {
                    let _ = app.emit("mitty:structure-updated", structure);
                }
            }
            return;
        }

        if let Ok(Some((asset, needs_work, added_editorial))) =
            self.register_file(&abs_path, &rel_path)
        {
            if added_editorial {
                let _ = self.persist_manifest();
            }
            let _ = app.emit("mitty:asset-updated", &asset);
            let _ = app.emit("mitty:stats", self.stats());
            if let Ok(structure) = self.structure() {
                let _ = app.emit("mitty:structure-updated", structure);
            }
            if needs_work {
                self.enqueue_processing(asset, abs_path, app.clone());
            }
        }
    }

    fn enqueue_processing(self: &Arc<Self>, asset: Asset, abs_path: PathBuf, app: AppHandle) {
        let rt = self.clone();
        tauri::async_runtime::spawn(async move {
            if rt.cancelled.load(Ordering::Relaxed) {
                return;
            }

            // Stage 1: Probe + Fast Preview (Thumb for image/video, M4A+Waveform for audio)
            let stage1 = {
                let Ok(_permit) = rt.thumb_sem.acquire().await else {
                    return;
                };
                if rt.cancelled.load(Ordering::Relaxed) {
                    return;
                }
                let probe = media::probe_media(&abs_path).await.unwrap_or_default();

                match asset.media_kind {
                    MediaKind::Audio => {
                        let audio_filename = format!("{}_{}.m4a", asset.id, asset.mtime_ms);
                        let audio_dst = manifest::audio_cache_dir(&rt.root).join(&audio_filename);
                        let res = media::generate_audio_proxy(&abs_path, &audio_dst).await;
                        let wf = media::extract_waveform(&abs_path, 48).await;
                        (probe, None, Some(audio_filename), wf, res)
                    }
                    MediaKind::Image | MediaKind::Video => {
                        let thumb_filename = format!("{}_{}.jpg", asset.id, asset.mtime_ms);
                        let thumb_dst = manifest::thumbs_dir(&rt.root).join(&thumb_filename);
                        let res = media::generate_thumbnail(
                            &abs_path,
                            &thumb_dst,
                            asset.media_kind,
                            probe.duration_ms,
                        )
                        .await;
                        (probe, Some(thumb_filename), None, None, res)
                    }
                }
            };

            let (probe, thumb_file, audio_file, waveform, stage1_res) = stage1;
            match stage1_res {
                Ok(()) => {
                    let next_status = match asset.media_kind {
                        MediaKind::Image | MediaKind::Audio => AssetStatus::Ready,
                        MediaKind::Video => AssetStatus::ThumbReady,
                    };
                    if let Ok(Some(updated)) = rt.db.update_stage_one(
                        &asset.id,
                        probe.width,
                        probe.height,
                        probe.duration_ms,
                        probe.fps,
                        thumb_file.as_deref(),
                        audio_file.as_deref(),
                        waveform.as_deref(),
                        next_status,
                    ) {
                        let _ = app.emit("mitty:asset-updated", &updated);
                        let _ = app.emit("mitty:stats", rt.stats());
                    }
                }
                Err(err) => {
                    if let Ok(Some(updated)) = rt.db.update_error(&asset.id, &err) {
                        let _ = app.emit("mitty:asset-updated", &updated);
                        let _ = app.emit("mitty:stats", rt.stats());
                    }
                    return;
                }
            }

            // Stage 2: Video 540p fast-seek proxy + optional audio waveform
            if asset.media_kind == MediaKind::Video && !rt.cancelled.load(Ordering::Relaxed) {
                let proxy_filename = format!("{}_{}.mp4", asset.id, asset.mtime_ms);
                let proxy_dst = manifest::proxies_dir(&rt.root).join(&proxy_filename);

                let (proxy_res, video_wf) = {
                    let Ok(_permit) = rt.proxy_sem.acquire().await else {
                        return;
                    };
                    if rt.cancelled.load(Ordering::Relaxed) {
                        return;
                    }
                    let res = media::generate_proxy(&abs_path, &proxy_dst).await;
                    let wf = if probe.has_audio {
                        media::extract_waveform(&proxy_dst, 48).await
                    } else {
                        None
                    };
                    (res, wf)
                };

                match proxy_res {
                    Ok(()) => {
                        if let Ok(Some(updated)) = rt.db.update_proxy_ready(
                            &asset.id,
                            &proxy_filename,
                            video_wf.as_deref(),
                        ) {
                            let _ = app.emit("mitty:asset-updated", &updated);
                            let _ = app.emit("mitty:stats", rt.stats());
                        }
                    }
                    Err(err) => {
                        if let Ok(Some(updated)) = rt.db.update_error(&asset.id, &err) {
                            let _ = app.emit("mitty:asset-updated", &updated);
                            let _ = app.emit("mitty:stats", rt.stats());
                        }
                    }
                }
            }
        });
    }

    pub fn update_position(&self, id: &str, x: f64, y: f64) -> Result<(), String> {
        let Some(asset) = self.db.update_position(id, x, y)? else {
            return Err("asset not found".to_string());
        };
        {
            let mut guard = self.manifest.lock().map_err(|e| e.to_string())?;
            let entry = guard.assets.entry(asset.rel_path).or_default();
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
            let mut guard = self.manifest.lock().map_err(|e| e.to_string())?;
            let entry = guard.assets.entry(asset.rel_path.clone()).or_default();
            entry.picked = asset.picked;
            entry.note = asset.note.clone();
        }
        self.persist_manifest()?;
        Ok(asset)
    }

    /// Moves a generation file into `<episode>/acts/<act>/generations/<filename>`
    /// and migrates its cached thumb/proxy/audio filenames so zero ffmpeg re-encoding happens.
    pub fn archive_to_act(
        self: &Arc<Self>,
        id: &str,
        episode_id: &str,
        implicit_root: bool,
        act: &str,
        app: &AppHandle,
    ) -> Result<ProjectSnapshot, String> {
        let assets = self.db.list_assets(None, false)?;
        let Some(asset) = assets.into_iter().find(|a| a.id == id) else {
            return Err("asset not found".to_string());
        };

        let src_abs = self.root.join(&asset.rel_path);
        if !src_abs.is_file() {
            return Err("source file missing on disk".to_string());
        }

        let target_dir = if implicit_root {
            self.root.join("acts").join(act).join("generations")
        } else {
            self.root
                .join("episodes")
                .join(episode_id)
                .join("acts")
                .join(act)
                .join("generations")
        };
        std::fs::create_dir_all(&target_dir)
            .map_err(|e| format!("failed to create act generations dir: {e}"))?;

        let file_name = src_abs
            .file_name()
            .ok_or_else(|| "invalid filename".to_string())?
            .to_string_lossy()
            .to_string();
        let mut dst_abs = target_dir.join(&file_name);
        if dst_abs == src_abs {
            return self.snapshot();
        }
        // Avoid overwriting an existing file with the same name
        if dst_abs.exists() {
            let stem = src_abs
                .file_stem()
                .map(|s| s.to_string_lossy().to_string())
                .unwrap_or_else(|| "clip".to_string());
            let ext = src_abs
                .extension()
                .map(|e| format!(".{}", e.to_string_lossy()))
                .unwrap_or_default();
            let mut n = 2usize;
            while dst_abs.exists() {
                dst_abs = target_dir.join(format!("{stem}_{n}{ext}"));
                n += 1;
            }
        }

        std::fs::rename(&src_abs, &dst_abs)
            .map_err(|e| format!("failed to archive file into act: {e}"))?;

        // Also move sidecar .srt if one already exists
        let old_srt = manifest::sidecar_srt_path(&src_abs);
        if old_srt.is_file() {
            let _ = std::fs::rename(&old_srt, manifest::sidecar_srt_path(&dst_abs));
        }

        let new_rel = self
            .normalize_rel_path(&dst_abs)
            .ok_or_else(|| "failed to compute archived rel path".to_string())?;
        let new_id = asset_id_for_rel_path(&new_rel);

        // Migrate cached thumb / proxy / audio to new deterministic ID (instant, zero re-encode)
        let new_thumb = asset.thumb_file.as_ref().and_then(|old_name| {
            let candidate = format!("{new_id}_{}.jpg", asset.mtime_ms);
            let old_p = manifest::thumbs_dir(&self.root).join(old_name);
            let new_p = manifest::thumbs_dir(&self.root).join(&candidate);
            if old_p.exists() && std::fs::rename(&old_p, &new_p).is_ok() {
                Some(candidate)
            } else {
                None
            }
        });
        let new_proxy = asset.proxy_file.as_ref().and_then(|old_name| {
            let candidate = format!("{new_id}_{}.mp4", asset.mtime_ms);
            let old_p = manifest::proxies_dir(&self.root).join(old_name);
            let new_p = manifest::proxies_dir(&self.root).join(&candidate);
            if old_p.exists() && std::fs::rename(&old_p, &new_p).is_ok() {
                Some(candidate)
            } else {
                None
            }
        });
        let new_audio = asset.audio_file.as_ref().and_then(|old_name| {
            let candidate = format!("{new_id}_{}.m4a", asset.mtime_ms);
            let old_p = manifest::audio_cache_dir(&self.root).join(old_name);
            let new_p = manifest::audio_cache_dir(&self.root).join(&candidate);
            if old_p.exists() && std::fs::rename(&old_p, &new_p).is_ok() {
                Some(candidate)
            } else {
                None
            }
        });

        // Update board.yaml editorial entry
        let (x, y) = {
            let mut guard = self.manifest.lock().map_err(|e| e.to_string())?;
            let old_ed = guard.assets.remove(&asset.rel_path);
            let (nx, ny) = Self::next_grid_position(&guard, &new_rel);
            guard.assets.insert(
                new_rel.clone(),
                AssetEditorial {
                    x: nx,
                    y: ny,
                    picked: old_ed.as_ref().map(|e| e.picked).unwrap_or(false),
                    note: old_ed.map(|e| e.note).unwrap_or_default(),
                },
            );
            (nx, ny)
        };
        self.persist_manifest()?;

        // Update SQLite index immediately
        let _ = self.db.remove_by_rel_path(&asset.rel_path);
        let moved_asset = Asset {
            id: new_id,
            rel_path: new_rel,
            name: dst_abs
                .file_name()
                .map(|n| n.to_string_lossy().to_string())
                .unwrap_or(asset.name),
            thumb_file: new_thumb,
            proxy_file: new_proxy,
            audio_file: new_audio,
            canvas_x: x,
            canvas_y: y,
            ..asset
        };
        self.db.upsert_discovered(&moved_asset)?;
        let _ = app.emit("mitty:asset-removed", id);
        let _ = app.emit("mitty:asset-updated", &moved_asset);
        if let Ok(s) = self.structure() {
            let _ = app.emit("mitty:structure-updated", s);
        }
        self.snapshot()
    }

    /// Renames a Character, Environment, Act, or Episode directory cleanly on disk,
    /// migrating cache files (zero re-encode), board.yaml keys, SQLite rows, and cut.yaml paths.
    pub fn rename_folder_prefix(
        self: &Arc<Self>,
        old_rel_dir: &str,
        new_rel_dir: &str,
        app: &AppHandle,
    ) -> Result<ProjectSnapshot, String> {
        let old_clean = old_rel_dir.trim_matches('/');
        let new_clean = new_rel_dir.trim_matches('/');
        if old_clean == new_clean {
            return self.snapshot();
        }
        let old_abs = self.root.join(old_clean);
        let new_abs = self.root.join(new_clean);
        if !old_abs.is_dir() {
            return Err(format!("folder not found: {old_clean}"));
        }
        if new_abs.exists() {
            return Err(format!("target already exists: {new_clean}"));
        }

        std::fs::rename(&old_abs, &new_abs)
            .map_err(|e| format!("failed to rename folder: {e}"))?;

        let old_prefix = format!("{old_clean}/");
        let new_prefix = format!("{new_clean}/");

        // 1. Migrate board.yaml keys
        {
            let mut guard = self.manifest.lock().map_err(|e| e.to_string())?;
            let matching_keys: Vec<String> = guard
                .assets
                .keys()
                .filter(|k| k.starts_with(&old_prefix))
                .cloned()
                .collect();
            for old_k in matching_keys {
                if let Some(ed) = guard.assets.remove(&old_k) {
                    let new_k = format!("{new_prefix}{}", &old_k[old_prefix.len()..]);
                    guard.assets.insert(new_k, ed);
                }
            }
        }
        let _ = self.persist_manifest();

        // 2. Migrate cached media filenames & SQLite records (zero ffmpeg re-encode)
        let all_assets = self.db.list_assets(None, false)?;
        for asset in all_assets {
            if !asset.rel_path.starts_with(&old_prefix) {
                continue;
            }
            let new_rel = format!("{new_prefix}{}", &asset.rel_path[old_prefix.len()..]);
            let new_id = asset_id_for_rel_path(&new_rel);

            let new_thumb = asset.thumb_file.as_ref().and_then(|old_name| {
                let candidate = format!("{new_id}_{}.jpg", asset.mtime_ms);
                let old_p = manifest::thumbs_dir(&self.root).join(old_name);
                let new_p = manifest::thumbs_dir(&self.root).join(&candidate);
                if old_p.exists() && std::fs::rename(&old_p, &new_p).is_ok() {
                    Some(candidate)
                } else {
                    Some(old_name.clone())
                }
            });
            let new_proxy = asset.proxy_file.as_ref().and_then(|old_name| {
                let candidate = format!("{new_id}_{}.mp4", asset.mtime_ms);
                let old_p = manifest::proxies_dir(&self.root).join(old_name);
                let new_p = manifest::proxies_dir(&self.root).join(&candidate);
                if old_p.exists() && std::fs::rename(&old_p, &new_p).is_ok() {
                    Some(candidate)
                } else {
                    Some(old_name.clone())
                }
            });
            let new_audio = asset.audio_file.as_ref().and_then(|old_name| {
                let candidate = format!("{new_id}_{}.m4a", asset.mtime_ms);
                let old_p = manifest::audio_cache_dir(&self.root).join(old_name);
                let new_p = manifest::audio_cache_dir(&self.root).join(&candidate);
                if old_p.exists() && std::fs::rename(&old_p, &new_p).is_ok() {
                    Some(candidate)
                } else {
                    Some(old_name.clone())
                }
            });

            let old_id = asset.id.clone();
            let _ = self.db.remove_by_rel_path(&asset.rel_path);
            let moved = Asset {
                id: new_id,
                rel_path: new_rel,
                thumb_file: new_thumb,
                proxy_file: new_proxy,
                audio_file: new_audio,
                ..asset
            };
            let _ = self.db.upsert_discovered(&moved);
            let _ = app.emit("mitty:asset-removed", old_id);
            let _ = app.emit("mitty:asset-updated", &moved);
        }

        // 3. Rewrite matching assetRelPath & assetId inside any cut.yaml
        let structure = self.structure()?;
        for ep in &structure.episodes {
            let mut cut = manifest::load_cut(&self.root, &ep.id, ep.implicit_root);
            let mut changed = false;
            for clip in &mut cut.clips {
                if clip.asset_rel_path.starts_with(&old_prefix) {
                    let new_rel = format!(
                        "{new_prefix}{}",
                        &clip.asset_rel_path[old_prefix.len()..]
                    );
                    clip.asset_id = asset_id_for_rel_path(&new_rel);
                    clip.asset_rel_path = new_rel;
                    changed = true;
                }
            }
            if changed {
                let _ = manifest::save_cut(&self.root, &ep.id, ep.implicit_root, &cut);
            }
        }

        let _ = app.emit("mitty:structure-updated", &structure);
        self.snapshot()
    }
}
