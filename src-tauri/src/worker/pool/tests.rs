use super::*;
use crate::manifest;
use serde_json::json;
use std::{fs, sync::Arc};

const BASE: &str = "episodes/ep-01/generations";

fn runtime(root: &Path) -> Arc<ProjectRuntime> {
    let lease = ProjectRuntime::try_lease(root).unwrap().unwrap();
    let rt = ProjectRuntime::open(root.to_owned(), None, lease).unwrap();
    rt.full_scan(false).unwrap();
    rt
}

fn source(root: &Path, rel: &str) {
    let file = root.join(rel);
    fs::create_dir_all(file.parent().unwrap()).unwrap();
    fs::write(file, b"placeholder").unwrap();
}

#[test]
fn numbers_survive_regrouping_reindexing_and_removal_of_the_last_source() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    project::init(root).unwrap();
    let files = ["a.png", "b.png", "c.png"].map(|name| format!("{BASE}/{name}"));
    for path in &files {
        source(root, path);
    }
    let rt = runtime(root);
    let group = |file: &str, group| {
        let patch = PoolPatch {
            group: Some(group),
            ..Default::default()
        };
        rt.pool(None, Some((file, patch)))
            .unwrap()
            .into_iter()
            .map(|row| (row.number, row.group, row.version))
            .collect::<Vec<_>>()
    };
    // The oldest number may be a later version.
    assert_eq!(group(&files[0], 3), [(1, 3, 2), (2, 2, 1), (3, 3, 1)]);
    assert_eq!(group(&files[1], 1), [(1, 3, 2), (2, 3, 3), (3, 3, 1)]);
    // A detached lead leaves the remaining stack intact.
    assert_eq!(group(&files[2], 3), [(1, 1, 1), (2, 1, 2), (3, 3, 1)]);
    let undo = PoolPatch {
        group: Some(1),
        insert_version: Some(1),
        ..Default::default()
    };
    let rows = rt.pool(None, Some((&files[2], undo))).unwrap();
    assert_eq!(
        (
            rows[0].group,
            rows[0].version,
            rows[1].version,
            rows[2].version
        ),
        (3, 2, 3, 1)
    );
    assert_eq!(group(&files[2], 3), [(1, 1, 1), (2, 1, 2), (3, 3, 1)]);
    let patch = PoolPatch {
        x: Some(-31.),
        y: Some(28.),
        ..Default::default()
    };
    let rows = rt.pool(None, Some((&files[1], patch))).unwrap();
    assert_eq!((rows[1].x, rows[1].y), (Some(-31.), Some(28.)));
    let board = manifest::read_manifest(root).unwrap();
    assert_ne!(board.assets[&files[1]].x, -31.);
    let saved = manifest::hash_manifest_file(root);
    fs::remove_file(root.join(&files[0])).unwrap();
    rt.full_scan(false).unwrap();
    let online = rt.pool(None, None).unwrap();
    assert_eq!(
        (online[0].number, online[0].group, online[0].version),
        (2, 2, 1)
    );
    assert_eq!(saved, manifest::hash_manifest_file(root));
    source(root, &files[0]);
    rt.full_scan(false).unwrap();
    let restored = rt.pool(None, None).unwrap();
    assert_eq!((restored[1].group, restored[1].version), (1, 2));
    let bad = PoolPatch {
        title: Some("lost".into()),
        group: Some(9),
        ..Default::default()
    };
    assert!(rt.pool(None, Some((&files[0], bad))).is_err());
    assert_eq!(saved, manifest::hash_manifest_file(root));
    rt.shutdown();
    drop(rt);
    ProjectRuntime::discard_index(root);
    let rt = runtime(root);
    let rows = rt.pool(None, None).unwrap();
    assert_eq!(rows[0].title, "a");
    assert_eq!(
        (rows[1].group, rows[1].version, rows[1].x),
        (1, 2, Some(-31.))
    );
    assert_eq!(saved, manifest::hash_manifest_file(root));
    let patch = PoolPatch {
        reset_position: true,
        ..Default::default()
    };
    let rows = rt.pool(None, Some((&files[1], patch))).unwrap();
    assert!(rows[1].x.is_none() && rows[1].y.is_none());
    for file in &files {
        let _guard = rt.edit_lock().unwrap();
        fs::remove_file(root.join(file)).unwrap();
        rt.forget_pool(file, false).unwrap();
    }
    rt.full_scan(false).unwrap();
    assert!(rt.pool(None, None).unwrap().is_empty());
    source(root, &files[2]);
    rt.full_scan(false).unwrap();
    let rows = rt.pool(None, None).unwrap();
    assert_eq!((rows[0].number, rows[0].group, rows[0].version), (4, 4, 1));
}

#[test]
fn usage_follows_saved_cuts_layers_and_both_frames_without_persisting_it() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    project::init(root).unwrap();
    let files = ["a.mp4", "b.png", "c.png", "d.wav"].map(|name| format!("{BASE}/{name}"));
    for file in &files {
        source(root, file);
    }
    let dir = root.join("episodes/ep-01");
    fs::create_dir_all(dir.join("acts/act-02")).unwrap();
    let cut = json!({"clips":[
        {"id":"video","track":"v1","assetId":"a","assetRelPath": files[0],
            "startSec":0,"inSec":0,"durationSec":1,
            "composition":{"layers":[{"id":"logo","assetId":"logo","assetRelPath":files[1]}]}},
        {"id":"audio","track":"a1","assetId":"a","assetRelPath":files[0],
            "startSec":0,"inSec":0,"durationSec":1}
    ]});
    fs::write(dir.join("acts/act-01/cut.yaml"), cut.to_string()).unwrap();
    fs::write(dir.join("cut.yaml"), cut.to_string()).unwrap();
    let storyboard = dir.join("acts/act-02/storyboard.json");
    let shots = json!({"version":1, "shots":[
        {"id":"move","durationMs":1200,"imagePath":files[1],"endImagePath":files[2]}
    ]});
    fs::write(&storyboard, shots.to_string()).unwrap();
    let rt = runtime(root);
    let rows = rt.pool(None, None).unwrap();
    assert_eq!(rows[0].used_in, ["Original", "act-01"]);
    assert_eq!(rows[1].used_in, ["Original", "act-01", "act-02"]);
    assert_eq!(rows[2].used_in, ["act-02"]);
    assert!(rows[3].used_in.is_empty());
    assert_eq!(rows[0].clip_ids, ["act-01"]);
    assert_eq!(rows[1].clip_ids, ["act-01", "act-02"]);
    assert_eq!(rows[2].clip_ids, ["act-02"]);
    assert!(rows[3].clip_ids.is_empty());
    let saved = manifest::hash_manifest_file(root);
    let second = rt.pool_for_clip(None, Some("act-02"), None).unwrap();
    assert_eq!(
        second.iter().map(|row| row.number).collect::<Vec<_>>(),
        [2, 3]
    );
    fs::remove_file(storyboard).unwrap();
    fs::remove_file(dir.join("acts/act-01/cut.yaml")).unwrap();
    let rows = rt.pool(None, None).unwrap();
    assert_eq!(rows[1].used_in, ["Original"]);
    assert!(rows[2].used_in.is_empty());
    assert!(rows.iter().all(|row| row.clip_ids.is_empty()));
    assert!(rt
        .pool_for_clip(None, Some("act-01"), None)
        .unwrap()
        .is_empty());
    assert_eq!(saved, manifest::hash_manifest_file(root));
}

#[test]
fn shared_membership_uses_local_direct_targets_instead_of_usage_labels() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    project::init(root).unwrap();
    let original = format!("{BASE}/only-original.png");
    let local = format!("{BASE}/named-original.png");
    let other = format!("{BASE}/only-elsewhere.png");
    let owned = "episodes/ep-01/acts/act-01/generations/owned.png";
    for file in [original.as_str(), &local, &other, owned] {
        source(root, file);
    }
    let cut = |folder: &str, paths: &[&str]| {
        let clips = paths
            .iter()
            .enumerate()
            .map(|(i, path)| {
                json!({
                    "id":i.to_string(), "track":"v1", "assetId":asset_id_for_rel_path(path),
                    "assetRelPath":path, "startSec":i, "inSec":0, "durationSec":1
                })
            })
            .collect::<Vec<_>>();
        let dir = root.join("episodes").join(folder);
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("cut.yaml"), json!({"clips":clips}).to_string()).unwrap();
    };
    cut("ep-01", &[&original, &local]);
    cut("ep-01/acts/Original", &[&local, owned]);
    cut(
        "ep-01/acts/Group",
        &["episodes/ep-01/acts/Original/cut.yaml"],
    );
    cut("ep-02/acts/Original", &[&other]);
    let rt = runtime(root);
    let rows = rt.pool(Some("ep-01"), None).unwrap();
    let row = |path: &str| {
        rows.iter()
            .find(|row| row.asset_id == asset_id_for_rel_path(path))
            .unwrap()
    };
    assert_eq!(row(&original).used_in, ["Original"]);
    assert!(row(&original).clip_ids.is_empty());
    assert_eq!(row(&local).clip_ids, ["Original"]);
    assert_eq!(row(&other).used_in, ["ep-02 / Original"]);
    assert!(row(&other).clip_ids.is_empty());
    assert_eq!(row(owned).used_in, ["Original"]);
    assert_eq!(row(owned).clip_ids, ["act-01"]);
    assert!(rt
        .pool_for_clip(Some("ep-01"), Some("Group"), None)
        .unwrap()
        .is_empty());
}

#[test]
fn legacy_root_clip_pools_preserve_numbers_and_cross_clip_stacks() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    let first = "acts/one/generations/a.png";
    let second = "acts/two/b.png";
    let shared = "episode-generations/legacy.png";
    for path in [first, second, shared] {
        source(root, path);
    }
    project::init(root).unwrap();
    let rt = runtime(root);
    let patch = PoolPatch {
        group: Some(1),
        ..Default::default()
    };
    let all = rt.pool(None, Some((second, patch))).unwrap();
    assert_eq!(all[0].clip_ids, ["one"]);
    assert_eq!(all[1].clip_ids, ["two"]);
    assert!(all[2].clip_ids.is_empty());
    let saved = manifest::hash_manifest_file(root);
    let rows = rt.pool_for_clip(None, Some("two"), None).unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!((rows[0].number, rows[0].group, rows[0].version), (2, 1, 2));
    assert_eq!(saved, manifest::hash_manifest_file(root));
    assert!(rt.pool_for_clip(None, Some("missing"), None).is_err());
}
