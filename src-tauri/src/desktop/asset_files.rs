//! File actions always start with an indexed media ID. The webview supplies
//! neither the source path nor a program to run.
use super::AppState;
use crate::{media, project, worker::ProjectRuntime};
use std::path::PathBuf;
use tauri::State;

fn original(rt: &ProjectRuntime, id: &str) -> Result<PathBuf, String> {
    let asset = rt
        .db
        .get_asset(id)?
        .ok_or("This asset is no longer in the project.")?;
    let path = project::inside(&rt.root, &asset.rel_path)?;
    if media::should_ignore_path(asset.rel_path.as_ref())
        || media::classify_media(&path) != Some(asset.media_kind)
        || !path.is_file()
    {
        return Err("The original media file is missing or unavailable.".into());
    }
    dunce::canonicalize(path).map_err(|e| format!("Cannot locate the original file: {e}"))
}

#[tauri::command]
pub(crate) fn asset_file_path(
    project_root: String,
    id: String,
    state: State<'_, AppState>,
) -> Result<PathBuf, String> {
    let rt = state.project(&project_root)?;
    original(&rt, &id)
}

#[tauri::command]
pub(crate) fn reveal_asset(
    project_root: String,
    id: String,
    state: State<'_, AppState>,
) -> Result<(), String> {
    crate::notes::reveal_in_file_manager(&asset_file_path(project_root, id, state)?)
}

#[tauri::command]
pub(crate) async fn open_asset_with(
    project_root: String,
    id: String,
    window: tauri::WebviewWindow,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let rt = state.project(&project_root)?;
    let path = original(&rt, &id)?;
    #[cfg(target_os = "macos")]
    {
        use tauri_plugin_dialog::DialogExt;
        let chosen = tauri::async_runtime::spawn_blocking(move || {
            window
                .dialog()
                .file()
                .set_parent(&window)
                .set_title("Open With")
                .set_directory("/Applications")
                .add_filter("Applications", &["app"])
                .blocking_pick_file()
        })
        .await
        .map_err(|e| e.to_string())?;
        let Some(chosen) = chosen else { return Ok(()) };
        let app = chosen.into_path().map_err(|e| e.to_string())?;
        if !app.is_absolute()
            || !app.is_dir()
            || app.extension().and_then(|s| s.to_str()) != Some("app")
        {
            return Err("Choose a macOS application.".into());
        }
        if !state.is_open(&rt) || original(&rt, &id)? != path {
            return Err("The project or file changed. Select the file again.".into());
        }
        let output = tokio::process::Command::new("/usr/bin/open")
            .arg("-a")
            .arg(app)
            .arg(path)
            .output()
            .await
            .map_err(|e| e.to_string())?;
        if !output.status.success() {
            return Err(format!(
                "Could not open this file. {}",
                String::from_utf8_lossy(&output.stderr).trim()
            ));
        }
        Ok(())
    }
    #[cfg(target_os = "windows")]
    {
        let _ = window;
        let system = std::env::var_os("SystemRoot").ok_or("Missing Windows system directory")?;
        tokio::process::Command::new(PathBuf::from(system).join("System32").join("OpenWith.exe"))
            .arg(path)
            .spawn()
            .map_err(|e| format!("Cannot show Open With: {e}"))?;
        Ok(())
    }
    #[cfg(target_os = "linux")]
    {
        use gtk::{gio, gio::prelude::AppInfoExt, prelude::*};
        let (send, recv) = tokio::sync::oneshot::channel();
        let parent = window.clone();
        window
            .run_on_main_thread(move || {
                let result = (|| {
                    let parent = parent.gtk_window().map_err(|e| e.to_string())?;
                    let file = gio::File::for_path(&path);
                    let dialog =
                        gtk::AppChooserDialog::new(Some(&parent), gtk::DialogFlags::MODAL, &file);
                    let response = dialog.run();
                    let choice = dialog.app_info();
                    dialog.close();
                    if response == gtk::ResponseType::Ok {
                        choice
                            .ok_or("Choose an application.")?
                            .launch(&[file], None::<&gio::AppLaunchContext>)
                            .map_err(|e| e.to_string())?;
                    }
                    Ok::<_, String>(())
                })();
                let _ = send.send(result);
            })
            .map_err(|e| e.to_string())?;
        recv.await.map_err(|e| e.to_string())?
    }
    #[cfg(not(any(target_os = "linux", target_os = "macos", target_os = "windows")))]
    {
        let _ = (window, path);
        Err("Open With is unavailable on this platform.".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn file_actions_resolve_only_indexed_originals_across_media_libraries() {
        let folder = tempfile::tempdir().unwrap();
        let root = folder.path();
        let lease = ProjectRuntime::try_lease(root).unwrap().unwrap();
        let rt = ProjectRuntime::open(root.to_owned(), None, lease).unwrap();
        let files = [
            "acts/act-01/generations/City Montage #1.mp4",
            "episodes/ep-01/generations/City Montage #2.mp4",
            "assets/characters/Norman/诺曼.png",
            "assets/characters/Arnold/voices/Address.wav",
            "assets/locations/Station/夜景.jpg",
            "ideas/media/Blue & Pink.png",
        ];
        for rel in files {
            let path = root.join(rel);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, b"source").unwrap();
        }
        rt.full_scan(false).unwrap();
        for rel in files {
            let asset = rt.db.get_by_rel_path(rel).unwrap().unwrap();
            let path = root.join(rel);
            assert_eq!(
                original(&rt, &asset.id).unwrap(),
                dunce::canonicalize(&path).unwrap()
            );
            assert!(original(&rt, rel).is_err());
            fs::remove_file(&path).unwrap();
            assert!(original(&rt, &asset.id).is_err());
            #[cfg(unix)]
            {
                let other = root.join("unindexed.png");
                fs::write(&other, b"other").unwrap();
                std::os::unix::fs::symlink(other, &path).unwrap();
                assert!(original(&rt, &asset.id).is_err());
            }
        }
        assert!(original(&rt, "../secret.png").is_err());
    }
}
