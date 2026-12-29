//! The mitty:// protocol exposes bounded original video ranges and derived media.
use super::AppState;
use crate::{
    manifest, media,
    models::{self, Asset},
    project,
    worker::ProjectRuntime,
};
use std::{
    fs::File,
    io::{Read, Seek, SeekFrom},
    path::PathBuf,
};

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

pub(crate) fn serve_media(
    state: &AppState,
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

    // mitty://localhost/<project key>/(thumb|audio|video)/<cache filename or video key>
    let path_str = request.uri().path().trim_start_matches('/');
    let mut parts = path_str.split('/');
    let Some(rt) = parts.next().and_then(|key| state.media_project(key)) else {
        return not_found();
    };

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

#[cfg(test)]
mod tests;
