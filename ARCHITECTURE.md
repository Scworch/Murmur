# Architecture

## Runtime shape

Murmur is a Tauri desktop application:

- React and TypeScript provide Home, Sessions, Thoughts, Projects, and Settings.
- Rust owns local audio capture, model lifecycle, project indexing, provider adapters, resource status, and Tauri IPC.
- SQLite stores sessions, thoughts, tasks, and task history. Preferences are stored locally through the Tauri store plugin.
- The production UI and bundled Silero VAD model ship in the application package. ASR/LLM weights and provider caches do not.

## Audio and ASR

CPAL captures microphone input to a bounded in-memory queue. A Rust worker resamples audio to 16 kHz mono, applies VAD, and sends completed segments to the ASR worker. Raw PCM is not persisted to disk.

Whisper.cpp runs through `whisper-rs` in the Rust process. Qwen3-ASR uses a local Python worker with private stdin/stdout pipes and JSON Lines control messages. Qwen inference and downloads run outside the audio callback and UI thread. The Rust service serializes provider changes and tracks progress/status for the frontend.

Qwen runtime, virtual environment, package files, model directory, and Whisper weights are outside the installer. Qwen downloads are pinned to a model revision; Python archive and model weight hashes are checked.

## LLM providers and thought processing

Murmur provides local adapters for Ollama and llama.cpp. Provider requests are restricted to loopback addresses. Ollama and llama.cpp retain control of their own model files; standalone GGUF files are managed by Murmur only when downloaded to a Murmur-selected directory.

Thought processing compacts relevant project summaries, architecture notes, terms, recent task context, and clarification history before sending a request to the selected local model. It does not submit a full repository or project history. The thought pipeline stores the original transcript separately from the cleaned thought, generated prompt, edits, and clarification responses.

## Projects and index

Project index generation is explicit. It honors Git ignore rules and configured exclusions, filters known secrets and binary/generated files, and stores compact local metadata, summaries, and terms under each repository's `.murmur` directory. It does not upload or persist full source copies.

## Resource and lifecycle boundaries

Model downloads and provider operations run away from the React rendering loop. The resource manager coordinates ASR/LLM lifecycle operations and defaults to sequential heavy-model loading. Actual memory use depends on model, quantization, context, provider, driver, and hardware; the application does not claim a hardware compatibility profile without measurement.

## Security and privacy

Audio, transcripts, indexes, prompts, and model files are local. Murmur uses network access only when downloading application-managed runtimes/models or contacting a configured local provider. Provider endpoints are loopback-only. Indexing excludes common secret files and respects `.gitignore`, but users should still inspect exclusions and avoid placing credentials in project documentation or manually entered terms.
