use super::*;
use crate::sequence::Target;
use serde_json::{json, Value};

struct Clips {
    dir: tempfile::TempDir,
    ep: EpisodeInfo,
}

impl Clips {
    fn new(cuts: &[(&str, Value)]) -> Self {
        let this = Self {
            dir: tempfile::tempdir().unwrap(),
            ep: EpisodeInfo {
                id: "ep-01".into(),
                label: "Episode 01".into(),
                acts: cuts.iter().map(|(name, _)| name.to_string()).collect(),
                implicit_root: true,
            },
        };
        for (name, cut) in cuts {
            this.save(name, cut.clone());
        }
        this
    }

    fn save(&self, name: &str, cut: Value) {
        std::fs::create_dir_all(self.dir.path().join("acts").join(name)).unwrap();
        let cut: CutTimeline = serde_json::from_value(cut).unwrap();
        edit::validate(&cut).unwrap();
        Target::Act(name.into())
            .save(self.dir.path(), &self.ep, &cut)
            .unwrap();
    }

    fn open(&self, name: &str) -> (Arc<CutTimeline>, Program) {
        let rel = source(&self.ep, name);
        let saved = Target::Act(name.into())
            .read(self.dir.path(), &self.ep)
            .unwrap();
        let mut resolver = Resolver::new(self.dir.path(), |path| {
            manifest::read_cut_file(path).map(Arc::new)
        });
        let cut = resolver.open(Some(&rel), saved.into());
        let program = resolver.program(Some(&rel), &cut);
        (cut, program)
    }
}

fn media(track: &str, id: &str, start: f64, inside: f64, duration: f64) -> Value {
    json!({"id":id,"track":track,"assetId":asset_id_for_rel_path(&format!("{id}.mp4")),
        "assetRelPath":format!("{id}.mp4"),"startSec":start,"inSec":inside,"durationSec":duration})
}

fn block(track: &str, name: &str, start: f64, inside: f64, duration: f64, to_end: bool) -> Value {
    let rel = format!("acts/{name}/cut.yaml");
    json!({"id":format!("{track}-{name}"),"track":track,"linkId":format!("link-{name}"),
        "assetId":asset_id_for_rel_path(&rel),"assetRelPath":rel,"startSec":start,
        "inSec":inside,"durationSec":duration,"toEnd":to_end})
}

type Heard = (String, String, f64, f64, f64);

/// What reaches the screen and the mix, independent of ids and sound lanes.
fn plays(program: &Program) -> Vec<Heard> {
    let mut result: Vec<_> = program
        .cut
        .clips
        .iter()
        .map(|clip| {
            (
                if clip.track == "v1" { "video" } else { "sound" }.to_owned(),
                clip.asset_rel_path.clone(),
                rounded(clip.start_sec),
                rounded(clip.in_sec),
                rounded(clip.duration_sec),
            )
        })
        .collect();
    result.sort_by(|a, b| (&a.0, a.2).partial_cmp(&(&b.0, b.2)).unwrap());
    result
}

fn heard(kind: &str, name: &str, start: f64, inside: f64, duration: f64) -> Heard {
    (kind.into(), format!("{name}.mp4"), start, inside, duration)
}

#[test]
fn only_clip_timelines_are_nested_sources() {
    assert_eq!(child_dir("acts/Opening/cut.yaml"), Some("acts/Opening"));
    assert_eq!(
        child_dir("episodes/ep-02/acts/a/cut.yaml"),
        Some("episodes/ep-02/acts/a")
    );
    for rel in [
        "acts/cut.yaml",
        "episodes/ep-01/cut.yaml",
        ".mitty/cut.yaml",
        "acts/a/b/cut.yaml",
        "acts/a/take.mp4",
        "episodes/ep/other/a/cut.yaml",
    ] {
        assert_eq!(child_dir(rel), None, "{rel}");
    }
}

#[test]
fn outline_hides_nested_clips_but_never_a_whole_loop() {
    let names = ["film", "a", "b", "loop-1", "loop-2", "self"].map(String::from);
    let children = [
        ("film", vec!["b", "a"]),
        ("a", vec!["b"]),
        ("loop-1", vec!["loop-2"]),
        ("loop-2", vec!["loop-1"]),
        ("self", vec!["self"]),
    ]
    .into_iter()
    .map(|(name, inner)| (name.into(), inner.into_iter().map(String::from).collect()))
    .collect();
    assert_eq!(top_level(&names, &children), ["film", "loop-1", "self"]);
}

#[test]
fn a_trimmed_block_opens_only_its_window_with_the_source_clock() {
    let clips = Clips::new(&[
        (
            "film",
            json!({"clips":[
            block("v1","scene",2.,1.,3.,false), block("a1","scene",2.,1.,3.,false),
            media("v1","title",0.,0.5,2.)]}),
        ),
        (
            "scene",
            json!({"clips":[
            media("v1","one",0.,4.,2.), media("a1","line",0.,4.,2.),
            media("v1","two",2.5,0.,5.), media("a2","voice",3.,0.,5.)]}),
        ),
    ]);
    let (_, program) = clips.open("film");
    program.check().unwrap();
    assert_eq!(
        plays(&program),
        [
            heard("sound", "line", 2., 5., 1.),
            heard("sound", "voice", 4., 0., 1.),
            heard("video", "title", 0., 0.5, 2.),
            heard("video", "one", 2., 5., 1.),
            // The child's own gap stays a gap.
            heard("video", "two", 3.5, 0., 1.5),
        ]
    );
    assert_eq!(program.playback.duration_sec, 5.);
    assert!(program.playback.voices.is_empty());
}

#[test]
fn a_second_voice_uses_a_free_a2_and_never_mutes_the_outer_one() {
    let scene = json!({"clips":[media("a1","line",0.,0.,4.), media("a2","reply",1.,0.,2.)]});
    let clips = Clips::new(&[
        (
            "quiet",
            json!({"clips":[block("a1","scene",0.,0.,4.,true)]}),
        ),
        (
            "music",
            json!({"clips":[
            block("a1","scene",0.,0.,4.,true), media("a2","song",0.,0.,9.)]}),
        ),
        ("scene", scene),
    ]);
    let (_, quiet) = clips.open("quiet");
    assert_eq!(quiet.cut.sound_tracks(), ["a1", "a2"]);
    let (_, music) = clips.open("music");
    assert_eq!(music.cut.sound_tracks(), ["a1", "a2", "a3"]);
    music.check().unwrap();
    assert_eq!(music.playback.voices["a3"].len(), 1);
    assert_eq!(plays(&music).len(), 3);
    assert_eq!(music.playback.duration_sec, 9.);
}

#[test]
fn an_overlapped_block_covers_the_media_below_it() {
    let clips = Clips::new(&[
        (
            "film",
            json!({"clips":[
            block("v1","scene",1.,0.,2.,false), media("v1","wide",0.,0.,5.)]}),
        ),
        ("scene", json!({"clips":[media("v1","one",0.5,0.,1.)]})),
    ]);
    let (_, program) = clips.open("film");
    assert_eq!(
        plays(&program),
        [
            heard("video", "wide", 0., 0., 1.),
            heard("video", "one", 1.5, 0., 1.),
            heard("video", "wide", 3., 3., 2.),
        ]
    );
}

#[test]
fn outer_and_inner_fades_multiply() {
    let mut inner = media("v1", "one", 0., 0., 4.);
    inner["fadeInSec"] = json!(2.);
    let mut outer = block("v1", "scene", 10., 0., 4., true);
    outer["fadeInSec"] = json!(2.);
    outer["fadeOutSec"] = json!(1.);
    let clips = Clips::new(&[
        ("film", json!({ "clips": [outer] })),
        ("scene", json!({ "clips": [inner] })),
    ]);
    let (_, program) = clips.open("film");
    let clip = &program.cut.clips[0];
    assert_eq!((clip.fade_in_sec, clip.fade_out_sec), (0., 0.));
    assert_eq!(program.gains[&clip.id].len(), 2);
    let curve = &program.playback.envelopes[&clip.id];
    let at = |seconds: f64| curve.iter().find(|p| p.0 == seconds).unwrap().1;
    assert_eq!(
        (at(0.), at(1.), at(2.), at(3.), at(4.)),
        (0., 0.25, 1., 1., 0.)
    );
}

#[test]
fn blocks_follow_their_clip_and_the_rest_makes_room() {
    let mut partner = media("a1", "next", 9., 0., 6.);
    let mut picture = media("v1", "next", 10., 1., 5.);
    partner["id"] = json!("next-sound");
    partner["linkId"] = json!("next");
    picture["linkId"] = json!("next");
    let film = json!({
        "clips":[block("v1","scene",0.,2.,10.,true), block("a1","scene",0.,2.,10.,true),
            picture, partner, media("a2","song",3.,0.,20.)],
        "subtitles":{"cues":[
            {"id":"during","text":"a","startSec":4.,"endSec":5.},
            {"id":"after","text":"b","startSec":11.,"endSec":12.}],
            "translations":{"es":{"cues":[{"id":"after","text":"c","startSec":11.,"endSec":12.}]}}}
    });
    let clips = Clips::new(&[
        ("film", film),
        ("scene", json!({"clips":[media("v1","one",0.,0.,12.)]})),
    ]);
    let starts = |cut: &CutTimeline| {
        cut.clips
            .iter()
            .map(|c| (c.start_sec, c.duration_sec))
            .collect::<Vec<_>>()
    };
    let (same, _) = clips.open("film");
    assert_eq!(
        starts(&same),
        [(0., 10.), (0., 10.), (10., 5.), (9., 6.), (3., 20.)]
    );

    clips.save("scene", json!({"clips":[media("v1","one",0.,0.,14.5)]}));
    let (longer, _) = clips.open("film");
    assert_eq!(
        starts(&longer),
        [(0., 12.5), (0., 12.5), (12.5, 5.), (11.5, 6.), (3., 20.)]
    );
    let cues = &longer.subtitles.as_ref().unwrap().cues;
    assert_eq!((cues[0].start_sec, cues[1].start_sec), (4., 13.5));
    assert_eq!(
        longer.subtitles.as_ref().unwrap().translations["es"].cues[0].start_sec,
        13.5
    );

    clips.save("scene", json!({"clips":[media("v1","one",0.,0.,6.)]}));
    let (shorter, _) = clips.open("film");
    assert_eq!(
        starts(&shorter),
        [(0., 4.), (0., 4.), (4., 5.), (3., 6.), (3., 20.)]
    );

    // An emptied clip keeps its space until it has content again.
    clips.save("scene", json!({"clips":[]}));
    let (empty, program) = clips.open("film");
    assert_eq!(starts(&empty), starts(&same));
    program.check().unwrap();
}

#[test]
fn a_trimmed_block_stays_trimmed() {
    let clips = Clips::new(&[
        (
            "film",
            json!({"clips":[block("v1","scene",0.,0.,3.,false), media("v1","next",3.,0.,1.)]}),
        ),
        ("scene", json!({"clips":[media("v1","one",0.,0.,20.)]})),
    ]);
    let (cut, _) = clips.open("film");
    assert_eq!(
        (cut.clips[0].duration_sec, cut.clips[1].start_sec),
        (3., 3.)
    );
}

#[test]
fn growth_reaches_the_film_through_every_level() {
    let clips = Clips::new(&[
        (
            "film",
            json!({"clips":[block("v1","chapter",0.,0.,2.,true), media("v1","credits",2.,0.,1.)]}),
        ),
        (
            "chapter",
            json!({"clips":[block("v1","scene",0.,0.,2.,true)]}),
        ),
        ("scene", json!({"clips":[media("v1","one",0.,0.,7.)]})),
    ]);
    let (_, program) = clips.open("film");
    assert_eq!(
        plays(&program),
        [
            heard("video", "one", 0., 0., 7.),
            heard("video", "credits", 7., 0., 1.)
        ]
    );
}

#[test]
fn captions_come_from_the_visible_clip_until_s1_is_authored() {
    let clips = Clips::new(&[
        (
            "film",
            json!({"clips":[block("v1","scene",10.,1.,4.,false), block("v1","side",20.,0.,3.,true)]}),
        ),
        (
            "scene",
            json!({"clips":[media("v1","one",0.,0.,9.)],
            "subtitles":{"style":{"fontSize":70.},"cues":[
                {"id":"x","text":"early","startSec":0.,"endSec":2.},
                {"id":"y","text":"hidden","startSec":6.,"endSec":7.}]}}),
        ),
        ("side", json!({"clips":[media("v1","two",0.,0.,3.)]})),
    ]);
    std::fs::write(
        clips.dir.path().join("two.srt"),
        "1\n00:00:01,000 --> 00:00:02,000\nsidecar",
    )
    .unwrap();
    let (_, program) = clips.open("film");
    let track = program.cut.subtitles.as_ref().unwrap();
    track.validate().unwrap();
    let cues: Vec<_> = track
        .cues
        .iter()
        .map(|c| (c.text.as_str(), c.start_sec, c.end_sec))
        .collect();
    assert_eq!(cues, [("early", 10., 11.), ("sidecar", 21., 22.)]);
    assert_eq!(track.cues[0].style.as_ref().unwrap().font_size, 70.);

    clips.save(
        "film",
        json!({"clips":[block("v1","scene",0.,0.,9.,true)],"subtitles":{"cues":[]}}),
    );
    let (_, silent) = clips.open("film");
    assert!(silent.cut.subtitles.as_ref().unwrap().cues.is_empty());
}

#[test]
fn nested_voice_only_groups_project_their_sidecar_once() {
    let clips = Clips::new(&[
        ("voice", json!({"clips":[media("a2","voice",0.,0.,2.)]})),
        (
            "audio",
            json!({"clips":[block("a1","voice",2.,0.,2.,true)]}),
        ),
        (
            "linked",
            json!({"clips":[block("v1","voice",2.,0.,2.,true),block("a1","voice",2.,0.,2.,true)]}),
        ),
    ]);
    std::fs::write(
        clips.dir.path().join("voice.srt"),
        "1\n00:00:00,000 --> 00:00:01,000\nvoice",
    )
    .unwrap();
    for name in ["audio", "linked"] {
        let (_, program) = clips.open(name);
        let captions = program.cut.subtitles.as_ref().unwrap();
        assert_eq!(captions.cues.len(), 1);
        assert_eq!(captions.cues[0].start_sec, 2.);
    }
}

#[test]
fn captions_merge_mixed_primaries_by_language_across_nested_and_episode_cuts() {
    let cue = |text: &str| json!({"id":"same","startSec":0.,"endSec":3.,"text":text});
    let captioned = |language: &str, other: &str, id: &str, primary: &str, translation: &str| {
        json!({"clips":[media("v1",id,0.,0.,2.)], "subtitles":{
            "language":language,"cues":[cue(primary)],
            "translations":{(other):{"style":{"fontSize":61.},"cues":[cue(translation)]}}
        }})
    };
    let a = captioned("en", "zh", "one", "hello", "你好");
    let b = captioned("zh", "en", "two", "世界", "world");
    let check = |track: &SubtitleTrack, duration: f64| {
        track.validate().unwrap();
        assert_eq!(track.language(), "en");
        let en = track.track("en").unwrap();
        let zh = track.track("zh").unwrap();
        assert_eq!(
            en.cues.iter().map(|c| c.text.as_str()).collect::<Vec<_>>(),
            ["hello", "world"]
        );
        assert_eq!(
            zh.cues.iter().map(|c| c.text.as_str()).collect::<Vec<_>>(),
            ["你好", "世界"]
        );
        assert_eq!(en.cues[1].style.as_ref().unwrap().font_size, 61.);
        assert_eq!(zh.cues[0].style.as_ref().unwrap().font_size, 61.);
        for t in [en, zh] {
            assert_eq!(t.cues[0].end_sec, duration);
            assert_eq!(t.cues[1].start_sec, duration);
            assert_eq!(t.cues[1].end_sec, duration * 2.);
        }
    };
    let clips = Clips::new(&[("a", a.clone()), ("b", b.clone())]);
    let episode = Target::Episode.read(clips.dir.path(), &clips.ep).unwrap();
    check(episode.subtitles.as_ref().unwrap(), 2.);
    let mut outer =
        json!({"clips":[block("v1","a",0.,0.5,1.,false),block("v1","b",1.,0.5,1.,false)]});
    let clips = Clips::new(&[("a", a), ("b", b), ("film", outer.clone())]);
    let (_, program) = clips.open("film");
    check(program.cut.subtitles.as_ref().unwrap(), 1.);
    outer["subtitles"] = json!({"inherit":true,"cues":[],"translations":{"zh":{"cues":[]}}});
    clips.save("film", outer.clone());
    let (_, program) = clips.open("film");
    let track = program.cut.subtitles.as_ref().unwrap();
    assert_eq!(track.cues.len(), 2);
    assert!(track.track("zh").unwrap().cues.is_empty());
    outer["subtitles"] = json!({"language":"en","cues":[]});
    clips.save("film", outer);
    let (_, program) = clips.open("film");
    let track = program.cut.subtitles.as_ref().unwrap();
    assert!(track.cues.is_empty());
    assert_eq!(track.track("zh").unwrap().cues.len(), 2);
}

#[test]
fn ungroup_preserves_authored_languages_and_keeps_source_sidecars_live() {
    let clips = Clips::new(&[
        (
            "film",
            json!({"clips":[block("v1","scene",1.,0.,2.,true),block("a1","scene",1.,0.,2.,true)]}),
        ),
        (
            "scene",
            json!({"clips":[media("v1","take",0.,0.,2.)],"subtitles":{
                "inherit":true, "cues":[], "translations":{"zh":{"cues":[{"id":"x","startSec":0.,"endSec":1.,"text":"你好"}]}}
            }}),
        ),
    ]);
    let save = |text| {
        std::fs::write(
            clips.dir.path().join("take.srt"),
            format!("1\n00:00:00,000 --> 00:00:01,000\n{text}"),
        )
        .unwrap()
    };
    save("early");
    let (outer, program) = clips.open("film");
    let inner = clips.open("scene").0;
    let mut cut = (*outer).clone();
    group::ungroup(
        &mut cut,
        "v1-scene",
        &inner,
        program.cut.subtitles.as_deref().unwrap().clone(),
    )
    .unwrap();
    assert!(cut.subtitles.as_ref().unwrap().inherit);
    save("late");
    let captions = subtitles::effective(clips.dir.path(), &cut);
    assert_eq!(captions.cues[0].text, "late");
    assert_eq!(captions.translations["zh"].cues[0].text, "你好");
    assert_eq!(captions.translations["zh"].cues[0].start_sec, 1.);
}

#[test]
fn loops_and_missing_clips_leave_a_gap_and_stop_an_export() {
    let clips = Clips::new(&[
        (
            "a",
            json!({"clips":[block("v1","b",0.,0.,2.,true), media("v1","kept",2.,0.,1.)]}),
        ),
        ("b", json!({"clips":[block("v1","a",0.,0.,2.,true)]})),
        ("c", json!({"clips":[block("v1","gone",0.,0.,2.,true)]})),
    ]);
    let (cut, program) = clips.open("a");
    assert_eq!(cut.clips[1].start_sec, 2.);
    assert_eq!(plays(&program), [heard("video", "kept", 2., 0., 1.)]);
    assert!(program.check().unwrap_err().contains("contain itself"));
    let (_, program) = clips.open("c");
    assert_eq!(program.playback.duration_sec, 2.);
    assert!(program.check().unwrap_err().contains("missing"));
    let root = clips.dir.path();
    let (a, b) = ("acts/a/cut.yaml", "acts/b/cut.yaml");
    assert!(makes_loop(root, a, b).unwrap());
    assert!(makes_loop(root, a, a).unwrap());
    assert!(!makes_loop(root, "acts/c/cut.yaml", a).unwrap());
}

#[test]
fn repeated_nesting_stops_before_it_explodes() {
    let twice = |name: &str| {
        json!({"clips":(0..12).map(|i| {
            let mut item = block("v1", name, f64::from(i), 0., 1., false);
            item["id"] = json!(format!("copy-{i}"));
            item
        }).collect::<Vec<_>>()})
    };
    let shots: Vec<_> = (0..12)
        .map(|i| media("v1", &format!("s{i}"), f64::from(i) / 12., 0., 1. / 12.))
        .collect();
    let clips = Clips::new(&[
        ("e", twice("d")),
        ("d", twice("c")),
        ("c", twice("b")),
        ("b", twice("a")),
        ("a", json!({ "clips": shots })),
    ]);
    // Each level shows one second of the one below, so this stays small.
    clips.open("e").1.check().unwrap();
    let wide = |name: &str, seconds: f64| {
        json!({"clips":(0..12).map(|i| {
            let mut item = block("v1", name, f64::from(i) * seconds, 0., seconds, false);
            item["id"] = json!(format!("copy-{i}"));
            item
        }).collect::<Vec<_>>()})
    };
    clips.save("b", wide("a", 1.));
    clips.save("c", wide("b", 12.));
    clips.save("d", wide("c", 144.));
    clips.save("e", wide("d", 1728.));
    let error = clips.open("e").1.check().unwrap_err();
    assert!(error.contains("too many"), "{error}");
}

#[test]
fn grouping_and_ungrouping_do_not_change_what_plays() {
    let linked = |id: &str, link: &str, item: Value| {
        let mut item = item;
        item["id"] = json!(id);
        item["linkId"] = json!(link);
        item
    };
    let film = json!({"clips":[
        media("v1","open",0.,0.,2.), media("a1","open-sound",0.,0.,2.),
        linked("v-one","one",media("v1","one",2.,1.,3.)), linked("a-one","one",media("a1","one",1.5,0.5,3.5)),
        linked("v-two","two",media("v1","two",5.,0.,2.)), linked("a-two","two",media("a1","two",5.,0.,2.)),
        media("a2","voice",3.,0.,1.), media("v1","close",7.,0.,1.), media("a2","song",6.5,0.,2.)]});
    // Its J-cut would sit on the previous sound, so this selection is refused.
    let clips = Clips::new(&[("film", film.clone()), ("new", json!({"clips":[]}))]);
    let before = plays(&clips.open("film").1);
    let mut cut: CutTimeline = serde_json::from_value(film.clone()).unwrap();
    let ids = ["v-one", "a-two", "voice"].map(String::from);
    let error = group::group(&mut cut, &ids, "acts/new/cut.yaml").unwrap_err();
    assert!(error.contains("between"), "{error}");
    assert_eq!(cut, serde_json::from_value(film.clone()).unwrap());

    let ids = ["open", "open-sound", "v-one", "a-two", "voice"].map(String::from);
    let child = group::group(&mut cut, &ids, "acts/new/cut.yaml").unwrap();
    assert_eq!(child.clips.len(), 7);
    let blocks: Vec<_> = cut
        .clips
        .iter()
        .filter(|c| child_dir(&c.asset_rel_path).is_some())
        .collect();
    assert_eq!(blocks.len(), 2);
    assert!(blocks.iter().all(|c| c.to_end && c.duration_sec == 7.));
    assert!(edit::same_group(blocks[0], blocks[1]));
    clips.save("new", json!(child));
    clips.save("film", json!(cut));
    assert_eq!(plays(&clips.open("film").1), before);

    let id = blocks[0].id.clone();
    let mut opened = cut.clone();
    group::ungroup(&mut opened, &id, &child, Default::default()).unwrap();
    edit::validate(&opened).unwrap();
    clips.save("film", json!(opened));
    assert_eq!(plays(&clips.open("film").1), before);
    assert_eq!(opened.clips.len(), 9);
}

#[test]
fn a_group_beside_a_j_cut_keeps_only_its_own_part_of_each_lane() {
    let film = json!({"clips":[
        media("v1","one",0.,0.,4.), media("a1","one-sound",0.,0.,3.),
        media("v1","two",4.,0.,4.), media("a1","two-sound",3.,0.,5.)]});
    let clips = Clips::new(&[("film", film.clone()), ("new", json!({"clips":[]}))]);
    let before = plays(&clips.open("film").1);
    let mut cut: CutTimeline = serde_json::from_value(film).unwrap();
    let ids = ["two", "two-sound"].map(String::from);
    let child = group::group(&mut cut, &ids, "acts/new/cut.yaml").unwrap();
    let block = |track: &str| {
        cut.clips
            .iter()
            .find(|c| c.track == track && c.to_end)
            .map(|c| (c.start_sec, c.in_sec, c.duration_sec))
            .unwrap()
    };
    assert_eq!(block("v1"), (4., 1., 4.));
    assert_eq!(block("a1"), (3., 0., 5.));
    clips.save("new", json!(child));
    clips.save("film", json!(cut));
    assert_eq!(plays(&clips.open("film").1), before);
}

#[test]
fn ungrouping_refuses_to_lose_a_fade_or_a_sound() {
    let child: CutTimeline = serde_json::from_value(
        json!({"clips":[media("v1","one",0.,0.,4.), media("a2","voice",0.,0.,4.)]}),
    )
    .unwrap();
    let mut faded = block("v1", "new", 0., 0., 4., true);
    faded["fadeInSec"] = json!(1.);
    let mut cut: CutTimeline = serde_json::from_value(json!({ "clips": [faded] })).unwrap();
    let error = group::ungroup(&mut cut, "v1-new", &child, Default::default()).unwrap_err();
    assert!(error.contains("fades"));
    let mut cut: CutTimeline = serde_json::from_value(json!({"clips":[
        block("v1","new",0.,0.,4.,true), block("a1","new",0.,0.,4.,true), media("a2","song",0.,0.,9.)]}))
    .unwrap();
    let error = group::ungroup(&mut cut, "v1-new", &child, Default::default()).unwrap_err();
    assert!(error.contains("A2"));
    assert_eq!(cut.clips.len(), 3);
}

#[test]
fn an_episode_plays_a_nested_clip_once() {
    let clips = Clips::new(&[
        ("scene", json!({"clips":[media("v1","one",0.,0.,2.)]})),
        (
            "film",
            json!({"clips":[block("v1","scene",1.,0.,2.,true), media("a2","song",0.,0.,3.)]}),
        ),
        ("credits", json!({"clips":[media("v1","end",0.,0.,1.)]})),
    ]);
    let (cut, program) =
        crate::sequence::assemble(clips.dir.path(), &clips.ep, clips.ep.acts.clone(), |path| {
            manifest::read_cut_file(path).map(Arc::new)
        })
        .unwrap();
    let program = program.unwrap();
    program.check().unwrap();
    edit::validate(&cut).unwrap();
    assert_eq!(cut.extra["sections"].as_array().unwrap().len(), 2);
    assert_eq!(
        plays(&program),
        [
            heard("sound", "song", 0., 0., 3.),
            heard("video", "one", 1., 0., 2.),
            heard("video", "end", 3., 0., 1.),
        ]
    );
}
