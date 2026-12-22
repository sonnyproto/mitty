use crate::cut_history::CutHistory;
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
use tauri::{AppHandle, Emitter};
use tokio::sync::{mpsc, OnceCell, Semaphore};
use walkdir::WalkDir;

const GRID_COLS: usize = 5;
const GRID_STEP_X: f64 = 304.0;
const GRID_STEP_Y: f64 = 236.0;
const GRID_ORIGIN_X: f64 = 56.0;
const GRID_ORIGIN_Y: f64 = 48.0;

type Jobs = std::collections::HashMap<(String, i64, u64), tokio::sync::watch::Receiver<()>>;
type TrimDurations = std::collections::HashMap<String, (i64, u64, Arc<OnceCell<u64>>)>;

// Keep valid thumbnails from older indexes. New video thumbnails also
// distinguish replacements that preserve the modification time.
fn thumbnail_name(
    id: &str,
    mtime_ms: i64,
    size_bytes: u64,
    kind: MediaKind,
    indexed: Option<&str>,
) -> String {
    let legacy = format!("{id}_{mtime_ms}.jpg");
    if kind == MediaKind::Video && indexed != Some(legacy.as_str()) {
        format!("{id}_{mtime_ms}_{size_bytes}.jpg")
    } else {
        legacy
    }
}

pub struct ProjectRuntime {
    processing: Mutex<Jobs>,
    trim_durations: Mutex<TrimDurations>,
    pub root: PathBuf,
    pub db: Arc<IndexDb>,
    pub manifest: Arc<Mutex<BoardManifest>>,
    last_manifest_hash: Arc<Mutex<Option<String>>>,
    _watcher: Mutex<Option<ProjectWatcher>>,
    documents: Mutex<CutHistory>,
    #[cfg(any(target_os = "macos", test))]
    pub(crate) native_plans: crate::native_playback::Plans,
    app: Option<AppHandle>,
    lease: Mutex<Option<std::fs::File>>,
    cancelled: Arc<AtomicBool>,
    media_sem: Semaphore,
}

impl ProjectRuntime {
    /// Keep one editor per project. Other processes route commands to the owner.
    pub fn try_lease(root: &Path) -> Result<Option<std::fs::File>, String> {
        crate::project::check_private_dirs(root)?;
        manifest::ensure_project_dirs(root)?;
        let f = std::fs::OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(manifest::mitty_dir(root).join("editor.lock"))
            .map_err(|e| e.to_string())?;
        match f.try_lock() {
            Ok(()) => Ok(Some(f)),
            Err(std::fs::TryLockError::WouldBlock) => Ok(None),
            Err(std::fs::TryLockError::Error(e)) => Err(format!("project lock: {e}")),
        }
    }

    pub fn start(root: PathBuf, app: AppHandle) -> Result<Arc<Self>, String> {
        let lease = Self::try_lease(&root)?.ok_or("project is already open in another editor")?;
        Self::open(root, Some(app), lease)
    }

    pub fn open(
        root: PathBuf,
        app: Option<AppHandle>,
        lease: std::fs::File,
    ) -> Result<Arc<Self>, String> {
        let board = manifest::read_manifest(&root)?;
        let db = Arc::new(IndexDb::open(&manifest::index_db_path(&root))?);
        let initial_hash = manifest::hash_manifest_file(&root);
        let (watch_tx, mut watch_rx) = mpsc::unbounded_channel::<WatchSignal>();
        let watcher = if app.is_some() {
            Some(ProjectWatcher::start(root.clone(), watch_tx)?)
        } else {
            None
        };

        let runtime = Arc::new(Self {
            root,
            db,
            app: app.clone(),
            documents: Mutex::new(CutHistory::default()),
            #[cfg(any(target_os = "macos", test))]
            native_plans: Default::default(),
            processing: Mutex::new(Jobs::new()),
            trim_durations: Mutex::new(TrimDurations::new()),
            lease: Mutex::new(Some(lease)),
            manifest: Arc::new(Mutex::new(board)),
            last_manifest_hash: Arc::new(Mutex::new(initial_hash)),
            _watcher: Mutex::new(watcher),
            cancelled: Arc::new(AtomicBool::new(false)),
            media_sem: Semaphore::new(4),
        });

        let Some(app_watch) = app else {
            return Ok(runtime);
        };
        runtime.full_scan(true)?;
        let weak = Arc::downgrade(&runtime);
        tauri::async_runtime::spawn(async move {
            while let Some(signal) = watch_rx.recv().await {
                let Some(rt_watch) = weak.upgrade() else {
                    break;
                };
                if rt_watch.cancelled.load(Ordering::Relaxed) {
                    break;
                }
                let Ok(_guard) = rt_watch.documents.lock() else {
                    break;
                };
                match signal {
                    WatchSignal::Media(abs_path) => {
                        rt_watch.handle_media_path(abs_path, &app_watch);
                    }
                    WatchSignal::Srt(srt_path) => {
                        rt_watch.handle_srt_path(srt_path, &app_watch);
                    }
                    WatchSignal::BoardManifest => {
                        let _ = rt_watch.refresh_board();
                    }
                    WatchSignal::CutManifest => {
                        let _ = app_watch.emit("mitty:cut-changed", ());
                    }
                    WatchSignal::Memory => {
                        let _ = app_watch.emit("mitty:memory-changed", &rt_watch.root);
                    }
                    WatchSignal::Draft => {
                        let _ = app_watch.emit("mitty:draft-changed", ());
                    }
                    WatchSignal::Structure => {
                        if let Ok(structure) = rt_watch.structure() {
                            let _ = app_watch.emit("mitty:structure-updated", structure);
                        }
                    }
                }
            }
        });
        Ok(runtime)
    }

    pub fn emit<T: serde::Serialize + Clone>(&self, name: &str, payload: T) {
        if let Some(app) = &self.app {
            if !self.cancelled.load(Ordering::Relaxed) {
                let _ = app.emit(name, payload);
            }
        }
    }

    pub fn shutdown(&self) {
        self.cancelled.store(true, Ordering::Relaxed);
        if let Some(app) = &self.app {
            #[cfg(target_os = "macos")]
            crate::native_playback::shutdown(app);
            crate::bridge::unregister(app, &self.root);
        }
        if let Ok(mut g) = self._watcher.lock() {
            g.take();
        }
        // A CLI write that passed the cancellation check must finish before
        // another process can acquire the lease.
        let _guard = self.documents.lock();
        if let Ok(mut g) = self.lease.lock() {
            if let Some(lease) = g.take() {
                // A child between fork and exec can still hold a duplicate
                // descriptor. Closing our handle alone would leave it locked.
                if let Err(e) = lease.unlock() {
                    eprintln!("Mitty could not unlock the project on shutdown: {e}");
                }
            }
        }
    }

    /// A preview and pointer-up can race before indexing finishes. Share a
    /// single probe per original revision without holding an edit lock or
    /// writing anything back to the project. Failed probes may be retried.
    pub(crate) async fn trim_duration(&self, asset: &Asset) -> Result<u64, String> {
        let revision = crate::db::SourceRevision {
            rel_path: asset.rel_path.clone(),
            kind: asset.media_kind,
            size_bytes: asset.size_bytes,
            mtime_ms: asset.mtime_ms,
        };
        let path = self
            .indexed_original(&asset.id, &revision)
            .ok_or("trim source changed")?;
        let cell = {
            let mut probes = self.trim_durations.lock().map_err(|e| e.to_string())?;
            let entry = probes.entry(asset.id.clone()).or_default();
            if (entry.0, entry.1) != (asset.mtime_ms, asset.size_bytes) {
                *entry = (asset.mtime_ms, asset.size_bytes, Default::default());
            }
            entry.2.clone()
        };
        let duration = cell
            .get_or_try_init(|| async {
                media::probe_media(&path)
                    .await?
                    .duration_ms
                    .filter(|ms| *ms > 0)
                    .ok_or_else(|| "cannot determine the trim source duration".to_string())
            })
            .await?;
        self.indexed_original(&asset.id, &revision)
            .ok_or("trim source changed")?;
        Ok(*duration)
    }

    pub fn stats(&self) -> PipelineStats {
        let (total, ready, thumb_ready, pending, errored) =
            self.db.counts().unwrap_or((0, 0, 0, 0, 0));
        PipelineStats {
            total,
            ready,
            thumb_ready,
            pending,
            errored,
            rss_mb: current_process_rss_mb(),
            project_root: Some(self.root.to_string_lossy().to_string()),
            watching: self.app.is_some() && !self.cancelled.load(Ordering::Relaxed),
        }
    }

    pub fn structure(&self) -> Result<ProjectStructure, String> {
        Ok(manifest::discover_structure(
            &self.root,
            &self.db.asset_paths()?,
        ))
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

    pub fn edit_lock(&self) -> Result<std::sync::MutexGuard<'_, CutHistory>, String> {
        let guard = self.documents.lock().map_err(|e| e.to_string())?;
        if self.cancelled.load(Ordering::Relaxed) {
            return Err("busy: project closed".into());
        }
        self.refresh_board()?;
        Ok(guard)
    }

    fn refresh_board(&self) -> Result<(), String> {
        let hash = manifest::hash_manifest_file(&self.root);
        if *self.last_manifest_hash.lock().map_err(|e| e.to_string())? == hash {
            return Ok(());
        }
        let board = manifest::read_manifest(&self.root)?;
        self.db.sync_from_manifest(&board)?;
        *self.manifest.lock().map_err(|e| e.to_string())? = board;
        *self.last_manifest_hash.lock().map_err(|e| e.to_string())? = hash;
        self.emit("mitty:board-reloaded", self.db.list_assets(None, false)?);
        Ok(())
    }

    fn check_board_revision(&self) -> Result<(), String> {
        if manifest::hash_manifest_file(&self.root)
            != *self.last_manifest_hash.lock().map_err(|e| e.to_string())?
        {
            self.refresh_board()?;
            return Err("revision conflict: board changed during the edit".into());
        }
        Ok(())
    }

    fn persist_manifest(&self) -> Result<(), String> {
        self.check_board_revision()?;
        let guard = self.manifest.lock().map_err(|e| e.to_string())?;
        let hash = manifest::save_manifest(&self.root, &guard)?;
        *self.last_manifest_hash.lock().map_err(|e| e.to_string())? = Some(hash);
        Ok(())
    }

    /// Computes initial contact-sheet grid position scoped per folder bucket
    /// so each character, location, prop or act starts neatly at top-left!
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
            if let Some((asset, needs_work, added_editorial)) =
                self.register_file(&abs_path, &rel_path, process)?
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

    fn register_file(
        &self,
        abs_path: &Path,
        rel_path: &str,
        retry_errors: bool,
    ) -> Result<Option<(Asset, bool, bool)>, String> {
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
                    ..AssetEditorial::default()
                };
                guard.assets.insert(rel_path.to_string(), ed.clone());
                (ed, true)
            }
        };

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
            if self
                .processing
                .lock()
                .map_err(|e| e.to_string())?
                .contains_key(&(id.clone(), mtime_ms, size_bytes))
            {
                return Ok(Some((existing, true, added_editorial)));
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
                    || existing.note != editorial.note
                    || existing.canvas_x != editorial.x
                    || existing.canvas_y != editorial.y
                    || existing.srt_text != srt_text
                {
                    existing.picked = editorial.picked;
                    existing.reference_rejected = editorial.reference_rejected;
                    existing.note = editorial.note;
                    existing.canvas_x = editorial.x;
                    existing.canvas_y = editorial.y;
                    existing.srt_text = srt_text;
                    self.db.upsert_discovered(&existing)?;
                }
                return Ok(Some((existing, false, added_editorial)));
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
            note: editorial.note,
            srt_text,
            error: None,
        };

        self.db.upsert_discovered(&asset)?;
        Ok(Some((asset, true, added_editorial)))
    }

    fn handle_srt_path(&self, srt_path: PathBuf, app: &AppHandle) {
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
        let abs = crate::project::inside(&self.root, &asset.rel_path)?;
        if manifest::sidecar_srt_path(&abs).is_symlink() {
            return Err("symbolic link in subtitle path".into());
        }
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
            self.register_file(&abs_path, &rel_path, true)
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
                drop(self.enqueue_processing(asset, abs_path));
            }
        }
    }

    fn enqueue_processing(
        self: &Arc<Self>,
        asset: Asset,
        abs_path: PathBuf,
    ) -> tauri::async_runtime::JoinHandle<()> {
        // Imports, rescans and watcher events may all observe the same take.
        // Share its job so concurrent scans never race to write a thumbnail.
        let key = (asset.id.clone(), asset.mtime_ms, asset.size_bytes);
        let (done, progress) = tokio::sync::watch::channel(());
        {
            let mut active = self.processing.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(mut existing) = active.get(&key).cloned() {
                return tauri::async_runtime::spawn(async move {
                    let _ = existing.changed().await;
                });
            }
            active.insert(key.clone(), progress);
        }
        let rt = self.clone();
        tauri::async_runtime::spawn(async move {
            rt.process_asset(&asset, &abs_path).await;
            rt.processing
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .remove(&key);
            drop(done);
        })
    }

    async fn process_asset(&self, asset: &Asset, abs_path: &Path) {
        let Ok(_permit) = self.media_sem.acquire().await else {
            return;
        };
        if self.cancelled.load(Ordering::Relaxed) {
            return;
        }

        let probe = media::probe_media(abs_path).await.unwrap_or_default();
        let (thumb_file, audio_file, result) = match asset.media_kind {
            MediaKind::Audio => {
                let name = format!("{}_{}.m4a", asset.id, asset.mtime_ms);
                let dst = manifest::audio_cache_dir(&self.root).join(&name);
                let result = media::generate_audio_proxy(abs_path, &dst).await;
                (None, Some(name), result)
            }
            MediaKind::Image | MediaKind::Video => {
                let name = thumbnail_name(
                    &asset.id,
                    asset.mtime_ms,
                    asset.size_bytes,
                    asset.media_kind,
                    asset.thumb_file.as_deref(),
                );
                let dst = manifest::thumbs_dir(&self.root).join(&name);
                let result =
                    media::generate_thumbnail(abs_path, &dst, asset.media_kind, probe.duration_ms)
                        .await;
                (Some(name), None, result)
            }
        };

        // A video is playable directly from discovery. Only analyze its source
        // audio when present. Neither waveform nor thumbnail is a playback source.
        let waveform = if result.is_ok()
            && (asset.media_kind == MediaKind::Audio
                || (asset.media_kind == MediaKind::Video && probe.has_audio))
        {
            media::extract_waveform(abs_path, 48).await
        } else {
            None
        };
        if self.cancelled.load(Ordering::Relaxed) {
            return;
        }
        let update = match result {
            Ok(()) => self.db.update_ready(
                asset,
                &probe,
                thumb_file.as_deref(),
                audio_file.as_deref(),
                waveform.as_deref(),
            ),
            Err(err) => self.db.update_error(asset, &err),
        };
        if let Ok(Some(updated)) = update {
            self.emit("mitty:asset-updated", &updated);
            self.emit("mitty:stats", self.stats());
        }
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
        let mut board = self.manifest.lock().map_err(|e| e.to_string())?;
        let entry = board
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
        let hash = match manifest::save_manifest(&self.root, &board) {
            Ok(hash) => hash,
            Err(e) => {
                board
                    .assets
                    .get_mut(&asset.rel_path)
                    .unwrap()
                    .reference_rejected = asset.reference_rejected;
                return Err(e);
            }
        };
        // Leave the old hash on cache failure so the next edit reloads the board.
        let updated = self.db.set_reference_rejected(id, rejected)?;
        *self.last_manifest_hash.lock().map_err(|e| e.to_string())? = Some(hash);
        drop(board);
        self.emit("mitty:asset-updated", &updated);
        Ok(updated)
    }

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

    /// Repoint every episode that uses a relocated media asset, including
    /// cross-episode references and archived generations already in the cut.
    fn rewrite_cuts(&self, old: &str, new: &str, folder: bool) -> Result<(), String> {
        for ep in self.structure()?.episodes {
            for target in crate::sequence::Target::editable(&ep) {
                let mut cut = target.read(&self.root, &ep)?;
                let mut changed = false;
                for c in &mut cut.clips {
                    let mut repoint = |id: &mut String, path: &mut String| {
                        if (folder && path.starts_with(old)) || path == old {
                            *path = format!("{new}{}", &path[old.len()..]);
                            *id = asset_id_for_rel_path(path);
                            changed = true;
                        }
                    };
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
            for target in crate::sequence::Target::editable(&ep) {
                target.read(&self.root, &ep)?;
            }
        }
        Ok(())
    }

    /// Moves a generation file into `<episode>/acts/<act>/generations/<filename>`
    /// and migrates its cached thumbnail or audio file without re-encoding.
    pub fn archive_to_act(
        self: &Arc<Self>,
        id: &str,
        episode_id: &str,
        implicit_root: bool,
        act: &str,
    ) -> Result<Asset, String> {
        self.verify_documents()?;
        let ep = crate::project::episode(&self.structure()?, Some(episode_id))?;
        crate::project::act(&ep, Some(act))?;
        if ep.implicit_root != implicit_root {
            return Err("episode layout changed".into());
        }
        crate::project::inside(
            &self.root,
            &format!("{}/generations", crate::project::act_dir(&ep, act)),
        )?;
        let assets = self.db.list_assets(None, false)?;
        let Some(mut asset) = assets.into_iter().find(|a| a.id == id) else {
            return Err("asset not found".to_string());
        };

        let src_abs = crate::project::inside(&self.root, &asset.rel_path)?;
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
            return Ok(asset);
        }
        // Avoid overwriting an existing file with the same name
        if dst_abs.try_exists().map_err(|e| e.to_string())?
            || dst_abs.is_symlink()
            || manifest::sidecar_srt_path(&dst_abs).exists()
            || manifest::sidecar_srt_path(&dst_abs).is_symlink()
        {
            let stem = src_abs
                .file_stem()
                .map(|s| s.to_string_lossy().to_string())
                .unwrap_or_else(|| "clip".to_string());
            let ext = src_abs
                .extension()
                .map(|e| format!(".{}", e.to_string_lossy()))
                .unwrap_or_default();
            let mut n = 2usize;
            while dst_abs.exists()
                || dst_abs.is_symlink()
                || manifest::sidecar_srt_path(&dst_abs).exists()
                || manifest::sidecar_srt_path(&dst_abs).is_symlink()
            {
                dst_abs = target_dir.join(format!("{stem}_{n}{ext}"));
                n += 1;
            }
        }

        std::fs::rename(&src_abs, &dst_abs)
            .map_err(|e| format!("failed to archive file into act: {e}"))?;

        // Also move sidecar .srt if one already exists
        let old_srt = manifest::sidecar_srt_path(&src_abs);
        if old_srt.is_file() && !old_srt.is_symlink() {
            if let Err(e) = std::fs::rename(&old_srt, manifest::sidecar_srt_path(&dst_abs)) {
                let _ = std::fs::rename(&dst_abs, &src_abs);
                return Err(format!("cannot move subtitle: {e}"));
            }
        }

        let new_rel = self
            .normalize_rel_path(&dst_abs)
            .ok_or_else(|| "failed to compute archived rel path".to_string())?;
        let new_id = asset_id_for_rel_path(&new_rel);
        self.rewrite_cuts(&asset.rel_path, &new_rel, false)?;

        // Repoint the thumbnail or audio cache to the new ID.
        self.relocate_cache(&mut asset, &new_id);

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
                    ..old_ed.unwrap_or_default()
                },
            );
            (nx, ny)
        };
        self.persist_manifest()?;

        // Update SQLite index immediately
        self.db.remove_by_rel_path(&asset.rel_path)?;
        let moved_asset = Asset {
            id: new_id,
            rel_path: new_rel,
            name: dst_abs
                .file_name()
                .map(|n| n.to_string_lossy().to_string())
                .unwrap_or(asset.name),
            canvas_x: x,
            canvas_y: y,
            ..asset
        };
        self.db.upsert_discovered(&moved_asset)?;
        if self.app.is_some() && moved_asset.status != AssetStatus::Ready {
            drop(self.enqueue_processing(moved_asset.clone(), dst_abs));
        }
        self.emit("mitty:asset-removed", id);
        self.emit("mitty:asset-updated", &moved_asset);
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
        let old_abs = crate::project::inside(&self.root, old_clean)?;
        let new_abs = crate::project::inside(&self.root, new_clean)?;
        if !old_abs.is_dir() {
            return Err(format!("folder not found: {old_clean}"));
        }
        if new_abs.exists() {
            return Err(format!("target already exists: {new_clean}"));
        }

        std::fs::rename(&old_abs, &new_abs).map_err(|e| format!("failed to rename folder: {e}"))?;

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
        self.persist_manifest()?;

        // 2. Migrate cached media filenames & SQLite records (zero ffmpeg re-encode)
        let all_assets = self.db.list_assets(None, false)?;
        for mut asset in all_assets {
            if !asset.rel_path.starts_with(&old_prefix) {
                continue;
            }
            let new_rel = format!("{new_prefix}{}", &asset.rel_path[old_prefix.len()..]);
            let new_id = asset_id_for_rel_path(&new_rel);

            self.relocate_cache(&mut asset, &new_id);

            let old_id = asset.id.clone();
            self.db.remove_by_rel_path(&asset.rel_path)?;
            let moved = Asset {
                id: new_id,
                rel_path: new_rel,
                ..asset
            };
            self.db.upsert_discovered(&moved)?;
            if self.app.is_some() && moved.status != AssetStatus::Ready {
                drop(self.enqueue_processing(moved.clone(), self.root.join(&moved.rel_path)));
            }
            self.emit("mitty:asset-removed", old_id);
            self.emit("mitty:asset-updated", &moved);
        }

        self.rewrite_cuts(&old_prefix, &new_prefix, true)?;
        let structure = self.structure()?;
        self.emit("mitty:structure-updated", &structure);
        Ok(())
    }
}
