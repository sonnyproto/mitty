//! Exercise the real project and document operations against disposable media.
//! Always use the in-project test trash, never the desktop's system Trash.
use super::{project_trash, Item};
use crate::{
    edit::Edit,
    manifest,
    models::{asset_id_for_rel_path, EpisodeInfo},
    project,
    sequence::Target,
    storyboard::Frame,
    worker::{pool::PoolPatch, ProjectRuntime},
};
use serde_json::{json, Value};
use std::{fs, path::Path, sync::Arc};

fn open(root: &Path) -> Arc<ProjectRuntime> {
    let root = dunce::canonicalize(root).unwrap();
    let lease = ProjectRuntime::try_lease(&root).unwrap().unwrap();
    let rt = ProjectRuntime::open(root, None, lease).unwrap();
    rt.full_scan(false).unwrap();
    rt
}

fn file(root: &Path, rel: &str, data: impl AsRef<[u8]>) {
    let path = root.join(rel);
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, data).unwrap();
}

fn still() -> Vec<u8> {
    let mut data = vec![];
    let mut image = png::Encoder::new(&mut data, 3, 3);
    image.set_color(png::ColorType::Rgba);
    image
        .write_header()
        .unwrap()
        .write_image_data(&[255; 36])
        .unwrap();
    data
}

fn board(rt: &ProjectRuntime, ep: &str, act: &str) -> Value {
    serde_json::to_value(rt.storyboard(Some(ep), Some(act), None).unwrap()).unwrap()
}

fn episode(rt: &ProjectRuntime, id: &str) -> EpisodeInfo {
    project::episode(&rt.structure().unwrap(), Some(id)).unwrap()
}

const SOURCE: &str = "episodes/ep-01/acts/A/generations/nested/shot.mov";
const FRAME: &str = "episodes/ep-01/acts/A/title.png";
const END: &str = "episodes/ep-01/generations/end.png";
const OTHER: &str = "episodes/ep-010/generations/title.png";

fn act() -> Item {
    Item::Act {
        episode: "ep-01".into(),
        act: "A".into(),
        implicit: false,
    }
}

fn fixture(root: &Path) -> Arc<ProjectRuntime> {
    project::init(root).unwrap();
    file(root, SOURCE, "movie");
    file(
        root,
        "episodes/ep-01/acts/A/generations/nested/shot.srt",
        "caption",
    );
    file(root, FRAME, still());
    file(root, END, still());
    file(root, OTHER, still());
    file(root, "episodes/ep-010/acts/A/movie.mov", "other");
    let rt = open(root);
    let shots = json!([{"id":"s","durationMs":1000,"imagePath":FRAME,"endImagePath":END}]);
    for act in ["A", "act-01"] {
        rt.storyboard(
            Some("ep-01"),
            Some(act),
            Some((serde_json::from_value(shots.clone()).unwrap(), None)),
        )
        .unwrap();
    }
    rt
}

#[tokio::test]
async fn every_act_uses_the_pool_and_keeps_references_after_legacy_act_deletion() {
    let tmp = tempfile::tempdir().unwrap();
    let rt = fixture(tmp.path());
    let root = rt.root.to_str().unwrap();
    let ep = episode(&rt, "ep-01");
    let target = Target::Act("act-01".into());
    let mut movie = rt.db.get_by_rel_path(SOURCE).unwrap().unwrap();
    movie.duration_ms = Some(2000);
    rt.db.upsert_discovered(&movie).unwrap();
    let append = Edit::Append {
        asset: movie.id.clone(),
        at: None,
        in_sec: None,
        duration_sec: None,
    };
    let assets = rt.edit_assets(&ep, &target, &append).await.unwrap();
    let cut = rt.edit_cut(&ep, &target, &append, &assets, None).unwrap();
    let layer = |path| {
        serde_json::from_value(json!({"op":"layer","command":{
            "action":"add","clip":cut.cut.clips[0].id,"asset":path
        }}))
        .unwrap()
    };
    let add = layer(FRAME);
    let chosen = rt.edit_assets(&ep, &target, &add).await.unwrap();
    rt.edit_cut(&ep, &target, &add, &chosen, None).unwrap();
    let foreign = Edit::Append {
        asset: "episodes/ep-010/acts/A/movie.mov".into(),
        at: None,
        in_sec: None,
        duration_sec: None,
    };
    for op in [layer(OTHER), foreign] {
        assert!(rt
            .edit_assets(&ep, &target, &op)
            .await
            .unwrap_err()
            .contains("Generation Pool"));
    }
    let other_shots =
        serde_json::from_value(json!([{"id":"s","durationMs":1,"imagePath":OTHER}])).unwrap();
    assert!(rt
        .storyboard(Some(&ep.id), Some("act-01"), Some((other_shots, None)))
        .is_err());
    let prepare = |frame| {
        let output = rt
            .prepare_storyboard_reference(Some("ep-01"), Some("act-01"), "s", frame, None)
            .unwrap();
        assert!(output.is_file());
        fs::remove_file(&output).unwrap();
        fs::remove_dir(output.parent().unwrap()).unwrap();
    };
    prepare(Frame::Start);
    prepare(Frame::End);
    rt.pool(
        Some("ep-01"),
        Some((
            SOURCE,
            PoolPatch {
                title: Some("The original".into()),
                model: Some("Test".into()),
                ..Default::default()
            },
        )),
    )
    .unwrap();
    let original = manifest::read_manifest(&rt.root).unwrap().assets[SOURCE]
        .pool
        .clone();
    // This file has not reached the index yet.
    file(&rt.root, "episodes/ep-01/acts/A/final.wav", "late");
    let snapshot = rt
        .trash_with(
            root,
            &act(),
            |prompt| prompt.contains("Generation Pool"),
            project_trash,
        )
        .unwrap()
        .unwrap();
    let ep = episode(&rt, "ep-01");
    assert_eq!(ep.acts, ["act-01"]);
    let edited = target.read(&rt.root, &ep).unwrap();
    let clip = &edited.clips[0];
    let path = &clip.asset_rel_path;
    assert!(path.starts_with("episodes/ep-01/generations/from-act-"));
    assert!(path.ends_with("/generations/nested/shot.mov"));
    assert_eq!(fs::read(rt.root.join(path)).unwrap(), b"movie");
    assert_eq!(
        manifest::load_sidecar_srt(&rt.root.join(path)).as_deref(),
        Some("caption")
    );
    assert!(snapshot
        .assets
        .iter()
        .any(|a| a.rel_path.ends_with("/final.wav") && project::in_pool(&ep, &a.rel_path)));
    assert_eq!(clip.asset_id, asset_id_for_rel_path(path));
    assert_eq!(clip.asset_id, edited.clips[1].asset_id);
    assert_eq!(
        target.read(&rt.root, &ep).unwrap().clips[0].asset_id,
        Target::Episode.read(&rt.root, &ep).unwrap().clips[0].asset_id
    );
    let shot = &board(&rt, &ep.id, "act-01")["shots"][0];
    let overlay = &clip.composition.layers[0];
    assert_eq!(shot["imagePath"], overlay.asset_rel_path);
    assert_eq!(shot["endImagePath"], END);
    assert_eq!(
        overlay.asset_id,
        asset_id_for_rel_path(&overlay.asset_rel_path)
    );
    prepare(Frame::Start);
    rt.pool(Some("ep-01"), None).unwrap();
    let manifest = manifest::read_manifest(&rt.root).unwrap();
    assert_eq!(manifest.assets[path].pool, original);
    assert!(!manifest.assets.contains_key(SOURCE));
    assert!(rt.edit_cut(&ep, &target, &append, &assets, None).is_err());
    let used = Item::Asset {
        id: clip.asset_id.clone(),
    };
    assert!(rt.trash_with(root, &used, |_| true, project_trash).is_err());
}

#[test]
fn cancellation_and_trash_failure_leave_originals_and_references_intact() {
    let tmp = tempfile::tempdir().unwrap();
    let rt = fixture(tmp.path());
    let root = rt.root.to_str().unwrap();
    let original = board(&rt, "ep-01", "act-01");
    rt.pool(Some("ep-01"), None).unwrap();
    let before = manifest::read_manifest(&rt.root).unwrap();
    assert!(rt
        .trash_with(root, &act(), |_| false, project_trash)
        .unwrap()
        .is_none());
    let failed = rt.trash_with(
        root,
        &act(),
        |_| true,
        |_, _| Err("Trash unavailable".into()),
    );
    assert!(matches!(failed,Err(e) if e.contains("Trash unavailable")));
    assert_eq!(board(&rt, "ep-01", "act-01"), original);
    let after = manifest::read_manifest(&rt.root).unwrap();
    assert_eq!(before.assets[FRAME].pool, after.assets[FRAME].pool);
    assert!(rt.root.join(SOURCE).is_file());
    assert!(rt.root.join(FRAME).is_file());
    assert_eq!(
        rt.db.get_by_rel_path(FRAME).unwrap().unwrap().id,
        asset_id_for_rel_path(FRAME)
    );
    assert_eq!(rt.rescan(root).unwrap().assets.len(), 5);
}

#[test]
fn implicit_pool_migrates_without_absorbing_unsorted_or_legacy_collisions() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    let legacy = "acts/B/take.png";
    let path = "episode-generations/take.png";
    file(root, legacy, "legacy");
    file(root, path, "episode");
    file(root, "generations/take.png", "unsorted");
    file(root, "episode-generations/take_2.srt", "keep");
    let rt = open(root);
    let ep = episode(&rt, "ep-01");
    assert!(project::in_pool(&ep, legacy) && project::in_pool(&ep, path));
    assert!(!project::is_unsorted(path));
    assert!(!project::in_pool(&ep, "generations/take.png"));
    let shots = serde_json::from_value(
        json!([{"id":"s","durationMs":1,"imagePath":path,"endImagePath":legacy}]),
    )
    .unwrap();
    rt.storyboard(None, None, Some((shots, None))).unwrap();
    rt.pool(None, None).unwrap();
    let before = manifest::read_manifest(root).unwrap();
    {
        let _guard = rt.edit_lock().unwrap();
        let asset = rt
            .archive_to_pool(&asset_id_for_rel_path("generations/take.png"), &ep.id, true)
            .unwrap();
        assert_eq!(asset.rel_path, "episode-generations/take_3.png");
        assert_eq!(fs::read(root.join(path)).unwrap(), b"episode");
        assert_eq!(
            fs::read(root.join("episode-generations/take_2.srt")).unwrap(),
            b"keep"
        );
        rt.rename("episode", "ep-01", "Next", None).unwrap();
        rt.rename("episode", "Next", "Renamed", None).unwrap();
    }
    let shot = &board(&rt, "Renamed", "B")["shots"][0];
    let updated = "episodes/Renamed/generations/take.png";
    assert_eq!(shot["imagePath"], updated);
    assert_eq!(shot["endImagePath"], "episodes/Renamed/acts/B/take.png");
    assert!(project::import(root, project::ROOT_POOL, &[root.join(updated)]).is_err());
    assert!(project::import(root, "episodes/Next/generations", &[root.join(updated)]).is_err());
    assert!(!root.join(project::ROOT_POOL).exists());
    rt.pool(None, None).unwrap();
    let after = manifest::read_manifest(root).unwrap();
    assert_eq!(before.assets[path].pool, after.assets[updated].pool);
    assert!(rt.db.get_by_rel_path(updated).unwrap().is_some());
}

#[cfg(unix)]
#[test]
fn redirected_archive_folder_cannot_consume_act_media() {
    let tmp = tempfile::tempdir().unwrap();
    let outside = tempfile::tempdir().unwrap();
    project::init(tmp.path()).unwrap();
    file(tmp.path(), SOURCE, "movie");
    std::os::unix::fs::symlink(
        outside.path(),
        tmp.path().join("episodes/ep-01/generations"),
    )
    .unwrap();
    let rt = open(tmp.path());
    assert!(rt
        .trash_with(rt.root.to_str().unwrap(), &act(), |_| true, project_trash)
        .is_err());
    assert_eq!(fs::read(rt.root.join(SOURCE)).unwrap(), b"movie");
    assert_eq!(fs::read_dir(outside.path()).unwrap().count(), 0);
}

#[test]
fn reimport_after_explicit_trash_gets_a_fresh_number_at_the_same_path() {
    let tmp = tempfile::tempdir().unwrap();
    let original = tmp.path().join("original");
    let replacement = tmp.path().join("replacement");
    let root = tmp.path().join("project");
    project::init(&root).unwrap();
    file(&original, "end.png", "original");
    file(&replacement, "end.png", "replacement");
    let rt = open(&root);
    let import = |folder: &Path| {
        let _guard = rt.edit_lock().unwrap();
        let paths = project::import(
            &rt.root,
            "episodes/ep-01/generations",
            &[folder.join("end.png")],
        )
        .unwrap();
        assert_eq!(paths, [END]);
        rt.index_imports(paths).unwrap().remove(0)
    };
    let first = import(&original);
    let patch = PoolPatch {
        title: Some("Before".into()),
        model: Some("V1".into()),
        ..Default::default()
    };
    rt.pool(None, Some((END, patch))).unwrap();
    {
        let _guard = rt.edit_lock().unwrap();
        rt.update_editorial(&first.id, Some(true), Some("original note".into()))
            .unwrap();
        rt.set_asset_tags(
            &first.id,
            [("style".into(), "old".into())].into(),
            &Default::default(),
        )
        .unwrap();
    }
    let previous = manifest::read_manifest(&rt.root).unwrap().assets[END]
        .pool
        .clone()
        .unwrap();
    let item = Item::Asset { id: first.id };
    let snapshot = rt
        .trash_with(rt.root.to_str().unwrap(), &item, |_| true, project_trash)
        .unwrap()
        .unwrap();
    assert!(snapshot.assets.is_empty());
    assert!(!manifest::read_manifest(&rt.root)
        .unwrap()
        .assets
        .contains_key(END));
    let next = import(&replacement);
    assert!(next.tags.is_empty() && next.note.is_empty() && !next.picked);
    rt.pool(None, None).unwrap();
    let current = manifest::read_manifest(&rt.root).unwrap().assets[END]
        .pool
        .clone()
        .unwrap();
    assert_eq!(current.number, previous.number + 1);
    assert_eq!(current.title, "end");
    assert!(current.model.is_empty());
    assert_eq!(fs::read(rt.root.join(END)).unwrap(), b"replacement");
}

#[test]
fn implicit_pool_only_project_reserves_offline_names_until_explicit_deletion() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("project");
    let path = "episode-generations/take.png";
    file(&root, path, "first");
    project::init(&root).unwrap();
    assert!(!root.join("episodes").exists());
    let rt = open(&root);
    let source = tmp.path().join("take.png");
    fs::write(&source, "second").unwrap();
    fs::remove_file(rt.root.join(path)).unwrap();
    rt.full_scan(false).unwrap();
    let replacement =
        project::import(&root, project::ROOT_POOL, std::slice::from_ref(&source)).unwrap();
    assert_eq!(replacement, ["episode-generations/take_2.png"]);
    let id = rt.index_imports(replacement).unwrap().remove(0).id;
    rt.trash_with(
        rt.root.to_str().unwrap(),
        &Item::Asset { id },
        |_| true,
        project_trash,
    )
    .unwrap();
    let third = project::import(&root, project::ROOT_POOL, &[source]).unwrap();
    assert_eq!(third, ["episode-generations/take_2.png"]);
    assert!(manifest::read_manifest(&rt.root)
        .unwrap()
        .assets
        .contains_key(path));
}

#[test]
fn a_clip_in_use_keeps_its_place_media_and_name() {
    let tmp = tempfile::tempdir().unwrap();
    file(tmp.path(), "acts/scene/generations/take.mov", "movie");
    file(tmp.path(), "acts/film/draft.md", "");
    project::init(tmp.path()).unwrap();
    let rt = open(tmp.path());
    let ep = rt.resolve_episode(None, None).unwrap();
    let film = Target::Act("film".into());
    let edit = Edit::Append {
        asset: "acts/scene/cut.yaml".into(),
        at: None,
        in_sec: None,
        duration_sec: None,
    };
    let assets = tauri::async_runtime::block_on(rt.edit_assets(&ep, &film, &edit)).unwrap();
    let before = rt.edit_cut(&ep, &film, &edit, &assets, None).unwrap().cut;
    let item = |act: &str| Item::Act {
        episode: "ep-01".into(),
        act: act.into(),
        implicit: true,
    };
    let root = rt.root.to_str().unwrap();
    // Its media would move to the pool first. The block must not follow it.
    let error = rt
        .trash_with(root, &item("scene"), |_| true, project_trash)
        .unwrap_err();
    assert!(error.contains("used in"), "{error}");
    assert!(rt.root.join("acts/scene/generations/take.mov").is_file());
    assert_eq!(film.read(&rt.root, &ep).unwrap(), before);

    // Deleting the outer clip leaves the inner one alone.
    rt.trash_with(root, &item("film"), |_| true, project_trash)
        .unwrap();
    assert!(rt.root.join("acts/scene/generations/take.mov").is_file());
}
