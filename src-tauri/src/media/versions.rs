//! All versions share the same program, subtitle projection and media probes.
//! Stage every result beside its destination before publishing any of them.
use super::{
    destination, prepare_master, render_ffmpeg, subtitle_render, subtitles, Rendered,
    SubtitleExport, SubtitleTrack,
};
use std::{
    collections::{HashMap, HashSet},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
};

#[derive(Debug, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct SubtitleVersion {
    pub format: SubtitleExport,
    pub languages: Vec<String>,
    pub name: String,
}

impl SubtitleExport {
    pub(super) fn extension(self) -> &'static str {
        match self {
            Self::Srt => "srt",
            Self::Burn | Self::None => "mp4",
        }
    }
}

impl SubtitleVersion {
    pub(crate) fn primary(format: SubtitleExport) -> Self {
        Self {
            format,
            languages: Vec::new(),
            name: String::new(),
        }
    }

    fn select(
        &self,
        primary: Option<&SubtitleTrack>,
        end: f64,
        cache: &mut HashMap<String, Arc<SubtitleTrack>>,
    ) -> Result<Vec<Arc<SubtitleTrack>>, String> {
        if self.format == SubtitleExport::None {
            if !self.languages.is_empty() {
                return Err("choose burn or srt to export subtitle languages".into());
            }
            return Ok(Vec::new());
        }
        let primary = primary.ok_or("missing subtitle snapshot")?;
        let defaults = [primary.language().to_owned()];
        let languages = if self.languages.is_empty() {
            &defaults[..]
        } else {
            &self.languages
        };
        let mut selected = Vec::new();
        let mut seen = HashSet::new();
        for code in languages {
            subtitles::validate_language(code)?;
            if !seen.insert(code) {
                return Err(format!("choose subtitle language '{code}' only once"));
            }
            if let Some(track) = cache.get(code) {
                selected.push(Arc::clone(track));
                continue;
            }
            let source = primary.track(code).ok_or_else(|| {
                format!("no '{code}' subtitles on this cut. Select an available language.")
            })?;
            let mut track = SubtitleTrack {
                style: source.style.clone(),
                cues: source.cues.clone(),
                language: Some(code.clone()),
                ..Default::default()
            };
            track.cues.retain_mut(|cue| {
                cue.start_sec = cue.start_sec.max(0.);
                cue.end_sec = cue.end_sec.min(end);
                cue.end_sec > cue.start_sec && !cue.text.trim().is_empty()
            });
            if track.cues.is_empty() {
                return Err(format!(
                    "no subtitles within this cut to export for '{code}'"
                ));
            }
            track
                .cues
                .sort_by(|a, b| a.start_sec.total_cmp(&b.start_sec));
            let track = Arc::new(track);
            cache.insert(code.clone(), Arc::clone(&track));
            selected.push(track);
        }
        Ok(selected)
    }

    fn filename(
        &self,
        directory: &Path,
        tracks: &[Arc<SubtitleTrack>],
        taken: &mut HashSet<String>,
    ) -> Result<PathBuf, String> {
        // Keep both the label and the language suffix portable across platforms.
        let mut stem = String::new();
        for c in self.name.chars() {
            if stem.len() >= 96 {
                break;
            }
            if c.is_alphanumeric() || c == '_' {
                stem.push(c);
            } else if !stem.is_empty() && !stem.ends_with('-') {
                stem.push('-');
            }
        }
        if stem.is_empty() {
            stem.push_str("Export");
        }
        if stem.ends_with('-') {
            stem.pop();
        }
        if tracks.is_empty() {
            if !stem.eq_ignore_ascii_case("clean") {
                stem.push_str("-clean");
            }
        } else {
            for track in tracks {
                if stem.len() + track.language().len() > 210 {
                    break;
                }
                stem.push('-');
                stem.push_str(track.language());
            }
        }
        let extension = self.format.extension();
        for i in 1..=10_000 {
            let name = if i == 1 {
                format!("{stem}.{extension}")
            } else {
                format!("{stem}-{i}.{extension}")
            };
            let dest = directory.join(&name);
            if !dest
                .try_exists()
                .map_err(|e| format!("{}: {e}", dest.display()))?
                && !dest.is_symlink()
                && taken.insert(name.to_lowercase())
            {
                return Ok(dest);
            }
        }
        Err(format!(
            "choose another name for '{stem}' or an empty output folder"
        ))
    }
}

pub(super) async fn export(
    root: &Path,
    rendered: &Rendered<'_>,
    path: &Path,
    overwrite: bool,
    versions: &[SubtitleVersion],
    cancelled: &AtomicBool,
) -> Result<Vec<PathBuf>, String> {
    if versions.is_empty() || versions.len() > 32 {
        return Err("choose between 1 and 32 export versions".into());
    }
    let batch = versions.len() > 1;
    if batch && !path.is_dir() {
        return Err("choose an existing output folder for multiple versions".into());
    }
    let overwrite = overwrite && !batch;
    let primary = versions
        .iter()
        .any(|v| v.format != SubtitleExport::None)
        .then(|| subtitles::effective(root, &rendered.cut));
    let mut cache = HashMap::new();
    let mut taken = HashSet::new();
    let mut destinations = Vec::new();
    let mut jobs = Vec::new();
    let check = || {
        if cancelled.load(Ordering::Relaxed) {
            Err("export stopped because the project closed")
        } else {
            Ok(())
        }
    };
    for (i, version) in versions.iter().enumerate() {
        check()?;
        let tracks = version
            .select(primary.as_ref(), rendered.duration_sec, &mut cache)
            .map_err(|e| format!("Version {}: {e}", i + 1))?;
        let output = if batch {
            version.filename(path, &tracks, &mut taken)?
        } else {
            path.to_owned()
        };
        let dest = destination(root, &rendered.cut, &output, overwrite, version.format)
            .map_err(|e| format!("{}: {e}", output.display()))?;
        let tmp = tempfile::Builder::new()
            .prefix(".mitty-export-")
            .suffix(&format!(".{}", version.format.extension()))
            .tempfile_in(dest.parent().ok_or("missing output folder")?)
            .map_err(|e| format!("cannot write {}: {e}", dest.display()))?
            .into_temp_path();
        destinations.push(dest);
        jobs.push((version.format, tracks, tmp));
    }
    drop(primary);
    drop(cache);
    // SRT-only exports work without media, a decoder or installed fonts.
    let master = if versions.iter().any(|v| v.format != SubtitleExport::Srt) {
        Some(prepare_master(root, rendered, &destinations).await?)
    } else {
        None
    };
    for ((format, tracks, tmp), dest) in jobs.iter().zip(&destinations) {
        check()?;
        match format {
            SubtitleExport::Srt => tokio::fs::write(tmp, subtitle_render::srt(tracks))
                .await
                .map_err(|e| format!("cannot write {}: {e}", dest.display()))?,
            _ => render_ffmpeg(
                root,
                master.as_ref().ok_or("missing media snapshot")?,
                tmp,
                tracks.clone(),
            )
            .await
            .map_err(|e| format!("{}: {e}", dest.display()))?,
        }
    }
    check()?;
    for ((_, _, tmp), dest) in jobs.into_iter().zip(&destinations) {
        if overwrite {
            tmp.persist(dest)
        } else {
            tmp.persist_noclobber(dest)
        }
        .map_err(|e| format!("cannot save {}: {e}", dest.display()))?;
    }
    Ok(destinations)
}

#[cfg(test)]
mod tests;
