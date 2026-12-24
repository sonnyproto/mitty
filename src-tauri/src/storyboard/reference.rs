//! Render the requested saved frame only. A temporary reference never joins
//! the project index, changes the original, or uploads anything.
use super::{checked_image, Frame, Mark, Storyboard, Tool};
use crate::{media, project, worker::ProjectRuntime};
use std::{
    fs::{self, File},
    io::{BufWriter, Cursor, Seek},
    path::{Path, PathBuf},
    time::Duration,
};
use tiny_skia::{FillRule, LineCap, LineJoin, Paint, PathBuilder, Pixmap, Stroke, Transform};

const OUTPUT: &str = "reference.png";
const TTL: Duration = Duration::from_secs(24 * 60 * 60);

fn temporary_directory(root: &Path) -> Result<tempfile::TempDir, String> {
    let cache = dirs::cache_dir().ok_or("Missing user cache")?;
    let cache = dunce::canonicalize(cache).map_err(|e| e.to_string())?;
    let base = cache.join("mitty-storyboard-v1");
    if base.is_symlink() || base.starts_with(dunce::canonicalize(root).map_err(|e| e.to_string())?)
    {
        return Err("A private reference folder outside the project is required.".into());
    }
    let mut builder = fs::DirBuilder::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    if let Err(e) = builder.create(&base) {
        if e.kind() != std::io::ErrorKind::AlreadyExists {
            return Err(e.to_string());
        }
    }
    let metadata = base.symlink_metadata().map_err(|e| e.to_string())?;
    if !metadata.is_dir() {
        return Err("Invalid storyboard reference folder.".into());
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if metadata.mode() & 0o077 != 0 {
            return Err("Storyboard reference folder must be private.".into());
        }
    }
    // Only expire our specifically named PNG. Never recursively remove a
    // directory, follow a redirected entry or touch a user's adjacent files.
    for entry in fs::read_dir(&base).map_err(|e| e.to_string())?.flatten() {
        if !entry.file_name().to_string_lossy().starts_with("shot-")
            || !entry.file_type().is_ok_and(|ft| ft.is_dir())
        {
            continue;
        }
        let png = entry.path().join(OUTPUT);
        if png.symlink_metadata().is_ok_and(|m| {
            m.is_file()
                && m.modified()
                    .is_ok_and(|t| t.elapsed().is_ok_and(|age| age >= TTL))
        }) {
            let _ = fs::remove_file(png);
            let _ = fs::remove_dir(entry.path());
        }
    }
    tempfile::Builder::new()
        .prefix("shot-")
        .tempdir_in(base)
        .map_err(|e| e.to_string())
}

fn fingerprint(file: &mut File) -> Result<blake3::Hash, String> {
    let mut hash = blake3::Hasher::new();
    hash.update_reader(&mut *file).map_err(|e| e.to_string())?;
    file.rewind().map_err(|e| e.to_string())?;
    Ok(hash.finalize())
}

fn decode(file: File, path: &Path) -> Result<Pixmap, String> {
    let codec = match path
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase()
        .as_str()
    {
        "jpg" | "jpeg" => "mjpeg",
        "png" => "png",
        "tif" | "tiff" => "tiff",
        "bmp" => "bmp",
        "webp" => "webp",
        _ => return Err("Unsupported storyboard image.".into()),
    };
    // Give FFmpeg only the already validated file descriptor. Force a still
    // decoder so a renamed playlist cannot reference other files or URLs.
    let size = file.metadata().map_err(|e| e.to_string())?.len();
    let out = media::quiet_cmd("ffmpeg")
        .into_std()
        .args([
            "-v",
            "error",
            "-nostdin",
            "-protocol_whitelist",
            "pipe",
            "-max_pixels",
            "100000000",
            "-f",
            "image2pipe",
            "-c:v",
            codec,
            "-frame_size",
        ])
        .arg(size.to_string())
        .args([
            "-i",
            "pipe:0",
            "-frames:v",
            "1",
            "-pix_fmt",
            "rgba",
            "-c:v",
            "png",
            "-compression_level",
            "1",
            "-f",
            "image2pipe",
            "pipe:1",
        ])
        .stdin(file)
        .output()
        .map_err(|e| format!("Cannot decode storyboard image: {e}"))?;
    if !out.status.success() {
        return Err(format!(
            "Cannot decode storyboard image: {}",
            String::from_utf8_lossy(&out.stderr).trim()
        ));
    }
    let mut decoder = png::Decoder::new(Cursor::new(out.stdout))
        .read_info()
        .map_err(|e| e.to_string())?;
    let (width, height) = decoder.info().size();
    let mut canvas = Pixmap::new(width, height).ok_or("Invalid storyboard image dimensions")?;
    let frame = decoder
        .next_frame(canvas.data_mut())
        .map_err(|e| e.to_string())?;
    if frame.color_type != png::ColorType::Rgba || frame.bit_depth != png::BitDepth::Eight {
        return Err("Unexpected storyboard pixel format".into());
    }
    // Flatten transparency against white to give the model an opaque image.
    for pixel in canvas.data_mut().chunks_exact_mut(4) {
        let a = u32::from(pixel[3]);
        if a != 255 {
            for value in &mut pixel[..3] {
                *value = ((u32::from(*value) * a + 127) / 255 + 255 - a) as u8;
            }
            pixel[3] = 255;
        }
    }
    Ok(canvas)
}

fn draw(canvas: &mut Pixmap, mark: &Mark) {
    let (width, height) = (canvas.width() as f32, canvas.height() as f32);
    let unit = width / 640.0;
    let brush = mark.width.unwrap_or(4.0) as f32;
    let stroke = Stroke {
        width: brush * unit,
        line_cap: LineCap::Round,
        line_join: LineJoin::Round,
        ..Stroke::default()
    };
    let mut paint = Paint::default();
    let rgb = u32::from_str_radix(&mark.color[1..], 16).expect("validated brush color");
    paint.set_color_rgba8((rgb >> 16) as u8, (rgb >> 8) as u8, rgb as u8, 255);
    let point = |[x, y]: [f64; 2]| (x as f32 * width, y as f32 * height);
    let (x, y) = point(mark.points[0]);
    if mark.points.iter().all(|&p| point(p) == (x, y)) {
        if let Some(dot) = PathBuilder::from_circle(x, y, stroke.width / 2.0) {
            canvas.fill_path(&dot, &paint, FillRule::Winding, Transform::identity(), None);
        }
        return;
    }
    let mut path = PathBuilder::new();
    path.move_to(x, y);
    for &p in &mark.points[1..] {
        let (x, y) = point(p);
        path.line_to(x, y);
    }
    if mark.tool == Tool::Arrow {
        let (tx, ty) = point(*mark.points.last().unwrap());
        let (px, py) = mark
            .points
            .iter()
            .rev()
            .copied()
            .map(point)
            .find(|(ax, ay)| (tx - ax).hypot(ty - ay) >= 12.0 * unit)
            .unwrap_or((x, y));
        if (tx, ty) != (px, py) {
            let angle = (ty - py).atan2(tx - px);
            let length = (12.0 + brush * 2.0) * unit;
            let wing = |a: f32| (tx - length * a.cos(), ty - length * a.sin());
            let (lx, ly) = wing(angle - std::f32::consts::FRAC_PI_6);
            let (rx, ry) = wing(angle + std::f32::consts::FRAC_PI_6);
            path.move_to(lx, ly);
            path.line_to(tx, ty);
            path.line_to(rx, ry);
        }
    }
    if let Some(path) = path.finish() {
        canvas.stroke_path(&path, &paint, &stroke, Transform::identity(), None);
    }
}

fn encode(path: &Path, canvas: &Pixmap) -> Result<(), png::EncodingError> {
    let mut encoder = png::Encoder::new(
        BufWriter::new(File::create_new(path)?),
        canvas.width(),
        canvas.height(),
    );
    encoder.set_color(png::ColorType::Rgba);
    encoder.set_compression(png::Compression::Fast);
    let mut writer = encoder.write_header()?;
    writer.write_image_data(canvas.data())?;
    writer.finish()
}

impl ProjectRuntime {
    pub fn prepare_storyboard_reference(
        &self,
        episode_id: Option<&str>,
        act_id: Option<&str>,
        shot_id: &str,
        frame: Frame,
        expected: Option<&str>,
    ) -> Result<PathBuf, String> {
        let guard = self.edit_lock()?;
        let ep = self.resolve_episode(episode_id, None)?;
        let act = project::act(&ep, act_id)?;
        let act_dir = project::act_dir(&ep, act);
        let board = Storyboard::read(&self.root, &ep, act)?;
        let revision = board.revision();
        project::check_expected(&revision, expected)?;
        let shot = board
            .document
            .shots
            .iter()
            .find(|s| s.id == shot_id)
            .ok_or("Storyboard shot not found.")?;
        let rel = match frame {
            Frame::Start => &shot.image_path,
            Frame::End => &shot.end_image_path,
        }
        .as_deref()
        .ok_or("This storyboard frame has no image.")?;
        let source = checked_image(self, &act_dir, rel)?;
        let mut file = File::open(&source).map_err(|e| e.to_string())?;
        drop(guard);

        let original = fingerprint(&mut file)?;
        let mut canvas = decode(file, &source)?;
        for mark in shot.marks.iter().filter(|m| m.frame == frame) {
            draw(&mut canvas, mark);
        }
        let temp = temporary_directory(&self.root)?;
        let output = temp.path().join(OUTPUT);
        encode(&output, &canvas).map_err(|e| e.to_string())?;

        // A slow render must not publish an obsolete or newly rejected frame.
        let _guard = self.edit_lock()?;
        project::check_expected(
            &Storyboard::read(&self.root, &ep, act)?.revision(),
            Some(&revision),
        )?;
        let current = checked_image(self, &act_dir, rel)?;
        let mut file = File::open(current).map_err(|e| e.to_string())?;
        if fingerprint(&mut file)? != original {
            return Err("revision conflict: the source image changed during preparation".into());
        }
        let _ = temp.keep();
        Ok(output)
    }
}
