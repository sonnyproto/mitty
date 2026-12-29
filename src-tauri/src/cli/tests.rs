use super::*;

fn parse(args: &[&str]) -> Cli {
    Cli::try_parse_from(std::iter::once("mitty").chain(args.iter().copied())).unwrap()
}

#[test]
fn clip_pool_imports_list_edits_and_stack_targets_stay_scoped() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("project");
    project::init(&root).unwrap();
    std::fs::create_dir_all(root.join("episodes/ep-01/acts/second")).unwrap();
    let lease = ProjectRuntime::try_lease(&root).unwrap().unwrap();
    let rt = ProjectRuntime::open(root.clone(), None, lease).unwrap();
    let run = |args: &[&str]| {
        tauri::async_runtime::block_on(execute(&rt, &parse(args), false)).map(|data| json!(data))
    };
    let import = |clip: &str, name: &str| {
        let path = dir.path().join(name);
        std::fs::write(&path, b"placeholder").unwrap();
        let rows = run(&["import", "-e", "ep-01", "-c", clip, path.to_str().unwrap()]).unwrap();
        assert_eq!(
            rows[0]["relPath"],
            format!("episodes/ep-01/acts/{clip}/generations/{name}")
        );
        rows[0]["id"].as_str().unwrap().to_owned()
    };
    let a = import("act-01", "a.png");
    let b = import("act-01", "b.png");
    let other = import("second", "other.png");
    let rows = run(&["pool", "list", "--clip", "act-01"]).unwrap();
    assert_eq!(rows.as_array().unwrap().len(), 2);
    assert_eq!(rows[0]["clipIds"], json!(["act-01"]));
    assert_eq!(rows[0]["assetId"], a);
    let all = run(&["pool", "list"]).unwrap();
    assert_eq!(all.as_array().unwrap().len(), 3);
    assert_eq!(all[2]["assetId"], other);
    let saved = manifest::hash_manifest_file(&root);
    assert!(run(&["pool", "edit", &other, "-c", "act-01", "--title", "bad"]).is_err());
    assert!(run(&["pool", "edit", &a, "-c", "act-01", "--group", "3"]).is_err());
    assert_eq!(saved, manifest::hash_manifest_file(&root));
    let rows = run(&[
        "-c", "act-01", "pool", "edit", &b, "--group", "1", "--title", "Take",
    ])
    .unwrap();
    assert_eq!(rows.as_array().unwrap().len(), 2);
    assert_eq!(rows[1]["title"], "Take");
    assert_eq!(rows[1]["group"], 1);
    assert_eq!(rows[1]["version"], 2);
}

#[test]
fn terminal_desktop_requests_remain_bound_after_changing_directories() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join(".");
    let root = canonical(&path).unwrap();
    for args in [
        &["--active", "status"][..],
        &["--active", "ui", "state"],
        &["ui", "state"],
        &["ui", "close"],
        &["ui", "play"],
        &["ui", "terminal", "list"],
    ] {
        let mut cli = parse(args);
        assert!(cli.target_desktop(Some(&path)).unwrap());
        assert_eq!(cli.project.as_ref(), Some(&root), "{args:?}");
        assert!(!cli.active);

        let mut external = parse(args);
        assert!(external.target_desktop(None).unwrap());
        assert!(external.project.is_none());
    }
}

#[test]
fn terminal_project_does_not_redirect_lifecycle_or_file_commands() {
    let dir = tempfile::tempdir().unwrap();
    let gone = dir.path().join("missing");
    for args in [
        &["ui", "launch"][..],
        &["ui", "open", "other"],
        &["ui", "recent"],
        &["ui", "forget", "other"],
        &["ui", "quit"],
        &["--active", "ui", "recent"],
    ] {
        let mut cli = parse(args);
        assert!(cli.target_desktop(Some(&gone)).unwrap());
        assert!(cli.project.is_none(), "{args:?}");
    }
    let mut local = parse(&["status"]);
    assert!(!local.target_desktop(Some(&gone)).unwrap());
    assert!(local.project.is_none());
    for args in [["--active", "status"], ["ui", "state"]] {
        let mut cli = parse(&args);
        assert!(cli.target_desktop(Some(&gone)).is_err());
    }
}

#[test]
fn explicit_project_wins_over_the_terminal_and_conflicts_with_active() {
    let dir = tempfile::tempdir().unwrap();
    let project = dir.path().to_str().unwrap();
    let gone = dir.path().join("missing");
    let mut ui = parse(&["-p", project, "ui", "state"]);
    assert!(ui.target_desktop(Some(&gone)).unwrap());
    assert_eq!(ui.project, Some(canonical(dir.path()).unwrap()));

    let mut file = parse(&["-p", project, "status"]);
    assert!(!file.target_desktop(Some(&gone)).unwrap());
    assert_eq!(file.project.as_deref(), Some(dir.path()));
    assert!(Cli::try_parse_from(["mitty", "-p", project, "--active", "status"]).is_err());
}
