mod bridge;
mod cli;
mod clips;
mod cut_history;
mod descriptions;
mod desktop;
mod edit;
mod layers;
mod location_tags;
mod notes;
mod profiles;
mod project;
pub use cli::run_cli;
mod db;
mod ideas;
mod manifest;
mod media;
mod memory;
mod models;
#[cfg(any(target_os = "macos", test))]
mod native_playback;
mod nesting;
mod pty;
mod sequence;
mod speech;
mod storyboard;
mod subtitles;
mod trash;
mod watcher;
mod worker;

use desktop::AppState;
use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default();
    #[cfg(target_os = "macos")]
    let builder = builder
        .menu(desktop::menu::build)
        .on_menu_event(desktop::menu::handle);
    builder
        .plugin(tauri_plugin_dialog::init())
        .manage(AppState::default())
        .manage(bridge::Replies::default())
        .setup(|app| {
            if let Err(e) = bridge::start(app.handle().clone()) {
                eprintln!("Mitty CLI unavailable: {e}");
            }
            Ok(())
        })
        .on_page_load(|_webview, _page| {
            #[cfg(target_os = "macos")]
            if matches!(_page.event(), tauri::webview::PageLoadEvent::Started) {
                native_playback::shutdown(_webview.app_handle());
            }
        })
        .on_window_event(|_window, _event| {
            #[cfg(target_os = "macos")]
            if matches!(_event, tauri::WindowEvent::Destroyed) {
                native_playback::shutdown(_window.app_handle());
            }
        })
        .register_uri_scheme_protocol("mitty", |ctx, request| {
            let state = ctx.app_handle().state::<AppState>();
            desktop::protocol::serve_media(&state, request)
        })
        .invoke_handler(tauri::generate_handler![
            desktop::projects::get_default_location,
            desktop::projects::canonical_project_root,
            desktop::projects::create_new_project,
            desktop::projects::open_project,
            desktop::projects::close_project,
            desktop::terminal::project_activity,
            desktop::asset_files::asset_file_path,
            desktop::asset_files::reveal_asset,
            desktop::asset_files::open_asset_with,
            desktop::assets::update_asset_position,
            desktop::assets::toggle_asset_pick,
            desktop::assets::set_reference_rejected,
            desktop::assets::set_asset_tags,
            desktop::assets::pool_list,
            desktop::assets::pool_edit,
            desktop::projects::refresh_project,
            desktop::projects::trash_item,
            desktop::projects::rebuild_index,
            desktop::projects::get_stats,
            desktop::projects::location_tags,
            desktop::projects::order_acts,
            desktop::clips::clip_outline,
            desktop::clips::set_clip_archived,
            desktop::clips::move_clip,
            desktop::clips::group_clips,
            desktop::clips::ungroup_clip,
            desktop::cuts::get_cut,
            desktop::cuts::preview_cut,
            #[cfg(target_os = "macos")]
            native_playback::mac::native_playback,
            desktop::cuts::save_cut,
            desktop::cuts::edit_cut,
            desktop::cuts::preview_clip_drag,
            desktop::cuts::resolve_trim_durations,
            desktop::cuts::step_cut_history,
            bridge::control_ready,
            bridge::control_reply,
            desktop::cuts::export_cut,
            desktop::cuts::export_subtitle_versions,
            desktop::captions::prepare_whisper,
            desktop::captions::subtitle_presets,
            desktop::captions::save_subtitle_presets,
            subtitles::subtitle_catalog,
            subtitles::subtitle_highlights,
            desktop::assets::layer_image,
            desktop::assets::asset_shots,
            desktop::assets::waveform_levels,
            desktop::documents::project_memory,
            desktop::documents::get_act_draft,
            desktop::documents::save_act_draft,
            desktop::ideas::get_ideas,
            desktop::ideas::save_ideas,
            desktop::ideas::import_idea_files,
            desktop::ideas::paste_idea_image,
            desktop::documents::get_storyboard,
            desktop::documents::save_storyboard,
            desktop::documents::prepare_storyboard_reference,
            desktop::assets::save_asset_srt,
            desktop::assets::archive_asset_to_act,
            desktop::assets::archive_asset_to_pool,
            desktop::assets::import_media_files,
            desktop::projects::create_bucket,
            desktop::projects::rename_bucket,
            desktop::terminal::pty_spawn,
            desktop::terminal::pty_write,
            desktop::terminal::pty_resize,
            desktop::terminal::pty_kill,
        ])
        .build(tauri::generate_context!())
        .expect("error while building Mitty")
        .run(|app, event| {
            if matches!(event, tauri::RunEvent::Exit) {
                let _ = app.state::<AppState>().close_all();
                bridge::cleanup(app);
            }
        });
}
