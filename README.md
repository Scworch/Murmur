# Murmur

Murmur is a Windows desktop application for local speech capture, transcription, and turning spoken ideas into coding tasks with a local language model. The application includes Home, Sessions, Thoughts, Projects, and Settings, persistent preferences, SQLite, native window controls, and a system tray.

Release and usage documentation:

- [Installation](INSTALLATION.md)
- [User guide](USER_GUIDE.md)
- [Troubleshooting](TROUBLESHOOTING.md)
- [Architecture](ARCHITECTURE.md)
- [ASR providers](ASR.md)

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
- whisper.cpp through `whisper-rs` for local ASR

The interface and microphone capture run without downloading the Whisper model. Model download is an explicit user action in Settings.

## Project structure

- `src/pages` - Home, Sessions, Thoughts, Projects, and Settings screens
- `src/components` - shared UI components
- `src/database` - SQLite client and session queries
- `src/configuration` - persistent application settings
- `src/hooks` - frontend audio, ASR, and lifecycle integration
- `src/types.ts` - shared frontend contracts
- `src-tauri/src/lib.rs` - desktop core, Tauri commands, plugins, tray, and migration
- `src-tauri/src/llm` - shared LLM provider contract, Ollama and llama.cpp adapters, GGUF scanning and verified catalog downloads
- `src-tauri/src/thought.rs` - isolated transcript-to-task pipeline, relevant project context selection, streaming generation, and cancellation
- `src-tauri/src/audio` - device enumeration, capture lifecycle, resampling, segmentation, and VAD
- `src-tauri/src/asr` - shared provider interface, Whisper runtime, Qwen Python worker, model lifecycle, and transcription queue
- `src-tauri/models` - bundled Silero ONNX model and its license
- `src-tauri/capabilities` - Tauri IPC capabilities

## Audio capture

Microphone capture runs in CPAL's audio callback and writes mono samples to a bounded, lock-free in-memory queue. A separate worker converts the stream to PCM 16 kHz mono, runs Silero VAD on 512-sample frames, and emits meter and segment diagnostics to the UI. The selected device ID and VAD controls are saved locally. Disconnects and queue overflows are reported to the interface. Recoverable WASAPI buffer discontinuities are counted rather than stopping capture; the input callback requests real-time scheduling and a 100 ms shared-mode buffer to reduce scheduling underruns. Stopping capture closes the device stream before draining queued samples and flushing any partial speech segment. The Home page can open a compact always-on-top overlay to start or stop capture while working in another application.

Audio segments are converted to PCM 16 kHz mono and held in memory for local transcription; raw audio is never written to disk. A bounded worker queue keeps Whisper inference outside the CPAL callback and audio processing thread. Queue overflow and recognition errors are surfaced in the interface.

Whisper large-v3 Turbo is downloaded only after the user requests it in Settings. It is stored under the user's local application data directory, verified against the pinned Hugging Face file size and SHA-256, and is not included in Git or the application installer. HTTPS downloads use Rustls with an explicit `ring` provider. The runtime uses CUDA when the Windows build, NVIDIA driver, and cuBLAS runtime are available. cuBLAS is delay-loaded so the app still starts without the CUDA Toolkit runtime; the automatic backend then falls back to CPU. Russian and English use automatic language detection. Preliminary callback text is marked separately and replaced by the finalized segment result.

Qwen3-ASR-1.7B is an optional independent provider. Selecting it and choosing **Download model** lazily installs an app-local Python 3.12 runtime when one is not already present, creates an isolated environment under Murmur's local application data, installs the official `qwen-asr` Transformers backend and PyTorch, then downloads a pinned model revision. The standalone Python archive and model weight shards are checked against SHA-256 digests. CUDA PyTorch is selected when an NVIDIA driver is detected; installation or model-load failures can fall back to CPU. The Python worker is not started at application launch. It receives JSON Lines control messages and length-prefixed PCM bytes over private stdin/stdout pipes; it does not open an HTTP server or write audio to disk. Segments are transcribed sequentially and published as final results; the Transformers backend is not treated as a streaming API. Models, Python, and Python packages remain outside the repository and installer. The worker is stopped when switching providers, keeping only one heavy model resident by default. Offline inference uses the already-downloaded local model and installed Python packages. The worker appears in the process resource details, including RAM and per-process GPU memory when Windows exposes it.

The bundled Silero model is from the [official Silero VAD repository](https://github.com/snakers4/silero-vad), pinned to commit `446da2ad95fc90d67a3b12e12ea3f5410b9b3ec4` and licensed under MIT; see `src-tauri/models/LICENSE-silero-vad.txt`.

## Local language models

Settings can inspect an Ollama runtime at `http://127.0.0.1:11434` or a llama.cpp server/router at `http://127.0.0.1:8080`. Runtime requests are restricted to loopback addresses. Ollama model inventory and lifecycle operations use its documented HTTP API; llama.cpp discovery and lifecycle operations use its documented router API. A running llama.cpp single-model server can expose its active model, but download, load, and unload require a compatible router.

The local scanner reads GGUF headers and selected metadata from user-added folders. GGUF compatibility is specific to llama.cpp; a file discovered locally is not treated as a model already loaded or indexed by a runtime. Ollama and llama.cpp cache files remain runtime-managed and Murmur does not relocate or delete them.

The Language models settings page can install a missing runtime directly. Ollama uses the official Windows installer downloaded from `ollama.com`. llama.cpp uses the current Windows CPU archive selected from the official `ggml-org/llama.cpp` GitHub releases API, verifies its GitHub SHA-256 digest when the release provides one, and extracts it under Murmur's local application data directory. Runtime installation is Windows-only in this build and never replaces existing runtime files silently.

The small recommended catalog is grouped by conservative memory tiers. Estimates include model weights, an approximate KV cache at the suggested context, and inference-engine overhead; actual requirements vary by architecture and runtime. Qwen3 model file sizes use the published GGUF catalog entries. Murmur's direct GGUF download verifies the host-reported SHA-256 and exact file size and checks available disk space before starting. Ollama pulls are managed by Ollama itself.

Default generation values are temperature `0.2`, top-p `0.9`, and context `4096`; sampling controls are in Advanced Settings. The Thoughts page uses the selected provider and model; for catalog models, the model's recommended context is used when the context setting remains at its default.

## Thought processing

The Thoughts page accepts typed speech or an unchanged transcript from a session. It requests a structured local-model result containing a cleaned thought, intent, explicit requirements and constraints, and a compact coding prompt. If a necessary detail is ambiguous, it records a clarification question instead of presenting a guessed task. Generation streams from Ollama or llama.cpp and can be cancelled.

Original transcripts, cleaned thoughts, generated prompts, user-edited corrections, and clarification answers are stored as separate local SQLite fields/records. Re-generation creates a new history entry and does not replace earlier originals or corrections. Project context is limited to lexical matches from that project's summaries and glossary, plus up to five recent tasks from the same project; the full index and source files are not sent. Provider requests are restricted to loopback, so processing remains on the configured local runtime.

When a model reports that a detail is ambiguous, the Thoughts page displays a short uncertainty summary, one concrete question, and a few useful answer choices. Users can choose an answer, enter or record their own, cancel the clarification, or continue to a later clarification. A voice answer is transcribed through the normal ASR pipeline and then passes through the thought pipeline before it is included in the final prompt.

Ready prompts can be converted into project tasks. Tasks store their title, description, prompt, status, source thought/session, project link, and change history. Tasks can be edited, moved, deleted, or linked to another related thought; thoughts are not merged automatically and project boundaries are always preserved.

## Context and model resource management

Thought prompts are assembled in seven levels: system instructions, project summary, relevant architecture, project terms, recent related tasks, the current thought, and clarification history. The pipeline removes duplicate lines and terms, compactly limits each level, reserves model output/system capacity, and reselects only relevant context before generation. It does not send the repository or all project history to the model.

The Language models settings page provides automatic resource information and manual performance controls: efficiency/balanced/quality profile, sequential or optional simultaneous model loading, unload delay, and a manual LLM RAM limit. In sequential mode Murmur unloads ASR before LLM generation and unloads the LLM after the configured delay. ASR is loaded again for the next recording. This is a process-level safeguard, not a guarantee of compatibility: GPU/VRAM behavior varies by driver, provider, model, and quantization. No RTX 3070 8 GB or other hardware compatibility is claimed until it is measured in a dedicated hardware test.

## Projects and codebase index

Projects can be created from the Projects page and optionally selected as the active project; recordings made while one is active are linked to it. Project history can be reassigned, and project metadata, glossary terms, and exclusions are kept separate. Repository indexes are created only when requested, under `.murmur/projects/<project-id>/index/`. The compact index contains a project summary, architecture summary, extracted terms, file hashes, and metadata rather than copies of source files. Git ignore rules, common generated folders, secret filenames, binary files, and per-project exclusion patterns are skipped. Updating compares file hashes and reuses cached per-file analysis where unchanged; full rebuild is explicit. Index generation does not create prompts or send repository contents to an LLM.

Closing the main window hides Murmur to the Windows system tray. Left-clicking the rounded tray icon restores the window; right-clicking opens the tray menu, where **Quit** exits the app. Launching a second copy restores the existing window rather than starting another instance. On startup, Murmur refreshes a per-user Start Menu shortcut so Windows Search targets the executable for the build currently launched. The bottom status strip samples CPU, RAM, GPU engine utilization, and per-process GPU memory for Murmur and its child processes (including WebView2 when it is launched as a child). Hover or keyboard-focus the process count to view each process's PID and CPU/GPU/RAM/VRAM usage. GPU counters that Windows or the installed driver does not expose are shown as unavailable. Settings reports the running executable's version, build ID, profile, build time, and full executable path. The status-bar crosshair starts an element picker: hover to identify a UI block, click to pin its CSS selector, and copy it for troubleshooting; Escape cancels inspection.

## Development

```powershell
npm install
npm run tauri:dev
```

## Production build

```powershell
npm run tauri:build
```

Windows builds enable the CUDA backend and require Visual Studio 2022 C++ Build Tools, a CUDA Toolkit with its Visual Studio integration, and LLVM/libclang for Whisper bindings. These are build-machine prerequisites, not application installer contents. When multiple Visual Studio generations are installed, select the VS 2022 CMake generator:

```powershell
$env:LIBCLANG_PATH = 'C:\Program Files\LLVM\bin'
$env:CMAKE_GENERATOR = 'Visual Studio 17 2022'
npm run tauri:build
```

Frontend-only build:

```powershell
npm run build
```

The Windows production build outputs MSI and NSIS installers. The installer does not bundle ASR/LLM weights, Python packages, or Ollama/llama.cpp model caches. See [INSTALLATION.md](INSTALLATION.md) for runtime requirements and [ASR.md](ASR.md) for model storage and offline preparation.
