use super::*;

#[test]
fn reopening_the_same_folder_invalidates_in_flight_commands() {
    let dir = tempfile::tempdir().unwrap();
    let state = AppState::default();
    let open = || {
        let snapshot = state
            .open(Open::Folder(dir.path().to_owned()), None)
            .unwrap();
        state.project(&snapshot.project_root).unwrap()
    };
    assert!(state.project(dir.path().to_str().unwrap()).is_err());
    let first = open();
    assert!(state.is_open(&first));
    state.close(first.root.to_str().unwrap()).unwrap();
    assert!(first.edit_lock().is_err());
    let next = open();
    assert!(!state.is_open(&first));
    assert!(state.is_open(&next));
    assert!(next.edit_lock().is_ok());
}

#[test]
fn wrong_root_cannot_close_or_rebuild_the_open_project() {
    let dir = tempfile::tempdir().unwrap();
    let other = tempfile::tempdir().unwrap();
    let state = AppState::default();
    let snapshot = state
        .open(Open::Folder(dir.path().to_owned()), None)
        .unwrap();
    let rt = state.project(&snapshot.project_root).unwrap();
    let wrong = cli::canonical(other.path()).unwrap();
    let wrong = wrong.to_str().unwrap();
    assert!(state.project(wrong).is_err());
    assert!(state.close(wrong).is_err());
    assert!(state.open(Open::RebuildIndex(wrong.into()), None).is_err());
    assert!(state.is_open(&rt));
    assert!(rt.edit_lock().is_ok());
    assert!(ProjectRuntime::try_lease(&rt.root).unwrap().is_none());
    assert!(!other.path().join(".mitty").exists());
}

#[cfg(unix)]
#[test]
fn folder_aliases_share_the_canonical_root_and_media_key() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("Film");
    let alias = dir.path().join("Link");
    std::fs::create_dir(&root).unwrap();
    std::os::unix::fs::symlink(&root, &alias).unwrap();
    let state = AppState::default();
    let first = state.open(Open::Folder(alias), None).unwrap();
    assert_eq!(
        PathBuf::from(&first.project_root),
        cli::canonical(&root).unwrap()
    );
    assert_eq!(
        first.project_key,
        &blake3::hash(first.project_root.as_bytes()).to_hex()[..16]
    );
    let original = state.project(&first.project_root).unwrap();
    let second = state.open(Open::Folder(root), None).unwrap();
    assert_eq!(first.project_key, second.project_key);
    assert_eq!(state.projects().unwrap().len(), 1);
    assert!(state.is_open(&original));
}

#[test]
fn clips_with_identical_paths_have_independent_edits_and_histories() {
    use crate::{cut_history::Direction, edit::Edit, sequence::Target};

    let dir = tempfile::tempdir().unwrap();
    let state = AppState::default();
    let create = |name: &str| {
        let snapshot = state
            .open(Open::Create(dir.path().join(name)), None)
            .unwrap();
        let rt = state.project(&snapshot.project_root).unwrap();
        let ep = project::episode(&snapshot.structure, None).unwrap();
        let target = Target::Act("act-01".into());
        let path = target.editable_path(&rt.root, &ep).unwrap();
        std::fs::write(&path, "clips:\n  - {id: v, track: v1, assetId: take, assetRelPath: take.mov, startSec: 0, inSec: 0, durationSec: 3}\n").unwrap();
        (rt, ep, path)
    };
    let (a, ep_a, cut_a) = create("A");
    let (b, ep_b, cut_b) = create("B");
    let edit = |rt: &Arc<ProjectRuntime>, ep, to| {
        rt.edit_cut(
            ep,
            &Target::Act("act-01".into()),
            &Edit::Move {
                clip: "v".into(),
                to,
                also: vec![],
                solo: false,
            },
            &[],
            None,
        )
        .unwrap()
    };
    let start = |rt: &ProjectRuntime, path: &Path| {
        rt.edit_lock().unwrap().read(path).unwrap().cut.clips[0].start_sec
    };
    assert!(edit(&a, &ep_a, 2.).can_undo);
    assert!(edit(&b, &ep_b, 5.).can_undo);
    assert_eq!(start(&a, &cut_a), 2.);
    assert_eq!(start(&b, &cut_b), 5.);
    a.edit_lock()
        .unwrap()
        .step(&a.root, &cut_a, Direction::Undo)
        .unwrap();
    assert_eq!(start(&a, &cut_a), 0.);
    assert_eq!(start(&b, &cut_b), 5.);
    let root_a = a.root.to_str().unwrap();
    state.close(root_a).unwrap();
    assert!(state.project(root_a).is_err());
    assert!(state.is_open(&b));
    state.open(Open::Folder(a.root.clone()), None).unwrap();
    assert!(!state.is_open(&a));
    assert!(a.edit_lock().is_err());
    b.edit_lock()
        .unwrap()
        .step(&b.root, &cut_b, Direction::Undo)
        .unwrap();
    assert_eq!(start(&b, &cut_b), 0.);
    assert_eq!(start(&state.project(root_a).unwrap(), &cut_a), 0.);
}

#[test]
fn a_busy_or_missing_folder_does_not_disturb_other_leases() {
    let dir = tempfile::tempdir().unwrap();
    let state = AppState::default();
    let a = state
        .open(Open::Create(dir.path().join("A")), None)
        .unwrap();
    let b = state
        .open(Open::Create(dir.path().join("B")), None)
        .unwrap();
    let runtime_a = state.project(&a.project_root).unwrap();
    let runtime_b = state.project(&b.project_root).unwrap();

    let busy = dir.path().join("busy");
    let _lease = ProjectRuntime::try_lease(&busy).unwrap().unwrap();
    let error = state.open(Open::Create(busy.clone()), None).unwrap_err();
    assert!(error.contains("already open"));
    assert!(!busy.join("episodes").exists());
    assert!(state.open(Open::Folder(busy), None).is_err());
    assert!(state
        .open(Open::Folder(dir.path().join("missing")), None)
        .is_err());
    assert!(state.is_open(&runtime_a) && state.is_open(&runtime_b));
    assert!(state.has_projects());
    state.close_all().unwrap();
    assert!(!state.has_projects());
    for runtime in [runtime_a, runtime_b] {
        assert!(!state.is_open(&runtime));
        assert!(runtime.edit_lock().is_err());
        assert!(ProjectRuntime::try_lease(&runtime.root).unwrap().is_some());
    }
}
