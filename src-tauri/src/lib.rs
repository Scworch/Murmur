use std::sync::{
    Arc,
    atomic::{AtomicBool, Ordering},
};
#[cfg_attr(mobile, tauri::mobile_entry_point)]
use tauri::{Emitter, Manager};

mod asr;
mod audio;
mod llm;
mod project_index;
mod resource_manager;
#[cfg(any(windows, target_os = "linux"))]
mod resources;
mod thought;

#[derive(Clone)]
struct RecordingHotkeyState {
    push_toggle: Arc<AtomicBool>,
    push_active: Arc<AtomicBool>,
}

impl RecordingHotkeyState {
    fn update(&self, toggle_mode: bool) {
        self.push_toggle.store(toggle_mode, Ordering::Release);
    }
}

#[tauri::command]
fn configure_recording_hotkey(state: tauri::State<'_, RecordingHotkeyState>, toggle_mode: bool) {
    state.update(toggle_mode);
}

#[derive(Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct CapabilityStatus {
    state: CapabilityState,
    detail: String,
}

#[derive(Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
enum CapabilityState {
    Ready,
    NotImplemented,
    NotConfigured,
}

#[derive(Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct RuntimeStatus {
    microphone: CapabilityStatus,
    tray: CapabilityStatus,
    global_shortcut: CapabilityStatus,
    asr: CapabilityStatus,
    ai_runtime: CapabilityStatus,
}

#[derive(Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct BuildInfo {
    version: String,
    build_id: String,
    profile: String,
    built_at_unix_seconds: Option<u64>,
    executable_path: String,
}

#[tauri::command]
fn get_build_info() -> Result<BuildInfo, String> {
    let executable_path = std::env::current_exe()
        .map_err(|error| format!("Could not read the running executable path: {error}"))?;

    Ok(BuildInfo {
        version: env!("CARGO_PKG_VERSION").to_string(),
        build_id: option_env!("MURMUR_BUILD_ID")
            .unwrap_or("unversioned")
            .to_string(),
        profile: option_env!("MURMUR_BUILD_PROFILE")
            .unwrap_or("unknown")
            .to_string(),
        built_at_unix_seconds: option_env!("MURMUR_BUILD_UNIX_SECONDS")
            .and_then(|value| value.parse().ok()),
        executable_path: executable_path.to_string_lossy().into_owned(),
    })
}

#[tauri::command]
fn get_auto_update_support() -> bool {
    #[cfg(windows)]
    {
        true
    }
    #[cfg(target_os = "linux")]
    {
        std::env::var_os("APPIMAGE").is_some()
    }
    #[cfg(not(any(windows, target_os = "linux")))]
    {
        false
    }
}

/// The overlay window is created at startup from `tauri.conf.json` (hidden) so that
/// toggling it never creates a webview at runtime. Creating a webview from a command
/// runs `wry::InnerWebView::new_in_hwnd` on the IPC handler thread, where the WebView2
/// controller completion callback is never delivered and the call deadlocks, leaving an
/// empty overlay window and a frozen app. Toggling is therefore a pure show/hide of the
/// startup-created window: repeat clicks cannot duplicate windows and never depend on
/// `set_focus` succeeding.
fn toggle_capture_overlay_window(app: &tauri::AppHandle) -> Result<(), String> {
    let window = app.get_webview_window("capture-overlay").ok_or_else(|| {
        log::error!("toggle_capture_overlay: the capture overlay window is missing");
        "The capture overlay window failed to initialize at startup.".to_string()
    })?;
    let visible = window
        .is_visible()
        .map_err(|error| format!("Could not check the capture overlay visibility: {error}"))?;
    log::info!("toggle_capture_overlay: overlay window visible={visible}");
    if let Err(error) = window.set_always_on_top(true) {
        log::warn!("toggle_capture_overlay: could not pin the overlay window: {error}");
    }
    if visible {
        window.hide().map_err(|error| {
            log::error!("toggle_capture_overlay: could not hide the overlay: {error}");
            format!("Could not hide the capture overlay: {error}")
        })
    } else {
        window.show().map_err(|error| {
            log::error!("toggle_capture_overlay: could not show the overlay: {error}");
            format!("Could not show the capture overlay: {error}")
        })
    }
}

#[tauri::command]
fn toggle_capture_overlay(app: tauri::AppHandle) -> Result<(), String> {
    toggle_capture_overlay_window(&app)
}

#[tauri::command]
fn close_capture_overlay(window: tauri::WebviewWindow) -> Result<(), String> {
    window
        .hide()
        .map_err(|error| format!("Could not hide the capture overlay: {error}"))
}

/// Persistent diagnostic trail for overlay/capture problems reported by the UI.
#[tauri::command]
fn write_capture_overlay_diagnostic(message: String) {
    log::info!("capture-overlay: {message}");
}

#[tauri::command]
fn get_runtime_status(
    status: tauri::State<'_, RuntimeStatus>,
    audio: tauri::State<'_, audio::AudioService>,
    asr: tauri::State<'_, asr::AsrService>,
) -> RuntimeStatus {
    let mut current = status.inner().clone();
    current.microphone = match audio.list_devices() {
        Ok(devices) if devices.is_empty() => {
            CapabilityStatus::not_configured("No input devices found")
        }
        Ok(_) => CapabilityStatus::ready("CPAL audio capture available"),
        Err(error) => CapabilityStatus::not_configured(&error),
    };
    current.asr = match asr.status() {
        Ok(asr_status) if asr_status.model_loaded => CapabilityStatus::ready(&asr_status.detail),
        Ok(asr_status) => CapabilityStatus::not_configured(&asr_status.detail),
        Err(error) => CapabilityStatus::not_configured(&error),
    };
    current
}

impl CapabilityStatus {
    fn ready(detail: &str) -> Self {
        Self {
            state: CapabilityState::Ready,
            detail: detail.to_string(),
        }
    }

    fn not_implemented(detail: &str) -> Self {
        Self {
            state: CapabilityState::NotImplemented,
            detail: detail.to_string(),
        }
    }

    fn not_configured(detail: &str) -> Self {
        Self {
            state: CapabilityState::NotConfigured,
            detail: detail.to_string(),
        }
    }
}

#[derive(Clone)]
struct WindowBehaviorState {
    close_to_tray: Arc<AtomicBool>,
    minimize_to_tray: Arc<AtomicBool>,
}

#[tauri::command]
fn configure_window_behavior(
    state: tauri::State<'_, WindowBehaviorState>,
    close_to_tray: bool,
    minimize_to_tray: bool,
) {
    state.close_to_tray.store(close_to_tray, Ordering::Release);
    state
        .minimize_to_tray
        .store(minimize_to_tray, Ordering::Release);
}

fn restore_main_window<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    if let Some(window) = app.get_webview_window("main") {
        if let Err(error) = window.unminimize() {
            log::error!("Could not restore the Murmur window: {error}");
        }
        if let Err(error) = window.show() {
            log::error!("Could not show Murmur from the tray: {error}");
        }
        if let Err(error) = window.set_focus() {
            log::error!("Could not focus Murmur from the tray: {error}");
        }
    }
}

#[tauri::command]
fn set_start_at_login(enabled: bool) -> Result<bool, String> {
    set_startup_shortcut(enabled).map(|_| enabled)
}

#[tauri::command]
fn get_start_at_login() -> Result<bool, String> {
    startup_shortcut_exists()
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            restore_main_window(app);
        }))
        .plugin(
            tauri_plugin_sql::Builder::default()
                .add_migrations(
                    "sqlite:murmur.db",
                    vec![tauri_plugin_sql::Migration {
                        version: 1,
                        description: "create base sessions and transcript tables",
                        sql: r#"
                CREATE TABLE IF NOT EXISTS sessions (
                  id INTEGER PRIMARY KEY AUTOINCREMENT,
                  title TEXT NOT NULL,
                  started_at TEXT NOT NULL,
                  ended_at TEXT,
                  duration_seconds INTEGER NOT NULL DEFAULT 0,
                  status TEXT NOT NULL DEFAULT 'draft',
                  created_at TEXT NOT NULL DEFAULT (datetime('now')),
                  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
                );
                CREATE TABLE IF NOT EXISTS transcript_segments (
                  id INTEGER PRIMARY KEY AUTOINCREMENT,
                  session_id INTEGER NOT NULL,
                  start_ms INTEGER NOT NULL,
                  end_ms INTEGER NOT NULL,
                  text TEXT NOT NULL,
                  confidence REAL,
                  language TEXT,
                  created_at TEXT NOT NULL DEFAULT (datetime('now')),
                  FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
                );
                CREATE INDEX IF NOT EXISTS idx_transcript_segments_session
                  ON transcript_segments(session_id);
              "#,
                        kind: tauri_plugin_sql::MigrationKind::Up,
                    }, tauri_plugin_sql::Migration {
                        version: 2,
                        description: "add recording metadata and transcript corrections",
                        sql: r#"
                ALTER TABLE sessions ADD COLUMN recording_mode TEXT NOT NULL DEFAULT 'Always Listening';
                ALTER TABLE sessions ADD COLUMN asr_provider TEXT NOT NULL DEFAULT 'whisper';
                ALTER TABLE sessions ADD COLUMN asr_backend TEXT;
                ALTER TABLE sessions ADD COLUMN active INTEGER NOT NULL DEFAULT 0;
                ALTER TABLE transcript_segments ADD COLUMN segment_id INTEGER;
                ALTER TABLE transcript_segments ADD COLUMN original_text TEXT;
                ALTER TABLE transcript_segments ADD COLUMN corrected_text TEXT;
                ALTER TABLE transcript_segments ADD COLUMN is_final INTEGER NOT NULL DEFAULT 1;
                ALTER TABLE transcript_segments ADD COLUMN updated_at TEXT NOT NULL DEFAULT (datetime('now'));
                CREATE INDEX IF NOT EXISTS idx_transcript_segments_segment
                  ON transcript_segments(session_id, segment_id);
              "#,
                        kind: tauri_plugin_sql::MigrationKind::Up,
                    }, tauri_plugin_sql::Migration {
                        version: 3,
                        description: "add projects, terms, and session project links",
                        sql: r#"
                CREATE TABLE projects (
                  id INTEGER PRIMARY KEY AUTOINCREMENT,
                  name TEXT NOT NULL,
                  repository_path TEXT NOT NULL UNIQUE,
                  description TEXT NOT NULL DEFAULT '',
                  excluded_directories TEXT NOT NULL DEFAULT '[]',
                  index_status TEXT NOT NULL DEFAULT 'never',
                  last_indexed_at TEXT,
                  file_count INTEGER NOT NULL DEFAULT 0,
                  created_at TEXT NOT NULL DEFAULT (datetime('now')),
                  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
                );
                CREATE TABLE project_terms (
                  id INTEGER PRIMARY KEY AUTOINCREMENT,
                  project_id INTEGER NOT NULL,
                  term TEXT NOT NULL,
                  aliases TEXT NOT NULL DEFAULT '[]',
                  description TEXT NOT NULL DEFAULT '',
                  FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
                  UNIQUE (project_id, term)
                );
                ALTER TABLE sessions ADD COLUMN project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL;
                CREATE INDEX idx_sessions_project ON sessions(project_id);
              "#,
                        kind: tauri_plugin_sql::MigrationKind::Up,
                    }, tauri_plugin_sql::Migration {
                        version: 4,
                        description: "store thought processing history",
                        sql: r#"
                CREATE TABLE thoughts (
                  id INTEGER PRIMARY KEY AUTOINCREMENT,
                  session_id INTEGER REFERENCES sessions(id) ON DELETE SET NULL,
                  project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL,
                  original_transcript TEXT NOT NULL,
                  cleaned_thought TEXT NOT NULL DEFAULT '',
                  intent TEXT NOT NULL DEFAULT '',
                  requirements TEXT NOT NULL DEFAULT '[]',
                  constraints TEXT NOT NULL DEFAULT '[]',
                  generated_prompt TEXT NOT NULL DEFAULT '',
                  user_corrections TEXT NOT NULL DEFAULT '',
                  clarification_history TEXT NOT NULL DEFAULT '[]',
                  clarification_question TEXT,
                  status TEXT NOT NULL DEFAULT 'ready',
                  created_at TEXT NOT NULL DEFAULT (datetime('now')),
                  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
                );
                CREATE INDEX idx_thoughts_project_created
                  ON thoughts(project_id, created_at DESC);
                CREATE INDEX idx_thoughts_session
                  ON thoughts(session_id);
              "#,
                        kind: tauri_plugin_sql::MigrationKind::Up,
                    }, tauri_plugin_sql::Migration {
                        version: 5,
                        description: "add clarification options and project tasks",
                        sql: r#"
                ALTER TABLE thoughts ADD COLUMN clarification_summary TEXT;
                ALTER TABLE thoughts ADD COLUMN clarification_options TEXT NOT NULL DEFAULT '[]';
                ALTER TABLE thoughts ADD COLUMN clarification_cancelled INTEGER NOT NULL DEFAULT 0;

                CREATE TABLE tasks (
                  id INTEGER PRIMARY KEY AUTOINCREMENT,
                  project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL,
                  title TEXT NOT NULL,
                  description TEXT NOT NULL DEFAULT '',
                  prompt TEXT NOT NULL DEFAULT '',
                  status TEXT NOT NULL DEFAULT 'open',
                  source_thought_id INTEGER REFERENCES thoughts(id) ON DELETE SET NULL,
                  source_session_id INTEGER REFERENCES sessions(id) ON DELETE SET NULL,
                  created_at TEXT NOT NULL DEFAULT (datetime('now')),
                  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
                );
                CREATE INDEX idx_tasks_project_updated
                  ON tasks(project_id, updated_at DESC);

                CREATE TABLE task_history (
                  id INTEGER PRIMARY KEY AUTOINCREMENT,
                  task_id INTEGER NOT NULL,
                  action TEXT NOT NULL,
                  details TEXT NOT NULL DEFAULT '',
                  created_at TEXT NOT NULL DEFAULT (datetime('now')),
                  FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE
                );
                CREATE INDEX idx_task_history_task
                  ON task_history(task_id, created_at DESC);

                CREATE TABLE task_thought_links (
                  task_id INTEGER NOT NULL,
                  thought_id INTEGER NOT NULL,
                  relation TEXT NOT NULL DEFAULT 'merged',
                  created_at TEXT NOT NULL DEFAULT (datetime('now')),
                  PRIMARY KEY (task_id, thought_id),
                  FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE,
                  FOREIGN KEY (thought_id) REFERENCES thoughts(id) ON DELETE CASCADE
                );
              "#,
                        kind: tauri_plugin_sql::MigrationKind::Up,
                    }],
                )
                .build(),
        )
        .plugin(tauri_plugin_store::Builder::default().build())
        .plugin(tauri_plugin_dialog::init())
        .plugin({
            tauri_plugin_global_shortcut::Builder::new()
                .with_shortcut("Control+Shift+Space")
                .expect("failed to configure the Murmur global shortcut")
                .with_handler(|app, shortcut, event| {
                    if shortcut.matches(
                        tauri_plugin_global_shortcut::Modifiers::CONTROL
                            | tauri_plugin_global_shortcut::Modifiers::SHIFT,
                        tauri_plugin_global_shortcut::Code::Space,
                    ) {
                        if let Some(control) = app.try_state::<RecordingHotkeyState>() {
                            match event.state {
                                tauri_plugin_global_shortcut::ShortcutState::Pressed => {
                                    if control.push_toggle.load(Ordering::Acquire) {
                                        if !control.push_active.swap(true, Ordering::AcqRel)
                                            && let Err(error) = app.emit("capture-hotkey-action", "toggle")
                                        {
                                            log::error!("Could not send global capture shortcut action: {error}");
                                        }
                                    } else if !control.push_active.swap(true, Ordering::AcqRel) {
                                        if let Err(error) = app.emit("capture-hotkey-action", "start") {
                                            log::error!("Could not start capture from the global shortcut: {error}");
                                            control.push_active.store(false, Ordering::Release);
                                        }
                                    }
                                }
                                tauri_plugin_global_shortcut::ShortcutState::Released => {
                                    if control.push_toggle.load(Ordering::Acquire) {
                                        control.push_active.store(false, Ordering::Release);
                                    } else if control.push_active.swap(false, Ordering::AcqRel) {
                                        if let Err(error) = app.emit("capture-hotkey-action", "stop") {
                                            log::error!("Could not stop capture from the global shortcut: {error}");
                                        }
                                    }
                                }
                            }
                        }
                    }
                })
                .build()
        })
        .invoke_handler(tauri::generate_handler![
            get_build_info,
            get_auto_update_support,
            get_runtime_status,
            configure_recording_hotkey,
            asr::get_asr_status,
            asr::wait_for_asr_idle,
            asr::get_asr_capabilities,
            asr::select_asr_provider,
            asr::download_asr_model,
            asr::load_asr_model,
            asr::unload_asr_model,
            asr::cancel_asr_model_download,
            asr::set_asr_model_directory,
            asr::delete_asr_model,
            asr::verify_asr_model,
            asr::get_asr_storage_status,
            audio::list_audio_devices,
            audio::get_audio_status,
            audio::start_audio_capture,
            audio::stop_audio_capture,
            project_index::index_project,
            project_index::write_project_terms,
            project_index::read_project_terms,
            thought::process_thought,
            thought::cancel_thought_generation,
            llm::discover_llm_models,
            llm::get_llm_model_runtime_status,
            llm::get_llm_model_details,
            llm::load_llm_model,
            llm::unload_llm_model,
            llm::pull_llm_model,
            llm::download_gguf_model,
            llm::delete_llm_model,
            llm::generate_llm_text,
            llm::get_model_storage_status,
            llm::get_llm_runtime_status,
            llm::install_llm_runtime,
            llm::start_llm_runtime,
            resource_manager::get_model_manager_status,
            resource_manager::clear_model_operation_queue,
            resource_manager::set_model_manager_active,
            configure_window_behavior,
            set_start_at_login,
            get_start_at_login,
            toggle_capture_overlay,
            close_capture_overlay,
            write_capture_overlay_diagnostic
        ])
        .setup(|app| {
            use tauri::WindowEvent;
            use tauri::menu::{Menu, MenuItem};
            use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};

            let show = MenuItem::with_id(app, "show", "Open Murmur", true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&show, &quit])?;
            let tray_icon =
                tauri::image::Image::from_bytes(include_bytes!("../icons/native-icon.png"))?;
            let tray_app = app.handle().clone();
            TrayIconBuilder::new()
                .icon(tray_icon)
                .menu(&menu)
                .show_menu_on_left_click(false)
                .show_menu_on_right_click(true)
                .on_tray_icon_event(move |_, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        restore_main_window(&tray_app);
                    }
                })
                .on_menu_event(move |app, event| match event.id.as_ref() {
                    "show" => restore_main_window(app),
                    "quit" => {
                        app.exit(0);
                    }
                    _ => {}
                })
                .build(app)?;

            if let Some(window) = app.get_webview_window("main") {
                window.set_icon(tauri::image::Image::from_bytes(include_bytes!(
                    "../icons/native-icon.png"
                ))?)?;
                let window_to_hide = window.clone();
                let window_app = app.handle().clone();
                window.on_window_event(move |event| {
                    if let WindowEvent::CloseRequested { api, .. } = event {
                        if let Some(state) = window_app.try_state::<WindowBehaviorState>() {
                            if state.close_to_tray.load(Ordering::Acquire) {
                                api.prevent_close();
                                if let Err(error) = window_to_hide.hide() {
                                    log::error!("Could not hide Murmur to the system tray: {error}");
                                }
                            }
                        }
                    }
                });
            }

            if let Err(error) = create_start_menu_shortcut() {
                log::error!("Could not update the Murmur Windows Search shortcut: {error}");
            }

            app.manage(WindowBehaviorState {
                close_to_tray: Arc::new(AtomicBool::new(true)),
                minimize_to_tray: Arc::new(AtomicBool::new(false)),
            });
            app.manage(RuntimeStatus {
                microphone: CapabilityStatus::not_configured("Checking input devices"),
                tray: CapabilityStatus::ready("Active"),
                global_shortcut: CapabilityStatus::ready("Ctrl+Shift+Space registered"),
                asr: CapabilityStatus::not_configured("Whisper large-v3 Turbo is not downloaded."),
                ai_runtime: CapabilityStatus::not_implemented("AI runtime not implemented"),
            });
            app.manage(RecordingHotkeyState {
                push_toggle: Arc::new(AtomicBool::new(false)),
                push_active: Arc::new(AtomicBool::new(false)),
            });
            let local_data_directory = app.path().app_local_data_dir()?;
            let model_directory = local_data_directory.join("models");
            let qwen_runtime_directory =
                local_data_directory.join("runtimes").join("qwen-asr");
            let asr_service = asr::AsrService::new(
                app.handle().clone(),
                model_directory,
                qwen_runtime_directory,
            )
            .map_err(std::io::Error::other)?;
            app.manage(asr_service.clone());
            app.manage(audio::AudioService::new(asr_service));
            #[cfg(any(windows, target_os = "linux"))]
            app.manage(
                resources::ResourceMonitor::start(app.handle().clone())
                    .map_err(std::io::Error::other)?,
            );

            let mut log_builder = tauri_plugin_log::Builder::default()
                .level(log::LevelFilter::Info)
                .target(tauri_plugin_log::Target::new(
                    tauri_plugin_log::TargetKind::LogDir {
                        file_name: Some("murmur".to_string()),
                    },
                ));
            if cfg!(debug_assertions) {
                log_builder = log_builder
                    .target(tauri_plugin_log::Target::new(tauri_plugin_log::TargetKind::Stdout));
            }
            app.handle().plugin(log_builder.build())?;
            log::info!(
                "Murmur {} started from {}",
                env!("CARGO_PKG_VERSION"),
                std::env::current_exe().map(|path| path.to_string_lossy().into_owned()).unwrap_or_else(|_| "unknown".to_string())
            );
            if app.get_webview_window("capture-overlay").is_some() {
                log::info!("capture overlay window initialized at startup");
            } else {
                log::error!("capture overlay window was not created at startup");
            }

            if std::env::var_os("MURMUR_DIAGNOSTIC_AUTO_OVERLAY").is_some() {
                let diagnostic_app = app.handle().clone();
                std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_secs(5));
                    log::info!("diagnostic: auto-toggling the capture overlay");
                    match toggle_capture_overlay_window(&diagnostic_app) {
                        Ok(()) => log::info!("diagnostic: auto-toggle overlay completed"),
                        Err(error) => {
                            log::error!("diagnostic: auto-toggle overlay failed: {error}");
                        }
                    }
                });
            }
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while building tauri application");
}

#[cfg(windows)]
fn create_start_menu_shortcut() -> Result<(), String> {
    use mslnk::ShellLink;
    use std::{env, fs, path::PathBuf};

    let executable = env::current_exe().map_err(|error| error.to_string())?;
    let app_data = env::var_os("APPDATA").map(PathBuf::from).ok_or_else(|| {
        "The current user's roaming AppData directory is unavailable.".to_string()
    })?;
    let programs = app_data
        .join("Microsoft")
        .join("Windows")
        .join("Start Menu")
        .join("Programs");
    fs::create_dir_all(&programs).map_err(|error| error.to_string())?;

    let executable_path = executable
        .to_str()
        .ok_or_else(|| "The Murmur executable path is not valid Unicode.".to_string())?;
    let mut shortcut = ShellLink::new(&executable).map_err(|error| error.to_string())?;
    shortcut.set_name(Some("Murmur".to_string()));
    shortcut.set_icon_location(Some(executable_path.to_string()));
    shortcut
        .create_lnk(programs.join("Murmur.lnk"))
        .map_err(|error| error.to_string())
}

#[cfg(not(windows))]
fn create_start_menu_shortcut() -> Result<(), String> {
    Ok(())
}

#[cfg(windows)]
fn windows_startup_shortcut_path() -> Result<std::path::PathBuf, String> {
    use std::{env, path::PathBuf};
    let app_data = env::var_os("APPDATA").map(PathBuf::from).ok_or_else(|| {
        "The current user's roaming AppData directory is unavailable.".to_string()
    })?;
    Ok(app_data
        .join("Microsoft")
        .join("Windows")
        .join("Start Menu")
        .join("Programs")
        .join("Startup")
        .join("Murmur.lnk"))
}

#[cfg(windows)]
fn set_startup_shortcut(enabled: bool) -> Result<(), String> {
    use mslnk::ShellLink;
    use std::env;
    let path = windows_startup_shortcut_path()?;
    if enabled {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).map_err(|error| error.to_string())?;
        }
        let executable = env::current_exe().map_err(|error| error.to_string())?;
        let executable_path = executable
            .to_str()
            .ok_or_else(|| "The Murmur executable path is not valid Unicode.".to_string())?
            .to_string();
        let mut shortcut = ShellLink::new(&executable).map_err(|error| error.to_string())?;
        shortcut.set_name(Some("Murmur".to_string()));
        shortcut.set_icon_location(Some(executable_path));
        shortcut.set_arguments(Some("--minimized".to_string()));
        shortcut
            .create_lnk(path)
            .map_err(|error| format!("Could not enable Windows startup: {error}"))
    } else if path.exists() {
        std::fs::remove_file(path)
            .map_err(|error| format!("Could not disable Windows startup: {error}"))
    } else {
        Ok(())
    }
}

#[cfg(windows)]
fn startup_shortcut_exists() -> Result<bool, String> {
    Ok(windows_startup_shortcut_path()?.is_file())
}

#[cfg(target_os = "linux")]
fn linux_startup_shortcut_path() -> Result<std::path::PathBuf, String> {
    let config_home = std::env::var_os("XDG_CONFIG_HOME")
        .map(std::path::PathBuf::from)
        .or_else(|| {
            std::env::var_os("HOME")
                .map(std::path::PathBuf::from)
                .map(|home| home.join(".config"))
        })
        .ok_or_else(|| "The current user's configuration directory is unavailable.".to_string())?;
    Ok(config_home.join("autostart").join("murmur.desktop"))
}

#[cfg(target_os = "linux")]
fn set_startup_shortcut(enabled: bool) -> Result<(), String> {
    use std::{env, fs};

    let path = linux_startup_shortcut_path()?;
    if enabled {
        let executable = env::var_os("APPIMAGE")
            .map(std::path::PathBuf::from)
            .map(Ok)
            .unwrap_or_else(|| env::current_exe())
            .map_err(|error| format!("Could not resolve the Murmur executable: {error}"))?;
        let executable = executable
            .to_str()
            .ok_or_else(|| "The Murmur executable path is not valid Unicode.".to_string())?
            .replace('\\', "\\\\")
            .replace('"', "\\\"")
            .replace('%', "%%");
        let desktop_entry = format!(
            "[Desktop Entry]\nType=Application\nName=Murmur\nExec=\"{executable}\" --minimized\nTerminal=false\nX-GNOME-Autostart-enabled=true\n"
        );
        let parent = path
            .parent()
            .ok_or_else(|| "The autostart entry has no parent directory.".to_string())?;
        fs::create_dir_all(parent)
            .map_err(|error| format!("Could not create the autostart directory: {error}"))?;
        fs::write(&path, desktop_entry)
            .map_err(|error| format!("Could not enable startup at login: {error}"))
    } else if path.exists() {
        fs::remove_file(path)
            .map_err(|error| format!("Could not disable startup at login: {error}"))
    } else {
        Ok(())
    }
}

#[cfg(target_os = "linux")]
fn startup_shortcut_exists() -> Result<bool, String> {
    Ok(linux_startup_shortcut_path()?.is_file())
}

#[cfg(not(any(windows, target_os = "linux")))]
fn set_startup_shortcut(_enabled: bool) -> Result<(), String> {
    Err("Starting Murmur at login is supported on Windows and Linux.".to_string())
}

#[cfg(not(any(windows, target_os = "linux")))]
fn startup_shortcut_exists() -> Result<bool, String> {
    Ok(false)
}
