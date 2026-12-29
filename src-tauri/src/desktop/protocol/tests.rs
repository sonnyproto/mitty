use super::*;
use crate::desktop::Open;
use crate::models::{AssetEditorial, AssetStatus, BoardManifest, ClipData, CutTimeline};
use std::{path::Path, sync::Arc};
use tokio::process::Command;

fn open(path: &Path) -> (AppState, Arc<ProjectRuntime>) {
    let state = AppState::default();
    let snapshot = state.open(Open::Folder(path.to_owned()), None).unwrap();
    let runtime = state.project(&snapshot.project_root).unwrap();
    (state, runtime)
}

#[test]
fn stale_media_urls_never_read_another_projects_matching_asset() {
    let state = AppState::default();
    let a = tempfile::tempdir().unwrap();
    let b = tempfile::tempdir().unwrap();
    let prepare = |path: &Path, bytes: &[u8]| {
        let snapshot = state.open(Open::Folder(path.to_owned()), None).unwrap();
        let rt = state.project(&snapshot.project_root).unwrap();
        let mut file = File::create(path.join("take.mp4")).unwrap();
        std::io::Write::write_all(&mut file, bytes).unwrap();
        file.set_modified(
            std::time::SystemTime::UNIX_EPOCH + std::time::Duration::from_secs(1_600_000_000),
        )
        .unwrap();
        drop(file);
        rt.full_scan(false).unwrap();
        let video = rt.db.get_by_rel_path("take.mp4").unwrap().unwrap();
        std::fs::write(manifest::thumbs_dir(path).join("take.jpg"), bytes).unwrap();
        std::fs::write(manifest::audio_cache_dir(path).join("take.m4a"), bytes).unwrap();
        (
            snapshot,
            format!("video/{}_{}?size=1", video.id, video.mtime_ms),
        )
    };
    let get = |url: &str| {
        let request = http::Request::builder()
            .uri(format!("mitty://localhost/{url}"))
            .body(Vec::new())
            .unwrap();
        serve_media(&state, request)
    };
    let (first, video) = prepare(a.path(), b"A");
    assert_eq!(get(&format!("{}/{video}", first.project_key)).body(), b"A");
    let (second, other_video) = prepare(b.path(), b"B");
    assert_eq!(video, other_video);
    assert_ne!(first.project_key, second.project_key);
    for path in [&video[..], "thumb/take.jpg", "audio/take.m4a"] {
        assert_eq!(get(path).status(), 404);
        assert_eq!(get(&format!("{}/{path}", first.project_key)).body(), b"A");
        assert_eq!(get(&format!("{}/{path}", second.project_key)).body(), b"B");
    }
    state.close(&first.project_root).unwrap();
    for path in [&video[..], "thumb/take.jpg", "audio/take.m4a"] {
        assert_eq!(get(&format!("{}/{path}", first.project_key)).status(), 404);
        assert_eq!(get(&format!("{}/{path}", second.project_key)).body(), b"B");
    }
}

#[test]
fn video_preview_reads_only_current_project_video_ranges() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path();
    let (state, rt) = open(path);
    let name = "test clip.mp4";
    std::fs::write(path.join(name), b"0123456789").unwrap();
    std::fs::write(path.join("image.png"), b"other").unwrap();
    rt.full_scan(false).unwrap();
    let key = |rel| {
        let asset = rt.db.get_by_rel_path(rel).unwrap().unwrap();
        format!("{}_{}", asset.id, asset.mtime_ms)
    };
    let get = |id: &str, range: &str| {
        let request = http::Request::builder()
            .uri(format!("mitty://localhost/{}/video/{id}", rt.project_key))
            .header("Range", range)
            .body(Vec::new())
            .unwrap();
        serve_media(&state, request)
    };
    let video = key(name);
    let initial = get(&format!("{video}?size=10"), "bytes=0-1");
    assert_eq!(initial.status(), 206);
    assert_eq!(initial.headers()["cache-control"], "no-store");
    assert_eq!(initial.headers()["content-type"], "video/mp4");
    assert_eq!(get(&format!("{video}?size=9"), "bytes=0-").status(), 404);
    assert_eq!(initial.headers()["content-range"], "bytes 0-1/10");
    assert_eq!(initial.body(), b"01");
    assert_eq!(get(&video, "bytes=7-").body(), b"789");
    assert_eq!(get(&video, "bytes=-2").body(), b"89");
    assert_eq!(get(&video, "bytes=9-3").status(), 416);
    assert_eq!(get(&video, "bytes=10-").status(), 416);
    assert_eq!(get(&format!("{video}0"), "bytes=0-").status(), 404);
    assert_eq!(get(&key("image.png"), "bytes=0-").status(), 404);
    assert_eq!(get("test%20clip.mp4", "bytes=0-").status(), 404);
    let large = path.join("large.mov");
    File::create(large)
        .unwrap()
        .set_len(MAX_CHUNK + 17)
        .unwrap();
    rt.full_scan(false).unwrap();
    let mov = key("large.mov");
    let request = http::Request::builder()
        .uri(format!("mitty://localhost/{}/video/{mov}", rt.project_key))
        .body(Vec::new())
        .unwrap();
    let chunk = serve_media(&state, request);
    assert_eq!(chunk.status(), 206);
    assert_eq!(chunk.headers()["content-type"], "video/quicktime");
    assert_eq!(chunk.body().len() as u64, MAX_CHUNK);
    assert_eq!(get(&mov, &format!("bytes={MAX_CHUNK}-")).body().len(), 17);
    #[cfg(unix)]
    {
        std::fs::remove_file(path.join(name)).unwrap();
        std::os::unix::fs::symlink(path.join("image.png"), path.join(name)).unwrap();
        assert_eq!(get(&video, "bytes=0-").status(), 404);
    }
}

#[test]
fn existing_index_ignores_legacy_proxy_and_rejects_stale_jobs() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path();
    let source = path.join("take.mp4");
    std::fs::write(&source, b"original").unwrap();
    let mtime = source.metadata().unwrap().modified().unwrap();
    let (state, rt) = open(path);
    rt.full_scan(false).unwrap();
    let asset = rt.db.get_by_rel_path("take.mp4").unwrap().unwrap();
    let key = format!("{}_{}", asset.id, asset.mtime_ms);
    drop((state, rt));

    // Simulate the old schema and caches without encoding any video.
    let legacy = path.join(".mitty/cache/proxies");
    std::fs::create_dir_all(&legacy).unwrap();
    let proxy = legacy.join(format!("{key}.mp4"));
    std::fs::write(&proxy, b"lossy").unwrap();
    std::fs::write(
        manifest::thumbs_dir(path).join(format!("{key}.jpg")),
        b"thumb",
    )
    .unwrap();
    let conn = rusqlite::Connection::open(manifest::index_db_path(path)).unwrap();
    conn.execute("ALTER TABLE assets ADD COLUMN proxy_file TEXT", [])
        .unwrap();
    conn.execute(
        "UPDATE assets SET status = 'ready', width = 1920, height = 1080,
         duration_ms = 5000, fps = 24, waveform_json = '[0.5]', thumb_file = ?1, proxy_file = ?2",
        [format!("{key}.jpg"), format!("{key}.mp4")],
    )
    .unwrap();
    drop(conn);

    let (state, rt) = open(path);
    let request = |url: &str| {
        let req = http::Request::builder()
            .uri(format!("mitty://localhost/{}/{url}", rt.project_key))
            .body(Vec::new())
            .unwrap();
        serve_media(&state, req)
    };
    let url = format!("video/{key}?size=8");
    assert!(rt.full_scan(true).unwrap().is_empty());
    assert_eq!(request(&url).body(), b"original");
    assert_eq!(request(&format!("proxy/{key}.mp4")).status(), 404);
    let ready = rt.db.get_asset(&asset.id).unwrap().unwrap();
    assert_eq!(ready.status, AssetStatus::Ready);
    assert!(serde_json::to_value(&ready)
        .unwrap()
        .get("proxyFile")
        .is_none());
    std::fs::remove_file(proxy).unwrap();
    assert!(rt.full_scan(true).unwrap().is_empty());

    // Replace a clip with one of a different size but the same mtime.
    std::fs::write(&source, b"replacement").unwrap();
    File::options()
        .write(true)
        .open(&source)
        .unwrap()
        .set_modified(mtime)
        .unwrap();
    assert_eq!(request(&url).status(), 404);
    rt.full_scan(false).unwrap();
    assert_eq!(request(&url).status(), 404);
    assert_eq!(
        request(&format!("video/{key}?size=11")).body(),
        b"replacement"
    );
    assert!(rt
        .db
        .update_ready(&ready, &Default::default(), None, None, None)
        .unwrap()
        .is_none());
    assert!(rt.db.update_error(&ready, "stale").unwrap().is_none());
    let current = rt.db.get_asset(&asset.id).unwrap().unwrap();
    assert_eq!(current.status, AssetStatus::Pending);
    assert!(current.width.is_none() && current.height.is_none());
    assert!(current.duration_ms.is_none() && current.fps.is_none());
    assert!(current.waveform.is_none() && current.thumb_file.is_none());
}

#[tokio::test]
async fn end_to_end_pipeline_and_jcut_export() {
    let root = tempfile::tempdir().unwrap();
    let tmp = root.path().to_owned();
    std::fs::create_dir_all(tmp.join("assets/characters/walter")).unwrap();
    std::fs::create_dir_all(tmp.join("assets/environments/iceland")).unwrap();
    std::fs::create_dir_all(tmp.join("acts/act-01")).unwrap();
    manifest::ensure_project_dirs(&tmp).unwrap();

    // Generate 2 real short MP4 clips with audio + 1 WAV character voice + 1 PNG still
    let shot1 = tmp.join("acts/act-01/shot_01.mp4");
    let shot2 = tmp.join("acts/act-01/shot_02.mp4");
    let voice = tmp.join("assets/characters/walter/voice_01.wav");
    let still = tmp.join("assets/characters/walter/portrait.png");

    for (out, freq) in [(&shot1, 440), (&shot2, 660)] {
        let st = Command::new("ffmpeg")
            .args([
                "-y",
                "-loglevel",
                "error",
                "-f",
                "lavfi",
                "-i",
                "testsrc2=size=1280x720:rate=24:duration=1.5",
                "-f",
                "lavfi",
                "-i",
                &format!("sine=frequency={freq}:duration=1.5"),
                "-c:v",
                "libx264",
                "-preset",
                "ultrafast",
                "-pix_fmt",
                "yuv420p",
                "-c:a",
                "aac",
                "-shortest",
            ])
            .arg(out)
            .status()
            .await
            .unwrap();
        assert!(st.success(), "failed generating test mp4");
    }

    let st_v = Command::new("ffmpeg")
        .args([
            "-y",
            "-loglevel",
            "error",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=520:duration=1.2",
        ])
        .arg(&voice)
        .status()
        .await
        .unwrap();
    assert!(st_v.success());

    let st_i = Command::new("ffmpeg")
        .args([
            "-y",
            "-loglevel",
            "error",
            "-f",
            "lavfi",
            "-i",
            "color=c=0xd94e28:s=320x180:d=0.1",
            "-frames:v",
            "1",
        ])
        .arg(&still)
        .status()
        .await
        .unwrap();
    assert!(st_i.success());

    // 1. Structure discovery (implicit episode with a legacy location)
    let rels = vec![
        "acts/act-01/shot_01.mp4".to_string(),
        "acts/act-01/shot_02.mp4".to_string(),
        "assets/characters/walter/voice_01.wav".to_string(),
        "assets/characters/walter/portrait.png".to_string(),
    ];
    let structure = manifest::discover_structure(&tmp, &rels);
    assert_eq!(structure.characters, vec!["walter"]);
    assert_eq!(structure.locations, vec!["iceland"]);
    assert_eq!(structure.episodes.len(), 1);
    assert!(structure.episodes[0].implicit_root);
    assert_eq!(structure.episodes[0].acts, vec!["act-01"]);

    // 2. Index actual imports using the plain-text board and default worker.
    let mut board = BoardManifest::default();
    board.assets.insert(
        "acts/act-01/shot_01.mp4".to_string(),
        AssetEditorial {
            extra: Default::default(),
            x: 120.0,
            y: 80.0,
            picked: true,
            reference_rejected: false,
            tags: Default::default(),
            note: "Hero shot".to_string(),
            pool: None,
        },
    );
    manifest::save_manifest(&tmp, &board).unwrap();

    let original = std::fs::read(&shot1).unwrap();
    let (state, rt) = open(&tmp);
    for job in rt.full_scan(true).unwrap() {
        job.await.unwrap();
    }
    assert_eq!(rt.stats().ready, 4);
    assert!(rt.full_scan(true).unwrap().is_empty());
    assert!(!tmp.join(".mitty/cache/proxies").exists());
    let picked = rt.db.list_assets(None, true).unwrap();
    assert_eq!(picked.len(), 1);
    let video = &picked[0];
    assert_eq!(video.note, "Hero shot");
    assert_eq!((video.width, video.height), (Some(1280), Some(720)));
    assert_eq!(video.fps, Some(24.0));
    assert!(video.duration_ms.unwrap() >= 1500);
    assert!(manifest::thumbs_dir(&tmp)
        .join(video.thumb_file.as_ref().unwrap())
        .is_file());
    assert!(video.audio_file.is_none());
    let waveform = media::extract_waveform(&shot1, 48, &std::sync::atomic::AtomicBool::new(false))
        .await
        .unwrap();
    assert_eq!(video.waveform.as_ref(), Some(&waveform));
    let voice = rt.db.get_by_rel_path(&rels[2]).unwrap().unwrap();
    assert!(manifest::audio_cache_dir(&tmp)
        .join(voice.audio_file.unwrap())
        .is_file());
    assert_eq!(voice.waveform.unwrap().len(), 48);

    // 3. Reassemble the original byte-for-byte from the actual playback URL.
    let mut offset = 0;
    while offset < original.len() {
        let request = http::Request::builder()
            .uri(format!(
                "mitty://localhost/{}/video/{}_{}?size={}",
                rt.project_key, video.id, video.mtime_ms, video.size_bytes
            ))
            .header("Range", format!("bytes={offset}-"))
            .body(Vec::new())
            .unwrap();
        let response = serve_media(&state, request);
        assert_eq!(response.status(), 206);
        let end = (offset + MAX_CHUNK as usize).min(original.len());
        assert!(response.body() == &original[offset..end]);
        offset = end;
    }

    // 4. Cut timeline YAML + J-cut ffmpeg export (shot_02 audio starts 0.4s before shot_02 video)
    let cut = CutTimeline {
        extra: Default::default(),
        version: 1,
        subtitles: None,
        clips: vec![
            ClipData {
                composition: Default::default(),
                extra: Default::default(),
                id: "v1".into(),
                fade_in_sec: 0.,
                fade_out_sec: 0.,
                volume_db: 0.,
                muted: false,
                to_end: false,
                track: "v1".into(),
                link_id: Some("l1".into()),
                asset_id: "a".into(),
                asset_rel_path: "acts/act-01/shot_01.mp4".into(),
                start_sec: 0.0,
                in_sec: 0.0,
                duration_sec: 1.2,
            }
            .into(),
            ClipData {
                composition: Default::default(),
                extra: Default::default(),
                id: "v2".into(),
                fade_in_sec: 0.,
                fade_out_sec: 0.,
                volume_db: 0.,
                muted: false,
                to_end: false,
                track: "v1".into(),
                link_id: Some("l2".into()),
                asset_id: "b".into(),
                asset_rel_path: "acts/act-01/shot_02.mp4".into(),
                start_sec: 1.2,
                in_sec: 0.2,
                duration_sec: 1.0,
            }
            .into(),
            ClipData {
                composition: Default::default(),
                extra: Default::default(),
                id: "a1".into(),
                fade_in_sec: 0.,
                fade_out_sec: 0.,
                volume_db: 0.,
                muted: false,
                to_end: false,
                track: "a1".into(),
                link_id: Some("l1".into()),
                asset_id: "a".into(),
                asset_rel_path: "acts/act-01/shot_01.mp4".into(),
                start_sec: 0.0,
                in_sec: 0.0,
                duration_sec: 1.2,
            }
            .into(),
            ClipData {
                composition: Default::default(),
                extra: Default::default(),
                id: "a2".into(),
                fade_in_sec: 0.,
                fade_out_sec: 0.,
                volume_db: 0.,
                muted: false,
                to_end: false,
                track: "a2".into(),
                link_id: None,
                asset_id: "v".into(),
                asset_rel_path: "assets/characters/walter/voice_01.wav".into(),
                start_sec: 0.8, // J-cut: enters 0.4s before v2
                in_sec: 0.0,
                duration_sec: 1.0,
            }
            .into(),
        ],
    };
    manifest::save_cut(&tmp, "ep-01", true, &cut).unwrap();
    let loaded_cut = manifest::read_cut(&tmp, "ep-01", true).unwrap();
    assert_eq!(loaded_cut.clips.len(), 4);

    let exported = tmp.join("master_jcut.mp4");
    media::export_cut_ffmpeg(&tmp, &loaded_cut, &exported, None)
        .await
        .unwrap();
    let exp_probe = media::probe_media(&exported).await.unwrap();
    assert_eq!(exp_probe.width, Some(1920));
    assert!(exp_probe.has_audio);
    assert!(exp_probe.duration_ms.unwrap_or(0) >= 1800);
}
