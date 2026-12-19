# Installation

## Windows 11

Murmur 0.2.14 is distributed as Windows MSI and NSIS installers. Use one installer, not both. The packages contain the application and bundled Silero VAD model; speech and language model weights are downloaded separately after the user requests them.

The desktop application requires:

- Windows 11 x64.
- Microsoft Edge WebView2 Runtime. It is normally present on Windows 11; install or repair the Evergreen Runtime from Microsoft if Murmur reports a WebView2 startup error.
- A microphone for speech capture.
- Internet access for the first download of an installer update, runtime, or model. The application does not send transcription or prompt-generation requests to a cloud AI service.

Optional local inference dependencies:

- Whisper CUDA acceleration requires a supported NVIDIA driver and CUDA/cuBLAS runtime. CPU inference is available when CUDA cannot be used.
- Qwen3-ASR installs an app-local Python 3.12 runtime, the `qwen-asr` package, and PyTorch the first time its runtime is prepared. It can select CUDA PyTorch when an NVIDIA driver is detected, or CPU PyTorch otherwise. No system Python installation is required.
- Thought-to-prompt processing requires a local LLM runtime and model. Murmur can install supported Ollama or llama.cpp runtimes from the Language models settings; downloaded model files are managed outside the installer.

Allow additional storage for models and Python packages. Whisper large-v3 Turbo is about 1.51 GiB; Qwen3-ASR-1.7B weights are about 4.37 GiB. The managed Qwen runtime and PyTorch require several additional GiB, stored under the current user's local application data. GGUF and runtime-managed models use their selected or provider-managed directories.

## Install and update

1. Download the MSI or NSIS installer from the release distribution.
2. Run the installer and follow its prompts.
3. Start Murmur from the Start menu.
4. Open **Settings** to choose microphone and ASR model storage. Open **Language models** to install or connect a local LLM runtime and download a model.
5. NSIS installations check GitHub for signed updates when Murmur starts. MSI installations can also be updated by installing the newer MSI. Keep model directories unchanged if you want to retain downloaded models.

Murmur keeps model files and Python packages outside the application bundle. Uninstalling the application does not imply removal of all user data or runtime-managed model caches; review those folders separately if you want to reclaim disk space. Use the in-app ASR **Delete model** action for the selected Whisper or Qwen model. Murmur does not move or delete Ollama-managed weights.

The release installer is not Authenticode-signed. Windows SmartScreen may show a publisher warning; verify that the installer came from the official release source before continuing. The in-app updater separately verifies the Tauri release signature.

## Linux

The supported release target is x86_64 Linux, built on Ubuntu 24.04. Use Ubuntu 24.04 or a compatible newer distribution; the bundled ONNX Runtime requires newer system libraries than Ubuntu 22.04 provides. Releases provide an AppImage and a Debian package:

- Use the **AppImage** for signed in-app updates. Keep the `.AppImage` file in a writable location and launch it directly.
- Use the **`.deb`** package for Debian/Ubuntu package-managed installation. Updates for `.deb` installations are installed manually through the package manager; the Tauri in-app updater applies to AppImage installations.

Murmur requires a desktop session, WebKitGTK 4.1, and an audio input device. The Debian package declares its system dependencies. For AppImage, install the host's WebKitGTK 4.1 and AppIndicator runtime packages if your distribution does not provide them. AppImage launch may also require FUSE 2 compatibility (`libfuse2` on Ubuntu 24.04).

Speech recognition and local runtime behavior:

- Whisper runs on CPU in the Linux build. CUDA-enabled Whisper is currently Windows-only.
- Qwen3-ASR installs an isolated Python 3.12 runtime and PyTorch on first use. NVIDIA CUDA is selected when `nvidia-smi` can access the driver; otherwise it falls back to CPU.
- Murmur can install the x86_64 CPU llama.cpp build and the official Ollama Linux runtime into app-local storage. Ollama continues to manage its own model files; Murmur does not move them.
- Linux GPU utilization and per-process VRAM metrics use `nvidia-smi`; AMD GPU metrics are not currently provided.

Automatic login startup uses the freedesktop autostart directory. Global shortcuts and always-on-top behavior depend on the desktop environment; Wayland compositors may restrict global shortcuts. Linux ARM builds are not provided.

## Build from source

Build prerequisites on Windows include Node.js/npm, Rust stable with the MSVC toolchain, Visual Studio 2022 C++ Build Tools, CMake, LLVM/libclang, and a CUDA Toolkit with Visual Studio integration for the CUDA-enabled Whisper build. These are build-machine dependencies and are not installed by Murmur's application installer.

```powershell
npm ci
$env:LIBCLANG_PATH = 'C:\Program Files\LLVM\bin'
$env:CMAKE_GENERATOR = 'Visual Studio 17 2022'
npm run tauri:build
```

The Tauri configuration produces MSI and NSIS packages under `src-tauri\target\release\bundle\`. Update bundles are signed separately by the local release finalization script; this does not add Authenticode signing.

On Ubuntu 24.04, install Node.js/npm, Rust stable, and the Linux desktop build dependencies, then run:

```bash
sudo apt-get install build-essential curl file libasound2-dev \
  libayatana-appindicator3-dev libssl-dev libwebkit2gtk-4.1-dev \
  libxdo-dev librsvg2-dev patchelf pkg-config wget
npm ci
npm run tauri:build
```

Linux packages are written under `src-tauri/target/release/bundle/`.

### Signing and publishing updates

The updater uses a local Tauri signing key. Keep the private key outside the repository and do not upload it to GitHub Actions. The release workflow creates a draft with Windows and Linux packages. On a trusted, authenticated maintainer machine that has the private key at `%USERPROFILE%\.tauri\murmur.key` (or `TAURI_SIGNING_PRIVATE_KEY_PATH`), run:

```powershell
npm ci
npm run release:finalize -- v0.2.14
```

The script downloads the draft assets, signs the Windows NSIS installer and Linux AppImage locally, uploads their signatures and `latest.json`, then publishes the release. The corresponding public key is embedded in `src-tauri/tauri.conf.json`.

## Current validation limits

The Windows production build is validated on the development machine. Linux packages are built and tested by GitHub Actions; a clean Linux installation, installer upgrades, microphone hardware matrix, Wayland compositor behavior, and offline operation on separate machines require external QA and should not be inferred from a successful CI build.
