//! The app: plugins, state and every command. A library so Android can load it
//! (`mobile_entry_point`); src/main.rs runs it on desktop.

mod error;
mod files;
mod history;
mod storage;
mod yahoo;

use tauri_plugin_log::{Target, TargetKind};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let log = tauri_plugin_log::Builder::new()
        .level(log::LevelFilter::Info)
        .targets([
            Target::new(TargetKind::Stdout),
            Target::new(TargetKind::LogDir { file_name: None }),
            Target::new(TargetKind::Webview),
        ])
        .rotation_strategy(tauri_plugin_log::RotationStrategy::KeepOne)
        .build();

    let builder = tauri::Builder::default();
    // Desktop only: one window, its size and place, updates, a global shortcut and relaunch.
    // On Android each of these is the system's job (and a new version is a new APK).
    #[cfg(desktop)]
    let builder = {
        use tauri::Manager;
        builder
            // Must be the first plugin: opening the app again focuses the running window.
            .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
                if let Some(w) = app.get_webview_window("main") {
                    let _ = w.show();
                    let _ = w.unminimize();
                    let _ = w.set_focus();
                }
            }))
            .plugin(tauri_plugin_window_state::Builder::default().build())
            .plugin(tauri_plugin_global_shortcut::Builder::new().build())
            .plugin(tauri_plugin_updater::Builder::new().build())
            .plugin(tauri_plugin_process::init())
    };

    builder
        .plugin(log)
        .plugin(tauri_plugin_dialog::init())
        // Used from Rust only (files.rs: reads Android content:// URIs); no permission lets the
        // webview call it.
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_notification::init())
        .manage(yahoo::Yahoo::default())
        .manage(storage::WriteLock::default())
        // Every command the frontend can call. Add yours here and expose it in src/platform/.
        .invoke_handler(tauri::generate_handler![
            storage::storage_read,
            storage::storage_write,
            storage::storage_clear,
            storage::storage_dir,
            storage::log_dir,
            files::pick_files,
            files::open_text,
            files::save_as,
            files::save_bytes,
            yahoo::yahoo_history,
            yahoo::yahoo_search,
            yahoo::yahoo_profile,
            history::history_csv,
        ])
        .setup(|app| {
            log::info!(
                "{} {} started",
                app.package_info().name,
                app.package_info().version
            );
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running the app");
}
