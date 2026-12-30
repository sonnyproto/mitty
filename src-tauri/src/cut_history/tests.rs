use super::*;
use crate::{
    cli, edit::Edit, layers::LayerEdit, models::EpisodeInfo, sequence::Target,
    worker::ProjectRuntime,
};
use clap::Parser;
use serde_json::json;
use std::sync::Arc;
use Direction::{Redo, Undo};

const BEFORE: &str = r#"# Original author comment
custom: preserved
clips:
  - id: v
    track: v1
    linkId: pair
    assetId: take
    assetRelPath: take.mov
    startSec: 0
    inSec: 0.25
    durationSec: 3
    composition:
      layers:
        - {id: mark, assetId: badge, assetRelPath: badge.png, custom: blue}
  - {id: a, track: a1, linkId: pair, assetId: take, assetRelPath: take.mov, startSec: 0, inSec: 0.25, durationSec: 3}
"#;

struct Fixture {
    rt: Arc<ProjectRuntime>,
    ep: EpisodeInfo,
    target: Target,
    path: PathBuf,
    _temp: tempfile::TempDir,
}

impl Fixture {
    fn new() -> Self {
        let temp = tempfile::tempdir().unwrap();
        let root = dunce::canonicalize(temp.path()).unwrap();
        project::init(&root).unwrap();
        fs::write(root.join("take.mov"), []).unwrap();
        fs::write(root.join("badge.png"), []).unwrap();
        let lease = ProjectRuntime::try_lease(&root).unwrap().unwrap();
        let rt = ProjectRuntime::open(root, None, lease).unwrap();
        let ep = project::episode(&rt.structure().unwrap(), None).unwrap();
        let target = Target::Act("act-01".into());
        let path = target.editable_path(&rt.root, &ep).unwrap();
        fs::write(&path, BEFORE).unwrap();
        Self {
            rt,
            ep,
            target,
            path,
            _temp: temp,
        }
    }

    fn edit(&self, edit: Edit) -> CutState {
        self.rt
            .edit_cut(&self.ep, &self.target, &edit, &[], None)
            .unwrap()
    }

    fn step(&self, direction: Direction) -> Result<CutState, String> {
        self.rt
            .edit_lock()?
            .step(&self.rt.root, &self.path, direction)
    }

    fn read(&self) -> CutState {
        self.rt.edit_lock().unwrap().read(&self.path).unwrap()
    }

    fn text(&self) -> String {
        fs::read_to_string(&self.path).unwrap()
    }
}

fn move_pair(to: f64) -> Edit {
    Edit::Move {
        clip: "v".into(),
        to,
        also: vec![],
        solo: false,
    }
}

fn fade(id: &str, fade_in_sec: f64, fade_out_sec: f64) -> Edit {
    Edit::Fade {
        clip: id.into(),
        fade_in_sec,
        fade_out_sec,
    }
}

#[test]
fn fades_are_independent_and_round_trip_through_history_and_assembly() {
    let f = Fixture::new();
    assert!(!f.edit(fade("v", 0., 0.)).can_undo);
    assert_eq!(f.text(), BEFORE);
    let wire = json!({"op":"fade", "clip":"v", "fadeInSec":0.25, "fadeOutSec":0.5});
    let video = f.edit(serde_json::from_value(wire).unwrap());
    assert_eq!(video.cut.clips[0].link_id, video.cut.clips[1].link_id);
    assert_eq!(video.cut.clips[1].fade_in_sec, 0.);
    assert_eq!(video.cut.clips[1].fade_out_sec, 0.);
    let saved = f.text();
    assert!(saved.contains("fadeInSec: 0.25") && saved.contains("fadeOutSec: 0.5"));
    f.edit(fade("a", 1., 0.));
    let assembly = Target::Episode.read(&f.rt.root, &f.ep).unwrap();
    assert_eq!(assembly.clips[0].fade_in_sec, 0.25);
    assert_eq!(assembly.clips[0].fade_out_sec, 0.5);
    assert_eq!(assembly.clips[1].fade_in_sec, 1.);
    f.step(Undo).unwrap();
    assert_eq!(f.text(), saved);
    f.step(Undo).unwrap();
    assert_eq!(f.text(), BEFORE);
    f.step(Redo).unwrap();
    assert_eq!(f.text(), saved);
    f.edit(fade("v", 0., 0.));
    assert!(!f.text().contains("fade"));
}

#[test]
fn invalid_fades_leave_history_and_disk_untouched() {
    let f = Fixture::new();
    for edit in [
        fade("missing", 0., 0.),
        fade("v", -0.001, 1.),
        fade("a", 0., -1.),
        fade("a", f64::NAN, 0.),
        fade("v", 0., f64::INFINITY),
        fade("v", 1., 2.001),
    ] {
        assert!(f.rt.edit_cut(&f.ep, &f.target, &edit, &[], None).is_err());
    }
    assert!(!f.read().can_undo);
    assert_eq!(f.text(), BEFORE);
}

#[test]
fn trims_prioritize_the_stationary_fade_and_splits_keep_only_outer_edges() {
    use crate::edit::Edge;
    let f = Fixture::new();
    f.edit(fade("v", 1.5, 0.5));
    f.edit(fade("a", 0.25, 2.5));
    let trim = |edge, delta| {
        f.edit(Edit::Trim {
            clip: "v".into(),
            edge,
            delta,
            solo: false,
        })
    };
    let fades = |state: CutState| {
        state
            .cut
            .clips
            .iter()
            .map(|c| (c.fade_in_sec, c.fade_out_sec))
            .collect::<Vec<_>>()
    };
    assert_eq!(fades(trim(Edge::Left, 2.)), [(0.5, 0.5), (0., 1.)]);
    f.step(Undo).unwrap();
    assert_eq!(fades(trim(Edge::Right, -2.)), [(1., 0.), (0.25, 0.75)]);
    f.step(Undo).unwrap();
    let split = f.edit(Edit::Split {
        clip: Some("v".into()),
        at: 1.,
    });
    assert_eq!(fades(split), [(1., 0.), (0., 0.5), (0.25, 0.), (0., 2.)]);
}

#[test]
fn linked_split_is_one_step_and_restores_exact_ids_layers_and_yaml() {
    let f = Fixture::new();
    let split = f.edit(Edit::Split {
        clip: Some("v".into()),
        at: 1.0,
    });
    assert_eq!(split.cut.clips.len(), 4);
    assert_eq!(split.cut.clips[1].link_id, split.cut.clips[3].link_id);
    let after = f.text();
    assert!(!after.contains("canUndo") && !after.contains("canRedo"));
    let ui = serde_json::to_value(f.read()).unwrap();
    assert_eq!(
        ui,
        json!({"cut": split.cut, "canUndo": true, "canRedo": false})
    );

    let undone = f.step(Undo).unwrap();
    assert!(!undone.can_undo && undone.can_redo);
    assert_eq!(f.text(), BEFORE);
    assert_eq!(f.step(Undo).unwrap().cut.clips.len(), 2);
    let restored = f.step(Redo).unwrap();
    assert!(restored.can_undo && !restored.can_redo);
    assert_eq!(f.text(), after);
    assert_eq!(
        project::revision(&restored.cut),
        project::revision(&split.cut)
    );
    assert_eq!(f.step(Redo).unwrap().cut.clips.len(), 4);
}

#[test]
fn no_ops_and_failed_edits_keep_redo_until_a_real_change() {
    let f = Fixture::new();
    f.edit(move_pair(1.0));
    f.step(Undo).unwrap();
    let same = f.edit(move_pair(0.0));
    assert!(same.can_redo && !same.can_undo);
    assert!(f
        .rt
        .edit_cut(&f.ep, &f.target, &move_pair(-1.0), &[], None)
        .is_err());
    assert!(f
        .rt
        .edit_cut(&f.ep, &f.target, &move_pair(2.0), &[], Some("stale"))
        .is_err());
    assert!(f.read().can_redo);
    assert_eq!(f.text(), BEFORE);
    assert!(!f.edit(move_pair(3.0)).can_redo);
    assert_eq!(f.step(Redo).unwrap().cut.clips[1].start_sec, 3.0);
    assert!(!f.step(Undo).unwrap().can_undo);
}

#[test]
fn shutdown_releases_the_lease_even_with_a_duplicate_handle() {
    let temp = tempfile::tempdir().unwrap();
    let root = dunce::canonicalize(temp.path()).unwrap();
    project::init(&root).unwrap();
    let lease = ProjectRuntime::try_lease(&root).unwrap().unwrap();
    // Model a descriptor briefly inherited by a child before exec.
    let duplicate = lease.try_clone().unwrap();
    let rt = ProjectRuntime::open(root.clone(), None, lease).unwrap();
    assert!(ProjectRuntime::try_lease(&root).unwrap().is_none());

    rt.shutdown();
    let next = ProjectRuntime::try_lease(&root)
        .unwrap()
        .expect("shutdown must release the lease immediately");
    rt.shutdown();
    drop(duplicate);
    assert!(ProjectRuntime::try_lease(&root).unwrap().is_none());
    drop(next);
}

#[test]
fn switching_acts_episodes_original_and_projects_keeps_stacks_independent() {
    let f = Fixture::new();
    let other = Fixture::new();
    let rt = &f.rt;
    f.edit(move_pair(1.0));
    fs::create_dir_all(rt.root.join("episodes/ep-01/acts/act-02")).unwrap();
    fs::create_dir_all(rt.root.join("episodes/ep-02/acts/act-01")).unwrap();
    let s = rt.structure().unwrap();
    let ep = project::episode(&s, Some("ep-01")).unwrap();
    let ep2 = project::episode(&s, Some("ep-02")).unwrap();
    for (owner, target) in [
        (&ep, Target::Original),
        (&ep, Target::Act("act-02".into())),
        (&ep2, f.target.clone()),
    ] {
        let path = target.editable_path(&rt.root, owner).unwrap();
        fs::write(&path, BEFORE).unwrap();
        assert!(!rt.edit_lock().unwrap().read(&path).unwrap().can_undo);
        rt.edit_cut(owner, &target, &move_pair(2.0), &[], None)
            .unwrap();
        assert!(
            rt.edit_lock()
                .unwrap()
                .step(&rt.root, &path, Undo)
                .unwrap()
                .can_redo
        );
        assert_eq!(fs::read_to_string(path).unwrap(), BEFORE);
    }
    assert!(Target::Episode.editable_path(&rt.root, &ep).is_err());
    assert!(rt
        .edit_cut(&ep, &Target::Episode, &move_pair(3.0), &[], None)
        .is_err());
    let reorder = serde_json::from_value(json!(["act-02", "act-01"])).unwrap();
    rt.order_acts(&ep, reorder).unwrap();
    let reordered = rt.resolve_episode(Some(&ep.id), None).unwrap();
    assert!(
        rt.read_cut_shared(&reordered, &Target::Episode, None)
            .unwrap()
            .can_undo
    );
    assert!(
        !rt.read_cut_shared(&ep2, &Target::Episode, None)
            .unwrap()
            .can_undo
    );
    assert!(!other.step(Undo).unwrap().can_redo);
    assert_eq!(f.read().cut.clips[0].start_sec, 1.0);
    assert!(!f.step(Undo).unwrap().can_undo);
    assert_eq!(f.text(), BEFORE);
    rt.shutdown();
    assert!(f.step(Redo).is_err());
    let lease = ProjectRuntime::try_lease(&rt.root).unwrap().unwrap();
    let reopened = ProjectRuntime::open(rt.root.clone(), None, lease).unwrap();
    let undo = serde_json::from_value(json!("undo")).unwrap();
    reopened.order_acts(&reordered, undo).unwrap();
    assert_eq!(
        reopened.resolve_episode(Some(&ep.id), None).unwrap().acts,
        reordered.acts
    );
    assert!(
        !reopened
            .edit_lock()
            .unwrap()
            .read(&f.path)
            .unwrap()
            .can_redo
    );
}

#[test]
fn external_edits_and_recreated_folders_cannot_be_overwritten_by_stale_history() {
    let f = Fixture::new();
    f.edit(move_pair(1.0));
    let external = format!("{}# Changed by another editor\n", f.text());
    fs::write(&f.path, &external).unwrap();
    assert!(!f.step(Undo).unwrap().can_redo);
    assert_eq!(f.text(), external);

    f.edit(move_pair(2.0));
    let moved = f.path.parent().unwrap().with_file_name("renamed");
    fs::rename(f.path.parent().unwrap(), &moved).unwrap();
    fs::create_dir(f.path.parent().unwrap()).unwrap();
    fs::copy(moved.join("cut.yaml"), &f.path).unwrap();
    assert!(!f.read().can_undo);
    assert_eq!(f.step(Undo).unwrap().cut.clips[0].start_sec, 2.0);

    f.edit(move_pair(3.0));
    fs::write(&f.path, "clips: [broken").unwrap();
    assert!(f.step(Undo).is_err());
    assert_eq!(f.text(), "clips: [broken");
    fs::remove_file(&f.path).unwrap();
    assert!(!f.step(Undo).unwrap().can_undo);
    assert!(!f.path.exists());
}

#[test]
fn missing_clips_or_layers_block_restoration_without_consuming_the_step() {
    let f = Fixture::new();
    f.edit(Edit::Layer {
        command: LayerEdit::Remove {
            clip: "v".into(),
            id: "mark".into(),
        },
    });
    let badge = f.rt.root.join("badge.png");
    fs::remove_file(&badge).unwrap();
    assert!(f.step(Undo).unwrap_err().contains("badge.png"));
    assert!(f.read().can_undo);
    fs::write(badge, []).unwrap();
    f.step(Undo).unwrap();
    assert_eq!(f.text(), BEFORE);

    f.edit(Edit::Delete {
        clip: "a".into(),
        also: vec![],
    });
    let take = f.rt.root.join("take.mov");
    fs::remove_file(&take).unwrap();
    assert!(f.step(Undo).unwrap_err().contains("take.mov"));
    assert!(f.read().cut.clips.is_empty());
    fs::write(take, []).unwrap();
    assert_eq!(f.step(Undo).unwrap().cut.clips.len(), 2);
}

#[tokio::test]
async fn live_cli_edit_uses_desktop_history_but_keeps_cli_shape() {
    let f = Fixture::new();
    let cmd =
        cli::Cli::try_parse_from(["mitty", "cut", "move", "v", "--to", "2.5", "-a", "act-01"])
            .unwrap();
    let result = cli::execute(&f.rt, &cmd, true).await.unwrap();
    assert!(matches!(&result, cli::Payload::Cut(cut) if cut.changed()));
    let result = serde_json::to_value(result).unwrap();
    let state = f.read();
    assert_eq!(
        result,
        json!({"episode":"ep-01", "scope":"act", "act":"act-01", "cut":state.cut, "revision":project::revision(&state.cut)})
    );
    assert_eq!(state.cut.clips[1].start_sec, 2.5);
    let repeated = cli::execute(&f.rt, &cmd, true).await.unwrap();
    assert!(matches!(&repeated, cli::Payload::Cut(cut) if !cut.changed()));
    assert_eq!(serde_json::to_value(repeated).unwrap(), result);
    f.step(Undo).unwrap();
    assert_eq!(f.text(), BEFORE);
}

#[tokio::test]
async fn episode_order_round_trips_cli_changes_without_touching_act_content_or_history() {
    let f = Fixture::new();
    f.rt.create("act", "Empty", Some(&f.ep)).unwrap();
    f.rt.create("act", "End", Some(&f.ep)).unwrap();
    let episode = || f.rt.resolve_episode(Some(&f.ep.id), None).unwrap();
    let assembly = || {
        f.rt.read_cut_shared(&episode(), &Target::Episode, None)
            .unwrap()
    };
    let step = |direction| {
        f.rt.order_acts(&episode(), OrderChange::Step(direction))
            .unwrap()
    };
    let initial = episode();
    assert!(!assembly().can_undo);
    let cmd =
        cli::Cli::try_parse_from(["mitty", "act", "order", "Empty", "act-01", "End"]).unwrap();
    cli::execute(&f.rt, &cmd, true).await.unwrap();
    assert_eq!(episode().acts, ["Empty", "act-01", "End"]);
    assert!(assembly().can_undo);
    assert!(!assembly().can_redo);
    assert!(!f.read().can_undo);
    assert!(f.rt.order_acts(&initial, OrderChange::Step(Undo)).is_err());

    // Editing a clip after a reorder is independent of undoing the reorder.
    f.edit(move_pair(1.0));
    let text = f.text();
    step(Undo);
    assert_eq!(episode().acts, initial.acts);
    assert!(!assembly().can_undo && assembly().can_redo);
    f.rt.order_acts(&episode(), OrderChange::Set(initial.acts.clone()))
        .unwrap();
    assert!(f
        .rt
        .order_acts(&episode(), OrderChange::Set(Vec::new()))
        .is_err());
    assert!(assembly().can_redo);
    step(Redo);
    assert_eq!(episode().acts, ["Empty", "act-01", "End"]);
    assert_eq!(f.text(), text);
    assert!(f.read().can_undo);
    f.step(Undo).unwrap();
    assert_eq!(f.text(), BEFORE);
    assert!(assembly().can_undo);

    step(Undo);
    let mut reverse = initial.acts;
    reverse.reverse();
    f.rt.order_acts(&episode(), OrderChange::Set(reverse.clone()))
        .unwrap();
    assert!(assembly().can_undo && !assembly().can_redo);
    step(Redo);
    assert_eq!(episode().acts, reverse);
}

#[test]
fn episode_order_history_rejects_external_replacements_and_changed_act_membership() {
    let f = Fixture::new();
    f.rt.create("act", "B", Some(&f.ep)).unwrap();
    let episode = || f.rt.resolve_episode(Some(&f.ep.id), None).unwrap();
    let reverse = || {
        let ep = episode();
        let mut names = ep.acts.clone();
        names.reverse();
        f.rt.order_acts(&ep, OrderChange::Set(names)).unwrap();
    };
    let assembly = || {
        f.rt.read_cut_shared(&episode(), &Target::Episode, None)
            .unwrap()
    };
    reverse();
    let ep = episode();
    assert!(assembly().can_undo);
    let path = sequence::order_path(&f.rt.root, &ep).unwrap();
    let bytes = fs::read(&path).unwrap();
    manifest::atomic_write(&path, &bytes).unwrap();
    f.rt.order_acts(&ep, OrderChange::Step(Undo)).unwrap();
    assert_eq!(fs::read(&path).unwrap(), bytes);
    assert!(!assembly().can_undo && !assembly().can_redo);

    reverse();
    let stale = episode();
    fs::create_dir(f.rt.root.join(project::act_dir(&stale, "New"))).unwrap();
    assert!(f.rt.order_acts(&stale, OrderChange::Step(Undo)).is_err());
    assert!(!assembly().can_undo && !assembly().can_redo);
    assert_eq!(episode().acts.last().unwrap(), "New");
}

#[tokio::test]
async fn cli_show_checks_the_saved_revision_and_reads_current_sidecars() {
    let f = Fixture::new();
    let revision = project::revision(&f.read().cut);
    let cmd = cli::Cli::try_parse_from([
        "mitty", "cut", "show", "-a", "act-01", "--expect", &revision,
    ])
    .unwrap();
    for text in ["first", "更新"] {
        fs::write(
            f.rt.root.join("take.srt"),
            format!("1\n00:00:00,500 --> 00:00:02,000\n{text}\n"),
        )
        .unwrap();
        let reply = cli::execute(&f.rt, &cmd, true).await.unwrap();
        let data = serde_json::to_value(reply).unwrap();
        assert_eq!(data["revision"], revision);
        assert!(data["cut"].get("subtitles").is_none());
        assert_eq!(data["subtitles"]["cues"][0]["text"], text);
    }
    fs::write(&f.path, format!("{BEFORE}subtitles: {{cues: []}}\n")).unwrap();
    assert!(cli::execute(&f.rt, &cmd, true)
        .await
        .unwrap_err()
        .starts_with("revision conflict"));
    let show = cli::Cli::try_parse_from(["mitty", "cut", "show", "-a", "act-01"]).unwrap();
    let data = serde_json::to_value(cli::execute(&f.rt, &show, true).await.unwrap()).unwrap();
    assert_eq!(data["subtitles"], data["cut"]["subtitles"]);
    assert_eq!(data["subtitles"]["cues"], json!([]));
}

#[test]
fn first_edit_restores_a_valid_empty_yaml_document_and_history_is_bounded() {
    let f = Fixture::new();
    fs::remove_file(&f.path).unwrap();
    f.rt.edit_lock()
        .unwrap()
        .edit(&f.path, |cut| {
            *cut = manifest::parse_cut(&f.path, BEFORE)?;
            Ok(())
        })
        .unwrap();
    assert!(f.step(Undo).unwrap().cut.clips.is_empty());
    assert!(serde_yaml::from_str::<CutTimeline>(&f.text())
        .unwrap()
        .clips
        .is_empty());
    f.step(Redo).unwrap();
    for n in 1..=MAX_EDITS + 1 {
        f.edit(move_pair(n as f64));
    }
    for _ in 0..MAX_EDITS {
        f.step(Undo).unwrap();
    }
    assert!(!f.read().can_undo);
    assert_eq!(f.read().cut.clips[0].start_sec, 1.0);
}

#[test]
fn playback_and_layers_follow_the_snapshot_through_edit_and_undo() {
    let f = Fixture::new();
    let desktop = |state| json!(crate::desktop::cuts::DesktopCutState::new(&f.rt, state));
    let initial = desktop(f.read());
    assert_eq!(
        initial["playback"],
        json!({"durationSec":3., "v1":[[0.,3.,0]], "a1":[[0.,3.,1]], "a2":[]})
    );
    assert_eq!(initial["layers"]["v"][1]["assetId"], "badge");
    assert!(initial["layers"].get("a").is_none());
    assert!(initial["cut"].get("playback").is_none());
    assert!(initial["cut"].get("layers").is_none());
    let moved = desktop(f.edit(move_pair(1.)));
    assert_eq!(moved["playback"]["v1"], json!([[1., 4., 0]]));
    assert_eq!(moved["layers"], initial["layers"]);
    assert!(!f.text().contains("playback:"));
    let restored = desktop(f.step(Undo).unwrap());
    assert_eq!(restored["playback"], initial["playback"]);
    assert_eq!(restored["layers"], initial["layers"]);
    assert_eq!(f.text(), BEFORE);
}

#[test]
fn subtitles_follow_sidecars_until_first_edit_and_again_on_undo() {
    let f = Fixture::new();
    let path = f.rt.root.join("take.srt");
    let write =
        |text| fs::write(&path, format!("1\n00:00:00,000 --> 00:00:02,000\n{text}")).unwrap();
    let desktop = |state| crate::desktop::cuts::DesktopCutState::new(&f.rt, state);
    write("first");
    let initial = desktop(f.read());
    let wire = json!(initial);
    assert!(wire["cut"].get("subtitles").is_none());
    assert_eq!(wire["subtitles"]["cues"][0]["text"], "first");
    assert_eq!(wire["subtitles"]["cues"][0]["endSec"], 1.75);
    assert_eq!(wire["canUndo"], false);
    assert_eq!(f.text(), BEFORE);

    write("second");
    let second = desktop(f.read());
    assert_eq!(second.subtitles.cues[0].text, "second");
    assert_eq!(
        project::revision(&initial.state.cut),
        project::revision(&second.state.cut)
    );
    let moved = desktop(f.edit(move_pair(1.)));
    assert_eq!(moved.subtitles.cues[0].start_sec, 1.);
    assert!(moved.state.cut.subtitles.is_none());
    assert!(!f.text().contains("subtitles:"));
    let before = f.text();
    let mut track = moved.subtitles;
    let cue = &mut Arc::make_mut(&mut track).cues[0];
    cue.text = "independent".into();
    cue.style = Some(crate::subtitles::SubtitleStyle {
        color: "#0088CC".into(),
        ..Default::default()
    });
    let wire = json!({"op":"subtitles","subtitles":track});
    let edited = f.edit(serde_json::from_value(wire).unwrap());
    assert_eq!(edited.cut.subtitles.as_ref(), Some(&track));
    assert_eq!(
        fs::read_to_string(&path).unwrap(),
        "1\n00:00:00,000 --> 00:00:02,000\nsecond"
    );
    let saved = f.text();
    write("third");
    let authored = desktop(f.read());
    assert!(Arc::ptr_eq(
        &authored.subtitles,
        authored.state.cut.subtitles.as_ref().unwrap()
    ));
    assert_eq!(authored.subtitles, track);
    let undone = desktop(f.step(Undo).unwrap());
    assert!(undone.state.can_redo && undone.state.cut.subtitles.is_none());
    assert_eq!(undone.subtitles.cues[0].text, "third");
    assert_eq!(f.text(), before);
    assert_eq!(desktop(f.step(Redo).unwrap()).subtitles, track);
    assert_eq!(f.text(), saved);
    // A media edit never ripples the authored track.
    assert_eq!(desktop(f.edit(move_pair(0.))).subtitles, track);
    let empty = f.edit(Edit::Subtitles {
        subtitles: Box::default(),
    });
    assert!(empty.cut.subtitles.is_some());
    assert!(desktop(f.read()).subtitles.cues.is_empty());
    assert_eq!(desktop(f.step(Undo).unwrap()).subtitles, track);
}

#[tokio::test]
async fn subtitles_cli_guards_translation_revisions_and_undo_restores_automatic_tracks() {
    let f = Fixture::new();
    fs::write(
        f.rt.root.join("take.srt"),
        "1\n00:00:00,000 --> 00:00:01,000\noriginal",
    )
    .unwrap();
    let before = project::revision(&f.read().cut);
    let update = |value: &str, revision: &str| {
        cli::Cli::try_parse_from([
            "mitty",
            "-c",
            "act-01",
            "cut",
            "--expect",
            revision,
            "subtitle-language",
            "zh",
            value,
        ])
        .unwrap()
    };
    let zh = r#"{"cues":[{"id":"z","text":"字幕","startSec":0,"endSec":1}]}"#;
    let reply = json!(cli::execute(&f.rt, &update(zh, &before), true)
        .await
        .unwrap());
    assert_eq!(reply["cut"]["subtitles"]["inherit"], true);
    assert_eq!(reply["cut"]["subtitles"]["cues"], json!([]));
    assert_eq!(reply["subtitles"]["cues"][0]["text"], "original");
    assert_eq!(
        reply["subtitles"]["translations"]["zh"]["cues"][0]["text"],
        "字幕"
    );
    let authored = f.text();
    assert!(!authored.contains("original"));
    assert!(cli::execute(&f.rt, &update("--remove", &before), true)
        .await
        .is_err());
    assert_eq!(f.text(), authored);
    let rev = reply["revision"].as_str().unwrap();
    cli::execute(&f.rt, &update("--remove", rev), true)
        .await
        .unwrap();
    assert!(f.read().cut.subtitles.is_none());
    f.step(Undo).unwrap();
    assert_eq!(f.text(), authored);
    f.step(Undo).unwrap();
    assert_eq!(f.text(), BEFORE);
    f.step(Redo).unwrap();
    assert_eq!(f.text(), authored);
}

#[tokio::test]
async fn subtitles_cli_replaces_a_track_atomically_in_one_editable_scope() {
    let f = Fixture::new();
    let cli = |json: &str, scope: &str, name: &str| {
        cli::Cli::try_parse_from(["mitty", "cut", "subtitles", json, scope, name]).unwrap()
    };
    let track = r##"{"style":{"color":"#FFFF00"},"cues":[{"id":"1","text":"new","startSec":0,"endSec":1}]}"##;
    let res = serde_json::to_value(
        cli::execute(&f.rt, &cli(track, "-a", "act-01"), true)
            .await
            .unwrap(),
    )
    .unwrap();
    assert_eq!(res["cut"]["subtitles"], res["subtitles"]);
    assert_eq!(res["subtitles"]["style"]["color"], "#FFFF00");
    assert_eq!(res["subtitles"]["style"]["fontFamily"], "Montserrat");
    assert_eq!(res["subtitles"]["cues"][0]["text"], "new");
    assert!(Target::Original
        .read(&f.rt.root, &f.ep)
        .unwrap()
        .subtitles
        .is_none());
    let saved = f.text();
    assert!(cli::execute(&f.rt, &cli(track, "--scope", "episode"), true)
        .await
        .is_err());
    let too_long = track.replace("\"endSec\":1", "\"endSec\":4");
    assert!(cli::execute(&f.rt, &cli(&too_long, "-a", "act-01"), true)
        .await
        .is_err());
    assert_eq!(saved, f.text());
    f.step(Undo).unwrap();
    assert_eq!(f.text(), BEFORE);
    cli::execute(&f.rt, &cli(track, "--scope", "original"), true)
        .await
        .unwrap_err();
    let original = Target::Original.editable_path(&f.rt.root, &f.ep).unwrap();
    fs::write(&original, BEFORE).unwrap();
    cli::execute(&f.rt, &cli(track, "--scope", "original"), true)
        .await
        .unwrap();
    assert!(Target::Original
        .read(&f.rt.root, &f.ep)
        .unwrap()
        .subtitles
        .is_some());
    assert_eq!(f.text(), BEFORE);
    assert!(f.read().can_redo);
}

#[tokio::test]
async fn right_trim_resolves_each_linked_original_before_preview_and_commit() {
    use crate::{
        edit::{preview_clip_drag, Edge},
        models::asset_id_for_rel_path,
    };
    let f = Fixture::new();
    let voice = f.rt.root.join("voice.wav");
    let silent = tokio::process::Command::new("ffmpeg")
        .args([
            "-v",
            "error",
            "-f",
            "lavfi",
            "-i",
            "anullsrc=r=8000:cl=mono",
            "-t",
            "4.75",
        ])
        .arg(&voice)
        .status()
        .await
        .unwrap();
    assert!(silent.success());
    f.rt.full_scan(false).unwrap();
    let mut cut = f.read().cut;
    let video = f.rt.db.get_by_rel_path("take.mov").unwrap().unwrap();
    let voice_id = asset_id_for_rel_path("voice.wav");
    cut.clips[0].asset_id.clone_from(&video.id);
    cut.clips[1].asset_id.clone_from(&voice_id);
    cut.clips[1].asset_rel_path = "voice.wav".into();
    manifest::save_cut_file(&f.path, &cut).unwrap();
    let before = f.text();
    // The video fixture is deliberately undecodable. Indexed lengths should
    // never trigger probes, and solo trims must leave the voice alone.
    let probe = crate::media::ProbeInfo {
        duration_ms: Some(3500),
        ..Default::default()
    };
    f.rt.db
        .update_ready(&video, &probe, None, None, None)
        .unwrap();
    let trim = |edge, solo| Edit::Trim {
        clip: "v".into(),
        edge,
        solo,
        delta: 12.,
    };
    let solo =
        f.rt.edit_assets(&f.ep, &f.target, &trim(Edge::Right, true))
            .await
            .unwrap();
    assert_eq!(solo.len(), 1);
    assert_eq!(solo[0].id, video.id);
    assert!(f
        .rt
        .edit_assets(&f.ep, &f.target, &trim(Edge::Left, false))
        .await
        .unwrap()
        .is_empty());

    let edit = trim(Edge::Right, false);
    let (preview, commit) = tokio::join!(
        f.rt.edit_assets(&f.ep, &f.target, &edit),
        f.rt.edit_assets(&f.ep, &f.target, &edit)
    );
    let durations = preview
        .unwrap()
        .into_iter()
        .map(|asset| (asset.id, asset.duration_ms.unwrap()))
        .collect();
    let clips = preview_clip_drag(cut.clips, durations, edit.clone()).unwrap();
    assert_eq!((clips[0].duration_sec, clips[1].duration_sec), (3.25, 4.5));
    assert!(!f.read().can_undo);
    assert_eq!(f.text(), before);
    assert!(f
        .rt
        .db
        .get_asset(&voice_id)
        .unwrap()
        .unwrap()
        .duration_ms
        .is_none());
    let saved =
        f.rt.edit_cut(&f.ep, &f.target, &edit, &commit.unwrap(), None)
            .unwrap();
    assert_eq!(json!(saved.cut.clips), json!(clips));
    assert!(!f.step(Undo).unwrap().can_undo);
    assert_eq!(f.text(), before);

    // A replacement cannot inherit the cached duration of the old file.
    fs::write(&voice, b"changed").unwrap();
    assert!(f.rt.edit_assets(&f.ep, &f.target, &edit).await.is_err());
}

#[test]
fn shared_snapshots_are_stable_across_reads_rejections_and_no_ops() {
    let f = Fixture::new();
    let read = |expect| f.rt.read_cut_shared(&f.ep, &f.target, expect).unwrap();
    let first = read(None);
    let canonical = serde_json::to_vec(&*first.cut).unwrap();
    assert_eq!(first.revision, blake3::hash(&canonical).to_hex().as_str());
    assert!(Arc::ptr_eq(&first.cut, &read(Some(&first.revision)).cut));
    let change = |edit| {
        f.rt.edit_cut_shared(&f.ep, &f.target, &edit, &[], Some(&first.revision))
    };
    let unchanged = change(move_pair(0.)).unwrap();
    assert!(!unchanged.changed);
    assert!(Arc::ptr_eq(&first.cut, &unchanged.cut));
    // Validation rejects a fade after it has changed the edit candidate.
    assert!(change(fade("v", 3., 1.)).is_err());
    assert!(f
        .rt
        .change_cut_shared(&f.ep, &f.target, None, |cut| {
            cut.version = 2;
            Ok(())
        })
        .is_err());
    assert!(Arc::ptr_eq(&first.cut, &read(None).cut));
    assert_eq!(f.text(), BEFORE);
    let next = change(move_pair(1.)).unwrap();
    assert!(next.changed && next.can_undo);
    assert!(!Arc::ptr_eq(&first.cut, &next.cut));
    assert_eq!(first.cut.clips[0].start_sec, 0.);
    assert!(Arc::ptr_eq(&next.cut, &read(None).cut));
    assert!(change(move_pair(2.))
        .unwrap_err()
        .contains("revision conflict"));
    let mut history = f.rt.edit_lock().unwrap();
    assert!(history
        .step_shared(&f.rt.root, &f.path, Undo, Some(&first.revision))
        .is_err());
    let restored = history
        .step_shared(&f.rt.root, &f.path, Undo, Some(&next.revision))
        .unwrap();
    assert!(restored.changed && restored.can_redo);
    assert_eq!(restored.revision, first.revision);
    assert_eq!(f.text(), BEFORE);
}

#[test]
fn same_size_and_timestamp_do_not_hide_external_edits_or_a_write_race() {
    let f = Fixture::new();
    f.edit(move_pair(1.));
    let before = f.text();
    let modified = fs::metadata(&f.path).unwrap().modified().unwrap();
    let replace = |to| {
        let text = before.replace("startSec: 1.0", to);
        assert_eq!(text.len(), before.len());
        assert_ne!(text, before);
        fs::write(&f.path, &text).unwrap();
        fs::File::options()
            .write(true)
            .open(&f.path)
            .unwrap()
            .set_modified(modified)
            .unwrap();
        assert_eq!(fs::metadata(&f.path).unwrap().modified().unwrap(), modified);
        text
    };
    replace("startSec: 2.0");
    let state = f.read();
    assert!(!state.can_undo && !state.can_redo);
    assert_eq!(state.cut.clips[0].start_sec, 2.);
    let mut history = f.rt.edit_lock().unwrap();
    let result = history.edit_shared(&f.path, None, |candidate| {
        replace("startSec: 3.0");
        edit::apply(candidate, &move_pair(4.), &[])
    });
    assert!(result.unwrap_err().contains("revision conflict"));
    let external = history.read_shared(&f.path).unwrap();
    assert_eq!(external.cut.clips[0].start_sec, 3.);
    assert!(!external.can_undo);
}

#[test]
fn long_episode_scans_reuse_recent_edits_and_eviction_keeps_only_valid_history() {
    let f = Fixture::new();
    let mut ep = f.ep.clone();
    for i in 2..=MAX_RESIDENT_CUTS + 4 {
        let name = format!("act-{i:02}");
        fs::create_dir(f.path.parent().unwrap().with_file_name(&name)).unwrap();
        ep.acts.push(name);
    }
    let saved =
        f.rt.edit_cut_shared(&ep, &f.target, &move_pair(1.), &[], None)
            .unwrap();
    let mut history = f.rt.edit_lock().unwrap();
    for text in ["first", "second"] {
        fs::write(
            f.rt.root.join("take.srt"),
            format!("1\n00:00:00,500 --> 00:00:01,000\n{text}"),
        )
        .unwrap();
        let result = history
            .read_target(&f.rt.root, &ep, &Target::Episode)
            .unwrap();
        assert_eq!(result.cut.subtitles.as_ref().unwrap().cues[0].text, text);
        assert_eq!(result.cut.clips[0].start_sec, 1.);
        assert!(!result.can_undo && !result.can_redo);
        assert!(Arc::ptr_eq(
            &saved.cut,
            &history.read_shared(&f.path).unwrap().cut
        ));
    }
    let evict = |history: &mut CutHistory| {
        for name in ep.acts.iter().skip(1) {
            history
                .read_target(&f.rt.root, &ep, &Target::Act(name.clone()))
                .unwrap();
        }
        assert_eq!(history.recent.len(), MAX_RESIDENT_CUTS);
        assert_eq!(history.inactive.len(), 1);
        assert!(history.inactive.contains_key(&f.path));
    };
    evict(&mut history);
    let restored = history
        .step_shared(&f.rt.root, &f.path, Undo, None)
        .unwrap();
    assert!(restored.can_redo);
    assert_eq!(f.text(), BEFORE);
    evict(&mut history);
    fs::write(&f.path, format!("{BEFORE}# External change\n")).unwrap();
    assert!(!history.read_shared(&f.path).unwrap().can_redo);
    assert!(history.inactive.is_empty());
}

#[test]
fn localized_history_keeps_small_splices_and_full_rewrites_restore_exact_utf8() {
    let f = Fixture::new();
    let mut cut = f.read().cut;
    let clip = cut.clips[0].clone();
    cut.clips = (0..MAX_RESTORED_CLIPS + 8)
        .map(|i| {
            let mut c = clip.clone();
            c.id = format!("猫-{i}");
            c.link_id = None;
            c.start_sec = (i * 3) as f64;
            c
        })
        .collect();
    Arc::make_mut(&mut cut.extra).insert("title".into(), json!("夜景🐈"));
    manifest::save_cut_file(&f.path, &cut).unwrap();
    let original = f.text();
    let mut history = f.rt.edit_lock().unwrap();
    history
        .edit_shared(&f.path, None, |cut| {
            Arc::make_mut(&mut cut.extra).insert("title".into(), json!("夜景🐉"));
            Ok(())
        })
        .unwrap();
    let named = f.text();
    history
        .edit_shared(&f.path, None, |cut| {
            cut.clips[15].fade_in_sec = 0.5;
            Ok(())
        })
        .unwrap();
    let faded = f.text();
    let steps = &history.recent.back().unwrap().history.undo;
    assert!(steps[0].yaml.insert.len() < 8);
    assert!(steps[1].yaml.insert.len() < 64);
    assert_eq!(steps[1].clips.as_ref().unwrap().insert.len(), 1);
    history
        .edit_shared(&f.path, None, |cut| {
            cut.clips.clear();
            Ok(())
        })
        .unwrap();
    assert!(history
        .recent
        .back()
        .unwrap()
        .history
        .undo
        .back()
        .unwrap()
        .clips
        .is_none());
    let cleared = f.text();
    for (direction, texts) in [
        (Undo, [&faded, &named, &original]),
        (Redo, [&named, &faded, &cleared]),
    ] {
        for expected in texts {
            let state = history
                .step_shared(&f.rt.root, &f.path, direction, None)
                .unwrap();
            assert_eq!(&f.text(), expected);
            assert_eq!(
                state.revision,
                project::revision(&manifest::read_cut_file(&f.path).unwrap())
            );
        }
    }
}

#[test]
#[ignore = "measure in release mode on a disposable project"]
fn compare_resident_fade_writers() {
    use crate::subtitles::{SubtitleCue, SubtitleTrack};
    use std::time::Instant;
    let f = Fixture::new();
    let mut cut = f.read().cut;
    let templates = std::mem::take(&mut cut.clips);
    for pair in 0..2000 {
        for base in &templates {
            let mut clip = base.clone();
            clip.id = format!("{}-{pair}", base.id);
            clip.link_id = Some(format!("pair-{pair}"));
            clip.start_sec = 3. * pair as f64;
            clip.composition = Default::default();
            cut.clips.push(clip);
        }
    }
    let mut track = SubtitleTrack::default();
    for i in 0..1000 {
        track.cues.push(SubtitleCue {
            id: format!("cue-{i}"),
            start_sec: 3. * i as f64,
            end_sec: 3. * i as f64 + 1.,
            text: format!("Caption {i}"),
            ..Default::default()
        });
    }
    cut.subtitles = Some(Arc::new(track));
    manifest::save_cut_file(&f.path, &cut).unwrap();
    let apply = |duration| {
        f.rt.edit_cut_shared(&f.ep, &f.target, &fade("v-1000", duration, 0.25), &[], None)
            .unwrap()
    };
    let mut previous = apply(0.25);
    let mut times = [Vec::new(), Vec::new()];
    // Alternate two edits with each writer so both serialize identical states.
    for i in 0..80 {
        let full = i % 4 < 2;
        {
            let mut history = f.rt.edit_lock().unwrap();
            let yaml = &mut history.recent.back_mut().unwrap().yaml;
            assert!(yaml.indexed());
            if full {
                *yaml = manifest::CutYaml::external(std::mem::take(&mut yaml.text));
            }
        }
        let start = Instant::now();
        let next = apply(if i % 2 == 0 { 0.5 } else { 0.25 });
        times[full as usize].push(start.elapsed());
        assert!(next.changed && next.cut.shares_metadata(&previous.cut));
        assert_eq!(
            next.cut
                .clips
                .iter()
                .zip(&previous.cut.clips)
                .filter(|(a, b)| !a.shares_data(b))
                .count(),
            1
        );
        previous = next;
    }
    assert_eq!(f.text(), manifest::cut_text(&previous.cut).unwrap());
    for (writer, mut samples) in ["incremental", "full"].into_iter().zip(times) {
        samples.sort();
        eprintln!(
            "{writer}: n={} median={:?} p95={:?} bytes={}",
            samples.len(),
            samples[samples.len() / 2],
            samples[samples.len() * 95 / 100 - 1],
            f.text().len()
        );
    }
}

#[test]
fn resident_clip_edits_share_untouched_data_and_retain_the_exact_revision_on_disk() {
    let f = Fixture::new();
    let mut previous = f.rt.read_cut_shared(&f.ep, &f.target, None).unwrap();
    let mut documents = vec![f.text()];
    for op in [
        move_pair(3.),
        fade("v", 0.125, 0.375),
        fade("a", 0.5, 0.),
        move_pair(1.),
    ] {
        let next =
            f.rt.edit_cut_shared(&f.ep, &f.target, &op, &[], Some(&previous.revision))
                .unwrap();
        assert!(next.changed);
        assert!(previous.cut.shares_metadata(&next.cut));
        if let Edit::Fade { ref clip, .. } = op {
            for (a, b) in previous.cut.clips.iter().zip(&next.cut.clips) {
                assert_eq!(a.shares_data(b), a.id != *clip);
            }
        }
        let raw = f.text();
        assert_eq!(raw, manifest::cut_text(&next.cut).unwrap());
        assert_eq!(
            next.revision,
            project::revision(&manifest::parse_cut(&f.path, &raw).unwrap())
        );
        documents.push(raw);
        previous = next;
    }
    assert!(f
        .rt
        .edit_cut_shared(&f.ep, &f.target, &move_pair(f64::MAX), &[], None)
        .is_err());
    assert_eq!(f.text(), *documents.last().unwrap());
    for expected in documents.iter().rev().skip(1) {
        f.step(Undo).unwrap();
        assert_eq!(f.text(), *expected);
    }
    for expected in documents.iter().skip(1) {
        f.step(Redo).unwrap();
        assert_eq!(f.text(), *expected);
    }
    let changed = format!("{}# External note\n", f.text());
    fs::write(&f.path, &changed).unwrap();
    f.edit(fade("v", 0., 0.));
    assert!(!f.step(Undo).unwrap().can_undo);
    assert_eq!(f.text(), changed);
}
