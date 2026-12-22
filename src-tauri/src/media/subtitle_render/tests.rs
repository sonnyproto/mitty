use super::*;
use crate::{
    media::{export_master, quiet_cmd, SubtitleExport},
    models::CutTimeline,
};
use serde_json::json;
use std::{fs, path::Path as FilePath};

fn fixture() -> CutTimeline {
    serde_json::from_value(json!({
        "clips":[{"id":"video","track":"v1","assetId":"take","assetRelPath":"take.mp4",
                  "startSec":0,"durationSec":2,"inSec":0}],
        "subtitles":{"style":{"fontSize":88,"fontWeight":800,"bottomPercent":10,"highlightColor":"#FF0000"},
        "cues":[{"id":"a","text":"LEFT RIGHT","startSec":0.25,"endSec":1.25,
                 "style":{"animation":"highlight","fontSize":88,"fontWeight":800,"bottomPercent":10,"highlightColor":"#FF0000"}},
                {"id":"b","text":"FADE","startSec":1.25,"endSec":1.75,
                 "style":{"fontSize":88,"fontWeight":800,"animation":"fade","bottomPercent":10}}]}
    })).unwrap()
}

#[test]
fn highlight_keeps_mixed_scripts_and_graphemes_together() {
    assert_eq!(word_starts(" 左右\n hello"), [1, 9]);
    assert_eq!(word_starts("中🙂文"), [0, 3, 7]);
    assert_eq!(word_starts("👩‍🏫中文"), [0, 11, 14]);
    assert_eq!(word_starts("abc"), [0]);
    assert_eq!(word_starts(""), Vec::<usize>::new());
}

#[tokio::test]
async fn exports_srt_without_media_preserving_sources_and_existing_outputs() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let mut cut = fixture();
    let cues = &mut std::sync::Arc::make_mut(cut.subtitles.as_mut().unwrap()).cues;
    cues[0].text = "一行\r\nsecond line".into();
    cues[1].end_sec = 3.;
    cues.swap(0, 1);
    let out = root.join("master.srt");
    export_master(root, &cut, &out, false, SubtitleExport::Srt)
        .await
        .unwrap();
    assert_eq!(fs::read_to_string(&out).unwrap(),
        "1\n00:00:00,250 --> 00:00:01,250\n一行\nsecond line\n\n2\n00:00:01,250 --> 00:00:02,000\nFADE\n\n");
    assert!(export_master(root, &cut, &out, false, SubtitleExport::Srt)
        .await
        .is_err());
    assert!(export_master(root, &cut, &out, true, SubtitleExport::Burn)
        .await
        .is_err());
    let sidecar = root.join("take.srt");
    assert!(
        export_master(root, &cut, &sidecar, true, SubtitleExport::Srt)
            .await
            .is_err()
    );
    assert!(!sidecar.exists());
    fs::write(&sidecar, "source").unwrap();
    assert!(
        export_master(root, &cut, &sidecar, true, SubtitleExport::Srt)
            .await
            .is_err()
    );
    assert_eq!(fs::read_to_string(&sidecar).unwrap(), "source");
}

// Sample actual output frames without opening a player or emitting sound.
async fn samples(path: &FilePath) -> Vec<(usize, usize, usize)> {
    let out = quiet_cmd("ffmpeg")
        .args(["-v", "error", "-i"])
        .arg(path)
        .args([
            "-an",
            "-vf",
            "crop=800:180:560:820",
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
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    out.stdout
        .chunks_exact(800 * 180 * 3)
        .map(|frame| {
            let mut left = 0;
            let mut right = 0;
            let mut white = 0;
            for (i, pixel) in frame.chunks_exact(3).enumerate() {
                if pixel[0] > 150 && pixel[1] < 90 {
                    if i % 800 < 400 {
                        left += 1;
                    } else {
                        right += 1;
                    }
                }
                if pixel[1] > 180 {
                    white += 1;
                }
            }
            (left, right, white)
        })
        .collect()
}

#[tokio::test]
async fn burns_highlights_and_fades_at_export_frame_boundaries() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let out = quiet_cmd("ffmpeg")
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
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    let cut = fixture();
    let master = root.join("burned.mp4");
    export_master(root, &cut, &master, false, SubtitleExport::Burn)
        .await
        .unwrap();
    let frames = samples(&master).await;
    assert_eq!(frames.len(), 48, "{frames:?}");
    assert_eq!(frames[5], (0, 0, 0), "{frames:?}");
    assert!(
        frames[6].0 > 1000 && frames[6].1 < 100 && frames[6].2 > 1000,
        "{frames:?}"
    );
    assert!(
        frames[17].0 > 1000 && frames[18].1 > 1000 && frames[18].0 < 1000,
        "{frames:?}"
    );
    assert_eq!(frames[30], (0, 0, 0), "{frames:?}");
    assert!(frames[35].2 > 1000, "{frames:?}");
    assert_eq!(frames[42], (0, 0, 0), "{frames:?}");
    export_master(root, &cut, &master, true, SubtitleExport::None)
        .await
        .unwrap();
    assert!(samples(&master).await.iter().all(|s| *s == (0, 0, 0)));
}
