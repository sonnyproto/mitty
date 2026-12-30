mod args;
mod reply;
#[cfg(test)]
mod tests;
use crate::{
    bridge, edit, manifest, media,
    models::{tag_key, EpisodeInfo, MediaKind, ProjectStructure},
    project::{self, act, check_revision, episode, find_asset, inside, revision},
    worker::{pool::PoolPatch, ProjectRuntime},
};
pub(crate) use args::Ui;
use args::{
    ActAction, AssetAction, AssetFolder, Bucket, ClipAction, CutAction, DescriptionAction,
    DocumentAction, IdeasAction, LibraryKind, PoolAction, SrtAction, StoryboardAction,
};
pub(crate) use args::{Action, Cli, MemoryAction};
use clap::Parser;
pub(crate) use reply::{write_line, Payload, Reply};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::Arc;

pub type Output = Result<Value, String>;

pub fn run_cli() -> i32 {
    let cli = match Cli::try_parse() {
        Ok(c) => c,
        Err(e) if e.use_stderr() && std::env::args_os().any(|s| s == "--json") => {
            eprintln!(
                "{}",
                json!({"ok":false,"error":e.to_string(),"code":"usage"})
            );
            return 2;
        }
        Err(e) => {
            let _ = e.print();
            return e.exit_code();
        }
    };
    let mut frame = Vec::new();
    match run(cli, &mut frame).and_then(|data| reply::success(std::io::stdout().lock(), data)) {
        Ok(()) => 0,
        Err(error) => {
            let conflict = error.starts_with("revision conflict") || error.starts_with("busy:");
            eprintln!(
                "{}",
                json!({"ok":false,"code":if conflict {"conflict"}else{"command"},"error":error})
            );
            if conflict {
                3
            } else {
                1
            }
        }
    }
}

fn project_path(explicit: Option<&Path>) -> Result<PathBuf, String> {
    let cwd = std::env::current_dir().map_err(|e| e.to_string())?;
    let is_project = |p: &Path| {
        [
            ".mitty",
            "episodes",
            "acts",
            "generations",
            project::ROOT_POOL,
            "assets/characters",
            "assets/locations",
            "assets/props",
            "assets/environments",
            "assets/scenes",
        ]
        .iter()
        .any(|d| p.join(d).is_dir())
    };
    let path = match explicit {
        Some(p) if p.is_dir() && is_project(p) => p,
        Some(p) => {
            return Err(format!(
                "no Mitty project at {}. Use mitty init PATH first",
                p.display()
            ))
        }
        // Each act also has generations/ and each episode contains acts/.
        // Favor a real project root before considering a legacy layout.
        None => cwd
            .ancestors()
            .find(|p| p.join(".mitty").is_dir() || p.join("episodes").is_dir())
            .or_else(|| {
                cwd.ancestors().find(|p| {
                    p.join("acts").is_dir()
                        || p.join(project::ROOT_POOL).is_dir()
                        || p.join("assets/characters").is_dir()
                        || p.join("assets/locations").is_dir()
                        || p.join("assets/props").is_dir()
                        || p.join("assets/environments").is_dir()
                        || p.join("assets/scenes").is_dir()
                })
            })
            .or_else(|| cwd.ancestors().find(|p| p.join("generations").is_dir()))
            .ok_or("no enclosing Mitty project. Use --project PATH, --active or mitty init PATH")?,
    };
    canonical(path)
}

pub fn canonical(p: &Path) -> Result<PathBuf, String> {
    dunce::canonicalize(p).map_err(|e| format!("{}: {e}", p.display()))
}

fn absolute(p: &Path) -> Result<PathBuf, String> {
    std::path::absolute(p).map_err(|e| e.to_string())
}

fn run(mut cli: Cli, frame: &mut Vec<u8>) -> Result<Payload<'_>, String> {
    // Resolve stdin and host paths here, never relative to the editor's launch directory.
    match &mut cli.action {
        Action::Schema { commands } => return args::schema(commands).map(Payload::Json),
        Action::Init { path } => {
            if cli.active || (cli.project.is_some() && path.is_some()) {
                return Err("pass a single directory to init".into());
            }
            let root = absolute(
                path.as_deref()
                    .or(cli.project.as_deref())
                    .unwrap_or(Path::new(".")),
            )?;
            project::init(&root)?;
            let root = canonical(&root)?;
            return Ok(Payload::Json(
                json!({"projectRoot":root,"structure":cli_structure(&manifest::discover_structure(&root,&[]))}),
            ));
        }
        Action::Import { files, .. } | Action::Ideas(IdeasAction::Import { files }) => {
            for path in files {
                *path = canonical(path)?;
                if !path.is_file()
                    || media::classify_media(path).is_none()
                    || path
                        .file_name()
                        .is_none_or(|n| media::should_ignore_path(Path::new(n)))
                {
                    return Err(format!("not a supported media file: {}", path.display()));
                }
            }
        }
        Action::Memory(MemoryAction::Import { files, .. }) => {
            for path in files {
                *path = absolute(path)?;
            }
        }
        Action::Memory(MemoryAction::Set { input, .. })
        | Action::Bible(DocumentAction::Set(input))
        | Action::Description(DescriptionAction::Document(DocumentAction::Set(input)))
        | Action::Draft(DocumentAction::Set(input))
        | Action::Ideas(IdeasAction::Set(input))
        | Action::Storyboard(StoryboardAction::Set(input))
        | Action::Srt(SrtAction::Align { input, .. } | SrtAction::Set { input, .. }) => {
            input.resolve()?
        }
        Action::Cut {
            command: CutAction::Export { output, .. },
            ..
        } => *output = absolute(output)?,
        Action::Ui(Ui::Launch {
            allow_terminal_input,
        }) => {
            let permission = *allow_terminal_input;
            if cli.project.is_some() {
                return Err("use ui launch, then ui open PATH".into());
            }
            return bridge::launch(&cli, permission).map(Payload::Json);
        }
        Action::Ui(ui) => {
            if let Ui::Open { path, .. } | Ui::Forget { path } = ui {
                *path = absolute(path)?;
            }
        }
        _ => {}
    }
    let terminal = std::env::var_os("MITTY_PROJECT").map(PathBuf::from);
    if cli.target_desktop(terminal.as_deref())? {
        return call_desktop(&cli, frame);
    }
    let root = project_path(cli.project.as_deref())?;
    cli.project = Some(root.clone());
    let Some(lease) = ProjectRuntime::try_lease(&root)? else {
        return call_desktop(&cli, frame);
    };
    let rt = ProjectRuntime::open(root, None, lease)?;
    tauri::async_runtime::block_on(execute(&rt, &cli, false))
}

fn call_desktop<'a>(cli: &Cli, frame: &'a mut Vec<u8>) -> Result<Payload<'a>, String> {
    // Older desktop sessions silently ignore unknown flags on asset list.
    // Never pass their unfiltered results on to a generator.
    if let Action::Asset(AssetAction::List {
        references, tags, ..
    }) = &cli.action
    {
        if !references && tags.is_empty() {
            return bridge::call(cli, frame).map(Payload::Remote);
        }
        let data: Value = bridge::call(cli, frame)?;
        if !data.as_array().is_some_and(|items| {
            items.iter().all(|a| {
                (!references || (a["mediaKind"] == "image" && a["referenceRejected"] == false))
                    && tags.iter().all(|(k, v)| a["tags"][k] == *v)
            })
        }) {
            return Err("update and restart Mitty to filter assets".into());
        }
        return Ok(Payload::Json(data));
    }
    bridge::call(cli, frame).map(Payload::Remote)
}

impl Cli {
    // Decide whether a live editor is required before binding its root.
    // An embedded terminal's closed project must never be reopened headlessly.
    fn target_desktop(&mut self, terminal: Option<&Path>) -> Result<bool, String> {
        let scoped = match &self.action {
            Action::Ui(
                Ui::Launch { .. } | Ui::Open { .. } | Ui::Recent | Ui::Forget { .. } | Ui::Quit,
            ) => false,
            Action::Ui(_) => true,
            _ if self.active => true,
            _ => return Ok(false),
        };
        if let Some(path) = self.project.as_deref().or(terminal.filter(|_| scoped)) {
            self.project = Some(canonical(path)?);
            self.active = false;
        }
        Ok(true)
    }

    pub fn writes(&self) -> bool {
        !matches!(
            &self.action,
            Action::Status
                | Action::Memory(
                    MemoryAction::List { .. }
                        | MemoryAction::Get { .. }
                        | MemoryAction::Reveal { .. }
                )
                | Action::Bible(DocumentAction::Get)
                | Action::Description(
                    DescriptionAction::List { .. }
                        | DescriptionAction::Document(DocumentAction::Get)
                )
                | Action::Draft(DocumentAction::Get)
                | Action::Ideas(IdeasAction::Get | IdeasAction::Media)
                | Action::Storyboard(StoryboardAction::Get | StoryboardAction::Prepare { .. })
                | Action::Srt(SrtAction::Get { .. } | SrtAction::Align { .. })
                | Action::Cut {
                    command: CutAction::Show | CutAction::Export { .. },
                    ..
                }
                | Action::Asset(
                    AssetAction::List { .. } | AssetAction::Show { .. } | AssetAction::Shots { .. }
                )
                | Action::Pool(PoolAction::List)
                | Action::Character(Bucket::List)
                | Action::Location(Bucket::List)
                | Action::Prop(Bucket::List)
                | Action::Library { .. }
                | Action::Episode(Bucket::List)
                | Action::Act(ActAction::Folder(Bucket::List))
                | Action::Clip(ClipAction::List)
        )
    }
    pub fn rename_info(&self) -> Value {
        if let Action::Memory(MemoryAction::Rename { old, new }) = &self.action {
            return json!({"kind":"memory","old":old,"new":new});
        }
        let (kind, b) = match &self.action {
            Action::Character(b) => ("character", b),
            Action::Location(b) => ("location", b),
            Action::Prop(b) => ("prop", b),
            Action::Episode(b) => ("episode", b),
            Action::Act(ActAction::Folder(b)) => ("act", b),
            Action::Clip(ClipAction::Rename { old, new }) => {
                return json!({"kind":"act","old":old,"new":new,"episode":self.episode});
            }
            _ => return Value::Null,
        };
        if let Bucket::Rename { old, new } = b {
            json!({"kind":kind,"old":old,"new":new,"episode":self.episode})
        } else {
            Value::Null
        }
    }
}

fn scope(cli: &Cli, s: &ProjectStructure) -> Result<(EpisodeInfo, String), String> {
    let ep = episode(s, cli.episode.as_deref())?;
    let act = act(&ep, cli.act.as_deref())?.to_owned();
    Ok((ep, act))
}

// Keep the older JSON field available to agents while the UI uses one name.
fn cli_structure(s: &ProjectStructure) -> Value {
    let mut value = json!(s);
    value["environments"] = json!(s.locations);
    value
}

fn library(s: &ProjectStructure, query: &str, kind: Option<LibraryKind>) -> Value {
    let terms: Vec<_> = query.split_whitespace().map(str::to_lowercase).collect();
    let mut groups = json!({});
    for (category, key, names) in [
        (LibraryKind::Character, "characters", &s.characters),
        (LibraryKind::Location, "locations", &s.locations),
        (LibraryKind::Prop, "props", &s.props),
    ] {
        let matches: Vec<_> = names
            .iter()
            .filter(|name| {
                if kind.is_some_and(|k| k != category) {
                    return false;
                }
                let lower = name.to_lowercase();
                terms.iter().all(|term| lower.contains(term))
            })
            .collect();
        groups[key] = json!(matches);
    }
    groups
}

fn bucket(
    rt: &Arc<ProjectRuntime>,
    cli: &Cli,
    s: &ProjectStructure,
    kind: &str,
    b: &Bucket,
) -> Output {
    let _guard = rt.edit_lock()?;
    let ep = rt.bucket_episode(kind, cli.episode.as_deref(), None)?;
    let result = match b {
        Bucket::List => {
            return Ok(match kind {
                "episode" => json!(s.episodes),
                "act" => json!(ep.unwrap().acts),
                "character" => json!(s.characters),
                "location" => json!(s.locations),
                "prop" => json!(s.props),
                _ => return Err(format!("unknown folder kind: {kind}")),
            })
        }
        Bucket::Create { name } => {
            project::check_name(name)?;
            rt.create(kind, name, ep.as_ref())?
        }
        Bucket::Rename { old, new } => {
            project::check_name(new)?;
            rt.rename(kind, old, new, ep.as_ref())?;
            rt.structure()?
        }
    };
    Ok(cli_structure(&result))
}

fn import_dir(cli: &Cli, s: &ProjectStructure, folder: &AssetFolder) -> Result<String, String> {
    if folder.specified() && (cli.act.is_some() || cli.episode.is_some()) {
        return Err(
            "choose one destination: --episode, --act, --character, --location or --prop".into(),
        );
    }
    for (name, entries, dir, kind) in [
        (&folder.character, &s.characters, "characters", "character"),
        (&folder.location, &s.locations, "locations", "location"),
        (&folder.prop, &s.props, "props", "prop"),
    ] {
        if let Some(name) = name {
            if !entries.contains(name) {
                return Err(format!("{kind} not found: {name}"));
            }
            return Ok(format!("assets/{dir}/{name}"));
        }
    }
    if cli.act.is_some() {
        let (ep, a) = scope(cli, s)?;
        return Ok(format!("{}/generations", project::act_dir(&ep, &a)));
    }
    if let Some(id) = &cli.episode {
        return Ok(project::pool_dir(&episode(s, Some(id))?));
    }
    Ok("generations".into())
}

fn list_scope(
    cli: &Cli,
    s: &ProjectStructure,
    folder: &AssetFolder,
    generations: bool,
) -> Result<Vec<String>, String> {
    if (folder.specified() || generations) && (cli.act.is_some() || cli.episode.is_some()) {
        return Err("choose one asset scope".into());
    }
    if let Some(name) = &folder.character {
        return Ok(vec![format!("assets/characters/{name}/")]);
    }
    if let Some(name) = &folder.location {
        return Ok(project::LOCATION_ROOTS
            .iter()
            .map(|dir| format!("{dir}/{name}/"))
            .collect());
    }
    if let Some(name) = &folder.prop {
        return Ok(vec![format!("assets/props/{name}/")]);
    }
    if cli.act.is_some() {
        let (ep, a) = scope(cli, s)?;
        return Ok(vec![format!("{}/", project::act_dir(&ep, &a))]);
    }
    Ok(vec![])
}

/// Decoding takes seconds. Never hold the edit lock for it.
async fn shots(rt: &Arc<ProjectRuntime>, asset: &str) -> Output {
    let items = rt.db.list_assets(None, false)?;
    let a = find_asset(&items, asset)?;
    let found = rt.shots(&a.id, a.mtime_ms, a.size_bytes).await?;
    let ends = found.cuts.iter().copied().map(Some);
    let whole = rt.trim_duration(a).await.ok().map(|ms| ms as f64 / 1000.);
    let shots: Vec<_> = std::iter::once(0.)
        .chain(found.cuts.iter().copied())
        .zip(ends.chain([whole]))
        .enumerate()
        .map(|(i, (from, to))| json!({"shot":i + 1,"startSec":from,"endSec":to}))
        .collect();
    Ok(json!({"id":a.id,"relPath":a.rel_path,"cuts":found.cuts,"shots":shots}))
}

fn assets(rt: &Arc<ProjectRuntime>, cli: &Cli, s: &ProjectStructure, cmd: &AssetAction) -> Output {
    let _guard = rt.edit_lock()?;
    let items = rt.db.list_assets(None, false)?;
    let key = match cmd {
        AssetAction::List {
            search,
            kind,
            picked,
            tags,
            references,
            include_rejected,
            folder,
            generations,
        } => {
            if *references && (cli.act.is_some() || cli.episode.is_some()) {
                return Err("use --character, --location or --prop to scope references".into());
            }
            let prefixes = list_scope(cli, s, folder, *generations)?;
            let pool = match (&cli.episode, &cli.act) {
                (Some(id), None) => Some(episode(s, Some(id))?),
                _ => None,
            };
            let q = search.as_deref().unwrap_or("").trim().to_lowercase();
            let result = items
                .into_iter()
                .filter(|a| {
                    !crate::ideas::is_media(&a.rel_path)
                        && (!a.reference_rejected || (*include_rejected && !*references))
                        && (!*references || project::is_library_image(&a.rel_path, a.media_kind))
                        && (!*picked || a.picked)
                        && pool
                            .as_ref()
                            .is_none_or(|ep| project::in_pool(ep, &a.rel_path))
                        && (tags.is_empty()
                            || a.media_kind == MediaKind::Image
                            || s.episodes
                                .iter()
                                .any(|ep| project::in_pool(ep, &a.rel_path)))
                        && tags.iter().all(|(k, v)| a.tags.get(k) == Some(v))
                        && kind.as_ref().is_none_or(|k| a.media_kind.as_str() == k)
                        && (q.is_empty()
                            || a.rel_path.to_lowercase().contains(&q)
                            || a.note.to_lowercase().contains(&q)
                            || a.tags.iter().any(|(key, value)| {
                                format!("{key}={value}").to_lowercase().contains(&q)
                            }))
                        && (!*generations || project::is_unsorted(&a.rel_path))
                        && (prefixes.is_empty()
                            || prefixes.iter().any(|p| a.rel_path.starts_with(p)))
                })
                .map(|a| {
                    json!({
                        "id": a.id,
                        "relPath": a.rel_path,
                        "mediaKind": a.media_kind,
                        "referenceRejected": a.reference_rejected,
                        "tags": a.tags,
                        "picked": a.picked,
                        "status": a.status,
                        "durationMs": a.duration_ms,
                        "note": a.note,
                        "canvasX": a.canvas_x,
                        "canvasY": a.canvas_y
                    })
                })
                .collect();
            return Ok(Value::Array(result));
        }
        AssetAction::Show { asset }
        | AssetAction::Shots { asset }
        | AssetAction::Tag { asset, .. }
        | AssetAction::Untag { asset, .. }
        | AssetAction::Reject { asset }
        | AssetAction::Restore { asset }
        | AssetAction::Pick { asset }
        | AssetAction::Unpick { asset }
        | AssetAction::Move { asset, .. }
        | AssetAction::Note { asset, .. }
        | AssetAction::Archive { asset } => asset,
    };
    let a = find_asset(&items, key)?;
    match cmd {
        AssetAction::Show { .. } => Ok(json!(a)),
        AssetAction::Shots { .. } => Err("shots are found outside the edit lock".into()),
        AssetAction::Tag { key, value, .. } => {
            let mut tags = a.tags.clone();
            tags.insert(tag_key(key)?.to_owned(), value.clone());
            Ok(json!(rt.set_asset_tags(&a.id, tags, &a.tags)?))
        }
        AssetAction::Untag { key, .. } => {
            let mut tags = a.tags.clone();
            tags.remove(tag_key(key)?);
            Ok(json!(rt.set_asset_tags(&a.id, tags, &a.tags)?))
        }
        AssetAction::Reject { .. } | AssetAction::Restore { .. } => Ok(json!(
            rt.set_reference_rejected(&a.id, matches!(cmd, AssetAction::Reject { .. }))?
        )),
        AssetAction::Pick { .. } | AssetAction::Unpick { .. } => Ok(json!(rt.update_editorial(
            &a.id,
            Some(matches!(cmd, AssetAction::Pick { .. })),
            None
        )?)),
        AssetAction::Note { text, .. } => Ok(json!(rt.update_editorial(
            &a.id,
            None,
            Some(text.clone())
        )?)),
        AssetAction::Move { x, y, .. } => {
            if !x.is_finite() || !y.is_finite() {
                return Err("coordinates must be finite".into());
            }
            rt.update_position(&a.id, x.round(), y.round())?;
            Ok(json!(rt.db.get_by_rel_path(&a.rel_path)?))
        }
        AssetAction::Archive { .. } => {
            if cli.act.is_none() {
                let ep = episode(s, cli.episode.as_deref())?;
                return Ok(json!(rt.archive_to_pool(
                    &a.id,
                    &ep.id,
                    ep.implicit_root
                )?));
            }
            let (ep, act) = scope(cli, s)?;
            Ok(json!(rt.archive_to_act(
                &a.id,
                &ep.id,
                ep.implicit_root,
                &act
            )?))
        }
        _ => unreachable!(),
    }
}

async fn subtitles(rt: &ProjectRuntime, cmd: &SrtAction) -> Output {
    let key = match cmd {
        SrtAction::Align { asset, .. }
        | SrtAction::Get { asset }
        | SrtAction::Set { asset, .. }
        | SrtAction::Clear { asset, .. } => asset,
    };
    let items = rt.db.list_assets(None, false)?;
    let asset = find_asset(&items, key)?;
    let abs = inside(&rt.root, &asset.rel_path)?;
    let path = manifest::sidecar_srt_path(&abs);
    if path.is_symlink() {
        return Err("symbolic link in subtitle path".into());
    }
    if let SrtAction::Align {
        input,
        language,
        download_model,
        ..
    } = cmd
    {
        crate::ideas::require_production(&asset.rel_path)?;
        let old = manifest::read_text(&path)?;
        check_revision(&old, input.expect.as_deref())?;
        let mut result =
            crate::speech::align(&abs, input.value()?, language.as_deref(), *download_model)
                .await?;
        result["assetId"] = json!(asset.id);
        result["revision"] = json!(revision(&old));
        return Ok(result);
    }
    let duration =
        if matches!(cmd, SrtAction::Set { auto: true, .. }) && asset.duration_ms.is_none() {
            media::probe_media(&abs).await?.duration_ms
        } else {
            asset.duration_ms
        };
    let _guard = rt.edit_lock()?;
    let old = manifest::read_text(&path)?;
    let content = match cmd {
        SrtAction::Align { .. } => unreachable!(),
        SrtAction::Get { .. } => old,
        SrtAction::Set { input, auto, .. } => {
            check_revision(&old, input.expect.as_deref())?;
            let value = if *auto {
                edit::auto_srt(input.value()?, duration)
            } else {
                input.value()?.trim().to_string()
            };
            rt.save_asset_srt(&asset.id, &value)?;
            value
        }
        SrtAction::Clear { expect, .. } => {
            check_revision(&old, expect.as_deref())?;
            rt.save_asset_srt(&asset.id, "")?;
            String::new()
        }
    };
    Ok(json!({"assetId":asset.id,"content":content,"revision":revision(&content)}))
}

async fn cut(
    rt: &Arc<ProjectRuntime>,
    ep: &EpisodeInfo,
    cmd: &CutAction,
    expect: Option<&str>,
    scope: Option<crate::sequence::Scope>,
    act: Option<&str>,
) -> Reply {
    rt.check_episode(&ep.id, ep.implicit_root)?;
    let target = crate::sequence::Target::new(ep, scope, act)?;
    let state = match cmd {
        CutAction::Edit(edit) => {
            let assets = rt.edit_assets(ep, &target, edit).await?;
            rt.edit_cut_shared(ep, &target, edit, &assets, expect)?
        }
        CutAction::Show | CutAction::Export { .. } => rt.read_cut_shared(ep, &target, expect)?,
    };
    let (scope_name, act_name) = match target {
        crate::sequence::Target::Act(name) => ("act", Some(name)),
        crate::sequence::Target::Original => ("original", None),
        crate::sequence::Target::Episode => ("episode", None),
    };
    if let CutAction::Export {
        output,
        force,
        subtitles,
        languages,
    } = cmd
    {
        let version = crate::media::SubtitleVersion {
            languages: languages.clone(),
            ..crate::media::SubtitleVersion::primary(*subtitles)
        };
        let path = rt
            .export_versions(&state, output, *force, &[version])
            .await?
            .remove(0);
        return Ok(Payload::Json(
            json!({"path":path,"episode":ep.id,"scope":scope_name,"act":act_name,"revision":state.revision}),
        ));
    }
    Ok(Payload::Cut(Box::new(reply::CutReply::new(
        &rt.root, &ep.id, scope_name, act_name, state,
    ))))
}

fn clip(rt: &Arc<ProjectRuntime>, cli: &Cli, s: &ProjectStructure, cmd: &ClipAction) -> Reply {
    let ep = episode(s, cli.episode.as_deref())?;
    let data = match cmd {
        ClipAction::List => json!(rt.clip_outline(&ep)?),
        ClipAction::Create { name } => {
            bucket(rt, cli, s, "act", &Bucket::Create { name: name.clone() })?
        }
        ClipAction::Rename { old, new } => bucket(
            rt,
            cli,
            s,
            "act",
            &Bucket::Rename {
                old: old.clone(),
                new: new.clone(),
            },
        )?,
        ClipAction::Order { names } => {
            let change = crate::cut_history::OrderChange::Set(names.clone());
            cli_structure(&rt.order_acts(&ep, change)?)
        }
        ClipAction::Group { names, name } => {
            json!({"clip": rt.group_clips(&ep, names, name.as_deref())?})
        }
        ClipAction::Ungroup { name } => json!(rt.ungroup_clip(&ep, name)?),
        ClipAction::Insert { name, into, at } => {
            let name = act(&ep, Some(name))?;
            let target = crate::sequence::Target::Act(act(&ep, Some(into))?.to_owned());
            let rel = crate::nesting::source(&ep, name);
            let source = rt.clip_source(&ep, &rel)?.ok_or("clip not found")?;
            let edit = crate::edit::Edit::Append {
                asset: rel,
                at: *at,
                in_sec: None,
                duration_sec: None,
            };
            let state = rt.edit_cut_shared(&ep, &target, &edit, &[source], None)?;
            return Ok(Payload::Cut(Box::new(reply::CutReply::new(
                &rt.root,
                &ep.id,
                "act",
                Some(into.clone()),
                state,
            ))));
        }
    };
    Ok(Payload::Json(data))
}

/// Open and closed projects use the same dispatcher. A one-shot inspection does
/// not run hundreds of transcodes. Explicit indexing waits for each job.
pub async fn execute(rt: &Arc<ProjectRuntime>, cli: &Cli, live: bool) -> Reply {
    let needs_assets = matches!(
        cli.action,
        Action::Asset(_)
            | Action::Pool(_)
            | Action::Ideas(IdeasAction::Media)
            | Action::Storyboard(StoryboardAction::Set(_) | StoryboardAction::Prepare { .. })
            | Action::Srt(_)
            | Action::Status
            | Action::Index
            | Action::Character(Bucket::Rename { .. })
            | Action::Location(Bucket::Rename { .. })
            | Action::Prop(Bucket::Rename { .. })
            | Action::Act(ActAction::Folder(Bucket::Rename { .. }))
            | Action::Clip(ClipAction::Rename { .. })
            | Action::Episode(Bucket::Rename { .. } | Bucket::Create { .. })
    ) || matches!(&cli.action, Action::Cut { command: CutAction::Edit(edit), .. } if edit.needs_assets());
    let index = matches!(cli.action, Action::Index);
    if index || (needs_assets && !live) {
        let jobs = {
            let _guard = rt.edit_lock()?;
            rt.full_scan(index)?
        };
        for job in jobs {
            job.await.map_err(|e| e.to_string())?;
        }
    }
    let s = rt.structure()?;
    let data = match &cli.action {
        Action::Status | Action::Index => {
            let errors = rt
                .db
                .list_assets(None, false)?
                .into_iter()
                .filter(|a| a.error.is_some())
                .map(|a| json!({"relPath":a.rel_path,"error":a.error}))
                .collect::<Vec<_>>();
            Ok(
                json!({"projectRoot":rt.root,"structure":cli_structure(&s),"stats":rt.stats(),"errors":errors}),
            )
        }
        Action::Character(b) => bucket(rt, cli, &s, "character", b),
        Action::Location(b) => bucket(rt, cli, &s, "location", b),
        Action::Prop(b) => bucket(rt, cli, &s, "prop", b),
        Action::Library { query, kind } => Ok(library(&s, query, *kind)),
        Action::Episode(b) => bucket(rt, cli, &s, "episode", b),
        Action::Act(ActAction::Folder(b)) => bucket(rt, cli, &s, "act", b),
        Action::Act(ActAction::Order { names }) => {
            let ep = episode(&s, cli.episode.as_deref())?;
            let change = crate::cut_history::OrderChange::Set(names.clone());
            Ok(cli_structure(&rt.order_acts(&ep, change)?))
        }
        Action::Clip(command) => match clip(rt, cli, &s, command)? {
            Payload::Json(data) => Ok(data),
            cut => return Ok(cut),
        },
        Action::Import { files, folder } => {
            let _guard = rt.edit_lock()?;
            let target = import_dir(cli, &s, folder)?;
            let paths = project::import(&rt.root, &target, files)?;
            rt.full_scan(live)?;
            let result = paths
                .iter()
                .map(|rel| json!({"id":crate::models::asset_id_for_rel_path(rel),"relPath":rel}))
                .collect::<Vec<_>>();
            Ok(json!(result))
        }
        Action::Asset(AssetAction::Shots { asset }) => shots(rt, asset).await,
        Action::Asset(cmd) => assets(rt, cli, &s, cmd),
        Action::Pool(cmd) => {
            let edit = match cmd {
                PoolAction::List => None,
                PoolAction::Edit {
                    asset,
                    title,
                    model,
                    group,
                } => Some((
                    asset.as_str(),
                    PoolPatch {
                        title: title.clone(),
                        model: model.clone(),
                        group: *group,
                        ..Default::default()
                    },
                )),
            };
            Ok(json!(rt.pool_for_clip(
                cli.episode.as_deref(),
                cli.act.as_deref(),
                edit
            )?))
        }
        Action::Memory(cmd) => rt.memory(cmd),
        Action::Description(DescriptionAction::List { offset }) => {
            if cli.act.is_some() {
                return Err("use description get -a ACT for a single act".into());
            }
            let _guard = rt.edit_lock()?;
            crate::descriptions::list(&rt.root, &s, cli.episode.as_deref(), *offset)
        }
        Action::Bible(cmd) | Action::Description(DescriptionAction::Document(cmd)) => {
            let path = if matches!(cli.action, Action::Bible(_)) {
                crate::notes::LEGACY.to_owned()
            } else {
                let ep = episode(&s, cli.episode.as_deref())?;
                crate::descriptions::key(&ep, cli.act.as_deref())?
            };
            rt.memory(&match cmd {
                DocumentAction::Get => MemoryAction::Get { path },
                DocumentAction::Set(input) => MemoryAction::Set {
                    path,
                    input: input.clone(),
                },
            })
        }
        Action::Draft(cmd) => {
            let (ep, act) = scope(cli, &s)?;
            let (text, expect) = match cmd {
                DocumentAction::Get => (None, None),
                DocumentAction::Set(input) => (Some(input.value()?), input.expect.as_deref()),
            };
            let content = rt.draft(&ep.id, ep.implicit_root, &act, text, expect)?;
            Ok(json!({"episode":ep.id,"act":act,"content":content,"revision":revision(&content)}))
        }
        Action::Ideas(cmd) => match cmd {
            IdeasAction::Get => Ok(json!(rt.ideas(None)?)),
            IdeasAction::Media => {
                let mut assets = rt.db.list_assets(Some("ideas/media/"), false)?;
                assets.retain(|a| crate::ideas::is_media(&a.rel_path));
                Ok(json!(assets))
            }
            IdeasAction::Set(input) => {
                let boards = serde_json::from_str(input.value()?)
                    .map_err(|e| format!("Expected an ordered JSON array of idea boards: {e}"))?;
                Ok(json!(rt.ideas(Some((boards, input.expect.as_deref())))?))
            }
            IdeasAction::Import { files } => Ok(json!(rt.import_ideas(files)?)),
        },
        Action::Storyboard(cmd) => {
            let change = match cmd {
                StoryboardAction::Prepare {
                    shot_id,
                    frame,
                    expect,
                } => {
                    let path = rt.prepare_storyboard_reference(
                        cli.episode.as_deref(),
                        cli.act.as_deref(),
                        shot_id,
                        *frame,
                        expect.as_deref(),
                    )?;
                    return Ok(Payload::Json(json!({"path": path})));
                }
                StoryboardAction::Get => None,
                StoryboardAction::Set(input) => {
                    let shots = serde_json::from_str(input.value()?)
                        .map_err(|e| format!("Expected an ordered JSON array of shots: {e}"))?;
                    Some((shots, input.expect.as_deref()))
                }
            };
            Ok(json!(rt.storyboard(
                cli.episode.as_deref(),
                cli.act.as_deref(),
                change
            )?))
        }
        Action::Srt(cmd) => subtitles(rt, cmd).await,
        Action::Cut {
            command,
            expect,
            scope,
        } => {
            return cut(
                rt,
                &episode(&s, cli.episode.as_deref())?,
                command,
                expect.as_deref(),
                *scope,
                cli.act.as_deref(),
            )
            .await;
        }
        _ => Err("not a project operation".into()),
    }?;
    Ok(Payload::Json(data))
}
