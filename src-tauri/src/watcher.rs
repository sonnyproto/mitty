use crate::manifest;
use crate::media;
use notify::RecursiveMode;
use notify_debouncer_mini::{new_debouncer, DebouncedEventKind, Debouncer};
use std::path::{Path, PathBuf};
use std::time::Duration;
use tokio::sync::mpsc;

#[derive(Debug, Clone)]
pub enum WatchSignal {
    Media(PathBuf),
    Srt(PathBuf),
    BoardManifest,
    CutManifest,
    Draft,
    Ideas,
    Storyboard,
    Memory,
    Structure,
}

pub struct ProjectWatcher {
    _debouncer: Debouncer<notify::RecommendedWatcher>,
}

impl ProjectWatcher {
    pub fn start(
        project_root: PathBuf,
        tx: mpsc::UnboundedSender<WatchSignal>,
    ) -> Result<Self, String> {
        let root_for_cb = project_root.clone();
        let memory = project_root.join(crate::notes::DIR);
        let legacy = project_root.join(crate::notes::LEGACY);
        let root_description = project_root.join(crate::descriptions::ROOT_FILE);
        let board_file = manifest::board_path(&project_root);

        let mut debouncer = new_debouncer(
            Duration::from_millis(350),
            move |res: Result<Vec<notify_debouncer_mini::DebouncedEvent>, notify::Error>| {
                let Ok(events) = res else { return };
                let mut seen_memory = false;
                let mut seen_board = false;
                let mut seen_cut = false;
                let mut seen_draft = false;
                let mut seen_ideas = false;
                let mut seen_storyboard = false;
                let mut seen_structure = false;
                let mut seen_paths = std::collections::HashSet::new();

                for ev in events {
                    if !matches!(
                        ev.kind,
                        DebouncedEventKind::Any | DebouncedEventKind::AnyContinuous
                    ) {
                        continue;
                    }
                    let path = ev.path;
                    if path.starts_with(&memory)
                        || path == legacy
                        || path == root_description
                        || (path.ends_with(crate::descriptions::FILE)
                            && (path.starts_with(root_for_cb.join("episodes"))
                                || path.starts_with(root_for_cb.join("acts"))))
                        || (path.starts_with(root_for_cb.join("assets"))
                            && path.ends_with(crate::profiles::FILE))
                    {
                        if !seen_memory {
                            seen_memory = true;
                            let _ = tx.send(WatchSignal::Memory);
                        }
                        continue;
                    }
                    if path == board_file {
                        if !seen_board {
                            seen_board = true;
                            let _ = tx.send(WatchSignal::BoardManifest);
                        }
                        continue;
                    }
                    if path.ends_with(crate::location_tags::TAG_FILE)
                        || path.ends_with(crate::location_tags::ID_FILE)
                    {
                        if !seen_structure {
                            seen_structure = true;
                            let _ = tx.send(WatchSignal::Structure);
                        }
                        continue;
                    }
                    if path.ends_with("acts/order.json") {
                        if !seen_structure {
                            seen_structure = true;
                            let _ = tx.send(WatchSignal::Structure);
                        }
                        if !seen_cut {
                            seen_cut = true;
                            let _ = tx.send(WatchSignal::CutManifest);
                        }
                        continue;
                    }
                    if path.file_name().and_then(|n| n.to_str()) == Some("cut.yaml") {
                        if !seen_cut {
                            seen_cut = true;
                            let _ = tx.send(WatchSignal::CutManifest);
                        }
                        continue;
                    }
                    if path == root_for_cb.join(crate::ideas::FILE) {
                        if !seen_ideas {
                            seen_ideas = true;
                            let _ = tx.send(WatchSignal::Ideas);
                        }
                        continue;
                    }
                    if path.ends_with(crate::storyboard::FILE) {
                        if !seen_storyboard {
                            seen_storyboard = true;
                            let _ = tx.send(WatchSignal::Storyboard);
                        }
                        continue;
                    }
                    if path.file_name().and_then(|n| n.to_str()) == Some("draft.md") {
                        if !seen_draft {
                            seen_draft = true;
                            let _ = tx.send(WatchSignal::Draft);
                        }
                        continue;
                    }

                    let Ok(rel) = path.strip_prefix(&root_for_cb) else {
                        continue;
                    };
                    if media::should_ignore_path(rel) {
                        continue;
                    }
                    if path
                        .extension()
                        .and_then(|e| e.to_str())
                        .map(|e| e.eq_ignore_ascii_case("srt"))
                        .unwrap_or(false)
                    {
                        if seen_paths.insert(path.clone()) {
                            let _ = tx.send(WatchSignal::Srt(path));
                        }
                        continue;
                    }
                    if path.is_dir() {
                        if !seen_structure {
                            seen_structure = true;
                            let _ = tx.send(WatchSignal::Structure);
                        }
                        continue;
                    }
                    if media::classify_media(&path).is_some() && seen_paths.insert(path.clone()) {
                        let _ = tx.send(WatchSignal::Media(path));
                    }
                }
            },
        )
        .map_err(|e| format!("failed to initialize file watcher: {e}"))?;

        debouncer
            .watcher()
            .watch(Path::new(&project_root), RecursiveMode::Recursive)
            .map_err(|e| format!("failed to watch project root: {e}"))?;

        Ok(Self {
            _debouncer: debouncer,
        })
    }
}
