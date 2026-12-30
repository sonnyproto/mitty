use super::*;
use crate::media::quiet_cmd;
use crate::models::CutTimeline;
use serde_json::json;
use std::fs;

fn fixture() -> CutTimeline {
    serde_json::from_value(json!({
        "clips":[{"id":"video","track":"v1","assetId":"take","assetRelPath":"take.mp4",
                  "startSec":0,"durationSec":2,"inSec":0}],
        "subtitles":{"language":"en","style":{"fontSize":62,"color":"#FF0000","bottomPercent":10},
        "cues":[{"id":"a","text":"TOP","startSec":0.25,"endSec":1.25}],
        "translations":{"es":{"style":{"fontSize":62,"color":"#00FF00","bottomPercent":10},
            "cues":[{"id":"a","text":"ABAJO","startSec":0.75,"endSec":2.25}]}}}
    }))
    .unwrap()
}

fn version(format: SubtitleExport, codes: &[&str]) -> SubtitleVersion {
    SubtitleVersion {
        format,
        languages: codes.iter().map(|s| s.to_string()).collect(),
        name: "Review".into(),
    }
}

#[tokio::test]
async fn srt_segments_follow_the_selected_order_and_cut_duration() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("captions.srt");
    let cut = fixture();
    let rendered = Rendered::validated(&cut).unwrap();
    let jobs = [version(SubtitleExport::Srt, &["en", "es"])];
    fs::write(&file, "old").unwrap();
    assert!(export(
        dir.path(),
        &rendered,
        &file,
        false,
        &jobs,
        &AtomicBool::new(false)
    )
    .await
    .is_err());
    assert_eq!(fs::read_to_string(&file).unwrap(), "old");
    let saved = export(
        dir.path(),
        &rendered,
        &file,
        true,
        &jobs,
        &AtomicBool::new(false),
    )
    .await
    .unwrap();
    assert_eq!(saved, [crate::cli::canonical(&file).unwrap()]);
    assert_eq!(std::fs::read_to_string(file).unwrap(),
        "1\n00:00:00,250 --> 00:00:00,750\nTOP\n\n2\n00:00:00,750 --> 00:00:01,250\nTOP\nABAJO\n\n3\n00:00:01,250 --> 00:00:02,000\nABAJO\n\n");
}

#[tokio::test]
async fn batch_uses_safe_unique_names_and_keeps_the_requested_order() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let cut = fixture();
    let rendered = Rendered::validated(&cut).unwrap();
    let mut jobs = [
        version(SubtitleExport::Srt, &["en"]),
        version(SubtitleExport::Srt, &["en"]),
        version(SubtitleExport::Srt, &["es", "en"]),
        version(SubtitleExport::Srt, &["es"]),
    ];
    jobs[2].name = "../../剪辑 <>?*: |".into();
    let existing = root.join("Review-en.srt");
    fs::write(&existing, "original").unwrap();
    let saved = export(root, &rendered, root, true, &jobs, &AtomicBool::new(false))
        .await
        .unwrap();
    let directory = crate::cli::canonical(root).unwrap();
    assert_eq!(
        saved,
        [
            "Review-en-2.srt",
            "Review-en-3.srt",
            "剪辑-es-en.srt",
            "Review-es.srt"
        ]
        .map(|name| directory.join(name))
    );
    assert_eq!(fs::read_to_string(existing).unwrap(), "original");
    assert!(fs::read_to_string(&saved[2])
        .unwrap()
        .contains("\nABAJO\nTOP\n"));
    let spanish = fs::read_to_string(&saved[3]).unwrap();
    assert_eq!(spanish, "1\n00:00:00,750 --> 00:00:02,000\nABAJO\n\n");
}

#[tokio::test]
async fn invalid_versions_and_unavailable_media_leave_no_partial_outputs() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let cut = fixture();
    let rendered = Rendered::validated(&cut).unwrap();
    for bad in [
        version(SubtitleExport::Srt, &["fr"]),
        version(SubtitleExport::Srt, &["es", "es"]),
        version(SubtitleExport::Srt, &["../en"]),
        version(SubtitleExport::None, &["es"]),
        version(SubtitleExport::Burn, &["es"]),
    ] {
        let jobs = [version(SubtitleExport::Srt, &["en"]), bad];
        let result = export(root, &rendered, root, true, &jobs, &AtomicBool::new(false)).await;
        assert!(result.is_err());
        assert_eq!(fs::read_dir(root).unwrap().count(), 0);
    }
    let jobs = [
        version(SubtitleExport::Srt, &["en"]),
        version(SubtitleExport::Srt, &["es"]),
    ];
    assert!(
        export(root, &rendered, root, true, &jobs, &AtomicBool::new(true))
            .await
            .is_err()
    );
    assert!(export(
        root,
        &rendered,
        &root.join("missing"),
        true,
        &jobs,
        &AtomicBool::new(false)
    )
    .await
    .is_err());
    assert!(
        export(root, &rendered, root, true, &[], &AtomicBool::new(false))
            .await
            .is_err()
    );
    assert_eq!(fs::read_dir(root).unwrap().count(), 0);
}

// Inspect one frame during the overlap. The red cue starts first and the
// green cue arrives later. Their positions must follow the selected order.
async fn color_rows(file: &Path) -> (usize, usize) {
    let output = quiet_cmd("ffmpeg")
        .args(["-v", "error", "-ss", "1.0", "-i"])
        .arg(file)
        .args([
            "-an",
            "-frames:v",
            "1",
            "-pix_fmt",
            "rgb24",
            "-f",
            "rawvideo",
            "-",
        ])
        .output()
        .await
        .unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    assert_eq!(output.stdout.len(), 1920 * 1080 * 3);
    let row = |channel: usize| {
        output
            .stdout
            .chunks_exact(3)
            .position(|p| p[channel] > 160 && p[1 - channel] < 90)
            .map_or(0, |p| p / 1920)
    };
    (row(0), row(1))
}

#[tokio::test]
async fn silent_batch_burn_uses_language_order_and_per_track_styles() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let output = quiet_cmd("ffmpeg")
        .args([
            "-v",
            "error",
            "-f",
            "lavfi",
            "-i",
            "color=black:s=320x180:r=24:d=2",
            "-an",
            "-c:v",
            "libx264",
        ])
        .arg(root.join("take.mp4"))
        .output()
        .await
        .unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    let cut = fixture();
    let rendered = Rendered::validated(&cut).unwrap();
    let jobs = [
        version(SubtitleExport::Burn, &["en", "es"]),
        version(SubtitleExport::Burn, &["es", "en"]),
        version(SubtitleExport::None, &[]),
        version(SubtitleExport::Srt, &["en", "es"]),
    ];
    let saved = export(root, &rendered, root, true, &jobs, &AtomicBool::new(false))
        .await
        .unwrap();
    let (red, green) = color_rows(&saved[0]).await;
    assert!(red > 0 && red < green, "red {red} green {green}");
    let (red, green) = color_rows(&saved[1]).await;
    assert!(green > 0 && green < red, "red {red} green {green}");
    assert_eq!(color_rows(&saved[2]).await, (0, 0));
    assert!(fs::read_to_string(&saved[3])
        .unwrap()
        .contains("\nTOP\nABAJO\n"));
}
