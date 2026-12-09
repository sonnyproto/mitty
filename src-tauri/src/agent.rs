use serde::Serialize;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use tauri::{AppHandle, Emitter};
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::Command;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentChunkEvent {
    pub run_id: String,
    pub text: String,
    pub is_err: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentDoneEvent {
    pub run_id: String,
    pub ok: bool,
    pub error: Option<String>,
}

fn resolve_claude_bin() -> Option<PathBuf> {
    #[cfg(windows)]
    let names = ["claude.exe", "claude.cmd", "claude"];
    #[cfg(not(windows))]
    let names = ["claude"];

    if let Ok(path_var) = std::env::var("PATH") {
        for dir in std::env::split_paths(&path_var) {
            for name in names {
                let candidate = dir.join(name);
                if candidate.is_file() {
                    return Some(candidate);
                }
            }
        }
    }

    let mut fallbacks: Vec<PathBuf> = Vec::new();
    #[cfg(not(windows))]
    {
        fallbacks.push(PathBuf::from("/opt/homebrew/bin/claude"));
        fallbacks.push(PathBuf::from("/usr/local/bin/claude"));
        if let Ok(h) = std::env::var("HOME").map(PathBuf::from) {
            fallbacks.push(h.join(".local/bin/claude"));
            fallbacks.push(h.join(".npm-global/bin/claude"));
            fallbacks.push(h.join(".bun/bin/claude"));
        }
    }
    #[cfg(windows)]
    {
        if let Ok(appdata) = std::env::var("APPDATA").map(PathBuf::from) {
            fallbacks.push(appdata.join("npm").join("claude.cmd"));
        }
        if let Ok(profile) = std::env::var("USERPROFILE").map(PathBuf::from) {
            fallbacks.push(profile.join(".local").join("bin").join("claude.exe"));
        }
    }
    fallbacks.into_iter().find(|p| p.is_file())
}

pub fn spawn_agent_run(
    run_id: String,
    project_root: PathBuf,
    prompt: String,
    context_summary: String,
    cancel_flag: Arc<AtomicBool>,
    app: AppHandle,
) {
    tauri::async_runtime::spawn(async move {
        let Some(claude_bin) = resolve_claude_bin() else {
            let _ = app.emit(
                "mitty:agent-done",
                AgentDoneEvent {
                    run_id,
                    ok: false,
                    error: Some(
                        "Claude Code CLI (`claude`) not found in PATH. Install it or copy the context prompt to your terminal."
                            .to_string(),
                    ),
                },
            );
            return;
        };

        let full_prompt = if context_summary.trim().is_empty() {
            prompt
        } else {
            format!(
                "You are working inside a Mitty film project at `{}`.\nCurrent UI context:\n{}\n\nPlain-text files you can read/edit directly (Mitty watches them live):\n- `.mitty/board.yaml` (canvas positions & picked frames)\n- `cut.yaml` inside active episode (or `.mitty/cut.yaml` in single-episode mode; tracks: v1, a1, a2; J-cut/L-cut via independent startSec/inSec/durationSec & linkId)\n\nUser request:\n{}",
                project_root.display(),
                context_summary,
                prompt
            )
        };

        #[allow(unused_mut)]
        let mut cmd = Command::new(&claude_bin);
        #[cfg(windows)]
        cmd.creation_flags(0x0800_0000);
        let child_res = cmd
            .current_dir(&project_root)
            .args(["-p", &full_prompt, "--output-format", "text"])
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn();

        let mut child = match child_res {
            Ok(c) => c,
            Err(e) => {
                let _ = app.emit(
                    "mitty:agent-done",
                    AgentDoneEvent {
                        run_id,
                        ok: false,
                        error: Some(format!("failed to start claude: {e}")),
                    },
                );
                return;
            }
        };

        let stdout = child.stdout.take();
        let stderr = child.stderr.take();

        let run_out = run_id.clone();
        let app_out = app.clone();
        let out_task = tokio::spawn(async move {
            if let Some(out) = stdout {
                let mut lines = BufReader::new(out).lines();
                while let Ok(Some(line)) = lines.next_line().await {
                    let _ = app_out.emit(
                        "mitty:agent-chunk",
                        AgentChunkEvent {
                            run_id: run_out.clone(),
                            text: format!("{line}\n"),
                            is_err: false,
                        },
                    );
                }
            }
        });

        let run_err = run_id.clone();
        let app_err = app.clone();
        let err_task = tokio::spawn(async move {
            if let Some(err) = stderr {
                let mut lines = BufReader::new(err).lines();
                while let Ok(Some(line)) = lines.next_line().await {
                    let _ = app_err.emit(
                        "mitty:agent-chunk",
                        AgentChunkEvent {
                            run_id: run_err.clone(),
                            text: format!("{line}\n"),
                            is_err: true,
                        },
                    );
                }
            }
        });

        let status = loop {
            if cancel_flag.load(Ordering::Relaxed) {
                let _ = child.kill().await;
                break None;
            }
            match child.try_wait() {
                Ok(Some(st)) => break Some(st),
                Ok(None) => tokio::time::sleep(std::time::Duration::from_millis(80)).await,
                Err(_) => break None,
            }
        };

        let _ = out_task.await;
        let _ = err_task.await;

        let (ok, error) = match status {
            Some(st) if st.success() => (true, None),
            Some(st) => (false, Some(format!("claude exited with {st}"))),
            None if cancel_flag.load(Ordering::Relaxed) => (false, Some("cancelled".to_string())),
            None => (false, Some("claude process terminated".to_string())),
        };

        let _ = app.emit("mitty:agent-done", AgentDoneEvent { run_id, ok, error });
    });
}

pub fn check_claude_available() -> bool {
    resolve_claude_bin().is_some()
}

pub fn format_project_hint(project_root: &Path) -> String {
    project_root.to_string_lossy().to_string()
}
