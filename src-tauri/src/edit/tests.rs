use super::*;
use serde_json::json;

fn pair() -> CutTimeline {
    serde_json::from_value(json!({"clips": [
        {"id":"v","track":"v1","linkId":"pair","assetId":"shot","assetRelPath":"shot.mp4",
         "startSec":0.,"inSec":0.25,"durationSec":3.,"fadeInSec":1.5,"fadeOutSec":0.5},
        {"id":"a","track":"a1","linkId":"pair","assetId":"shot","assetRelPath":"shot.mp4",
         "startSec":0.5,"inSec":0.5,"durationSec":3.,"fadeInSec":0.25,"fadeOutSec":2.5}
    ]}))
    .unwrap()
}

#[test]
fn previews_match_commit_for_linked_and_solo_drags() {
    for request in [
        json!({"op":"move","clip":"v","to":1.2345}),
        json!({"op":"trim","clip":"v","edge":"left","delta":2.}),
        json!({"op":"trim","clip":"a","edge":"right","delta":-2.}),
        json!({"op":"trim","clip":"a","edge":"left","delta":-2.,"solo":true}),
    ] {
        let edit: Edit = serde_json::from_value(request).unwrap();
        let mut cut = pair();
        let preview =
            preview_clip_drag(cut.clips.clone(), Default::default(), edit.clone()).unwrap();
        apply(&mut cut, &edit, &[]).unwrap();
        assert_eq!(json!(preview), json!(cut.clips));
    }
}

#[test]
fn previews_use_source_duration_and_reject_other_edits() {
    let cut = pair();
    let trim = Edit::Trim {
        clip: "v".into(),
        edge: Edge::Right,
        delta: 8.,
        solo: false,
    };
    let clips = preview_clip_drag(cut.clips.clone(), [("shot".into(), 4200)].into(), trim).unwrap();
    assert_eq!((clips[0].duration_sec, clips[1].duration_sec), (3.95, 3.7));
    assert!(preview_clip_drag(
        cut.clips,
        Default::default(),
        Edit::Delete {
            clip: "v".into(),
            also: vec![]
        }
    )
    .is_err());
}

#[test]
fn desktop_split_guard_matches_rounded_cli_boundary() {
    for (at, eligible) in [(0.200_000_4, false), (0.2001, true), (8., false)] {
        let mut cut = pair();
        assert_eq!(can_split(&cut, at), eligible);
        assert_eq!(
            apply(&mut cut, &Edit::Split { clip: None, at }, &[]).is_ok(),
            eligible
        );
    }
}

#[test]
fn a_shot_split_lands_on_the_frame_and_leaves_the_rest_alone() {
    // Frame 173 of 24 fps film starts between 7.208 and 7.209.
    let cut_at = 7.208_334;
    let mut cut: CutTimeline = serde_json::from_value(json!({"version":1,"clips":[
        {"id":"v","track":"v1","linkId":"l","assetId":"shot","assetRelPath":"shot.mp4","startSec":15.042,"inSec":0.25,"durationSec":14.5},
        {"id":"a","track":"a1","linkId":"l","assetId":"shot","assetRelPath":"shot.mp4","startSec":15.042,"inSec":0.25,"durationSec":14.5},
        {"id":"other","track":"v1","assetId":"shot","assetRelPath":"shot.mp4","startSec":40.0,"inSec":0.0,"durationSec":14.0},
    ]}))
    .unwrap();
    let at = 15.042 + cut_at - 0.25;
    let split = Edit::Split {
        clip: Some("v".into()),
        at,
    };
    apply(&mut cut, &split, &[]).unwrap();
    assert_eq!(cut.clips.len(), 5);
    for track in ["v1", "a1"] {
        let pieces: Vec<_> = cut
            .clips
            .iter()
            .filter(|c| c.track == track && c.id != "other")
            .collect();
        assert_eq!(pieces[1].in_sec, cut_at);
        assert_eq!(pieces[0].duration_sec, 6.958_334);
        assert_eq!(pieces[1].start_sec, 22.000_334);
        assert_eq!(pieces[1].duration_sec, 7.541_666);
    }
    assert_eq!(cut.clips[4].duration_sec, 14.);
}

#[test]
fn append_can_take_one_shot_of_a_source() {
    let asset = |kind: &str| -> Asset {
        serde_json::from_value(json!({"id":"shot","relPath":"shot.mp4","name":"shot","mediaKind":kind,"status":"ready",
            "durationMs":14792,"sizeBytes":1,"mtimeMs":1,"canvasX":0.0,"canvasY":0.0,"picked":false,"note":"","tags":{}}))
        .unwrap()
    };
    let add = |assets: &[Asset], part: serde_json::Value| {
        let mut request = json!({"op":"append","asset":"shot","at":2.0});
        request
            .as_object_mut()
            .unwrap()
            .extend(part.as_object().unwrap().clone());
        let mut cut = CutTimeline::default();
        apply(&mut cut, &serde_json::from_value(request).unwrap(), assets).map(|()| cut)
    };
    let video = [asset("video")];
    let cut = add(&video, json!({"inSec":7.208_334,"durationSec":2.083_333})).unwrap();
    assert_eq!(cut.clips.len(), 2);
    for clip in &cut.clips {
        assert_eq!(
            (clip.start_sec, clip.in_sec, clip.duration_sec),
            (2., 7.208_334, 2.083_333)
        );
    }
    let rest = add(&video, json!({"inSec":11.791_667})).unwrap();
    assert_eq!(rest.clips[0].duration_sec, 3.000_333);
    let whole = add(&video, json!({})).unwrap();
    assert_eq!(
        (whole.clips[0].in_sec, whole.clips[0].duration_sec),
        (0., 14.792)
    );
    for part in [
        json!({"inSec":-1.0}),
        json!({"inSec":14.7}),
        json!({"inSec":10.0,"durationSec":5.0}),
        json!({"durationSec":0.1}),
        json!({"durationSec":f64::MAX}),
    ] {
        assert!(add(&video, part.clone()).is_err(), "{part}");
    }
}

/// Two linked pairs that touch at four seconds, and a voice.
fn row() -> CutTimeline {
    serde_json::from_value(json!({"version":1,"clips":[
        {"id":"v1","track":"v1","linkId":"one","assetId":"shot","assetRelPath":"shot.mp4","startSec":0.0,"inSec":1.0,"durationSec":4.0},
        {"id":"a1","track":"a1","linkId":"one","assetId":"shot","assetRelPath":"shot.mp4","startSec":0.0,"inSec":1.0,"durationSec":4.0,"fadeOutSec":1.0},
        {"id":"v2","track":"v1","linkId":"two","assetId":"shot","assetRelPath":"shot.mp4","startSec":4.0,"inSec":2.0,"durationSec":3.0},
        {"id":"a2","track":"a1","linkId":"two","assetId":"shot","assetRelPath":"shot.mp4","startSec":4.0,"inSec":2.0,"durationSec":3.0},
        {"id":"voice","track":"a2","assetId":"line","assetRelPath":"line.wav","startSec":1.0,"inSec":0.0,"durationSec":2.0},
    ]}))
    .unwrap()
}

fn edited(cut: &CutTimeline, edit: serde_json::Value) -> Result<CutTimeline, String> {
    let mut cut = cut.clone();
    apply(&mut cut, &serde_json::from_value(edit).unwrap(), &[])?;
    Ok(cut)
}

fn at(cut: &CutTimeline, id: &str) -> (f64, f64, f64) {
    let c = cut.clips.iter().find(|c| c.id == id).unwrap();
    (c.start_sec, c.in_sec, c.duration_sec)
}

#[test]
fn moved_clips_never_overlap_and_can_travel_together() {
    let cut = row();
    let next = edited(&cut, json!({"op":"move","clip":"v2","to":3.6})).unwrap();
    assert_eq!((at(&next, "v2").0, at(&next, "a2").0), (4., 4.));
    let next = edited(&cut, json!({"op":"move","clip":"a1","to":6.0})).unwrap();
    assert_eq!((at(&next, "v1").0, at(&next, "a1").0), (7., 7.));
    assert_eq!(at(&next, "v2").0, 4., "the others stay where they are");
    // A voice shares no track with the pairs.
    let next = edited(&cut, json!({"op":"move","clip":"voice","to":4.5})).unwrap();
    assert_eq!(at(&next, "voice").0, 4.5);

    let all = json!({"op":"move","clip":"v2","to":9.5,"also":["voice","v1"]});
    let next = edited(&cut, all).unwrap();
    let starts = ["v1", "a1", "v2", "a2", "voice"].map(|id| at(&next, id).0);
    assert_eq!(starts, [5.5, 5.5, 9.5, 9.5, 6.5]);
    // Together they stop at zero without closing up.
    let next = edited(
        &next,
        json!({"op":"move","clip":"voice","to":0.0,"also":["v1","v2"]}),
    )
    .unwrap();
    let starts = ["v1", "v2", "voice"].map(|id| at(&next, id).0);
    assert_eq!(starts, [0., 4., 1.]);
    assert!(edited(
        &cut,
        json!({"op":"move","clip":"v1","to":1.0,"also":["gone"]})
    )
    .is_err());
}

#[test]
fn one_delete_can_remove_several_clips() {
    let next = edited(&row(), json!({"op":"delete","clip":"v1","also":["voice"]})).unwrap();
    let ids: Vec<_> = next.clips.iter().map(|c| c.id.as_str()).collect();
    assert_eq!(ids, ["v2", "a2"]);
}

#[test]
fn an_edge_stops_at_its_neighbour_and_a_j_cut_trims_it() {
    let cut = row();
    let trim = |cut: &CutTimeline, clip: &str, edge: &str, delta: f64, solo: bool| {
        edited(
            cut,
            json!({"op":"trim","clip":clip,"edge":edge,"delta":delta,"solo":solo}),
        )
        .unwrap()
    };
    assert_eq!(trim(&cut, "v2", "left", -1., false).clips, cut.clips);
    assert_eq!(trim(&cut, "v1", "right", 2., false).clips, cut.clips);
    // A linked pair stops as one when only its sound has a neighbour.
    let mut alone = cut.clone();
    alone.clips.retain(|c| c.id != "v1");
    assert_eq!(
        at(&trim(&alone, "v2", "left", -1., false), "v2"),
        (4., 2., 3.)
    );

    let next = trim(&cut, "a2", "left", -1.5, true);
    assert_eq!(at(&next, "a2"), (2.5, 0.5, 4.5));
    assert_eq!(at(&next, "a1"), (0., 1., 2.5), "the sound before gives way");
    assert_eq!(at(&next, "v1"), at(&cut, "v1"));
    assert_eq!(at(&next, "v2"), at(&cut, "v2"));
    let next = trim(&cut, "a1", "right", 100., true);
    assert_eq!(at(&next, "a1"), (0., 1., 6.8));
    assert_eq!(at(&next, "a2"), (6.8, 4.8, 0.2));
    // Pulling the edge back leaves a gap. The neighbour does not follow.
    let next = trim(&next, "a1", "right", -2., true);
    assert_eq!(at(&next, "a2"), (6.8, 4.8, 0.2));
}

#[test]
fn a_dropped_source_lands_beside_the_clips_already_there() {
    let shot: Asset = serde_json::from_value(json!({"id":"shot","relPath":"shot.mp4","name":"shot","mediaKind":"video","status":"ready",
        "durationMs":2000,"sizeBytes":1,"mtimeMs":1,"canvasX":0.0,"canvasY":0.0,"picked":false,"note":"","tags":{}}))
    .unwrap();
    let mut cut = row();
    let drop: Edit =
        serde_json::from_value(json!({"op":"append","asset":"shot","at":3.0})).unwrap();
    apply(&mut cut, &drop, std::slice::from_ref(&shot)).unwrap();
    assert_eq!(cut.clips[5].start_sec, 7.);
    // A sound that outlasts its picture holds the next pair back.
    let mut cut = row();
    cut.clips[3].duration_sec = 3.5;
    let append: Edit = serde_json::from_value(json!({"op":"append","asset":"shot"})).unwrap();
    apply(&mut cut, &append, &[shot]).unwrap();
    assert_eq!((cut.clips[5].start_sec, cut.clips[6].start_sec), (7.5, 7.5));
}

#[test]
fn an_older_overlap_stays_until_its_clip_moves() {
    let mut cut = row();
    for c in &mut cut.clips[2..4] {
        c.start_sec = 3.871;
    }
    let next = edited(
        &cut,
        json!({"op":"fade","clip":"v1","fadeInSec":0.5,"fadeOutSec":0.0}),
    )
    .unwrap();
    assert_eq!(at(&next, "v2").0, 3.871);
    let next = edited(&cut, json!({"op":"move","clip":"v2","to":3.9})).unwrap();
    assert_eq!((at(&next, "v2").0, at(&next, "a2").0), (4., 4.));
}

#[test]
fn volume_follows_the_sound_and_leaves_everything_else_alone() {
    let cut = row();
    let volume = |cut: &CutTimeline, id: &str| {
        let c = cut.clips.iter().find(|c| c.id == id).unwrap();
        (c.volume_db, c.muted)
    };
    // A picture stands for its linked sound. Naming both changes one clip.
    let next = edited(
        &cut,
        json!({"op":"volume","clip":"v1","volumeDb":-6.004,"also":["a1","voice"]}),
    )
    .unwrap();
    assert_eq!(volume(&next, "v1"), (0., false));
    assert_eq!(volume(&next, "a1"), (-6., false));
    assert_eq!(volume(&next, "voice"), (-6., false));
    assert_eq!(volume(&next, "a2"), (0., false));
    assert_eq!(at(&next, "a1"), at(&cut, "a1"));
    let curve = next.playback_plan().envelopes["a1"].clone();
    assert_eq!(curve.iter().map(|p| p.0).collect::<Vec<_>>(), [0., 3., 4.]);
    assert!((curve[0].1 - 0.501).abs() < 0.001 && curve[2].1 == 0.);
    // Muting keeps the volume for later.
    let muted = edited(&next, json!({"op":"volume","clip":"voice","muted":true})).unwrap();
    assert_eq!(volume(&muted, "voice"), (-6., true));
    assert_eq!(
        muted.playback_plan().envelopes["voice"],
        [(0., 0.), (2., 0.)]
    );
    let back = edited(&muted, json!({"op":"volume","clip":"voice","muted":false})).unwrap();
    assert_eq!(back, next);
    // Both halves of a split keep the volume, and the pair stays in sync.
    let split = edited(&next, json!({"op":"split","clip":"v1","at":2.0})).unwrap();
    let halves = split.clips.iter().filter(|c| c.id.starts_with("a1"));
    assert_eq!(halves.map(|c| c.volume_db).collect::<Vec<_>>(), [-6., -6.]);
    // Nothing is written at the original level.
    let reset = edited(
        &next,
        json!({"op":"volume","clip":"a1","volumeDb":-0.001,"also":["voice"]}),
    )
    .unwrap();
    assert_eq!(json!(reset), json!(cut));
    assert!(!json!(reset).to_string().contains("volume"));
}

#[test]
fn volume_rejects_pictures_without_sound_and_values_out_of_range() {
    let mut cut = row();
    for db in [12.1, -61., f64::NAN] {
        let edit = Edit::Volume {
            clip: "voice".into(),
            volume_db: Some(db),
            muted: None,
            also: vec![],
        };
        assert!(apply(&mut cut.clone(), &edit, &[]).is_err(), "{db}");
    }
    cut.clips[0].link_id = None;
    let error = edited(&cut, json!({"op":"volume","clip":"v1","volumeDb":-3.0})).unwrap_err();
    assert!(error.contains("no linked sound"), "{error}");
    cut.clips[0].volume_db = -3.;
    assert!(validate(&cut).unwrap_err().contains("only sound clips"));
}
