mod bridge;
mod cli;
mod cut_history;
mod descriptions;
mod edit;
mod layers;
mod location_tags;
mod notes;
mod profiles;
mod project;
pub use cli::run_cli;
mod db;
mod manifest;
mod media;
mod memory;
mod models;
#[cfg(any(target_os = "macos", test))]
mod native_playback;
mod pty;
mod sequence;
mod subtitles;
mod trash;
mod watcher;
mod worker;

use crate::cut_history::{CutState, Direction};
use crate::memory::current_process_rss_mb;
use crate::models::{Asset, CutTimeline, PipelineStats, ProjectSnapshot, ProjectStructure};
use crate::pty::PtySession;
use crate::worker::ProjectRuntime;
use std::collections::HashMap;
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Manager, State};

#[derive(Default)]
struct AppState {
    runtime: Mutex<Option<Arc<ProjectRuntime>>>,
    shells: Mutex<HashMap<String, Arc<PtySession>>>,
}

impl AppState {
    fn shell(&self, id: &str) -> Result<Arc<PtySession>, String> {
        self.shells
            .lock()
            .map_err(|e| e.to_string())?
            .get(id)
            .cloned()
            .ok_or_else(|| "terminal is not running".into())
    }

    fn close_shells(&self) {
        // Terminate outside the registry lock. Closing a shell can wait for a child.
        let sessions = self
            .shells
            .lock()
            .map(|mut shells| std::mem::take(&mut *shells));
        drop(sessions);
    }

    fn current_runtime(&self) -> Option<Arc<ProjectRuntime>> {
        self.runtime.lock().ok().and_then(|g| g.clone())
    }
}

// Serve only the indexed original from this project. The view supplies
// an ID and revision, never a path.
fn video_source(rt: &ProjectRuntime, key: &str) -> Option<(PathBuf, &'static str, Asset)> {
    let (id, revision) = key.split_once('_')?;
    let asset = rt.db.get_asset(id).ok()??;
    if asset.media_kind != models::MediaKind::Video
        || asset.mtime_ms.to_string() != revision
        || media::should_ignore_path(asset.rel_path.as_ref())
    {
        return None;
    }
    let source = project::inside(&rt.root, &asset.rel_path).ok()?;
    let mime = match source.extension()?.to_str()?.to_ascii_lowercase().as_str() {
        "mp4" | "m4v" => "video/mp4",
        "mov" => "video/quicktime",
        "webm" => "video/webm",
        "mkv" => "video/x-matroska",
        "avi" => "video/x-msvideo",
        _ => return None,
    };
    Some((source, mime, asset))
}

const MAX_CHUNK: u64 = 2 * 1024 * 1024;

fn media_range(range: &str, total: u64) -> Option<(u64, u64)> {
    let (from, to) = range
        .strip_prefix("bytes=")?
        .split(',')
        .next()?
        .split_once('-')?;
    let last = total.checked_sub(1)?;
    if from.is_empty() {
        let len = to.parse::<u64>().ok()?.min(MAX_CHUNK);
        return (len > 0).then_some((total.saturating_sub(len), last));
    }
    let start = from.parse::<u64>().ok()?;
    let end = if to.is_empty() {
        last
    } else {
        to.parse::<u64>().ok()?.min(last)
    };
    (start <= end).then_some((start, end.min(start.saturating_add(MAX_CHUNK - 1))))
}

fn serve_media(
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

    // URL shape: mitty://localhost/(thumb|audio|video)/<cache filename or video key>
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

    let (file_path, content_type, video) = match bucket {
        "video" => match video_source(&rt, filename) {
            Some((path, mime, asset)) => (path, mime, Some(asset)),
            None => return not_found(),
        },
        "thumb" if filename.ends_with("_layer.png") => (
            manifest::thumbs_dir(&rt.root).join(filename),
            "image/png",
            None,
        ),
        "thumb" => (
            manifest::thumbs_dir(&rt.root).join(filename),
            "image/jpeg",
            None,
        ),
        "audio" => (
            manifest::audio_cache_dir(&rt.root).join(filename),
            "audio/mp4",
            None,
        ),
        _ => return not_found(),
    };

    if file_path.is_symlink() || !file_path.is_file() {
        return not_found();
    }
    let Ok(mut file) = File::open(&file_path) else {
        return not_found();
    };
    let Ok(meta) = file.metadata() else {
        return not_found();
    };
    let total_len = meta.len();
    // A file may have been replaced between range requests, before the
    // watcher updated the index. Never mix bytes from different revisions.
    if let Some(video) = video {
        if total_len != video.size_bytes
            || media::mtime_ms(&meta) != video.mtime_ms
            || request
                .uri()
                .query()
                .is_some_and(|q| q != format!("size={total_len}"))
        {
            return not_found();
        }
    }

    let mut response = http::Response::builder()
        .header("Content-Type", content_type)
        .header("Accept-Ranges", "bytes")
        .header("Access-Control-Allow-Origin", "*")
        .header(
            "Cache-Control",
            if bucket == "video" {
                "no-store"
            } else {
                "public, max-age=31536000, immutable"
            },
        );
    if request.method() == http::Method::HEAD {
        return response
            .header("Content-Length", total_len)
            .body(Vec::new())
            .unwrap();
    }

    // WebKit probes the first two bytes, then seeks with open-ended requests.
    // Even a range-less request for a large original must stay bounded.
    let range = request
        .headers()
        .get("range")
        .and_then(|v| v.to_str().ok())
        .or_else(|| (bucket == "video" && total_len > MAX_CHUNK).then_some("bytes=0-"));
    let len = if let Some(range) = range {
        let Some((start, end)) = media_range(range, total_len) else {
            return response
                .status(416)
                .header("Content-Range", format!("bytes */{total_len}"))
                .body(Vec::new())
                .unwrap();
        };
        if file.seek(SeekFrom::Start(start)).is_err() {
            return not_found();
        }
        response = response
            .status(206)
            .header("Content-Range", format!("bytes {start}-{end}/{total_len}"));
        end - start + 1
    } else {
        total_len
    };
    let mut buf = vec![0; len as usize];
    if file.read_exact(&mut buf).is_err() {
        return not_found();
    }
    response.header("Content-Length", len).body(buf).unwrap()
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
    project::init(std::path::Path::new(&path))?;
    open_project(path, state, app)
}

#[tauri::command]
fn close_project(state: State<'_, AppState>) {
    if let Ok(mut guard) = state.runtime.lock() {
        state.close_shells();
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

    close_project(state.clone());
    let rt = ProjectRuntime::start(root, app.clone())?;
    let snapshot = rt.snapshot()?;
    bridge::register(&app, &rt.root);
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
    let _guard = rt.edit_lock()?;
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
    let _guard = rt.edit_lock()?;
    rt.update_editorial(&id, Some(picked), None)
}

#[tauri::command]
fn set_reference_rejected(
    id: String,
    rejected: bool,
    state: State<'_, AppState>,
) -> Result<Asset, String> {
    let rt = state.current_runtime().ok_or("no active project")?;
    let _guard = rt.edit_lock()?;
    rt.set_reference_rejected(&id, rejected)
}

#[tauri::command]
async fn refresh_project(
    project_root: String,
    state: State<'_, AppState>,
) -> Result<ProjectSnapshot, String> {
    let rt = state.current_runtime().ok_or("no active project")?;
    tauri::async_runtime::spawn_blocking(move || rt.rescan(&project_root))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn trash_item(
    project_root: String,
    target: trash::Item,
    state: State<'_, AppState>,
    app: AppHandle,
) -> Result<Option<ProjectSnapshot>, String> {
    use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
    let rt = state.current_runtime().ok_or("no active project")?;
    tauri::async_runtime::spawn_blocking(move || {
        rt.trash(&project_root, &target, |message| {
            app.dialog()
                .message(message)
                .title("Move to Trash?")
                .kind(MessageDialogKind::Warning)
                .buttons(MessageDialogButtons::OkCancelCustom(
                    "Move to Trash".into(),
                    "Cancel".into(),
                ))
                .blocking_show()
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
fn rebuild_index(state: State<'_, AppState>, app: AppHandle) -> Result<ProjectSnapshot, String> {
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

    let rt = ProjectRuntime::start(root, app.clone())?;
    let snapshot = rt.snapshot()?;
    bridge::register(&app, &rt.root);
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
async fn location_tags(
    project_root: String,
    change: Option<location_tags::Change>,
    state: State<'_, AppState>,
) -> Result<location_tags::LocationTags, String> {
    let rt = state.current_runtime().ok_or("no active project")?;
    if rt.root != std::path::Path::new(&project_root) {
        return Err("active project changed".into());
    }
    tauri::async_runtime::spawn_blocking(move || rt.location_tags(change))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
fn order_acts(
    episode_id: String,
    names: Vec<String>,
    previous: Vec<String>,
    state: State<'_, AppState>,
) -> Result<ProjectStructure, String> {
    let rt = state.current_runtime().ok_or("no active project")?;
    rt.order_acts(&episode_id, &names, Some(&previous))
}

// Keep the monitor's derived data outside the editable cut, its revision and history.
#[derive(serde::Serialize)]
struct DesktopCutState {
    #[serde(flatten)]
    state: CutState,
    layers: layers::ShotLayers,
    playback: models::PlaybackPlan,
    #[cfg(target_os = "macos")]
    #[serde(flatten)]
    native: Option<native_playback::Registration>,
    subtitles: subtitles::SubtitleTrack,
    highlights: subtitles::HighlightMap,
}

impl DesktopCutState {
    fn new(rt: &ProjectRuntime, state: CutState) -> Self {
        let playback = state.cut.playback_plan();
        let subtitles = subtitles::effective_with_playback(&rt.root, &state.cut, Some(&playback));
        let highlights = subtitles::track_highlights(&subtitles);
        let layers = layers::for_monitor(&state.cut);
        Self {
            #[cfg(target_os = "macos")]
            native: rt.native_plans.register(rt, &state.cut, &playback, &layers),
            state,
            subtitles,
            highlights,
            layers,
            playback,
        }
    }
}

#[tauri::command]
fn get_cut(
    episode_id: String,
    implicit_root: bool,
    scope: Option<sequence::Scope>,
    act: Option<String>,
    state: State<'_, AppState>,
) -> Result<DesktopCutState, String> {
    let rt = state.current_runtime().ok_or("no active project")?;
    let mut history = rt.edit_lock()?;
    let ep = project::episode(&rt.structure()?, Some(&episode_id))?;
    if ep.implicit_root != implicit_root {
        return Err("episode layout changed".into());
    }
    rt.check_episode(&episode_id, implicit_root)?;
    let target = sequence::Target::new(&ep, scope, act.as_deref())?;
    let state = if target == sequence::Target::Episode {
        CutState {
            cut: target.read(&rt.root, &ep)?,
            can_undo: false,
            can_redo: false,
        }
    } else {
        history.read(&target.editable_path(&rt.root, &ep)?)?
    };
    Ok(DesktopCutState::new(&rt, state))
}

#[tauri::command]
fn step_cut_history(
    episode_id: String,
    scope: sequence::Scope,
    act: Option<String>,
    direction: Direction,
    state: State<'_, AppState>,
) -> Result<DesktopCutState, String> {
    let rt = state.current_runtime().ok_or("no active project")?;
    let mut history = rt.edit_lock()?;
    let ep = project::episode(&rt.structure()?, Some(&episode_id))?;
    let target = sequence::Target::new(&ep, Some(scope), act.as_deref())?;
    let state = history.step(&rt.root, &target.editable_path(&rt.root, &ep)?, direction)?;
    Ok(DesktopCutState::new(&rt, state))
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
    let mut history = rt.edit_lock()?;
    let ep = project::episode(&rt.structure()?, Some(&episode_id))?;
    if ep.implicit_root != implicit_root {
        return Err("episode layout changed".into());
    }
    let path = sequence::Target::Original.editable_path(&rt.root, &ep)?;
    edit::validate(&cut)?;
    history.edit(&path, |current| {
        *current = cut;
        Ok(())
    })?;
    Ok(())
}

// One preflight for a right-edge gesture with unknown source lengths.
// Resolve against the open project's cut, using the same assets as commit.
#[tauri::command]
async fn resolve_trim_durations(
    episode_id: String,
    scope: sequence::Scope,
    act: Option<String>,
    edit: edit::Edit,
    state: State<'_, AppState>,
) -> Result<HashMap<String, u64>, String> {
    if !matches!(
        edit,
        edit::Edit::Trim {
            edge: edit::Edge::Right,
            ..
        }
    ) {
        return Err("expected a right trim".into());
    }
    let rt = state.current_runtime().ok_or("no active project")?;
    let ep = project::episode(&rt.structure()?, Some(&episode_id))?;
    let target = sequence::Target::new(&ep, Some(scope), act.as_deref())?;
    let assets = rt.edit_assets(&ep, &target, &edit).await?;
    if !state
        .current_runtime()
        .is_some_and(|current| Arc::ptr_eq(&current, &rt))
    {
        return Err("active project changed".into());
    }
    Ok(assets
        .into_iter()
        .filter_map(|a| a.duration_ms.map(|ms| (a.id, ms)))
        .collect())
}

#[tauri::command]
async fn edit_cut(
    episode_id: String,
    scope: Option<sequence::Scope>,
    act: Option<String>,
    edit: edit::Edit,
    state: State<'_, AppState>,
) -> Result<DesktopCutState, String> {
    let rt = state.current_runtime().ok_or("no active project")?;
    let ep = project::episode(&rt.structure()?, Some(&episode_id))?;
    let target = sequence::Target::new(&ep, scope, act.as_deref())?;
    let assets = rt.edit_assets(&ep, &target, &edit).await?;
    let state = rt.change_cut(&ep, &target, |cut| {
        if let edit::Edit::Split { at, .. } = &edit {
            if !edit::can_split(cut, *at) {
                return Ok(());
            }
        }
        edit::apply(cut, &edit, &assets)
    })?;
    Ok(DesktopCutState::new(&rt, state))
}

#[tauri::command]
async fn layer_image(rel_path: String, state: State<'_, AppState>) -> Result<String, String> {
    let rt = state.current_runtime().ok_or("no active project")?;
    let source = project::inside(&rt.root, &rel_path)?;
    let asset = rt
        .db
        .get_by_rel_path(&rel_path)?
        .ok_or("layer image not found")?;
    if asset.media_kind != models::MediaKind::Image {
        return Err("expected an image layer".into());
    }
    let name = format!(
        "{}_{}_layer.png",
        models::asset_id_for_rel_path(&rel_path),
        asset.mtime_ms
    );
    media::layer_image(&source, &manifest::thumbs_dir(&rt.root).join(&name)).await?;
    Ok(name)
}

#[tauri::command]
async fn export_cut(
    episode_id: String,
    scope: Option<sequence::Scope>,
    act: Option<String>,
    implicit_root: bool,
    output_path: String,
    subtitles: Option<media::SubtitleExport>,
    state: State<'_, AppState>,
) -> Result<String, String> {
    let Some(rt) = state.current_runtime() else {
        return Err("no active project".to_string());
    };
    rt.check_episode(&episode_id, implicit_root)?;
    let cut = {
        let _guard = rt.edit_lock()?;
        let ep = project::episode(&rt.structure()?, Some(&episode_id))?;
        if ep.implicit_root != implicit_root {
            return Err("episode layout changed".into());
        }
        sequence::Target::new(&ep, scope, act.as_deref())?.read(&rt.root, &ep)?
    };
    let out = PathBuf::from(&output_path);
    media::export_master(&rt.root, &cut, &out, true, subtitles.unwrap_or_default()).await?;
    Ok(output_path)
}

#[tauri::command]
fn project_memory(
    project_root: String,
    request: cli::MemoryAction,
    state: State<'_, AppState>,
) -> Result<serde_json::Value, String> {
    let rt = state.current_runtime().ok_or("no active project")?;
    if rt.root != std::path::Path::new(&project_root) {
        return Err("active project changed".into());
    }
    rt.memory(&request)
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
    let ep = project::episode(&rt.structure()?, Some(&episode_id))?;
    if ep.implicit_root != implicit_root {
        return Err("episode layout changed".into());
    }
    rt.draft(&ep, project::act(&ep, Some(&act))?, None, None)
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
    let ep = project::episode(&rt.structure()?, Some(&episode_id))?;
    if ep.implicit_root != implicit_root {
        return Err("episode layout changed".into());
    }
    rt.draft(&ep, project::act(&ep, Some(&act))?, Some(&content), None)
        .map(|_| ())
}

#[tauri::command]
fn save_asset_srt(
    id: String,
    srt_content: String,
    auto: Option<bool>,
    state: State<'_, AppState>,
) -> Result<Asset, String> {
    let Some(rt) = state.current_runtime() else {
        return Err("no active project".to_string());
    };
    let _guard = rt.edit_lock()?;
    let content = if auto.unwrap_or(false) {
        let assets = rt.db.list_assets(None, false)?;
        edit::auto_srt(&srt_content, project::find_asset(&assets, &id)?.duration_ms)
    } else {
        srt_content
    };
    rt.save_asset_srt(&id, &content)
}

#[tauri::command]
fn archive_asset_to_act(
    id: String,
    episode_id: String,
    implicit_root: bool,
    act: String,
    state: State<'_, AppState>,
) -> Result<ProjectSnapshot, String> {
    let Some(rt) = state.current_runtime() else {
        return Err("no active project".to_string());
    };
    let _guard = rt.edit_lock()?;
    rt.archive_to_act(&id, &episode_id, implicit_root, &act)?;
    rt.snapshot()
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
    let _guard = rt.edit_lock()?;
    project::import(
        &rt.root,
        &target_rel_dir,
        &source_paths
            .into_iter()
            .map(PathBuf::from)
            .collect::<Vec<_>>(),
    )
    .map(|v| v.len())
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
    let _guard = rt.edit_lock()?;
    let ep = if kind == "act" {
        Some(project::episode(&rt.structure()?, episode_id.as_deref())?)
    } else {
        None
    };
    if ep
        .as_ref()
        .is_some_and(|e| implicit_root.is_some_and(|i| i != e.implicit_root))
    {
        return Err("episode layout changed".into());
    }
    rt.create(&kind, &name, ep.as_ref())
}

#[tauri::command]
fn rename_bucket(
    kind: String,
    old_name: String,
    new_name: String,
    episode_id: Option<String>,
    implicit_root: Option<bool>,
    state: State<'_, AppState>,
) -> Result<ProjectSnapshot, String> {
    let Some(rt) = state.current_runtime() else {
        return Err("no active project".to_string());
    };
    let _guard = rt.edit_lock()?;
    let ep = if kind == "act" {
        Some(project::episode(&rt.structure()?, episode_id.as_deref())?)
    } else {
        None
    };
    if ep
        .as_ref()
        .is_some_and(|e| implicit_root.is_some_and(|i| i != e.implicit_root))
    {
        return Err("episode layout changed".into());
    }
    rt.rename(&kind, &old_name, &new_name, ep.as_ref())?;
    rt.snapshot()
}

#[tauri::command]
async fn pty_spawn(
    project_root: PathBuf,
    cols: u16,
    rows: u16,
    output: tauri::ipc::Channel<tauri::ipc::Response>,
    state: State<'_, AppState>,
) -> Result<String, String> {
    // Hold the project lock through registration so closing a project cannot
    // strand a just-created shell or start it in the next project's directory.
    let runtime = state.runtime.lock().map_err(|e| e.to_string())?;
    let rt = runtime.as_ref().ok_or("open a project folder first")?;
    if rt.root != project_root {
        return Err("active project changed".into());
    }
    let session = PtySession::spawn(rt.root.clone(), cols, rows, output)?;
    let id = uuid::Uuid::new_v4().to_string();
    state
        .shells
        .lock()
        .map_err(|e| e.to_string())?
        .insert(id.clone(), session);
    Ok(id)
}

#[tauri::command]
fn pty_write(session_id: String, data: String, state: State<'_, AppState>) -> Result<(), String> {
    state.shell(&session_id)?.write(&data)
}

#[tauri::command]
fn pty_resize(
    session_id: String,
    cols: u16,
    rows: u16,
    state: State<'_, AppState>,
) -> Result<(), String> {
    state.shell(&session_id)?.resize(cols, rows)
}

#[tauri::command]
async fn pty_kill(session_id: String, state: State<'_, AppState>) -> Result<(), String> {
    let session = state
        .shells
        .lock()
        .map_err(|e| e.to_string())?
        .remove(&session_id);
    drop(session);
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(AppState::default())
        .manage(bridge::Replies::default())
        .setup(|app| {
            if let Err(e) = bridge::start(app.handle().clone()) {
                eprintln!("Mitty CLI unavailable: {e}");
            }
            Ok(())
        })
        .on_page_load(|_webview, _page| {
            #[cfg(target_os = "macos")]
            if matches!(_page.event(), tauri::webview::PageLoadEvent::Started) {
                native_playback::shutdown(_webview.app_handle());
            }
        })
        .on_window_event(|_window, _event| {
            #[cfg(target_os = "macos")]
            if matches!(_event, tauri::WindowEvent::Destroyed) {
                native_playback::shutdown(_window.app_handle());
            }
        })
        .register_uri_scheme_protocol("mitty", |ctx, request| {
            let state = ctx.app_handle().state::<AppState>();
            serve_media(state.current_runtime(), request)
        })
        .invoke_handler(tauri::generate_handler![
            get_default_location,
            create_new_project,
            open_project,
            close_project,
            update_asset_position,
            toggle_asset_pick,
            set_reference_rejected,
            refresh_project,
            trash_item,
            rebuild_index,
            get_stats,
            location_tags,
            order_acts,
            get_cut,
            #[cfg(target_os = "macos")]
            native_playback::mac::native_playback,
            save_cut,
            edit_cut,
            edit::preview_clip_drag,
            resolve_trim_durations,
            step_cut_history,
            bridge::control_ready,
            bridge::control_reply,
            export_cut,
            subtitles::subtitle_catalog,
            subtitles::subtitle_highlights,
            layer_image,
            project_memory,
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
        .build(tauri::generate_context!())
        .expect("error while building Mitty")
        .run(|app, event| {
            if matches!(event, tauri::RunEvent::Exit) {
                app.state::<AppState>().close_shells();
                bridge::cleanup(app);
            }
        });
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::{AssetEditorial, AssetStatus, BoardManifest, TimelineClip};
    use tokio::process::Command;

    #[test]
    fn video_preview_reads_only_current_project_video_ranges() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path();
        let lease = ProjectRuntime::try_lease(path).unwrap().unwrap();
        let rt = ProjectRuntime::open(path.to_owned(), None, lease).unwrap();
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
                .uri(format!("mitty://localhost/video/{id}"))
                .header("Range", range)
                .body(Vec::new())
                .unwrap();
            serve_media(Some(rt.clone()), request)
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
            .uri(format!("mitty://localhost/video/{mov}"))
            .body(Vec::new())
            .unwrap();
        let chunk = serve_media(Some(rt.clone()), request);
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
        let open = || {
            let lease = ProjectRuntime::try_lease(path).unwrap().unwrap();
            ProjectRuntime::open(path.to_owned(), None, lease).unwrap()
        };
        let rt = open();
        rt.full_scan(false).unwrap();
        let asset = rt.db.get_by_rel_path("take.mp4").unwrap().unwrap();
        let key = format!("{}_{}", asset.id, asset.mtime_ms);
        drop(rt);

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
        ).unwrap();
        drop(conn);

        let rt = open();
        let request = |url: &str| {
            let req = http::Request::builder()
                .uri(format!("mitty://localhost/{url}"))
                .body(Vec::new())
                .unwrap();
            serve_media(Some(rt.clone()), req)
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
                note: "Hero shot".to_string(),
            },
        );
        manifest::save_manifest(&tmp, &board).unwrap();

        let original = std::fs::read(&shot1).unwrap();
        let lease = ProjectRuntime::try_lease(&tmp).unwrap().unwrap();
        let rt = ProjectRuntime::open(tmp.clone(), None, lease).unwrap();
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
        let waveform = media::extract_waveform(&shot1, 48).await.unwrap();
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
                    "mitty://localhost/video/{}_{}?size={}",
                    video.id, video.mtime_ms, video.size_bytes
                ))
                .header("Range", format!("bytes={offset}-"))
                .body(Vec::new())
                .unwrap();
            let response = serve_media(Some(rt.clone()), request);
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
                TimelineClip {
                    composition: Default::default(),
                    extra: Default::default(),
                    id: "v1".into(),
                    fade_in_sec: 0.,
                    fade_out_sec: 0.,
                    track: "v1".into(),
                    link_id: Some("l1".into()),
                    asset_id: "a".into(),
                    asset_rel_path: "acts/act-01/shot_01.mp4".into(),
                    start_sec: 0.0,
                    in_sec: 0.0,
                    duration_sec: 1.2,
                },
                TimelineClip {
                    composition: Default::default(),
                    extra: Default::default(),
                    id: "v2".into(),
                    fade_in_sec: 0.,
                    fade_out_sec: 0.,
                    track: "v1".into(),
                    link_id: Some("l2".into()),
                    asset_id: "b".into(),
                    asset_rel_path: "acts/act-01/shot_02.mp4".into(),
                    start_sec: 1.2,
                    in_sec: 0.2,
                    duration_sec: 1.0,
                },
                TimelineClip {
                    composition: Default::default(),
                    extra: Default::default(),
                    id: "a1".into(),
                    fade_in_sec: 0.,
                    fade_out_sec: 0.,
                    track: "a1".into(),
                    link_id: Some("l1".into()),
                    asset_id: "a".into(),
                    asset_rel_path: "acts/act-01/shot_01.mp4".into(),
                    start_sec: 0.0,
                    in_sec: 0.0,
                    duration_sec: 1.2,
                },
                TimelineClip {
                    composition: Default::default(),
                    extra: Default::default(),
                    id: "a2".into(),
                    fade_in_sec: 0.,
                    fade_out_sec: 0.,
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
}
