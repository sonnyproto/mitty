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

pub async fn extract_waveform(src: &Path, bars: usize, cancelled: &AtomicBool) -> Option<Vec<f32>> {
    if bars == 0 || cancelled.load(Ordering::Relaxed) {
        return None;
    }
    let mut child = quiet_cmd("ffmpeg")
        .args(["-nostdin", "-v", "error", "-i"])
        .arg(src)
        .args(["-vn", "-ac", "1", "-ar", "2000", "-f", "f32le", "pipe:1"])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .ok()?;
    // Drain before waiting. If the pipe breaks, explicitly stop and reap the
    // decoder. Dropping this future during shutdown also stops the process.
    let waveform = match decode(child.stdout.take()?, bars, cancelled).await {
        Ok(waveform) => waveform,
        Err(_) => {
            let _ = child.kill().await;
            return None;
        }
    };
    if child.wait().await.ok()?.success() {
        waveform
    } else {
        None
    }
}

async fn decode(
    mut stream: impl AsyncRead + Unpin,
    bars: usize,
    cancelled: &AtomicBool,
) -> io::Result<Option<Vec<f32>>> {
    let mut peaks = Peaks::new(bars);
    let mut buffer = vec![0; READ_BYTES];
    let mut carry = 0;
    loop {
        let n = stream.read(&mut buffer[carry..]).await?;
        if cancelled.load(Ordering::Relaxed) {
            return Err(io::ErrorKind::Interrupted.into());
        }
        if n == 0 {
            return Ok(peaks.finish());
        }
        let bytes = carry + n;
        let samples = buffer[..bytes].chunks_exact(4);
        carry = samples.remainder().len();
        for sample in samples {
            peaks.push(f32::from_le_bytes(sample.try_into().unwrap()));
        }
        // A pipe read may end anywhere inside an f32.
        buffer.copy_within(bytes - carry..bytes, 0);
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
}
