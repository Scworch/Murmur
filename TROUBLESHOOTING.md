# Troubleshooting

## Murmur does not start

- Confirm that Microsoft Edge WebView2 Runtime is installed and repaired.
- Reinstall the current application package if files are missing.
- Windows may warn because the current installer is unsigned. Only continue if the installer came from the official release distribution.

## Microphone is unavailable

- Confirm Windows microphone privacy access is enabled for desktop applications.
- Select the intended input device in **Settings**, then refresh the device list.
- Close applications that exclusively hold the device and restart capture.
- Check Windows input level and verify the device is not muted.

## Whisper download or load fails

- Check free space in the selected ASR model directory.
- Use **Verify files** to check size and SHA-256. Delete a damaged model and download it again.
- For CUDA failures, use **Automatic** or **CPU**. CUDA acceleration depends on the NVIDIA driver and available cuBLAS runtime; the mere presence of an NVIDIA GPU does not prove CUDA compatibility.
- CPU inference is slower, especially for large-v3 Turbo.

## Qwen setup takes a long time or fails

- The first setup downloads a managed Python runtime and Python packages, followed by roughly 4.37 GiB of model weights. Package installation can take several minutes and needs additional free space under application-local data.
- If setup reports a Python runtime archive receive timeout, check the connection and retry the Qwen download. Murmur allows longer pauses while receiving this archive; a failed attempt is not treated as an installed runtime.
- Check network access to GitHub, PyPI, the PyTorch wheel index, and Hugging Face. Retry after connectivity is restored.
- Murmur does not require a separately installed system Python. Advanced users may set `MURMUR_QWEN_PYTHON` to an existing supported interpreter; an invalid override prevents use of the managed runtime until it is removed.
- If CUDA setup or model loading fails, select CPU or allow the automatic fallback. CPU inference uses more RAM and is slower.
- Run **Verify files** after download if model integrity is uncertain.

## Local LLM provider is unavailable

- Confirm the selected runtime is installed and running. Ollama normally uses `http://127.0.0.1:11434`; a llama.cpp router commonly uses `http://127.0.0.1:8080`.
- A llama.cpp executable being installed does not mean its server is running. Start the runtime from Murmur's Language models page and confirm the configured endpoint.
- A single-model llama.cpp server may expose the active model but may not support router lifecycle operations.
- Confirm that a compatible local model is installed and selected. GGUF files are specific to llama.cpp; Ollama model files are runtime-managed.

## Not enough disk space

- Check the free-space value shown for the selected ASR model directory.
- Qwen Python/PyTorch files use application-local data on the system drive even if model storage is elsewhere.
- LLM runtime and model directories may use separate disks. Check the provider's storage path as well.

## Offline use does not work

- Ensure runtime packages and models were completely installed before disconnecting.
- First-time Qwen setup and first-time model downloads need internet access.
- Confirm the local inference runtime is running and the model files remain in their configured directories.
- Murmur does not supply Ollama, llama.cpp, or any LLM model in its installer.

## Reporting a problem

Include Murmur's version from Settings, the selected provider/model, operating system version, and the exact error text. Do not attach repository files, audio recordings, credentials, or personal model data unless you have reviewed and intentionally sanitized them.
