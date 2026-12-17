# Murmur

Murmur is a Windows desktop application foundation for local speech capture and transcription. The application shell includes Home, Sessions, and Settings, persistent preferences, SQLite, native window controls, and a system tray. Audio capture and local voice activity detection are implemented; speech recognition and AI processing are not.

## Technology

- Tauri 2
- Rust
- React 19
- TypeScript
- Vite
- Tailwind CSS
- SQLite through `tauri-plugin-sql`
- CPAL for microphone capture
- Rubato for streaming resampling
- Silero VAD through ONNX Runtime

ASR and AI processing are not implemented. They are not required to run the interface or microphone capture.

## Project structure

- `src/pages` - Home, Sessions, and Settings screens
- `src/components` - shared UI components
- `src/database` - SQLite client and session queries
- `src/configuration` - persistent application settings
- `src/hooks` - frontend audio event and lifecycle integration
- `src/types.ts` - shared frontend contracts
- `src-tauri/src/lib.rs` - desktop core, Tauri commands, plugins, tray, and migration
- `src-tauri/src/audio` - device enumeration, capture lifecycle, resampling, segmentation, and VAD
- `src-tauri/models` - bundled Silero ONNX model and its license
- `src-tauri/capabilities` - Tauri IPC capabilities

## Audio capture

Microphone capture runs in CPAL's audio callback and writes mono samples to a bounded, lock-free in-memory queue. A separate worker converts the stream to PCM 16 kHz mono, runs Silero VAD on 512-sample frames, and emits meter and segment diagnostics to the UI. The selected device ID and VAD controls are saved locally. Disconnects and queue overflows are reported to the interface.

Captured samples and segment buffers remain in memory and are discarded after diagnostics are generated. Murmur does not write raw audio to disk. The bundled Silero model is from the [official Silero VAD repository](https://github.com/snakers4/silero-vad), pinned to commit `446da2ad95fc90d67a3b12e12ea3f5410b9b3ec4` and licensed under MIT; see `src-tauri/models/LICENSE-silero-vad.txt`.

Closing the main window hides Murmur to the Windows system tray. Left-clicking the rounded tray icon restores the window; right-clicking opens the tray menu, where **Quit** exits the app. On startup, Murmur refreshes a per-user Start Menu shortcut so Windows Search targets the executable for the build currently launched. The bottom status strip samples CPU, RAM, GPU engine utilization, and per-process GPU memory for Murmur and its child processes (including WebView2 when it is launched as a child). GPU counters that Windows or the installed driver does not expose are shown as unavailable.

## Development

```powershell
npm install
npm run tauri:dev
```

## Production build

```powershell
npm run tauri:build
```

Frontend-only build:

```powershell
npm run build
```
