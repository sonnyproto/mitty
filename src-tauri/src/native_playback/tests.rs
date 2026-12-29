use super::*;
use crate::models::asset_id_for_rel_path;
use serde_json::{json, Value};
use std::fs;

// Index disposable files without decoding or starting a player.
fn fixture() -> (tempfile::TempDir, Arc<ProjectRuntime>, CutTimeline) {
    let dir = tempfile::tempdir().unwrap();
    let lease = ProjectRuntime::try_lease(dir.path()).unwrap().unwrap();
    let rt = ProjectRuntime::open(dir.path().to_owned(), None, lease).unwrap();
    for path in ["take.mov", "voice.wav", "still.png"] {
        fs::write(dir.path().join(path), b"media").unwrap();
    }
    rt.full_scan(false).unwrap();
    let clip = |id: &str, path: &str, track: &str, start: f64, duration: f64| {
        json!({"id":id, "track":track, "assetId":asset_id_for_rel_path(path),
            "assetRelPath":path,"startSec":start, "durationSec":duration, "inSec":0.25})
    };
    let mut cut: CutTimeline = serde_json::from_value(json!({"clips":[
        clip("overlay", "take.mov", "v1", 2., 1.),
        clip("take", "take.mov", "v1", 1., 4.),
        clip("bed", "take.mov", "a1", 0., 2.),
        clip("voice", "voice.wav", "a2", 1., 6.),
    ]}))
    .unwrap();
    cut.clips[1].fade_in_sec = 3.;
    cut.clips[3].fade_out_sec = 0.5;
    (dir, rt, cut)
}

fn register(rt: &ProjectRuntime, cut: &CutTimeline) -> Option<String> {
    rt.native_plans.store(Plan::build(
        rt,
        cut,
        &cut.playback_plan(),
        &layers::for_monitor(cut),
    )?)
}

fn open(key: &str) -> Command {
    serde_json::from_value(json!({"op":"open", "session":"test", "plan":key, "seq":2,
        "rect":{"x":10,"y":20,"width":320,"height":180},"time":1.5,"playing":false}))
    .unwrap()
}

#[test]
fn only_the_owning_project_and_session_can_control_or_release_the_player() {
    let (_a, a, _) = fixture();
    let (_b, b, _) = fixture();
    let mut sessions = PlayerSessions::default();
    let first = sessions.request(&a, "same".into());
    assert!(sessions.install(&first));
    assert!(sessions.target(&b, "same").is_none());
    assert!(sessions.stop(|s| s.belongs_to(&b)).is_none());
    assert!(sessions.stop(|s| s.matches(&a, "old")).is_none());
    assert!(sessions.is_current(&first));

    let late_close = sessions.stop(|s| s.belongs_to(&a)).unwrap();
    let next = sessions.request(&b, "same".into());
    assert!(sessions.install(&next));
    assert!(!sessions.release(&late_close));
    assert!(!sessions.is_current(&first));
    assert!(sessions.is_current(&next));
    let close = sessions.stop(|s| s.matches(&b, "same")).unwrap();
    assert!(sessions.release(&close));
    assert!(sessions.current.is_none());
}

#[test]
fn superseded_or_cancelled_opens_cannot_reclaim_the_player() {
    let (_a, a, _) = fixture();
    let (_b, b, _) = fixture();
    let mut sessions = PlayerSessions::default();
    let stale = sessions.request(&b, "old".into());
    let active = sessions.request(&a, "current".into());
    assert!(sessions.install(&active));
    assert!(!sessions.install(&stale));
    let cancelled = sessions.request(&b, "new".into());
    assert!(sessions.stop(|s| s.belongs_to(&b)).is_none());
    assert!(!sessions.install(&cancelled));
    assert!(sessions.is_current(&active));

    // Reload cancels all queued opens as well as the visible player.
    let pending = sessions.request(&a, "another".into());
    let shutdown = sessions.stop(|_| true).unwrap();
    assert!(!sessions.install(&pending));
    assert!(sessions.release(&shutdown));
}

#[test]
fn reopening_the_same_folder_does_not_inherit_player_ownership() {
    let (dir, old, _) = fixture();
    let mut sessions = PlayerSessions::default();
    let first = sessions.request(&old, "one".into());
    assert!(sessions.install(&first));
    old.shutdown();
    let lease = ProjectRuntime::try_lease(dir.path()).unwrap().unwrap();
    let new = ProjectRuntime::open(dir.path().to_owned(), None, lease).unwrap();
    let second = sessions.request(&new, "one".into());
    assert!(sessions.install(&second));
    assert!(sessions.stop(|s| s.belongs_to(&old)).is_none());
    assert!(sessions.is_current(&second));
}

#[test]
fn original_intervals_resume_at_their_source_and_fade_offsets() {
    let (_dir, rt, cut) = fixture();
    let key = register(&rt, &cut).unwrap();
    assert_eq!(register(&rt, &cut).unwrap(), key);
    let message = open(&key).message(&rt).unwrap();
    let payload: Value = serde_json::from_slice(message.as_bytes()).unwrap();
    assert_eq!(payload["duration"], 7.);
    assert_eq!(payload["time"], 1.5);
    assert_eq!(payload["seq"], 2);
    assert!(payload.get("plan").is_none());
    let spans = payload["spans"].as_array().unwrap();
    assert_eq!(spans.len(), 5);
    assert_eq!(
        spans[2],
        json!({"track":"v1","path":rt.root.join("take.mov"),
        "start":3., "end":5., "source":2.25})
    );
    assert_eq!(spans[3]["track"], "a1");
    assert_eq!(spans[4]["track"], "a2");
    assert!(spans[3].get("gain").is_none());
    assert_eq!(spans[4]["gain"], json!([[1., 1.], [6.5, 1.], [7., 0.]]));
    assert_eq!(spans[4]["path"], json!(rt.root.join("voice.wav")));
    let desktop = crate::desktop::cuts::DesktopCutState::new(
        &rt,
        crate::cut_history::CutState {
            cut,
            can_undo: false,
            can_redo: false,
        },
    );
    let state = json!(desktop);
    assert!(!state.to_string().contains(rt.root.to_str().unwrap()));
    assert!(state["cut"].get("nativePlan").is_none());
    assert_eq!(
        state["playback"]["envelopes"]["take"],
        json!([[0., 0.], [3., 1.], [4., 1.]])
    );
    assert!(state.get("nativeAudioOnly").is_none());
    if cfg!(target_os = "macos")
        && std::env::var("MITTY_DISABLE_NATIVE_PLAYBACK").as_deref() != Ok("1")
    {
        assert_eq!(state["nativePlan"], key);
    } else {
        assert!(state.get("nativePlan").is_none());
    }
}

#[test]
fn opacity_keeps_the_registered_plan_but_audio_and_mapping_changes_replace_it() {
    let (_dir, rt, original) = fixture();
    let key = register(&rt, &original).unwrap();
    let mut cut = original.clone();
    cut.clips[1].fade_in_sec = 0.5;
    assert!(!needs_registration(&original, &cut, &[1]));
    assert_eq!(register(&rt, &cut).unwrap(), key);
    for i in [2, 3] {
        let mut audio = cut.clone();
        audio.clips[i].fade_in_sec = 0.25;
        assert!(needs_registration(&original, &audio, &[1, i]));
        assert_ne!(register(&rt, &audio).unwrap(), key);
    }
    cut.clips[1].fade_in_sec = 6.;
    assert!(needs_registration(&original, &cut, &[1]));
    assert!(register(&rt, &cut).is_none());
    cut.clips[1].fade_in_sec = 0.;
    cut.clips[1].in_sec += 0.25;
    assert!(needs_registration(&original, &cut, &[1]));
    assert_ne!(register(&rt, &cut).unwrap(), key);
}

#[test]
fn interrupted_audio_resumes_the_original_gain_clock() {
    let (_dir, rt, mut cut) = fixture();
    cut.clips.remove(2); // Replace the bed with the interrupted pair.
    cut.clips[0].track = "a1".into();
    cut.clips[1].track = "a1".into();
    let key = register(&rt, &cut).unwrap();
    let message = open(&key).message(&rt).unwrap();
    let payload: Value = serde_json::from_slice(message.as_bytes()).unwrap();
    assert_eq!(
        payload["spans"][2]["gain"],
        json!([[3., 2. / 3.], [4., 1.], [5., 1.]])
    );
}

#[test]
fn revisions_are_checked_against_the_index_and_file_before_open() {
    let (dir, rt, cut) = fixture();
    let key = register(&rt, &cut).unwrap();
    let (_another_dir, another, _) = fixture();
    assert!(open(&key).message(&another).is_none());
    let path = dir.path().join("take.mov");
    let modified = fs::metadata(&path).unwrap().modified().unwrap();
    fs::write(&path, b"new length").unwrap();
    let set_modified = |time| {
        fs::File::options()
            .write(true)
            .open(&path)
            .unwrap()
            .set_modified(time)
            .unwrap()
    };
    set_modified(modified);
    assert!(open(&key).message(&rt).is_none());
    fs::write(&path, b"media").unwrap();
    set_modified(modified + std::time::Duration::from_secs(1));
    assert!(open(&key).message(&rt).is_none());
    rt.full_scan(false).unwrap();
    let updated = register(&rt, &cut).unwrap();
    assert_ne!(updated, key);
    assert!(open(&updated).message(&rt).is_some());
    set_modified(modified);
    // An old plan stays stale even if its file revision happens to return.
    assert!(open(&key).message(&rt).is_none());
    #[cfg(unix)]
    {
        set_modified(modified + std::time::Duration::from_secs(1));
        let other = dir.path().join("redirect.mov");
        fs::rename(&path, &other).unwrap();
        std::os::unix::fs::symlink(other, &path).unwrap();
        assert!(open(&updated).message(&rt).is_none());
    }
}

#[test]
fn unsupported_shots_keep_native_audio_and_leave_picture_to_the_webview() {
    let (_dir, rt, mut cut) = fixture();
    cut.clips[0].composition.base.x = Some(47.);
    cut.clips[1].duration_sec = 10.;
    let key = register(&rt, &cut).unwrap();
    let message = open(&key).message(&rt).unwrap();
    let payload: Value = serde_json::from_slice(message.as_bytes()).unwrap();
    assert_eq!(payload["audioOnly"], true);
    assert_eq!(payload["duration"], 11.);
    let spans = payload["spans"].as_array().unwrap();
    assert_eq!(spans.len(), 2);
    assert_eq!(spans[0]["track"], "a1");
    assert_eq!(spans[1]["track"], "a2");
    assert_eq!(spans[1]["gain"], json!([[1., 1.], [6.5, 1.], [7., 0.]]));
    let state = json!(crate::desktop::cuts::DesktopCutState::new(
        &rt,
        crate::cut_history::CutState {
            cut: cut.clone(),
            can_undo: false,
            can_redo: false,
        }
    ));
    if cfg!(target_os = "macos")
        && std::env::var("MITTY_DISABLE_NATIVE_PLAYBACK").as_deref() != Ok("1")
    {
        assert_eq!(state["nativePlan"], key);
        assert_eq!(state["nativeAudioOnly"], true);
    } else {
        assert!(state.get("nativeAudioOnly").is_none());
    }
    assert_eq!(state["playback"]["v1"].as_array().unwrap().len(), 3);
    cut.clips[0].composition.base.x = Some(50.);
    assert_ne!(register(&rt, &cut).unwrap(), key);
    cut.clips[0].composition.layers.push(
        serde_json::from_value(json!({
            "id":"logo", "assetId":asset_id_for_rel_path("still.png"), "assetRelPath":"still.png"
        }))
        .unwrap(),
    );
    assert_eq!(register(&rt, &cut).unwrap(), key);
    cut.clips[0].composition.layers.clear();
    cut.clips[0].asset_rel_path = "still.png".into();
    assert!(register(&rt, &cut).is_none());
    cut.clips[0].asset_id = asset_id_for_rel_path("still.png");
    assert_eq!(register(&rt, &cut).unwrap(), key);
    cut.clips.truncate(2);
    assert!(register(&rt, &cut).is_none());
}

#[test]
fn ipc_accepts_only_control_fields_and_bounded_project_plans() {
    let (_dir, rt, mut cut) = fixture();
    let key = register(&rt, &cut).unwrap();
    for n in 1..=4 {
        cut.clips[3].start_sec += n as f64;
        register(&rt, &cut).unwrap();
    }
    assert!(open(&key).message(&rt).is_none());
    assert!(open("/tmp/path.mov").message(&rt).is_none());
    assert!(serde_json::from_value::<Command>(json!({"op":"shutdown"})).is_err());
    let mut data =
        json!({"op":"transport","session":"test","seq":1,"time":0.,"seek":false,"playing":false});
    let control: Command = serde_json::from_value(data.clone()).unwrap();
    assert_eq!(
        serde_json::from_slice::<Value>(control.message(&rt).unwrap().as_bytes()).unwrap(),
        data
    );
    data["spans"] = json!([{"path":"/tmp/path.mov"}]);
    assert!(serde_json::from_value::<Command>(data).is_err());
}

#[test]
fn volume_reaches_every_visible_part_of_a_clip() {
    let (_dir, rt, mut cut) = fixture();
    let key = register(&rt, &cut).unwrap();
    let original = cut.clone();
    cut.clips[2].volume_db = 12.;
    cut.clips[3].muted = true;
    assert!(needs_registration(&original, &cut, &[2]));
    let louder = register(&rt, &cut).unwrap();
    assert_ne!(louder, key);
    let message = open(&louder).message(&rt).unwrap();
    let payload: Value = serde_json::from_slice(message.as_bytes()).unwrap();
    let points = payload["spans"][3]["gain"].as_array().unwrap();
    assert_eq!(points.len(), 2);
    for (point, at) in points.iter().zip([0., 2.]) {
        assert_eq!(point[0], at);
        assert!((point[1].as_f64().unwrap() - 3.981).abs() < 0.001);
    }
    assert_eq!(
        payload["spans"][4]["gain"],
        json!([[1., 0.], [6.5, 0.], [7., 0.]])
    );
}
