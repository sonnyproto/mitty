//! Rasterize S1 independently of FFmpeg's optional font / libass filters.
//! A sparse transparent APNG holds one image per actual caption change. Only
//! the first image needs to cover the full 1080p canvas.
use crate::{
    edit::timestamp,
    subtitles::{
        fade_edge, highlight_index, word_starts, SubtitleCue, SubtitleStyle, SubtitleTrack,
    },
};
use cosmic_text::{
    fontdb::Source, Align, Attrs, Buffer, Command, Family, FontSystem, Metrics, Shaping,
    SwashCache, Weight, Wrap,
};
use std::{
    cmp::Reverse,
    collections::{BTreeMap, BTreeSet},
    fmt::Write,
    io::BufWriter,
    sync::Arc,
};
use tiny_skia::{
    FillRule, LineJoin, Paint, Path, PathBuilder, Pixmap, PixmapPaint, PremultipliedColorU8,
    Stroke, Transform,
};

const WIDTH: u32 = 1920;
const HEIGHT: u32 = 1080;
const FPS: f64 = 24.;
const MONTSERRAT: &[u8] = include_bytes!("../../fonts/Montserrat.ttf");

pub(super) fn srt(tracks: &[Arc<SubtitleTrack>]) -> String {
    if let [track] = tracks {
        return single_srt(track);
    }
    // SRT cannot assign independent layers. At every start or end, write
    // one block with exactly the lines on screen until the next change.
    let mut events = BTreeMap::<u64, Vec<_>>::new();
    for (language, track) in tracks.iter().enumerate() {
        for (index, cue) in track.cues.iter().enumerate() {
            let start = (cue.start_sec * 1000.).round() as u64;
            let end = (cue.end_sec * 1000.).round() as u64;
            if end <= start {
                continue;
            }
            // Within one language the earliest active cue sits at the bottom.
            let key = (language, Reverse(index));
            events.entry(start).or_default().push((key, true));
            events.entry(end).or_default().push((key, false));
        }
    }
    let mut out = String::new();
    let mut active = BTreeSet::<(usize, Reverse<usize>)>::new();
    let mut previous = 0;
    let mut number = 0;
    for (ms, changes) in events {
        if !active.is_empty() {
            number += 1;
            writeln!(
                out,
                "{number}\n{} --> {}",
                timestamp(previous as f64 / 1000.),
                timestamp(ms as f64 / 1000.)
            )
            .unwrap();
            for &(language, Reverse(index)) in &active {
                let text = tracks[language].cues[index]
                    .text
                    .replace("\r\n", "\n")
                    .replace('\r', "\n");
                writeln!(out, "{}", text.trim_end_matches('\n')).unwrap();
            }
            out.push('\n');
        }
        for (key, show) in changes {
            if show {
                active.insert(key);
            } else {
                active.remove(&key);
            }
        }
        previous = ms;
    }
    out
}

fn single_srt(track: &SubtitleTrack) -> String {
    let mut out = String::new();
    for (n, c) in track.cues.iter().enumerate() {
        let text = c.text.replace("\r\n", "\n").replace('\r', "\n");
        writeln!(
            out,
            "{}\n{} --> {}\n{}\n",
            n + 1,
            timestamp(c.start_sec),
            timestamp(c.end_sec),
            text.trim_end_matches('\n')
        )
        .unwrap();
    }
    out
}

// Clip and episode joins can leave a boundary one rounding step beyond
// its intended frame. Use the same conversion for scheduling and playback.
fn first_frame(time: f64) -> u64 {
    (time * FPS - 1e-9).ceil() as u64
}

fn changes(tracks: &[Arc<SubtitleTrack>], end: u64) -> Vec<u64> {
    // APNG delay numerator is u16. Keep each interval below 65535 ms.
    let mut frames: Vec<_> = (0..end).step_by(60 * 24).collect();
    frames.push(end);
    for track in tracks {
        add_changes(track, &mut frames);
    }
    frames.retain(|frame| *frame <= end);
    frames.sort_unstable();
    frames.dedup();
    frames
}

fn add_changes(track: &SubtitleTrack, frames: &mut Vec<u64>) {
    for cue in &track.cues {
        let first = first_frame(cue.start_sec);
        let after = first_frame(cue.end_sec);
        frames.extend([first, after]);
        match cue
            .style
            .as_ref()
            .unwrap_or(&track.style)
            .animation
            .as_str()
        {
            "fade" => {
                let edge = fade_edge(cue);
                frames.extend(first..=first_frame(cue.start_sec + edge).min(after));
                frames.extend(first_frame(cue.end_sec - edge).max(first)..after);
            }
            "highlight" => {
                let count = word_starts(&cue.text).len();
                frames.extend((1..count).map(|i| {
                    first_frame(
                        cue.start_sec + (cue.end_sec - cue.start_sec) * i as f64 / count as f64,
                    )
                }));
            }
            _ => {}
        }
    }
}

pub(super) fn overlay(
    tracks: &[Arc<SubtitleTrack>],
    end_frame: u64,
) -> Result<tempfile::NamedTempFile, String> {
    let file = tempfile::Builder::new()
        .suffix(".apng")
        .tempfile()
        .map_err(|e| e.to_string())?;
    encode(file.as_file(), tracks, end_frame)
        .map_err(|e| format!("could not render subtitles: {e}"))?;
    Ok(file)
}

fn encode(
    file: &std::fs::File,
    tracks: &[Arc<SubtitleTrack>],
    end_frame: u64,
) -> Result<(), png::EncodingError> {
    let frames = changes(tracks, end_frame);
    let mut encoder = png::Encoder::new(BufWriter::new(file), WIDTH, HEIGHT);
    encoder.set_animated((frames.len() - 1) as u32, 1)?;
    encoder.set_color(png::ColorType::Rgba);
    encoder.set_compression(png::Compression::Fast);
    encoder.set_filter(png::Filter::NoFilter);
    encoder.set_dispose_op(png::DisposeOp::Background)?;
    let mut writer = encoder.write_header()?;
    let mut fonts = FontSystem::new_with_fonts([Source::Binary(Arc::new(MONTSERRAT))]);
    let mut glyphs = SwashCache::new();
    // Layout starts at the bottom. Keep an independent queue per language so
    // a late cue cannot move its entire language above an earlier one.
    let mut layers: Vec<_> = tracks
        .iter()
        .rev()
        .map(|track| {
            (
                &track.style,
                track.cues.iter().peekable(),
                Vec::<Layer>::new(),
            )
        })
        .collect();
    let mut frame = Pixmap::new(WIDTH, HEIGHT).unwrap();
    for pair in frames.windows(2) {
        let t = pair[0] as f64 / FPS;
        for (default, upcoming, active) in &mut layers {
            active.retain(|layer| first_frame(layer.cue.end_sec) > pair[0]);
            while let Some(cue) = upcoming.next_if(|c| first_frame(c.start_sec) <= pair[0]) {
                if first_frame(cue.end_sec) > pair[0] {
                    let style = cue.style.as_ref().unwrap_or(*default);
                    active.push(Layer::layout(&mut fonts, &mut glyphs, cue, style));
                }
            }
        }
        let mut top = HEIGHT as i32;
        let mut bottom = 0;
        let mut stacked = 0;
        for layer in layers.iter().flat_map(|(_, _, active)| active) {
            let mut inset = (layer.style.bottom_percent * 10.8).round() as i32;
            if stacked > 0 {
                inset = inset.max(stacked + (0.4 * layer.style.font_size).round() as i32);
            }
            let y = HEIGHT as i32 - inset - layer.text_height - layer.pad;
            stacked = inset + layer.text_height + (0.3 * layer.style.font_size).round() as i32;
            layer.draw(&mut frame, y, t);
            top = top.min(y.max(0));
            bottom = bottom.max((y + layer.image.height() as i32).min(HEIGHT as i32));
        }
        if pair[0] == 0 {
            (top, bottom) = (0, HEIGHT as i32);
        } else if top >= bottom {
            (top, bottom) = (0, 1);
        }
        writer.reset_frame_position()?;
        writer.set_frame_dimension(WIDTH, (bottom - top) as u32)?;
        writer.set_frame_position(0, top as u32)?;
        // Round absolute times before subtracting so long exports never drift.
        let millis = |frame: u64| (frame * 1000 + 12) / 24;
        writer.set_frame_delay((millis(pair[1]) - millis(pair[0])) as u16, 1000)?;
        let stride = WIDTH as usize * 4;
        let pixels = &mut frame.data_mut()[top as usize * stride..bottom as usize * stride];
        // tiny-skia works in premultiplied RGBA, PNG uses straight alpha.
        for p in pixels.chunks_exact_mut(4) {
            let a = u16::from(p[3]);
            if a != 0 && a != 255 {
                for channel in &mut p[..3] {
                    *channel = ((u16::from(*channel) * 255 + a / 2) / a) as u8;
                }
            }
        }
        writer.write_image_data(pixels)?;
        pixels.fill(0);
    }
    writer.finish()
}

fn paint(hex: &str, alpha: f64) -> Paint<'static> {
    let rgb = u32::from_str_radix(hex.trim_start_matches('#'), 16).unwrap_or_default();
    let [_, r, g, b] = rgb.to_be_bytes();
    let mut paint = Paint::default();
    paint.set_color_rgba8(r, g, b, (alpha * 255.).round() as u8);
    paint
}

fn background(image: &mut Pixmap, w: f32, h: f32, pad: i32, style: &SubtitleStyle) {
    let size = style.font_size as f32;
    let r = 0.15 * size;
    let x = (WIDTH as f32 - w) / 2. - 0.4 * size;
    let y = pad as f32 - r;
    let right = WIDTH as f32 - x;
    let bottom = y + h + 2. * r;
    let mut path = PathBuilder::new();
    path.move_to(x + r, y);
    path.line_to(right - r, y);
    path.quad_to(right, y, right, y + r);
    path.line_to(right, bottom - r);
    path.quad_to(right, bottom, right - r, bottom);
    path.line_to(x + r, bottom);
    path.quad_to(x, bottom, x, bottom - r);
    path.line_to(x, y + r);
    path.quad_to(x, y, x + r, y);
    path.close();
    if let Some(path) = path.finish() {
        image.fill_path(
            &path,
            &paint("#000000", style.background_opacity),
            FillRule::Winding,
            Transform::identity(),
            None,
        );
    }
}

struct Layer<'a> {
    cue: &'a SubtitleCue,
    style: &'a SubtitleStyle,
    image: Pixmap,
    words: Vec<Option<Path>>,
    text_height: i32,
    pad: i32,
}

impl<'a> Layer<'a> {
    fn layout(
        fonts: &mut FontSystem,
        cache: &mut SwashCache,
        cue: &'a SubtitleCue,
        style: &'a SubtitleStyle,
    ) -> Self {
        let size = style.font_size as f32;
        let family = if fonts.db().faces().any(|face| {
            face.families
                .iter()
                .any(|(name, _)| name == &style.font_family)
        }) {
            &style.font_family
        } else {
            "Montserrat"
        };
        let attrs = Attrs::new()
            .family(Family::Name(family))
            .weight(Weight(style.font_weight))
            .letter_spacing(style.letter_spacing as f32 / size);
        let mut buffer = Buffer::new(fonts, Metrics::new(size, size * 1.25));
        let width = WIDTH as f32 * 0.88;
        buffer.set_size(Some(width), None);
        buffer.set_wrap(Wrap::WordOrGlyph);
        let text = cue.text.replace("\r\n", "\n").replace('\r', "\n");
        buffer.set_text(&text, &attrs, Shaping::Advanced, Some(Align::Center));
        buffer.shape_until_scroll(fonts, false);
        let starts = if style.animation == "highlight" {
            word_starts(&text)
        } else {
            vec![0]
        };
        let mut paths: Vec<_> = (0..starts.len().max(1))
            .map(|_| PathBuilder::new())
            .collect();
        let mut line_offsets = vec![0];
        line_offsets.extend(text.match_indices('\n').map(|(i, _)| i + 1));
        let mut text_width = 0_f32;
        let mut height = 0_f32;
        for run in buffer.layout_runs() {
            text_width = text_width.max(run.line_w);
            height = height.max(run.line_top + run.line_height);
        }
        // Keep only the part of very long captions that can fit on screen.
        let text_height = height.ceil().min(HEIGHT as f32) as i32;
        let pad = (0.28 * size + style.stroke_width as f32).ceil() as i32;
        let mut image = Pixmap::new(WIDTH, (text_height + pad * 2) as u32).unwrap();
        let mut letters = Pixmap::new(WIDTH, image.height()).unwrap();
        let x_offset = (WIDTH as f32 - width) / 2.;
        let y_offset = pad as f32 - (height - HEIGHT as f32).max(0.);
        for run in buffer.layout_runs() {
            if run.line_top + run.line_height + y_offset < 0. {
                continue;
            }
            for glyph in run.glyphs {
                let byte = line_offsets[run.line_i] + glyph.start;
                let index = starts.partition_point(|&i| i <= byte).saturating_sub(1);
                let path = &mut paths[index];
                let g = glyph.physical((x_offset, y_offset + run.line_y), 1.);
                let x = g.x as f32 + g.cache_key.x_bin.as_float();
                let y = g.y as f32;
                if let Some(commands) = cache
                    .get_outline_commands(fonts, g.cache_key)
                    .filter(|path| !path.is_empty())
                {
                    for cmd in commands {
                        match *cmd {
                            Command::MoveTo(a) => path.move_to(x + a.x, y - a.y),
                            Command::LineTo(a) => path.line_to(x + a.x, y - a.y),
                            Command::QuadTo(a, b) => {
                                path.quad_to(x + a.x, y - a.y, x + b.x, y - b.y)
                            }
                            Command::CurveTo(a, b, c) => {
                                path.cubic_to(x + a.x, y - a.y, x + b.x, y - b.y, x + c.x, y - c.y)
                            }
                            Command::Close => path.close(),
                        }
                    }
                } else {
                    // Bitmap-only fonts such as Apple Color Emoji have no paths.
                    cache.with_pixels(
                        fonts,
                        g.cache_key,
                        cosmic_text::Color::rgb(255, 255, 255),
                        |dx, dy, pixel| {
                            let (x, y) = ((g.x + dx) as u32, (g.y + dy) as u32);
                            if x < WIDTH && y < letters.height() && pixel.a() > 0 {
                                let [r, g, b, a] = pixel.as_rgba();
                                letters.pixels_mut()[(y * WIDTH + x) as usize] =
                                    tiny_skia::ColorU8::from_rgba(r, g, b, a).premultiply();
                            }
                        },
                    );
                }
            }
        }
        let words: Vec<_> = paths.into_iter().map(PathBuilder::finish).collect();
        let transform = Transform::identity();
        if style.stroke_width > 0. {
            let stroke = Stroke {
                width: style.stroke_width as f32,
                line_join: LineJoin::Round,
                ..Stroke::default()
            };
            let outline = paint(&style.stroke_color, 1.);
            for path in words.iter().flatten() {
                letters.stroke_path(path, &outline, &stroke, transform, None);
            }
        }
        let fill = paint(&style.color, 1.);
        for path in words.iter().flatten() {
            letters.fill_path(path, &fill, FillRule::Winding, transform, None);
        }
        if style.background_opacity > 0. {
            background(&mut image, text_width, text_height as f32, pad, style);
        }
        if style.shadow_opacity > 0. {
            let mut mask: Vec<u32> = letters
                .pixels()
                .iter()
                .map(|p| u32::from(p.alpha()) << 24)
                .collect();
            stackblur_iter::blur_argb(
                &mut stackblur_iter::imgref::Img::new(
                    mask.as_mut_slice(),
                    WIDTH as usize,
                    image.height() as usize,
                ),
                (size * 0.12).round() as usize,
            );
            let offset = WIDTH as usize * (0.06 * size).round() as usize;
            for (dst, alpha) in image.pixels_mut().iter_mut().skip(offset).zip(mask) {
                let shadow = f64::from(alpha >> 24) * style.shadow_opacity;
                let a = f64::from(dst.alpha()) + shadow * (1. - f64::from(dst.alpha()) / 255.);
                *dst = PremultipliedColorU8::from_rgba(0, 0, 0, a.round() as u8).unwrap();
            }
        }
        image.draw_pixmap(
            0,
            0,
            letters.as_ref(),
            &PixmapPaint::default(),
            transform,
            None,
        );
        Self {
            cue,
            style,
            image,
            words,
            text_height,
            pad,
        }
    }

    fn draw(&self, frame: &mut Pixmap, y: i32, time: f64) {
        let mut opacity = self.style.opacity;
        let mut highlighted;
        let mut image = &self.image;
        match self.style.animation.as_str() {
            "fade" => {
                let distance = (time - self.cue.start_sec).min(self.cue.end_sec - time);
                opacity *= (distance / fade_edge(self.cue)).clamp(0., 1.);
            }
            "highlight" => {
                let index = highlight_index(self.cue, time, self.words.len());
                if let Some(Some(path)) = self.words.get(index) {
                    highlighted = self.image.clone();
                    highlighted.fill_path(
                        path,
                        &paint(&self.style.highlight_color, 1.),
                        FillRule::Winding,
                        Transform::identity(),
                        None,
                    );
                    image = &highlighted;
                }
            }
            _ => {}
        }
        let paint = PixmapPaint {
            opacity: opacity as f32,
            ..PixmapPaint::default()
        };
        frame.draw_pixmap(0, y, image.as_ref(), &paint, Transform::identity(), None);
    }
}

#[cfg(test)]
mod tests;
