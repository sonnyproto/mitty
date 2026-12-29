//! Local desktop control. A private user-cache file points at a random
//! Unix-domain socket / Windows named pipe. No TCP server or project scripts.
mod queues;

use self::queues::Queues;
use crate::{
    cli::{self, Action, Cli, Output, Payload, Reply, Ui},
    manifest, AppState,
};
use interprocess::local_socket::{prelude::*, ListenerOptions, Name, Stream};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    fs,
    io::{self, BufRead, BufReader, Read, Write},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc, Arc, Mutex,
    },
    time::Duration,
};
use tauri::{AppHandle, Emitter, Manager, State};
use uuid::Uuid;

#[derive(Default)]
pub struct Replies(Mutex<HashMap<String, mpsc::Sender<Output>>>);

/// Publish only once React has installed its listener. Otherwise a command
/// sent during cold start would be lost between setup() and first render.
#[tauri::command]
pub fn control_ready(session: State<'_, Session>) -> Result<(), String> {
    let bytes = serde_json::to_vec(session.inner()).map_err(|e| e.to_string())?;
    manifest::atomic_write(&descriptor(&directory()?, None), &bytes)
}

#[tauri::command]
pub fn control_reply(
    id: String,
    result: Option<Value>,
    error: Option<String>,
    state: State<'_, Replies>,
) {
    if let Ok(mut replies) = state.0.lock() {
        if let Some(tx) = replies.remove(&id) {
            let _ = tx.send(match error {
                Some(err) => Err(err),
                None => Ok(result.unwrap_or(Value::Null)),
            });
        }
    }
}

fn frontend(app: &AppHandle, command: Value) -> Output {
    let id = Uuid::new_v4().to_string();
    let (tx, rx) = mpsc::channel();
    let replies = app.state::<Replies>();
    replies
        .0
        .lock()
        .map_err(|e| e.to_string())?
        .insert(id.clone(), tx);
    let response = app
        .emit_to("main", "mitty:control", json!({"id":id,"command":command}))
        .map_err(|e| e.to_string())
        .and_then(|_| {
            rx.recv_timeout(Duration::from_secs(15)).map_err(|_| {
                "desktop acknowledgement timed out; inspect ui state before retrying".to_string()
            })
        });
    if let Ok(mut map) = replies.0.lock() {
        map.remove(&id);
    }
    response?
}

#[derive(Clone, Serialize, Deserialize)]
pub struct Session {
    name: String,
    token: String,
}

fn directory() -> Result<PathBuf, String> {
    let mut dir = dirs::cache_dir()
        .ok_or("cannot find user cache")?
        .join("mitty-cli-v1");
    if let Ok(profile) = std::env::var("MITTY_CLI_PROFILE") {
        if profile.is_empty()
            || profile.len() > 12
            || !profile.bytes().all(|c| c.is_ascii_alphanumeric())
        {
            return Err("expected 1-12 alphanumeric characters in MITTY_CLI_PROFILE".into());
        }
        dir.set_file_name(format!("mitty-cli-v1-{profile}"));
    }
    if dir.is_symlink() {
        return Err("CLI directory cannot be a symbolic link".into());
    }
    let mut builder = fs::DirBuilder::new();
    builder.recursive(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::{DirBuilderExt, PermissionsExt};
        builder.mode(0o700);
        builder.create(&dir).map_err(|e| e.to_string())?;
        if fs::metadata(&dir)
            .map_err(|e| e.to_string())?
            .permissions()
            .mode()
            & 0o077
            != 0
        {
            return Err("CLI user cache directory must be private".into());
        }
    }
    #[cfg(not(unix))]
    builder.create(&dir).map_err(|e| e.to_string())?;
    Ok(dir)
}

fn endpoint(dir: &Path, session: &Session) -> io::Result<Name<'static>> {
    if session.name.len() != 24 || !session.name.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "invalid session name",
        ));
    }
    #[cfg(unix)]
    {
        use interprocess::local_socket::GenericFilePath;
        dir.join(format!("{}.sock", session.name))
            .to_fs_name::<GenericFilePath>()
    }
    #[cfg(windows)]
    {
        use interprocess::local_socket::GenericNamespaced;
        let _ = dir;
        format!("mitty-{}", session.name).to_ns_name::<GenericNamespaced>()
    }
}

fn descriptor(dir: &Path, root: Option<&Path>) -> PathBuf {
    match root {
        None => dir.join("latest.json"),
        Some(p) => dir.join(format!(
            "{}.json",
            blake3::hash(p.to_string_lossy().as_bytes()).to_hex()
        )),
    }
}

/// Associate a running window with the project it actually owns. A stale
/// descriptor never authorizes a different project and is ignored when unlocked.
pub fn register(app: &AppHandle, root: &Path) {
    if let (Some(session), Ok(dir)) = (app.try_state::<Session>(), directory()) {
        if let Ok(bytes) = serde_json::to_vec(session.inner()) {
            let _ = manifest::atomic_write(&descriptor(&dir, Some(root)), &bytes);
        }
    }
}

// Only remove our own descriptors. Another window may have become the
// default for this profile since our session started.
fn forget(dir: &Path, session: &Session, root: Option<&Path>) {
    let file = descriptor(dir, root);
    let owner = fs::read(&file)
        .ok()
        .and_then(|b| serde_json::from_slice::<Session>(&b).ok());
    if owner.is_some_and(|s| s.token == session.token) {
        let _ = fs::remove_file(file);
    }
}

// Use the original canonical key even if the directory has since disappeared.
pub fn unregister(app: &AppHandle, root: &Path) {
    if let (Some(session), Ok(dir)) = (app.try_state::<Session>(), directory()) {
        forget(&dir, &session, Some(root));
    }
}

pub fn cleanup(app: &AppHandle) {
    if let (Some(session), Ok(dir)) = (app.try_state::<Session>(), directory()) {
        forget(&dir, &session, None);
        #[cfg(unix)]
        let _ = fs::remove_file(dir.join(format!("{}.sock", session.name)));
    }
}

#[derive(Serialize, Deserialize)]
struct Request<C = Cli> {
    protocol: u8,
    token: String,
    cli: C,
}

const MAX_BYTES: u64 = 16 * 1024 * 1024;

fn read<'a, T: Deserialize<'a>>(
    conn: &mut impl Read,
    limit: u64,
    buf: &'a mut Vec<u8>,
) -> Result<T, String> {
    buf.clear();
    let n = BufReader::new(conn.take(limit + 1))
        .read_until(b'\n', buf)
        .map_err(|e| e.to_string())?;
    if n == 0 || n as u64 > limit || buf.last() != Some(&b'\n') {
        return Err("incomplete or oversized CLI message".into());
    }
    serde_json::from_slice(buf).map_err(|e| format!("CLI protocol: {e}"))
}

pub fn call<'a, T: Deserialize<'a>>(cli: &Cli, frame: &'a mut Vec<u8>) -> Result<T, String> {
    let dir = directory()?;
    let unavailable =
        "no compatible running Mitty window. Run mitty ui launch for ui/--active commands";
    let file = descriptor(&dir, cli.project.as_deref());
    let buf = fs::read(&file).map_err(|_| {
        if cli.project.is_some() {
            "busy: project is locked by another process or is not open in Mitty".to_string()
        } else {
            unavailable.into()
        }
    })?;
    let session: Session = serde_json::from_slice(&buf).map_err(|_| unavailable)?;
    let name = endpoint(&dir, &session).map_err(|e| e.to_string())?;
    let mut conn = Stream::connect(name).map_err(|_| {
        if cli.project.is_some() {
            "busy: project is locked and its owner is unavailable"
        } else {
            unavailable
        }
    })?;
    #[cfg(unix)]
    {
        let _ = conn.set_send_timeout(Some(Duration::from_secs(10)));
        let _ = conn.set_recv_timeout(Some(Duration::from_secs(3600)));
    }
    let req = Request {
        protocol: 1,
        token: session.token,
        cli,
    };
    frame.clear();
    serde_json::to_writer(&mut *frame, &req).map_err(|e| e.to_string())?;
    if frame.len() as u64 >= MAX_BYTES {
        return Err("desktop request exceeds 16 MiB".into());
    }
    frame.push(b'\n');
    conn.write_all(frame).map_err(|e| e.to_string())?;
    read::<Result<T, String>>(&mut conn, MAX_BYTES * 8, frame)?
}

#[derive(Default)]
struct Dispatcher {
    queues: Queues,
    quitting: AtomicBool,
}

fn foreground(app: &AppHandle) -> Result<Option<String>, String> {
    // Home is a valid foreground for ui state, including during cold launch.
    let reply = frontend(app, json!({"type":"activeProject"}))?;
    match reply.get("projectRoot") {
        Some(Value::String(root)) if !root.is_empty() => Ok(Some(root.clone())),
        Some(Value::Null) => Ok(None),
        _ => Err("invalid active project response".into()),
    }
}

fn serve(app: &AppHandle, req: Request, token: &str, dispatcher: &Dispatcher) -> Reply {
    if req.protocol != 1 || req.token != token {
        return Err("invalid CLI session".into());
    }
    let cli = req.cli;
    let state = app.state::<AppState>();
    let lifecycle = matches!(
        &cli.action,
        Action::Ui(Ui::Open { .. } | Ui::Close | Ui::Quit)
    );
    let global = matches!(
        &cli.action,
        Action::Ui(Ui::Launch { .. } | Ui::Open { .. } | Ui::Quit | Ui::Recent | Ui::Forget { .. })
    );
    if !cli.active && cli.project.is_none() && !matches!(&cli.action, Action::Ui(_)) {
        return Err("missing project guard".into());
    }

    // Pin an explicit target before waiting. For a bare close, resolve the
    // foreground after preceding lifecycle commands have finished.
    let mut runtime = cli
        .project
        .as_ref()
        .map(|path| state.project(&path.to_string_lossy()))
        .transpose()?;
    let _lifecycle = lifecycle
        .then(|| dispatcher.queues.lifecycle())
        .transpose()?;
    if dispatcher.quitting.load(Ordering::Acquire) {
        return Err("desktop is quitting".into());
    }
    if runtime.is_none() && !global {
        runtime = foreground(app)?
            .map(|root| state.project(&root))
            .transpose()?;
    }
    // Closing must reach the UI's confirmation even when a CLI export holds
    // this project's queue. Never make one project await another's edits.
    let _project = if lifecycle || global {
        None
    } else {
        runtime
            .as_ref()
            .map(|rt| dispatcher.queues.project(rt))
            .transpose()?
    };
    if runtime.as_ref().is_some_and(|rt| !state.is_open(rt)) {
        return Err("project session changed".into());
    }

    if let Action::Ui(ui) = &cli.action {
        if matches!(ui, Ui::Quit) {
            if state.has_projects() {
                return Err("close the project with ui close before quitting".into());
            }
            frontend(app, json!({"type":"quit"}))?;
            dispatcher.quitting.store(true, Ordering::Release);
            return Ok(Payload::Json(json!({"quitting":true})));
        }
        if matches!(ui, Ui::Close) && runtime.is_none() {
            return Err("no active project".into());
        }
        let terminal_input = std::env::var("MITTY_CLI_ALLOW_PTY").as_deref() == Ok("1");
        if let Ui::Terminal { input: Some(_), .. } = ui {
            if !terminal_input {
                return Err("terminal input is off; opt in when starting Mitty with ui launch --allow-terminal-input".into());
            }
        }
        let mut payload = serde_json::to_value(ui).map_err(|e| e.to_string())?;
        payload["projectRoot"] = json!(runtime.as_ref().map(|rt| &rt.root));
        payload["episode"] = json!(cli.episode);
        payload["act"] = json!(cli.act);
        let mut result = frontend(app, payload)?;
        if matches!(ui, Ui::State) {
            result["terminalInput"] = json!(terminal_input);
            result["desktopPid"] = json!(std::process::id());
        }
        return Ok(Payload::Json(result));
    }
    let rt = runtime.as_ref().ok_or("no active project")?;
    frontend(
        app,
        json!({"type":"prepare","writes":cli.writes(),"root":rt.root,"projectRoot":rt.root}),
    )?;
    if !state.is_open(rt) {
        return Err("project session changed".into());
    }
    let result = tauri::async_runtime::block_on(cli::execute(rt, &cli, true))?;
    if !state.is_open(rt) {
        // An edit may already have committed. Return its receipt without
        // publishing a stale refresh to a new session at the same path.
        return Ok(result);
    }
    if let Payload::Cut(cut) = &result {
        // Timeline edits have their own subscription. The generic refresh
        // command only applies tree, rename and memory changes.
        if cli.writes() && cut.changed() {
            rt.emit("mitty:cut-changed", ());
        }
    } else if cli.writes() {
        let mut refresh = json!({"type":"refresh","rename":cli.rename_info(),"root":rt.root,"projectRoot":rt.root,
            "memory":matches!(cli.action, Action::Memory(_) | Action::Bible(_) | Action::Description(_))});
        // Text and timeline edits don't invalidate the media board. Avoid
        // serializing every waveform and subtitle on each individual edit.
        match &cli.action {
            Action::Memory(_) | Action::Bible(_) | Action::Description(_) => {
                rt.emit("mitty:memory-changed", &rt.root)
            }
            Action::Draft(_) => rt.emit("mitty:draft-changed", ()),
            Action::Ideas(_) => rt.emit("mitty:ideas-changed", &rt.root),
            Action::Storyboard(_) => rt.emit("mitty:storyboard-changed", &rt.root),
            // The pool command already published the changed episode. No
            // index, tree or cut data changed with the editorial fields.
            Action::Pool(_) => {}
            _ => {
                if let Ok(snapshot) = rt.snapshot() {
                    rt.emit("mitty:board-reloaded", snapshot.assets);
                    // Commit the tree with its rename before acknowledging the
                    // write. A separate watcher event can render too late.
                    refresh["structure"] = json!(snapshot.structure);
                    rt.emit("mitty:stats", snapshot.stats);
                }
                rt.emit("mitty:cut-changed", ());
                rt.emit("mitty:draft-changed", ());
            }
        }
        // The edit has already committed. Never ask the caller to replay it on
        // a lost UI acknowledgement.
        if let Err(e) = frontend(app, refresh) {
            eprintln!("Mitty changed on disk; refresh window if necessary: {e}");
        }
    }
    Ok(result)
}

fn connection(app: AppHandle, mut conn: Stream, token: &str, dispatcher: &Dispatcher) {
    #[cfg(unix)]
    {
        let _ = conn.set_recv_timeout(Some(Duration::from_secs(5)));
        let _ = conn.set_send_timeout(Some(Duration::from_secs(10)));
    }
    let request = read::<Request>(&mut conn, MAX_BYTES, &mut Vec::new());
    let quit = request
        .as_ref()
        .is_ok_and(|r| matches!(&r.cli.action, Action::Ui(Ui::Quit)));
    let result = request.and_then(|r| serve(&app, r, token, dispatcher));
    let _ = cli::write_line(&mut conn, &result);
    if quit && result.is_ok() {
        drop(conn);
        app.exit(0);
    }
}

pub fn start(app: AppHandle) -> Result<(), String> {
    let dir = directory()?;
    let session = Session {
        name: Uuid::new_v4().simple().to_string()[..24].to_string(),
        token: Uuid::new_v4().simple().to_string(),
    };
    let name = endpoint(&dir, &session).map_err(|e| e.to_string())?;
    let listener = ListenerOptions::new()
        .name(name)
        .create_sync()
        .map_err(|e| e.to_string())?;
    app.manage(session.clone());
    std::thread::Builder::new()
        .name("mitty-cli".into())
        .spawn(move || {
            let dispatcher = Arc::new(Dispatcher::default());
            for conn in listener.incoming().flatten() {
                if dispatcher.quitting.load(Ordering::Acquire) {
                    break;
                }
                let app = app.clone();
                let dispatcher = dispatcher.clone();
                let token = session.token.clone();
                if let Err(error) = std::thread::Builder::new()
                    .name("mitty-cli-request".into())
                    .spawn(move || connection(app, conn, &token, &dispatcher))
                {
                    eprintln!("Mitty could not start a CLI request: {error}");
                }
            }
        })
        .map_err(|e| e.to_string())?;
    Ok(())
}

/// The installed CLI embeds the same frontend as the packaged desktop.
/// This command is explicit: ordinary project operations never create a window.
pub fn launch(cli: &Cli, terminal_input: bool) -> Output {
    let mut status = cli.clone();
    status.action = Action::Ui(crate::cli::Ui::State);
    status.project = None;
    let mut frame = Vec::new();
    let running = match call::<Value>(&status, &mut frame) {
        Ok(data) => Some(data),
        Err(e) if e.starts_with("no compatible running") => None,
        Err(e) => return Err(e),
    };
    if let Some(data) = running {
        if terminal_input && data["terminalInput"] != true {
            return Err("the existing desktop session has not enabled terminal input".into());
        }
        return Ok(data);
    }
    if tauri::is_dev() {
        return Err(
            "this development binary needs Vite; run pnpm tauri dev or use the standalone build"
                .into(),
        );
    }
    use std::process::{Command, Stdio};
    let mut cmd = Command::new(std::env::current_exe().map_err(|e| e.to_string())?);
    cmd.arg("--desktop")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    if terminal_input {
        cmd.env("MITTY_CLI_ALLOW_PTY", "1");
    }
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    let mut child = cmd.spawn().map_err(|e| e.to_string())?;
    for _ in 0..150 {
        if let Some(code) = child.try_wait().map_err(|e| e.to_string())? {
            return Err(format!("desktop exited before ready: {code}"));
        }
        std::thread::sleep(Duration::from_millis(100));
        match call(&status, &mut frame) {
            Ok(data) => return Ok(data),
            Err(e) if e.starts_with("no compatible running") => continue,
            Err(e) => return Err(e),
        }
    }
    Err("desktop did not finish starting; inspect ui state before retrying".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::value::RawValue;

    #[test]
    fn borrowed_responses_preserve_errors_and_enforce_the_frame_limit() {
        let mut frame = Vec::new();
        let reply = b"{\"Ok\":{\"z\":42,\"a\":true}}\n";
        let limit = reply.len() as u64;
        let raw = read::<Result<&RawValue, String>>(&mut &reply[..], limit, &mut frame)
            .unwrap()
            .unwrap();
        assert_eq!(raw.get(), r#"{"z":42,"a":true}"#);
        assert!(read::<Result<&RawValue, String>>(&mut &reply[..], limit - 1, &mut frame).is_err());
        assert!(read::<Result<&RawValue, String>>(
            &mut &reply[..reply.len() - 1],
            limit,
            &mut frame
        )
        .is_err());
        assert!(read::<Result<&RawValue, String>>(
            &mut &b"{\"Ok\":invalid}\n"[..],
            limit,
            &mut frame
        )
        .is_err());

        let conflict = "revision conflict: reread the document before editing";
        let mut wire = Vec::new();
        cli::write_line(&mut wire, &Err::<Payload, _>(conflict)).unwrap();
        let result =
            read::<Result<&RawValue, String>>(&mut &wire[..], MAX_BYTES, &mut frame).unwrap();
        assert_eq!(result.unwrap_err(), conflict);
    }
}
