// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod browser_policy;
mod cleaner;
mod cli;
mod cmd;
mod config;
mod config_watcher;
mod data_roots;
mod data_roots_cmd;
mod diagnostics;
mod dictation_indicator;
mod error;
mod ffmpeg;
mod handoff;
mod keepawake;
mod logging;
mod meeting_browser;
mod meeting_prompt;
mod meeting_schemes;
mod server;
mod setup;
mod transcript;
mod tray;
mod updater;
mod video_recorder;
use tauri::Emitter;

#[cfg(target_os = "macos")]
mod dock;
#[cfg(target_os = "macos")]
mod system_audio;

// The meeting window asks this module where scheme registration stands on every
// platform; the implementations themselves are per-OS with a stubbed fallback.
mod custom_protocol;

use eyre::{eyre, Result};
use tauri::Manager;
use tauri_plugin_window_state::StateFlags;

use error::LogError;

#[tokio::main]
async fn main() -> Result<()> {
    // Attach console in Windows:
    #[cfg(all(windows, not(debug_assertions)))]
    cli::attach_console();

    #[allow(unused_mut)]
    let mut builder = tauri::Builder::default()
        .manage(tray::TrayState::default())
        .manage(keepawake::KeepAwake::new())
        .manage(updater::PendingUpdate::default())
        .manage(tokio::sync::Mutex::<Option<handoff::HandoffState>>::new(None))
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_http::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_single_instance::init(|app, argv, cwd| {
            tracing::debug!("{}, {argv:?}, {cwd}", app.package_info().name);
            tray::show_main_window(app);
            app.emit("single-instance", argv).map_err(|e| eyre!("{:?}", e)).log_error();
        }))
        .setup(|app| {
            setup::setup(app)?;

            Ok(())
        })
        .plugin(
            tauri_plugin_window_state::Builder::default()
                .with_state_flags(!StateFlags::VISIBLE)
                .with_denylist(&["meeting-prompt"])
                .build(),
        )
        .plugin(tauri_plugin_store::Builder::default().build())
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_os::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::default().build())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            Some(vec![cli::AUTOSTART_ARG]),
        ));

    #[cfg(target_os = "macos")]
    {
        builder = builder.plugin(tauri_nspanel::init());
    }

    let app = builder
        .invoke_handler(tauri::generate_handler![
            cmd::download::download_file,
            cmd::handoff_cmd::handoff_status,
            cmd::handoff_cmd::handoff_start,
            cmd::handoff_cmd::handoff_stop,
            cmd::handoff_cmd::handoff_regenerate_token,
            cmd::handoff_cmd::handoff_revoke_device,
            cmd::handoff_cmd::handoff_revoke_all,
            cmd::keepawake_cmd::keepawake_start,
            cmd::keepawake_cmd::keepawake_stop,
            cmd::app::get_cargo_features,
            cmd::config::write_config_atomically,
            cmd::config::get_config_path,
            diagnostics::prepare_issue_report,
            diagnostics::prepare_debug_bundle,
            diagnostics::debug_bundle_contents,
            cmd::skill::install_agent_skill,
            cmd::skill::get_agent_paths,
            tray::set_tray,
            cmd::transcribe::transcribe,
            cmd::files::glob_files,
            cmd::files::pick_media_paths,
            cmd::download::download_model,
            cmd::download::delete_model_file,
            cmd::download::check_model_files,
            cmd::download::cleanup_partial_downloads,
            cmd::server_cmd::load_model,
            cmd::server_cmd::load_model_with_residency,
            cmd::server_cmd::get_gpu_devices,
            cmd::server_cmd::get_model_metadata,
            cmd::server_cmd::get_api_base_url,
            cmd::server_cmd::api_server_enabled,
            cmd::server_cmd::start_api_server,
            cmd::server_cmd::stop_api_server,
            cmd::server_cmd::stop_api_server_process,
            cmd::app::get_commit_hash,
            cmd::app::is_avx2_enabled,
            cmd::app::is_online,
            cmd::files::get_path_dst,
            cmd::app::get_logs,
            cmd::files::open_path,
            cmd::files::get_save_path,
            cmd::files::get_argv,
            cmd::files::get_default_projects_path,
            cmd::audio::get_audio_devices,
            cmd::audio::validate_recording_devices,
            cmd::audio::estimate_recording_disk_use,
            cmd::audio::start_record,
            cmd::audio::recording_active,
            cmd::live::transcribe_live_window,
            cmd::app::get_models_folder,
            cmd::app::get_logs_folder,
            cmd::app::show_log_path,
            cmd::app::show_temp_path,
            cmd::files::get_ffmpeg_path,
            cmd::ytdlp::download_audio,
            cmd::ytdlp::get_temp_path,
            cmd::ytdlp::get_latest_ytdlp_version,
            cmd::app::is_crashed_recently,
            cmd::app::rename_crash_file,
            cmd::app::type_text,
            cmd::permissions::request_system_audio_permission,
            cmd::permissions::open_system_audio_settings,
            cmd::permissions::get_system_audio_permission_status,
            cmd::permissions::get_microphone_permission_status,
            cmd::permissions::request_microphone_permission,
            cmd::permissions::open_microphone_settings,
            cmd::permissions::get_screen_recording_permission_status,
            cmd::permissions::request_screen_recording_permission,
            cmd::permissions::open_screen_recording_settings,
            dictation_indicator::get_dictation_indicator_enabled,
            dictation_indicator::set_dictation_indicator_enabled,
            dictation_indicator::show_dictation_indicator,
            dictation_indicator::get_dictation_indicator_state,
            dictation_indicator::dictation_indicator_ready,
            dictation_indicator::hide_dictation_indicator,
            meeting_browser::open_meeting_browser,
            meeting_browser::meeting_browser_session,
            meeting_browser::meeting_browser_navigate,
            meeting_browser::meeting_browser_load,
            meeting_browser::meeting_browser_open_external,
            meeting_browser::meeting_browser_close,
            meeting_browser::meeting_browser_confirm_close,
            meeting_browser::browser_set_chrome_expanded,
            meeting_browser::browser_allowed_hosts,
            meeting_browser::browser_blocked_hosts,
            meeting_browser::browser_allow_host,
            meeting_browser::browser_remove_allowed_host,
            meeting_browser::get_browser_policy,
            meeting_browser::set_browser_policy,
            meeting_browser::browser_resource_filter_supported,
            meeting_browser::open_meeting_link,
            meeting_browser::meeting_browser_retry,
            meeting_browser::meeting_schemes_supported,
            meeting_browser::meeting_schemes_enabled,
            meeting_browser::set_meeting_schemes_enabled,
            meeting_prompt::get_meeting_detection_enabled,
            meeting_prompt::set_meeting_detection_enabled,
            meeting_prompt::meeting_detection_status,
            meeting_prompt::get_meeting_prompt_state,
            meeting_prompt::dismiss_meeting_prompt,
            meeting_prompt::meeting_prompt_ready,
            video_recorder::video_capture_status,
            video_recorder::video_encoder_options,
            video_recorder::video_recording_state,
            video_recorder::start_video_recording,
            video_recorder::stop_video_recording,
            video_recorder::mux_video_audio,
            updater::update_check,
            updater::update_download,
            updater::update_install
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application");

    app.run(|app, event| match event {
        // Clicking the dock icon while the window is hidden in the tray has to bring it back;
        // macOS reports the click here rather than as a window event.
        #[cfg(target_os = "macos")]
        tauri::RunEvent::Reopen { has_visible_windows, .. } => {
            if !has_visible_windows {
                tray::show_main_window(app);
            }
        }
        tauri::RunEvent::ExitRequested { .. } | tauri::RunEvent::Exit => {
            // A base URL left in the config file would point an agent at a dead port.
            cmd::config::set_api_base_url(app, None).log_error();
            let mutex = app.state::<tokio::sync::Mutex<setup::ServerState>>();
            if let Ok(mut guard) = mutex.try_lock() {
                if let Some(ref mut process) = guard.process {
                    process.kill();
                }
            };
            // Drop the handoff router so the iroh endpoint closes cleanly.
            let handoff = app.state::<tokio::sync::Mutex<Option<handoff::HandoffState>>>();
            if let Ok(mut guard) = handoff.try_lock() {
                guard.take();
            };
        }
        _ => {}
    });
    Ok(())
}
