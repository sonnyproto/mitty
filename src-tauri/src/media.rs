use crate::models::{CutTimeline, MediaKind};
use serde::Deserialize;
use std::path::Path;
use tokio::process::Command;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[allow(unused_mut)]
fn quiet_cmd(program: &str) -> Command {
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
        cmd.args([
            "-frames:v",
            "1",
            "-vf",
            scale,
            "-q:v",
            "4",
            "-f",
            "image2",
        ]);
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

/// Extracts 64 normalized peak bars (0.05..1.0) for lightweight waveform rendering.
pub async fn extract_waveform(src: &Path, bars: usize) -> Option<Vec<f32>> {
    let out = quiet_cmd("ffmpeg")
        .args(["-v", "error", "-i"])
        .arg(src)
        .args(["-vn", "-ac", "1", "-ar", "2000", "-f", "f32le", "-"])
        .output()
        .await
        .ok()?;

    if !out.status.success() || out.stdout.len() < 4 {
        return None;
    }

    let sample_count = out.stdout.len() / 4;
    if sample_count == 0 {
        return None;
    }

    let mut peaks = vec![0.0f32; bars];
    let step = (sample_count as f64 / bars as f64).max(1.0);
    let mut max_peak = 0.001f32;

    for (b, slot) in peaks.iter_mut().enumerate() {
        let start = (b as f64 * step) as usize;
        let end = (((b + 1) as f64 * step) as usize)
            .min(sample_count)
            .max(start + 1);
        let mut local_max = 0.0f32;
        for idx in start..end.min(sample_count) {
            let offset = idx * 4;
            let val = f32::from_le_bytes([
                out.stdout[offset],
                out.stdout[offset + 1],
                out.stdout[offset + 2],
                out.stdout[offset + 3],
            ])
            .abs();
            if val.is_finite() && val > local_max {
                local_max = val;
            }
        }
        *slot = local_max;
        if local_max > max_peak {
            max_peak = local_max;
        }
    }

    Some(
        peaks
            .into_iter()
            .map(|p| ((p / max_peak).clamp(0.06, 1.0) * 100.0).round() / 100.0)
            .collect(),
    )
}

pub async fn generate_proxy(src: &Path, dst: &Path) -> Result<(), String> {
    if let Ok(meta) = tokio::fs::metadata(dst).await {
        if meta.len() > 0 {
            return Ok(());
        }
    }

    let tmp = dst.with_extension("tmp.mp4");
    let scale = "scale=trunc(min(960\\,iw)/2)*2:trunc(min(540\\,ih)/2)*2:force_original_aspect_ratio=decrease,pad=ceil(iw/2)*2:ceil(ih/2)*2";

    #[cfg(target_os = "macos")]
    {
        let hw_out = quiet_cmd("ffmpeg")
            .args(["-y", "-loglevel", "error", "-i"])
            .arg(src)
            .args([
                "-vf",
                scale,
                "-c:v",
                "h264_videotoolbox",
                "-b:v",
                "1200k",
                "-g",
                "15",
                "-pix_fmt",
                "yuv420p",
                "-c:a",
                "aac",
                "-b:a",
                "96k",
                "-movflags",
                "+faststart",
                "-f",
                "mp4",
            ])
            .arg(&tmp)
            .output()
            .await;

        if let Ok(out) = hw_out {
            if out.status.success() {
                if let Ok(meta) = tokio::fs::metadata(&tmp).await {
                    if meta.len() > 0 {
                        tokio::fs::rename(&tmp, dst)
                            .await
                            .map_err(|e| format!("proxy rename failed: {e}"))?;
                        return Ok(());
                    }
                }
            }
        }
        let _ = tokio::fs::remove_file(&tmp).await;
    }

    let sw_out = quiet_cmd("ffmpeg")
        .args(["-y", "-loglevel", "error", "-i"])
        .arg(src)
        .args([
            "-vf",
            scale,
            "-c:v",
            "libx264",
            "-preset",
            "ultrafast",
            "-crf",
            "28",
            "-g",
            "15",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
            "-b:a",
            "96k",
            "-movflags",
            "+faststart",
            "-f",
            "mp4",
        ])
        .arg(&tmp)
        .output()
        .await
        .map_err(|e| format!("ffmpeg proxy spawn failed: {e}"))?;

    if !sw_out.status.success() {
        let _ = tokio::fs::remove_file(&tmp).await;
        let stderr = String::from_utf8_lossy(&sw_out.stderr);
        return Err(format!("ffmpeg proxy error: {}", stderr.trim()));
    }

    tokio::fs::rename(&tmp, dst)
        .await
        .map_err(|e| format!("proxy rename failed: {e}"))?;
    Ok(())
}

/// Renders a multi-track `CutTimeline` (V1 + A1/A2 with J-cut/L-cut overlap)
/// directly from original full-resolution source files via ffmpeg.
pub async fn export_cut_ffmpeg(
    project_root: &Path,
    cut: &CutTimeline,
    output_path: &Path,
) -> Result<(), String> {
    let mut v_clips: Vec<_> = cut.clips.iter().filter(|c| c.track == "v1").collect();
    v_clips.sort_by(|a, b| a.start_sec.total_cmp(&b.start_sec));
    let a_clips: Vec<_> = cut
        .clips
        .iter()
        .filter(|c| c.track == "a1" || c.track == "a2")
        .collect();

    if v_clips.is_empty() && a_clips.is_empty() {
        return Err("timeline is empty".to_string());
    }

    let mut cmd = quiet_cmd("ffmpeg");
    cmd.args(["-y", "-loglevel", "error"]);

    let mut filter_parts: Vec<String> = Vec::new();
    let mut input_idx = 0usize;

    // Build video chain (fills gaps with black frames so start_sec is exact)
    let mut v_concat_labels: Vec<String> = Vec::new();
    let mut cursor = 0.0f64;

    for clip in &v_clips {
        let gap = clip.start_sec - cursor;
        if gap > 0.04 {
            let label = format!("vgap_{}", v_concat_labels.len());
            filter_parts.push(format!(
                "color=c=black:s=1920x1080:r=24:d={gap:.3},format=yuv420p[{label}]"
            ));
            v_concat_labels.push(format!("[{label}]"));
        }
        let abs = project_root.join(&clip.asset_rel_path);
        cmd.arg("-i").arg(abs);
        let label = format!("vc_{input_idx}");
        let end_sec = clip.in_sec + clip.duration_sec;
        filter_parts.push(format!(
            "[{input_idx}:v]trim=start={:.3}:end={:.3},setpts=PTS-STARTPTS,scale=1920:1080:force_original_aspect_ratio=decrease,pad=1920:1080:(ow-iw)/2:(oh-ih)/2,fps=24,format=yuv420p[{label}]",
            clip.in_sec, end_sec
        ));
        v_concat_labels.push(format!("[{label}]"));
        cursor = clip.start_sec + clip.duration_sec;
        input_idx += 1;
    }

    // Build audio chains (adelay places each audio clip at exact start_sec for J-cut/L-cut!)
    let mut a_mix_labels: Vec<String> = Vec::new();
    for clip in &a_clips {
        let abs = project_root.join(&clip.asset_rel_path);
        cmd.arg("-i").arg(abs);
        let label = format!("ac_{input_idx}");
        let end_sec = clip.in_sec + clip.duration_sec;
        let delay_ms = (clip.start_sec.max(0.0) * 1000.0).round() as u64;
        filter_parts.push(format!(
            "[{input_idx}:a]atrim=start={:.3}:end={:.3},asetpts=PTS-STARTPTS,adelay={delay_ms}|{delay_ms},aformat=sample_rates=48000:channel_layouts=stereo[{label}]",
            clip.in_sec, end_sec
        ));
        a_mix_labels.push(format!("[{label}]"));
        input_idx += 1;
    }

    if !v_concat_labels.is_empty() {
        filter_parts.push(format!(
            "{}concat=n={}:v=1:a=0[vout]",
            v_concat_labels.join(""),
            v_concat_labels.len()
        ));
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
            "-map",
            "[vout]",
            "-c:v",
            "libx264",
            "-preset",
            "fast",
            "-crf",
            "18",
            "-pix_fmt",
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

    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr);
        return Err(format!("ffmpeg export error: {}", stderr.trim()));
    }
    Ok(())
}
