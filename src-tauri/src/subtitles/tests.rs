use super::*;
use crate::{
    edit,
    models::EpisodeInfo,
    sequence::{self, Target},
};
use serde_json::json;
use std::fs;

#[test]
fn desktop_catalog_uses_the_yaml_default_and_all_presets_validate() {
    let catalog = subtitle_catalog();
    assert_eq!(catalog.default_style, SubtitleStyle::default());
    assert_eq!(catalog.presets[0].style, catalog.default_style);
    let raw = json!(catalog);
    assert_eq!(raw["defaultStyle"]["preset"], "cinematic");
    assert_eq!(raw["fadeSec"], 0.2);
    assert_eq!(raw["highlightEpsilon"], 1e-9);
    for (preset, (name, key, animation)) in catalog.presets.iter().zip([
        ("Cinematic", "cinematic", "none"),
        ("Retro Yellow", "retro", "none"),
        ("Anime", "anime", "fade"),
        ("TikTok", "tiktok", "highlight"),
    ]) {
        assert_eq!(preset.name, name);
        assert_eq!(preset.style.preset, key);
        assert_eq!(preset.style.animation, animation);
        preset.style.validate().unwrap();
    }
}

#[test]
fn highlight_preview_uses_export_words_and_utf16_ranges() {
    let text = " 你👩‍🏫好 ";
    let track: SubtitleTrack = serde_json::from_value(json!({
        "style":{"animation":"highlight"},
        "cues":[
            {"id":"a","startSec":0.1,"endSec":0.4,"text":text},
            {"id":"b","startSec":1,"endSec":2,"text":text},
            {"id":"c","startSec":2,"endSec":3,"text":"skip","style":{"animation":"none"}},
        ]
    }))
    .unwrap();
    let saved = json!(track);
    let ranges = track_highlights(&track);
    assert_eq!(ranges.len(), 1);
    assert_eq!(ranges[text], [(1, 2), (2, 7), (7, 8)]);
    assert_eq!(
        subtitle_highlights("One  two\r\nthree"),
        [(0, 3), (5, 8), (10, 15)]
    );
    assert_eq!(subtitle_highlights("か\u{3099}あ"), [(0, 2), (2, 3)]);
    assert_eq!(subtitle_highlights("你好👋🏾"), [(0, 1), (1, 2), (2, 6)]);
    assert!(subtitle_highlights("  ").is_empty());
    let cue = &track.cues[0];
    let words = word_starts(text);
    assert_eq!(words.len(), ranges[text].len());
    assert_eq!(highlight_index(cue, 0.29999, words.len()), 1);
    assert_eq!(highlight_index(cue, 0.3, words.len()), 2);
    assert!((fade_edge(cue) - 0.15).abs() < 1e-9);
    assert_eq!(saved, json!(track));
}

fn cut(clips: &[(&str, &str, &str, f64, f64, f64)]) -> CutTimeline {
    let clips: Vec<_> = clips
        .iter()
        .map(|&(id, track, path, start, offset, len)| {
            json!({"id":id, "track":track, "assetId":path, "assetRelPath":path,
            "startSec":start,"inSec":offset,"durationSec":len})
        })
        .collect();
    serde_json::from_value(json!({"clips":clips})).unwrap()
}

#[test]
fn derive_only_visible_v1_fragments_including_repeated_sources_and_overlaps() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let source = "\u{feff}1\r\n00:00:00,100 --> 00:00:08.0\r\nfirst\r\nnext\r\n \r\n2\r\n00:00:02,50 --> 00:00:03,000\r\nsecond";
    fs::write(root.join("take.srt"), source).unwrap();
    fs::write(
        root.join("overlay.srt"),
        "1\n0:00:00,00 --> 00:00:01,000\ntop",
    )
    .unwrap();
    let mut timeline = cut(&[
        ("cover", "v1", "overlay.mov", 3., 0., 1.),
        ("one", "v1", "take.mov", 2., 2., 4.),
        ("repeat", "v1", "take.mov", 7., 7.5, 2.),
        ("audio", "a1", "take.mov", 0., 0., 10.),
    ]);
    let track = effective(root, &timeline);
    track.validate().unwrap();
    let items: Vec<_> = track
        .cues
        .iter()
        .map(|c| (c.start_sec, c.end_sec, c.text.as_str()))
        .collect();
    assert_eq!(
        items,
        [
            (2., 3., "first\nnext"),
            (2.5, 3., "second"),
            (3., 4., "top"),
            (4., 6., "first\nnext"),
            (7., 7.5, "first\nnext"),
        ]
    );
    assert_eq!(track, effective(root, &timeline));
    assert!(timeline.subtitles.is_none());
    assert_eq!(fs::read_to_string(root.join("take.srt")).unwrap(), source);
    edit::apply(
        &mut timeline,
        &edit::Edit::Split {
            clip: Some("repeat".into()),
            at: 7.25,
        },
        &[],
    )
    .unwrap();
    let split = effective(root, &timeline);
    split.validate().unwrap();
    assert_eq!(split.cues.len(), 6);
    assert_eq!(split.cues[4].end_sec, 7.25);
    assert_eq!(split.cues[5].start_sec, 7.25);
    assert_eq!(split.cues[5].end_sec, 7.5);
}

#[test]
fn assembling_follows_act_order_and_media_boundaries_with_styles_and_hidden_tails() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let ep = EpisodeInfo {
        id: "episode".into(),
        label: "test".into(),
        acts: vec!["first".into(), "第二幕".into()],
        implicit_root: true,
    };
    let mut first = cut(&[
        ("v", "v1", "take.mov", 0., 0., 2.),
        ("a", "a2", "voice.wav", 0., 0., 4.),
    ]);
    let track: SubtitleTrack = serde_json::from_value(json!({
        "style":{"color":"#CCCCCC"}, "cues":[
            {"id":"srt:v:0:0","startSec":0.2,"endSec":1.,"text":"act style"},
            {"id":"two","startSec":2.,"endSec":3.5,"text":"override","style":{"color":"#123456"}},
            {"id":"three","startSec":3.5,"endSec":4.,"text":"hidden"}
        ]
    }))
    .unwrap();
    edit::apply(
        &mut first,
        &edit::Edit::Subtitles {
            subtitles: Box::new(track.clone()),
        },
        &[],
    )
    .unwrap();
    edit::apply(
        &mut first,
        &edit::Edit::Trim {
            clip: "a".into(),
            edge: edit::Edge::Right,
            delta: -1.,
            solo: true,
        },
        &[],
    )
    .unwrap();
    let mut changed = track.clone();
    changed.style.font_size = 60.;
    edit::apply(
        &mut first,
        &edit::Edit::Subtitles {
            subtitles: Box::new(changed.clone()),
        },
        &[],
    )
    .unwrap();
    assert_eq!(first.duration_sec(), 3.);
    assert_eq!(effective(root, &first), changed);
    Target::Act(ep.acts[0].clone())
        .save(root, &ep, &first)
        .unwrap();

    let second = cut(&[("v", "v1", "take.mov", 1., 0.5, 1.)]);
    fs::write(
        root.join("take.srt"),
        "1\n00:00:00,000 --> 00:00:02,000\nsource",
    )
    .unwrap();
    Target::Act(ep.acts[1].clone())
        .save(root, &ep, &second)
        .unwrap();
    let episode = Target::Episode.read(root, &ep).unwrap();
    assert_eq!(episode.duration_sec(), 5.);
    let merged = effective(root, &episode);
    merged.validate().unwrap();
    let cues = merged.cues;
    assert_eq!(cues.len(), 3);
    assert_eq!(cues[0].style.as_ref(), Some(&changed.style));
    assert_eq!(cues[1].style, track.cues[1].style);
    assert_eq!(cues[1].end_sec, 3.);
    assert_eq!((cues[2].start_sec, cues[2].end_sec), (4., 5.));
    assert_eq!(cues[2].text, "source");
    assert_ne!(cues[0].id, cues[2].id);
    assert!(Target::Episode.save(root, &ep, &episode).is_err());
    sequence::save_order(root, &ep, &["第二幕".into(), "first".into()]).unwrap();
    let reversed = Target::Episode.read(root, &ep).unwrap().subtitles.unwrap();
    assert_eq!(reversed.cues[0].id, cues[2].id);
    assert_eq!(reversed.cues[0].start_sec, 1.);
    assert_eq!(reversed.cues[2].end_sec, 5.);
    assert!(Target::Act(ep.acts[1].clone())
        .read(root, &ep)
        .unwrap()
        .subtitles
        .is_none());
    assert_eq!(
        Target::Act(ep.acts[0].clone())
            .read(root, &ep)
            .unwrap()
            .subtitles,
        Some(changed)
    );
}

#[test]
fn reject_invalid_cues_and_styles_without_losing_extension_fields() {
    let raw = json!({
        "style":{"custom":"still here"},
        "custom":true,
        "cues":[{"id":"one","startSec":0,"endSec":1,"text":"你好\r\n☃","custom":42}]
    });
    let valid: SubtitleTrack = serde_json::from_value(raw.clone()).unwrap();
    valid.validate().unwrap();
    let copy: SubtitleTrack =
        serde_yaml::from_str(&serde_yaml::to_string(&valid).unwrap()).unwrap();
    assert_eq!(valid, copy);
    assert_eq!(json!(copy)["cues"][0]["custom"], 42);
    let mut duplicate = valid.clone();
    duplicate.cues.push(duplicate.cues[0].clone());
    assert!(duplicate.validate().is_err());
    let mut nan = valid;
    nan.cues[0].start_sec = f64::NAN;
    assert!(nan.validate().is_err());
    for change in [
        json!({"id":" "}),
        json!({"text":"\t "}),
        json!({"text":"first\n\nsecond"}),
        json!({"text":"x\u{0}y"}),
        json!({"text":"bare\rreturn"}),
        json!({"startSec":-1}),
        json!({"startSec":1}),
        json!({"endSec":0}),
        json!({"style":{"preset":"n/a"}}),
        json!({"style":{"animation":"spin"}}),
        json!({"style":{"color":"#FFFFXX"}}),
        json!({"style":{"fontFamily":"../font.ttf"}}),
        json!({"style":{"fontSize":0}}),
        json!({"style":{"shadowOpacity":1.1}}),
        json!({"style":{"letterSpacing":-20}}),
    ] {
        let mut invalid = raw.clone();
        invalid["cues"][0]
            .as_object_mut()
            .unwrap()
            .extend(change.as_object().unwrap().clone());
        let track: SubtitleTrack = serde_json::from_value(invalid).unwrap();
        assert!(track.validate().is_err(), "{change}");
    }
    assert!(
        parse_srt("bad --> 00:00:03,100\ninvalid\n\n00:00:01,000 --> 00:00:00,500\nnegative")
            .is_empty()
    );
}

#[cfg(unix)]
#[test]
fn symlinked_sidecars_and_directories_are_never_read() {
    use std::os::unix::fs::symlink;
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("project");
    fs::create_dir(&root).unwrap();
    let source = dir.path().join("secret.srt");
    fs::write(&source, "1\n00:00:00,000 --> 00:00:02,000\nhidden").unwrap();
    symlink(&source, root.join("take.srt")).unwrap();
    symlink(dir.path(), root.join("link")).unwrap();
    let timeline = cut(&[
        ("v1", "v1", "take.mov", 0., 0., 1.),
        ("v2", "v1", "link/secret.mov", 1., 0., 1.),
    ]);
    assert!(effective(&root, &timeline).cues.is_empty());
}
