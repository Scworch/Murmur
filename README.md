# Murmur

Murmur is a Windows desktop foundation for local speech capture and transcription. The first stage provides the Tauri/React application shell, navigation, settings, SQLite persistence, window controls, system tray behavior, and future integration boundaries.

## Technology

- Tauri 2
- Rust
- React 19
- TypeScript
- Vite
- Tailwind CSS
- SQLite through `tauri-plugin-sql`

Audio capture, ASR, and AI processing are intentionally not implemented in this stage.

## Project structure

- `src/pages` - Home, Sessions, and Settings screens
- `src/components` - shared UI components
- `src/database` - SQLite client and session queries
- `src/configuration` - persistent application settings
- `src/types.ts` - shared frontend contracts
- `src-tauri/src/lib.rs` - desktop core, plugins, tray, migration, and window behavior
- `src-tauri/capabilities` - Tauri IPC capabilities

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
