//! Find the hard cuts inside one source, so its shots can be separated.
//!
//! Neighbouring frames alone cannot tell a cut from a flash or an object that
//! crosses the lens. A cut is a jump after which every nearby frame still
//! differs from every frame before it, and both sides are calmer than the jump.
//! Dissolves and other gradual transitions have no such frame and are not found.
use super::quiet_cmd;
use serde::{Deserialize, Serialize};
use std::{
    collections::VecDeque,
    io,
    path::Path,
    process::Stdio,
    sync::atomic::{AtomicBool, Ordering},
};
use tokio::io::{AsyncRead, AsyncReadExt};

const WIDTH: usize = 48;
const HEIGHT: usize = 27;
const FRAME_BYTES: usize = WIDTH * HEIGHT * 3;
const COLUMNS: usize = 6;
const ROWS: usize = 4;
/// Frames compared on each side of a possible cut.
const SIDE: usize = 4;
/// On mixed animation and live-action footage real cuts scored 0.15 and up,
/// everything else 0.07 and below.
const THRESHOLD: f32 = 0.1;
/// Pictures beyond this many shots are left out of the strip.
const MAX_PICTURES: usize = 120;
pub const PICTURE: (u32, u32) = (160, 90);

/// First frame of every shot after the first, in seconds of the source.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Shots {
    pub cuts: Vec<f64>,
    /// Cached image with one picture per shot from top to bottom.
    pub strip: Option<String>,
}

/// Exact frames per second as a fraction. A rounded rate drifts off the frames
/// of a long source.
#[derive(Clone, Copy, Debug, PartialEq)]
struct Rate(u32, u32);

impl Rate {
    fn parse(raw: &str) -> Option<Self> {
        let (n, d) = raw.trim().split_once('/')?;
        let rate = Self(n.parse().ok()?, d.parse().ok()?);
        (rate.0 > 0 && rate.1 > 0 && rate.fps() <= 240.).then_some(rate)
    }

    fn fps(self) -> f64 {
        f64::from(self.0) / f64::from(self.1)
    }

    /// Start of a frame, rounded up to a microsecond. One moment earlier would
    /// still show the previous shot.
    fn start(self, frame: usize) -> f64 {
        (frame as f64 * f64::from(self.1) * 1e6 / f64::from(self.0) - 1e-3).ceil() / 1e6
    }
}

pub async fn find_cuts(src: &Path, cancelled: &AtomicBool) -> Result<Vec<f64>, String> {
    let rate = frame_rate(src).await?;
    let filter = format!("{},scale={WIDTH}:{HEIGHT}:flags=area", constant_rate(rate));
    let mut finder = Finder::default();
    let mut child = quiet_cmd("ffmpeg")
        // Sources on screen are read unasked. Leave cores for playback.
        .args(["-nostdin", "-v", "error", "-threads", "4", "-i"])
        .arg(src)
        .args(["-an", "-sn", "-vf", &filter])
        .args(["-pix_fmt", "rgb24", "-f", "rawvideo", "pipe:1"])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .map_err(|e| format!("ffmpeg spawn failed: {e}"))?;
    let stdout = child.stdout.take().ok_or("ffmpeg has no output")?;
    if drain(stdout, cancelled, |frame| finder.push(frame))
        .await
        .is_err()
    {
        let _ = child.kill().await;
        return Err("shot detection cancelled".into());
    }
    if !child.wait().await.is_ok_and(|status| status.success()) || finder.frames == 0 {
        return Err("cannot read the picture".into());
    }
    let radius = ((rate.fps() / 4.).round() as usize).max(6);
    Ok(finder
        .finish(radius)
        .into_iter()
        .map(|frame| rate.start(frame))
        .collect())
}

/// One picture from the middle of each shot, stacked into a single image.
pub async fn draw_strip(
    src: &Path,
    dst: &Path,
    cuts: &[f64],
    duration_sec: f64,
) -> Result<(), String> {
    let rate = frame_rate(src).await?;
    let mut starts = vec![0.];
    starts.extend(cuts);
    let ends = cuts.iter().copied().chain([duration_sec]);
    let picks: Vec<_> = starts
        .iter()
        .zip(ends)
        .take(MAX_PICTURES)
        .map(|(from, to)| {
            let middle = (from + (to - from).max(0.) / 2.) * rate.fps();
            format!("eq(n\\,{})", middle.floor())
        })
        .collect();
    let (w, h) = PICTURE;
    let filter = format!(
        "{},select='{}',scale={w}:{h}:force_original_aspect_ratio=decrease,pad={w}:{h}:(ow-iw)/2:(oh-ih)/2,setsar=1,tile=1x{}",
        constant_rate(rate),
        picks.join("+"),
        picks.len()
    );
    let output = quiet_cmd("ffmpeg")
        .args(["-nostdin", "-v", "error", "-y", "-i"])
        .arg(src)
        .args(["-an", "-sn", "-vf", &filter])
        .args(["-frames:v", "1", "-q:v", "4", "-f", "mjpeg"])
        .arg(dst)
        .kill_on_drop(true)
        .output()
        .await
        .map_err(|e| format!("ffmpeg spawn failed: {e}"))?;
    if !output.status.success() || !dst.metadata().is_ok_and(|m| m.len() > 0) {
        return Err("cannot draw the shot pictures".into());
    }
    Ok(())
}

// Number frames from the start of the source, as the players do.
fn constant_rate(Rate(n, d): Rate) -> String {
    format!("fps=fps={n}/{d}:start_time=0")
}

async fn frame_rate(src: &Path) -> Result<Rate, String> {
    let output = quiet_cmd("ffprobe")
        .args(["-v", "error", "-select_streams", "v:0"])
        .args(["-show_entries", "stream=r_frame_rate,avg_frame_rate"])
        .args(["-of", "default=noprint_wrappers=1"])
        .arg(src)
        .output()
        .await
        .map_err(|e| format!("ffprobe spawn failed: {e}"))?;
    let text = String::from_utf8_lossy(&output.stdout);
    let read = |key: &str| {
        text.lines()
            .find_map(|line| line.strip_prefix(key)?.strip_prefix('='))
            .and_then(Rate::parse)
    };
    // A short last frame skews the average. Keep it for uneven sources only.
    match (read("r_frame_rate"), read("avg_frame_rate")) {
        (Some(base), Some(average)) if (base.fps() / average.fps() - 1.).abs() < 0.01 => Ok(base),
        (base, average) => average.or(base).ok_or("no video in this source".into()),
    }
}

async fn drain(
    mut stream: impl AsyncRead + Unpin,
    cancelled: &AtomicBool,
    mut push: impl FnMut(&[u8]),
) -> io::Result<()> {
    let mut frame = vec![0; FRAME_BYTES];
    let mut filled = 0;
    loop {
        let n = stream.read(&mut frame[filled..]).await?;
        if cancelled.load(Ordering::Relaxed) {
            return Err(io::ErrorKind::Interrupted.into());
        }
        if n == 0 {
            return Ok(());
        }
        filled += n;
        if filled == FRAME_BYTES {
            push(&frame);
            filled = 0;
        }
    }
}

/// What a frame looks like: how much of each color it has, and where.
struct Look {
    colors: [f32; 512],
    layout: [f32; COLUMNS * ROWS * 3],
}

impl Look {
    fn new(frame: &[u8]) -> Self {
        let pixels = (WIDTH * HEIGHT) as f32;
        let mut colors = [0.; 512];
        let mut layout = [0.; COLUMNS * ROWS * 3];
        for (i, rgb) in frame.chunks_exact(3).enumerate() {
            // Square roots spread night scenes over more than the darkest bin.
            // Each pixel is shared between neighbouring bins. Otherwise a flat
            // background would jump a whole bin as its light slowly changes.
            let place = |value: u8| {
                let at = (f32::from(value) / 255.).sqrt() * 7.;
                let low = at.min(6.).floor();
                (low as usize, at - low)
            };
            let [r, g, b] = [place(rgb[0]), place(rgb[1]), place(rgb[2])];
            for corner in 0..8 {
                let side = |(low, high): (usize, f32), up: usize| {
                    (low + up, if up == 1 { high } else { 1. - high })
                };
                let (r, g, b) = (
                    side(r, corner >> 2),
                    side(g, corner >> 1 & 1),
                    side(b, corner & 1),
                );
                colors[r.0 * 64 + g.0 * 8 + b.0] += r.1 * g.1 * b.1 / pixels;
            }
            let cell = (i / WIDTH) * ROWS / HEIGHT * COLUMNS + (i % WIDTH) * COLUMNS / WIDTH;
            for (channel, &value) in rgb.iter().enumerate() {
                layout[cell * 3 + channel] += f32::from(value);
            }
        }
        let area = pixels / (COLUMNS * ROWS) as f32;
        for value in &mut layout {
            *value = (*value / area / 255.).sqrt();
        }
        Self { colors, layout }
    }

    /// 0 for the same picture, 1 for nothing in common.
    fn distance(&self, other: &Self) -> f32 {
        let sum = |a: &[f32], b: &[f32]| a.iter().zip(b).map(|(x, y)| (x - y).abs()).sum::<f32>();
        let colors = sum(&self.colors, &other.colors) / 2.;
        let layout = 3. * sum(&self.layout, &other.layout) / self.layout.len() as f32;
        colors / 2. + layout.min(1.) / 2.
    }
}

/// Scores one frame at a time and holds only the few around it.
#[derive(Default)]
struct Finder {
    looks: VecDeque<Look>,
    frames: usize,
    scores: Vec<f32>,
}

impl Finder {
    fn push(&mut self, frame: &[u8]) {
        self.looks.push_back(Look::new(frame));
        self.frames += 1;
        if self.frames >= SIDE {
            self.score();
        }
    }

    fn score(&mut self) {
        let at = self.scores.len();
        let first = self.frames - self.looks.len();
        let (before, after) = (at.min(SIDE), (self.frames - at).min(SIDE));
        let look = |frame: usize| &self.looks[frame - first];
        let mut score = 0.;
        if before >= 2 && after >= 2 {
            let mut apart = f32::MAX;
            for left in at - before..at {
                for right in at..at + after {
                    apart = apart.min(look(left).distance(look(right)));
                }
            }
            let step = |frame: usize| look(frame - 1).distance(look(frame));
            let moving = (at - before + 1..at)
                .chain(at + 1..at + after)
                .map(step)
                .fold(0., f32::max);
            score = (apart * 1.6).min(step(at) - moving);
        }
        self.scores.push(score);
        while self.frames - self.looks.len() + SIDE <= at {
            self.looks.pop_front();
        }
    }

    /// Frames that start a new shot. A stronger cut hides weaker ones nearby,
    /// and no shot is shorter than the radius.
    fn finish(mut self, radius: usize) -> Vec<usize> {
        while self.scores.len() < self.frames {
            self.score();
        }
        let scores = &self.scores;
        (radius..scores.len().saturating_sub(radius - 1))
            .filter(|&i| {
                let near = i.saturating_sub(radius)..(i + radius + 1).min(scores.len());
                scores[i] >= THRESHOLD
                    && near
                        .into_iter()
                        .all(|j| scores[j] < scores[i] || (j >= i && scores[j] == scores[i]))
            })
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A frame with a flat background and a bright block at `x`.
    fn frame(rgb: [u8; 3], x: usize) -> Vec<u8> {
        (0..WIDTH * HEIGHT)
            .flat_map(|i| {
                let inside = (x..x + 8).contains(&(i % WIDTH)) && (8..18).contains(&(i / WIDTH));
                if inside {
                    [240, 230, 210]
                } else {
                    rgb
                }
            })
            .collect()
    }

    fn cuts(frames: impl IntoIterator<Item = Vec<u8>>) -> Vec<usize> {
        let mut finder = Finder::default();
        for frame in frames {
            finder.push(&frame);
            assert!(finder.looks.len() <= 2 * SIDE);
        }
        finder.finish(6)
    }

    const NIGHT: [u8; 3] = [10, 20, 60];
    const AMBER: [u8; 3] = [150, 80, 20];

    #[test]
    fn cuts_between_moving_shots_are_exact() {
        let across = |i: usize| (i % 78).min(78 - i % 78);
        let shot = |rgb, n: usize| (0..n).map(move |i| frame(rgb, across(i)));
        let film = shot(NIGHT, 20).chain(shot(AMBER, 9)).chain(shot(NIGHT, 15));
        assert_eq!(cuts(film), [20, 29]);
        assert_eq!(cuts(shot(NIGHT, 60)), [0; 0]);
        assert_eq!(cuts(shot(NIGHT, 1)), [0; 0]);
        assert_eq!(cuts([]), [0; 0]);
    }

    #[test]
    fn a_flash_or_a_passing_pillar_is_not_a_cut() {
        for length in 1..SIDE {
            let film = (0..40).map(|i| {
                let hidden = (18..18 + length).contains(&i);
                frame(if hidden { [2, 2, 2] } else { NIGHT }, i % 40)
            });
            assert_eq!(cuts(film), [0; 0], "{length} covered frames");
        }
    }

    #[test]
    fn a_slow_change_of_light_is_not_a_cut() {
        let film = (0..60).map(|i| {
            let mix = |a: u8, b: u8| {
                (f32::from(a) + (f32::from(b) - f32::from(a)) * i as f32 / 59.) as u8
            };
            frame([mix(10, 150), mix(20, 80), mix(60, 20)], 10)
        });
        assert_eq!(cuts(film), [0; 0]);
    }

    #[test]
    fn frame_times_never_fall_into_the_previous_shot() {
        for rate in ["24/1", "25/1", "30/1", "24000/1001", "60000/1001"] {
            let rate = Rate::parse(rate).unwrap();
            for frame in (0..200_000).step_by(997) {
                let exact = frame as f64 / rate.fps();
                let late = rate.start(frame) - exact;
                assert!((-2e-9..1.1e-6).contains(&late), "{rate:?} {frame} {late}");
            }
        }
        assert_eq!(Rate::parse("24/1").unwrap().start(78), 3.25);
        assert_eq!(Rate::parse("24/1").unwrap().start(173), 7.208334);
        assert_eq!(Rate::parse("0/0"), None);
        assert_eq!(Rate::parse("N/A"), None);
    }

    #[tokio::test]
    async fn a_real_file_yields_its_cuts_and_pictures() {
        let dir = tempfile::tempdir().unwrap();
        let src = dir.path().join("three.mp4");
        // 24000/1001 fps. Shots of 20, 31 and 24 frames.
        let status = quiet_cmd("ffmpeg")
            .args(["-nostdin", "-v", "error", "-y", "-filter_complex"])
            .arg(
                "testsrc=s=320x180:r=24000/1001,trim=end_frame=20[a];\
                 color=c=navy:s=320x180:r=24000/1001,trim=end_frame=31[b];\
                 smptebars=s=320x180:r=24000/1001,trim=end_frame=24[c];\
                 [a][b][c]concat=n=3:v=1:a=0,format=yuv420p",
            )
            .arg(&src)
            .status()
            .await
            .unwrap();
        assert!(status.success());
        let live = AtomicBool::new(false);
        let rate = Rate(24000, 1001);
        let found = find_cuts(&src, &live).await.unwrap();
        assert_eq!(found, [rate.start(20), rate.start(51)]);

        let strip = dir.path().join("strip.jpg");
        draw_strip(&src, &strip, &found, 75. / rate.fps())
            .await
            .unwrap();
        let info = super::super::probe_media(&strip).await.unwrap();
        assert_eq!((info.width, info.height), (Some(160), Some(270)));

        assert!(find_cuts(&src, &AtomicBool::new(true)).await.is_err());
        std::fs::write(dir.path().join("text.mp4"), "no video").unwrap();
        assert!(find_cuts(&dir.path().join("text.mp4"), &live)
            .await
            .is_err());
    }
}
