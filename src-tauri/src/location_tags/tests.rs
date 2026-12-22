use super::*;
use std::sync::Arc;

fn project(legacy: bool) -> (tempfile::TempDir, Arc<ProjectRuntime>) {
    let dir = tempfile::tempdir().unwrap();
    let root = dunce::canonicalize(dir.path()).unwrap();
    if legacy {
        fs::create_dir_all(root.join("acts/act-01")).unwrap();
    }
    project::init(&root).unwrap();
    let lease = ProjectRuntime::try_lease(&root).unwrap().unwrap();
    let rt = ProjectRuntime::open(root, None, lease).unwrap();
    (dir, rt)
}

fn change(name: &str, previous: &[&str], episodes: &[&str]) -> Option<Change> {
    Some(Change {
        name: name.into(),
        previous: previous.iter().map(|s| s.to_string()).collect(),
        episodes: episodes.iter().map(|s| s.to_string()).collect(),
    })
}

#[test]
fn location_tags_follow_owners_through_rename_and_reject_stale_edits() {
    let (_dir, rt) = project(false);
    rt.create("location", "Library", None).unwrap();
    rt.create("location", "Other", None).unwrap();
    rt.create("episode", "ep-02", None).unwrap();
    let folder = rt.root.join("assets/locations/Library");
    let profile = folder.join("profile.md");
    let text = "# 描述\n原始资料\n";
    fs::write(&profile, text).unwrap();
    assert!(rt.location_tags(None).unwrap().assignments.is_empty());
    let file = folder.join(TAG_FILE);
    let ep1 = rt.root.join("episodes/ep-01/acts").join(ID_FILE);
    assert!(!file.exists() && !ep1.exists());
    assert!(rt
        .location_tags(change("Library", &[], &["ep-01", "missing"]))
        .is_err());
    assert!(!file.exists() && !ep1.exists());
    let tags = rt
        .location_tags(change("Library", &[], &["ep-01", "ep-02"]))
        .unwrap();
    assert_eq!(tags.assignments["Library"], ["ep-01", "ep-02"]);
    assert!(tags.errors.is_empty());
    assert!(ep1.is_file());
    assert_eq!(fs::read_to_string(&profile).unwrap(), text);
    assert!(!rt
        .root
        .join("assets/locations/Other")
        .join(TAG_FILE)
        .exists());
    let saved = fs::read(&file).unwrap();
    assert!(rt
        .location_tags(change("Library", &["ep-01"], &[]))
        .is_err());
    assert_eq!(fs::read(&file).unwrap(), saved);
    rt.rename("episode", "ep-01", "Opening", None).unwrap();
    rt.rename("location", "Library", "Station", None).unwrap();
    let after = rt.location_tags(None).unwrap();
    assert_eq!(after.assignments["Station"], ["Opening", "ep-02"]);
    assert!(!after.assignments.contains_key("Library"));
    let renamed = rt.root.join("assets/locations/Station");
    assert_eq!(fs::read(renamed.join(TAG_FILE)).unwrap(), saved);
    assert_eq!(
        fs::read_to_string(renamed.join("profile.md")).unwrap(),
        text
    );

    // Simulate a move to Trash followed by re-creating the same episode.
    fs::rename(rt.root.join("episodes/Opening"), rt.root.join("removed")).unwrap();
    rt.create("episode", "Opening", None).unwrap();
    assert_eq!(
        rt.location_tags(None).unwrap().assignments["Station"],
        ["ep-02"]
    );
    let cleared = rt
        .location_tags(change("Station", &["ep-02"], &[]))
        .unwrap();
    assert!(cleared.assignments.is_empty());
    assert!(rt
        .structure()
        .unwrap()
        .episodes
        .iter()
        .all(|ep| ep.acts == ["act-01"]));
}

#[test]
fn location_tags_survive_implicit_episode_migration_and_external_refresh() {
    let (_dir, rt) = project(true);
    let owner = rt.root.join("assets/scenes/车站");
    fs::create_dir_all(&owner).unwrap();
    rt.location_tags(change("车站", &[], &["ep-01"])).unwrap();
    let id = fs::read(rt.root.join("acts").join(ID_FILE)).unwrap();
    rt.create("episode", "ep-02", None).unwrap();
    assert_eq!(
        fs::read(rt.root.join("episodes/ep-01/acts").join(ID_FILE)).unwrap(),
        id
    );
    assert_eq!(
        rt.location_tags(None).unwrap().assignments["车站"],
        ["ep-01"]
    );
    assert!(!owner.join("profile.md").exists());
    assert!(!rt.root.join("assets/locations/车站").exists());
    fs::write(owner.join(TAG_FILE), r#"{"episodes":[],"note":"custom"}"#).unwrap();
    assert!(rt.location_tags(None).unwrap().assignments.is_empty());
    rt.location_tags(change("车站", &[], &["ep-02"])).unwrap();
    let raw = fs::read_to_string(owner.join(TAG_FILE)).unwrap();
    assert!(raw.contains("custom"));
    fs::write(owner.join(TAG_FILE), "user content").unwrap();
    assert!(rt.location_tags(None).unwrap().errors.contains_key("车站"));
    assert!(rt.location_tags(change("车站", &[], &["ep-02"])).is_err());
    assert_eq!(
        fs::read_to_string(owner.join(TAG_FILE)).unwrap(),
        "user content"
    );
}

#[cfg(unix)]
#[test]
fn location_tags_never_follow_symlinks_or_replace_conflicting_markers() {
    use std::os::unix::fs::symlink;
    let (_dir, rt) = project(false);
    rt.create("location", "Library", None).unwrap();
    rt.create("episode", "ep-02", None).unwrap();
    let file = rt.root.join("assets/locations/Library").join(TAG_FILE);
    let outside = tempfile::NamedTempFile::new().unwrap();
    fs::write(outside.path(), r#"{"episodes":[]}"#).unwrap();
    symlink(outside.path(), &file).unwrap();
    assert!(rt
        .location_tags(None)
        .unwrap()
        .errors
        .contains_key("Library"));
    assert!(rt
        .location_tags(change("Library", &[], &["ep-01"]))
        .is_err());
    assert_eq!(
        fs::read_to_string(outside.path()).unwrap(),
        r#"{"episodes":[]}"#
    );
    fs::remove_file(&file).unwrap();
    let marker = rt.root.join("episodes/ep-01/acts").join(ID_FILE);
    symlink(outside.path(), &marker).unwrap();
    assert!(rt
        .location_tags(change("Library", &[], &["ep-01"]))
        .is_err());
    fs::remove_file(&marker).unwrap();
    rt.location_tags(change("Library", &[], &["ep-01"]))
        .unwrap();
    fs::copy(marker, rt.root.join("episodes/ep-02/acts").join(ID_FILE)).unwrap();
    assert!(rt.location_tags(None).is_err());
}
