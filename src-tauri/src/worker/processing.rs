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
use tokio::sync::{watch, OnceCell, Semaphore, SemaphorePermit};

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

// Importing into several open projects must not multiply decoder budgets.
// On-screen waveforms need their own queue, independent of a bulk import.
static IMPORTS: Semaphore = Semaphore::const_new(4);
static WAVEFORMS: Semaphore = Semaphore::const_new(2);
static SHOTS: Semaphore = Semaphore::const_new(1);

pub(super) struct MediaJobs {
    active: Mutex<HashMap<JobKey, watch::Receiver<()>>>,
    probes: Mutex<HashMap<String, DurationProbe>>,
    closed: watch::Sender<bool>,
}

impl MediaJobs {
    pub(super) fn new() -> Self {
        Self {
            active: Mutex::default(),
            probes: Mutex::default(),
            closed: watch::Sender::new(false),
        }
    }

    pub(super) fn cancel(&self) {
        self.closed.send_replace(true);
    }

    // Drop queued jobs and their runtime references immediately at close,
    // even when a long decode in another project holds the last permit.
    async fn acquire(&self, pool: &'static Semaphore) -> Result<SemaphorePermit<'static>, String> {
        let mut closed = self.closed.subscribe();
        tokio::select! {
            biased;
            _ = closed.wait_for(|done| *done) => Err("project closed".into()),
            permit = pool.acquire() => permit.map_err(|e| e.to_string()),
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

    /// Sound levels for the timeline, read from the original once per revision.
    /// The caller names a revision, so a replaced source never shows old sound.
    pub(crate) async fn waveform_levels(
        &self,
        id: &str,
        mtime_ms: i64,
        size_bytes: u64,
    ) -> Result<Vec<u8>, String> {
        let revision = self
            .original_revision(id)
            .filter(|r| r.mtime_ms == mtime_ms && r.size_bytes == size_bytes)
            .ok_or("waveform source changed")?;
        let source = self
            .indexed_original(id, &revision)
            .ok_or("waveform source changed")?;
        let cache = manifest::audio_cache_dir(&self.root)
            .join(format!("{id}_{mtime_ms}_{size_bytes}.levels"));
        if let Some(levels) = media::read_levels(&cache) {
            return Ok(levels);
        }
        let _permit = self.jobs.acquire(&WAVEFORMS).await?;
        // Another view may have finished the same source during the wait.
        if let Some(levels) = media::read_levels(&cache) {
            return Ok(levels);
        }
        let levels = media::extract_levels(&source, &self.cancelled).await?;
        self.indexed_original(id, &revision)
            .ok_or("waveform source changed")?;
        // The picture is still right when the cache cannot be written.
        if !self.cancelled.load(Ordering::Relaxed) {
            if let Err(e) = manifest::atomic_write(&cache, &levels) {
                eprintln!("Mitty could not cache a waveform: {e}");
            }
        }
        Ok(levels)
    }

    /// The shots inside one video, found once per revision of the original.
    pub(crate) async fn shots(
        &self,
        id: &str,
        mtime_ms: i64,
        size_bytes: u64,
    ) -> Result<media::Shots, String> {
        const CHANGED: &str = "shot source changed";
        let revision = self
            .original_revision(id)
            .filter(|r| r.mtime_ms == mtime_ms && r.size_bytes == size_bytes)
            .ok_or(CHANGED)?;
        if revision.kind != MediaKind::Video {
            return Err("only a video has shots".into());
        }
        let source = self.indexed_original(id, &revision).ok_or(CHANGED)?;
        let thumbs = manifest::thumbs_dir(&self.root);
        let key = format!("{id}_{mtime_ms}_{size_bytes}_shots1");
        let cache = thumbs.join(format!("{key}.json"));
        let cached = || {
            let shots: media::Shots = serde_json::from_slice(&std::fs::read(&cache).ok()?).ok()?;
            let drawn = |name: &String| thumbs.join(name).is_file();
            shots.strip.as_ref().is_none_or(drawn).then_some(shots)
        };
        if let Some(shots) = cached() {
            return Ok(shots);
        }
        let _permit = self.jobs.acquire(&SHOTS).await?;
        // Another view may have finished the same source during the wait.
        if let Some(shots) = cached() {
            return Ok(shots);
        }
        let cuts = media::find_cuts(&source, &self.cancelled).await?;
        let mut shots = media::Shots { cuts, strip: None };
        if !shots.cuts.is_empty() {
            let duration =
                media::probe_media(&source).await?.duration_ms.unwrap_or(0) as f64 / 1000.;
            let name = format!("{key}.jpg");
            // The cuts are still right without their pictures.
            match media::draw_strip(&source, &thumbs.join(&name), &shots.cuts, duration).await {
                Ok(()) => shots.strip = Some(name),
                Err(e) => eprintln!("Mitty could not picture the shots: {e}"),
            }
        }
        self.indexed_original(id, &revision).ok_or(CHANGED)?;
        if !self.cancelled.load(Ordering::Relaxed) {
            let bytes = serde_json::to_vec(&shots).map_err(|e| e.to_string())?;
            if let Err(e) = manifest::atomic_write(&cache, &bytes) {
                eprintln!("Mitty could not cache the shots: {e}");
            }
        }
        Ok(shots)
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
        let Ok(_permit) = self.jobs.acquire(&IMPORTS).await else {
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

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn closing_a_project_releases_its_queue_without_closing_the_shared_pool() {
        static POOL: Semaphore = Semaphore::const_new(1);
        let a = MediaJobs::new();
        let b = MediaJobs::new();
        let permit = a.acquire(&POOL).await.unwrap();
        let mut waiting = Box::pin(b.acquire(&POOL));
        tokio::select! {
            biased;
            _ = &mut waiting => panic!("exceeded the process budget"),
            _ = std::future::ready(()) => {}
        }
        b.cancel();
        assert!(waiting.await.is_err());
        drop(permit);
        assert!(a.acquire(&POOL).await.is_ok());
        assert!(b.acquire(&POOL).await.is_err());
    }

    #[tokio::test]
    async fn waveform_levels_are_cached_per_source_revision() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path();
        let render = |name: &str, seconds: &str| {
            let status = std::process::Command::new("ffmpeg")
                .args(["-nostdin", "-v", "error", "-y", "-f", "lavfi"])
                .args(["-i", "anullsrc=r=8000:cl=mono", "-t", seconds])
                .arg(path.join(name))
                .status()
                .unwrap();
            assert!(status.success());
        };
        render("voice.wav", "1");
        std::fs::write(path.join("still.png"), b"image").unwrap();
        let lease = ProjectRuntime::try_lease(path).unwrap().unwrap();
        let rt = ProjectRuntime::open(path.to_owned(), None, lease).unwrap();
        rt.full_scan(false).unwrap();
        let asset = |rel: &str| rt.db.get_by_rel_path(rel).unwrap().unwrap();
        let voice = asset("voice.wav");
        let read = |a: Asset| {
            let rt = rt.clone();
            async move { rt.waveform_levels(&a.id, a.mtime_ms, a.size_bytes).await }
        };
        let caches = || {
            let mut names: Vec<_> = std::fs::read_dir(manifest::audio_cache_dir(path))
                .unwrap()
                .map(|e| e.unwrap().path())
                .filter(|p| p.extension().is_some_and(|x| x == "levels"))
                .collect();
            names.sort();
            names
        };

        let first = read(voice.clone()).await.unwrap();
        let cached = caches();
        assert_eq!(cached.len(), 1);
        assert_eq!(std::fs::read(&cached[0]).unwrap(), first);
        // A complete cache answers without the decoder. A damaged one does not.
        let mut marked = first.clone();
        *marked.last_mut().unwrap() = 9;
        std::fs::write(&cached[0], &marked).unwrap();
        assert_eq!(read(voice.clone()).await.unwrap(), marked);
        std::fs::write(&cached[0], &marked[..20]).unwrap();
        assert_eq!(read(voice.clone()).await.unwrap(), first);

        // Replacing the file invalidates the old key before and after a rescan.
        render("voice.wav", "2");
        assert!(read(voice.clone()).await.is_err());
        rt.full_scan(false).unwrap();
        let replaced = asset("voice.wav");
        assert!(read(voice).await.is_err());
        assert!(read(replaced).await.unwrap().len() > first.len());
        assert_eq!(caches().len(), 2);
        assert!(read(asset("still.png")).await.is_err());
    }

    #[tokio::test]
    async fn shots_are_cached_with_their_pictures_per_source_revision() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path();
        let render = |graph: &str| {
            let status = std::process::Command::new("ffmpeg")
                .args(["-nostdin", "-v", "error", "-y", "-filter_complex", graph])
                .arg(path.join("take.mp4"))
                .status()
                .unwrap();
            assert!(status.success());
        };
        render("testsrc=s=320x180:r=24:d=1[a];color=c=navy:s=320x180:r=24:d=1[b];[a][b]concat,format=yuv420p");
        std::fs::write(path.join("still.png"), b"image").unwrap();
        let lease = ProjectRuntime::try_lease(path).unwrap().unwrap();
        let rt = ProjectRuntime::open(path.to_owned(), None, lease).unwrap();
        rt.full_scan(false).unwrap();
        let asset = |rel: &str| rt.db.get_by_rel_path(rel).unwrap().unwrap();
        let read = |a: Asset| {
            let rt = rt.clone();
            async move { rt.shots(&a.id, a.mtime_ms, a.size_bytes).await }
        };
        let take = asset("take.mp4");
        let first = read(take.clone()).await.unwrap();
        assert_eq!(first.cuts, [1.]);
        let thumbs = manifest::thumbs_dir(path);
        let strip = thumbs.join(first.strip.as_ref().unwrap());
        assert!(strip.is_file());
        let cache = strip.with_extension("json");
        let marked = media::Shots {
            cuts: vec![0.5],
            ..first.clone()
        };
        std::fs::write(&cache, serde_json::to_vec(&marked).unwrap()).unwrap();
        assert_eq!(read(take.clone()).await.unwrap(), marked);
        // A missing picture or a damaged file starts over.
        std::fs::remove_file(&strip).unwrap();
        assert_eq!(read(take.clone()).await.unwrap(), first);
        std::fs::write(&cache, b"{").unwrap();
        assert_eq!(read(take.clone()).await.unwrap(), first);

        render("color=c=navy:s=320x180:r=24:d=2,format=yuv420p");
        assert!(read(take.clone()).await.is_err());
        rt.full_scan(false).unwrap();
        assert!(read(take).await.is_err());
        assert_eq!(
            read(asset("take.mp4")).await.unwrap(),
            media::Shots::default()
        );
        assert!(read(asset("still.png")).await.is_err());
    }
}
