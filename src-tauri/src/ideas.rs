//! A project-wide scratch space. Media originals have their own lifetime so
//! removing a card (including the last copy) remains undoable.
use crate::{manifest, media, models::Asset, project, worker::ProjectRuntime};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashSet,
    fs,
    io::{ErrorKind, Write},
    path::{Path, PathBuf},
    sync::Arc,
};

pub(crate) const FILE: &str = "ideas/boards.json";
const MEDIA: &str = "ideas/media";

pub(crate) fn is_media(path: &str) -> bool {
    path.starts_with("ideas/media/")
}

pub(crate) fn require_production(path: &str) -> Result<(), String> {
    if is_media(path) {
        return Err("Copy this idea to a library or an act before using it here.".into());
    }
    Ok(())
}

#[derive(Debug, Serialize)]
pub(crate) struct IdeasView {
    revision: String,
    boards: Vec<IdeaBoard>,
}

#[derive(Debug, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
struct Document {
    version: u32,
    boards: Vec<IdeaBoard>,
}

#[derive(Debug, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub(crate) struct IdeaBoard {
    id: String,
    name: String,
    cards: Vec<IdeaCard>,
    strokes: Vec<IdeaStroke>,
    links: Vec<IdeaLink>,
}

#[derive(Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct IdeaCard {
    id: String,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    text: String,
    color: String,
    media_path: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
struct IdeaStroke {
    id: String,
    color: String,
    width: f64,
    points: Vec<[f64; 2]>,
}

#[derive(Debug, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
struct IdeaLink {
    id: String,
    from: String,
    to: String,
}

fn valid_id<'a>(ids: &mut HashSet<&'a str>, id: &'a str) -> bool {
    !id.trim().is_empty() && ids.insert(id)
}

fn valid_color(color: &str) -> bool {
    color.len() == 7
        && color.starts_with('#')
        && color.as_bytes()[1..].iter().all(u8::is_ascii_hexdigit)
}

fn coordinate(n: f64) -> bool {
    n.abs() <= 10_000_000.0
}

fn validate(boards: &[IdeaBoard]) -> Result<HashSet<&str>, String> {
    if boards.is_empty() {
        return Err("Keep at least one Ideas board".into());
    }
    let mut ids = HashSet::new();
    let mut names = HashSet::new();
    let mut paths = HashSet::new();
    for board in boards {
        if !valid_id(&mut ids, &board.id)
            || board.name.trim().is_empty()
            || !names.insert(board.name.trim().to_lowercase())
        {
            return Err("Ideas boards require unique IDs and nonempty, unique names".into());
        }
        let mut cards = HashSet::new();
        for card in &board.cards {
            if !valid_id(&mut cards, &card.id)
                || !coordinate(card.x)
                || !coordinate(card.y)
                || !(0.0 < card.width && card.width <= 65536.0)
                || !(0.0 < card.height && card.height <= 65536.0)
                || !(card.color.is_empty() || valid_color(&card.color))
            {
                return Err(format!("Invalid or duplicate idea card: {}", card.id));
            }
            if let Some(rel) = card.media_path.as_deref() {
                if paths.insert(rel) {
                    project::check_relative(rel)?;
                    if !is_media(rel)
                        || media::classify_media(Path::new(rel)).is_none()
                        || media::should_ignore_path(Path::new(rel))
                    {
                        return Err(format!("Invalid Ideas media path: {rel}"));
                    }
                }
            }
        }
        let mut strokes = HashSet::new();
        for stroke in &board.strokes {
            if !valid_id(&mut strokes, &stroke.id)
                || !valid_color(&stroke.color)
                || !(1.0..=32.0).contains(&stroke.width)
                || !(1..=4096).contains(&stroke.points.len())
                || !stroke
                    .points
                    .iter()
                    .all(|[x, y]| coordinate(*x) && coordinate(*y))
            {
                return Err(format!("Invalid or duplicate idea stroke: {}", stroke.id));
            }
        }
        let mut links = HashSet::new();
        let mut edges = HashSet::new();
        for link in &board.links {
            if !valid_id(&mut links, &link.id)
                || link.from == link.to
                || !cards.contains(link.from.as_str())
                || !cards.contains(link.to.as_str())
                || !edges.insert((&link.from, &link.to))
            {
                return Err(format!("Invalid or duplicate idea link: {}", link.id));
            }
        }
    }
    Ok(paths)
}

fn read(path: &Path) -> Result<Option<Vec<u8>>, String> {
    match fs::read(path) {
        Ok(bytes) => Ok(Some(bytes)),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(None),
        Err(e) => Err(format!("Cannot read {}: {e}", path.display())),
    }
}

impl ProjectRuntime {
    pub(crate) fn ideas(
        &self,
        change: Option<(Vec<IdeaBoard>, Option<&str>)>,
    ) -> Result<IdeasView, String> {
        let _guard = self.edit_lock()?;
        let path = project::inside(&self.root, FILE)?;
        let original = read(&path)?;
        let mut doc = match &original {
            Some(bytes) => {
                serde_json::from_slice(bytes).map_err(|e| format!("Cannot parse {FILE}: {e}"))?
            }
            None => Document {
                version: 1,
                boards: vec![IdeaBoard {
                    id: "inbox".into(),
                    name: "Inbox".into(),
                    cards: vec![],
                    strokes: vec![],
                    links: vec![],
                }],
            },
        };
        if doc.version != 1 {
            return Err(format!(
                "Unsupported Ideas document version {}",
                doc.version
            ));
        }
        let existing = validate(&doc.boards)?;
        let mut revision = project::revision(&(path.to_string_lossy(), &doc));
        if let Some((boards, expected)) = change {
            project::check_expected(&revision, expected)?;
            if boards != doc.boards {
                // Existing missing originals can still be moved or annotated.
                for rel in validate(&boards)?.difference(&existing) {
                    if !project::inside(&self.root, rel)?.is_file() {
                        return Err(format!("Missing Ideas media: {rel}"));
                    }
                }
                doc.boards = boards;
                let bytes = serde_json::to_vec(&doc).map_err(|e| e.to_string())?;
                fs::create_dir_all(path.parent().unwrap()).map_err(|e| e.to_string())?;
                if read(&project::inside(&self.root, FILE)?)? != original {
                    return Err("revision conflict: reread Ideas before editing".into());
                }
                manifest::atomic_write(&path, &bytes)?;
                revision = project::revision(&(path.to_string_lossy(), &doc));
            }
        }
        Ok(IdeasView {
            revision,
            boards: doc.boards,
        })
    }

    pub(crate) fn import_ideas(self: &Arc<Self>, paths: &[PathBuf]) -> Result<Vec<Asset>, String> {
        let _guard = self.edit_lock()?;
        let dir = project::inside(&self.root, MEDIA)?;
        let sources = paths
            .iter()
            .map(|path| {
                let src =
                    dunce::canonicalize(path).map_err(|e| format!("{}: {e}", path.display()))?;
                let name = src
                    .file_name()
                    .and_then(|n| n.to_str())
                    .ok_or("Invalid Ideas filename")?;
                project::check_name(name)?;
                if !src.is_file() || media::classify_media(&src).is_none() {
                    return Err(format!("Unsupported Ideas file: {}", path.display()));
                }
                Ok(src)
            })
            .collect::<Result<Vec<_>, String>>()?;
        let mut added = Vec::new();
        for src in sources {
            if src.parent() == Some(&dir) {
                added.push(format!(
                    "{MEDIA}/{}",
                    src.file_name().unwrap().to_string_lossy()
                ));
            } else {
                added.extend(project::import(&self.root, MEDIA, &[src])?);
            }
        }
        self.index_imports(added)
    }

    pub(crate) fn paste_idea_image(
        self: &Arc<Self>,
        bytes: &[u8],
        extension: &str,
    ) -> Result<Vec<Asset>, String> {
        let ext = extension.trim_start_matches('.').to_ascii_lowercase();
        let matches = match ext.as_str() {
            "png" => bytes.starts_with(b"\x89PNG\r\n\x1a\n"),
            "jpeg" | "jpg" => bytes.starts_with(&[255, 216, 255]),
            "webp" => bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP"),
            "bmp" => bytes.starts_with(b"BM"),
            "tiff" | "tif" => bytes.starts_with(b"II*\0") || bytes.starts_with(b"MM\0*"),
            _ => false,
        };
        if !matches {
            return Err("Unsupported clipboard image or mismatched extension".into());
        }
        let _guard = self.edit_lock()?;
        let dir = project::inside(&self.root, MEDIA)?;
        fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let rel = format!("{MEDIA}/Paste-{}.{}", uuid::Uuid::new_v4(), ext);
        let mut tmp = tempfile::NamedTempFile::new_in(dir).map_err(|e| e.to_string())?;
        tmp.write_all(bytes).map_err(|e| e.to_string())?;
        tmp.persist_noclobber(project::inside(&self.root, &rel)?)
            .map_err(|e| e.to_string())?;
        self.index_imports(vec![rel])
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use tempfile::{tempdir, TempDir};

    fn fixture() -> (TempDir, Arc<ProjectRuntime>) {
        let tmp = tempdir().unwrap();
        let root = dunce::canonicalize(tmp.path()).unwrap();
        let lease = ProjectRuntime::try_lease(&root).unwrap().unwrap();
        let rt = ProjectRuntime::open(root, None, lease).unwrap();
        (tmp, rt)
    }

    fn board() -> IdeaBoard {
        serde_json::from_value(json!({"id":"work","name":"Work","links":[],"strokes":[],
            "cards":[{"id":"n","x":0,"y":0,"width":220,"height":170,"color":"#eaedbb","text":"Hello"}]
        })).unwrap()
    }

    #[test]
    fn rejects_invalid_geometry_paths_and_graph_without_writing() {
        let (_tmp, rt) = fixture();
        let invalid = |boards| assert!(rt.ideas(Some((boards, None))).is_err());
        invalid(vec![]);
        let mut second = board();
        second.id = "other".into();
        second.name = "  WORK".into();
        invalid(vec![board(), second]);
        let mut b = board();
        b.cards[0].x = f64::NAN;
        invalid(vec![b]);
        for path in [
            "ideas/media/../a.png",
            "other/a.png",
            "ideas/media/missing.png",
            "ideas/media/foo.txt",
        ] {
            let mut b = board();
            b.cards[0].media_path = Some(path.into());
            invalid(vec![b]);
        }
        for to in ["n", "absent"] {
            let mut b = board();
            b.links.push(IdeaLink {
                id: "l".into(),
                from: "n".into(),
                to: to.into(),
            });
            invalid(vec![b]);
        }
        assert!(!rt.root.join("ideas").exists());
    }

    #[test]
    fn paste_indexes_immediately_and_preserves_offline_cards() {
        let (_tmp, rt) = fixture();
        let image = b"\x89PNG\r\n\x1a\n";
        assert!(rt.paste_idea_image(image, "../png").is_err());
        assert!(rt.paste_idea_image(image, "jpg").is_err());
        let asset = rt.paste_idea_image(image, "png").unwrap().remove(0);
        let source = rt.root.join(&asset.rel_path);
        assert_eq!(fs::read(&source).unwrap(), image);
        let imported = rt.import_ideas(std::slice::from_ref(&source)).unwrap();
        assert_eq!(imported[0].id, asset.id);
        assert_eq!(rt.snapshot().unwrap().assets.len(), 1);
        assert!(!manifest::board_path(&rt.root).exists());
        let mut b = board();
        b.cards[0].media_path = Some(asset.rel_path);
        let mut saved = rt.ideas(Some((vec![b], None))).unwrap();
        fs::remove_file(source).unwrap();
        saved.boards[0].cards[0].text.push('!');
        rt.ideas(Some((saved.boards, Some(&saved.revision))))
            .unwrap();
        assert_eq!(rt.ideas(None).unwrap().boards[0].cards[0].text, "Hello!");
    }

    #[test]
    fn preserves_newer_or_damaged_files() {
        let (_tmp, rt) = fixture();
        let file = rt.root.join(FILE);
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        for data in [
            "unfinished",
            r#"{"version":2,"boards":[]}"#,
            r#"{"version":1,"boards":[],"unknown":1}"#,
        ] {
            fs::write(&file, data).unwrap();
            assert!(rt.ideas(Some((vec![board()], None))).is_err());
            assert_eq!(fs::read_to_string(&file).unwrap(), data);
        }
    }

    // Exercise the real desktop watcher on macOS, including the first
    // atomic save and first new media directory in an older project.
    #[cfg(target_os = "macos")]
    #[test]
    fn first_save_and_import_reach_the_watcher() {
        use crate::watcher::{ProjectWatcher, WatchSignal};
        use std::time::{Duration, Instant};
        let (_tmp, rt) = fixture();
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
        let _watcher = ProjectWatcher::start(rt.root.clone(), tx).unwrap();
        rt.ideas(Some((vec![board()], None))).unwrap();
        let source = tempdir().unwrap();
        let media = source.path().join("test.mp4");
        fs::write(&media, b"test").unwrap();
        let asset = rt.import_ideas(&[media]).unwrap().remove(0);
        let mut document_seen = false;
        let mut media_seen = false;
        let deadline = Instant::now() + Duration::from_secs(5);
        while Instant::now() < deadline && !(document_seen && media_seen) {
            match rx.try_recv() {
                Ok(WatchSignal::Ideas) => document_seen = true,
                Ok(WatchSignal::Media(path)) if path == rt.root.join(&asset.rel_path) => {
                    media_seen = true
                }
                Ok(_) => (),
                Err(_) => std::thread::sleep(Duration::from_millis(20)),
            }
        }
        assert!(
            document_seen && media_seen,
            "Ideas event: {document_seen}, media event: {media_seen}"
        );
    }

    #[cfg(unix)]
    #[test]
    fn rejects_redirected_storage() {
        let (_tmp, rt) = fixture();
        let other = tempdir().unwrap();
        std::os::unix::fs::symlink(other.path(), rt.root.join("ideas")).unwrap();
        assert!(rt.ideas(Some((vec![board()], None))).is_err());
        assert!(rt.paste_idea_image(b"\x89PNG\r\n\x1a\n", "png").is_err());
        assert_eq!(fs::read_dir(other.path()).unwrap().count(), 0);
    }
}
