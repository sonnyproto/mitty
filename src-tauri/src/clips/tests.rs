use super::*;
use crate::{
    cut_history::{Direction, OrderChange},
    models::asset_id_for_rel_path,
};
use serde_json::{json, Value};
use std::path::Path;

mod tree;

struct Film {
    rt: Arc<ProjectRuntime>,
    _dir: tempfile::TempDir,
}

impl Film {
    /// A flat project, like one that never used episodes. Each number is a
    /// take's length in seconds, placed back to back on that clip.
    fn new(clips: &[(&str, &[f64])]) -> Self {
        let dir = tempfile::tempdir().unwrap();
        let root = dunce::canonicalize(dir.path()).unwrap();
        for (name, takes) in clips {
            let folder = root.join("acts").join(name);
            fs::create_dir_all(folder.join("generations")).unwrap();
            fs::write(folder.join("draft.md"), "").unwrap();
            for i in 0..takes.len() {
                fs::write(folder.join(format!("generations/{name}-{i}.mov")), name).unwrap();
            }
        }
        project::init(&root).unwrap();
        let lease = ProjectRuntime::try_lease(&root).unwrap().unwrap();
        let rt = ProjectRuntime::open(root, None, lease).unwrap();
        rt.full_scan(false).unwrap();
        let film = Self { rt, _dir: dir };
        for (name, takes) in clips {
            for (i, seconds) in takes.iter().enumerate() {
                let rel = format!("acts/{name}/generations/{name}-{i}.mov");
                let mut take = film.rt.db.get_by_rel_path(&rel).unwrap().unwrap();
                take.duration_ms = Some((seconds * 1000.) as u64);
                film.rt.db.upsert_discovered(&take).unwrap();
                film.append(name, &rel);
            }
        }
        film
    }

    fn ep(&self) -> EpisodeInfo {
        self.rt.resolve_episode(None, None).unwrap()
    }

    fn root(&self) -> &Path {
        &self.rt.root
    }

    fn try_edit(&self, clip: &str, edit: Edit) -> Result<SharedCutState, String> {
        let ep = self.ep();
        let target = Target::Act(clip.into());
        let assets =
            tauri::async_runtime::block_on(self.rt.edit_assets(&ep, &target, &edit)).unwrap();
        self.rt.edit_cut_shared(&ep, &target, &edit, &assets, None)
    }

    fn edit(&self, clip: &str, edit: Value) -> SharedCutState {
        self.try_edit(clip, serde_json::from_value(edit).unwrap())
            .unwrap()
    }

    fn append(&self, clip: &str, source: &str) -> SharedCutState {
        self.edit(clip, json!({"op":"append","asset":source,"at":null}))
    }

    fn read(&self, clip: &str) -> SharedCutState {
        self.rt
            .read_cut_shared(&self.ep(), &Target::Act(clip.into()), None)
            .unwrap()
    }

    fn step(&self, clip: &str, direction: Direction) -> SharedCutState {
        let ep = self.ep();
        let target = Target::Act(clip.into());
        let mut history = self.rt.edit_lock().unwrap();
        let state = history
            .step_shared(
                self.root(),
                &target.editable_path(self.root(), &ep).unwrap(),
                direction,
                None,
            )
            .unwrap();
        history.present(self.root(), target.source(&ep).as_deref(), state)
    }

    fn file(&self, clip: &str) -> String {
        manifest::read_text(&self.root().join(format!("acts/{clip}/cut.yaml"))).unwrap()
    }

    fn top(&self) -> Vec<String> {
        self.rt
            .clip_outline(&self.ep())
            .unwrap()
            .clips
            .into_iter()
            .filter(|row| row.top_level)
            .map(|row| row.name)
            .collect()
    }
}

fn names(names: &[&str]) -> Vec<String> {
    names.iter().map(|name| name.to_string()).collect()
}

/// Source file and start time of every visible picture.
fn pictures(state: &SharedCutState) -> Vec<(String, f64)> {
    let cut = state.program.as_ref().map_or(&*state.cut, |p| &p.cut);
    cut.track_spans("v1")
        .into_iter()
        .map(|(start, _, i)| {
            let path = &cut.clips[i].asset_rel_path;
            (path.rsplit('/').next().unwrap().to_owned(), start)
        })
        .collect()
}

#[test]
fn archiving_changes_only_the_sidebar_and_follows_a_rename_and_reopen() {
    let film = Film::new(&[("a", &[2.]), ("b", &[3.])]);
    let group = film
        .rt
        .group_clips(&film.ep(), &names(&["a", "b"]), None)
        .unwrap();
    let ep = film.ep();
    let before = film.file(&group);
    let child = film.file("a");
    let shots = pictures(&film.read(&group));
    let mut expected = json!(film.rt.clip_outline(&ep).unwrap());
    for row in expected["clips"].as_array_mut().unwrap() {
        assert!(row.get("archived").is_none());
        if row["name"] == group || row["name"] == "a" {
            row["archived"] = json!(true);
        }
    }
    for name in ["a", "a", &group] {
        film.rt.set_clip_archived(&ep, name, true).unwrap();
    }
    assert_eq!(json!(film.rt.clip_outline(&ep).unwrap()), expected);
    assert_eq!(film.ep().acts, ep.acts);
    assert_eq!(film.file(&group), before);
    assert_eq!(film.file("a"), child);
    assert_eq!(pictures(&film.read(&group)), shots);
    assert_eq!(
        fs::read(film.root().join("acts/a/generations/a-0.mov")).unwrap(),
        b"a"
    );

    {
        let _guard = film.rt.edit_lock().unwrap();
        film.rt.rename("act", "a", "intro", Some(&ep)).unwrap();
    }
    assert!(film.rt.set_clip_archived(&ep, "a", true).is_err());
    film.rt.shutdown();
    let lease = ProjectRuntime::try_lease(film.root()).unwrap().unwrap();
    let rt = ProjectRuntime::open(film.root().to_owned(), None, lease).unwrap();
    let ep = rt.resolve_episode(None, None).unwrap();
    assert!(film.rt.set_clip_archived(&ep, "intro", false).is_err());
    for name in ["intro", &group] {
        let rows = rt.clip_outline(&ep).unwrap().clips;
        assert!(rows.iter().any(|row| row.name == name && row.archived));
        rt.set_clip_archived(&ep, name, false).unwrap();
        rt.set_clip_archived(&ep, name, false).unwrap();
        assert!(!film
            .root()
            .join("acts")
            .join(name)
            .join(ARCHIVE_MARKER)
            .exists());
    }
    assert!(rt
        .clip_outline(&ep)
        .unwrap()
        .clips
        .iter()
        .all(|row| !row.archived));
}

#[test]
fn archiving_the_virtual_first_clip_creates_only_the_marker() {
    for implicit in [true, false] {
        let dir = tempfile::tempdir().unwrap();
        let root = dunce::canonicalize(dir.path()).unwrap();
        if !implicit {
            fs::create_dir_all(root.join("episodes/example")).unwrap();
        }
        let lease = ProjectRuntime::try_lease(&root).unwrap().unwrap();
        let rt = ProjectRuntime::open(root, None, lease).unwrap();
        let ep = rt.resolve_episode(None, None).unwrap();
        let folder = rt.root.join(project::act_dir(&ep, "act-01"));
        let mut stale = ep.clone();
        stale.implicit_root = !implicit;
        assert!(rt.set_clip_archived(&stale, "act-01", true).is_err());
        rt.set_clip_archived(&ep, "act-01", false).unwrap();
        assert!(!folder.exists());
        rt.set_clip_archived(&ep, "act-01", true).unwrap();
        assert_eq!(fs::metadata(folder.join(ARCHIVE_MARKER)).unwrap().len(), 0);
        assert!(rt.clip_outline(&ep).unwrap().clips[0].archived);
        rt.set_clip_archived(&ep, "act-01", false).unwrap();
        assert_eq!(folder.read_dir().unwrap().count(), 0);
    }
}

#[test]
fn archive_rejects_foreign_files_and_invalid_paths_without_hiding_clips() {
    let film = Film::new(&[("a", &[]), ("b", &[]), ("c", &[])]);
    let mut ep = film.ep();
    ep.acts.push("../outside".into());
    assert!(film.rt.set_clip_archived(&ep, "../outside", true).is_err());
    let marker = |name: &str| film.root().join("acts").join(name).join(ARCHIVE_MARKER);
    let reject = |name: &str| {
        for archived in [true, false] {
            assert!(film.rt.set_clip_archived(&ep, name, archived).is_err());
        }
    };
    fs::write(marker("a"), b"mine").unwrap();
    reject("a");
    assert_eq!(fs::read(marker("a")).unwrap(), b"mine");
    fs::create_dir(marker("b")).unwrap();
    reject("b");
    assert!(marker("b").is_dir());
    #[cfg(unix)]
    {
        let target = film.root().join("acts/c/draft.md");
        std::os::unix::fs::symlink(&target, marker("c")).unwrap();
        reject("c");
        assert!(marker("c").is_symlink() && target.is_file());
    }
    let rows = film.rt.clip_outline(&ep).unwrap().clips;
    assert_eq!(rows.len(), 3);
    assert!(rows
        .iter()
        .all(|row| !row.archived && row.problem.is_none()));
}

#[test]
fn whole_clips_group_move_together_and_come_apart_again() {
    let film = Film::new(&[("a", &[2.]), ("b", &[3., 1.]), ("c", &[]), ("d", &[1.])]);
    assert_eq!(film.top(), ["a", "b", "c", "d"]);
    let error = film
        .rt
        .group_clips(&film.ep(), &names(&["a"]), None)
        .unwrap_err();
    assert!(error.contains("at least two"));

    // Project order wins over the order they were picked in.
    let group = film
        .rt
        .group_clips(&film.ep(), &names(&["d", "b"]), None)
        .unwrap();
    assert_eq!(group, "clip-05");
    assert_eq!(film.top(), ["a", "clip-05", "c"]);
    assert_eq!(film.ep().acts, ["a", "clip-05", "b", "c", "d"]);
    let state = film.read(&group);
    assert_eq!(state.cut.duration_sec(), 5.);
    assert_eq!(
        pictures(&state),
        [
            ("b-0.mov".into(), 0.),
            ("b-1.mov".into(), 3.),
            ("d-0.mov".into(), 4.)
        ]
    );
    let outline = film.rt.clip_outline(&film.ep()).unwrap();
    let row = outline.clips.iter().find(|row| row.name == group).unwrap();
    assert_eq!(row.children, ["b", "d"]);
    assert_eq!(
        row.first_video_id.as_deref(),
        Some(asset_id_for_rel_path("acts/b/generations/b-0.mov").as_str())
    );
    assert!(!outline.original);

    // Reordering the group moves one entry. Its contents come along.
    let order = names(&["clip-05", "a", "b", "c", "d"]);
    film.rt
        .order_acts(&film.ep(), OrderChange::Set(order))
        .unwrap();
    assert_eq!(film.top(), ["clip-05", "a", "c"]);

    // An empty clip can join and holds its place until it has content.
    let film_name = film
        .rt
        .group_clips(&film.ep(), &names(&["clip-05", "c", "a"]), Some("Film"))
        .unwrap();
    assert_eq!(film.top(), ["Film"]);
    assert_eq!(film.read(&film_name).cut.duration_sec(), 5. + 2. + 3.);
    let error = film.rt.ungroup_clip(&film.ep(), &group).unwrap_err();
    assert!(error.contains("used in “Film”"), "{error}");

    let before = film.file("b");
    let done = film.rt.ungroup_clip(&film.ep(), "Film").unwrap();
    assert!(done.removed);
    assert_eq!(film.top(), ["clip-05", "a", "c"]);
    film.rt.ungroup_clip(&film.ep(), &group).unwrap();
    assert_eq!(film.top(), ["b", "d", "a", "c"]);
    assert_eq!(film.file("b"), before);
    assert!(film.root().join("acts/b/generations/b-0.mov").is_file());
    // The folder can still be restored by hand.
    let kept: Vec<_> = walkdir::WalkDir::new(film.root().join(".mitty/trash"))
        .into_iter()
        .flatten()
        .filter(|e| e.file_name() == "cut.yaml")
        .collect();
    assert_eq!(kept.len(), 2);
}

#[test]
fn a_group_with_its_own_work_is_never_thrown_away() {
    let film = Film::new(&[("a", &[2.]), ("b", &[3.])]);
    let group = film
        .rt
        .group_clips(&film.ep(), &names(&["a", "b"]), Some("Opening"))
        .unwrap();
    let draft = film.root().join("acts/Opening/draft.md");
    fs::write(&draft, "INT. SUBWAY").unwrap();
    let done = film.rt.ungroup_clip(&film.ep(), &group).unwrap();
    assert!(!done.removed);
    assert_eq!(film.top(), ["Opening", "a", "b"]);
    assert_eq!(fs::read_to_string(&draft).unwrap(), "INT. SUBWAY");
    // Emptying the timeline is an ordinary edit and can be undone.
    assert_eq!(film.step("Opening", Direction::Undo).cut.duration_sec(), 5.);

    film.append("Opening", "acts/a/generations/a-0.mov");
    let error = film.rt.ungroup_clip(&film.ep(), &group).unwrap_err();
    assert!(error.contains("its own media"), "{error}");
    let error = film.rt.ungroup_clip(&film.ep(), "a").unwrap_err();
    assert!(error.contains("does not contain"), "{error}");
}

#[test]
fn an_edited_clip_changes_everywhere_without_touching_its_parents() {
    let film = Film::new(&[("scene", &[4.]), ("credits", &[1.]), ("film", &[])]);
    film.append("film", "acts/scene/cut.yaml");
    film.append("film", "acts/credits/cut.yaml");
    let saved = film.file("film");
    assert!(saved.contains("toEnd: true"));
    assert_eq!(film.read("film").cut.duration_sec(), 5.);

    film.append("scene", "acts/credits/generations/credits-0.mov");
    let state = film.read("film");
    assert_eq!(state.cut.duration_sec(), 6.);
    assert_eq!(pictures(&state)[2], ("credits-0.mov".into(), 5.));
    // Reading, and an edit that changes nothing, leave the file alone.
    let block = state.cut.clips[0].id.clone();
    let same = film.edit(
        "film",
        json!({"op":"move","clip":block,"to":0.,"solo":false}),
    );
    assert!(!same.changed);
    assert_eq!(film.file("film"), saved);
    assert_eq!(same.revision, state.revision);

    // Trimming stops following. Dragging back to the end follows again.
    let trim = |delta: f64| {
        film.edit(
            "film",
            json!({"op":"trim","clip":block,"edge":"right","delta":delta,"solo":false}),
        )
    };
    let state = trim(-2.);
    assert_eq!(state.cut.clips[0].duration_sec, 3.);
    assert!(!state.cut.clips[0].to_end && !state.cut.clips[1].to_end);
    assert_eq!(state.cut.clips[2].start_sec, 5.);
    film.append("scene", "acts/credits/generations/credits-0.mov");
    assert_eq!(film.read("film").cut.clips[0].duration_sec, 3.);
    // The next clip is in the way, so make room first.
    assert_eq!(trim(100.).cut.clips[0].duration_sec, 5.);
    let next = state.cut.clips[2].id.clone();
    film.edit("film", json!({"op":"move","clip":next,"to":20.}));
    let state = trim(100.);
    assert_eq!(state.cut.clips[0].duration_sec, 6.);
    assert!(state.cut.clips[0].to_end);
    let state = film.step("film", Direction::Undo);
    assert_eq!(state.cut.clips[0].duration_sec, 5.);
}

#[test]
fn a_clip_cannot_end_up_inside_itself() {
    let film = Film::new(&[("a", &[1.]), ("b", &[1.]), ("c", &[1.])]);
    film.append("a", "acts/b/cut.yaml");
    film.append("b", "acts/c/cut.yaml");
    for (outer, inner) in [("a", "a"), ("b", "a"), ("c", "a")] {
        let before = film.file(outer);
        let edit = Edit::Append {
            asset: format!("acts/{inner}/cut.yaml"),
            at: None,
            in_sec: None,
            duration_sec: None,
        };
        let error = film.try_edit(outer, edit).unwrap_err();
        assert!(error.contains("cannot contain itself"), "{error}");
        assert_eq!(film.file(outer), before);
    }
    let error = film.rt.ungroup_clip(&film.ep(), "b").unwrap_err();
    assert!(error.contains("its own media"), "{error}");
}

#[test]
fn renaming_a_clip_keeps_every_place_that_plays_it() {
    let film = Film::new(&[("a", &[2.]), ("b", &[3.])]);
    let group = film
        .rt
        .group_clips(&film.ep(), &names(&["a", "b"]), None)
        .unwrap();
    {
        let _guard = film.rt.edit_lock().unwrap();
        film.rt
            .rename("act", "a", "开场", Some(&film.ep()))
            .unwrap();
    }
    let state = film.read(&group);
    assert!(state.program.as_ref().unwrap().problems.is_empty());
    let block = &state.cut.clips[0];
    assert_eq!(block.asset_rel_path, "acts/开场/cut.yaml");
    assert_eq!(block.asset_id, asset_id_for_rel_path("acts/开场/cut.yaml"));
    assert_eq!(film.top(), ["clip-03"]);
}

#[test]
fn timeline_blocks_group_with_one_undo_step() {
    let film = Film::new(&[("a", &[2., 3., 4.])]);
    let before = film.read("a");
    let shots = pictures(&before);
    let pick: Vec<_> = before
        .cut
        .clips
        .iter()
        .filter(|c| c.track == "v1" && c.start_sec > 0.)
        .map(|c| c.id.clone())
        .collect();
    let state = film.edit("a", json!({"op":"group","clips":pick,"name":"Chase"}));
    assert_eq!(state.cut.clips.len(), 4);
    assert_eq!(pictures(&state), shots);
    assert_eq!(film.top(), ["a"]);
    assert_eq!(film.read("Chase").cut.duration_sec(), 7.);

    let nested = state
        .cut
        .clips
        .iter()
        .find(|c| nesting::child_dir(&c.asset_rel_path).is_some())
        .unwrap()
        .id
        .clone();
    let state = film.edit("a", json!({"op":"ungroup","clip":nested}));
    assert!(state.program.is_none());
    assert_eq!(pictures(&state), shots);
    // The clip itself stays available for other timelines.
    assert_eq!(film.top(), ["a", "Chase"]);
    assert_eq!(film.step("a", Direction::Undo).cut.clips.len(), 4);
    let state = film.step("a", Direction::Undo);
    assert_eq!(state.revision, before.revision);
    assert_eq!(film.step("a", Direction::Redo).cut.clips.len(), 4);

    // A refused group leaves no folder behind.
    let edit = json!({"op":"group","clips":["nobody"]});
    assert!(film
        .try_edit("a", serde_json::from_value(edit).unwrap())
        .is_err());
    assert_eq!(film.ep().acts, ["a", "Chase"]);
}
