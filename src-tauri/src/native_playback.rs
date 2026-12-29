//! Bind the monitor's visible intervals to indexed originals in the open project.
//! Only an opaque, short-lived key crosses the IPC boundary. Transport and layout
//! changes never reopen files or rebuild the composition.
use crate::{
    db::SourceRevision,
    edit, layers, media,
    models::{CutTimeline, MediaKind, PlaybackPlan},
    worker::ProjectRuntime,
};
use mitty_timeline::playback::{span_envelope, GainEnvelope};
use serde::{Deserialize, Serialize};
use std::{
    collections::{hash_map::Entry, HashMap, VecDeque},
    ffi::CString,
    path::Path,
    sync::{Arc, Mutex, Weak},
};

#[derive(PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
struct Span {
    #[serde(skip)]
    asset_id: String,
    track: String,
    start: f64,
    end: f64,
    source: f64,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    gain: GainEnvelope,
}

#[derive(PartialEq)]
struct Plan {
    audio_only: bool,
    duration: f64,
    sources: HashMap<String, SourceRevision>,
    spans: Vec<Span>,
}

// The monitor has already ruled out structural and composition changes.
// V1 fades are drawn above the native surface. Only changes to its source
// clock, visibility or validity can affect the AVFoundation plan.
pub(crate) fn needs_registration(old: &CutTimeline, cut: &CutTimeline, changed: &[usize]) -> bool {
    changed.iter().any(|&i| {
        let a = &old.clips[i];
        let b = &cut.clips[i];
        b.track != "v1"
            || a.start_sec != b.start_sec
            || a.in_sec != b.in_sec
            || a.duration_sec != b.duration_sec
            || edit::validate_fades(a).is_ok() != edit::validate_fades(b).is_ok()
    })
}

impl Plan {
    fn build(
        rt: &ProjectRuntime,
        cut: &CutTimeline,
        playback: &PlaybackPlan,
        layers: &layers::ShotLayers,
    ) -> Option<Self> {
        if playback.duration_sec <= 0. || edit::validate_program(cut).is_err() {
            return None;
        }
        // Keep one native clock for both audio lanes when the WebView must
        // render V1. Omit the entire video track, including any simple shots.
        let audio_only = layers.values().any(|stack| {
            !matches!(&stack[..], [layer] if layer.x == 50. && layer.y == 50. && layer.scale == 100.
                && media::classify_media(Path::new(&layer.asset_rel_path)) == Some(MediaKind::Video))
        });
        let voices = || {
            playback
                .voices
                .iter()
                .map(|(track, spans)| (&**track, spans))
        };
        if audio_only
            && playback.a1.is_empty()
            && playback.a2.is_empty()
            && voices().all(|(_, spans)| spans.is_empty())
        {
            return None;
        }
        let mut sources = HashMap::new();
        for clip in &cut.clips {
            if audio_only && clip.track == "v1" {
                if crate::models::asset_id_for_rel_path(&clip.asset_rel_path) != clip.asset_id {
                    return None;
                }
                continue;
            }
            let asset = match sources.entry(clip.asset_id.clone()) {
                Entry::Occupied(entry) => entry.into_mut(),
                Entry::Vacant(entry) => {
                    let asset = rt.original_revision(entry.key())?;
                    entry.insert(asset)
                }
            };
            if asset.rel_path != clip.asset_rel_path
                || (clip.track == "v1" && asset.kind != MediaKind::Video)
            {
                return None;
            }
        }
        let mut spans = Vec::new();
        for (track, intervals) in [
            ("v1", &playback.v1),
            ("a1", &playback.a1),
            ("a2", &playback.a2),
        ]
        .into_iter()
        .chain(voices())
        {
            if audio_only && track == "v1" {
                continue;
            }
            for &(start, end, index) in intervals {
                let clip = &cut.clips[index];
                spans.push(Span {
                    asset_id: clip.asset_id.clone(),
                    track: track.to_owned(),
                    start,
                    end,
                    source: clip.in_sec + (start - clip.start_sec),
                    gain: match track {
                        "v1" => Vec::new(),
                        _ => playback
                            .envelopes
                            .get(&clip.id)
                            .map_or_else(Vec::new, |points| {
                                span_envelope(points, clip.start_sec, start, end)
                            }),
                    },
                });
            }
        }
        Some(Self {
            audio_only,
            duration: playback.duration_sec,
            sources,
            spans,
        })
    }

    // Resolve every distinct original only once, immediately before AVFoundation
    // opens it. A watcher may still have an old revision in the index.
    fn open(&self, rt: &ProjectRuntime, command: &Command) -> Option<CString> {
        #[derive(Serialize)]
        struct ResolvedSpan<'a> {
            #[serde(flatten)]
            timing: &'a Span,
            path: &'a Path,
        }

        #[derive(Serialize)]
        struct Open<'a> {
            #[serde(flatten)]
            command: &'a Command,
            #[serde(rename = "audioOnly")]
            audio_only: bool,
            duration: f64,
            spans: Vec<ResolvedSpan<'a>>,
        }

        let mut paths = HashMap::new();
        for (id, source) in &self.sources {
            let path = rt.indexed_original(id, source)?;
            paths.insert(id, path);
        }
        let spans = self
            .spans
            .iter()
            .map(|timing| ResolvedSpan {
                timing,
                path: &paths[&timing.asset_id],
            })
            .collect();
        encode(&Open {
            command,
            audio_only: self.audio_only,
            duration: self.duration,
            spans,
        })
    }
}

// A refetch of unchanged intervals should not interrupt playback. Keep a few
// outstanding snapshots for overlapping UI requests, scoped to one runtime.
#[derive(Default)]
pub(crate) struct Plans(Mutex<VecDeque<(String, Arc<Plan>)>>);

#[cfg(target_os = "macos")]
#[derive(Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Registration {
    native_plan: String,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    native_audio_only: bool,
}

impl Plans {
    #[cfg(target_os = "macos")]
    pub(crate) fn register(
        &self,
        rt: &ProjectRuntime,
        cut: &CutTimeline,
        playback: &PlaybackPlan,
        layers: &layers::ShotLayers,
    ) -> Option<Registration> {
        if std::env::var_os("MITTY_DISABLE_NATIVE_PLAYBACK").as_deref() == Some("1".as_ref()) {
            return None;
        }
        let plan = Plan::build(rt, cut, playback, layers)?;
        Some(Registration {
            native_audio_only: plan.audio_only,
            native_plan: self.store(plan)?,
        })
    }

    fn store(&self, plan: Plan) -> Option<String> {
        let mut plans = self.0.lock().ok()?;
        let entry = match plans.iter().position(|(_, old)| **old == plan) {
            Some(index) => plans.remove(index)?,
            None => (uuid::Uuid::new_v4().to_string(), Arc::new(plan)),
        };
        let key = entry.0.clone();
        plans.push_front(entry);
        plans.truncate(4);
        Some(key)
    }

    fn get(&self, key: &str) -> Option<Arc<Plan>> {
        self.0
            .lock()
            .ok()?
            .iter()
            .find(|(id, _)| id == key)
            .map(|(_, plan)| plan.clone())
    }
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Rect {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

#[derive(Deserialize, Serialize)]
#[serde(tag = "op", rename_all = "lowercase", deny_unknown_fields)]
pub(crate) enum Command {
    Open {
        #[serde(skip_serializing)]
        plan: String,
        session: String,
        rect: Rect,
        time: f64,
        playing: bool,
        seq: u64,
    },
    Rect {
        session: String,
        rect: Rect,
    },
    Transport {
        session: String,
        time: f64,
        playing: bool,
        seq: u64,
        #[serde(default = "seek_by_default")]
        seek: bool,
    },
    Close {
        session: String,
    },
}

fn seek_by_default() -> bool {
    true
}

fn encode(value: &impl Serialize) -> Option<CString> {
    CString::new(serde_json::to_vec(value).ok()?).ok()
}

impl Command {
    fn message(&self, rt: &ProjectRuntime) -> Option<CString> {
        match self {
            Self::Open { rect, .. } | Self::Rect { rect, .. }
                if rect.width < 0. || rect.height < 0. =>
            {
                return None;
            }
            Self::Open { time, .. } | Self::Transport { time, .. } if *time < 0. => return None,
            _ => (),
        }
        match self {
            Self::Open { plan, .. } => rt.native_plans.get(plan)?.open(rt, self),
            _ => encode(self),
        }
    }
}

// One AVPlayer serves the window. A runtime, unlike a path, distinguishes a
// reopened project from the one whose shutdown is still queued.
struct Session {
    runtime: Weak<ProjectRuntime>,
    name: String,
}

impl Session {
    fn belongs_to(&self, rt: &ProjectRuntime) -> bool {
        std::ptr::eq(self.runtime.as_ptr(), rt)
    }

    fn matches(&self, rt: &ProjectRuntime, name: &str) -> bool {
        self.belongs_to(rt) && self.name == name
    }
}

#[derive(Default)]
struct PlayerSessions {
    pending: Option<Arc<Session>>,
    current: Option<Arc<Session>>,
}

impl PlayerSessions {
    fn request(&mut self, rt: &Arc<ProjectRuntime>, name: String) -> Arc<Session> {
        let session = Arc::new(Session {
            runtime: Arc::downgrade(rt),
            name,
        });
        self.pending = Some(session.clone());
        session
    }

    fn target(&self, rt: &ProjectRuntime, name: &str) -> Option<Arc<Session>> {
        self.pending
            .iter()
            .chain(&self.current)
            .find(|s| s.matches(rt, name))
            .cloned()
    }

    fn is_current(&self, session: &Arc<Session>) -> bool {
        self.current
            .as_ref()
            .is_some_and(|s| Arc::ptr_eq(s, session))
    }

    // Tauri may deliver a queued open after another tab has claimed the player.
    fn install(&mut self, session: &Arc<Session>) -> bool {
        if !self
            .pending
            .as_ref()
            .is_some_and(|s| Arc::ptr_eq(s, session))
        {
            return false;
        }
        self.current = self.pending.take();
        true
    }

    fn stop(&mut self, matches: impl Fn(&Session) -> bool) -> Option<Arc<Session>> {
        self.pending.take_if(|s| matches(s));
        self.current.as_ref().filter(|s| matches(s)).cloned()
    }

    fn release(&mut self, session: &Arc<Session>) -> bool {
        self.current.take_if(|s| Arc::ptr_eq(s, session)).is_some()
    }
}

#[cfg(target_os = "macos")]
pub(crate) mod mac {
    use super::*;
    use crate::AppState;
    use std::{
        cell::RefCell,
        ffi::{c_char, c_void, CStr},
    };
    use tauri::{AppHandle, Emitter, Manager, State, Webview};

    extern "C" {
        fn mitty_player_command(
            webview: *mut c_void,
            json: *const c_char,
            callback: extern "C" fn(*const c_char),
        );
    }

    // Register requests before dispatch, but touch AVFoundation and the
    // callback handle only on the main thread, outside the lock.
    static SESSIONS: Mutex<PlayerSessions> = Mutex::new(PlayerSessions {
        pending: None,
        current: None,
    });

    thread_local! {
        static EVENTS: RefCell<Option<AppHandle>> = const { RefCell::new(None) };
    }

    extern "C" fn event(json: *const c_char) {
        // SAFETY: the player lends a NUL-terminated UTF-8 buffer for this call.
        let bytes = unsafe { CStr::from_ptr(json) }.to_bytes();
        if let Ok(payload) = serde_json::from_slice::<serde_json::Value>(bytes) {
            EVENTS.with_borrow(|app| {
                if let Some(app) = app {
                    let _ = app.emit("native-playback", payload);
                }
            });
        }
    }

    fn stop(app: &AppHandle, matches: impl Fn(&Session) -> bool) -> Result<(), String> {
        let Some(session) = SESSIONS.lock().unwrap().stop(matches) else {
            return Ok(());
        };
        app.run_on_main_thread(move || {
            if SESSIONS.lock().unwrap().release(&session) {
                EVENTS.take();
                // SAFETY: shutdown is the only operation accepting a null view.
                unsafe {
                    mitty_player_command(
                        std::ptr::null_mut(),
                        c"{\"op\":\"shutdown\"}".as_ptr(),
                        event,
                    )
                };
            }
        })
        .map_err(|e| e.to_string())
    }

    pub(crate) fn shutdown_project(app: &AppHandle, rt: &ProjectRuntime) {
        let _ = stop(app, |s| s.belongs_to(rt));
    }

    pub(crate) fn shutdown(app: &AppHandle) {
        let _ = stop(app, |_| true);
    }

    #[tauri::command]
    pub(crate) fn native_playback(
        project_root: String,
        webview: Webview,
        state: State<'_, AppState>,
        command: Command,
    ) -> Result<(), String> {
        let rt = state.project(&project_root)?;
        let (target, opening) = match &command {
            Command::Close { session } => {
                return stop(webview.app_handle(), |s| s.matches(&rt, session));
            }
            Command::Open { session, .. } => {
                (SESSIONS.lock().unwrap().request(&rt, session.clone()), true)
            }
            Command::Rect { session, .. } | Command::Transport { session, .. } => {
                let Some(target) = SESSIONS.lock().unwrap().target(&rt, session) else {
                    return Ok(());
                };
                (target, false)
            }
        };
        let message = command
            .message(&rt)
            .ok_or("Playback plan or source changed")?;
        let app = webview.app_handle().clone();
        webview
            .with_webview(move |view| {
                if !app.state::<AppState>().is_open(&rt) {
                    return;
                }
                if opening {
                    if !SESSIONS.lock().unwrap().install(&target) {
                        return;
                    }
                    EVENTS.set(Some(app));
                } else if !SESSIONS.lock().unwrap().is_current(&target) {
                    return;
                }
                // SAFETY: Tauri lends the WKWebView on the main thread. The native
                // bridge reads the message synchronously and retains its own data.
                unsafe { mitty_player_command(view.inner(), message.as_ptr(), event) };
            })
            .map_err(|e| e.to_string())
    }
}

#[cfg(target_os = "macos")]
pub(crate) use mac::shutdown;

#[cfg(test)]
mod tests;
