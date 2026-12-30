//! A sidebar move may replace two parent cuts and the episode order. Stage
//! both directions before publishing, under the runtime's document lock.
use super::*;
use std::io::Write;
use tempfile::{NamedTempFile, TempDir};

fn contents(path: &Path) -> Result<Option<Vec<u8>>, String> {
    match path.symlink_metadata() {
        Ok(meta) if meta.is_file() => fs::read(path).map(Some).map_err(|e| e.to_string()),
        Ok(_) => Err(format!("Expected a regular file at {}", path.display())),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}

fn stage(path: &Path, bytes: &[u8]) -> Result<NamedTempFile, String> {
    let mut file = NamedTempFile::new_in(path.parent().ok_or("Missing clip directory")?)
        .map_err(|e| e.to_string())?;
    file.write_all(bytes).map_err(|e| e.to_string())?;
    Ok(file)
}

pub(super) struct Change {
    path: PathBuf,
    old: Option<Vec<u8>>,
    new: Vec<u8>,
    pending: NamedTempFile,
    rollback: Option<NamedTempFile>,
}

impl Change {
    fn prepare(path: PathBuf, old: Option<Vec<u8>>, new: Vec<u8>) -> Result<Self, String> {
        let pending = stage(&path, &new)?;
        let rollback = old.as_ref().map(|old| stage(&path, old)).transpose()?;
        Ok(Self {
            path,
            old,
            new,
            pending,
            rollback,
        })
    }

    pub(super) fn cut(
        path: PathBuf,
        state: &SharedCutState,
        cut: &CutTimeline,
    ) -> Result<Self, String> {
        let old = contents(&path)?;
        let text =
            std::str::from_utf8(old.as_deref().unwrap_or_default()).map_err(|e| e.to_string())?;
        if manifest::parse_cut(&path, text)? != *state.cut {
            return Err(conflict());
        }
        edit::validate(cut)?;
        Self::prepare(path, old, manifest::cut_text(cut)?.into_bytes())
    }

    pub(super) fn order(root: &Path, ep: &EpisodeInfo, order: &[String]) -> Result<Self, String> {
        let path = sequence::order_path(root, ep)?;
        let old = contents(&path)?;
        if sequence::ordered(root, ep)? != ep.acts {
            return Err(conflict());
        }
        let mut json = serde_json::to_vec_pretty(order).map_err(|e| e.to_string())?;
        json.push(b'\n');
        Self::prepare(path, old, json)
    }
}

pub(super) struct Folder {
    path: PathBuf,
    staged: TempDir,
}

impl Folder {
    pub(super) fn prepare(path: PathBuf, cut: &CutTimeline) -> Result<Self, String> {
        let staged = tempfile::tempdir_in(path.parent().ok_or("Missing clips directory")?)
            .map_err(|e| e.to_string())?;
        fs::create_dir(staged.path().join("generations")).map_err(|e| e.to_string())?;
        fs::File::create_new(staged.path().join("draft.md")).map_err(|e| e.to_string())?;
        manifest::save_cut_file(&staged.path().join("cut.yaml"), cut)?;
        Ok(Self { path, staged })
    }

    fn publish(self) -> Result<(), String> {
        if self.path.try_exists().map_err(|e| e.to_string())? || self.path.is_symlink() {
            return Err(conflict());
        }
        fs::rename(self.staged.path(), &self.path).map_err(|e| e.to_string())?;
        let _ = self.staged.keep();
        Ok(())
    }
}

pub(super) fn commit(files: Vec<Change>, folder: Option<Folder>) -> Result<(), String> {
    let mut done = Vec::new();
    let result = (|| {
        for Change {
            path,
            old,
            new,
            pending,
            rollback,
        } in files
        {
            if contents(&path)? != old {
                return Err(conflict());
            }
            if old.is_some() {
                pending.persist(&path)
            } else {
                pending.persist_noclobber(&path)
            }
            .map_err(|e| format!("Cannot replace {}: {e}", path.display()))?;
            done.push((path, new, rollback));
        }
        if let Some(folder) = folder {
            folder.publish()?;
        }
        Ok(())
    })();
    if let Err(error) = result {
        let mut failures = vec![];
        for (path, new, rollback) in done.into_iter().rev() {
            // Never revert a file another editor changed in the meantime.
            let restored = contents(&path).is_ok_and(|now| now == Some(new))
                && match rollback {
                    Some(file) => file.persist(&path).is_ok(),
                    None => fs::remove_file(&path).is_ok(),
                };
            if !restored {
                failures.push(path.display().to_string());
            }
        }
        if !failures.is_empty() {
            return Err(format!(
                "{error} Could not restore {}.",
                failures.join(", ")
            ));
        }
        return Err(error);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_conflict_on_the_second_parent_rolls_back_the_first_verbatim() {
        let dir = tempfile::tempdir().unwrap();
        let first = dir.path().join("parent.yaml");
        let second = dir.path().join("other.yaml");
        let group = dir.path().join("clip-03");
        let before = b"# exact original\nclips: []\n";
        fs::write(&first, before).unwrap();
        let files = [&first, &second]
            .into_iter()
            .map(|path| {
                Change::prepare(path.clone(), contents(path).unwrap(), b"new cut".to_vec()).unwrap()
            })
            .collect();
        let folder = Folder::prepare(group.clone(), &CutTimeline::default()).unwrap();
        fs::write(&second, b"external edit").unwrap();
        assert!(commit(files, Some(folder)).is_err());
        assert_eq!(fs::read(&first).unwrap(), before);
        assert_eq!(fs::read(&second).unwrap(), b"external edit");
        assert!(!group.exists());
        assert_eq!(dir.path().read_dir().unwrap().count(), 2);
    }
}
