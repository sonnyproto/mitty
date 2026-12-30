use super::*;
use crate::{
    cut_history::{CutState, Direction},
    edit::{self, Edge, Edit},
    manifest,
    models::asset_id_for_rel_path,
    project,
};
use serde_json::{json, Value};
use std::{fs, sync::Arc};
use tauri::ipc::{InvokeResponseBody, IpcResponse};

struct Fixture {
    rt: Arc<ProjectRuntime>,
    ep: EpisodeInfo,
    _dir: tempfile::TempDir,
}

impl Fixture {
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let root = dunce::canonicalize(dir.path()).unwrap();
        project::init(&root).unwrap();
        fs::write(root.join("take.mov"), b"silent placeholder").unwrap();
        let lease = ProjectRuntime::try_lease(&root).unwrap().unwrap();
        let rt = ProjectRuntime::open(root, None, lease).unwrap();
        rt.full_scan(false).unwrap();
        let ep = project::episode(&rt.structure().unwrap(), None).unwrap();
        Self { rt, ep, _dir: dir }
    }

    fn reply(&self, target: Target, state: SharedCutState, previous: &Value) -> Value {
        let response = self
            .rt
            .desktop_cut
            .reply(
                &self.rt,
                &self.ep,
                target,
                state,
                previous["snapshot"].as_str(),
            )
            .unwrap();
        let InvokeResponseBody::Json(payload) = response.body().unwrap() else {
            panic!("expected JSON");
        };
        serde_json::from_str(&payload).unwrap()
    }

    fn read(&self) -> SharedCutState {
        self.rt
            .edit_lock()
            .unwrap()
            .read_target(&self.rt.root, &self.ep, &Target::Original)
            .unwrap()
    }

    fn sidecar(&self, text: &str) {
        self.rt
            .save_asset_srt(
                &asset_id_for_rel_path("take.mov"),
                &format!("1\n00:00:00,000 --> 00:00:01,000\n{text}"),
            )
            .unwrap();
    }
}

fn state(cut: CutTimeline) -> SharedCutState {
    CutState {
        cut,
        can_undo: true,
        can_redo: false,
    }
    .into()
}

fn clip(index: usize, track: &str, start: f64) -> TimelineClip {
    serde_json::from_value(json!({
        "id":format!("{track}-{index}"), "track":track, "linkId":format!("pair-{index}"),
        "assetId":asset_id_for_rel_path("take.mov"), "assetRelPath":"take.mov",
        "startSec":start, "inSec":0., "durationSec":1.,
    }))
    .unwrap()
}

#[test]
fn large_cut_edit_payloads_and_watcher_echo_stay_small() {
    let f = Fixture::new();
    let mut cut = CutTimeline::default();
    for i in 0..2048 {
        for track in ["v1", "a1"] {
            cut.clips.push(clip(i, track, (2 * i) as f64));
        }
    }
    f.sidecar("repeated take");
    let mut last = f.reply(Target::Original, state(cut.clone()), &Value::Null);
    let size = |wire: &Value| serde_json::to_vec(wire).unwrap().len();
    let full = size(&last);
    assert!(full > 1_000_000);
    for (name, edit) in [
        (
            "fade",
            Edit::Fade {
                clip: "v1-1".into(),
                fade_in_sec: 0.2,
                fade_out_sec: 0.5,
            },
        ),
        (
            "move",
            Edit::Move {
                clip: "v1-1".into(),
                to: 5000.,
                also: vec![],
                solo: false,
            },
        ),
        (
            "trim",
            Edit::Trim {
                clip: "v1-1".into(),
                edge: Edge::Right,
                delta: -0.6,
                solo: false,
            },
        ),
        (
            "clear",
            Edit::Fade {
                clip: "v1-1".into(),
                fade_in_sec: 0.,
                fade_out_sec: 0.,
            },
        ),
    ] {
        edit::apply(&mut cut, &edit, &[]).unwrap();
        let next = state(cut.clone());
        let patch = f.reply(Target::Original, next.clone(), &last);
        assert_eq!(patch["base"], last["snapshot"]);
        assert!(patch.get("cut").is_none());
        assert!(patch.get("layers").is_none());
        assert!(size(&patch) < 2048);
        if name == "move" {
            assert_eq!(patch["clips"].as_array().unwrap().len(), 2);
            assert_eq!(patch["spans"]["v1"].as_array().unwrap().len(), 2);
            assert_eq!(patch["cues"].as_array().unwrap().len(), 2);
        }
        if name == "clear" {
            assert_eq!(patch["envelopes"], json!([["v1-1", null]]));
        }
        let echo = f.reply(Target::Original, next.clone(), &patch);
        assert_eq!(echo, json!({"unchanged":patch["snapshot"]}));
        eprintln!(
            "4096 clips / 2048 cues: full {full} B, {name} {} B, watcher {} B",
            size(&patch),
            size(&echo)
        );

        // The retained projection must agree with a cold open after every edit.
        let mut expected = DesktopCutState::new(&f.rt, next);
        expected.snapshot = patch["snapshot"].as_str().unwrap().into();
        let cache = f.rt.desktop_cut.0.lock().unwrap();
        assert_eq!(json!(cache.as_ref().unwrap().view), json!(expected));
        last = patch;
    }
}

#[test]
fn connected_edit_undo_and_external_history_reset_refresh_one_snapshot() {
    let f = Fixture::new();
    let path = Target::Original.editable_path(&f.rt.root, &f.ep).unwrap();
    let mut cut = CutTimeline::default();
    cut.clips.push(clip(0, "v1", 1.));
    manifest::save_cut_file(&path, &cut).unwrap();
    let first = f.reply(Target::Original, f.read(), &Value::Null);
    let change = Edit::Move {
        clip: "v1-0".into(),
        to: 2.,
        also: vec![],
        solo: false,
    };
    f.rt.edit_cut_shared(&f.ep, &Target::Original, &change, &[], None)
        .unwrap();
    let moved = f.reply(Target::Original, f.read(), &first);
    assert_eq!(moved["base"], first["snapshot"]);
    assert_eq!(moved["spans"]["v1"], json!([[0, 1, [[2., 3., 0]]]]));
    assert_eq!(moved["canUndo"], true);
    let step = |revision| {
        f.rt.edit_lock()
            .unwrap()
            .step_shared(&f.rt.root, &path, Direction::Undo, revision)
    };
    assert!(step(first["revision"].as_str()).is_err());
    let undone = f.reply(
        Target::Original,
        step(moved["revision"].as_str()).unwrap(),
        &moved,
    );
    assert_eq!(undone["revision"], first["revision"]);
    assert_eq!(undone["canRedo"], true);
    assert_ne!(undone["snapshot"], first["snapshot"]);

    // Same authored document replaced externally, history no longer valid.
    manifest::save_cut_file(&path, &cut).unwrap();
    let reset = f.reply(Target::Original, f.read(), &undone);
    assert_eq!(reset["clips"], json!([]));
    assert_eq!(reset["canRedo"], false);
    assert_eq!(reset["revision"], first["revision"]);
    assert_eq!(
        f.reply(Target::Original, f.read(), &reset),
        json!({"unchanged":reset["snapshot"]})
    );
}

#[test]
fn voice_sidecars_stay_live_behind_translation_edits_and_watcher_updates() {
    let f = Fixture::new();
    let mut cut = CutTimeline::default();
    let mut audio = clip(0, "a2", 1.);
    audio.asset_rel_path = "voice.wav".into();
    audio.link_id = None;
    cut.clips.push(audio);
    let file = f.rt.root.join("voice.srt");
    let save =
        |text| fs::write(&file, format!("1\n00:00:00,000 --> 00:00:01,000\n{text}")).unwrap();
    save("one");
    let edit: Edit =
        serde_json::from_value(json!({"op":"subtitleLanguage","language":"es","subtitles":{
            "cues":[{"id":"x","startSec":1.,"endSec":2.,"text":"uno"}]
        }}))
        .unwrap();
    edit::apply(&mut cut, &edit, &[]).unwrap();
    let first = f.reply(Target::Original, state(cut.clone()), &Value::Null);
    assert_eq!(first["cut"]["subtitles"]["inherit"], true);
    assert_eq!(first["subtitles"]["cues"][0]["text"], "one");
    assert_eq!(
        first["subtitles"]["translations"]["es"]["cues"][0]["text"],
        "uno"
    );
    save("two");
    assert!(f.rt.desktop_cut.sidecar_changed(Path::new("voice.srt")));
    let updated = f.reply(Target::Original, state(cut.clone()), &first);
    assert_eq!(updated["revision"], first["revision"]);
    assert_eq!(updated["cues"][0][2][0]["text"], "two");
    cut.clips[0].in_sec = 0.25;
    let trimmed = f.reply(Target::Original, state(cut.clone()), &updated);
    assert_eq!(trimmed["cues"][0][2][0]["endSec"], 1.75);
    let cache = f.rt.desktop_cut.0.lock().unwrap();
    let view = &cache.as_ref().unwrap().view;
    assert_eq!(view.subtitles.translations["es"].cues[0].text, "uno");
    assert_eq!(
        view.subtitles,
        DesktopCutState::new(&f.rt, state(cut)).subtitles
    );
}

#[test]
fn source_changes_do_not_require_an_authored_revision_and_misses_are_full() {
    let f = Fixture::new();
    let mut cut = CutTimeline::default();
    cut.clips.push(clip(0, "v1", 0.));
    f.sidecar("before");
    let first = f.reply(Target::Original, state(cut.clone()), &Value::Null);
    f.sidecar("after");
    let cues = f.reply(Target::Original, state(cut.clone()), &first);
    assert_eq!(cues["cues"][0][2][0]["text"], "after");
    assert_eq!(cues["revision"], first["revision"]);
    assert_ne!(cues["snapshot"], first["snapshot"]);
    assert_eq!(cues["clips"], json!([]));
    let monitor = &f.rt.desktop_cut;
    assert!(!monitor.sidecar_changed(Path::new("other/take.srt")));
    fs::remove_file(f.rt.root.join("take.srt")).unwrap();
    assert!(monitor.sidecar_changed(Path::new("take.srt")));
    let deleted = f.reply(Target::Original, state(cut.clone()), &cues);
    assert_eq!(deleted["cues"], json!([[0, 1, []]]));
    fs::write(
        f.rt.root.join("take.srt"),
        "1\n00:00:00,000 --> 00:00:01,000\nrescanned",
    )
    .unwrap();
    f.rt.full_scan(false).unwrap();
    let rescanned = f.reply(Target::Original, state(cut.clone()), &deleted);
    assert_eq!(rescanned["cues"][0][2][0]["text"], "rescanned");
    let miss = f.reply(Target::Original, state(cut.clone()), &first);
    assert!(miss.get("cut").is_some());
    let switched = f.reply(Target::Act("act-01".into()), state(cut.clone()), &miss);
    assert!(switched.get("cut").is_some());
    cut.clips[0].composition.base.scale = Some(50.);
    let layers = f.reply(Target::Act("act-01".into()), state(cut.clone()), &switched);
    assert_eq!(layers["layers"]["v1-0"][0]["scale"], 50.);
    cut.subtitles = Some(Default::default());
    let authored = f.reply(Target::Act("act-01".into()), state(cut.clone()), &layers);
    assert_eq!(authored["cut"]["subtitles"]["cues"], json!([]));
    assert!(!monitor.sidecar_changed(Path::new("take.srt")));
    f.sidecar("ignored");
    assert_eq!(
        f.reply(Target::Act("act-01".into()), state(cut), &authored),
        json!({"unchanged":authored["snapshot"]})
    );
}

#[cfg(target_os = "macos")]
#[test]
fn video_opacity_keeps_the_native_handle_until_a_source_revision_changes() {
    if std::env::var_os("MITTY_DISABLE_NATIVE_PLAYBACK").as_deref() == Some("1".as_ref()) {
        return;
    }
    let f = Fixture::new();
    let mut cut = CutTimeline::default();
    cut.clips.push(clip(0, "v1", 0.));
    cut.clips.push(clip(0, "a1", 0.));
    let initial = f.reply(Target::Original, state(cut.clone()), &Value::Null);
    assert!(initial["nativePlan"].is_string());
    cut.clips[0].fade_in_sec = 0.25;
    let faded = f.reply(Target::Original, state(cut.clone()), &initial);
    assert_eq!(faded["nativePlan"], initial["nativePlan"]);
    assert_eq!(faded["envelopes"][0][1][1], json!([0.25, 1.]));
    fs::write(f.rt.root.join("take.mov"), b"new revision").unwrap();
    f.rt.full_scan(false).unwrap();
    cut.clips[0].fade_in_sec = 0.5;
    let replaced = f.reply(Target::Original, state(cut), &faded);
    assert!(replaced["nativePlan"].is_string());
    assert_ne!(replaced["nativePlan"], faded["nativePlan"]);
}

#[test]
fn previewing_other_clips_leaves_the_open_timeline_alone() {
    let f = Fixture::new();
    let mut cut = CutTimeline::default();
    cut.clips.push(clip(0, "v1", 0.));
    cut.clips.push(clip(0, "a1", 0.));
    let open = f.reply(Target::Original, state(cut.clone()), &Value::Null);
    // More previews than the native registry holds plans.
    for start in 1..8 {
        let mut other = CutTimeline::default();
        other.clips.push(clip(1, "v1", f64::from(start)));
        let preview = json!(DesktopCutState::preview(&f.rt, state(other)));
        assert_eq!(
            preview["playback"]["durationSec"],
            json!(f64::from(start) + 1.)
        );
        assert!(preview.get("nativePlan").is_none());
    }
    let again = f.reply(Target::Original, state(cut), &open);
    assert_eq!(again["unchanged"], open["snapshot"]);
}
