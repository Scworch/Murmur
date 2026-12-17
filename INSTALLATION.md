# Installation

## Windows 11

Murmur 0.2.3 is distributed as Windows MSI and NSIS installers. Use one installer, not both. The packages contain the application and bundled Silero VAD model; speech and language model weights are downloaded separately after the user requests them.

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
5. To update, install the newer version over the existing installation. Keep model directories unchanged if you want to retain downloaded models.

Murmur keeps model files and Python packages outside the application bundle. Uninstalling the application does not imply removal of all user data or runtime-managed model caches; review those folders separately if you want to reclaim disk space. Use the in-app ASR **Delete model** action for the selected Whisper or Qwen model. Murmur does not move or delete Ollama-managed weights.

The release installer is not code-signed. Windows SmartScreen may show a publisher warning; verify that the installer came from the official release source before continuing.

## Build from source

Build prerequisites on Windows include Node.js/npm, Rust stable with the MSVC toolchain, Visual Studio 2022 C++ Build Tools, CMake, LLVM/libclang, and a CUDA Toolkit with Visual Studio integration for the CUDA-enabled Whisper build. These are build-machine dependencies and are not installed by Murmur's application installer.

```powershell
npm ci
$env:LIBCLANG_PATH = 'C:\Program Files\LLVM\bin'
$env:CMAKE_GENERATOR = 'Visual Studio 17 2022'
npm run tauri:build
```

The Tauri configuration produces MSI and NSIS packages under `src-tauri\target\release\bundle\`. Signing is not configured in this repository.

## Current validation limits

The production build is validated on the development machine. A clean Windows 11 installation, installer upgrade/uninstall, microphone hardware matrix, and offline operation on a separate machine require external QA and should not be inferred from a successful local build.
