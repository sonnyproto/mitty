mod db;
mod manifest;
mod media;
mod memory;
mod models;
mod pty;
mod watcher;
mod worker;

use crate::memory::current_process_rss_mb;
use crate::models::{Asset, CutTimeline, PipelineStats, ProjectSnapshot, ProjectStructure};
use crate::pty::PtySession;
use crate::worker::ProjectRuntime;
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Manager, State};

#[derive(Default)]
struct AppState {
    runtime: Mutex<Option<Arc<ProjectRuntime>>>,
    pty: Mutex<Option<Arc<PtySession>>>,
}

impl AppState {
    fn current_runtime(&self) -> Option<Arc<ProjectRuntime>> {
        self.runtime.lock().ok().and_then(|g| g.clone())
    }
}

fn serve_cached_media(
    runtime: Option<Arc<ProjectRuntime>>,
    request: http::Request<Vec<u8>>,
) -> http::Response<Vec<u8>> {
    let not_found = || {
        http::Response::builder()
            .status(404)
            .header("Content-Type", "text/plain")
            .header("Access-Control-Allow-Origin", "*")
            .body(b"Not Found".to_vec())
            .unwrap()
    };

    if request.method() == http::Method::OPTIONS {
        return http::Response::builder()
            .status(204)
            .header("Access-Control-Allow-Origin", "*")
            .header("Access-Control-Allow-Headers", "Range")
            .body(Vec::new())
            .unwrap();
    }

    let Some(rt) = runtime else {
        return not_found();
    };

    // URL shape: mitty://localhost/(thumb|proxy|audio)/<filename>
    let path_str = request.uri().path().trim_start_matches('/');
    let mut parts = path_str.split('/');
    let Some(bucket) = parts.next() else {
        return not_found();
    };
    let Some(filename) = parts.next() else {
        return not_found();
    };
    if parts.next().is_some()
        || filename.is_empty()
        || filename.contains("..")
        || filename.contains('/')
        || filename.contains('\\')
    {
        return not_found();
    }

    let (file_path, content_type) = match bucket {
        "thumb" => (manifest::thumbs_dir(&rt.root).join(filename), "image/jpeg"),
        "proxy" => (manifest::proxies_dir(&rt.root).join(filename), "video/mp4"),
        "audio" => (
            manifest::audio_cache_dir(&rt.root).join(filename),
            "audio/mp4",
        ),
        _ => return not_found(),
    };

    let Ok(mut file) = File::open(&file_path) else {
        return not_found();
    };
    let Ok(meta) = file.metadata() else {
        return not_found();
    };
    let total_len = meta.len();

    if let Some(range_val) = request
        .headers()
        .get("range")
        .and_then(|v| v.to_str().ok())
    {
        if let Some(spec) = range_val.strip_prefix("bytes=") {
            let first_range = spec.split(',').next().unwrap_or("");
            if let Some((start_s, end_s)) = first_range.split_once('-') {
                let start: u64 = start_s.parse().unwrap_or(0);
                let requested_end: u64 = if end_s.is_empty() {
                    total_len.saturating_sub(1)
                } else {
                    end_s.parse().unwrap_or(total_len.saturating_sub(1))
                };
                if start < total_len {
                    let max_chunk = 2 * 1024 * 1024u64;
                    let end = requested_end
                        .min(total_len.saturating_sub(1))
                        .min(start.saturating_add(max_chunk - 1));
                    let chunk_len = (end - start + 1) as usize;
                    let mut buf = vec![0u8; chunk_len];
                    if file.seek(SeekFrom::Start(start)).is_ok()
                        && file.read_exact(&mut buf).is_ok()
                    {
                        return http::Response::builder()
                            .status(206)
                            .header("Content-Type", content_type)
                            .header("Accept-Ranges", "bytes")
                            .header("Content-Range", format!("bytes {start}-{end}/{total_len}"))
                            .header("Content-Length", chunk_len.to_string())
                            .header("Access-Control-Allow-Origin", "*")
                            .header("Cache-Control", "public, max-age=31536000, immutable")
                            .body(buf)
                            .unwrap();
                    }
                }
            }
        }
    }

    let mut buf = Vec::with_capacity(total_len as usize);
    if file.read_to_end(&mut buf).is_err() {
        return not_found();
    }

    http::Response::builder()
        .status(200)
        .header("Content-Type", content_type)
        .header("Accept-Ranges", "bytes")
        .header("Content-Length", buf.len().to_string())
        .header("Access-Control-Allow-Origin", "*")
        .header("Cache-Control", "public, max-age=31536000, immutable")
        .body(buf)
        .unwrap()
}

#[tauri::command]
fn get_default_location() -> String {
    #[cfg(windows)]
    {
        if let Ok(profile) = std::env::var("USERPROFILE") {
            let videos = PathBuf::from(&profile).join("Videos");
            if videos.is_dir() {
                return videos.to_string_lossy().to_string();
            }
            return profile;
        }
    }
    #[cfg(not(windows))]
    {
        if let Ok(home) = std::env::var("HOME") {
            let movies = PathBuf::from(&home).join("Movies");
            if movies.is_dir() {
                return movies.to_string_lossy().to_string();
            }
            return home;
        }
    }
    std::env::current_dir()
        .map(|p| p.to_string_lossy().to_string())
        .unwrap_or_default()
}

#[tauri::command]
fn create_new_project(
    path: String,
    state: State<'_, AppState>,
    app: AppHandle,
) -> Result<ProjectSnapshot, String> {
    let root = PathBuf::from(&path);
    let act01 = root
        .join("episodes")
        .join("ep-01")
        .join("acts")
        .join("act-01");
    std::fs::create_dir_all(root.join("assets").join("characters"))
        .map_err(|e| format!("failed to create project dirs: {e}"))?;
    std::fs::create_dir_all(root.join("assets").join("environments"))
        .map_err(|e| format!("failed to create project dirs: {e}"))?;
    std::fs::create_dir_all(act01.join("generations"))
        .map_err(|e| format!("failed to create project dirs: {e}"))?;
    let draft = act01.join("draft.md");
    if !draft.exists() {
        let _ = std::fs::write(&draft, "");
    }
    open_project(path, state, app)
}

#[tauri::command]
fn close_project(state: State<'_, AppState>) {
    if let Ok(mut guard) = state.pty.lock() {
        if let Some(prev) = guard.take() {
            prev.kill();
        }
    }
    if let Ok(mut guard) = state.runtime.lock() {
        if let Some(prev) = guard.take() {
            prev.shutdown();
        }
    }
}

#[tauri::command]
fn open_project(
    path: String,
    state: State<'_, AppState>,
    app: AppHandle,
) -> Result<ProjectSnapshot, String> {
    let root = PathBuf::from(&path);
    if !root.is_dir() {
        return Err(format!("directory does not exist: {path}"));
    }

    if let Ok(mut guard) = state.runtime.lock() {
        if let Some(prev) = guard.take() {
            prev.shutdown();
        }
    }

    let rt = ProjectRuntime::start(root, app)?;
    let snapshot = rt.snapshot()?;
    if let Ok(mut guard) = state.runtime.lock() {
        *guard = Some(rt);
    }
    Ok(snapshot)
}

#[tauri::command]
fn update_asset_position(
    id: String,
    x: f64,
    y: f64,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let Some(rt) = state.current_runtime() else {
        return Err("no active project".to_string());
    };
    rt.update_position(&id, x, y)
}

#[tauri::command]
fn toggle_asset_pick(
    id: String,
    picked: bool,
    state: State<'_, AppState>,
) -> Result<Asset, String> {
    let Some(rt) = state.current_runtime() else {
        return Err("no active project".to_string());
    };
    rt.update_editorial(&id, Some(picked), None)
}

#[tauri::command]
fn rebuild_index(
    state: State<'_, AppState>,
    app: AppHandle,
) -> Result<ProjectSnapshot, String> {
    let root = {
        let mut guard = state.runtime.lock().map_err(|e| e.to_string())?;
        let Some(prev) = guard.take() else {
            return Err("no active project".to_string());
        };
        prev.shutdown();
        prev.root.clone()
    };

    let db_path = manifest::index_db_path(&root);
    let _ = std::fs::remove_file(&db_path);
    let _ = std::fs::remove_file(db_path.with_extension("db-wal"));
    let _ = std::fs::remove_file(db_path.with_extension("db-shm"));

    let rt = ProjectRuntime::start(root, app)?;
    let snapshot = rt.snapshot()?;
    if let Ok(mut guard) = state.runtime.lock() {
        *guard = Some(rt);
    }
    Ok(snapshot)
}

#[tauri::command]
fn get_stats(state: State<'_, AppState>) -> PipelineStats {
    if let Some(rt) = state.current_runtime() {
        rt.stats()
    } else {
        PipelineStats {
            total: 0,
            ready: 0,
            thumb_ready: 0,
            pending: 0,
            errored: 0,
            rss_mb: current_process_rss_mb(),
            project_root: None,
            watching: false,
        }
    }
}

#[tauri::command]
fn get_cut(
    episode_id: String,
    implicit_root: bool,
    state: State<'_, AppState>,
) -> Result<CutTimeline, String> {
    let Some(rt) = state.current_runtime() else {
        return Ok(CutTimeline::default());
    };
    Ok(manifest::load_cut(&rt.root, &episode_id, implicit_root))
}

#[tauri::command]
fn save_cut(
    episode_id: String,
    implicit_root: bool,
    cut: CutTimeline,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let Some(rt) = state.current_runtime() else {
        return Err("no active project".to_string());
    };
    manifest::save_cut(&rt.root, &episode_id, implicit_root, &cut)
}

#[tauri::command]
async fn export_cut(
    episode_id: String,
    implicit_root: bool,
    output_path: String,
    state: State<'_, AppState>,
) -> Result<String, String> {
    let Some(rt) = state.current_runtime() else {
        return Err("no active project".to_string());
    };
    let cut = manifest::load_cut(&rt.root, &episode_id, implicit_root);
    let out = PathBuf::from(&output_path);
    media::export_cut_ffmpeg(&rt.root, &cut, &out).await?;
    Ok(output_path)
}

#[tauri::command]
fn get_act_draft(
    episode_id: String,
    implicit_root: bool,
    act: String,
    state: State<'_, AppState>,
) -> Result<String, String> {
    let Some(rt) = state.current_runtime() else {
        return Ok(String::new());
    };
    Ok(manifest::load_act_draft(&rt.root, &episode_id, implicit_root, &act))
}

#[tauri::command]
fn save_act_draft(
    episode_id: String,
    implicit_root: bool,
    act: String,
    content: String,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let Some(rt) = state.current_runtime() else {
        return Err("no active project".to_string());
    };
    manifest::save_act_draft(&rt.root, &episode_id, implicit_root, &act, &content)
}

#[tauri::command]
fn save_asset_srt(
    id: String,
    srt_content: String,
    state: State<'_, AppState>,
) -> Result<Asset, String> {
    let Some(rt) = state.current_runtime() else {
        return Err("no active project".to_string());
    };
    rt.save_asset_srt(&id, &srt_content)
}

#[tauri::command]
fn archive_asset_to_act(
    id: String,
    episode_id: String,
    implicit_root: bool,
    act: String,
    state: State<'_, AppState>,
    app: AppHandle,
) -> Result<ProjectSnapshot, String> {
    let Some(rt) = state.current_runtime() else {
        return Err("no active project".to_string());
    };
    rt.archive_to_act(&id, &episode_id, implicit_root, &act, &app)
}

#[tauri::command]
fn import_media_files(
    target_rel_dir: String,
    source_paths: Vec<String>,
    state: State<'_, AppState>,
) -> Result<usize, String> {
    let Some(rt) = state.current_runtime() else {
        return Err("no active project".to_string());
    };
    let clean_rel = target_rel_dir.trim_matches('/');
    if clean_rel.contains("..") {
        return Err("invalid target directory".to_string());
    }
    let dst_dir = if clean_rel.is_empty() {
        rt.root.clone()
    } else {
        rt.root.join(clean_rel)
    };
    std::fs::create_dir_all(&dst_dir)
        .map_err(|e| format!("failed to create target dir: {e}"))?;

    let mut imported = 0usize;
    let is_character_root = clean_rel.starts_with("assets/characters/")
        && clean_rel.split('/').count() == 3;

    for src_str in source_paths {
        let src = PathBuf::from(&src_str);
        let Some(kind) = media::classify_media(&src) else {
            continue;
        };
        let target_folder = if is_character_root {
            if kind == crate::models::MediaKind::Audio {
                dst_dir.join("voices")
            } else {
                dst_dir.join("visuals")
            }
        } else {
            dst_dir.clone()
        };
        std::fs::create_dir_all(&target_folder)
            .map_err(|e| format!("failed to create subdir: {e}"))?;

        let Some(fname) = src.file_name().map(|n| n.to_string_lossy().to_string()) else {
            continue;
        };
        let mut dst = target_folder.join(&fname);
        if dst == src {
            continue;
        }
        if dst.exists() {
            let stem = src
                .file_stem()
                .map(|s| s.to_string_lossy().to_string())
                .unwrap_or_else(|| "ref".to_string());
            let ext = src
                .extension()
                .map(|e| format!(".{}", e.to_string_lossy()))
                .unwrap_or_default();
            let mut idx = 2usize;
            while dst.exists() {
                dst = target_folder.join(format!("{stem}_{idx}{ext}"));
                idx += 1;
            }
        }
        std::fs::copy(&src, &dst)
            .map_err(|e| format!("failed to copy {}: {e}", fname))?;
        imported += 1;
    }
    Ok(imported)
}

fn sanitize_folder_name(raw: &str) -> Result<String, String> {
    let cleaned: String = raw
        .trim()
        .chars()
        .filter(|c| !matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|'))
        .collect();
    let cleaned = cleaned.trim().trim_start_matches('.').trim().to_string();
    if cleaned.is_empty() || cleaned == "." || cleaned == ".." {
        return Err("invalid folder name".to_string());
    }
    Ok(cleaned)
}

#[tauri::command]
fn create_bucket(
    kind: String,
    name: String,
    episode_id: Option<String>,
    implicit_root: Option<bool>,
    state: State<'_, AppState>,
) -> Result<ProjectStructure, String> {
    let Some(rt) = state.current_runtime() else {
        return Err("no active project".to_string());
    };
    let folder = sanitize_folder_name(&name)?;

    let target = match kind.as_str() {
        "character" => rt.root.join("assets").join("characters").join(&folder),
        "environment" => rt.root.join("assets").join("environments").join(&folder),
        "act" => {
            if implicit_root.unwrap_or(false) {
                rt.root.join("acts").join(&folder).join("generations")
            } else {
                let ep = episode_id.unwrap_or_else(|| "ep-01".to_string());
                rt.root
                    .join("episodes")
                    .join(ep)
                    .join("acts")
                    .join(&folder)
                    .join("generations")
            }
        }
        "episode" => {
            let ep_dir = rt.root.join("episodes");
            if !ep_dir.exists() && rt.root.join("acts").exists() {
                std::fs::create_dir_all(ep_dir.join("ep-01"))
                    .map_err(|e| format!("failed to migrate ep-01: {e}"))?;
                let _ = std::fs::rename(rt.root.join("acts"), ep_dir.join("ep-01").join("acts"));
            }
            ep_dir
                .join(&folder)
                .join("acts")
                .join("act-01")
                .join("generations")
        }
        _ => return Err(format!("unknown bucket kind: {kind}")),
    };

    std::fs::create_dir_all(&target).map_err(|e| format!("failed to create folder: {e}"))?;
    rt.structure()
}

#[tauri::command]
fn rename_bucket(
    kind: String,
    old_name: String,
    new_name: String,
    episode_id: Option<String>,
    implicit_root: Option<bool>,
    state: State<'_, AppState>,
    app: AppHandle,
) -> Result<ProjectSnapshot, String> {
    let Some(rt) = state.current_runtime() else {
        return Err("no active project".to_string());
    };
    let clean_new = sanitize_folder_name(&new_name)?;
    let (old_rel, new_rel) = match kind.as_str() {
        "character" => (
            format!("assets/characters/{old_name}"),
            format!("assets/characters/{clean_new}"),
        ),
        "environment" => {
            let old_env = rt.root.join("assets/environments").join(&old_name);
            let base = if old_env.is_dir() {
                "assets/environments"
            } else {
                "assets/scenes"
            };
            (format!("{base}/{old_name}"), format!("{base}/{clean_new}"))
        }
        "act" => {
            if implicit_root.unwrap_or(false) {
                (format!("acts/{old_name}"), format!("acts/{clean_new}"))
            } else {
                let ep = episode_id.unwrap_or_else(|| "ep-01".to_string());
                (
                    format!("episodes/{ep}/acts/{old_name}"),
                    format!("episodes/{ep}/acts/{clean_new}"),
                )
            }
        }
        "episode" => (
            format!("episodes/{old_name}"),
            format!("episodes/{clean_new}"),
        ),
        _ => return Err(format!("unknown bucket kind: {kind}")),
    };
    rt.rename_folder_prefix(&old_rel, &new_rel, &app)
}

#[tauri::command]
fn pty_spawn(
    cols: u16,
    rows: u16,
    state: State<'_, AppState>,
    app: AppHandle,
) -> Result<(), String> {
    let Some(rt) = state.current_runtime() else {
        return Err("open a project folder first".to_string());
    };
    if let Ok(mut guard) = state.pty.lock() {
        if let Some(prev) = guard.take() {
            prev.kill();
        }
        let session = PtySession::spawn(rt.root.clone(), cols, rows, app)?;
        *guard = Some(session);
    }
    Ok(())
}

#[tauri::command]
fn pty_write(data: String, state: State<'_, AppState>) -> Result<(), String> {
    let session = state.pty.lock().ok().and_then(|g| g.clone());
    let Some(pty) = session else {
        return Ok(());
    };
    pty.write(&data)
}

#[tauri::command]
fn pty_resize(cols: u16, rows: u16, state: State<'_, AppState>) -> Result<(), String> {
    let session = state.pty.lock().ok().and_then(|g| g.clone());
    let Some(pty) = session else {
        return Ok(());
    };
    pty.resize(cols, rows)
}

#[tauri::command]
fn pty_kill(state: State<'_, AppState>) {
    if let Ok(mut guard) = state.pty.lock() {
        if let Some(prev) = guard.take() {
            prev.kill();
        }
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(AppState::default())
        .register_uri_scheme_protocol("mitty", |ctx, request| {
            let state = ctx.app_handle().state::<AppState>();
            serve_cached_media(state.current_runtime(), request)
        })
        .invoke_handler(tauri::generate_handler![
            get_default_location,
            create_new_project,
            open_project,
            close_project,
            update_asset_position,
            toggle_asset_pick,
            rebuild_index,
            get_stats,
            get_cut,
            save_cut,
            export_cut,
            get_act_draft,
            save_act_draft,
            save_asset_srt,
            archive_asset_to_act,
            import_media_files,
            create_bucket,
            rename_bucket,
            pty_spawn,
            pty_write,
            pty_resize,
            pty_kill,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Mitty");
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::IndexDb;
    use crate::models::{Asset, AssetEditorial, AssetStatus, BoardManifest, MediaKind, TimelineClip};
    use tokio::process::Command;

    #[tokio::test]
    async fn end_to_end_pipeline_and_jcut_export() {
        let tmp = std::env::temp_dir().join(format!("mitty_e2e_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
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
                    "-y", "-loglevel", "error",
                    "-f", "lavfi", "-i", "testsrc2=size=640x360:rate=24:duration=1.5",
                    "-f", "lavfi", "-i", &format!("sine=frequency={freq}:duration=1.5"),
                    "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
                    "-c:a", "aac", "-shortest",
                ])
                .arg(out)
                .status()
                .await
                .unwrap();
            assert!(st.success(), "failed generating test mp4");
        }

        let st_v = Command::new("ffmpeg")
            .args([
                "-y", "-loglevel", "error",
                "-f", "lavfi", "-i", "sine=frequency=520:duration=1.2",
            ])
            .arg(&voice)
            .status()
            .await
            .unwrap();
        assert!(st_v.success());

        let st_i = Command::new("ffmpeg")
            .args([
                "-y", "-loglevel", "error",
                "-f", "lavfi", "-i", "color=c=0xd94e28:s=320x180:d=0.1",
                "-frames:v", "1",
            ])
            .arg(&still)
            .status()
            .await
            .unwrap();
        assert!(st_i.success());

        // 1. Structure discovery (single implicit episode + characters + environments + acts)
        let rels = vec![
            "acts/act-01/shot_01.mp4".to_string(),
            "acts/act-01/shot_02.mp4".to_string(),
            "assets/characters/walter/voice_01.wav".to_string(),
            "assets/characters/walter/portrait.png".to_string(),
        ];
        let structure = manifest::discover_structure(&tmp, &rels);
        assert_eq!(structure.characters, vec!["walter"]);
        assert_eq!(structure.environments, vec!["iceland"]);
        assert_eq!(structure.episodes.len(), 1);
        assert!(structure.episodes[0].implicit_root);
        assert_eq!(structure.episodes[0].acts, vec!["act-01"]);

        // 2. Media probe + thumbnail + 540p proxy + audio proxy + waveform
        let p1 = media::probe_media(&shot1).await.unwrap();
        assert_eq!(p1.width, Some(640));
        assert!(p1.has_audio);

        let thumb1 = manifest::thumbs_dir(&tmp).join("s1.jpg");
        let proxy1 = manifest::proxies_dir(&tmp).join("s1.mp4");
        let audio_p = manifest::audio_cache_dir(&tmp).join("v1.m4a");
        media::generate_thumbnail(&shot1, &thumb1, MediaKind::Video, p1.duration_ms)
            .await
            .unwrap();
        media::generate_proxy(&shot1, &proxy1).await.unwrap();
        media::generate_audio_proxy(&voice, &audio_p).await.unwrap();
        let wf = media::extract_waveform(&voice, 48).await.unwrap();
        assert!(std::fs::metadata(&thumb1).unwrap().len() > 0);
        assert!(std::fs::metadata(&proxy1).unwrap().len() > 0);
        assert!(std::fs::metadata(&audio_p).unwrap().len() > 0);
        assert_eq!(wf.len(), 48);

        // 3. Plain-text board.yaml + rebuildable SQLite index
        let mut board = BoardManifest::default();
        board.assets.insert(
            "acts/act-01/shot_01.mp4".to_string(),
            AssetEditorial {
                x: 120.0,
                y: 80.0,
                picked: true,
                note: "Hero shot".to_string(),
            },
        );
        manifest::save_manifest(&tmp, &board).unwrap();

        let db = IndexDb::open(&manifest::index_db_path(&tmp)).unwrap();
        db.upsert_discovered(&Asset {
            id: models::asset_id_for_rel_path("acts/act-01/shot_01.mp4"),
            rel_path: "acts/act-01/shot_01.mp4".to_string(),
            name: "shot_01.mp4".to_string(),
            media_kind: MediaKind::Video,
            status: AssetStatus::Ready,
            width: Some(640),
            height: Some(360),
            duration_ms: Some(1500),
            fps: Some(24.0),
            size_bytes: 1000,
            mtime_ms: 1,
            thumb_file: Some("s1.jpg".to_string()),
            proxy_file: Some("s1.mp4".to_string()),
            audio_file: None,
            waveform: Some(wf),
            canvas_x: 120.0,
            canvas_y: 80.0,
            picked: true,
            note: "Hero shot".to_string(),
            srt_text: None,
            error: None,
        })
        .unwrap();
        assert_eq!(db.list_assets(None, true).unwrap().len(), 1);

        // 4. Cut timeline YAML + J-cut ffmpeg export (shot_02 audio starts 0.4s before shot_02 video)
        let cut = CutTimeline {
            version: 1,
            clips: vec![
                TimelineClip {
                    id: "v1".into(),
                    track: "v1".into(),
                    link_id: Some("l1".into()),
                    asset_id: "a".into(),
                    asset_rel_path: "acts/act-01/shot_01.mp4".into(),
                    start_sec: 0.0,
                    in_sec: 0.0,
                    duration_sec: 1.2,
                },
                TimelineClip {
                    id: "v2".into(),
                    track: "v1".into(),
                    link_id: Some("l2".into()),
                    asset_id: "b".into(),
                    asset_rel_path: "acts/act-01/shot_02.mp4".into(),
                    start_sec: 1.2,
                    in_sec: 0.2,
                    duration_sec: 1.0,
                },
                TimelineClip {
                    id: "a1".into(),
                    track: "a1".into(),
                    link_id: Some("l1".into()),
                    asset_id: "a".into(),
                    asset_rel_path: "acts/act-01/shot_01.mp4".into(),
                    start_sec: 0.0,
                    in_sec: 0.0,
                    duration_sec: 1.2,
                },
                TimelineClip {
                    id: "a2".into(),
                    track: "a2".into(),
                    link_id: None,
                    asset_id: "v".into(),
                    asset_rel_path: "assets/characters/walter/voice_01.wav".into(),
                    start_sec: 0.8, // J-cut: enters 0.4s before v2
                    in_sec: 0.0,
                    duration_sec: 1.0,
                },
            ],
        };
        manifest::save_cut(&tmp, "ep-01", true, &cut).unwrap();
        let loaded_cut = manifest::load_cut(&tmp, "ep-01", true);
        assert_eq!(loaded_cut.clips.len(), 4);

        let exported = tmp.join("master_jcut.mp4");
        media::export_cut_ffmpeg(&tmp, &loaded_cut, &exported)
            .await
            .unwrap();
        let exp_probe = media::probe_media(&exported).await.unwrap();
        assert_eq!(exp_probe.width, Some(1920));
        assert!(exp_probe.has_audio);
        assert!(exp_probe.duration_ms.unwrap_or(0) >= 1800);

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
