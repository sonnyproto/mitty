use portable_pty::{native_pty_system, Child, CommandBuilder, MasterPty, PtySize};
use std::io::{Read, Write};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use tauri::ipc::{Channel, Response};

pub struct PtySession {
    master: Mutex<Box<dyn MasterPty + Send>>,
    writer: Mutex<Box<dyn Write + Send>>,
    child: Box<dyn Child + Send + Sync>,
}

impl PtySession {
    pub fn spawn(
        cwd: PathBuf,
        cols: u16,
        rows: u16,
        output: Channel<Response>,
    ) -> Result<Arc<Self>, String> {
        let pty_system = native_pty_system();
        let pair = pty_system
            .openpty(PtySize {
                rows: rows.max(4),
                cols: cols.max(16),
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|e| format!("failed to open pty: {e}"))?;

        let mut cmd = build_shell_command();
        // Keep desktop commands bound to this shell's project across tab
        // switches and directory changes, even if Mitty inherited another root.
        cmd.env("MITTY_PROJECT", &cwd);
        cmd.cwd(cwd);
        // A child editor started by an embedded shell must never inherit a
        // parent's optional permission to feed keystrokes into its terminal.
        cmd.env_remove("MITTY_CLI_ALLOW_PTY");
        // Finder and Explorer can launch Mitty without the login shell's PATH.
        // Let an agent inside this project's PTY find a per-user install, too.
        let install = std::env::var_os("MITTY_BIN_DIR")
            .map(PathBuf::from)
            .or_else(|| dirs::home_dir().map(|home| home.join(".local").join("bin")));
        if let Some(dir) = install.filter(|dir| {
            dir.is_absolute()
                && dir
                    .join(if cfg!(windows) { "mitty.exe" } else { "mitty" })
                    .is_file()
        }) {
            let old = std::env::var_os("PATH").unwrap_or_default();
            let mut paths: Vec<_> = std::env::split_paths(&old).collect();
            if !paths.contains(&dir) {
                paths.push(dir);
                if let Ok(path) = std::env::join_paths(paths) {
                    cmd.env("PATH", path);
                }
            }
        }
        cmd.env("TERM", "xterm-256color");
        cmd.env("COLORTERM", "truecolor");

        let mut reader = pair
            .master
            .try_clone_reader()
            .map_err(|e| format!("failed to clone pty reader: {e}"))?;
        let writer = pair
            .master
            .take_writer()
            .map_err(|e| format!("failed to take pty writer: {e}"))?;

        let child = pair
            .slave
            .spawn_command(cmd)
            .map_err(|e| format!("failed to spawn shell: {e}"))?;
        drop(pair.slave);

        let session = Arc::new(Self {
            master: Mutex::new(pair.master),
            writer: Mutex::new(writer),
            child,
        });

        std::thread::spawn(move || {
            let mut buf = [0u8; 4096];
            loop {
                match reader.read(&mut buf) {
                    Ok(0) => break,
                    Ok(n) => {
                        if output.send(Response::new(buf[..n].to_vec())).is_err() {
                            break;
                        }
                    }
                    Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
                    Err(_) => break,
                }
            }
            // One ordered byte stream per tab. A zero-length frame means EOF.
            let _ = output.send(Response::new(Vec::<u8>::new()));
        });

        Ok(session)
    }

    pub(crate) fn process_id(&self) -> Option<u32> {
        self.child.process_id()
    }

    pub fn write(&self, data: &str) -> Result<(), String> {
        let mut w = self.writer.lock().map_err(|e| e.to_string())?;
        w.write_all(data.as_bytes())
            .map_err(|e| format!("pty write failed: {e}"))?;
        let _ = w.flush();
        Ok(())
    }

    pub fn resize(&self, cols: u16, rows: u16) -> Result<(), String> {
        let master = self.master.lock().map_err(|e| e.to_string())?;
        master
            .resize(PtySize {
                rows: rows.max(4),
                cols: cols.max(16),
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|e| format!("pty resize failed: {e}"))
    }
}

impl Drop for PtySession {
    fn drop(&mut self) {
        if matches!(self.child.try_wait(), Ok(None)) && self.child.kill().is_ok() {
            let _ = self.child.wait();
        }
    }
}

#[cfg(test)]
fn build_shell_command() -> CommandBuilder {
    // PTY lifetime tests must never load the user's interactive profile.
    #[cfg(windows)]
    {
        let mut cmd = CommandBuilder::new("powershell.exe");
        cmd.arg("-NoProfile");
        cmd
    }
    #[cfg(not(windows))]
    {
        let mut cmd = CommandBuilder::new("/bin/sh");
        cmd.env_remove("ENV");
        cmd.env_remove("BASH_ENV");
        cmd
    }
}

#[cfg(not(test))]
fn build_shell_command() -> CommandBuilder {
    #[cfg(windows)]
    {
        let mut cmd = CommandBuilder::new("powershell.exe");
        cmd.arg("-NoLogo");
        cmd
    }
    #[cfg(not(windows))]
    {
        let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".to_string());
        let mut cmd = CommandBuilder::new(shell);
        cmd.arg("-l");
        cmd
    }
}
