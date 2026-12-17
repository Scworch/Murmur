# User guide

## First use

1. Launch Murmur and open **Settings**.
2. Choose the microphone and the preferred speech-model storage directory. The page shows available disk space.
3. Select **Whisper.cpp** or **Qwen3-ASR**, download the model, then load it. Download and loading are separate actions.
4. Open **Language models** and install or connect Ollama or llama.cpp. Download a local LLM model from the model window and select it for generation.
5. Return to Home, choose **Always Listening** or **Push to talk**, and start capture.
6. Review the transcript and use Thoughts to generate a task. Ambiguities are presented as clarifying questions rather than silently guessed.

Murmur can be used without a selected project. Selecting a project scopes its summaries, terms, index, tasks, and history to that project.

## Model storage and integrity

ASR model files are stored outside the installer. In Settings:

- **Choose directory** changes the storage root for Murmur-managed Whisper and Qwen files. The ASR model must be unloaded before changing it.
- **Use default** returns to the application-local `models` directory.
- **Verify files** checks the selected model against pinned SHA-256 values.
- **Delete model** removes only the recognized selected ASR model. It does not remove a Python environment, Ollama cache, llama.cpp runtime, or LLM model.

The available-space display is for the selected model directory. Qwen's Python environment and PyTorch are stored separately under application-local data and also need free space.

GGUF files are compatible with llama.cpp, not automatically with Ollama or other providers. Ollama and llama.cpp manage their own model lifecycle and storage. Murmur does not relocate runtime-owned files.

## Projects and indexing

Create a project and select its local repository directory. Run indexing explicitly from the project page. The local index follows `.gitignore`, skips common generated folders and secret files, and writes compact summaries and terms under the repository's `.murmur` directory. Review generated terms and exclusions before relying on them. Indexing does not upload source files or create a prompt.

Use the project page to update or rebuild the index and edit the glossary. Do not store credentials in project documentation or glossary entries.

## Working offline

Before disconnecting from the internet:

1. Install Murmur and complete any runtime installations.
2. Download the ASR model and local LLM model you intend to use.
3. Load each model once and confirm it runs successfully.
4. Confirm the local LLM endpoint and model are available.

After setup, audio capture, transcription, project indexing, and generation use local components. Initial downloads and version updates require network access. Runtime or model failures should be diagnosed before disconnecting. Offline behavior has not been independently certified on a clean Windows 11 machine for this release.
