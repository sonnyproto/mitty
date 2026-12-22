//! Deduplicate work per source revision. Neither permit waits nor probes hold an edit lock.
use super::ProjectRuntime;
use crate::{
    manifest, media,
    models::{Asset, MediaKind},
};
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{atomic::Ordering, Arc, Mutex},
};
use tokio::sync::{watch, OnceCell, Semaphore};

#[derive(Clone, Hash, Eq, PartialEq)]
struct JobKey {
    id: String,
    mtime_ms: i64,
    size_bytes: u64,
}

impl From<&Asset> for JobKey {
    fn from(asset: &Asset) -> Self {
        Self {
            id: asset.id.clone(),
            mtime_ms: asset.mtime_ms,
            size_bytes: asset.size_bytes,
        }
    }
}

struct DurationProbe {
    mtime_ms: i64,
    size_bytes: u64,
    result: Arc<OnceCell<u64>>,
}

pub(super) struct MediaJobs {
    active: Mutex<HashMap<JobKey, watch::Receiver<()>>>,
    probes: Mutex<HashMap<String, DurationProbe>>,
    permits: Semaphore,
}

impl MediaJobs {
    pub(super) fn new() -> Self {
        Self {
            active: Mutex::default(),
            probes: Mutex::default(),
            permits: Semaphore::new(4),
        }
    }

    pub(super) fn processing(&self, asset: &Asset) -> Result<bool, String> {
        Ok(self
            .active
            .lock()
            .map_err(|e| e.to_string())?
            .contains_key(&JobKey::from(asset)))
    }

    fn probe(&self, asset: &Asset) -> Result<Arc<OnceCell<u64>>, String> {
        let mut probes = self.probes.lock().map_err(|e| e.to_string())?;
        let fresh = || DurationProbe {
            mtime_ms: asset.mtime_ms,
            size_bytes: asset.size_bytes,
            result: Default::default(),
        };
        let probe = probes.entry(asset.id.clone()).or_insert_with(fresh);
        if probe.mtime_ms != asset.mtime_ms || probe.size_bytes != asset.size_bytes {
            *probe = fresh();
        }
        Ok(probe.result.clone())
    }
}

// Keep valid thumbnails from older indexes. New video thumbnails also
// distinguish replacements that preserve the modification time.
pub(super) fn thumbnail_name(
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

impl ProjectRuntime {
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
        let cell = self.jobs.probe(asset)?;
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

    pub(super) fn enqueue_processing(
        self: &Arc<Self>,
        asset: Asset,
        abs_path: PathBuf,
    ) -> tauri::async_runtime::JoinHandle<()> {
        // Imports, rescans and watcher events may all observe the same take.
        // Share its job so concurrent scans never race to write a thumbnail.
        let key = JobKey::from(&asset);
        let (done, progress) = watch::channel(());
        {
            let mut active = self.jobs.active.lock().unwrap_or_else(|e| e.into_inner());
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
            rt.jobs
                .active
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .remove(&key);
            drop(done);
        })
    }

    async fn process_asset(&self, asset: &Asset, abs_path: &Path) {
        let Ok(_permit) = self.jobs.permits.acquire().await else {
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
            media::extract_waveform(abs_path, 48, &self.cancelled).await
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
}
