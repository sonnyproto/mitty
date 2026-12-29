use serde_json::{json, Value};
use std::{
    fs,
    io::Write,
    path::Path,
    process::{Command, Stdio},
};
use tempfile::tempdir;

fn exec(root: &Path, args: &[&str], stdin: Option<&str>, code: i32) -> Value {
    let mut process = Command::new(env!("CARGO_BIN_EXE_mitty-cli"))
        .args(["--json", "-p"])
        .arg(root)
        .args(args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    if let Some(text) = stdin {
        process
            .stdin
            .take()
            .unwrap()
            .write_all(text.as_bytes())
            .unwrap();
    }
    let out = process.wait_with_output().unwrap();
    assert_eq!(
        out.status.code(),
        Some(code),
        "{args:?}: {} {}",
        String::from_utf8_lossy(&out.stdout),
        String::from_utf8_lossy(&out.stderr)
    );
    let data: Value =
        serde_json::from_slice(if code == 0 { &out.stdout } else { &out.stderr }).unwrap();
    assert_eq!(data["ok"], code == 0);
    if code == 0 {
        data["data"].clone()
    } else {
        data
    }
}
fn run(root: &Path, args: &[&str]) -> Value {
    exec(root, args, None, 0)
}
fn make(path: &Path, filter: &str) {
    assert!(Command::new("ffmpeg")
        .args(["-loglevel", "error", "-f", "lavfi", "-i", filter])
        .arg(path)
        .status()
        .unwrap()
        .success());
}

// On Unix, both possible desktop descriptor directories can be isolated by
// setting HOME and XDG_CACHE_HOME for just this child process.
#[cfg(unix)]
#[test]
fn a_closed_terminal_project_cannot_fall_back_to_another_project_or_headless_mode() {
    let temp = tempdir().unwrap();
    let owner = temp.path().join("terminal owner");
    let cwd = temp.path().join("working directory");
    for project in [&owner, &cwd] {
        fs::create_dir_all(project.join("acts")).unwrap();
    }
    for args in [["--active", "status"], ["ui", "state"]] {
        let output = Command::new(env!("CARGO_BIN_EXE_mitty-cli"))
            .current_dir(&cwd)
            .env("HOME", temp.path())
            .env("XDG_CACHE_HOME", temp.path())
            .env("MITTY_CLI_PROFILE", "closedtest")
            .env("MITTY_PROJECT", &owner)
            .args(args)
            .output()
            .unwrap();
        assert!(!output.status.success());
        let failure: Value = serde_json::from_slice(&output.stderr).unwrap();
        assert!(
            failure["error"].as_str().unwrap().contains("not open"),
            "{failure}"
        );
        assert!(!owner.join(".mitty").exists());
        assert!(!cwd.join(".mitty").exists());
    }
}

#[test]
fn projects_draft_conflicts_and_discovery() {
    let tmp = tempdir().unwrap();
    let root = tmp.path();
    let schema = run(root, &["schema"]);
    assert!(schema["cli"]["commands"].as_array().unwrap().len() >= 14);
    run(root, &["init"]);
    assert!(root.join("episodes/ep-01/acts/act-01/draft.md").is_file());
    assert_eq!(run(root, &["schema", "cut", "trim"])["cli"]["name"], "trim");
    let nested = root.join("episodes/ep-01/acts/act-01/generations");
    let child = Command::new(env!("CARGO_BIN_EXE_mitty-cli"))
        .current_dir(&nested)
        .arg("status")
        .output()
        .unwrap();
    assert!(child.status.success());
    let status: Value = serde_json::from_slice(&child.stdout).unwrap();
    assert_eq!(
        status["data"]["projectRoot"],
        json!(dunce::canonicalize(root).unwrap())
    );
    assert!(!nested.parent().unwrap().join(".mitty").exists());
    let d = exec(
        root,
        &["draft", "set", "--file", "-"],
        Some("世界\nWorld\n"),
        0,
    );
    assert_eq!(d["content"], "世界\nWorld\n");
    let rev = d["revision"].as_str().unwrap();
    run(root, &["draft", "set", "--text", "v2", "--expect", rev]);
    exec(
        root,
        &["draft", "set", "--text", "oops", "--expect", rev],
        None,
        3,
    );
    run(root, &["init"]);
    assert_eq!(run(root, &["draft", "get"])["content"], "v2");
    run(root, &["environment", "create", "纽约 车站"]);
    run(root, &["environment", "rename", "纽约 车站", "地下站"]);
    assert_eq!(run(root, &["environment", "list"]), json!(["地下站"]));
    run(root, &["act", "create", "序"]);
    exec(root, &["draft", "get"], None, 1);
    run(root, &["episode", "create", "ep-02"]);
    run(root, &["episode", "rename", "ep-02", "后篇"]);
    run(root, &["draft", "set", "-e", "后篇", "--text", "hello"]);
    assert_eq!(
        run(root, &["draft", "get", "-e", "后篇"])["content"],
        "hello"
    );
    assert_eq!(
        run(root, &["draft", "get", "-e", "ep-01", "-a", "act-01"])["content"],
        "v2"
    );
    exec(root, &["character", "create", "../outside"], None, 1);
    exec(root, &["cut", "split", "--at", "no"], None, 2);
    let board = root.join(".mitty/board.yaml");
    fs::write(&board, "assets: [").unwrap();
    exec(root, &["status"], None, 1);
    assert_eq!(fs::read_to_string(&board).unwrap(), "assets: [");
}

#[test]
fn descriptions_stay_with_their_owner_and_out_of_memory_and_drafts() {
    let tmp = tempdir().unwrap();
    let root = tmp.path();
    run(root, &["init"]);
    let ep = run(root, &["description", "get", "-e", "ep-01"]);
    let act = run(root, &["description", "get", "-a", "act-01"]);
    assert_eq!(ep["source"], "episodes/ep-01/description.md");
    assert_eq!(act["source"], "episodes/ep-01/acts/act-01/description.md");
    for doc in [&ep, &act] {
        assert_eq!(doc["exists"], false);
        assert!(!root.join(doc["source"].as_str().unwrap()).exists());
    }
    let stale = ep["revision"].as_str().unwrap();
    run(
        root,
        &["description", "set", "--text", "Episode", "--expect", stale],
    );
    exec(
        root,
        &["description", "set", "--text", "Stale", "--expect", stale],
        None,
        3,
    );
    let a = exec(
        root,
        &[
            "description",
            "set",
            "-a",
            "act-01",
            "--file",
            "-",
            "--expect",
            act["revision"].as_str().unwrap(),
        ],
        Some("Act one"),
        0,
    );
    let path = root.join(a["source"].as_str().unwrap());
    fs::write(&path, "External").unwrap();
    exec(
        root,
        &[
            "description",
            "set",
            "-a",
            "act-01",
            "--text",
            "Stale",
            "--expect",
            a["revision"].as_str().unwrap(),
        ],
        None,
        3,
    );
    assert_eq!(fs::read_to_string(path).unwrap(), "External");
    assert_eq!(run(root, &["draft", "get"])["content"], "");
    assert_eq!(run(root, &["memory", "list"])["entries"], json!([]));
    run(root, &["act", "create", "Second"]);
    run(root, &["act", "order", "Second", "act-01"]);
    assert_eq!(
        run(root, &["description", "list"])["items"][0]["summary"],
        "Episode"
    );
    let ordered = run(root, &["description", "list", "-e", "ep-01"]);
    assert_eq!(ordered["items"][0]["act"], "Second");
    assert_eq!(ordered["items"][1]["summary"], "External");
    run(root, &["act", "rename", "act-01", "Opening"]);
    run(root, &["episode", "rename", "ep-01", "First"]);
    assert_eq!(
        run(root, &["description", "get", "-e", "First"])["content"],
        "Episode"
    );
    assert_eq!(
        run(root, &["description", "get", "-a", "Opening"])["content"],
        "External"
    );
    exec(
        root,
        &["description", "set", "-a", "act-01", "--text", "Wrong"],
        None,
        1,
    );
    exec(
        root,
        &["description", "set", "-e", "ep-01", "--text", "Wrong"],
        None,
        1,
    );
    assert!(!root.join("episodes/ep-01").exists());
    assert!(!root.join("episodes/First/acts/act-01").exists());
}

#[test]
fn implicit_descriptions_survive_episode_migration_and_reject_stale_revisions() {
    for rename in [true, false] {
        let tmp = tempdir().unwrap();
        let root = tmp.path();
        fs::create_dir(root.join(".mitty")).unwrap();
        let ep = run(root, &["description", "set", "--text", "Overview"]);
        let act = run(
            root,
            &["description", "set", "-a", "act-01", "--text", "Opening"],
        );
        assert_eq!(ep["source"], "episode-description.md");
        assert_eq!(act["source"], "acts/act-01/description.md");
        assert!(!root.join("episodes").exists());
        let id = if rename {
            run(root, &["episode", "rename", "ep-01", "New"]);
            "New"
        } else {
            run(root, &["episode", "create", "ep-02"]);
            "ep-01"
        };
        assert!(!root.join("episode-description.md").exists());
        assert!(!root.join("acts").exists());
        assert_eq!(
            run(root, &["description", "get", "-e", id])["content"],
            "Overview"
        );
        assert_eq!(
            run(root, &["description", "get", "-e", id, "-a", "act-01"])["content"],
            "Opening"
        );
        exec(
            root,
            &[
                "description",
                "set",
                "-e",
                id,
                "--text",
                "Wrong",
                "--expect",
                ep["revision"].as_str().unwrap(),
            ],
            None,
            3,
        );
    }
}

#[test]
fn description_previews_are_bounded_and_skip_drafts() {
    let tmp = tempdir().unwrap();
    let root = tmp.path();
    run(root, &["init"]);
    fs::write(root.join("episodes/ep-01/acts/act-01/draft.md"), [0xff]).unwrap();
    let text = "界".repeat(300);
    run(root, &["description", "set", "--text", &text]);
    for i in 2..=21 {
        fs::create_dir(root.join(format!("episodes/ep-{i:02}"))).unwrap();
    }
    let first = run(root, &["description", "list"]);
    assert_eq!(first["items"].as_array().unwrap().len(), 20);
    assert_eq!(first["items"][0]["summary"], "界".repeat(240));
    assert_eq!(first["items"][0]["truncated"], true);
    assert_eq!(first["nextOffset"], 20);
    let last = run(root, &["description", "list", "--offset", "20"]);
    assert_eq!(last["items"].as_array().unwrap().len(), 1);
    assert!(last["nextOffset"].is_null());
    assert_eq!(
        run(root, &["description", "get", "-e", "ep-01"])["content"],
        text
    );
    exec(root, &["description", "get"], None, 1);
    exec(root, &["description", "list", "-a", "act-01"], None, 1);
}

#[cfg(unix)]
#[test]
fn description_links_cannot_redirect_reads_or_writes() {
    let tmp = tempdir().unwrap();
    let root = tmp.path();
    run(root, &["init"]);
    let outside = tmp.path().join("private.md");
    fs::write(&outside, "Keep").unwrap();
    std::os::unix::fs::symlink(&outside, root.join("episodes/ep-01/description.md")).unwrap();
    exec(root, &["description", "get"], None, 1);
    exec(root, &["description", "list"], None, 1);
    exec(root, &["description", "set", "--text", "Wrong"], None, 1);
    assert_eq!(fs::read_to_string(outside).unwrap(), "Keep");
}

#[test]
fn empty_projects_keep_their_first_episode_and_act() {
    let tmp = tempdir().unwrap();
    let root = tmp.path();
    // Opened folders may have no episode, act or draft on disk yet.
    fs::create_dir(root.join(".mitty")).unwrap();
    let initial = run(root, &["episode", "list"]);
    assert_eq!(initial[0]["acts"], json!(["act-01"]));
    assert_eq!(initial[0]["implicitRoot"], true);
    assert!(!root.join("episodes").exists());
    run(root, &["episode", "create", "ep-02"]);
    for ep in ["ep-01", "ep-02"] {
        let act = root.join(format!("episodes/{ep}/acts/act-01"));
        assert!(act.join("generations").is_dir());
        assert_eq!(fs::read_to_string(act.join("draft.md")).unwrap(), "");
        run(root, &["draft", "set", "-e", ep, "--text", ep]);
    }
    run(root, &["act", "rename", "act-01", "开场", "-e", "ep-02"]);
    run(root, &["episode", "rename", "ep-01", "雨夜"]);
    assert_eq!(run(root, &["act", "list", "-e", "雨夜"]), json!(["act-01"]));
    assert_eq!(
        run(root, &["draft", "get", "-e", "雨夜"])["content"],
        "ep-01"
    );
    assert_eq!(
        run(root, &["draft", "get", "-e", "ep-02"])["content"],
        "ep-02"
    );
    run(root, &["act", "create", "开场", "-e", "雨夜"]);
    exec(
        root,
        &["act", "rename", "act-01", "开场", "-e", "雨夜"],
        None,
        1,
    );
    assert_eq!(
        run(root, &["draft", "get", "-e", "雨夜", "-a", "act-01"])["content"],
        "ep-01"
    );
}

#[test]
fn virtual_folders_can_be_renamed_before_writing() {
    let tmp = tempdir().unwrap();
    let root = tmp.path();
    fs::create_dir_all(root.join("acts")).unwrap();
    run(root, &["init"]);
    run(root, &["act", "rename", "act-01", "原点"]);
    assert!(root.join("acts/原点/draft.md").is_file());
    run(root, &["episode", "rename", "ep-01", "起始"]);
    assert_eq!(run(root, &["act", "list"]), json!(["原点"]));
    assert!(root.join("episodes/起始/acts/原点/draft.md").is_file());
    fs::create_dir(root.join("episodes/空集")).unwrap();
    run(root, &["act", "create", "act-02", "-e", "空集"]);
    assert_eq!(
        run(root, &["act", "list", "-e", "空集"]),
        json!(["act-01", "act-02"])
    );
    assert!(root.join("episodes/空集/acts/act-01/draft.md").is_file());
}

#[test]
fn busy_project_and_collisions() {
    let tmp = tempdir().unwrap();
    let project = tmp.path().join("editing");
    let root = project.as_path();
    run(root, &["init"]);
    run(root, &["draft", "set", "--text", "local work"]);
    let lease = fs::File::options()
        .read(true)
        .write(true)
        .open(root.join(".mitty/editor.lock"))
        .unwrap();
    lease.try_lock().unwrap();
    assert_eq!(
        exec(root, &["draft", "set", "--text", "collision"], None, 3)["code"],
        "conflict"
    );
    drop(lease);
    assert_eq!(run(root, &["draft", "get"])["content"], "local work");
    let src = tmp.path().join("test.mp4");
    fs::write(&src, b"invalid data").unwrap();
    fs::create_dir_all(root.join("generations")).unwrap();
    let subtitle = root.join("generations/test.srt");
    fs::write(&subtitle, "earlier dialogue").unwrap();
    let media = run(
        root,
        &["import", src.to_str().unwrap(), src.to_str().unwrap()],
    );
    assert_eq!(media[0]["relPath"], "generations/test_2.mp4");
    assert_eq!(media[1]["relPath"], "generations/test_3.mp4");
    assert_eq!(fs::read_to_string(subtitle).unwrap(), "earlier dialogue");
    assert_eq!(run(root, &["index"])["errors"].as_array().unwrap().len(), 2);
    assert_eq!(run(root, &["status"])["stats"]["errored"], 2);
    let id = media[0]["id"].as_str().unwrap();
    run(root, &["asset", "note", id, "extra info"]);
    let selection = run(root, &["asset", "list", "--search", "extra"]);
    assert_eq!(selection[0]["id"], id);
    run(root, &["asset", "pick", id]);
    assert_eq!(run(root, &["asset", "unpick", id])["picked"], false);
    let rev = run(root, &["srt", "set", id, "--text", "current"]);
    run(root, &["srt", "set", id, "--text", "next"]);
    exec(
        root,
        &[
            "srt",
            "clear",
            id,
            "--expect",
            rev["revision"].as_str().unwrap(),
        ],
        None,
        3,
    );
    assert_eq!(run(root, &["srt", "get", id])["content"], "next");
    run(root, &["srt", "clear", id]);
    assert!(!root.join("generations/test_2.srt").exists());
}

#[test]
fn library_names_search_and_legacy_media_stay_in_their_folders() {
    let tmp = tempdir().unwrap();
    let path = tmp.path().join("library");
    let root = path.as_path();
    let initial = run(root, &["init"]);
    for subdir in ["characters", "locations", "props"] {
        assert!(root.join("assets").join(subdir).is_dir());
        assert_eq!(initial["structure"][subdir], json!([]));
    }
    assert!(!root.join("assets/environments").exists());
    for kind in ["prop", "location", "character"] {
        run(root, &[kind, "create", "Metro 纽约"]);
    }
    for folder in ["assets/scenes/旧站", "assets/environments/站台"] {
        fs::create_dir_all(root.join(folder)).unwrap();
    }
    for i in 1..=150 {
        fs::create_dir_all(root.join(format!("assets/locations/街区 {i:03}"))).unwrap();
        fs::create_dir_all(root.join(format!("assets/props/灯具 {i:03}"))).unwrap();
    }
    let many = run(root, &["library"]);
    assert_eq!(many["props"].as_array().unwrap().len(), 151);
    assert_eq!(many["locations"].as_array().unwrap().len(), 153);
    assert_eq!(
        run(root, &["library", "  纽约  mEtRo "]),
        json!({"characters":["Metro 纽约"],"locations":["Metro 纽约"],"props":["Metro 纽约"]})
    );
    assert_eq!(
        run(root, &["library", "150", "--kind", "prop"]),
        json!({"characters":[],"locations":[],"props":["灯具 150"]})
    );
    assert_eq!(run(root, &["environment", "list"]), many["locations"]);
    assert_eq!(run(root, &["location", "list"]), many["locations"]);
    assert_eq!(run(root, &["prop", "list"]), many["props"]);
    let src = tmp.path().join("ref.mp4");
    make(&src, "color=c=red:s=160x90:d=0.5:r=24");
    let input = src.to_str().unwrap();
    for (option, name, directory) in [
        ("--location", "旧站", "scenes"),
        ("--environment", "站台", "environments"),
        ("--location", "Metro 纽约", "locations"),
        ("--prop", "Metro 纽约", "props"),
    ] {
        let file = run(root, &["import", option, name, input]);
        let rel = format!("assets/{directory}/{name}/ref.mp4");
        assert_eq!(file[0]["relPath"], rel);
        let items = run(root, &["asset", "list", option, name]);
        assert_eq!(items.as_array().unwrap().len(), 1);
        assert_eq!(items[0]["relPath"], rel);
    }
    assert!(!root.join("assets/locations/旧站").exists());
    assert!(!root.join("assets/locations/站台").exists());
    let summary = run(root, &["status"]);
    assert_eq!(summary["structure"]["environments"], many["locations"]);
    assert_eq!(summary["structure"]["hasUnsorted"], false);
    assert_eq!(run(root, &["asset", "list", "--generations"]), json!([]));
    assert_eq!(
        run(root, &["asset", "list", "--environment", "旧站"]),
        run(root, &["asset", "list", "--location", "旧站"])
    );
    exec(
        root,
        &[
            "asset",
            "list",
            "--prop",
            "Metro 纽约",
            "--location",
            "旧站",
        ],
        None,
        2,
    );
    exec(
        root,
        &["import", "--prop", "Metro 纽约", "--act", "act-01", input],
        None,
        1,
    );
    exec(
        root,
        &[
            "import",
            "--location",
            "旧站",
            "--prop",
            "Metro 纽约",
            input,
        ],
        None,
        2,
    );
    exec(root, &["location", "rename", "站台", "旧站"], None, 1);
    let prop = "assets/props/Metro 纽约/ref.mp4";
    let scene = "assets/scenes/旧站/ref.mp4";
    let cut = run(root, &["cut", "append", scene, "-a", "act-01"]);
    let shot = cut["cut"]["clips"][0]["id"].as_str().unwrap();
    run(
        root,
        &[
            "cut", "layer", "add", shot, prop, "--id", "object", "-a", "act-01",
        ],
    );
    run(root, &["prop", "rename", "Metro 纽约", "门票"]);
    run(root, &["location", "rename", "旧站", "北站"]);
    let episode = run(root, &["cut", "show", "--scope", "episode"]);
    let shot = &episode["cut"]["clips"][0];
    assert_eq!(shot["assetRelPath"], "assets/scenes/北站/ref.mp4");
    assert_eq!(
        shot["composition"]["layers"][0]["assetRelPath"],
        "assets/props/门票/ref.mp4"
    );
    assert!(root.join("assets/locations/Metro 纽约/ref.mp4").is_file());
    assert!(root.join("assets/characters/Metro 纽约").is_dir());
    fs::create_dir_all(root.join("assets/locations/站台")).unwrap();
    exec(root, &["location", "rename", "站台", "出口"], None, 1);
    assert!(root.join("assets/environments/站台/ref.mp4").is_file());
    assert!(root.join("assets/locations/站台").is_dir());
}

#[test]
fn image_tags_survive_index_upgrades_renames_and_archiving() {
    let tmp = tempdir().unwrap();
    let root = tmp.path();
    run(root, &["init"]);
    let image = "assets/characters/Pilot/visuals/look.png";
    let other = "generations/look.png";
    fs::create_dir_all(root.join(image).parent().unwrap()).unwrap();
    fs::create_dir_all(root.join("generations")).unwrap();
    make(&root.join(image), "color=c=blue:s=64x64:r=25:d=0.04");
    fs::copy(root.join(image), root.join(other)).unwrap();
    let board = root.join(".mitty/board.yaml");
    let old = format!(
        "version: 1\nassets:\n  {image}:\n    x: 42\n    y: 16\n    picked: true\n    note: portrait\n    custom: keep\n  {other}:\n    x: 1\n    y: 2\n"
    );
    fs::write(&board, &old).unwrap();
    let first = run(root, &["asset", "show", image]);
    assert_eq!(first["tags"], json!({}));
    assert_eq!(fs::read_to_string(&board).unwrap(), old);
    let db = root.join(".mitty/index.db");
    rusqlite::Connection::open(&db)
        .unwrap()
        .execute_batch("ALTER TABLE assets DROP COLUMN tags_json")
        .unwrap();

    let id = first["id"].as_str().unwrap();
    let tagged = run(root, &["asset", "tag", id, " 画风 ", " 动漫 "]);
    assert_eq!(tagged["tags"], json!({"画风":"动漫"}));
    assert_eq!(tagged["picked"], true);
    assert_eq!(tagged["note"], "portrait");
    assert_eq!(tagged["canvasX"], 42.0);
    assert_eq!(run(root, &["asset", "show", other])["tags"], json!({}));
    run(root, &["asset", "tag", other, "画风", "动漫"]);
    run(root, &["asset", "tag", image, "Light", "Warm = Gold"]);
    let matching = [
        "asset",
        "list",
        "--references",
        "--character",
        "Pilot",
        "--tag",
        "画风=动漫",
        "--tag",
        "Light=Warm = Gold",
    ];
    let filtered = run(root, &matching);
    assert_eq!(filtered.as_array().unwrap().len(), 1);
    assert_eq!(filtered[0]["id"], id);
    assert_eq!(
        run(root, &["asset", "list", "--search", "light=warm"]),
        filtered
    );
    run(root, &["asset", "reject", image]);
    let changed = run(root, &["asset", "tag", image, "画风", "真人"]);
    assert_eq!(
        changed["tags"],
        json!({"画风":"真人","Light":"Warm = Gold"})
    );
    assert_eq!(changed["referenceRejected"], true);
    assert_eq!(run(root, &matching), json!([]));
    assert_eq!(
        run(root, &["asset", "list", "--tag", "画风=真人"]),
        json!([])
    );
    let audit = run(
        root,
        &["asset", "list", "--include-rejected", "--tag", "画风=真人"],
    );
    assert_eq!(audit[0]["id"], id);
    run(root, &["asset", "restore", image]);
    assert_eq!(run(root, &matching), json!([]));
    run(root, &["character", "rename", "Pilot", "Captain"]);
    let moved = run(root, &["asset", "archive", other, "-a", "act-01"]);
    let moved_path = moved["relPath"].as_str().unwrap();
    assert_eq!(moved["tags"], json!({"画风":"动漫"}));
    fs::remove_file(db).unwrap();
    assert_eq!(run(root, &["index"])["stats"]["ready"], 2);
    assert_eq!(
        run(root, &["asset", "show", moved_path])["tags"],
        moved["tags"]
    );
    let new = "assets/characters/Captain/visuals/look.png";
    assert_eq!(run(root, &["asset", "show", new])["tags"], changed["tags"]);
    let removed = run(root, &["asset", "untag", new, "Light"]);
    assert_eq!(removed["tags"], json!({"画风":"真人"}));
    assert_eq!(
        run(root, &["asset", "untag", new, "画风"])["tags"],
        json!({})
    );
    let saved = fs::read_to_string(&board).unwrap();
    assert!(saved.contains("custom: keep"));
    assert_eq!(saved.matches("tags:").count(), 1);
}

#[test]
fn image_tags_refuse_invalid_edits_and_filters() {
    let tmp = tempdir().unwrap();
    let root = tmp.path();
    run(root, &["init"]);
    let image = "generations/still.png";
    let voice = "generations/take.wav";
    let video = "generations/video.mp4";
    let idea = "ideas/media/card.png";
    for path in [image, voice, video, idea] {
        fs::create_dir_all(root.join(path).parent().unwrap()).unwrap();
        fs::write(root.join(path), b"placeholder").unwrap();
    }
    run(root, &["asset", "tag", image, "画风", "动漫"]);
    let board = root.join(".mitty/board.yaml");
    let before = fs::read_to_string(&board).unwrap();
    for path in [voice, video, idea] {
        exec(root, &["asset", "tag", path, "画风", "真人"], None, 1);
        exec(root, &["asset", "untag", path, "画风"], None, 1);
    }
    for (key, value) in [("  ", "style"), ("画风", " "), ("a=b", "c")] {
        exec(root, &["asset", "tag", image, key, value], None, 1);
    }
    for filter in ["=value", "key=", "key", "key=  "] {
        exec(root, &["asset", "list", "--tag", filter], None, 2);
    }
    assert_eq!(fs::read_to_string(board).unwrap(), before);
}

#[test]
fn library_references_survive_rebuilds_without_changing_selections() {
    let tmp = tempdir().unwrap();
    let project = tmp.path().join("references");
    let root = project.as_path();
    run(root, &["init"]);
    let file = tmp.path().join("pilot.png");
    make(&file, "color=c=blue:s=64x64:r=25:d=0.04");
    let src = file.to_str().unwrap();
    let first = "assets/characters/Pilot/visuals/old.png";
    let old_board = format!("version: 1\nassets:\n  {first}:\n    x: 77\n    y: 33\n    picked: true\n    note: old\n    custom: untouched\n");
    let board = root.join(".mitty/board.yaml");
    let db = root.join(".mitty/index.db");
    fs::create_dir_all(root.join("assets/characters/Pilot/visuals")).unwrap();
    fs::copy(&file, root.join(first)).unwrap();
    fs::write(&board, &old_board).unwrap();
    let refs = ["asset", "list", "--references", "--character", "Pilot"];
    assert_eq!(run(root, &refs)[0]["referenceRejected"], false);
    assert_eq!(fs::read_to_string(&board).unwrap(), old_board);
    // Simulate an old SQLite cache that predates the reference column.
    rusqlite::Connection::open(&db)
        .unwrap()
        .execute_batch("ALTER TABLE assets DROP COLUMN reference_rejected")
        .unwrap();
    let imported = run(root, &["import", "--character", "Pilot", src, src]);
    let second = imported[0]["id"].as_str().unwrap();
    let third = imported[1]["id"].as_str().unwrap();
    assert_eq!(run(root, &refs).as_array().unwrap().len(), 3);
    let rejected = run(root, &["asset", "reject", first]);
    assert_eq!(rejected["referenceRejected"], true);
    assert_eq!(rejected["picked"], true);
    assert_eq!(rejected["canvasX"], 77.0);
    assert_eq!(rejected["note"], "old");
    assert_eq!(run(root, &refs).as_array().unwrap().len(), 2);
    assert_eq!(run(root, &["asset", "list", "--search", "old"]), json!([]));
    let audit = run(root, &["asset", "list", "--include-rejected", "--picked"]);
    assert_eq!(audit[0]["relPath"], first);
    assert_eq!(audit[0]["referenceRejected"], true);
    run(root, &["asset", "reject", second]);
    run(root, &["asset", "reject", third]);
    run(root, &["asset", "note", first, "updated"]);
    run(root, &["asset", "unpick", first]);
    run(root, &["asset", "move", first, "23", "74"]);
    assert_eq!(run(root, &refs), json!([]));
    exec(
        root,
        &["asset", "list", "--references", "--include-rejected"],
        None,
        2,
    );
    let version = fs::read_to_string(&board).unwrap();
    assert!(version.contains("custom: untouched"));
    assert_eq!(version.matches("reference_rejected: true").count(), 3);
    fs::remove_file(db).unwrap();
    assert_eq!(run(root, &refs), json!([]));
    run(root, &["character", "rename", "Pilot", "Captain"]);
    let restored = run(
        root,
        &[
            "asset",
            "restore",
            "assets/characters/Captain/visuals/old.png",
        ],
    );
    assert_eq!(restored["referenceRejected"], false);
    assert_eq!(restored["picked"], false);
    assert_eq!(restored["canvasX"], 23.0);
    assert_eq!(restored["note"], "updated");
    assert_eq!(
        run(root, &["asset", "list", "--references"])
            .as_array()
            .unwrap()
            .len(),
        1
    );
    for (folder, option) in [
        ("scenes", "--location"),
        ("environments", "--location"),
        ("locations", "--location"),
        ("props", "--prop"),
    ] {
        let name = format!("Test {folder}");
        let dir = root.join("assets").join(folder).join(&name);
        fs::create_dir_all(&dir).unwrap();
        fs::copy(&file, dir.join("cover.png")).unwrap();
        let lookup = ["asset", "list", "--references", option, &name];
        let images = run(root, &lookup);
        assert_eq!(images.as_array().unwrap().len(), 1);
        run(
            root,
            &["asset", "reject", images[0]["id"].as_str().unwrap()],
        );
        assert_eq!(run(root, &lookup), json!([]));
    }
    for path in [
        "assets/characters/Captain/voices/voice.wav",
        "assets/characters/Captain/visuals/take.mp4",
        "assets/characters/loose.png",
        "generations/still.png",
    ] {
        fs::create_dir_all(root.join(path).parent().unwrap()).unwrap();
        fs::write(root.join(path), b"unrelated media").unwrap();
        exec(root, &["asset", "reject", path], None, 1);
    }
    let eligible = run(root, &["asset", "list", "--references"]);
    assert_eq!(eligible.as_array().unwrap().len(), 1);
    assert_eq!(eligible[0]["id"], restored["id"]);
}

#[test]
fn legacy_archive_index_and_export() {
    let tmp = tempdir().unwrap();
    let root = tmp.path().join("模型 Film");
    let root = root.as_path();
    fs::create_dir_all(root.join("acts/序")).unwrap();
    fs::create_dir_all(root.join("assets/scenes/城")).unwrap();
    run(root, &["init"]);
    assert!(!root.join("episodes").exists());
    run(root, &["environment", "rename", "城", "城外"]);
    assert!(root.join("assets/scenes/城外").is_dir());
    run(root, &["character", "create", "A B"]);
    let clip = tmp.path().join("片段.mp4");
    let voice = tmp.path().join("声音.wav");
    make(&clip, "testsrc2=size=320x180:rate=24:duration=2");
    make(&voice, "sine=frequency=340:duration=2");
    let refs = run(
        root,
        &[
            "import",
            "--character",
            "A B",
            voice.to_str().unwrap(),
            clip.to_str().unwrap(),
        ],
    );
    assert_eq!(refs[0]["relPath"], "assets/characters/A B/voices/声音.wav");
    assert_eq!(refs[1]["relPath"], "assets/characters/A B/visuals/片段.mp4");
    let voice_id = refs[0]["id"].as_str().unwrap();
    run(root, &["asset", "pick", voice_id]);
    let imported = run(root, &["import", clip.to_str().unwrap()]);
    let id = imported[0]["id"].as_str().unwrap();
    let board_path = root.join(".mitty/board.yaml");
    let mut board = fs::read_to_string(&board_path).unwrap();
    board.push_str("futureBoardField: keep-me\n");
    board = board.replace(
        "  generations/片段.mp4:",
        "  generations/片段.mp4:\n    shotPrompt: original",
    );
    fs::write(&board_path, board).unwrap();
    assert_eq!(run(root, &["index"])["stats"]["ready"], 3);
    run(root, &["asset", "move", id, "-12", "24"]);
    run(root, &["asset", "pick", id]);
    assert_eq!(run(root, &["asset", "show", id])["canvasX"], -12.0);
    assert_eq!(
        run(
            root,
            &[
                "asset",
                "list",
                "--picked",
                "--kind",
                "video",
                "--generations"
            ]
        )[0]["id"],
        id
    );
    let srt = run(root, &["srt", "set", id, "--auto", "--text", "一\n二"]);
    assert!(srt["content"].as_str().unwrap().contains("00:00:00,960"));
    let cut = run(root, &["cut", "append", id]);
    assert!(root.join(".mitty/cut.yaml").is_file());
    let cut_path = root.join(".mitty/cut.yaml");
    let yaml = fs::read_to_string(&cut_path).unwrap();
    fs::write(&cut_path, format!("{yaml}futureTimelineField: keep-me\n")).unwrap();
    exec(
        root,
        &[
            "cut",
            "--expect",
            cut["revision"].as_str().unwrap(),
            "append",
            voice_id,
        ],
        None,
        3,
    );
    let original = &cut["cut"]["clips"];
    let v = original[0]["id"].as_str().unwrap();
    let a = original[1]["id"].as_str().unwrap();
    assert_eq!(original[0]["linkId"], original[1]["linkId"]);
    run(root, &["cut", "append", voice_id, "--at", "0.1"]);
    run(
        root,
        &["cut", "trim", a, "left", "--delta", "0.3", "--solo"],
    );
    let split = run(root, &["cut", "split", v, "--at", "1"]);
    assert_eq!(split["cut"]["clips"].as_array().unwrap().len(), 5);
    assert_eq!(split["cut"]["clips"][0]["startSec"], 0.);
    assert_eq!(split["cut"]["clips"][2]["inSec"], 0.3);
    run(root, &["cut", "unlink", v]);
    run(root, &["cut", "move", a, "--to", "0.2"]);
    run(root, &["cut", "delete", a]);
    assert_eq!(
        run(root, &["cut", "show"])["cut"]["clips"]
            .as_array()
            .unwrap()
            .len(),
        4
    );
    let moved = run(root, &["asset", "archive", id, "-a", "序"]);
    assert_eq!(moved["picked"], true);
    assert!(root.join("acts/序/generations/片段.srt").is_file());
    assert_eq!(
        run(root, &["cut", "show"])["cut"]["clips"][0]["assetId"],
        moved["id"]
    );
    run(root, &["act", "rename", "序", "始"]);
    run(root, &["episode", "create", "ep-02"]);
    run(root, &["episode", "rename", "ep-01", "首集"]);
    run(root, &["character", "rename", "A B", "C"]);
    let new_cut = run(root, &["cut", "show", "--episode", "首集"]);
    let new_video = &new_cut["cut"]["clips"][0];
    let new_id = new_video["assetId"].as_str().unwrap();
    assert_eq!(
        new_video["assetRelPath"],
        "episodes/首集/acts/始/generations/片段.mp4"
    );
    assert_eq!(new_cut["cut"]["futureTimelineField"], "keep-me");
    let board = fs::read_to_string(&board_path).unwrap();
    assert!(board.contains("futureBoardField: keep-me") && board.contains("shotPrompt: original"));
    assert_eq!(
        new_cut["cut"]["clips"][3]["assetRelPath"],
        "assets/characters/C/voices/声音.wav"
    );
    assert_eq!(
        run(root, &["srt", "get", new_id])["content"],
        srt["content"]
    );
    let original_path = root.join(new_video["assetRelPath"].as_str().unwrap());
    let original_bytes = fs::read(&original_path).unwrap();
    exec(
        root,
        &[
            "cut",
            "export",
            original_path.to_str().unwrap(),
            "--force",
            "-e",
            "首集",
        ],
        None,
        1,
    );
    assert_eq!(fs::read(&original_path).unwrap(), original_bytes);
    let master = tmp.path().join("master.mp4");
    run(
        root,
        &["cut", "export", master.to_str().unwrap(), "-e", "首集"],
    );
    let size = fs::metadata(&master).unwrap().len();
    assert!(size > 1024);
    exec(
        root,
        &["cut", "export", master.to_str().unwrap(), "-e", "首集"],
        None,
        1,
    );
    assert_eq!(fs::metadata(&master).unwrap().len(), size);
    let path = root.join("episodes/首集/cut.yaml");
    fs::write(&path, "clips: [").unwrap();
    exec(root, &["cut", "delete", v, "-e", "首集"], None, 1);
    assert_eq!(fs::read_to_string(&path).unwrap(), "clips: [");
    fs::remove_file(root.join(".mitty/index.db")).unwrap();
    assert_eq!(run(root, &["asset", "show", new_id])["picked"], true);
}

fn pixel(path: &Path, time: &str, x: u32, y: u32) -> [u8; 3] {
    let out = Command::new("ffmpeg")
        .args(["-loglevel", "error", "-ss", time, "-i"])
        .arg(path)
        .args([
            "-vf",
            &format!("crop=8:8:{x}:{y},scale=1:1,format=rgb24"),
            "-frames:v",
            "1",
            "-f",
            "rawvideo",
            "pipe:1",
        ])
        .output()
        .unwrap();
    assert!(
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    out.stdout.try_into().unwrap()
}

#[test]
fn fades_render_on_the_finished_picture_and_independent_audio_before_mixing() {
    let tmp = tempdir().unwrap();
    let root = tmp.path();
    run(root, &["init"]);
    assert_eq!(run(root, &["schema", "cut", "fade"])["cli"]["name"], "fade");
    // A1 and A2 occupy separate stereo channels so we can measure each fade
    // in the decoded master without playing any audio.
    make(
        &root.join("take.mp4"),
        "color=white:s=320x180:r=24:d=2[out0];aevalsrc=0.25*sin(2*PI*600*t)|0:s=48000:d=2[out1]",
    );
    make(
        &root.join("voice.wav"),
        "aevalsrc=0|0.25*sin(2*PI*800*t):s=48000:d=2",
    );
    make(&root.join("logo.png"), "color=red:s=160x90:d=0.04");
    // The first two clips cover the start of a linked pair with a J-cut.
    fs::write(root.join("episodes/ep-01/acts/act-01/cut.yaml"), r#"clips:
  - {id: intro, track: v1, assetId: take, assetRelPath: take.mp4, startSec: 0, inSec: 0, durationSec: 0.5}
  - {id: lead, track: a1, assetId: take, assetRelPath: take.mp4, startSec: 0, inSec: 0, durationSec: 0.25}
  - id: v
    track: v1
    linkId: pair
    assetId: take
    assetRelPath: take.mp4
    startSec: 0.25
    inSec: 0.25
    durationSec: 1.5
    composition:
      layers:
        - {id: logo, assetId: logo, assetRelPath: logo.png}
  - {id: a, track: a1, linkId: pair, assetId: take, assetRelPath: take.mp4, startSec: 0.125, inSec: 0.25, durationSec: 1.5}
  - {id: b, track: a2, assetId: voice, assetRelPath: voice.wav, startSec: 0.375, inSec: 0.25, durationSec: 1.5}
"#).unwrap();
    let fade = |id, start, end| {
        run(
            root,
            &[
                "cut", "fade", id, "--in", start, "--out", end, "-a", "act-01",
            ],
        )
    };
    // Even a sub-microsecond fade must not select FFmpeg's default duration.
    fade("intro", "0.0000001", "0");
    fade("lead", "0.0000001", "0");
    let picture = fade("v", "0.5", "0.5");
    assert_eq!(picture["cut"]["clips"][2]["fadeInSec"], 0.5);
    assert!(picture["cut"]["clips"][3].get("fadeInSec").is_none());
    fade("a", "0.5", "0.5");
    fade("b", "0.25", "0.25");
    let out = root.join("fades.mp4");
    run(
        root,
        &["cut", "export", out.to_str().unwrap(), "--scope", "episode"],
    );
    assert!(pixel(&out, "0", 300, 300)[0] < 10);
    assert!(pixel(&out, "0.25", 300, 300)[0] > 240);
    for time in ["0.5", "1.5"] {
        let logo = pixel(&out, time, 960, 540);
        assert!(
            (115..145).contains(&logo[0]) && logo[1] < 10,
            "{time}: {logo:?}"
        );
        let base = pixel(&out, time, 300, 300);
        assert!(
            base.iter().all(|n| (115..145).contains(n)),
            "{time}: {base:?}"
        );
    }
    let decoded = Command::new("ffmpeg")
        .args(["-v", "error", "-i"])
        .arg(&out)
        .args(["-vn", "-ac", "2", "-ar", "48000", "-f", "f32le", "pipe:1"])
        .output()
        .unwrap();
    assert!(decoded.status.success());
    let rms = |ms: usize, channel: usize| {
        let samples = &decoded.stdout[(ms - 10) * 48 * 8..(ms + 10) * 48 * 8];
        let power: f32 = samples
            .chunks_exact(8)
            .map(|pair| {
                let offset = channel * 4;
                f32::from_le_bytes(pair[offset..offset + 4].try_into().unwrap()).powi(2)
            })
            .sum();
        (power / 960.).sqrt()
    };
    for (ms, left, right) in [
        (125, 1., 0.),
        (375, 0.5, 0.),
        (500, 0.75, 0.5),
        (875, 1., 1.),
        (1375, 0.5, 1.),
        (1750, 0., 0.5),
    ] {
        for (channel, expected) in [left, right].into_iter().enumerate() {
            let gain = rms(ms, channel) / rms(875, channel);
            assert!(
                (gain - expected).abs() < 0.06,
                "channel {channel} at {ms}ms: {gain}"
            );
        }
    }
}

#[test]
fn shot_layers_keep_only_touched_values_and_render_from_sources() {
    let tmp = tempdir().unwrap();
    let project = tmp.path().join("layers");
    let root = project.as_path();
    run(root, &["init"]);
    let base = tmp.path().join("blue.mp4");
    let logo = tmp.path().join("alpha.png");
    let inset = tmp.path().join("inset.mp4");
    let voice = tmp.path().join("voice.wav");
    make(&base, "color=c=blue:s=320x180:r=24:d=1");
    make(
        &logo,
        "color=c=red:s=160x90:r=25:d=0.04,format=rgba,geq=r=255:g=0:b=0:a='if(lt(X,W/2),255,0)'",
    );
    make(&voice, "sine=duration=0.4");
    assert!(Command::new("ffmpeg")
        .args([
            "-loglevel",
            "error",
            "-f",
            "lavfi",
            "-i",
            "color=c=lime:s=160x90:r=24:d=0.5,drawbox=color=yellow:t=fill:enable='gte(t,0.25)'",
            "-f",
            "lavfi",
            "-i",
            "sine=duration=0.5"
        ])
        .arg(&inset)
        .status()
        .unwrap()
        .success());
    let imported = run(
        root,
        &[
            "import",
            base.to_str().unwrap(),
            logo.to_str().unwrap(),
            inset.to_str().unwrap(),
            voice.to_str().unwrap(),
        ],
    );
    let id = |i: usize| imported[i]["id"].as_str().unwrap();
    let initial = run(root, &["cut", "append", id(0)]);
    let clips = &initial["cut"]["clips"];
    let v = clips[0]["id"].as_str().unwrap();
    let a = clips[1]["id"].as_str().unwrap();
    assert!(clips[0].get("composition").is_none());
    run(root, &["prop", "create", "Mark"]);
    let art = run(root, &["import", "--prop", "Mark", logo.to_str().unwrap()]);
    let mark = art[0]["id"].as_str().unwrap();
    run(root, &["asset", "reject", mark]);
    for args in [
        vec!["cut", "layer", "add", v, mark],
        vec!["cut", "layer", "add", a, id(1)],
        vec!["cut", "layer", "add", v, id(3)],
        vec!["cut", "layer", "add", v, id(1), "--id", "base"],
        vec!["cut", "layer", "set", v, "base", "--scale", "0"],
        vec!["cut", "layer", "set", v, "base", "--x", "102"],
        vec!["cut", "layer", "set", v, "missing", "--y", "30"],
        vec!["cut", "layer", "replace", v, "base", id(2)],
        vec!["cut", "layer", "remove", v, "base"],
    ] {
        exec(root, &args, None, 1);
    }
    assert_eq!(initial, run(root, &["cut", "show"]));
    let add = [
        "cut",
        "layer",
        "add",
        v,
        id(2),
        "--id",
        "badge",
        "--x",
        "60",
    ];
    run(root, &add);
    exec(
        root,
        &["cut", "layer", "replace", v, "badge", mark],
        None,
        1,
    );
    exec(root, &add, None, 1);
    run(
        root,
        &["cut", "layer", "set", v, "badge", "--manual", "--x", "75"],
    );
    run(
        root,
        &[
            "cut", "layer", "set", v, "badge", "--x", "45", "--scale", "50",
        ],
    );
    let updated = run(root, &["cut", "layer", "replace", v, "badge", id(1)]);
    let comp = &updated["cut"]["clips"][0]["composition"];
    assert_eq!(comp["overrides"], json!({"badge":{"x":75.0}}));
    assert_eq!(comp["layers"][0]["layout"]["x"], 45.0);
    assert_eq!(comp["layers"][0]["layout"]["scale"], 50.0);
    assert_eq!(updated["cut"]["clips"][1], clips[1]);
    let archived = run(root, &["asset", "archive", id(1), "-a", "act-01"]);
    run(root, &["act", "rename", "act-01", "opening"]);
    let now = run(root, &["cut", "show"]);
    let layer = &now["cut"]["clips"][0]["composition"]["layers"][0];
    assert_ne!(layer["assetId"], archived["id"]);
    assert!(layer["assetRelPath"]
        .as_str()
        .unwrap()
        .ends_with("opening/generations/alpha.png"));
    run(
        root,
        &[
            "cut",
            "layer",
            "add",
            v,
            id(2),
            "--id",
            "inset",
            "--x",
            "25",
            "--scale",
            "50",
        ],
    );
    let split = run(root, &["cut", "split", v, "--at", "0.5"]);
    let right = split["cut"]["clips"][1]["id"].as_str().unwrap();
    assert_eq!(
        split["cut"]["clips"][0]["composition"],
        split["cut"]["clips"][1]["composition"]
    );
    run(
        root,
        &[
            "cut", "layer", "set", right, "badge", "--manual", "--z", "-1",
        ],
    );
    let output = tmp.path().join("master.mp4");
    run(root, &["cut", "export", output.to_str().unwrap()]);
    let check = |time: &str, x: u32, expected: [u8; 3]| {
        let actual = pixel(&output, time, x, 540);
        assert!(
            actual.iter().zip(expected).all(|(v, e)| v.abs_diff(e) < 15),
            "{time} {x}: {actual:?} vs {expected:?}"
        );
    };
    check("0.1", 480, [0, 255, 0]);
    check("0.1", 1152, [255, 0, 0]);
    check("0.1", 1680, [0, 0, 255]); // transparent right half of the PNG
    check("0.6", 1152, [0, 0, 255]); // PNG behind opaque base
    check("0.6", 480, [255, 255, 0]); // video continued through split, holding the last frame
    let audio = Command::new("ffprobe")
        .args([
            "-v",
            "error",
            "-select_streams",
            "a",
            "-show_entries",
            "stream=index",
            "-of",
            "csv=p=0",
        ])
        .arg(&output)
        .output()
        .unwrap();
    assert!(audio.status.success() && audio.stdout.is_empty());
    let restored = run(root, &["cut", "layer", "reset", v, "badge"]);
    let left = &restored["cut"]["clips"][0]["composition"];
    assert!(left.get("overrides").is_none());
    assert_eq!(left["layers"][0]["layout"]["x"], 45.0);
    run(root, &["cut", "layer", "remove", v, "inset"]);
    let clean = run(root, &["cut", "layer", "remove", v, "badge"]);
    assert!(clean["cut"]["clips"][0].get("composition").is_none());
    assert!(clean["cut"]["clips"][1].get("composition").is_some());
    assert!(root.join(layer["assetRelPath"].as_str().unwrap()).is_file());
}

#[test]
fn memory_tree_is_project_scoped_and_notes_are_read_on_demand() {
    let tmp = tempdir().unwrap();
    let a_path = tmp.path().join("project A");
    let b_path = tmp.path().join("项目 B");
    let (a, b) = (a_path.as_path(), b_path.as_path());
    for root in [a, b] {
        run(root, &["init"]);
        assert!(root.join("memory").is_dir());
        assert!(!root.join("project.md").exists());
        assert_eq!(
            run(root, &["memory", "list"]),
            json!({"root":"memory","entries":[],"unlinked":[]})
        );
        for guide in ["AGENTS.md", "CLAUDE.md"] {
            let text = fs::read_to_string(root.join(guide)).unwrap();
            assert!(text.contains("memory/") && !text.contains("project.md"));
            assert!(text.contains("mitty asset list --references"));
        }
    }
    assert_eq!(run(a, &["schema", "memory", "set"])["cli"]["name"], "set");
    let name = "美术/雨夜.md";
    let text = "# 灯光\n\n只保留红色的路灯🌙\n";
    let saved = exec(a, &["memory", "set", name, "--file", "-"], Some(text), 0);
    assert_eq!(saved["content"], text);
    assert_eq!(
        fs::read_to_string(a.join("memory").join(name)).unwrap(),
        text
    );
    run(a, &["memory", "mkdir", "人物/主角"]);
    run(a, &["memory", "create", "人物/主角/对白.md"]);
    let index = run(a, &["memory", "list"]);
    assert_eq!(index["entries"].as_array().unwrap().len(), 5);
    assert!(!index.to_string().contains("灯光"));
    assert_eq!(
        run(a, &["memory", "list", "美术"])["entries"],
        json!([{"path":name,"kind":"note"}])
    );
    run(a, &["episode", "create", "ep-02"]);
    run(a, &["act", "create", "other", "-e", "ep-02"]);
    run(
        a,
        &[
            "draft", "set", "-e", "ep-02", "-a", "other", "--text", "act text",
        ],
    );
    assert_eq!(
        run(a, &["memory", "get", name, "-e", "ep-02", "-a", "other"]),
        saved
    );
    assert_eq!(run(b, &["memory", "get", name])["exists"], false);
    assert!(!b.join("memory/美术").exists());
    let rev = saved["revision"].as_str().unwrap();
    fs::write(a.join("memory").join(name), "external").unwrap();
    assert_eq!(
        exec(
            a,
            &["memory", "set", name, "--text", "stale", "--expect", rev],
            None,
            3
        )["code"],
        "conflict"
    );
    run(a, &["init"]);
    let updated = run(a, &["memory", "get", name]);
    assert_eq!(updated["content"], "external");
    let text_file = tmp.path().join("notes.md");
    fs::write(&text_file, "new\n").unwrap();
    let next = run(
        a,
        &[
            "memory",
            "set",
            name,
            "--file",
            text_file.to_str().unwrap(),
            "--expect",
            updated["revision"].as_str().unwrap(),
        ],
    );
    assert_eq!(next["content"], "new\n");
    assert_eq!(
        run(a, &["draft", "get", "-e", "ep-02", "-a", "other"])["content"],
        "act text"
    );
    let from_child = Command::new(env!("CARGO_BIN_EXE_mitty-cli"))
        .current_dir(a.join("episodes/ep-02/acts/other"))
        .args(["memory", "get", name])
        .output()
        .unwrap();
    assert_eq!(
        serde_json::from_slice::<Value>(&from_child.stdout).unwrap()["data"],
        next
    );
    assert!(!a.join("episodes/ep-02/memory").exists());
    run(a, &["memory", "rename", "美术", "风格"]);
    run(
        a,
        &["memory", "rename", "风格/雨夜.md", "人物/主角/出场.md"],
    );
    assert_eq!(
        run(a, &["memory", "get", "人物/主角/出场.md"])["content"],
        "new\n"
    );
    assert!(!a.join("memory/美术").exists());
}

#[test]
fn memory_does_not_truncate_or_recreate_moved_notes() {
    let tmp = tempdir().unwrap();
    let root = tmp.path();
    run(root, &["init"]);
    let empty = run(root, &["memory", "create", "notes.md"]);
    assert_eq!(empty["exists"], true);
    run(root, &["memory", "set", "draft.md", "--text", "untouched"]);
    exec(root, &["memory", "create", "draft.md"], None, 1);
    exec(root, &["memory", "rename", "notes.md", "draft.md"], None, 1);
    run(root, &["memory", "rename", "notes.md", "changed.md"]);
    exec(
        root,
        &[
            "memory",
            "set",
            "notes.md",
            "--text",
            "stale",
            "--expect",
            empty["revision"].as_str().unwrap(),
        ],
        None,
        3,
    );
    assert!(!root.join("memory/notes.md").exists());
    assert_eq!(
        run(root, &["memory", "get", "draft.md"])["content"],
        "untouched"
    );
    for path in [
        "",
        "..",
        ".mitty/t.md",
        "a/../foo.md",
        "a//b.md",
        "/tmp/foo.md",
        "C:\\test.md",
        "no.png",
        "a/b.md/",
    ] {
        exec(root, &["memory", "set", path, "--text", "bad"], None, 1);
    }
    fs::write(root.join("memory/bad.md"), [0xff, 0xff]).unwrap();
    exec(root, &["memory", "set", "bad.md", "--text", "bad"], None, 1);
    assert_eq!(
        fs::read(root.join("memory/bad.md")).unwrap(),
        vec![0xff, 0xff]
    );
    fs::write(root.join("memory/external.png"), b"image reference").unwrap();
    assert_eq!(run(root, &["asset", "list"]), json!([]));
    assert_eq!(
        run(root, &["memory", "list"])["entries"]
            .as_array()
            .unwrap()
            .len(),
        4
    );
}

#[test]
fn empty_legacy_file_does_not_reserve_a_memory_name() {
    let tmp = tempdir().unwrap();
    let root = tmp.path();
    fs::write(root.join("project.md"), "").unwrap();
    run(root, &["init"]);
    assert_eq!(run(root, &["memory", "list"])["entries"], json!([]));
    run(root, &["memory", "create", "project.md"]);
    run(root, &["memory", "set", "project.md", "--text", "New note"]);
    assert_eq!(fs::read_to_string(root.join("project.md")).unwrap(), "");
    assert_eq!(
        fs::read_to_string(root.join("memory/project.md")).unwrap(),
        "New note"
    );
}

#[test]
fn legacy_notes_and_custom_guides_survive_upgrades() {
    let tmp = tempdir().unwrap();
    let root = tmp.path();
    fs::create_dir_all(root.join("acts/intro")).unwrap();
    fs::write(root.join("AGENTS.md"), "Existing guide\n").unwrap();
    let absent = run(root, &["bible", "get"]);
    assert_eq!(absent["exists"], false);
    assert!(!root.join("memory").exists() && !root.join("CLAUDE.md").exists());
    fs::write(root.join("project.md"), "Original").unwrap();
    assert_eq!(
        run(root, &["memory", "list"])["entries"],
        json!([{"kind":"note","path":"project.md","legacy":true}])
    );
    assert_eq!(
        run(root, &["memory", "get", "project.md"])["content"],
        "Original"
    );
    let doc = run(root, &["bible", "set", "--text", "Legacy"]);
    assert_eq!(doc["unlinked"], json!(["AGENTS.md"]));
    assert!(root.join("CLAUDE.md").exists());
    fs::write(root.join("CLAUDE.md"), "Author instructions").unwrap();
    run(root, &["init"]);
    assert_eq!(
        fs::read_to_string(root.join("project.md")).unwrap(),
        "Legacy"
    );
    assert_eq!(
        fs::read_to_string(root.join("AGENTS.md")).unwrap(),
        "Existing guide\n"
    );
    assert_eq!(
        fs::read_to_string(root.join("CLAUDE.md")).unwrap(),
        "Author instructions"
    );
    assert!(!root.join("episodes").exists());
    assert_eq!(
        run(root, &["memory", "list"])["unlinked"],
        json!(["AGENTS.md", "CLAUDE.md"])
    );
    run(root, &["memory", "rename", "project.md", "旧设定.md"]);
    assert!(!root.join("project.md").exists());
    assert_eq!(
        fs::read_to_string(root.join("memory/旧设定.md")).unwrap(),
        "Legacy"
    );
    run(root, &["bible", "set", "--text", "from an old client"]);
    assert_eq!(
        run(root, &["memory", "get", "project.md"])["content"],
        "from an old client"
    );
    assert!(!root.join("project.md").exists());
}

#[cfg(unix)]
#[test]
fn memory_respects_project_boundaries_and_alternate_instructions() {
    use std::os::unix::fs::symlink;
    let tmp = tempdir().unwrap();
    let root = tmp.path().join("project");
    fs::create_dir_all(root.join(".claude")).unwrap();
    fs::write(root.join("AGENTS.override.md"), "local").unwrap();
    fs::write(root.join(".claude/CLAUDE.md"), "local").unwrap();
    run(&root, &["init"]);
    assert!(!root.join("AGENTS.md").exists() && !root.join("CLAUDE.md").exists());
    assert_eq!(
        run(&root, &["memory", "list"])["unlinked"],
        json!(["AGENTS.override.md", ".claude/CLAUDE.md"])
    );
    let outside = tmp.path().join("outside.md");
    fs::write(&outside, "private").unwrap();
    symlink(&outside, root.join("memory/link.md")).unwrap();
    symlink(&outside, root.join("project.md")).unwrap();
    symlink(tmp.path(), root.join("memory/out")).unwrap();
    for name in ["link.md", "out/outside.md", "project.md"] {
        exec(&root, &["memory", "get", name], None, 1);
        exec(&root, &["memory", "set", name, "--text", "bad"], None, 1);
    }
    assert_eq!(run(&root, &["memory", "list"])["entries"], json!([]));
    fs::rename(root.join("memory"), root.join("renamed")).unwrap();
    symlink(tmp.path(), root.join("memory")).unwrap();
    exec(&root, &["init"], None, 1);
    exec(&root, &["memory", "list"], None, 1);
    exec(
        &root,
        &["memory", "set", "outside.md", "--text", "bad"],
        None,
        1,
    );
    assert_eq!(fs::read_to_string(&outside).unwrap(), "private");
}

#[test]
fn memory_imports_regular_files_without_overwriting() {
    let tmp = tempdir().unwrap();
    let root = tmp.path().join("project");
    run(&root, &["init"]);
    let image = tmp.path().join("构图.png");
    let note = tmp.path().join("voice.txt");
    fs::write(&image, [42, 65, 0, 99]).unwrap();
    fs::write(&note, "对白").unwrap();
    run(&root, &["memory", "mkdir", "参考"]);
    run(
        &root,
        &[
            "memory",
            "import",
            note.to_str().unwrap(),
            image.to_str().unwrap(),
            "--into",
            "参考",
        ],
    );
    assert_eq!(
        run(&root, &["memory", "get", "参考/voice.txt"])["content"],
        "对白"
    );
    assert_eq!(
        run(&root, &["memory", "list", "参考"])["entries"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
    fs::write(&image, "changed source").unwrap();
    exec(
        &root,
        &[
            "memory",
            "import",
            image.to_str().unwrap(),
            "--into",
            "参考",
        ],
        None,
        1,
    );
    run(&root, &["memory", "rename", "参考/构图.png", "画面.png"]);
    assert_eq!(
        fs::read(root.join("memory/画面.png")).unwrap(),
        [42, 65, 0, 99]
    );
    assert_eq!(run(&root, &["asset", "list"]), json!([]));
    exec(&root, &["memory", "get", "画面.png"], None, 1);
}

#[test]
fn episode_renders_acts_in_order_and_keeps_the_original_cut() {
    let tmp = tempdir().unwrap();
    let path = tmp.path().join("ordered");
    let root = path.as_path();
    run(root, &["init"]);
    run(root, &["act", "create", "桥段"]);
    run(root, &["act", "create", "空幕"]);
    let mut ids = Vec::new();
    for (act, color) in [("act-01", "red"), ("桥段", "blue")] {
        let video = tmp.path().join(format!("{color}.mp4"));
        assert!(Command::new("ffmpeg")
            .args([
                "-loglevel",
                "error",
                "-f",
                "lavfi",
                "-i",
                &format!("color=c={color}:s=320x180:r=24:d=0.5"),
                "-f",
                "lavfi",
                "-i",
                "sine=duration=0.5"
            ])
            .arg(&video)
            .status()
            .unwrap()
            .success());
        let media = run(root, &["import", "-a", act, video.to_str().unwrap()]);
        let id = media[0]["id"].as_str().unwrap().to_owned();
        let cut = run(root, &["cut", "append", &id, "-a", act]);
        assert_eq!(cut["scope"], "act");
        assert_eq!(cut["cut"]["clips"].as_array().unwrap().len(), 2);
        ids.push(id);
    }
    let original = run(root, &["cut", "append", &ids[0]]);
    let original_path = root.join("episodes/ep-01/cut.yaml");
    let original_bytes = fs::read(&original_path).unwrap();
    let as_episode = || run(root, &["cut", "show", "--scope", "episode"]);
    let first = as_episode();
    assert_eq!(first["cut"]["clips"][0]["assetId"], ids[0]);
    assert_eq!(first["cut"]["sections"][1]["act"], "桥段");
    let bad = exec(
        root,
        &["cut", "append", &ids[0], "--scope", "episode"],
        None,
        1,
    );
    assert!(bad["error"].as_str().unwrap().contains("read-only"));
    exec(root, &["act", "order", "act-01", "桥段"], None, 1);
    exec(root, &["act", "order", "桥段", "桥段", "act-01"], None, 1);
    assert_eq!(as_episode(), first);
    run(root, &["act", "order", "桥段", "空幕", "act-01"]);
    let joined = as_episode();
    let sections = &joined["cut"]["sections"];
    assert_eq!(sections[0]["act"], "桥段");
    assert_eq!(sections[1]["durationSec"], 0.);
    assert_eq!(sections[2]["startSec"], 0.5);
    assert_eq!(joined["cut"]["clips"][0]["assetId"], ids[1]);
    assert_eq!(joined["cut"]["clips"][2]["startSec"], 0.5);
    assert_eq!(run(root, &["cut", "show"]), original);
    assert_eq!(fs::read(&original_path).unwrap(), original_bytes);
    let out = tmp.path().join("episode.mp4");
    run(
        root,
        &["cut", "export", out.to_str().unwrap(), "--scope", "episode"],
    );
    assert!(pixel(&out, "0.15", 300, 300)[2] > 230);
    assert!(pixel(&out, "0.75", 300, 300)[0] > 230);
    let single = tmp.path().join("act.mp4");
    run(
        root,
        &["cut", "export", single.to_str().unwrap(), "-a", "act-01"],
    );
    assert!(pixel(&single, "0.15", 300, 300)[0] > 230);
    let audio = tmp.path().join("tail.wav");
    make(&audio, "sine=duration=1");
    let voice = run(root, &["import", audio.to_str().unwrap()]);
    run(
        root,
        &[
            "cut",
            "append",
            voice[0]["id"].as_str().unwrap(),
            "-a",
            "桥段",
        ],
    );
    assert_eq!(as_episode()["cut"]["sections"][2]["startSec"], 1.);
    // Two blue clips end at 0.75. A voice continues to
    // 1.0. The next act starts there even after multiple changes of order.
    run(
        root,
        &[
            "cut",
            "append",
            &ids[1],
            "-a",
            "桥段",
            "--at",
            "0.25",
            "--duration",
            "0.25",
        ],
    );
    let middle = tmp.path().join("middle.mp4");
    run(
        root,
        &[
            "cut",
            "export",
            middle.to_str().unwrap(),
            "--scope",
            "episode",
        ],
    );
    assert!(pixel(&middle, "0.63", 300, 300)[2] > 230);
    assert!(pixel(&middle, "0.87", 300, 300).iter().all(|&c| c < 12));
    assert!(pixel(&middle, "1.08", 300, 300)[0] > 230);
    run(root, &["act", "order", "act-01", "空幕", "桥段"]);
    let tail = tmp.path().join("tail.mp4");
    run(
        root,
        &[
            "cut",
            "export",
            tail.to_str().unwrap(),
            "--scope",
            "episode",
        ],
    );
    assert!(pixel(&tail, "1.12", 300, 300)[2] > 230);
    assert!(pixel(&tail, "1.36", 300, 300).iter().all(|&c| c < 12));
    run(root, &["act", "order", "桥段", "空幕", "act-01"]);
    run(root, &["act", "rename", "桥段", "开场"]);
    assert_eq!(
        run(root, &["act", "list"]),
        json!(["开场", "空幕", "act-01"])
    );
    assert_eq!(
        as_episode()["cut"]["clips"][0]["assetRelPath"],
        "episodes/ep-01/acts/开场/generations/blue.mp4"
    );
    run(root, &["episode", "create", "ep-02"]);
    run(root, &["episode", "rename", "ep-01", "首集"]);
    assert_eq!(
        run(root, &["act", "list", "-e", "首集"]),
        json!(["开场", "空幕", "act-01"])
    );
    assert_eq!(
        run(root, &["act", "list", "-e", "ep-02"]),
        json!(["act-01"])
    );
    assert_eq!(
        run(root, &["cut", "show", "--scope", "episode", "-e", "ep-02"])["cut"]["clips"],
        json!([])
    );
    assert_eq!(
        run(root, &["cut", "show", "-e", "首集", "-a", "开场"])["cut"]["clips"][0]["assetRelPath"],
        "episodes/首集/acts/开场/generations/blue.mp4"
    );
}

#[test]
fn library_profiles_are_directly_editable_and_absent_from_project_memory() {
    let tmp = tempdir().unwrap();
    let root = tmp.path();
    run(root, &["init"]);
    for (kind, section) in [
        ("character", "Personality"),
        ("location", "Atmosphere"),
        ("prop", "Purpose"),
    ] {
        let link = format!("profile:{kind}s/Pilot.md");
        let source = format!("assets/{kind}s/Pilot/profile.md");
        run(root, &[kind, "create", "Pilot"]);
        let note = run(root, &["memory", "get", &link]);
        assert_eq!(note["source"], source);
        assert!(note["content"]
            .as_str()
            .unwrap()
            .contains(&format!("## {section}\n")));
        assert_eq!(
            note["content"],
            fs::read_to_string(root.join(&source)).unwrap()
        );
        assert_eq!(run(root, &["memory", "list"])["entries"], json!([]));
        exec(
            root,
            &["memory", "list", &format!("profile:{kind}s")],
            None,
            1,
        );
        let body = "# Existing title\r\n\r\n## 形象\r\n\r\n[Local](./ref.png)\r\n";
        fs::write(root.join(&source), body).unwrap();
        run(root, &[kind, "create", "Pilot"]);
        exec(
            root,
            &[
                "memory",
                "set",
                &link,
                "--text",
                "stale",
                "--expect",
                note["revision"].as_str().unwrap(),
            ],
            None,
            3,
        );
        assert_eq!(run(root, &["memory", "get", &link])["content"], body);
        run(root, &[kind, "rename", "Pilot", "Partner"]);
        let moved = format!("profile:{kind}s/Partner.md");
        let after = run(root, &["memory", "get", &moved]);
        assert_eq!(after["content"], body);
        exec(root, &["memory", "set", &link, "--text", "stale"], None, 1);
        assert!(!root.join(&source).exists());
        let changed = run(
            root,
            &[
                "memory",
                "set",
                &moved,
                "--text",
                "updated",
                "--expect",
                after["revision"].as_str().unwrap(),
            ],
        );
        assert_eq!(
            fs::read_to_string(root.join(changed["source"].as_str().unwrap())).unwrap(),
            "updated"
        );
    }
    assert_eq!(fs::read_dir(root.join("memory")).unwrap().count(), 0);
    run(root, &["memory", "create", "World.md"]);
    assert_eq!(
        run(root, &["memory", "list"])["entries"],
        json!([{"path":"World.md", "kind":"note"}])
    );
    for path in [
        "profile:locations/../Partner.md",
        "profile:props/a/b.md",
        "profile:other/Partner.md",
    ] {
        exec(root, &["memory", "set", path, "--text", "bad"], None, 1);
    }
}

#[test]
fn older_library_folders_create_profiles_only_on_edit_and_reject_links() {
    let tmp = tempdir().unwrap();
    let root = tmp.path();
    run(root, &["init"]);
    let old = root.join("assets/scenes/Stage");
    fs::create_dir_all(&old).unwrap();
    let link = "profile:locations/Stage.md";
    let note = run(root, &["memory", "get", link]);
    assert_eq!(note["exists"], false);
    assert_eq!(note["source"], "assets/scenes/Stage/profile.md");
    assert!(!old.join("profile.md").exists());
    run(
        root,
        &[
            "memory",
            "set",
            link,
            "--text",
            "Scene",
            "--expect",
            note["revision"].as_str().unwrap(),
        ],
    );
    assert_eq!(fs::read_to_string(old.join("profile.md")).unwrap(), "Scene");
    assert!(!root.join("assets/locations/Stage").exists());
    #[cfg(unix)]
    {
        use std::os::unix::fs::symlink;
        let outside = tempdir().unwrap();
        let dest = outside.path().join("unrelated.md");
        fs::write(&dest, "preserved").unwrap();
        fs::remove_file(old.join("profile.md")).unwrap();
        symlink(&dest, old.join("profile.md")).unwrap();
        exec(root, &["memory", "get", link], None, 1);
        exec(root, &["memory", "set", link, "--text", "bad"], None, 1);
        symlink(outside.path(), root.join("assets/characters/Actor")).unwrap();
        exec(
            root,
            &[
                "memory",
                "set",
                "profile:characters/Actor.md",
                "--text",
                "bad",
            ],
            None,
            1,
        );
        assert_eq!(fs::read_to_string(&dest).unwrap(), "preserved");
        assert!(!outside.path().join("profile.md").exists());
    }
}

#[test]
fn storyboard_edits_are_ordered_revisioned_and_independent_of_the_cut() {
    let tmp = tempdir().unwrap();
    let root = tmp.path();
    run(root, &["init"]);
    let act = root.join("episodes/ep-01/acts/act-01");
    let board = act.join("storyboard.json");
    let cut = act.join("cut.yaml");
    fs::write(&cut, "# Keep this cut intact\nclips: []\n").unwrap();
    let get = ["storyboard", "get"];
    let empty = run(root, &get);
    assert_eq!(empty["shots"], json!([]));
    assert_eq!(run(root, &["storyboard", "set", "--text", "[]"]), empty);
    assert!(!board.exists());
    let set = [
        "storyboard",
        "set",
        "--file",
        "-",
        "--expect",
        empty["revision"].as_str().unwrap(),
    ];
    let shots = json!([
        {"id":"b","durationMs":1750,"title":"開場","action":"Hold\nthen move","sound":"Wind","camera":"Wide","notes":"Review"},
        {"id":"a","durationMs":2500,"imagePath":null}
    ]);
    let first = exec(root, &set, Some(&shots.to_string()), 0);
    assert_eq!(first["shots"][0]["title"], "開場");
    assert_eq!(first["shots"][1]["id"], "a");
    assert_eq!(first["shots"][1]["camera"], "");
    assert_eq!(run(root, &get), first);
    exec(root, &set, Some("[]"), 3);
    let mut document: Value = serde_json::from_slice(&fs::read(&board).unwrap()).unwrap();
    document["custom"] = json!(true);
    document["shots"][0]["future"] = json!(17);
    fs::write(&board, document.to_string()).unwrap();
    exec(
        root,
        &[
            "storyboard",
            "set",
            "--text",
            "[]",
            "--expect",
            first["revision"].as_str().unwrap(),
        ],
        None,
        3,
    );
    let mut changed = shots.clone();
    changed.as_array_mut().unwrap().reverse();
    let saved = run(root, &["storyboard", "set", "--text", &changed.to_string()]);
    assert_eq!(saved["shots"][1]["future"], 17);
    let saved_doc: Value = serde_json::from_slice(&fs::read(&board).unwrap()).unwrap();
    assert_eq!(saved_doc["custom"], true);
    assert_eq!(
        fs::read_to_string(&cut).unwrap(),
        "# Keep this cut intact\nclips: []\n"
    );
    assert_eq!(fs::read_to_string(act.join("draft.md")).unwrap(), "");
    run(root, &["act", "create", "B"]);
    assert_eq!(
        run(root, &["storyboard", "get", "-a", "B"])["shots"],
        json!([])
    );
    exec(
        root,
        &["storyboard", "set", "--text", "[]", "-a", "Gone"],
        None,
        1,
    );
    assert!(!act.parent().unwrap().join("Gone").exists());
}

#[test]
fn storyboard_stills_follow_legacy_migration_renames_and_archive() {
    let tmp = tempdir().unwrap();
    let root = tmp.path();
    let still = "acts/Old/generations/image.png";
    let library = "assets/scenes/Studio/backdrop.jpg";
    fs::create_dir(root.join(".mitty")).unwrap();
    for file in [still, library] {
        let path = root.join(file);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, "placeholder").unwrap();
    }
    let shots = json!([
        {"id":"a","durationMs":1000,"imagePath":still,"endImagePath":library},
        {"id":"b","durationMs":1000,"imagePath":library,"endImagePath":still}
    ]);
    run(root, &["storyboard", "set", "--text", &shots.to_string()]);
    run(root, &["episode", "rename", "ep-01", "First"]);
    run(root, &["act", "rename", "Old", "Start"]);
    run(root, &["location", "rename", "Studio", "Stage"]);
    run(root, &["episode", "rename", "First", "Pilot"]);
    let view = run(root, &["storyboard", "get"]);
    let new_still = "episodes/Pilot/acts/Start/generations/image.png";
    let new_library = "assets/scenes/Stage/backdrop.jpg";
    assert_eq!(view["shots"][0]["imagePath"], new_still);
    assert_eq!(view["shots"][1]["imagePath"], new_library);
    assert_eq!(view["shots"][0]["endImagePath"], new_library);
    assert_eq!(view["shots"][1]["endImagePath"], new_still);
    run(root, &["asset", "reject", new_library]);
    fs::remove_file(root.join(new_still)).unwrap();
    let mut updated = view["shots"].clone();
    updated[0]["notes"] = json!("offline");
    run(root, &["storyboard", "set", "--text", &updated.to_string()]);
    let mut alternate = updated.clone();
    alternate[1]["endImagePath"] = json!(new_library);
    exec(
        root,
        &["storyboard", "set", "--text", &alternate.to_string()],
        None,
        1,
    );
    updated[0]["imagePath"] = json!(new_library);
    exec(
        root,
        &["storyboard", "set", "--text", &updated.to_string()],
        None,
        1,
    );
    run(root, &["asset", "restore", new_library]);
    run(root, &["asset", "archive", new_library, "-a", "Start"]);
    assert_eq!(
        run(root, &["storyboard", "get"])["shots"][0]["endImagePath"],
        "episodes/Pilot/acts/Start/generations/backdrop.jpg"
    );
    assert_eq!(
        run(root, &["storyboard", "get"])["shots"][1]["imagePath"],
        "episodes/Pilot/acts/Start/generations/backdrop.jpg"
    );
}

#[test]
fn storyboard_rejects_invalid_inputs_and_preserves_broken_documents() {
    let tmp = tempdir().unwrap();
    let root = tmp.path();
    run(root, &["init"]);
    let board = root.join("episodes/ep-01/acts/act-01/storyboard.json");
    run(root, &["episode", "create", "Other"]);
    let other = "episodes/Other/acts/act-01/still.png";
    fs::write(root.join(other), "placeholder").unwrap();
    for invalid in [
        json!([{"id":"","durationMs":1}]),
        json!([{"id":"a","durationMs":1},{"id":"a","durationMs":2}]),
        json!([{"id":"a","durationMs":0}]),
        json!([{"id":"a","durationMs":1.5}]),
        json!([{"id":"a","durationMs":1,"imagePath":"../escape.png"}]),
        json!([{"id":"a","durationMs":1,"imagePath":"assets/characters/Kit/gone.jpg"}]),
        json!([{"id":"a","durationMs":1,"imagePath":other}]),
        json!([{"id":"a","durationMs":1,"endImagePath":other}]),
        json!([{"id":"a","durationMs":1,"endImagePath":"../escape.png"}]),
        json!([{"id":"a","durationMs":1,"canvasX":1}]),
        json!([{"id":"a","durationMs":1,"canvasY":1}]),
    ] {
        exec(
            root,
            &[
                "storyboard",
                "set",
                "-e",
                "ep-01",
                "-a",
                "act-01",
                "--text",
                &invalid.to_string(),
            ],
            None,
            1,
        );
        assert!(!board.exists());
    }
    let set = [
        "storyboard",
        "set",
        "-e",
        "ep-01",
        "-a",
        "act-01",
        "--text",
        "[]",
    ];
    for broken in ["", "{", r#"{"version":2,"shots":[]}"#] {
        fs::write(&board, broken).unwrap();
        exec(root, &set, None, 1);
        assert_eq!(fs::read_to_string(&board).unwrap(), broken);
    }
    #[cfg(unix)]
    {
        let outside = tempdir().unwrap();
        let file = outside.path().join("external.json");
        fs::write(&file, r#"{"version":1,"shots":[]}"#).unwrap();
        fs::remove_file(&board).unwrap();
        std::os::unix::fs::symlink(&file, &board).unwrap();
        exec(root, &set, None, 1);
        exec(
            root,
            &["storyboard", "get", "-e", "ep-01", "-a", "act-01"],
            None,
            1,
        );
        assert!(board.is_symlink());
    }
}

#[test]
fn storyboard_canvas_and_marks_are_additive_and_bounded() {
    let tmp = tempdir().unwrap();
    let root = tmp.path();
    run(root, &["init"]);
    let mark =
        json!({"frame":"start","tool":"pen","color":"#12aB34","points":[[0.0, 0.0],[1.0, 1.0]]});
    let mut shots = json!([
        {"id":"first","durationMs":100,"canvasX":247.25,"canvasY":-18.25,"scene":"Scene 1","dialogue":"A\nB","marks":[mark]},
        {"id":"next","durationMs":200,"canvasX":-780,"canvasY":-18.25},
        {"id":"auto","durationMs":300,"marks":[]}
    ]);
    let saved = run(root, &["storyboard", "set", "--text", &shots.to_string()]);
    assert_eq!(saved, run(root, &["storyboard", "get"]));
    assert_eq!(saved["shots"][0]["id"], "first");
    assert_eq!(saved["shots"][0]["canvasY"], -18.25);
    assert_eq!(saved["shots"][0]["scene"], "Scene 1");
    assert_eq!(saved["shots"][0]["dialogue"], "A\nB");
    assert_eq!(saved["shots"][0]["marks"][0], mark);
    assert!(saved["shots"][2].get("marks").is_none());
    assert!(saved["shots"][2].get("canvasX").is_none());
    let reject = |shots: &Value| {
        exec(
            root,
            &["storyboard", "set", "--file", "-"],
            Some(&shots.to_string()),
            1,
        );
    };
    for (field, v) in [
        ("color", json!("#zz1122")),
        ("width", json!(17)),
        ("width", json!(0)),
        ("frame", json!("any")),
        ("tool", json!("curve")),
        ("points", json!([])),
        ("points", json!([[0.2, 1.1]])),
        ("points", json!(vec![[0.25, 0.5]; 4097])),
    ] {
        let mut bad = shots.clone();
        bad[0]["marks"][0][field] = v;
        reject(&bad);
    }
    shots[0]["marks"] = json!(vec![mark; 513]);
    reject(&shots);
    assert_eq!(saved, run(root, &["storyboard", "get"]));

    // A single coordinate rounded during a JSON reread used to invalidate the
    // revision immediately after saving an otherwise ordinary long stroke.
    let mut drawn = saved["shots"].clone();
    let points: Vec<_> = (0..4000)
        .map(|n| {
            let (s, c) = f64::from(n).sin_cos();
            [(1.0 + s) / 2.0, (1.0 + c) / 2.0]
        })
        .collect();
    drawn[0]["marks"][0]["points"] = json!(points);
    let committed = exec(
        root,
        &["storyboard", "set", "--file", "-"],
        Some(&drawn.to_string()),
        0,
    );
    assert_eq!(
        committed["revision"],
        run(root, &["storyboard", "get"])["revision"]
    );
}

#[test]
fn storyboard_prepare_uses_one_saved_frame_at_native_size_without_changing_sources() {
    let tmp = tempdir().unwrap();
    let root = tmp.path();
    run(root, &["init"]);
    let start = "episodes/ep-01/acts/act-01/generations/source.png";
    let end = "assets/characters/Kit/visuals/end.png";
    let mut source = vec![255; 640 * 320 * 4];
    source[0..4].copy_from_slice(&[40, 70, 100, 255]);
    source[4..8].copy_from_slice(&[42, 56, 80, 0]);
    let mut original = vec![];
    {
        let mut encoder = png::Encoder::new(&mut original, 640, 320);
        encoder.set_color(png::ColorType::Rgba);
        let mut writer = encoder.write_header().unwrap();
        writer.write_image_data(&source).unwrap();
    }
    fs::create_dir_all(root.join(end).parent().unwrap()).unwrap();
    for path in [start, end] {
        fs::write(root.join(path), &original).unwrap();
    }
    let shots = json!([{"id":"move","durationMs":1730,"imagePath":start,"endImagePath":end,"marks":[
        {"frame":"start","tool":"pen","color":"#ff3300","points":[[0.25,0.25],[0.75,0.25]]},
        {"frame":"end","tool":"arrow","color":"#0055ff","width":6,"points":[[0.25,0.75],[0.75,0.75]]}
    ]}]);
    let saved = run(root, &["storyboard", "set", "--text", &shots.to_string()]);
    let rev = saved["revision"].as_str().unwrap();
    let board = root.join("episodes/ep-01/acts/act-01/storyboard.json");
    let before = fs::read(&board).unwrap();
    let get = |frame| {
        run(
            root,
            &[
                "storyboard",
                "prepare",
                "move",
                "--frame",
                frame,
                "--expect",
                rev,
            ],
        )
    };
    let first = get("start");
    let second = get("end");
    assert_ne!(first["path"], second["path"]);
    for (is_end, reply) in [(false, first), (true, second)] {
        let path = Path::new(reply["path"].as_str().unwrap());
        assert!(path.is_absolute());
        assert!(!path.starts_with(dunce::canonicalize(root).unwrap()));
        let mut reader = png::Decoder::new(std::io::Cursor::new(fs::read(path).unwrap()))
            .read_info()
            .unwrap();
        assert_eq!(reader.info().size(), (640, 320));
        let mut data = vec![0u8; reader.output_buffer_size().unwrap()];
        reader.next_frame(&mut data).unwrap();
        let pixel = |x: usize, y: usize| &data[(y * 640 + x) * 4..][..4];
        assert_eq!(pixel(0, 0), [40, 70, 100, 255]);
        assert_eq!(pixel(1, 0), [255; 4]);
        if is_end {
            assert_eq!(pixel(320, 80), [255; 4]);
            assert_eq!(pixel(320, 240), [0, 85, 255, 255]);
            assert_eq!(pixel(460, 251), [0, 85, 255, 255]);
        } else {
            assert_eq!(pixel(320, 80), [255, 51, 0, 255]);
            assert_eq!(pixel(320, 240), [255; 4]);
        }
        fs::remove_file(path).unwrap();
        fs::remove_dir(path.parent().unwrap()).unwrap();
    }
    exec(
        root,
        &["storyboard", "prepare", "move", "--expect", "stale"],
        None,
        3,
    );
    exec(root, &["storyboard", "prepare", "missing"], None, 1);
    run(root, &["asset", "reject", end]);
    exec(
        root,
        &["storyboard", "prepare", "move", "--frame", "end"],
        None,
        1,
    );
    for path in [start, end] {
        assert_eq!(fs::read(root.join(path)).unwrap(), original);
    }
    assert_eq!(fs::read(&board).unwrap(), before);
    #[cfg(unix)]
    {
        fs::remove_file(root.join(start)).unwrap();
        std::os::unix::fs::symlink(root.join(end), root.join(start)).unwrap();
        exec(root, &["storyboard", "prepare", "move"], None, 1);
    }
}

#[test]
fn ideas_project_document_import_promotion_and_restore() {
    let project = tempdir().unwrap();
    let root = project.path();
    run(root, &["init"]);
    let empty = run(root, &["ideas", "get"]);
    assert_eq!(
        empty["boards"],
        json!([{"id":"inbox","name":"Inbox","cards":[],"strokes":[],"links":[]}])
    );
    assert!(!root.join("ideas").exists());
    let source = tempdir().unwrap();
    let image = source.path().join("City.png");
    fs::write(&image, b"first").unwrap();
    let first = run(root, &["ideas", "import", image.to_str().unwrap()]);
    assert_eq!(first[0]["relPath"], "ideas/media/City.png");
    let original = root.join("ideas/media/City.png");
    fs::write(&image, b"second").unwrap();
    let second = run(root, &["ideas", "import", image.to_str().unwrap()]);
    assert_eq!(second[0]["relPath"], "ideas/media/City_2.png");
    assert_eq!(fs::read(&original).unwrap(), b"first");
    assert_eq!(run(root, &["ideas", "get"]), empty);
    let mut boards = empty["boards"].clone();
    boards[0]["cards"] = json!([
        {"id":"n","text":"Lumière 月","color":"#AB9870","x":-0.25,"y":0.0,"width":250.0,"height":175.0,"mediaPath":null},
        {"id":"m","text":"Image","color":"","x":100.0,"y":100.0,"width":180.0,"height":115.0,"mediaPath":first[0]["relPath"]}
    ]);
    boards[0]["links"] = json!([{"id":"l","from":"n","to":"m"}]);
    boards[0]["strokes"] =
        json!([{"id":"dot","color":"#0044FF","width":3.0,"points":[[2.0,-5.0],[2.0,-5.0]]}]);
    let write = [
        "ideas",
        "set",
        "--file",
        "-",
        "--expect",
        empty["revision"].as_str().unwrap(),
    ];
    let saved = exec(root, &write, Some(&boards.to_string()), 0);
    assert_eq!(saved["boards"], boards);
    assert_ne!(saved["revision"], empty["revision"]);
    assert_eq!(run(root, &["ideas", "get"]), saved);
    exec(root, &write, Some(&empty["boards"].to_string()), 3);
    assert_eq!(run(root, &["ideas", "get"]), saved);
    assert_eq!(run(root, &["ideas", "media"]).as_array().unwrap().len(), 2);
    assert_eq!(run(root, &["asset", "list"]), json!([]));
    assert_eq!(run(root, &["asset", "list", "--references"]), json!([]));
    let append = exec(root, &["cut", "append", "ideas/media/City.png"], None, 1);
    assert!(append["error"].as_str().unwrap().contains("Copy this idea"));
    run(root, &["location", "create", "City"]);
    let promoted = run(
        root,
        &["import", original.to_str().unwrap(), "--location", "City"],
    );
    assert_eq!(
        run(root, &["asset", "list", "--references"])[0]["relPath"],
        promoted[0]["relPath"]
    );
    assert_eq!(
        fs::read(root.join(promoted[0]["relPath"].as_str().unwrap())).unwrap(),
        b"first"
    );
    run(
        root,
        &["ideas", "set", "--text", &empty["boards"].to_string()],
    );
    assert_eq!(fs::read(&original).unwrap(), b"first");
    assert_eq!(
        run(root, &["ideas", "set", "--text", &boards.to_string()]),
        saved
    );
    // Only the reserved media subtree is private to Ideas.
    fs::write(root.join("ideas/old-concept.png"), b"old").unwrap();
    assert_eq!(
        run(root, &["asset", "list", "--generations"])[0]["relPath"],
        "ideas/old-concept.png"
    );
}

#[test]
fn generation_pool_takes_legacy_act_media_and_keeps_numbers_across_episode_moves() {
    let tmp = tempdir().unwrap();
    let path = tmp.path().join("film");
    let root = path.as_path();
    fs::create_dir_all(root.join("acts/Pilot")).unwrap();
    run(root, &["init"]);
    run(root, &["act", "create", "Second"]);
    assert_eq!(run(root, &["pool", "list"]), json!([]));
    assert!(!root.join("acts/mitty-episode-id").exists());

    let movie = tmp.path().join("take.mp4");
    let sound = tmp.path().join("sound.wav");
    fs::write(&movie, b"video").unwrap();
    fs::write(&sound, b"audio").unwrap();
    let movie = movie.to_str().unwrap();
    let sound = sound.to_str().unwrap();
    let old = run(root, &["import", movie, "-a", "Pilot"]);
    let old_path = old[0]["relPath"].as_str().unwrap();
    assert_eq!(old_path, "acts/Pilot/generations/take.mp4");
    let original = run(root, &["pool", "list"]);
    assert_eq!(original[0]["title"], "take");
    assert_eq!(original[0]["number"], 1);
    let new = run(root, &["import", movie, sound, "-e", "ep-01"]);
    assert_eq!(new[0]["relPath"], "episode-generations/take.mp4");
    let id = new[0]["id"].as_str().unwrap();
    let voice = new[1]["relPath"].as_str().unwrap();
    assert_eq!(
        run(root, &["asset", "list", "-e", "ep-01"])
            .as_array()
            .unwrap()
            .len(),
        3
    );
    assert_eq!(run(root, &["asset", "list", "--generations"]), json!([]));
    assert_eq!(
        run(root, &["asset", "list", "-a", "Pilot"])
            .as_array()
            .unwrap()
            .len(),
        1
    );

    let edited = run(
        root,
        &[
            "pool",
            "edit",
            id,
            "--title",
            "  雨景  ",
            "--model",
            "M1",
            "--group",
            "1",
        ],
    );
    let row = edited
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["assetId"] == id)
        .unwrap();
    assert_eq!(row["title"], "雨景");
    assert_eq!(row["model"], "M1");
    assert_eq!(row["group"], 1);
    assert_eq!(row["version"], 2);
    assert_eq!(row["usedIn"], json!([]));
    assert_ne!(row["number"], 1);
    let number = row["number"].clone();
    exec(root, &["pool", "edit", voice, "--group", "1"], None, 1);
    exec(root, &["pool", "edit", id, "--group", "99"], None, 1);
    assert_eq!(run(root, &["pool", "list"]), edited);
    run(root, &["asset", "tag", id, "来源", "测试"]);
    run(root, &["asset", "tag", voice, "来源", "测试"]);
    run(root, &["asset", "pick", id]);
    assert_eq!(
        run(root, &["asset", "list", "--tag", "来源=测试"])
            .as_array()
            .unwrap()
            .len(),
        2
    );

    run(root, &["episode", "rename", "ep-01", "One"]);
    run(root, &["episode", "rename", "One", "First"]);
    let migrated = run(root, &["pool", "list", "-e", "First"]);
    let row = migrated
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["title"] == "雨景")
        .unwrap();
    assert_eq!(row["number"], number);
    assert_eq!(row["version"], 2);
    assert_ne!(row["assetId"], id);
    let new_path = "episodes/First/generations/take.mp4";
    assert!(root.join(new_path).is_file());
    let shown = run(root, &["asset", "show", new_path]);
    assert_eq!(shown["picked"], true);
    assert_eq!(shown["tags"]["来源"], "测试");
    run(root, &["episode", "create", "Other"]);
    let unfiled = run(root, &["import", movie]);
    let unfiled = unfiled[0]["id"].as_str().unwrap();
    let archived = run(root, &["asset", "archive", unfiled, "-e", "Other"]);
    assert_eq!(archived["relPath"], "episodes/Other/generations/take.mp4");
    let other = run(root, &["pool", "list", "-e", "Other"]);
    assert_eq!(other[0]["number"], 1);
    exec(
        root,
        &["pool", "edit", new_path, "-e", "Other", "--title", "wrong"],
        None,
        1,
    );
    assert_eq!(run(root, &["pool", "list", "-e", "First"]), migrated);
}

#[test]
fn nested_clips_render_like_the_timelines_they_contain() {
    let tmp = tempdir().unwrap();
    let root = tmp.path();
    // A flat project from before episodes existed.
    for name in ["red", "green"] {
        fs::create_dir_all(root.join(format!("acts/{name}/generations"))).unwrap();
        make(
            &root.join(format!("acts/{name}/generations/{name}.mp4")),
            &format!("color={name}:s=320x180:r=24:d=1[out0];aevalsrc=0.2*sin(2*PI*600*t)|0:s=48000:d=1[out1]"),
        );
    }
    make(
        &root.join("acts/green/generations/reply.wav"),
        "aevalsrc=0|0.2*sin(2*PI*800*t):s=48000:d=1",
    );
    make(
        &root.join("acts/red/generations/song.wav"),
        "aevalsrc=0|0:s=48000:d=2",
    );
    run(root, &["init"]);
    assert_eq!(
        run(root, &["schema", "clip", "group"])["cli"]["name"],
        "group"
    );
    for (clip, take) in [
        ("red", "red.mp4"),
        ("green", "green.mp4"),
        ("green", "reply.wav"),
    ] {
        let take = format!("acts/{clip}/generations/{take}");
        run(root, &["cut", "append", &take, "-c", clip]);
    }
    // The short and long names select the same clip as the earlier act flag.
    let red = run(root, &["cut", "show", "-c", "red"]);
    assert_eq!(red, run(root, &["cut", "show", "--clip", "red"]));
    assert_eq!(red, run(root, &["cut", "show", "-a", "red"]));

    assert_eq!(
        run(root, &["clip", "group", "red", "green", "--as", "Film"]),
        json!({"clip":"Film"})
    );
    run(root, &["clip", "order", "red", "green", "Film"]);
    let list = run(root, &["clip", "list"]);
    let rows = list["clips"].as_array().unwrap();
    assert_eq!(rows[2]["children"], json!(["green", "red"]));
    assert_eq!(rows[2]["durationSec"], 2.);
    assert_eq!(
        rows.iter().map(|r| &r["topLevel"]).collect::<Vec<_>>(),
        [false, false, true]
    );

    // Outer music occupies A2, so the reply needs a voice of its own.
    let film = run(
        root,
        &[
            "cut",
            "append",
            "acts/red/generations/song.wav",
            "-c",
            "Film",
        ],
    );
    let blocks = film["cut"]["clips"].as_array().unwrap();
    let id = |start: f64, track: &str| {
        blocks
            .iter()
            .find(|c| c["startSec"] == start && c["track"] == track)
            .unwrap()["id"]
            .as_str()
            .unwrap()
            .to_owned()
    };
    // Fade both clips around their hard cut.
    for (track, start, fade_in, fade_out) in [("v1", 0., "0", "0.5"), ("a1", 1., "0.5", "0")] {
        run(
            root,
            &[
                "cut",
                "fade",
                &id(start, track),
                "--in",
                fade_in,
                "--out",
                fade_out,
                "-c",
                "Film",
            ],
        );
    }
    let out = root.join("film.mp4");
    run(
        root,
        &["cut", "export", out.to_str().unwrap(), "-c", "Film"],
    );
    let first = pixel(&out, "0.2", 960, 540);
    let faded = pixel(&out, "0.75", 960, 540);
    let second = pixel(&out, "1.2", 960, 540);
    // Grouping follows the project order at that time.
    let (green, red) = (1, 0);
    assert!(first[green] > 100 && first[red] < 40, "{first:?}");
    assert!(
        (first[green] / 2).abs_diff(faded[green]) < 14,
        "{first:?} {faded:?}"
    );
    assert!(second[red] > 200 && second[green] < 40, "{second:?}");

    let decoded = Command::new("ffmpeg")
        .args(["-v", "error", "-i"])
        .arg(&out)
        .args(["-vn", "-ac", "2", "-ar", "48000", "-f", "f32le", "pipe:1"])
        .output()
        .unwrap();
    assert!(decoded.status.success());
    let rms = |ms: usize, channel: usize| {
        let samples = &decoded.stdout[(ms - 10) * 48 * 8..(ms + 10) * 48 * 8];
        let power: f32 = samples
            .chunks_exact(8)
            .map(|pair| {
                let offset = channel * 4;
                f32::from_le_bytes(pair[offset..offset + 4].try_into().unwrap()).powi(2)
            })
            .sum();
        (power / 960.).sqrt()
    };
    let full = rms(500, 0);
    assert!(full > 0.1);
    assert!(rms(500, 1) > 0.1, "the nested reply was muted");
    assert!(rms(1500, 1) < 0.01);
    assert!((rms(1250, 0) / full - 0.5).abs() < 0.07);
    assert!((rms(1750, 0) / full - 1.).abs() < 0.07);

    // Inserting, grouping blocks and undoing a group keep every take.
    let nested = run(
        root,
        &["clip", "insert", "green", "--into", "red", "--at", "1.5"],
    );
    assert_eq!(nested["cut"]["clips"][2]["startSec"], 1.5);
    let failed = exec(root, &["clip", "insert", "Film", "--into", "red"], None, 1);
    assert!(failed.to_string().contains("contain itself"), "{failed}");
    assert_eq!(
        run(root, &["clip", "list"])["clips"][2]["durationSec"],
        1. + 2.5
    );
    let single = run(
        root,
        &[
            "cut",
            "group",
            &id(1., "v1"),
            "--name",
            "Close",
            "-c",
            "Film",
        ],
    );
    assert_eq!(single["scope"], "act");
    assert_eq!(
        run(root, &["clip", "list"])["clips"]
            .as_array()
            .unwrap()
            .len(),
        4
    );
    let failed = exec(root, &["clip", "ungroup", "Film"], None, 1);
    assert!(failed.to_string().contains("its own media"), "{failed}");
    for take in ["red/generations/red.mp4", "green/generations/green.mp4"] {
        assert!(root.join("acts").join(take).is_file());
    }
}
