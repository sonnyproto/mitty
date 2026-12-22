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
        Edit::Delete { clip: "v".into() }
    )
    .is_err());
}

#[test]
fn desktop_split_guard_matches_rounded_cli_boundary() {
    for (at, eligible) in [(0.2001, false), (0.2009, true), (8., false)] {
        let mut cut = pair();
        assert_eq!(can_split(&cut, at), eligible);
        assert_eq!(
            apply(&mut cut, &Edit::Split { clip: None, at }, &[]).is_ok(),
            eligible
        );
    }
}
