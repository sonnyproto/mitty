//! Whisper supplies timing evidence. Only approved lines may appear in the SRT.
mod model;
use crate::{edit::timestamp, media};
use serde_json::{json, Value};
use std::{path::Path, time::Duration};
use whisper_rs::{FullParams, SamplingStrategy, WhisperContext, WhisperContextParameters};

static JOB: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(1);
const LIMIT: usize = 6000;

struct Heard {
    text: String,
    // One time range per UTF-8 byte. BPE tokens may split a CJK character.
    ranges: Vec<(i64, i64)>,
    language: String,
    quiet: Vec<(i64, i64)>,
}

// Whisper occasionally assigns a long pause to the preceding word.
// Refine only boundaries near a sustained quiet interval, in centiseconds.
fn pauses(audio: &[f32]) -> Vec<(i64, i64)> {
    let mut ranges = Vec::new();
    let mut start = 0;
    let peak = audio.iter().fold(0f32, |peak, x| peak.max(x.abs()));
    let threshold = (peak * 0.025).min(0.01);
    for (i, frame) in audio.chunks(160).enumerate() {
        let t = i as i64;
        if frame.iter().any(|x| x.abs() > threshold) {
            if t - start >= 18 {
                ranges.push((start, t));
            }
            start = t + 1;
        }
    }
    let end = (audio.len() / 160) as i64;
    if end - start >= 18 {
        ranges.push((start, end));
    }
    ranges
}

fn trim_pause(mut start: i64, mut end: i64, quiet: &[(i64, i64)]) -> (i64, i64) {
    let first = quiet.partition_point(|&(_, b)| b < start);
    for &(a, b) in &quiet[first..] {
        if a > end {
            break;
        }
        if a <= start.saturating_add(3) && start < b && b + 4 < end {
            start = b;
        }
        if b >= end - 3 && end > a && a > start + 4 {
            end = a;
        }
    }
    (start, end)
}

fn normalized(s: &str) -> impl Iterator<Item = (usize, char)> + '_ {
    s.char_indices()
        .filter(|(_, c)| c.is_alphanumeric())
        .flat_map(|(index, c)| c.to_lowercase().map(move |c| (index, c)))
}

fn timed(lines: &[&str], heard: Heard) -> Result<Value, String> {
    let chars: Vec<_> = normalized(&heard.text).collect();
    let script: Vec<_> = lines
        .iter()
        .enumerate()
        .flat_map(|(n, s)| normalized(s).map(move |(_, c)| (n, c)))
        .collect();
    if chars.is_empty() {
        return Err("Whisper found no speech to match.".into());
    }
    if chars.len() > LIMIT || script.len() > LIMIT {
        return Err("Align a shorter take (up to 6,000 letters or digits).".into());
    }
    // Global monotone alignment keeps repeated phrases in their spoken order.
    // Two rows of lengths, one byte of traceback per pair of characters.
    let width = chars.len();
    let mut trace = vec![0u8; width * script.len()];
    let mut prev = vec![0u16; width + 1];
    let mut next = prev.clone();
    for (i, &(_, a)) in script.iter().enumerate().rev() {
        for j in (0..width).rev() {
            let (value, step) = if a == chars[j].1 {
                (1 + prev[j + 1], 0)
            } else if prev[j] >= next[j + 1] {
                (prev[j], 1)
            } else {
                (next[j + 1], 2)
            };
            trace[i * width + j] = step;
            next[j] = value;
        }
        std::mem::swap(&mut prev, &mut next);
    }
    let mut spans = vec![(i64::MAX, 0, 0usize); lines.len()];
    let (mut i, mut j) = (0, 0);
    while i < script.len() && j < width {
        match trace[i * width + j] {
            1 => i += 1,
            2 => j += 1,
            _ => {
                let (start, end, count) = &mut spans[script[i].0];
                let byte = chars[j].0;
                let last = byte + heard.text[byte..].chars().next().unwrap().len_utf8() - 1;
                *start = (*start).min(heard.ranges[byte].0);
                *end = (*end).max(heard.ranges[last].1);
                *count += 1;
                i += 1;
                j += 1;
            }
        }
    }
    let mut cues = vec![];
    let mut review = vec![];
    let mut previous_end = 0;
    for (index, (&line, (start, end, count))) in lines.iter().zip(spans).enumerate() {
        let (start, end) = trim_pause(start, end, &heard.quiet);
        let number = index + 1;
        let total = normalized(line).count();
        if count != total || start < previous_end || start >= end {
            review.push(number);
        }
        // Never spread unmatched dialogue through arbitrary gaps or invent times.
        if count * 2 < total || start >= end || start < previous_end {
            continue;
        }
        cues.push(format!(
            "{number}\n{} --> {}\n{line}",
            timestamp(start as f64 / 100.),
            timestamp(end as f64 / 100.)
        ));
        previous_end = end;
    }
    Ok(
        json!({"content":(cues.len()==lines.len()).then(||cues.join("\n\n")),
        "reviewLines":review,"recognized":heard.text.trim(),"language":heard.language,
        "extraSpeech":(prev[0] as usize) < chars.len()}),
    )
}

fn recognize(path: &Path, language: Option<&str>, data: Vec<u8>) -> Result<Heard, String> {
    whisper_rs::install_logging_hooks();
    let audio: Vec<_> = data
        .chunks_exact(2)
        .map(|p| i16::from_le_bytes([p[0], p[1]]) as f32 / 32768.)
        .collect();
    drop(data);
    let ctx = WhisperContext::new_with_params(path, WhisperContextParameters::default())
        .map_err(|e| e.to_string())?;
    let mut state = ctx.create_state().map_err(|e| e.to_string())?;
    let mut params = FullParams::new(SamplingStrategy::Greedy { best_of: 1 });
    params.set_language(language);
    params.set_n_threads(std::thread::available_parallelism().map_or(2, |n| n.get().min(4)) as i32);
    params.set_token_timestamps(true);
    params.set_print_special(false);
    params.set_print_progress(false);
    params.set_print_realtime(false);
    params.set_print_timestamps(false);
    state
        .full(params, &audio)
        .map_err(|e| format!("Whisper failed: {e}"))?;
    let duration = (audio.len() / 160) as i64;
    let mut bytes = vec![];
    let mut ranges = vec![];
    for segment in state.as_iter() {
        for n in 0..segment.n_tokens() {
            let Some(token) = segment.get_token(n) else {
                continue;
            };
            if token.token_id() >= ctx.token_eot() {
                continue;
            }
            let raw = token.to_bytes().map_err(|e| e.to_string())?;
            let info = token.token_data();
            let start = info.t0.clamp(0, duration);
            let end = info.t1.clamp(0, duration);
            bytes.extend_from_slice(raw);
            ranges.resize(bytes.len(), (start, end));
        }
    }
    let text = String::from_utf8(bytes)
        .map_err(|_| "Whisper returned incomplete text. Check the spoken language.")?;
    Ok(Heard {
        text,
        quiet: pauses(&audio),
        ranges,
        language: whisper_rs::get_lang_str(state.full_lang_id_from_state())
            .unwrap_or("und")
            .to_owned(),
    })
}

pub(crate) async fn prepare_model(download: bool) -> Result<Option<&'static str>, String> {
    let _permit = JOB
        .try_acquire()
        .map_err(|_| "Another local Whisper job is running. Try again when it finishes.")?;
    Ok(model::resolve(download).await?.map(|path| {
        if path.ends_with("ggml-medium.bin") {
            "Medium"
        } else {
            "Base"
        }
    }))
}

pub(crate) async fn align(
    asset: &Path,
    text: &str,
    language: Option<&str>,
    download: bool,
) -> Result<Value, String> {
    let lines: Vec<_> = text
        .trim_start_matches('\u{feff}')
        .lines()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .collect();
    if lines.is_empty()
        || lines.iter().any(|s| normalized(s).next().is_none())
        || normalized(text).count() > LIMIT
    {
        return Err(
            "Supply approved spoken text, one phrase per line, up to 6,000 letters or digits."
                .into(),
        );
    }
    if let Some(code) = language {
        crate::subtitles::validate_language(code)?;
        if whisper_rs::get_lang_id(code).is_none() {
            return Err("Choose a spoken language such as en, zh or ja.".into());
        }
    }
    let permit = JOB
        .try_acquire()
        .map_err(|_| "Another local Whisper job is running. Try again when it finishes.")?;
    let before = std::fs::metadata(asset).map_err(|e| e.to_string())?;
    let model = model::resolve(download).await?.ok_or(
        "Whisper is built in. No verified multilingual model found. Retry with --download-model to download Whisper Base (148 MB) once. Audio stays local."
    )?;
    let mut cmd = media::quiet_cmd("ffmpeg");
    cmd.kill_on_drop(true)
        .args(["-nostdin", "-v", "error", "-i"])
        .arg(asset)
        .args([
            "-map", "0:a:0", "-vn", "-t", "901", "-ac", "1", "-ar", "16000", "-f", "s16le",
            "pipe:1",
        ]);
    let audio = tokio::time::timeout(Duration::from_secs(180), cmd.output())
        .await
        .map_err(|_| "Audio decoding timed out")?
        .map_err(|e| format!("Cannot run FFmpeg: {e}"))?;
    if !audio.status.success() || audio.stdout.is_empty() {
        return Err("This asset has no decodable audio.".into());
    }
    if audio.stdout.len() > 900 * 32000 {
        return Err("Align one take of at most 15 minutes.".into());
    }
    if audio
        .stdout
        .chunks_exact(2)
        .all(|p| i16::from_le_bytes([p[0], p[1]]).unsigned_abs() < 4)
    {
        return Err("No speech in silent audio.".into());
    }
    let lang = language.map(str::to_owned);
    let approved: Vec<_> = lines.into_iter().map(str::to_owned).collect();
    let result = tokio::task::spawn_blocking(move || {
        let _permit = permit;
        let heard = recognize(&model, lang.as_deref(), audio.stdout)?;
        let lines: Vec<_> = approved.iter().map(String::as_str).collect();
        timed(&lines, heard)
    })
    .await
    .map_err(|e| e.to_string())??;
    let after = std::fs::metadata(asset).map_err(|e| e.to_string())?;
    if before.len() != after.len() || before.modified().ok() != after.modified().ok() {
        return Err("The recording changed during alignment. Try again.".into());
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn heard(first: &str, second: &str) -> Heard {
        let mut ranges = vec![(50, 130); first.len()];
        ranges.resize(first.len() + second.len(), (290, 375));
        Heard {
            text: format!("{first}{second}"),
            ranges,
            language: "zh".into(),
            quiet: vec![],
        }
    }
    #[test]
    fn long_pauses_are_not_captioned() {
        let mut audio = vec![0.2; 32000];
        audio[8000..24000].fill(0.);
        let quiet = pauses(&audio);
        assert_eq!(quiet, [(50, 150)]);
        assert_eq!(trim_pause(1, 151, &quiet), (1, 50));
        assert_eq!(trim_pause(120, 195, &quiet), (150, 195));
        assert_eq!(trim_pause(1, 195, &quiet), (1, 195));
    }
    #[test]
    fn uses_recorded_time_and_only_approved_words() {
        let r = timed(&["你好！", "Hello, Mitty."], heard("你好", "hello mitti")).unwrap();
        assert_eq!(r["content"],"1\n00:00:00,500 --> 00:00:01,300\n你好！\n\n2\n00:00:02,900 --> 00:00:03,750\nHello, Mitty.");
        assert_eq!(r["reviewLines"], json!([2]));
        let r = timed(&["はい", "はい"], heard("はい", "はい")).unwrap();
        assert!(r["content"].as_str().unwrap().contains("00:00:02,900"));
    }
    #[test]
    fn missing_phrases_never_get_guessed_timings() {
        let r = timed(&["Hello", "世界"], heard("hello", "")).unwrap();
        assert!(r["content"].is_null());
        assert_eq!(r["reviewLines"], json!([2]));
    }
}
