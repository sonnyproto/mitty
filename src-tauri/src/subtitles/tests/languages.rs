use super::*;
use clap::Parser;
use serde_json::Value;

fn edit(cut: &mut CutTimeline, op: Value) -> Result<(), String> {
    edit::apply(cut, &serde_json::from_value(op).unwrap(), &[])
}

fn cue(text: &str) -> Value {
    json!({"id":"same", "startSec":0.2,"endSec":1., "text":text})
}

fn put(language: &str, text: &str) -> Value {
    json!({"op":"subtitleLanguage", "language":language,"subtitles":{"cues":[cue(text)]}})
}

#[test]
fn language_edits_keep_sidecars_live_and_preserve_other_languages_and_styles() {
    let dir = tempfile::tempdir().unwrap();
    let mut timeline = cut(&[("shot", "v1", "video.mov", 0., 0., 2.)]);
    let sidecar = dir.path().join("video.srt");
    let save = |text| {
        fs::write(
            &sidecar,
            format!("1\n00:00:00,000 --> 00:00:01,000\n{text}"),
        )
        .unwrap()
    };
    save("Hello");
    edit(&mut timeline, put("zh", "你好")).unwrap();
    let saved = timeline.subtitles.as_ref().unwrap();
    assert!(saved.inherit && saved.cues.is_empty());
    assert!(!json!(timeline).to_string().contains("Hello"));
    edit(
        &mut timeline,
        json!({"op":"subtitlePrimaryLanguage","language":"en"}),
    )
    .unwrap();
    save("Updated");
    let track = effective(dir.path(), &timeline);
    assert_eq!(track.language(), "en");
    assert_eq!(track.track("en").unwrap().cues[0].text, "Updated");
    assert_eq!(track.track("zh").unwrap().cues[0].text, "你好");
    assert!(!track.inherit);
    edit(&mut timeline, put("ja", "日本語")).unwrap();
    edit(
        &mut timeline,
        json!({"op":"subtitles","subtitles":{"cues":[cue("Fixed")]}}),
    )
    .unwrap();
    save("Live");
    let track = effective(dir.path(), &timeline);
    assert_eq!(track.language(), "en");
    assert_eq!(track.cues[0].text, "Fixed");
    assert_eq!(track.translations.len(), 2);
    assert!(edit(
        &mut timeline,
        json!({"op":"subtitlePrimaryLanguage","language":"zh"})
    )
    .is_err());
    edit(
        &mut timeline,
        json!({"op":"subtitleLanguage","language":"en","subtitles":null}),
    )
    .unwrap();
    assert_eq!(effective(dir.path(), &timeline).cues[0].text, "Live");
    for code in ["zh", "ja"] {
        edit(
            &mut timeline,
            json!({"op":"subtitleLanguage","language":code,"subtitles":null}),
        )
        .unwrap();
    }
    edit(
        &mut timeline,
        json!({"op":"subtitlePrimaryLanguage","language":"und"}),
    )
    .unwrap();
    assert!(timeline.subtitles.is_none());
    assert_eq!(
        json!(effective(dir.path(), &timeline))
            .as_object()
            .unwrap()
            .len(),
        2
    );
}

#[test]
fn reject_invalid_keys_recursive_tracks_and_cross_language_duration_exemptions() {
    for valid in ["und", "en", "zh-hant-tw", "pt-br", "es-419"] {
        validate_language(valid).unwrap();
    }
    for bad in [
        "",
        "a",
        "123",
        "en-US",
        "xyz..",
        "zh--cn",
        "__proto__",
        "en/../../file",
        "zz-",
    ] {
        assert!(validate_language(bad).is_err());
    }
    for invalid in [
        json!({"language":"zh","cues":[],"translations":{"zh":{"cues":[]}}}),
        json!({"cues":[],"translations":{"zh":{"language":"en","cues":[]}}}),
        json!({"cues":[],"translations":{"en":{"cues":[],"translations":{"ja":{"cues":[]}}}}}),
        json!({"cues":[cue("authored")],"inherit":true}),
        json!({"cues":[],"translations":{"zh":{"inherit":true,"cues":[]}}}),
    ] {
        assert!(serde_json::from_value::<SubtitleTrack>(invalid)
            .unwrap()
            .validate()
            .is_err());
    }
    let mut timeline = cut(&[("shot", "v1", "video.mov", 0., 0., 1.)]);
    edit(&mut timeline, put("zh", "甲")).unwrap();
    timeline.clips[0].duration_sec = 0.6;
    let before = timeline.clone();
    assert!(edit(&mut timeline, put("en", "same id")).is_err());
    assert_eq!(timeline, before);
    let mut zh = put("zh", "乙");
    zh["subtitles"]["style"] = json!({"animation":"highlight"});
    edit(&mut timeline, zh).unwrap();
    let track = timeline.subtitles.as_ref().unwrap();
    assert_eq!(track_highlights(track)["乙"], [(0, 1)]);
    let yaml = manifest::cut_text(&timeline).unwrap();
    let parsed = manifest::parse_cut(Path::new("cut.yaml"), &yaml).unwrap();
    assert_eq!(parsed, timeline);
}

#[test]
fn multilingual_cli_and_desktop_require_explicit_deletion() {
    let parse = |args: &[&str]| {
        crate::cli::Cli::try_parse_from(["mitty", "cut"].into_iter().chain(args.iter().copied()))
    };
    let raw = json!({"cues":[cue("test")]}).to_string();
    parse(&["subtitle-language", "en", &raw]).unwrap();
    parse(&["subtitle-language", "en", "--remove"]).unwrap();
    assert!(parse(&["subtitle-language", "en"]).is_err());
    assert!(parse(&["subtitle-language", "en", "--remove", &raw]).is_err());
    parse(&["subtitle-primary-language", "pt-br"]).unwrap();
    assert!(
        serde_json::from_value::<edit::Edit>(json!({"op":"subtitleLanguage","language":"en"}))
            .is_err()
    );
    let op: edit::Edit = serde_json::from_value(put("en", "hello")).unwrap();
    assert_eq!(json!(op)["op"], "subtitleLanguage");
}

#[test]
fn independent_voice_sidecars_follow_visible_fragments_and_source_in_points() {
    let dir = tempfile::tempdir().unwrap();
    let mut timeline = cut(&[
        ("v", "v1", "take.mov", 4., 0., 1.),
        ("a", "a1", "take.mov", 4., 0., 1.),
        ("cover", "a2", "gap.wav", 2., 0., 1.),
        ("voice", "a2", "voice.wav", 1., 1., 4.),
    ]);
    timeline.clips[0].link_id = Some("picture".into());
    timeline.clips[1].link_id = Some("picture".into());
    fs::write(
        dir.path().join("take.srt"),
        "1\n00:00:00,000 --> 00:00:02,000\npicture",
    )
    .unwrap();
    fs::write(
        dir.path().join("voice.srt"),
        "1\n00:00:01,200 --> 00:00:04,750\nvoice",
    )
    .unwrap();
    let derived = effective(dir.path(), &timeline);
    assert_eq!(
        derived
            .cues
            .iter()
            .map(|c| (c.text.as_str(), c.start_sec, c.end_sec))
            .collect::<Vec<_>>(),
        [("voice", 1.2, 2.), ("voice", 3., 4.75), ("picture", 4., 5.)]
    );
    assert_eq!(
        *effective_with_playback(dir.path(), &timeline, Some(&timeline.playback_plan())),
        derived
    );
    edit(&mut timeline, put("ja", "翻訳")).unwrap();
    assert_eq!(effective(dir.path(), &timeline).cues, derived.cues);
    timeline.clips[3].link_id = Some("picture".into());
    assert_eq!(effective(dir.path(), &timeline).cues.len(), 1);
}
