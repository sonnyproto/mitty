//! Old projects stored episode originals alongside act documents. Keep those
//! originals reachable throughout the move, including if native Trash fails.
use super::ProjectRuntime;
use crate::{media, models::EpisodeInfo, project};
use std::{
    collections::BTreeMap,
    fs,
    path::{Path, PathBuf},
    sync::Arc,
};
use walkdir::WalkDir;

#[derive(PartialEq)]
struct FileState {
    size: u64,
    modified: std::time::SystemTime,
    #[cfg(unix)]
    inode: u64,
}

/// Inspect the filesystem, not just indexed files. Watcher events may still
/// be queued, and two takes with different extensions can share one sidecar.
fn media_files(root: &Path, act: &Path) -> Result<BTreeMap<PathBuf, FileState>, String> {
    let mut files = BTreeMap::new();
    let tree = WalkDir::new(act)
        .follow_root_links(false)
        .into_iter()
        .filter_entry(|e| {
            e.path()
                .strip_prefix(root)
                .is_ok_and(|rel| !media::should_ignore_path(rel))
        });
    for entry in tree {
        let entry = entry.map_err(|e| format!("Cannot inspect act media: {e}"))?;
        if entry.file_type().is_symlink() {
            return Err(format!(
                "Cannot preserve a redirected path: {}",
                entry.path().display()
            ));
        }
        let path = entry.path();
        if entry.file_type().is_file()
            && (media::classify_media(path).is_some()
                || path
                    .extension()
                    .is_some_and(|ext| ext.eq_ignore_ascii_case("srt")))
        {
            let file = path.strip_prefix(act).map_err(|e| e.to_string())?;
            project::check_relative(
                &file
                    .to_str()
                    .ok_or("Invalid media filename")?
                    .replace(std::path::MAIN_SEPARATOR, "/"),
            )?;
            let meta = entry.metadata().map_err(|e| e.to_string())?;
            files.insert(
                file.to_owned(),
                FileState {
                    size: meta.len(),
                    modified: meta.modified().map_err(|e| e.to_string())?,
                    #[cfg(unix)]
                    inode: std::os::unix::fs::MetadataExt::ino(&meta),
                },
            );
        }
    }
    Ok(files)
}

impl ProjectRuntime {
    pub(crate) fn trash_act_preserving_media(
        self: &Arc<Self>,
        ep: &EpisodeInfo,
        act: &str,
        trash: impl FnOnce() -> Result<(), String>,
    ) -> Result<(), String> {
        let old = project::act_dir(ep, act);
        let source = project::inside(&self.root, &old)?;
        let files = media_files(&self.root, &source)?;
        if files.is_empty() && !self.board()?.contains_prefix(&old) {
            return trash();
        }

        self.verify_documents()?;
        let pool = project::inside(&self.root, &project::pool_dir(ep))?;
        fs::create_dir_all(&pool).map_err(|e| format!("Cannot open Generation Pool: {e}"))?;
        // A fresh folder preserves nested names and sidecar relationships,
        // even after deleting successive acts with the same name.
        let archive = tempfile::Builder::new()
            .prefix("from-act-")
            .tempdir_in(&pool)
            .map_err(|e| format!("Cannot preserve act media: {e}"))?;
        let new = self
            .normalize_rel_path(archive.path())
            .ok_or("Invalid pool folder")?;
        if self.board()?.contains_prefix(&new) {
            return Err("Generation Pool folder already in use. Try again.".into());
        }
        for file in files.keys() {
            let from = source.join(file);
            let to = archive.path().join(file);
            fs::create_dir_all(to.parent().ok_or("Invalid media folder")?)
                .map_err(|e| e.to_string())?;
            // Hard links cost no second copy of a movie. Filesystems without
            // that facility must finish the copy before any document changes.
            if fs::hard_link(&from, &to).is_err() {
                let mut input = fs::File::open(&from).map_err(|e| e.to_string())?;
                let mut output = fs::File::create_new(&to).map_err(|e| e.to_string())?;
                std::io::copy(&mut input, &mut output)
                    .map_err(|e| format!("Cannot preserve {}: {e}", from.display()))?;
            }
        }
        // Keep both paths available to documents while references are being
        // changed. A failed rollback must never discard a referenced original.
        let archive = archive.keep();
        let result = self.relocate_prefix(&old, &new).and_then(|_| {
            if media_files(&self.root, &source)? != files {
                return Err("Act media changed during deletion. Refresh and try again.".into());
            }
            trash()
        });
        if let Err(error) = result {
            if media_files(&self.root, &source).is_ok_and(|now| now == files)
                && self.relocate_prefix(&new, &old).is_ok()
            {
                // Remove only the temporary links/copies made above. Leave an
                // archive intact if its originals or the rollback are in doubt.
                for file in files.keys() {
                    let _ = fs::remove_file(archive.join(file));
                    for dir in file.ancestors().skip(1) {
                        let _ = fs::remove_dir(archive.join(dir));
                    }
                }
                let _ = fs::remove_dir(archive);
                return Err(error);
            }
            return Err(format!(
                "{error}. Media retained in {new}. Refresh the project."
            ));
        }
        Ok(())
    }
}
