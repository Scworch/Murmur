#[cfg_attr(mobile, tauri::mobile_entry_point)]
use tauri::Manager;

pub fn run() {
  tauri::Builder::default()
    .plugin(
      tauri_plugin_sql::Builder::default()
        .add_migrations(
          "sqlite:murmur.db",
          vec![
            tauri_plugin_sql::Migration {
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
            }
          ],
        )
        .build(),
    )
    .plugin(tauri_plugin_store::Builder::default().build())
    .plugin({
      tauri_plugin_global_shortcut::Builder::new()
        .with_shortcut("Control+Shift+Space")
        .expect("failed to configure the Murmur global shortcut")
        .with_handler(|app, shortcut, event| {
          if shortcut.matches(tauri_plugin_global_shortcut::Modifiers::CONTROL
            | tauri_plugin_global_shortcut::Modifiers::SHIFT,
            tauri_plugin_global_shortcut::Code::Space)
          {
            if event.state == tauri_plugin_global_shortcut::ShortcutState::Pressed {
              if let Some(window) = app.get_webview_window("main") {
                let _ = window.show();
                let _ = window.set_focus();
              }
            }
          }
        })
        .build()
    })
    .setup(|app| {
      use tauri::menu::{Menu, MenuItem};
      use tauri::tray::TrayIconBuilder;

      let show = MenuItem::with_id(app, "show", "Open Murmur", true, None::<&str>)?;
      let quit = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
      let menu = Menu::with_items(app, &[&show, &quit])?;
      TrayIconBuilder::new()
        .menu(&menu)
        .on_menu_event(|app, event| match event.id.as_ref() {
          "show" => {
            if let Some(window) = app.get_webview_window("main") {
              let _ = window.show();
              let _ = window.set_focus();
            }
          }
          "quit" => app.exit(0),
          _ => {}
        })
        .build(app)?;

      if cfg!(debug_assertions) {
        app.handle().plugin(
          tauri_plugin_log::Builder::default()
            .level(log::LevelFilter::Info)
            .build(),
        )?;
      }
      Ok(())
    })
    .on_window_event(|window, event| {
      if let tauri::WindowEvent::CloseRequested { api, .. } = event {
        api.prevent_close();
        let _ = window.hide();
      }
    })
    .run(tauri::generate_context!())
    .expect("error while building tauri application");
}
