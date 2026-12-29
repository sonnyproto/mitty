mod shots;
mod subtitle_render;
mod waveform;
pub use shots::{draw_strip, find_cuts, Shots};
pub use waveform::{extract_levels, extract_waveform, read_levels};

use crate::{
    models::{CutTimeline, MediaKind, TimelineClip},
    subtitles::{self, SubtitleTrack},
};
use mitty_timeline::playback::Gain;
use serde::Deserialize;
use std::path::Path;
use tokio::process::Command;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[allow(unused_mut)]
pub(crate) fn quiet_cmd(program: &str) -> Command {
    // LaunchServices normally omits Homebrew's bin directory. Keep the
    // caller's explicit PATH first and cover both Apple Silicon and Intel.
    #[cfg(target_os = "macos")]
    let program = {
        let path = std::env::var_os("PATH").unwrap_or_default();
        std::env::split_paths(&path)
            .filter(|dir| dir.is_absolute())
            .chain(["/opt/homebrew/bin".into(), "/usr/local/bin".into()])
            .map(|dir| dir.join(program))
            .find(|file| file.is_file())
            .unwrap_or_else(|| program.into())
    };
    let mut cmd = Command::new(program);
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);
    cmd
}

#[derive(Debug, Clone, Default)]
pub struct ProbeInfo {
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub duration_ms: Option<u64>,
    pub fps: Option<f64>,
    pub has_audio: bool,
}

#[derive(Debug, Deserialize)]
struct FfprobeOutput {
    streams: Option<Vec<FfprobeStream>>,
    format: Option<FfprobeFormat>,
}

#[derive(Debug, Deserialize)]
struct FfprobeStream {
    codec_type: Option<String>,
    width: Option<u32>,
    height: Option<u32>,
    avg_frame_rate: Option<String>,
    r_frame_rate: Option<String>,
    duration: Option<String>,
}

#[derive(Debug, Deserialize)]
struct FfprobeFormat {
    duration: Option<String>,
}

pub fn mtime_ms(meta: &std::fs::Metadata) -> i64 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

pub fn classify_media(path: &Path) -> Option<MediaKind> {
    let ext = path.extension()?.to_str()?.to_ascii_lowercase();
    match ext.as_str() {
        "mp4" | "mov" | "mkv" | "webm" | "m4v" | "avi" => Some(MediaKind::Video),
        "png" | "jpg" | "jpeg" | "webp" | "bmp" | "tif" | "tiff" => Some(MediaKind::Image),
        "wav" | "mp3" | "m4a" | "aac" | "flac" | "ogg" => Some(MediaKind::Audio),
        _ => None,
    }
}

pub fn should_ignore_path(path: &Path) -> bool {
    if path.starts_with(crate::notes::DIR) {
        return true;
    }
    for comp in path.components() {
        if let Some(name) = comp.as_os_str().to_str() {
            if name.starts_with('.') || name == "node_modules" || name == "target" {
                return true;
            }
        }
    }
    false
}

fn parse_fps(raw: Option<&str>) -> Option<f64> {
    let s = raw?;
    if let Some((num, den)) = s.split_once('/') {
        let n: f64 = num.parse().ok()?;
        let d: f64 = den.parse().ok()?;
        if d > 0.0 && n > 0.0 {
            let val = n / d;
            if val.is_finite() && val <= 240.0 {
                return Some((val * 100.0).round() / 100.0);
            }
        }
    } else if let Ok(v) = s.parse::<f64>() {
        if v.is_finite() && v > 0.0 && v <= 240.0 {
            return Some((v * 100.0).round() / 100.0);
        }
    }
    None
}

pub async fn probe_media(path: &Path) -> Result<ProbeInfo, String> {
    let output = quiet_cmd("ffprobe")
        .args([
            "-v",
            "quiet",
            "-print_format",
            "json",
            "-show_format",
            "-show_streams",
        ])
        .arg(path)
        .output()
        .await
        .map_err(|e| format!("ffprobe spawn failed: {e}"))?;

    if !output.status.success() {
        return Err(format!("ffprobe exited with {}", output.status));
    }

    let parsed: FfprobeOutput = serde_json::from_slice(&output.stdout)
        .map_err(|e| format!("ffprobe json parse failed: {e}"))?;

    let streams = parsed.streams.as_deref().unwrap_or(&[]);
    let video_stream = streams
        .iter()
        .find(|s| s.codec_type.as_deref() == Some("video"));
    let audio_stream = streams
        .iter()
        .find(|s| s.codec_type.as_deref() == Some("audio"));

    let width = video_stream.and_then(|s| s.width);
    let height = video_stream.and_then(|s| s.height);
    let fps = video_stream.and_then(|s| {
        parse_fps(s.avg_frame_rate.as_deref()).or_else(|| parse_fps(s.r_frame_rate.as_deref()))
    });

    let duration_sec = parsed
        .format
        .and_then(|f| f.duration)
        .or_else(|| video_stream.and_then(|s| s.duration.clone()))
        .or_else(|| audio_stream.and_then(|s| s.duration.clone()))
        .and_then(|d| d.parse::<f64>().ok())
        .filter(|d| d.is_finite() && *d >= 0.0);

    Ok(ProbeInfo {
        width,
        height,
        duration_ms: duration_sec.map(|s| (s * 1000.0).round() as u64),
        fps,
        has_audio: audio_stream.is_some(),
    })
}

pub async fn generate_thumbnail(
    src: &Path,
    dst: &Path,
    kind: MediaKind,
    duration_ms: Option<u64>,
) -> Result<(), String> {
    if let Ok(meta) = tokio::fs::metadata(dst).await {
        if meta.len() > 0 {
            return Ok(());
        }
    }

    let tmp = dst.with_extension("tmp.jpg");
    let scale = "scale=trunc(min(480\\,iw)/2)*2:-2";

    let run = |seek_sec: Option<f64>| {
        let mut cmd = quiet_cmd("ffmpeg");
        cmd.args(["-y", "-loglevel", "error"]);
        if let Some(sec) = seek_sec {
            cmd.args(["-ss", &format!("{sec:.2}")]);
        }
        cmd.arg("-i").arg(src);
        cmd.args(["-frames:v", "1", "-vf", scale, "-q:v", "4", "-f", "image2"]);
        cmd.arg(&tmp);
        cmd
    };

    let seek = match kind {
        MediaKind::Image | MediaKind::Audio => None,
        MediaKind::Video => {
            let secs = duration_ms.unwrap_or(0) as f64 / 1000.0;
            if secs > 0.6 {
                Some((secs * 0.15).clamp(0.2, 5.0))
            } else {
                None
            }
        }
    };

    let mut out = run(seek)
        .output()
        .await
        .map_err(|e| format!("ffmpeg thumb failed: {e}"))?;

    let tmp_ok = tokio::fs::metadata(&tmp)
        .await
        .map(|m| m.len() > 0)
        .unwrap_or(false);
    if (!out.status.success() || !tmp_ok) && seek.is_some() {
        out = run(None)
            .output()
            .await
            .map_err(|e| format!("ffmpeg thumb fallback failed: {e}"))?;
    }

    if !out.status.success() {
        let _ = tokio::fs::remove_file(&tmp).await;
        let stderr = String::from_utf8_lossy(&out.stderr);
        return Err(format!("ffmpeg thumb error: {}", stderr.trim()));
    }

    tokio::fs::rename(&tmp, dst)
        .await
        .map_err(|e| format!("thumb rename failed: {e}"))?;
    Ok(())
}

/// Converts any audio source into a tiny browser-playable 96k AAC `.m4a` cache file.
pub async fn generate_audio_proxy(src: &Path, dst: &Path) -> Result<(), String> {
    if let Ok(meta) = tokio::fs::metadata(dst).await {
        if meta.len() > 0 {
            return Ok(());
        }
    }

    let tmp = dst.with_extension("tmp.m4a");
    let out = quiet_cmd("ffmpeg")
        .args(["-y", "-loglevel", "error", "-i"])
        .arg(src)
        .args([
            "-vn",
            "-c:a",
            "aac",
            "-b:a",
            "96k",
            "-movflags",
            "+faststart",
            "-f",
            "ipod",
        ])
        .arg(&tmp)
        .output()
        .await
        .map_err(|e| format!("ffmpeg audio proxy failed: {e}"))?;

    if !out.status.success() {
        let _ = tokio::fs::remove_file(&tmp).await;
        let stderr = String::from_utf8_lossy(&out.stderr);
        return Err(format!("ffmpeg audio proxy error: {}", stderr.trim()));
    }

    tokio::fs::rename(&tmp, dst)
        .await
        .map_err(|e| format!("audio proxy rename failed: {e}"))?;
    Ok(())
}

#[derive(
    Debug, Clone, Copy, Default, PartialEq, Eq, serde::Serialize, Deserialize, clap::ValueEnum,
)]
#[serde(rename_all = "lowercase")]
pub enum SubtitleExport {
    #[default]
    None,
    Burn,
    Srt,
}

/// Export a snapshot as the monitor plays it, with nested clips opened.
pub(crate) async fn export_state(
    root: &Path,
    state: &crate::cut_history::SharedCutState,
    path: &Path,
    overwrite: bool,
    mode: SubtitleExport,
) -> Result<std::path::PathBuf, String> {
    match &state.program {
        Some(program) => {
            program.check()?;
            export(root, Rendered::program(program), path, overwrite, mode).await
        }
        None => export_master(root, &state.cut, path, overwrite, mode).await,
    }
}

pub async fn export_master(
    root: &Path,
    cut: &CutTimeline,
    path: &Path,
    overwrite: bool,
    mode: SubtitleExport,
) -> Result<std::path::PathBuf, String> {
    crate::edit::validate(cut)?;
    if crate::nesting::has_children(cut) {
        return Err("open the nested clips before exporting".into());
    }
    export(root, Rendered::cut(cut), path, overwrite, mode).await
}

/// Media only. Fades around a nested clip travel beside its pieces.
struct Rendered<'a> {
    cut: std::borrow::Cow<'a, CutTimeline>,
    gains: Option<&'a std::collections::BTreeMap<String, Vec<Gain>>>,
    duration_sec: f64,
}

impl<'a> Rendered<'a> {
    fn cut(cut: &'a CutTimeline) -> Self {
        Self {
            duration_sec: cut.duration_sec(),
            cut: std::borrow::Cow::Borrowed(cut),
            gains: None,
        }
    }

    fn program(program: &'a crate::nesting::Program) -> Self {
        Self {
            duration_sec: program.playback.duration_sec,
            cut: std::borrow::Cow::Borrowed(&program.cut),
            gains: Some(&program.gains),
        }
    }
}

/// Render next to the requested destination. A failed encode never truncates
/// a previous master, even when the user explicitly permits replacement.
async fn export(
    root: &Path,
    rendered: Rendered<'_>,
    path: &Path,
    overwrite: bool,
    mode: SubtitleExport,
) -> Result<std::path::PathBuf, String> {
    let cut = &*rendered.cut;
    let extension = if mode == SubtitleExport::Srt {
        "srt"
    } else {
        "mp4"
    };
    if !path
        .extension()
        .is_some_and(|s| s.eq_ignore_ascii_case(extension))
    {
        return Err(format!("export requires an .{extension} path"));
    }
    if path.exists() && !overwrite {
        return Err("output exists; use --force to replace it".into());
    }
    if path.is_symlink() {
        return Err("cannot replace a symbolic link".into());
    }
    let parent = path.parent().ok_or("invalid export destination")?;
    let dest = if path.exists() {
        crate::cli::canonical(path)?
    } else {
        crate::cli::canonical(parent)?.join(path.file_name().ok_or("missing output filename")?)
    };
    let root_abs = crate::cli::canonical(root)?;
    if dest.starts_with(root_abs.join(".mitty")) {
        return Err("cannot export into the project's private cache".into());
    }
    if dest.exists()
        && [
            "assets",
            "generations",
            "episodes",
            "acts",
            crate::project::ROOT_POOL,
            "memory",
        ]
        .iter()
        .any(|dir| dest.starts_with(root_abs.join(dir)))
    {
        return Err("output would overwrite project media; choose another filename".into());
    }
    if mode == SubtitleExport::Srt && dest.starts_with(&root_abs) {
        // A new .srt beside a take would silently change its source captions
        // even when there wasn't an existing file for --force to protect.
        let matches = |source: &Path| {
            let sidecar = crate::manifest::sidecar_srt_path(source);
            sidecar == dest
                || sidecar.exists() && crate::cli::canonical(&sidecar).ok().as_ref() == Some(&dest)
        };
        for clip in &cut.clips {
            if matches(&root_abs.join(&clip.asset_rel_path))
                || clip
                    .composition
                    .layers
                    .iter()
                    .any(|layer| matches(&root_abs.join(&layer.asset_rel_path)))
            {
                return Err("output would change source subtitles; choose another filename".into());
            }
        }
        if dest.exists()
            && std::fs::read_dir(parent)
                .map_err(|e| e.to_string())?
                .flatten()
                .any(|entry| classify_media(&entry.path()).is_some() && matches(&entry.path()))
        {
            return Err("output would overwrite project subtitles; choose another filename".into());
        }
    }
    let tmp = tempfile::Builder::new()
        .prefix(".mitty-export-")
        .suffix(&format!(".{extension}"))
        .tempfile_in(parent)
        .map_err(|e| e.to_string())?
        .into_temp_path();

    let mut track = None;
    if mode != SubtitleExport::None {
        let mut timed = subtitles::effective(root, cut);
        let end = rendered.duration_sec;
        timed.cues.retain_mut(|cue| {
            cue.start_sec = cue.start_sec.max(0.);
            cue.end_sec = cue.end_sec.min(end);
            cue.end_sec > cue.start_sec && !cue.text.trim().is_empty()
        });
        timed
            .cues
            .sort_by(|a, b| a.start_sec.total_cmp(&b.start_sec));
        if timed.cues.is_empty() {
            return Err("no subtitles within this cut to export".into());
        }
        track = Some(timed);
    }
    match (mode, track) {
        (SubtitleExport::Srt, Some(track)) => {
            // SRT is independent of the media decoder and of installed fonts.
            tokio::fs::write(&tmp, subtitle_render::srt(&track))
                .await
                .map_err(|e| e.to_string())?;
        }
        (_, track) => render_master(root, &rendered, &dest, &tmp, track).await?,
    }
    if overwrite {
        tmp.persist(&dest)
    } else {
        tmp.persist_noclobber(&dest)
    }
    .map_err(|e| e.to_string())?;
    Ok(dest)
}

async fn render_master(
    root: &Path,
    rendered: &Rendered<'_>,
    dest: &Path,
    tmp: &Path,
    track: Option<SubtitleTrack>,
) -> Result<(), String> {
    let cut = &*rendered.cut;
    let mut render = cut.clone();
    let mut audio = std::collections::HashMap::new();
    for c in &cut.clips {
        let src = crate::project::inside(root, &c.asset_rel_path)?;
        if crate::cli::canonical(&src)? == dest {
            return Err("output would overwrite source media".into());
        }
        for layer in &c.composition.layers {
            let source = crate::project::inside(root, &layer.asset_rel_path)?;
            if crate::cli::canonical(&source)? == dest {
                return Err("output would overwrite a layer source".into());
            }
        }
        // Silent generated video still has a linked A1 in the editor. Omit only
        // the empty stream so ffmpeg can export it with or without a voiceover.
        if c.track != "v1" && !audio.contains_key(&c.asset_rel_path) {
            audio.insert(c.asset_rel_path.clone(), probe_media(&src).await?.has_audio);
        }
    }
    render
        .clips
        .retain(|c| c.track == "v1" || audio.get(&c.asset_rel_path) == Some(&true));
    let audible = Rendered {
        duration_sec: match rendered.gains {
            Some(_) => rendered.duration_sec,
            None => render.duration_sec(),
        },
        cut: std::borrow::Cow::Owned(render),
        gains: rendered.gains,
    };
    render_ffmpeg(root, &audible, tmp, track).await
}

/// Build a transparent, bounded proxy only when an image is used as a layer.
/// The normal board continues to use its small JPEG thumbnails.
pub async fn layer_image(src: &Path, dest: &Path) -> Result<(), String> {
    if dest.is_symlink() {
        return Err("invalid layer cache path".into());
    }
    if dest.is_file() && dest.metadata().is_ok_and(|m| m.len() > 0) {
        return Ok(());
    }
    let tmp = tempfile::Builder::new()
        .suffix(".png")
        .tempfile_in(dest.parent().ok_or("missing cache directory")?)
        .map_err(|e| e.to_string())?
        .into_temp_path();
    let output = quiet_cmd("ffmpeg")
        .args(["-loglevel", "error", "-y", "-i"])
        .arg(src)
        .args([
            "-frames:v",
            "1",
            "-vf",
            r"scale=min(960\,iw):min(540\,ih):force_original_aspect_ratio=decrease,format=rgba",
        ])
        .arg(&tmp)
        .output()
        .await
        .map_err(|e| e.to_string())?;
    if !output.status.success() || !tmp.metadata().is_ok_and(|m| m.len() > 0) {
        return Err(format!(
            "image layer preview failed: {}",
            String::from_utf8_lossy(&output.stderr)
        ));
    }
    tmp.persist(dest).map_err(|e| e.to_string())?;
    Ok(())
}

// A clip can be visible in several spans. Keep its own clock for fades, even
// when a higher priority clip hides part of the beginning, middle or end.
struct PlaybackSpan<'a> {
    clip: &'a TimelineClip,
    start_sec: f64,
    end_sec: f64,
    gains: Vec<Gain>,
}

impl PlaybackSpan<'_> {
    fn in_sec(&self) -> f64 {
        self.clip.in_sec + (self.start_sec - self.clip.start_sec)
    }

    fn fade_filters(&self) -> String {
        let prefix = if self.clip.track == "v1" { "" } else { "a" };
        // Chained fades multiply, exactly like a fade on a nested clip.
        self.gains
            .iter()
            .filter(|gain| !gain.points.is_empty())
            .map(|gain| Self::fade_filter(prefix, gain))
            .collect::<Vec<_>>()
            .join(",")
    }

    fn fade_filter(prefix: &str, gain: &Gain) -> String {
        let offset = gain.offset_sec;
        let mut filters = Vec::new();
        if offset > 0. {
            filters.push(format!("{prefix}setpts=PTS+round({offset:.6}/TB)"));
        }
        // FFmpeg's fade filter needs the full ramp. The timestamp offset
        // above resumes it at the span's position on the source clip.
        for pair in gain.points.windows(2) {
            let (start, from) = pair[0];
            let (stop, to) = pair[1];
            if from != to {
                let kind = if from < to { "in" } else { "out" };
                let duration = stop - start;
                // FFmpeg reads microseconds. A rounded d=0 would select its
                // default frame/sample count instead of a very short fade.
                filters.push(format!(
                    "{prefix}fade=t={kind}:st={:.6}:d={:.6}",
                    start.max(0.),
                    duration.max(0.000_001)
                ));
            }
        }
        if offset > 0. {
            filters.push(format!("{prefix}setpts=PTS-STARTPTS"));
        }
        // The fade filters run from silence to unity. The clip's own volume
        // sits between its fades. Pictures always peak at one.
        let level = gain.points.iter().map(|point| point.1).fold(0., f64::max);
        if level != 1. {
            filters.push(format!("volume={level:.6}"));
        }
        filters.join(",")
    }
}

fn playback_spans<'a>(rendered: &'a Rendered<'_>, track: &str) -> Vec<PlaybackSpan<'a>> {
    let cut = &*rendered.cut;
    cut.track_spans(track)
        .into_iter()
        .map(|(start_sec, end_sec, index)| {
            let clip = &cut.clips[index];
            let offset_sec = start_sec - clip.start_sec;
            let gains = match rendered.gains {
                Some(gains) => gains.get(&clip.id).cloned().unwrap_or_default(),
                None => vec![Gain {
                    points: clip.timing().gain_envelope(),
                    offset_sec: 0.,
                }],
            };
            PlaybackSpan {
                clip,
                start_sec,
                end_sec,
                gains: gains
                    .into_iter()
                    .map(|gain| Gain {
                        offset_sec: gain.offset_sec + offset_sec,
                        ..gain
                    })
                    .collect(),
            }
        })
        .collect()
}

// Quantize absolute boundaries once. Rounding each shot's length independently
// causes a visible drift against the audio over a long episode.
fn frame_at(time: f64) -> u64 {
    (24.0 * time).round() as u64
}

fn black_frames(count: u64, filters: &mut Vec<String>, labels: &mut Vec<String>) {
    if count == 0 {
        return;
    }
    let label = format!("vgap_{}", labels.len());
    filters.push(format!(
        "color=c=black:s=1920x1080:r=24,trim=end_frame={count},format=yuv420p[{label}]"
    ));
    labels.push(format!("[{label}]"));
}

/// Only shots with a composition need a compositor. The ordinary cuts keep
/// their single-input fast path. No layer audio is routed into A1 or A2.
fn compose_shot(
    root: &Path,
    span: &PlaybackSpan<'_>,
    frames: u64,
    cmd: &mut Command,
    filters: &mut Vec<String>,
    next: &mut usize,
) -> Result<String, String> {
    let duration = span.end_sec - span.start_sec;
    let mut background = format!("frame_{}", *next);
    filters.push(format!(
        "color=c=black:s=1920x1080:r=24,trim=end_frame={frames},format=yuv420p[{background}]"
    ));
    for layer in span.clip.resolved_layers() {
        let idx = *next;
        *next += 1;
        let source = crate::project::inside(root, &layer.asset_rel_path)?;
        cmd.arg("-i").arg(&source);
        let timing = if classify_media(&source) == Some(MediaKind::Image) {
            "trim=end_frame=1,setpts=PTS-STARTPTS".into()
        } else {
            let offset = span.in_sec() - layer.anchor_sec;
            let start = offset.max(0.0);
            let hold = (-offset).max(0.0);
            // Short overlays hold their last picture, including after a split.
            format!("setpts=PTS-STARTPTS,tpad=start_mode=clone:start_duration={hold:.3}:stop_mode=clone:stop=-1,trim=start={start:.6}:duration={duration:.6},setpts=PTS-STARTPTS,fps=24")
        };
        let factor = layer.scale / 100.0;
        let w = (960.0 * factor).round() as i32 * 2;
        let h = (540.0 * factor).round() as i32 * 2;
        let x = (19.2 * layer.x).round() as i32;
        let y = (10.8 * layer.y).round() as i32;
        filters.push(format!("[{idx}:v]{timing},scale={w}:{h}:force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1,format=yuva420p[fg_{idx}]"));
        let combined = format!("stack_{idx}");
        filters.push(format!("[{background}][fg_{idx}]overlay=x={x}-w/2:y={y}-h/2:eof_action=repeat:repeatlast=1:shortest=0[{combined}]"));
        background = combined;
    }
    Ok(format!("[{background}]"))
}

/// Renders a multi-track `CutTimeline` (V1 + A1/A2 with J-cut/L-cut overlap)
/// directly from original full-resolution source files via ffmpeg.
#[cfg(test)]
pub async fn export_cut_ffmpeg(
    project_root: &Path,
    cut: &CutTimeline,
    output_path: &Path,
    subtitles: Option<SubtitleTrack>,
) -> Result<(), String> {
    render_ffmpeg(project_root, &Rendered::cut(cut), output_path, subtitles).await
}

async fn render_ffmpeg(
    project_root: &Path,
    rendered: &Rendered<'_>,
    output_path: &Path,
    subtitles: Option<SubtitleTrack>,
) -> Result<(), String> {
    let v_clips = playback_spans(rendered, "v1");
    let a_clips: Vec<_> = rendered
        .cut
        .sound_tracks()
        .into_iter()
        .flat_map(|track| playback_spans(rendered, track))
        .collect();
    let end_frame = frame_at(rendered.duration_sec);

    if v_clips.is_empty() && a_clips.is_empty() {
        return Err("timeline is empty".to_string());
    }

    let mut cmd = quiet_cmd("ffmpeg");
    cmd.args(["-y", "-loglevel", "error"]);

    let mut filter_parts: Vec<String> = Vec::new();
    let mut input_idx = 0usize;

    // Build video chain (fills gaps with black frames so start_sec is exact)
    let mut v_concat_labels: Vec<String> = Vec::new();
    let mut cursor = 0;
    for span in &v_clips {
        let clip = span.clip;
        let start = frame_at(span.start_sec);
        let end = frame_at(span.end_sec);
        let frames = end - start;
        if frames == 0 {
            continue;
        }
        black_frames(
            start.saturating_sub(cursor),
            &mut filter_parts,
            &mut v_concat_labels,
        );
        cursor = end;
        let out = if !clip.composition.empty() {
            compose_shot(
                project_root,
                span,
                frames,
                &mut cmd,
                &mut filter_parts,
                &mut input_idx,
            )?
        } else {
            let abs = project_root.join(&clip.asset_rel_path);
            cmd.arg("-i").arg(abs);
            let label = format!("vc_{input_idx}");
            let end_sec = span.in_sec() + (span.end_sec - span.start_sec);
            filter_parts.push(format!(
                "[{input_idx}:v]trim=start={:.6}:end={:.6},setpts=PTS-STARTPTS,scale=1920:1080:force_original_aspect_ratio=decrease,pad=1920:1080:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=24,tpad=stop_mode=clone:stop=-1,trim=end_frame={frames},format=yuv420p[{label}]",
                span.in_sec(), end_sec
            ));
            input_idx += 1;
            format!("[{label}]")
        };
        // Fade the finished shot, including all overlays, to or from black.
        let fades = span.fade_filters();
        if fades.is_empty() {
            v_concat_labels.push(out);
        } else {
            let faded = format!("[faded_{input_idx}]");
            filter_parts.push(format!("{out}{fades}{faded}"));
            v_concat_labels.push(faded);
        }
    }

    // Match the monitor during audio-only acts and trailing voiceovers.
    black_frames(
        end_frame.saturating_sub(cursor),
        &mut filter_parts,
        &mut v_concat_labels,
    );

    // Build audio chains (adelay places each audio clip at exact start_sec for J-cut/L-cut!)
    let mut a_mix_labels: Vec<String> = Vec::new();
    for span in &a_clips {
        let abs = project_root.join(&span.clip.asset_rel_path);
        cmd.arg("-i").arg(abs);
        let label = format!("ac_{input_idx}");
        let end_sec = span.in_sec() + (span.end_sec - span.start_sec);
        let delay_ms = (span.start_sec.max(0.0) * 1000.0).round() as u64;
        // Gain belongs to the source clip, before timeline delay and mixing.
        let mut fades = span.fade_filters();
        if !fades.is_empty() {
            fades.push(',');
        }
        filter_parts.push(format!(
            "[{input_idx}:a]atrim=start={:.6}:end={:.6},asetpts=PTS-STARTPTS,{fades}adelay={delay_ms}|{delay_ms},aformat=sample_rates=48000:channel_layouts=stereo[{label}]",
            span.in_sec(), end_sec
        ));
        a_mix_labels.push(format!("[{label}]"));
        input_idx += 1;
    }

    // Keep the overlay alive until ffmpeg has consumed it. Positioning it last
    // preserves cue timing across shots, fades, audio-only sections and gaps.
    let mut overlay = None;
    if !v_concat_labels.is_empty() {
        let mut video = format!(
            "{}concat=n={}:v=1:a=0",
            v_concat_labels.join(""),
            v_concat_labels.len()
        );
        if let Some(track) = subtitles {
            let file =
                tokio::task::spawn_blocking(move || subtitle_render::overlay(&track, end_frame))
                    .await
                    .map_err(|e| e.to_string())??;
            cmd.args(["-f", "apng", "-i"]).arg(file.path());
            overlay = Some(file);
            video.push_str(&format!(
                ",settb=1/24[base];[{input_idx}:v]settb=1/24[captions];[base][captions]overlay=eof_action=repeat:repeatlast=1"
            ));
        }
        filter_parts.push(format!("{video}[vout]"));
    }

    if a_mix_labels.len() == 1 {
        filter_parts.push(format!("{}anull[aout]", a_mix_labels[0]));
    } else if a_mix_labels.len() > 1 {
        filter_parts.push(format!(
            "{}amix=inputs={}:duration=longest:normalize=0[aout]",
            a_mix_labels.join(""),
            a_mix_labels.len()
        ));
    }

    cmd.args(["-filter_complex", &filter_parts.join(";")]);

    if !v_concat_labels.is_empty() {
        cmd.args([
            "-map", "[vout]", "-c:v", "libx264", "-preset", "fast", "-crf", "18", "-pix_fmt",
            "yuv420p",
        ]);
    }
    if !a_mix_labels.is_empty() {
        cmd.args(["-map", "[aout]", "-c:a", "aac", "-b:a", "192k"]);
    }

    cmd.args(["-movflags", "+faststart"]).arg(output_path);

    let out = cmd
        .output()
        .await
        .map_err(|e| format!("ffmpeg export spawn failed: {e}"))?;
    drop(overlay);

    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr);
        return Err(format!("ffmpeg export error: {}", stderr.trim()));
    }
    Ok(())
}
