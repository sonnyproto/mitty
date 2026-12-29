//! Desktop project operations. Never accept an arbitrary path from the WebView.
use crate::{
    media, models::ProjectSnapshot, notes, project, sequence::Target, worker::ProjectRuntime,
};
use serde::Deserialize;
use std::{path::Path, sync::Arc, time::SystemTime};

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum Item {
    Memory {
        path: String,
        folder: bool,
        legacy: bool,
    },
    Character {
        name: String,
    },
    Location {
        name: String,
    },
    Prop {
        name: String,
    },
    Episode {
        episode: String,
    },
    Act {
        episode: String,
        act: String,
        implicit: bool,
    },
    Asset {
        id: String,
    },
}

#[derive(PartialEq)]
struct Candidate {
    rel: String,
    folder: bool,
    modified: SystemTime,
    #[cfg(unix)]
    inode: u64,
}

impl Item {
    fn resolve(&self, rt: &ProjectRuntime) -> Result<Candidate, String> {
        let root = &rt.root;
        let (rel, folder) = match self {
            Self::Memory {
                path,
                folder,
                legacy,
            } => {
                let rel = if *legacy && path == notes::LEGACY {
                    path.clone()
                } else {
                    format!("{}/{path}", notes::DIR)
                };
                if notes::resolve(root, path)? != root.join(&rel) {
                    return Err("The note moved. Refresh the project and try again.".into());
                }
                (rel, *folder)
            }
            Self::Character { name } | Self::Location { name } | Self::Prop { name } => {
                project::check_name(name)?;
                let rel = match self {
                    Self::Character { .. } => format!("assets/characters/{name}"),
                    Self::Location { .. } => project::location_dir(root, name)?,
                    _ => format!("assets/props/{name}"),
                };
                (rel, true)
            }
            Self::Episode { episode } => {
                let structure = rt.structure()?;
                let ep = project::episode(&structure, Some(episode))?;
                if ep.implicit_root || structure.episodes.len() <= 1 {
                    return Err("Keep at least one episode in the project.".into());
                }
                (format!("episodes/{}", ep.id), true)
            }
            Self::Act {
                episode,
                act,
                implicit,
            } => {
                let ep = project::episode(&rt.structure()?, Some(episode))?;
                project::act(&ep, Some(act))?;
                if ep.implicit_root != *implicit || ep.acts.len() <= 1 {
                    return Err("Keep at least one act in each episode.".into());
                }
                (project::act_dir(&ep, act), true)
            }
            Self::Asset { id } => {
                let asset = rt
                    .db
                    .get_asset(id)?
                    .ok_or("Asset no longer indexed. Refresh the project.")?;
                crate::ideas::require_production(&asset.rel_path)?;
                let rel = Path::new(&asset.rel_path);
                if media::should_ignore_path(rel) || media::classify_media(rel).is_none() {
                    return Err("Only an indexed media file can be removed here.".into());
                }
                (asset.rel_path, false)
            }
        };
        let absolute = project::inside(root, &rel)?;
        let meta = absolute
            .symlink_metadata()
            .map_err(|e| format!("Cannot open {rel}: {e}"))?;
        if (folder && !meta.is_dir()) || (!folder && !meta.is_file()) {
            return Err(format!("{rel} changed type. Refresh the project."));
        }
        let resolved = dunce::canonicalize(&absolute).map_err(|e| e.to_string())?;
        let base = dunce::canonicalize(root).map_err(|e| e.to_string())?;
        if resolved != base.join(&rel) {
            return Err(format!("Refusing to move redirected path: {rel}"));
        }
        Ok(Candidate {
            rel,
            folder,
            modified: meta.modified().map_err(|e| e.to_string())?,
            #[cfg(unix)]
            inode: std::os::unix::fs::MetadataExt::ino(&meta),
        })
    }

    fn message(&self, rel: &str) -> String {
        let destination = if cfg!(target_os = "macos") {
            "the system Trash"
        } else {
            "the project Trash (.mitty/trash/)"
        };
        let details = match self {
            Self::Character { name } =>
                return format!("Move character “{name}” to {destination}?\n\nThe profile, images, voices, and all other files and subfolders will move together.\n\n{rel}"),
            Self::Location { .. } | Self::Prop { .. } =>
                "This includes the profile, all media and every subfolder.",
            Self::Episode { .. } =>
                "This includes all Generation Pools, descriptions, drafts, storyboards, cuts and all subfolders inside this episode.",
            Self::Act { .. } =>
                "The clip’s description, draft, storyboard, cut and subfolders will move together. Generation Pool media and subtitles stay in the episode. Unreferenced files appear in Unassigned.",
            Self::Memory { folder: true, .. } =>
                "This includes every note, attachment and subfolder inside this folder.",
            Self::Asset { .. } => "This moves the original media file. Separate subtitle files stay in place.",
            _ => "This moves the original file.",
        };
        format!("Move “{rel}” to {destination}?\n\n{details}")
    }
}

impl Candidate {
    // Documents inside the folder move with it. Surviving ones need their media.
    fn check_references(&self, rt: &ProjectRuntime) -> Result<(), String> {
        let includes = |path: &str| {
            path == self.rel || (self.folder && Path::new(path).starts_with(&self.rel))
        };
        for ep in rt.structure()?.episodes {
            rt.check_episode(&ep.id, ep.implicit_root)?;
            if !ep.implicit_root && includes(&format!("episodes/{}", ep.id)) {
                continue;
            }
            for target in Target::editable(&ep) {
                let label = match &target {
                    Target::Act(name) if includes(&project::act_dir(&ep, name)) => continue,
                    Target::Act(name) => format!("{} / {name}", ep.id),
                    _ => format!("{} / Original", ep.id),
                };
                if let Target::Act(act) = &target {
                    if crate::storyboard::Storyboard::read(&rt.root, &ep, act)?
                        .images()
                        .any(includes)
                    {
                        return Err(format!("This item is used in the {label} storyboard. Remove or replace that image first."));
                    }
                }
                let cut = target.read(&rt.root, &ep)?;
                for clip in cut.clips {
                    if includes(&clip.asset_rel_path)
                        || clip
                            .composition
                            .layers
                            .iter()
                            .any(|layer| includes(&layer.asset_rel_path))
                    {
                        return Err(format!("This item is used in the {label} cut. Remove or replace that clip or layer first."));
                    }
                }
            }
        }
        Ok(())
    }
}

#[cfg(target_os = "macos")]
fn move_to_trash(root: &Path, item: &Candidate) -> Result<(), String> {
    use objc2_foundation::{NSFileManager, NSURL};
    let path = root.join(&item.rel);
    let url = if item.folder {
        NSURL::from_directory_path(&path)
    } else {
        NSURL::from_file_path(&path)
    }
    .filter(|url| url.to_file_path().as_ref() == Some(&path))
    .ok_or("Cannot represent the selected path in the system Trash.")?;
    NSFileManager::defaultManager()
        .trashItemAtURL_resultingItemURL_error(&url, None)
        .map_err(|e| format!("Could not move {} to Trash: {e}", item.rel))
}

pub(crate) fn keep_in_project_trash(root: &Path, rel: &str) -> Result<(), String> {
    // Same-volume rename, never copy-and-remove. Preserve the original relative
    // path under a unique folder so repeated deletions can be restored by hand.
    let bin = root.join(".mitty/trash");
    if bin.is_symlink() {
        return Err("The project Trash cannot be a symbolic link.".into());
    }
    let dest = bin.join(uuid::Uuid::new_v4().to_string()).join(rel);
    std::fs::create_dir_all(dest.parent().unwrap()).map_err(|e| e.to_string())?;
    std::fs::rename(root.join(rel), dest).map_err(|e| format!("Cannot move to project Trash: {e}"))
}

#[cfg(any(test, not(target_os = "macos")))]
fn project_trash(root: &Path, item: &Candidate) -> Result<(), String> {
    keep_in_project_trash(root, &item.rel)
}

#[cfg(not(target_os = "macos"))]
use project_trash as move_to_trash;

impl ProjectRuntime {
    fn project_guard(
        &self,
        expected: &str,
    ) -> Result<std::sync::MutexGuard<'_, crate::cut_history::CutHistory>, String> {
        if self.root != Path::new(expected) || !self.root.is_dir() || self.root.is_symlink() {
            return Err("The active project changed or is unavailable.".into());
        }
        project::check_private_dirs(&self.root)?;
        self.edit_lock()
    }

    pub fn rescan(self: &Arc<Self>, expected: &str) -> Result<ProjectSnapshot, String> {
        let _guard = self.project_guard(expected)?;
        self.full_scan(self.stats().watching)?;
        self.snapshot()
    }

    pub fn trash(
        self: &Arc<Self>,
        expected: &str,
        target: &Item,
        confirm: impl FnOnce(String) -> bool,
    ) -> Result<Option<ProjectSnapshot>, String> {
        self.trash_with(expected, target, confirm, move_to_trash)
    }

    fn trash_with(
        self: &Arc<Self>,
        expected: &str,
        target: &Item,
        confirm: impl FnOnce(String) -> bool,
        move_item: impl FnOnce(&Path, &Candidate) -> Result<(), String>,
    ) -> Result<Option<ProjectSnapshot>, String> {
        let before = {
            let _guard = self.project_guard(expected)?;
            target.resolve(self)?
        };
        // Do not hold the writer lock across a modal dialog.
        if !confirm(target.message(&before.rel)) {
            return Ok(None);
        }
        let _guard = self.project_guard(expected)?;
        if target.resolve(self)? != before {
            return Err(
                "The item changed during confirmation. Refresh the project and try again.".into(),
            );
        }
        let remove = || {
            if !matches!(target, Item::Memory { .. }) {
                before.check_references(self)?;
            }
            if target.resolve(self)? != before {
                return Err("The item changed. Refresh the project and try again.".into());
            }
            move_item(&self.root, &before)
        };
        if let Item::Act {
            episode,
            act,
            implicit,
        } = target
        {
            let ep = self.resolve_episode(Some(episode), Some(*implicit))?;
            self.trash_act_preserving_media(&ep, act, remove)?;
        } else {
            remove()?;
        }
        self.forget_pool(&before.rel, before.folder)
            .and_then(|_| self.full_scan(self.stats().watching))
            .and_then(|_| self.snapshot())
            .map(Some)
            .map_err(|e| format!("Moved to Trash. Refresh the project to retry the scan: {e}"))
    }
}

#[cfg(test)]
mod pool_tests;

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    struct Fixture {
        rt: Arc<ProjectRuntime>,
        root: String,
        _temp: tempfile::TempDir,
    }

    impl Fixture {
        fn new() -> Self {
            let temp = tempfile::tempdir().unwrap();
            let path = dunce::canonicalize(temp.path()).unwrap();
            project::init(&path).unwrap();
            let lease = ProjectRuntime::try_lease(&path).unwrap().unwrap();
            let rt = ProjectRuntime::open(path.clone(), None, lease).unwrap();
            Self {
                rt,
                root: path.to_str().unwrap().into(),
                _temp: temp,
            }
        }

        fn write(&self, name: &str) {
            let file = self.rt.root.join(name);
            fs::create_dir_all(file.parent().unwrap()).unwrap();
            fs::write(file, name).unwrap();
        }

        // Keep every test inside its temporary project, including the Trash.
        fn trash(&self, target: &Item) -> Result<ProjectSnapshot, String> {
            self.rt
                .trash_with(&self.root, target, |_| true, project_trash)
                .map(|snapshot| snapshot.unwrap())
        }
    }

    fn memory(path: &str, folder: bool) -> Item {
        Item::Memory {
            path: path.into(),
            folder,
            legacy: false,
        }
    }

    #[test]
    fn nested_notes_can_be_cancelled_moved_and_recovered_as_a_folder() {
        let f = Fixture::new();
        let note = "memory/world/early/ideas/test.md";
        f.write(note);
        f.write("memory/world/early/cover.png");
        f.write("memory/world/early-2/keep.md");
        let folder = memory("world/early", true);
        let cancelled =
            f.rt.trash_with(
                &f.root,
                &folder,
                |msg| {
                    assert!(msg.contains("memory/world/early") && msg.contains("subfolder"));
                    false
                },
                project_trash,
            )
            .unwrap();
        assert!(cancelled.is_none());
        assert!(f.rt.root.join(note).exists());
        let snapshot = f.trash(&folder).unwrap();
        assert!(!f.rt.root.join("memory/world/early").exists());
        assert!(f.rt.root.join("memory/world/early-2/keep.md").exists());
        let trashed =
            f.rt.root
                .join(".mitty/trash")
                .read_dir()
                .unwrap()
                .next()
                .unwrap()
                .unwrap()
                .path();
        assert_eq!(fs::read_to_string(trashed.join(note)).unwrap(), note);
        assert!(trashed.join("memory/world/early/cover.png").is_file());
        assert!(snapshot.assets.is_empty());
    }

    #[test]
    fn refresh_and_character_trash_keep_profiles_and_media_together() {
        let f = Fixture::new();
        let owner = "assets/characters/Pilot";
        for file in ["profile.md", "visuals/face.png", "voices/sample.wav"] {
            f.write(&format!("{owner}/{file}"));
        }
        f.write("assets/props/Pilot/profile.md");
        let before = f.rt.rescan(&f.root).unwrap();
        assert_eq!(before.assets.len(), 2);
        assert_eq!(before.structure.characters, ["Pilot"]);
        let target = Item::Character {
            name: "Pilot".into(),
        };
        let after =
            f.rt.trash_with(
                &f.root,
                &target,
                |msg| {
                    ["Pilot", "profile", "images", "voices", "Trash"]
                        .iter()
                        .all(|word| msg.contains(word))
                },
                project_trash,
            )
            .unwrap()
            .unwrap();
        assert!(after.structure.characters.is_empty());
        assert!(after.assets.is_empty());
        assert_eq!(after.structure.props, ["Pilot"]);
        let trashed =
            f.rt.root
                .join(".mitty/trash")
                .read_dir()
                .unwrap()
                .next()
                .unwrap()
                .unwrap()
                .path();
        fs::rename(trashed.join(owner), f.rt.root.join(owner)).unwrap();
        let restored = f.rt.rescan(&f.root).unwrap();
        assert_eq!(restored.assets.len(), 2);
        assert!(f.rt.root.join(owner).join("profile.md").exists());
        let after_file = f
            .trash(&Item::Asset {
                id: restored.assets[0].id.clone(),
            })
            .unwrap();
        assert_eq!(after_file.assets.len(), 1);
        assert_eq!(after_file.structure.characters, ["Pilot"]);
    }

    #[test]
    fn protects_project_roots_changed_targets_and_legacy_notes() {
        let f = Fixture::new();
        f.write("project.md");
        f.write("memory/notes/one.md");
        assert!(f.rt.rescan("wrong project").is_err());
        for path in [
            "",
            ".",
            "..",
            "../assets",
            "notes/../..",
            "profile:characters/Test.md",
            "/",
        ] {
            assert!(f.trash(&memory(path, true)).is_err());
        }
        assert!(f.trash(&memory("project.md", false)).is_err());
        assert!(f.trash(&memory("notes", false)).is_err());
        assert!(f
            .trash(&Item::Character {
                name: "../props".into()
            })
            .is_err());
        assert!(f
            .trash(&Item::Episode {
                episode: "ep-01".into()
            })
            .is_err());
        assert!(f
            .trash(&Item::Act {
                episode: "ep-01".into(),
                act: "act-01".into(),
                implicit: false
            })
            .is_err());
        let changed = f.rt.trash_with(
            &f.root,
            &memory("notes/one.md", false),
            |_| {
                let path = f.rt.root.join("memory/notes/one.md");
                fs::rename(&path, path.with_extension("old")).unwrap();
                fs::create_dir(path).unwrap();
                true
            },
            project_trash,
        );
        assert!(changed.is_err());
        assert!(f.rt.root.join("project.md").is_file());
        assert!(f.rt.root.join("memory/notes/one.md").is_dir());
        assert!(!f.rt.root.join(".mitty/trash").try_exists().unwrap());
    }

    #[cfg(unix)]
    #[test]
    fn never_follows_external_links() {
        use std::os::unix::fs::symlink;
        let f = Fixture::new();
        let outside = tempfile::tempdir().unwrap();
        let secret = outside.path().join("private.md");
        fs::write(&secret, "private").unwrap();
        symlink(outside.path(), f.rt.root.join("memory/escape")).unwrap();
        symlink(outside.path(), f.rt.root.join("assets/characters/Link")).unwrap();
        assert!(f.trash(&memory("escape", true)).is_err());
        assert!(f.trash(&memory("escape/private.md", false)).is_err());
        assert!(f
            .trash(&Item::Character {
                name: "Link".into()
            })
            .is_err());
        assert_eq!(fs::read_to_string(secret).unwrap(), "private");
    }

    #[test]
    fn storyboard_references_protect_images_and_their_folders() {
        let f = Fixture::new();
        let image = "assets/characters/Kit/visuals/still.jpg";
        f.write(image);
        let asset = f.rt.rescan(&f.root).unwrap().assets.remove(0);
        for field in ["imagePath", "endImagePath"] {
            let shots = serde_json::from_value(serde_json::json!([
                {"id":"a","durationMs":2500,(field):image}
            ]))
            .unwrap();
            f.rt.storyboard(None, None, Some((shots, None))).unwrap();
            for target in [
                Item::Character { name: "Kit".into() },
                Item::Asset {
                    id: asset.id.clone(),
                },
            ] {
                assert!(f
                    .trash(&target)
                    .unwrap_err()
                    .contains("ep-01 / act-01 storyboard"));
            }
        }
        f.rt.storyboard(None, None, Some((vec![], None))).unwrap();
        assert!(f.trash(&Item::Character { name: "Kit".into() }).is_ok());
    }

    #[test]
    fn refuses_media_used_by_a_clip_or_layer_outside_the_folder() {
        let f = Fixture::new();
        let media = "assets/scenes/Station/plate.png";
        f.write(media);
        let before = f.rt.rescan(&f.root).unwrap();
        let asset = Item::Asset {
            id: before.assets[0].id.clone(),
        };
        let location = Item::Location {
            name: "Station".into(),
        };
        let cut = f.rt.root.join("episodes/ep-01/acts/act-01/cut.yaml");
        for (base, layer) in [(media, "other.png"), ("other.png", media)] {
            let clip = serde_json::json!({
                "id":"clip", "track":"v1", "assetId":"base", "assetRelPath":base, "startSec":0,
                "inSec":0, "durationSec":1,
                "composition":{"layers":[{"id":"layer","assetId":"image","assetRelPath":layer}]}
            });
            fs::write(&cut, serde_json::json!({"clips":[clip]}).to_string()).unwrap();
            for target in [&location, &asset] {
                assert!(f.trash(target).unwrap_err().contains("ep-01 / act-01"));
            }
        }
        assert!(f.rt.root.join(media).is_file());
        fs::write(cut, "").unwrap();
        assert!(f.trash(&location).unwrap().structure.locations.is_empty());
    }
}
