//! Project memory is an ordinary directory. Listing it reads names, never the notes.
use crate::{cli::MemoryAction, descriptions, manifest, profiles, project, worker::ProjectRuntime};
use serde_json::{json, Value};
use std::{
    fs,
    io::{ErrorKind, Write},
    path::{Path, PathBuf},
};
use walkdir::WalkDir;

pub const DIR: &str = "memory";
pub const LEGACY: &str = "project.md";
const STORY_GUIDE: &str = "\nAt startup, run `mitty description list` for a short overview of episodes. Read act summaries only when needed with `mitty description list -e EP`. Use `mitty description get -e EP` for the full episode description, adding `-a ACT` for an act instead. Keep project-wide context in Memory, episode and act summaries with their owners, and full scripts in act drafts.\n";
const SUBTITLE_GUIDE: &str = "\nWhen you generate or import a video or voice recording with speech, save what the characters say in the same step. Write an SRT file with one cue per spoken phrase, using the approved wording and the timing of the audio in use. Save it with `mitty srt set ASSET --file captions.srt`. Mitty then shows the captions wherever that source is visible on V1. Use speech recognition to locate and check each phrase, never to replace approved wording. Recognizers stretch words across pauses, so set each start and end from where the sound actually begins and stops. If the cut already has edited subtitles, read them with `mitty cut show` and add the new cues with `mitty cut subtitles`, keeping every existing cue. Update the captions when the speech is replaced or retimed.\n";
const ALIGNMENT_GUIDE: &str = "\nUse accurate timestamps from the final recording when available. Otherwise run `mitty srt align ASSET --file approved.txt --language en` with the spoken language and one approved line per phrase. This uses local Whisper. Review the recognized words, reviewLines, extraSpeech and any long pauses before saving the proposed content with `mitty srt set` and the returned --expect revision. If content is null, check the recording and correct the timing by hand. Independent A2 voices also supply captions. For translations, read `mitty cut show -c CLIP`, label the original with `mitty cut subtitle-primary-language en -c CLIP`, then write each requested language with `mitty cut subtitle-language ja TRACK_JSON -c CLIP`. Use the actual language codes, preserve cue timings and existing translations, and recheck them after a change of voice or timing.\n";
const MEMORY_GUIDE: &str = "# Mitty project\n\nProject memory lives in `memory/`. Before creative work, list the file names with `mitty memory list` or inspect the folder. Read only the notes relevant to the current task. Keep confirmed decisions distinct from tentative ideas. When asked to remember something, update the relevant Markdown note or create a small new one. Keep act drafts in their own act folders.\n";
const REFERENCE_GUIDE: &str = "\nBefore generating a video, run `mitty asset list --references` from the project root. Optionally scope it with `--character NAME`, `--location NAME` or `--prop NAME`. Use only the returned `relPath` values for library images. Never fall back to a directory scan, an earlier list or a path in a note. An empty list means there are no approved images for that scope. If the query fails, resolve it before using library images.\n";
const OLD_CODEX: &str = "# Mitty project\n\nBefore doing creative work in this project, read [project.md](project.md). Use it as the shared creative reference across episodes. Keep tentative ideas separate from confirmed decisions.\n";
const OLD_CLAUDE: &str = "# Mitty project\n\nUse the following project bible as the shared creative reference across episodes. Keep tentative ideas separate from confirmed decisions.\n\n@project.md\n";

// Never truncate or merge somebody else's project instructions. Only write
// absent files, atomically. A racing creator owns their version.
pub(crate) fn create_missing(root: &Path, name: &str, content: &str) -> Result<(), String> {
    let dst = root.join(name);
    if dst.symlink_metadata().is_ok() {
        return Ok(());
    }
    let mut tmp = tempfile::NamedTempFile::new_in(root).map_err(|e| e.to_string())?;
    tmp.write_all(content.as_bytes())
        .map_err(|e| e.to_string())?;
    match tmp.persist_noclobber(&dst) {
        Ok(_) => Ok(()),
        Err(e) if e.error.kind() == ErrorKind::AlreadyExists => Ok(()),
        Err(e) => Err(format!("cannot create {name}: {e}")),
    }
}

fn guides(root: &Path) -> [(&'static str, &'static str); 2] {
    let codex = if root.join("AGENTS.override.md").symlink_metadata().is_ok() {
        "AGENTS.override.md"
    } else {
        "AGENTS.md"
    };
    let claude = if root.join("CLAUDE.md").symlink_metadata().is_err()
        && (root.join(".claude").is_symlink()
            || root.join(".claude/CLAUDE.md").symlink_metadata().is_ok())
    {
        ".claude/CLAUDE.md"
    } else {
        "CLAUDE.md"
    };
    [(codex, OLD_CODEX), (claude, OLD_CLAUDE)]
}

fn ensure_guides(root: &Path) -> Result<(), String> {
    let references = format!("{MEMORY_GUIDE}{REFERENCE_GUIDE}");
    let previous = format!("{references}{STORY_GUIDE}");
    let captions = format!("{previous}{SUBTITLE_GUIDE}");
    let guide = format!("{captions}{ALIGNMENT_GUIDE}");
    for (name, old_template) in guides(root) {
        if !matches!(name, "AGENTS.md" | "CLAUDE.md") {
            continue;
        }
        let path = root.join(name);
        // Only replace byte-for-byte copies of the previous Mitty templates.
        if !path.is_symlink()
            && path.is_file()
            && fs::read(&path).is_ok_and(|bytes| {
                bytes == old_template.as_bytes()
                    || bytes == MEMORY_GUIDE.as_bytes()
                    || bytes == references.as_bytes()
                    || bytes == previous.as_bytes()
                    || bytes == captions.as_bytes()
            })
        {
            manifest::atomic_write(&path, guide.as_bytes())?;
        } else {
            create_missing(root, name, &guide)?;
        }
    }
    Ok(())
}

fn unlinked(root: &Path) -> Vec<&'static str> {
    guides(root)
        .into_iter()
        .filter_map(|(name, _)| {
            if name.starts_with(".claude/") && root.join(".claude").is_symlink() {
                return Some(name);
            }
            let mut file = root.join(name);
            // A shared root guide is the sole allowed alias. Read the known
            // project path directly, without following arbitrary link chains.
            if name == "CLAUDE.md"
                && fs::read_link(&file).is_ok_and(|target| {
                    target.as_os_str() == "AGENTS.md"
                        || (target.is_absolute()
                            && target.as_os_str() == root.join("AGENTS.md").as_os_str())
                })
            {
                file = root.join("AGENTS.md");
            }
            let linked = file.symlink_metadata().is_ok_and(|meta| meta.is_file())
                && fs::read_to_string(file)
                    .is_ok_and(|s| s.contains("memory/") || s.contains("mitty memory"));
            (!linked).then_some(name)
        })
        .collect()
}

fn directory(root: &Path) -> Result<PathBuf, String> {
    let path = project::inside(root, DIR)?;
    if path.exists() && !path.is_dir() {
        return Err("memory must be a directory".into());
    }
    Ok(path)
}

pub fn init(root: &Path) -> Result<(), String> {
    let dir = directory(root)?;
    fs::create_dir_all(dir).map_err(|e| format!("create memory folder: {e}"))?;
    ensure_guides(root)
}

fn valid_path(rel: &str) -> Result<(), String> {
    project::check_relative(rel)?;
    for name in rel.split('/') {
        if name.trim() != name
            || name.ends_with('.')
            || name.contains(['*', '?', '"', '<', '>', '|'])
            || name.chars().any(char::is_control)
        {
            return Err(format!("invalid memory name: {name:?}"));
        }
    }
    Ok(())
}

fn is_note(rel: &str) -> bool {
    Path::new(rel)
        .extension()
        .and_then(|s| s.to_str())
        .is_some_and(|ext| {
            ["md", "markdown", "txt"]
                .iter()
                .any(|x| ext.eq_ignore_ascii_case(x))
        })
}

// Older projects keep their original file in place. Renaming it into the
// memory folder is an explicit operation. New projects never create a root note.
pub(crate) fn resolve(root: &Path, rel: &str) -> Result<PathBuf, String> {
    valid_path(rel)?;
    let path = project::inside(&directory(root)?, rel)?;
    if rel == LEGACY && !path.exists() {
        let previous = project::inside(root, LEGACY)?;
        // Old empty placeholders are absent from the tree. They must not
        // reserve this name or redirect newly created notes to the root.
        if previous
            .metadata()
            .is_ok_and(|m| m.is_file() && m.len() > 0)
        {
            return Ok(previous);
        }
    }
    Ok(path)
}

fn note_path(root: &Path, rel: &str) -> Result<PathBuf, String> {
    let file = resolve(root, rel)?;
    if !is_note(rel) {
        return Err("use a .md, .markdown or .txt note".into());
    }
    if file.exists() && !file.is_file() {
        return Err(format!("not a regular note: {rel}"));
    }
    Ok(file)
}

fn list(root: &Path, folder: Option<&str>) -> Result<Value, String> {
    let dir = directory(root)?;
    let filter = folder.filter(|s| *s != ".");
    let from = match filter {
        None => dir.clone(),
        Some(rel) => {
            valid_path(rel)?;
            let path = project::inside(&dir, rel)?;
            if !path.is_dir() {
                return Err(format!("memory folder not found: {rel}"));
            }
            path
        }
    };
    let mut entries = Vec::new();
    if from.exists() {
        let walk = WalkDir::new(&from)
            .min_depth(1)
            .follow_links(false)
            .sort_by_file_name();
        for item in walk.into_iter().filter_entry(|e| {
            !e.file_type().is_symlink()
                && e.file_name()
                    .to_str()
                    .is_some_and(|s| valid_path(s).is_ok())
        }) {
            let item = item.map_err(|e| format!("read memory directory: {e}"))?;
            let Some(path) = item.path().strip_prefix(&dir).ok().and_then(Path::to_str) else {
                continue;
            };
            let path = path.replace('\\', "/");
            let kind = if item.file_type().is_dir() {
                "folder"
            } else if item.file_type().is_file() {
                if is_note(&path) {
                    "note"
                } else {
                    "file"
                }
            } else {
                continue;
            };
            entries.push(json!({"path":path, "kind":kind}));
        }
    }
    let legacy = root.join(LEGACY);
    if filter.is_none()
        && !dir.join(LEGACY).exists()
        && !legacy.is_symlink()
        && legacy.is_file()
        && legacy.metadata().is_ok_and(|m| m.len() > 0)
    {
        entries.push(json!({"path":LEGACY,"kind":"note","legacy":true}));
    }
    Ok(json!({"root":DIR, "entries":entries, "unlinked":unlinked(root)}))
}

fn document(root: &Path, rel: &str, write: Option<(&str, Option<&str>)>) -> Result<Value, String> {
    let description = rel.starts_with(descriptions::PREFIX);
    let source = if description {
        Some(descriptions::resolve(root, rel)?)
    } else if rel.starts_with(profiles::PREFIX) {
        Some(profiles::resolve(root, rel)?)
    } else {
        None
    };
    let file = match &source {
        Some(path) => project::inside(root, path)?,
        None => note_path(root, rel)?,
    };
    let mut content = manifest::read_text(&file)?;
    let mut exists = file.is_file();
    // Deleting or moving an empty file must also invalidate an open editor.
    let revision = |present: bool, text: &str| {
        if description {
            project::revision(&(rel, &source, present, text))
        } else {
            project::revision(&(rel, present, text))
        }
    };
    if let Some((text, expected)) = write {
        if expected.is_some_and(|v| v != revision(exists, &content)) {
            return Err("revision conflict: reread the note before editing".into());
        }
        if !exists || text != content {
            if source.is_none() {
                init(root)?;
            }
            if exists {
                manifest::atomic_write(&file, text.as_bytes())?;
            } else {
                let parent = file.parent().ok_or("missing memory folder")?;
                // A newly opened, empty project can have a virtual Act 01
                // with no folder until its first file is written.
                if source.is_none() || description {
                    fs::create_dir_all(parent).map_err(|e| e.to_string())?;
                }
                let mut tmp = tempfile::NamedTempFile::new_in(parent).map_err(|e| e.to_string())?;
                tmp.write_all(text.as_bytes()).map_err(|e| e.to_string())?;
                tmp.persist_noclobber(&file).map_err(|e| {
                    if e.error.kind() == ErrorKind::AlreadyExists {
                        "revision conflict: note already exists".to_owned()
                    } else {
                        e.to_string()
                    }
                })?;
            }
            exists = true;
            content = text.to_owned();
        }
    }
    let mut result = json!({"path":rel,"legacy":file == root.join(LEGACY), "content":content,
        "exists":exists,"revision":revision(exists, &content),"unlinked":unlinked(root)});
    if let Some(path) = source {
        result["source"] = json!(path);
    }
    Ok(result)
}

fn copy_files(root: &Path, files: &[PathBuf], into: Option<&str>) -> Result<(), String> {
    if files.is_empty() {
        return Err("choose at least one file".into());
    }
    let dir = directory(root)?;
    let into = into.filter(|s| *s != ".");
    let target = match into {
        None => dir,
        Some(path) => {
            valid_path(path)?;
            let dest = project::inside(&dir, path)?;
            if !dest.is_dir() {
                return Err(format!("memory folder not found: {path}"));
            }
            dest
        }
    };
    let mut names = std::collections::HashSet::new();
    let mut paths = Vec::new();
    // Check every destination before starting the batch. Stage complete copies
    // beside their destinations so a failed read cannot leave a partial note.
    for source in files {
        if !source.is_absolute() || !source.is_file() {
            return Err(format!("not a file: {}", source.display()));
        }
        let name = source
            .file_name()
            .and_then(|s| s.to_str())
            .ok_or("missing file name")?;
        let rel = into.map_or_else(|| name.to_owned(), |folder| format!("{folder}/{name}"));
        let dst = resolve(root, &rel)?;
        if dst.exists() || !names.insert(name.to_lowercase()) {
            return Err(format!("memory entry already exists: {rel}"));
        }
        paths.push(dst);
    }
    init(root)?;
    let mut copies = Vec::new();
    for source in files {
        let mut input = fs::File::open(source).map_err(|e| e.to_string())?;
        let mut tmp = tempfile::NamedTempFile::new_in(&target).map_err(|e| e.to_string())?;
        std::io::copy(&mut input, &mut tmp).map_err(|e| e.to_string())?;
        copies.push(tmp);
    }
    for (tmp, dst) in copies.into_iter().zip(paths) {
        tmp.persist_noclobber(dst)
            .map_err(|e| format!("import memory file: {e}"))?;
    }
    Ok(())
}

// Reveal attachments in the OS file manager. Never run or open a file directly.
fn reveal(root: &Path, rel: &str) -> Result<(), String> {
    let path = if rel == "." {
        directory(root)?
    } else {
        resolve(root, rel)?
    };
    if !path.is_file() && !path.is_dir() {
        return Err("memory entry not found".into());
    }
    reveal_in_file_manager(&path)
}

pub(crate) fn reveal_in_file_manager(path: &Path) -> Result<(), String> {
    let path = dunce::canonicalize(path).map_err(|e| e.to_string())?;
    #[cfg(target_os = "macos")]
    let mut command = {
        let mut command = std::process::Command::new("/usr/bin/open");
        if path.is_file() {
            command.arg("-R");
        }
        command.arg(&path);
        command
    };
    #[cfg(target_os = "windows")]
    let mut command = {
        let mut command = std::process::Command::new("explorer.exe");
        if path.is_file() {
            command.arg("/select,");
        }
        command.arg(&path);
        command
    };
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    let mut command = {
        let mut command = std::process::Command::new("xdg-open");
        command.arg(if path.is_file() {
            path.parent().ok_or("missing folder")?
        } else {
            &path
        });
        command
    };
    let mut child = command
        .spawn()
        .map_err(|e| format!("open file manager: {e}"))?;
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(())
}

impl ProjectRuntime {
    pub fn memory(&self, request: &MemoryAction) -> Result<Value, String> {
        let _guard = self.edit_lock()?;
        let root = &self.root;
        match request {
            MemoryAction::List { path } => return list(root, path.as_deref()),
            MemoryAction::Get { path } => return document(root, path, None),
            MemoryAction::Set { path, input } => {
                return document(root, path, Some((input.value()?, input.expect.as_deref())));
            }
            MemoryAction::Create { path } => {
                if note_path(root, path)?.exists() {
                    return Err(format!("memory entry already exists: {path}"));
                }
                return document(root, path, Some(("", None)));
            }
            MemoryAction::Mkdir { path } => {
                let dest = resolve(root, path)?;
                if dest.exists() {
                    return Err(format!("memory entry already exists: {path}"));
                }
                init(root)?;
                fs::create_dir_all(&dest).map_err(|e| format!("create memory folder: {e}"))?;
            }
            MemoryAction::Import { files, into } => copy_files(root, files, into.as_deref())?,
            MemoryAction::Reveal { path } => {
                reveal(root, path)?;
                return Ok(json!({"path":path}));
            }
            MemoryAction::Rename { old, new } => {
                let src = resolve(root, old)?;
                let dst = resolve(root, new)?;
                if src.is_file() {
                    if is_note(old) != is_note(new) {
                        return Err("keep the file type when renaming".into());
                    }
                } else if !src.is_dir() {
                    return Err(format!("memory entry not found: {old}"));
                }
                if dst.exists() {
                    return Err(format!("memory entry already exists: {new}"));
                }
                if dst.starts_with(&src) {
                    return Err("cannot move a folder inside itself".into());
                }
                init(root)?;
                fs::rename(src, dst).map_err(|e| format!("rename memory entry: {e}"))?;
            }
        }
        list(root, None)
    }
}

#[test]
fn upgrade_only_known_mitty_templates() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    fs::write(root.join("AGENTS.md"), OLD_CODEX).unwrap();
    fs::write(root.join("CLAUDE.md"), OLD_CLAUDE).unwrap();
    init(root).unwrap();
    for name in ["AGENTS.md", "CLAUDE.md"] {
        let previous = format!("{MEMORY_GUIDE}{REFERENCE_GUIDE}{STORY_GUIDE}");
        let captions = format!("{previous}{SUBTITLE_GUIDE}");
        let expected = format!("{captions}{ALIGNMENT_GUIDE}");
        assert_eq!(fs::read_to_string(root.join(name)).unwrap(), expected);
        fs::write(root.join(name), MEMORY_GUIDE).unwrap();
        init(root).unwrap();
        assert_eq!(fs::read_to_string(root.join(name)).unwrap(), expected);
        fs::write(root.join(name), format!("{MEMORY_GUIDE}{REFERENCE_GUIDE}")).unwrap();
        init(root).unwrap();
        assert_eq!(fs::read_to_string(root.join(name)).unwrap(), expected);
        fs::write(root.join(name), &captions).unwrap();
        init(root).unwrap();
        assert_eq!(fs::read_to_string(root.join(name)).unwrap(), expected);
        fs::write(root.join(name), &previous).unwrap();
        init(root).unwrap();
        assert_eq!(fs::read_to_string(root.join(name)).unwrap(), expected);
    }
    let custom = format!("{OLD_CODEX}My instructions");
    fs::write(root.join("AGENTS.md"), &custom).unwrap();
    init(root).unwrap();
    assert_eq!(fs::read_to_string(root.join("AGENTS.md")).unwrap(), custom);
}

#[cfg(unix)]
#[test]
fn only_a_direct_shared_root_guide_counts_as_linked() {
    use std::os::unix::fs::symlink;

    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("project");
    fs::create_dir(&root).unwrap();
    let agents = root.join("AGENTS.md");
    let claude = root.join("CLAUDE.md");
    let outside = tmp.path().join("AGENTS.md");
    fs::write(&agents, "See memory/").unwrap();
    fs::write(&outside, "See memory/").unwrap();
    symlink("AGENTS.md", &claude).unwrap();
    init(&root).unwrap();
    assert_eq!(fs::read_link(&claude).unwrap(), Path::new("AGENTS.md"));
    assert!(unlinked(&root).is_empty());
    fs::write(&agents, "No project references").unwrap();
    assert_eq!(unlinked(&root), ["AGENTS.md", "CLAUDE.md"]);
    fs::write(&agents, "mitty memory list").unwrap();
    symlink("AGENTS.md", root.join("chain.md")).unwrap();
    for target in ["../AGENTS.md", "chain.md", "missing.md"] {
        fs::remove_file(&claude).unwrap();
        symlink(target, &claude).unwrap();
        assert_eq!(unlinked(&root), ["CLAUDE.md"]);
    }
    fs::remove_file(&claude).unwrap();
    symlink(&agents, &claude).unwrap();
    assert!(unlinked(&root).is_empty());
    fs::remove_file(&agents).unwrap();
    symlink(&outside, &agents).unwrap();
    assert_eq!(unlinked(&root), ["AGENTS.md", "CLAUDE.md"]);
    assert_eq!(fs::read_to_string(&outside).unwrap(), "See memory/");
}
