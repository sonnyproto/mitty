use super::AppState;
use crate::pty::PtySession;
use std::{
    collections::{BTreeSet, HashMap},
    path::{Path, PathBuf},
    sync::Arc,
};
use sysinfo::{Pid, ProcessRefreshKind, ProcessStatus, ProcessesToUpdate, System};
use tauri::{
    ipc::{Channel, Response},
    State,
};

#[derive(Default)]
pub(super) struct Shells {
    // Replaced on WebView reload even when the runtime stays open.
    owner: Arc<()>,
    sessions: HashMap<String, Arc<PtySession>>,
}

#[derive(serde::Serialize)]
pub(crate) struct ProjectActivity {
    programs: Vec<String>,
    exports: usize,
}

// Only collect process names and relationships, on demand. A shell at its
// prompt has no children. Follow descendants too, e.g. a CLI under a wrapper.
fn child_programs(mut parents: Vec<Pid>) -> Vec<String> {
    let mut system = System::new();
    system.refresh_processes_specifics(
        ProcessesToUpdate::All,
        false,
        ProcessRefreshKind::nothing(),
    );
    let mut children = HashMap::new();
    for process in system.processes().values() {
        if process.thread_kind().is_some()
            || matches!(
                process.status(),
                ProcessStatus::Zombie | ProcessStatus::Dead
            )
        {
            continue;
        }
        if let Some(parent) = process.parent() {
            children
                .entry(parent)
                .or_insert_with(Vec::new)
                .push(process);
        }
    }
    let mut names = BTreeSet::new();
    while let Some(parent) = parents.pop() {
        if let Some(programs) = children.remove(&parent) {
            for program in programs {
                parents.push(program.pid());
                names.insert(program.name().to_string_lossy().into_owned());
            }
        }
    }
    names.into_iter().collect()
}

impl AppState {
    async fn activity(&self, root: &str) -> Result<ProjectActivity, String> {
        let (runtime, shells) = {
            let projects = self.projects()?;
            let project = projects.get(Path::new(root)).ok_or("project is not open")?;
            let shells = project
                .shells
                .sessions
                .values()
                .filter_map(|session| session.process_id().map(Pid::from_u32))
                .collect::<Vec<_>>();
            (project.runtime.clone(), shells)
        };
        let programs = if shells.is_empty() {
            Vec::new()
        } else {
            tauri::async_runtime::spawn_blocking(move || child_programs(shells))
                .await
                .map_err(|e| e.to_string())?
        };
        if !self.is_open(&runtime) {
            return Err("project session changed".into());
        }
        Ok(ProjectActivity {
            programs,
            exports: runtime.active_exports(),
        })
    }

    fn shell(&self, id: &str) -> Result<Arc<PtySession>, String> {
        self.projects()?
            .values()
            .find_map(|project| project.shells.sessions.get(id).cloned())
            .ok_or_else(|| "terminal is not running".into())
    }

    fn take_shell(&self, id: &str) -> Result<Option<Arc<PtySession>>, String> {
        Ok(self
            .projects()?
            .values_mut()
            .find_map(|project| project.shells.sessions.remove(id)))
    }

    async fn spawn_shell(
        &self,
        root: &Path,
        cols: u16,
        rows: u16,
        output: Channel<Response>,
    ) -> Result<String, String> {
        let owner = self
            .projects()?
            .get(root)
            .ok_or("project is not open")?
            .shells
            .owner
            .clone();
        // Do not hold the registry lock while the OS starts a child. Closing
        // or reloading this workspace invalidates the destination for its I/O.
        let cwd = root.to_owned();
        let session = tauri::async_runtime::spawn_blocking(move || {
            PtySession::spawn(cwd, cols, rows, output)
        })
        .await
        .map_err(|e| e.to_string())??;
        let id = uuid::Uuid::new_v4().to_string();
        let mut projects = self.projects()?;
        let project = projects
            .get_mut(root)
            .filter(|p| Arc::ptr_eq(&owner, &p.shells.owner))
            .ok_or("project session changed")?;
        project.shells.sessions.insert(id.clone(), session);
        Ok(id)
    }
}

#[tauri::command]
pub(crate) async fn project_activity(
    project_root: String,
    state: State<'_, AppState>,
) -> Result<ProjectActivity, String> {
    state.activity(&project_root).await
}

#[tauri::command]
pub(crate) async fn pty_spawn(
    project_root: PathBuf,
    cols: u16,
    rows: u16,
    output: Channel<Response>,
    state: State<'_, AppState>,
) -> Result<String, String> {
    state.spawn_shell(&project_root, cols, rows, output).await
}

#[tauri::command]
pub(crate) fn pty_write(
    session_id: String,
    data: String,
    state: State<'_, AppState>,
) -> Result<(), String> {
    state.shell(&session_id)?.write(&data)
}

#[tauri::command]
pub(crate) fn pty_resize(
    session_id: String,
    cols: u16,
    rows: u16,
    state: State<'_, AppState>,
) -> Result<(), String> {
    state.shell(&session_id)?.resize(cols, rows)
}

#[tauri::command]
pub(crate) async fn pty_kill(session_id: String, state: State<'_, AppState>) -> Result<(), String> {
    if let Some(session) = state.take_shell(&session_id)? {
        tauri::async_runtime::spawn_blocking(move || drop(session))
            .await
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::desktop::Open;
    use std::{sync::mpsc, time::Duration};
    use tauri::ipc::InvokeResponseBody;

    fn output() -> (Channel<Response>, mpsc::Receiver<()>) {
        let (tx, rx) = mpsc::channel();
        let channel = Channel::new(move |data| {
            if matches!(data, InvokeResponseBody::Raw(bytes) if bytes.is_empty()) {
                let _ = tx.send(());
            }
            Ok(())
        });
        (channel, rx)
    }

    #[tokio::test]
    async fn exports_are_counted_per_project_and_released_on_errors() {
        let dir = tempfile::tempdir().unwrap();
        let state = AppState::default();
        let a = state
            .open(Open::Create(dir.path().join("A")), None)
            .unwrap();
        let b = state
            .open(Open::Create(dir.path().join("B")), None)
            .unwrap();
        let rt = state.project(&a.project_root).unwrap();
        let first = rt.start_export();
        let second = rt.start_export();
        assert_eq!(state.activity(&a.project_root).await.unwrap().exports, 2);
        assert_eq!(state.activity(&b.project_root).await.unwrap().exports, 0);
        drop(first);
        assert_eq!(rt.active_exports(), 1);
        let ep = crate::project::episode(&a.structure, None).unwrap();
        let cut = rt
            .read_cut_shared(&ep, &crate::sequence::Target::Original, None)
            .unwrap();
        assert!(rt
            .export_cut(
                &cut,
                &dir.path().join("wrong.extension"),
                false,
                Default::default()
            )
            .await
            .is_err());
        assert_eq!(rt.active_exports(), 1);
        drop(second);
        assert_eq!(state.activity(&a.project_root).await.unwrap().exports, 0);
        state.close(&a.project_root).unwrap();
        assert!(state.activity(&a.project_root).await.is_err());
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn idle_shells_are_silent_and_a_child_only_appears_in_its_project() {
        let dir = tempfile::tempdir().unwrap();
        let state = AppState::default();
        let a = state
            .open(Open::Create(dir.path().join("A")), None)
            .unwrap();
        let b = state
            .open(Open::Create(dir.path().join("B")), None)
            .unwrap();
        let first = state
            .spawn_shell(Path::new(&a.project_root), 80, 24, output().0)
            .await
            .unwrap();
        state
            .spawn_shell(Path::new(&b.project_root), 80, 24, output().0)
            .await
            .unwrap();
        assert!(state
            .activity(&a.project_root)
            .await
            .unwrap()
            .programs
            .is_empty());
        state
            .shell(&first)
            .unwrap()
            .write("/bin/sleep 3\r")
            .unwrap();
        let limit = std::time::Instant::now() + Duration::from_secs(2);
        loop {
            let programs = state.activity(&a.project_root).await.unwrap().programs;
            if programs.iter().any(|name| name == "sleep") {
                break;
            }
            assert!(
                std::time::Instant::now() < limit,
                "child not found: {programs:?}"
            );
            tokio::time::sleep(Duration::from_millis(30)).await;
        }
        assert!(state
            .activity(&b.project_root)
            .await
            .unwrap()
            .programs
            .is_empty());
        state.shell(&first).unwrap().write("\x03").unwrap();
        state.close_all().unwrap();
    }

    #[tokio::test]
    async fn only_the_closed_or_reloaded_projects_shells_end() {
        let dir = tempfile::tempdir().unwrap();
        let state = AppState::default();
        let a = state
            .open(Open::Create(dir.path().join("A")), None)
            .unwrap();
        let b = state
            .open(Open::Create(dir.path().join("B")), None)
            .unwrap();
        let (out_a, eof_a) = output();
        let (out_b, eof_b) = output();
        let first = state
            .spawn_shell(Path::new(&a.project_root), 80, 24, out_a)
            .await
            .unwrap();
        let second = state
            .spawn_shell(Path::new(&b.project_root), 80, 24, out_b)
            .await
            .unwrap();
        state.close(&a.project_root).unwrap();
        assert!(state.shell(&first).is_err());
        eof_a.recv_timeout(Duration::from_secs(5)).unwrap();
        assert!(matches!(eof_b.try_recv(), Err(mpsc::TryRecvError::Empty)));
        state.shell(&second).unwrap().resize(90, 32).unwrap();

        let old = state.project(&b.project_root).unwrap();
        state
            .open(Open::RebuildIndex(b.project_root.clone()), None)
            .unwrap();
        assert!(!state.is_open(&old));
        state.shell(&second).unwrap().resize(100, 32).unwrap();

        let rebuilt = state.project(&b.project_root).unwrap();
        state
            .open(Open::Folder(rebuilt.root.clone()), None)
            .unwrap();
        assert!(state.is_open(&rebuilt));
        assert!(state.shell(&second).is_err());
        eof_b.recv_timeout(Duration::from_secs(5)).unwrap();
    }
}
