//! Reduce decoded mono audio to peak bars in one pass. Container durations
//! can include video tails or miss decoder padding, so use the actual samples.
use super::quiet_cmd;
use std::{
    io,
    path::Path,
    process::Stdio,
    sync::atomic::{AtomicBool, Ordering},
};
use tokio::io::{AsyncRead, AsyncReadExt};

const CELLS_PER_BAR: usize = 256;
const READ_BYTES: usize = 16 * 1024;

/// Peak and RMS detail for the timeline, about 160 buckets a second. A source
/// past 54 minutes halves the rate instead of growing.
const DETAIL_RATE: u32 = 16_000;
const BUCKET_SAMPLES: u32 = 100;
const MAX_BUCKETS: usize = 1 << 19;
const LEVELS_HEADER: usize = 12;
const LEVELS_MAGIC: &[u8; 4] = b"MTW1";

pub async fn extract_waveform(src: &Path, bars: usize, cancelled: &AtomicBool) -> Option<Vec<f32>> {
    if bars == 0 {
        return None;
    }
    let mut peaks = Peaks::new(bars);
    let format = ["-ac", "1", "-ar", "2000"];
    read_pcm(src, &format, cancelled, |sample| peaks.push(sample))
        .await
        .then(|| peaks.finish())?
}

/// The bytes the timeline draws from: magic, buckets per second as f32, bucket
/// count as u32, then one peak and one RMS byte each. Little endian. A source
/// without sound has no buckets.
pub async fn extract_levels(src: &Path, cancelled: &AtomicBool) -> Result<Vec<u8>, String> {
    let mut levels = Levels::new(MAX_BUCKETS);
    // Pad a late audio stream, so bucket zero is the start of the source.
    let rate = DETAIL_RATE.to_string();
    let format = [
        "-af",
        "aresample=async=1:first_pts=0",
        "-ac",
        "1",
        "-ar",
        &rate,
    ];
    if !read_pcm(src, &format, cancelled, |sample| levels.push(sample)).await {
        if cancelled.load(Ordering::Relaxed) {
            return Err("waveform cancelled".into());
        }
        if super::probe_media(src).await?.has_audio {
            return Err("cannot read the audio".into());
        }
        levels = Levels::new(MAX_BUCKETS);
    }
    Ok(levels.encode())
}

/// A cached file is disposable. Ignore anything but a complete one.
pub fn read_levels(path: &Path) -> Option<Vec<u8>> {
    let meta = path.symlink_metadata().ok()?;
    if !meta.is_file() || meta.len() > (LEVELS_HEADER + 2 * MAX_BUCKETS) as u64 {
        return None;
    }
    let bytes = std::fs::read(path).ok()?;
    let count = u32::from_le_bytes(bytes.get(8..LEVELS_HEADER)?.try_into().ok()?) as usize;
    (bytes.starts_with(LEVELS_MAGIC) && bytes.len() == LEVELS_HEADER + 2 * count).then_some(bytes)
}

/// Decode to mono samples. False when there is no readable audio.
async fn read_pcm(
    src: &Path,
    format: &[&str],
    cancelled: &AtomicBool,
    push: impl FnMut(f32),
) -> bool {
    if cancelled.load(Ordering::Relaxed) {
        return false;
    }
    let Ok(mut child) = quiet_cmd("ffmpeg")
        .args(["-nostdin", "-v", "error", "-i"])
        .arg(src)
        .arg("-vn")
        .args(format)
        .args(["-f", "f32le", "pipe:1"])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
    else {
        return false;
    };
    let Some(stdout) = child.stdout.take() else {
        return false;
    };
    // Drain before waiting. If the pipe breaks, explicitly stop and reap the
    // decoder. Dropping this future during shutdown also stops the process.
    if drain(stdout, cancelled, push).await.is_err() {
        let _ = child.kill().await;
        return false;
    }
    child.wait().await.is_ok_and(|status| status.success())
}

async fn drain(
    mut stream: impl AsyncRead + Unpin,
    cancelled: &AtomicBool,
    mut push: impl FnMut(f32),
) -> io::Result<()> {
    let mut buffer = vec![0; READ_BYTES];
    let mut carry = 0;
    loop {
        let n = stream.read(&mut buffer[carry..]).await?;
        if cancelled.load(Ordering::Relaxed) {
            return Err(io::ErrorKind::Interrupted.into());
        }
        if n == 0 {
            return Ok(());
        }
        let bytes = carry + n;
        let samples = buffer[..bytes].chunks_exact(4);
        carry = samples.remainder().len();
        for sample in samples {
            push(f32::from_le_bytes(sample.try_into().unwrap()));
        }
        // A pipe read may end anywhere inside an f32.
        buffer.copy_within(bytes - carry..bytes, 0);
    }
}

struct Levels {
    limit: usize,
    /// Peak and mean square of each finished bucket.
    buckets: Vec<(f32, f32)>,
    width: u32,
    pending: u32,
    peak: f32,
    energy: f64,
}

impl Levels {
    fn new(limit: usize) -> Self {
        Self {
            limit,
            buckets: Vec::new(),
            width: BUCKET_SAMPLES,
            pending: 0,
            peak: 0.,
            energy: 0.,
        }
    }

    fn push(&mut self, sample: f32) {
        if self.pending == 0 && self.buckets.len() == self.limit {
            let half = self.limit / 2;
            for i in 0..half {
                let (a, b) = (self.buckets[i * 2], self.buckets[i * 2 + 1]);
                self.buckets[i] = (a.0.max(b.0), (a.1 + b.1) / 2.);
            }
            self.buckets.truncate(half);
            self.width *= 2;
        }
        if sample.is_finite() {
            self.peak = self.peak.max(sample.abs());
            self.energy += f64::from(sample).powi(2);
        }
        self.pending += 1;
        if self.pending == self.width {
            self.close();
        }
    }

    fn close(&mut self) {
        let power = self.energy / f64::from(self.pending);
        self.buckets.push((self.peak, power as f32));
        (self.pending, self.peak, self.energy) = (0, 0., 0.);
    }

    fn encode(mut self) -> Vec<u8> {
        if self.pending != 0 {
            self.close();
        }
        let rate = DETAIL_RATE as f32 / self.width as f32;
        let mut bytes = Vec::with_capacity(LEVELS_HEADER + 2 * self.buckets.len());
        bytes.extend(LEVELS_MAGIC);
        bytes.extend(rate.to_le_bytes());
        bytes.extend((self.buckets.len() as u32).to_le_bytes());
        // Square roots spend the byte on quiet sound. The reader squares them.
        let level = |amplitude: f32| (amplitude.min(1.).sqrt() * 255.).round() as u8;
        for (peak, power) in self.buckets {
            bytes.extend([level(peak), level(power.sqrt())]);
        }
        bytes
    }
}

struct Peaks {
    bars: usize,
    cells: Vec<f32>,
    width: u64,
    pending: u64,
    peak: f32,
}

impl Peaks {
    fn new(bars: usize) -> Self {
        Self {
            bars,
            cells: Vec::with_capacity(bars * CELLS_PER_BAR),
            width: 1,
            pending: 0,
            peak: 0.,
        }
    }

    fn push(&mut self, sample: f32) {
        // Pairwise maxima preserve transients. After compaction each cell
        // spans at most 2/256 of one final bar, even on a very long source.
        if self.cells.len() == self.bars * CELLS_PER_BAR {
            let half = self.cells.len() / 2;
            for i in 0..half {
                self.cells[i] = self.cells[i * 2].max(self.cells[i * 2 + 1]);
            }
            self.cells.truncate(half);
            self.width *= 2;
        }
        if sample.is_finite() {
            self.peak = self.peak.max(sample.abs());
        }
        self.pending += 1;
        if self.pending == self.width {
            self.cells.push(self.peak);
            self.peak = 0.;
            self.pending = 0;
        }
    }

    fn finish(mut self) -> Option<Vec<f32>> {
        let samples = self.cells.len() as u64 * self.width + self.pending;
        if samples == 0 {
            return None;
        }
        if self.pending != 0 {
            self.cells.push(self.peak);
        }
        let maximum = self.cells.iter().copied().fold(0.001, f32::max);
        let step = (samples as f64 / self.bars as f64).max(1.);
        let mut output = Vec::with_capacity(self.bars);
        let mut start = 0;
        for bar in 1..=self.bars {
            // Keep the original floor-to-sample boundaries for short audio.
            // Round to the nearest cell on long audio and include the tail.
            let end = if bar == self.bars {
                self.cells.len()
            } else {
                let boundary = (bar as f64 * step).floor() / self.width as f64;
                (boundary.round() as usize).min(self.cells.len())
            };
            let peak = self.cells[start..end].iter().copied().fold(0., f32::max);
            output.push(((peak / maximum).clamp(0.06, 1.) * 100.).round() / 100.);
            start = end;
        }
        Some(output)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn decode(
        stream: impl AsyncRead + Unpin,
        bars: usize,
        cancelled: &AtomicBool,
    ) -> io::Result<Option<Vec<f32>>> {
        let mut peaks = Peaks::new(bars);
        drain(stream, cancelled, |sample| peaks.push(sample)).await?;
        Ok(peaks.finish())
    }

    fn parse(bytes: &[u8]) -> (f32, Vec<(f32, f32)>) {
        assert_eq!(&bytes[..4], LEVELS_MAGIC);
        let rate = f32::from_le_bytes(bytes[4..8].try_into().unwrap());
        let count = u32::from_le_bytes(bytes[8..12].try_into().unwrap());
        let amplitude = |byte: u8| (f32::from(byte) / 255.).powi(2);
        let levels: Vec<_> = bytes[12..]
            .chunks_exact(2)
            .map(|pair| (amplitude(pair[0]), amplitude(pair[1])))
            .collect();
        assert_eq!(levels.len(), count as usize);
        (rate, levels)
    }

    async fn render(dst: &Path, inputs: &[&str]) {
        let status = quiet_cmd("ffmpeg")
            .args(["-nostdin", "-v", "error", "-y"])
            .args(inputs)
            .arg(dst)
            .status()
            .await
            .unwrap();
        assert!(status.success());
    }

    #[tokio::test]
    async fn short_reads_keep_float_alignment_and_pad_short_sources() {
        let cancelled = AtomicBool::new(false);
        let samples = [-0.25f32, 1., f32::NAN, -0.32, f32::INFINITY];
        let bytes: Vec<_> = samples.into_iter().flat_map(f32::to_le_bytes).collect();
        for split in 1..bytes.len() {
            let chunks = bytes[..split].chain(&bytes[split..]);
            assert_eq!(
                decode(chunks, 6, &cancelled).await.unwrap().unwrap(),
                [0.25, 1., 0.06, 0.32, 0.06, 0.06]
            );
        }
        assert!(decode(&bytes[..3], 48, &cancelled).await.unwrap().is_none());
        assert!(decode(&[][..], 48, &cancelled).await.unwrap().is_none());
        assert_eq!(
            decode(&bytes[..], 2, &cancelled).await.unwrap().unwrap(),
            [1., 0.32]
        );
        cancelled.store(true, Ordering::Relaxed);
        assert_eq!(
            decode(&bytes[..], 2, &cancelled).await.unwrap_err().kind(),
            io::ErrorKind::Interrupted
        );
    }

    #[test]
    fn hour_of_audio_preserves_transients_and_tail_in_48_kib() {
        let mut peaks = Peaks::new(48);
        let capacity = peaks.cells.capacity();
        let samples = 3600 * 2000 + 1;
        for sample in 0..samples {
            peaks.push(match sample {
                0 => -0.25,
                1_575_000 => 0.5,
                i if i == samples - 1 => -1.,
                _ => 0.,
            });
        }
        assert_eq!(capacity * size_of::<f32>(), 48 * 1024);
        assert_eq!(peaks.cells.capacity(), capacity);
        assert!(peaks.width * 128 * 48 <= samples);
        let mut expected = [0.06; 48];
        expected[0] = 0.25;
        expected[10] = 0.5;
        expected[47] = 1.;
        assert_eq!(peaks.finish().unwrap(), expected);
    }

    #[tokio::test]
    async fn decoder_drains_silent_pcm_and_rejects_bad_media() {
        let cancelled = AtomicBool::new(false);
        let tmp = tempfile::tempdir().unwrap();
        let src = tmp.path().join("voice.wav");
        let status = quiet_cmd("ffmpeg")
            .args([
                "-nostdin",
                "-v",
                "error",
                "-f",
                "lavfi",
                "-i",
                "anullsrc=r=8000:cl=mono",
                "-t",
                "20",
            ])
            .arg(&src)
            .status()
            .await
            .unwrap();
        assert!(status.success());
        let peaks = tokio::time::timeout(
            std::time::Duration::from_secs(15),
            extract_waveform(&src, 48, &cancelled),
        )
        .await
        .unwrap();
        assert_eq!(peaks.unwrap(), [0.06; 48]);
        std::fs::write(&src, b"invalid audio").unwrap();
        assert!(extract_waveform(&src, 48, &cancelled).await.is_none());
    }

    #[test]
    fn levels_keep_peak_and_rms_per_bucket_and_a_short_tail() {
        let mut levels = Levels::new(8);
        for i in 0..250 {
            levels.push(match i {
                0..100 => 0.5,
                100 => -1.,
                101 => f32::NAN,
                102..200 => 0.,
                _ => 0.04,
            });
        }
        let (rate, levels) = parse(&levels.encode());
        assert_eq!(rate, 160.);
        let near = |a: (f32, f32), b: (f32, f32)| {
            assert!(
                (a.0 - b.0).abs() < 0.005 && (a.1 - b.1).abs() < 0.005,
                "{a:?} {b:?}"
            )
        };
        assert_eq!(levels.len(), 3);
        near(levels[0], (0.5, 0.5));
        near(levels[1], (1., 0.1));
        near(levels[2], (0.04, 0.04));
        assert_eq!(parse(&Levels::new(8).encode()), (160., Vec::new()));
    }

    #[test]
    fn long_sources_halve_the_rate_and_keep_transients() {
        let mut levels = Levels::new(1 << 10);
        let samples = 5000 * BUCKET_SAMPLES + 1;
        for i in 0..samples {
            levels.push(if i == 123_456 || i == samples - 1 {
                -1.
            } else {
                0.
            });
            assert!(levels.buckets.len() <= 1 << 10);
        }
        assert!(levels.buckets.capacity() <= 1 << 10);
        let (rate, levels) = parse(&levels.encode());
        assert_eq!(rate, 160. / 8.);
        assert_eq!(levels.len(), 5000 / 8 + 1);
        let loud: Vec<_> = (0..levels.len()).filter(|i| levels[*i].0 > 0.).collect();
        assert_eq!(loud, [123_456 / 800, 5000 / 8]);
    }

    #[tokio::test]
    async fn levels_follow_the_source_clock_and_reject_bad_media() {
        let cancelled = AtomicBool::new(false);
        let tmp = tempfile::tempdir().unwrap();
        // Half a second of silence, then a half second at -6 dB.
        let tone = tmp.path().join("tone.wav");
        let expr = "aevalsrc='if(gte(t,0.5),0.5*sin(880*PI*t),0)':s=48000:d=1";
        render(&tone, &["-f", "lavfi", "-i", expr]).await;
        let (rate, levels) = parse(&extract_levels(&tone, &cancelled).await.unwrap());
        assert_eq!(rate, 160.);
        assert!((158..=162).contains(&levels.len()), "{}", levels.len());
        assert!(levels[..78].iter().all(|level| level.0 < 0.01));
        assert!(levels[84..156]
            .iter()
            .all(|l| (0.45..0.55).contains(&l.0) && (0.3..0.4).contains(&l.1)));

        // A video whose sound starts late keeps that gap at the front.
        let late = tmp.path().join("late.mov");
        let color = "color=s=16x16:r=10:d=2";
        let tone = "sine=440:d=1";
        let map = ["-map", "0:v", "-map", "1:a", "-c:a", "pcm_s16le"];
        let mut args = vec!["-f", "lavfi", "-i", color, "-itsoffset", "1", "-f", "lavfi"];
        args.extend(["-i", tone]);
        args.extend(map);
        render(&late, &args).await;
        let (_, levels) = parse(&extract_levels(&late, &cancelled).await.unwrap());
        assert!((315..=325).contains(&levels.len()), "{}", levels.len());
        assert!(levels[..155].iter().all(|level| level.0 < 0.01));
        assert!(levels[165..310].iter().all(|level| level.0 > 0.05));

        let silent = tmp.path().join("silent.wav");
        let quiet = "anullsrc=r=8000:cl=mono";
        render(&silent, &["-f", "lavfi", "-i", quiet, "-t", "2"]).await;
        let (_, levels) = parse(&extract_levels(&silent, &cancelled).await.unwrap());
        assert_eq!(levels, vec![(0., 0.); levels.len()]);
        assert!((318..=322).contains(&levels.len()));

        let mute = tmp.path().join("mute.mp4");
        render(&mute, &["-f", "lavfi", "-i", color]).await;
        let (_, levels) = parse(&extract_levels(&mute, &cancelled).await.unwrap());
        assert!(levels.is_empty());

        std::fs::write(&mute, b"invalid audio").unwrap();
        assert!(extract_levels(&mute, &cancelled).await.is_err());
        cancelled.store(true, Ordering::Relaxed);
        assert!(extract_levels(&silent, &cancelled).await.is_err());
    }
}
