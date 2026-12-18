# Speech recognition (ASR)

## Supported providers

### Whisper.cpp large-v3 Turbo

- Runs in the Rust/Tauri process through `whisper-rs`.
- Downloads from a pinned Hugging Face file URL on explicit request.
- Expected file size is 1,624,555,275 bytes; SHA-256 is checked before the download is marked complete.
- Supports automatic language detection. CUDA requires a compatible NVIDIA driver and cuBLAS runtime; CPU is available as a fallback.

### Qwen3-ASR 1.7B

- Runs in a separate local Python worker; it is not started until requested.
- Uses the official `qwen-asr==0.0.6` package and Python 3.12. If no valid developer override or app-local interpreter exists, Murmur downloads and verifies an app-local standalone Python archive, then creates a virtual environment.
- The standalone runtime archive download permits up to ten minutes without receiving a body chunk, so slow or temporarily stalled connections do not fail at the previous 30-second limit.
- Runtime setup and model download publish the active phase and elapsed install time in the ASR status; the model is marked unavailable only after an operation actually fails.
- Installs PyTorch from the CPU wheel index or CUDA 12.8 wheel index according to detected driver availability. Existing CPU-only PyTorch installs are replaced when a CUDA runtime is detected. If CUDA still cannot initialize, the worker clearly reports that it loaded Qwen on CPU instead.
- Downloads `Qwen/Qwen3-ASR-1.7B` at revision `7278e1e70fe206f11671096ffdd38061171dd6e5`.
- Model weights are about 4,698,521,512 bytes. Both safetensors shards are checked against pinned SHA-256 digests after download.
- Python, packages, and runtime cache are stored under the user's local application data directory. Model weights use the configured ASR model directory.

Neither model is included in the installer. Qwen's Python and PyTorch packages require additional disk space and network access on first setup. Whisper and Qwen can run without internet after the model and required runtime components have been downloaded.

## Storage controls

Settings shows the current ASR storage root and free space. **Choose directory** and **Use default** change the root only when the model is unloaded and no operation is active. The default root is the application-local `models` directory. Changing the configured root does not move existing model files.

**Verify files** performs a full SHA-256 check. **Delete model** removes only the selected recognized ASR model; it does not delete the Qwen runtime, Ollama/llama.cpp model caches, or other user data. Murmur does not relocate runtime-owned model files.

## Resource behavior

Murmur runs ASR operations on worker threads and keeps model download and inference away from the microphone callback and UI thread. By default, the model manager unloads one heavy model before starting another. Explicit simultaneous loading may exceed available VRAM or RAM and is not guaranteed to work.

CUDA availability is not equivalent to compatibility: driver version, CUDA runtime, cuBLAS libraries, PyTorch wheel, model backend, context, and available memory all matter. If CUDA fails, the selected backend may fall back to CPU and the active backend is reported in the ASR status. CPU recognition is slower and can use substantial system RAM.

## Offline preparation

Before using ASR offline, download the selected model and complete all runtime installation. Load the model once while online to detect missing packages or driver dependencies. Offline operation on a clean Windows 11 machine has not been independently certified for this release.
