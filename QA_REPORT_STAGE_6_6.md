# Murmur Stage 6.6 QA Report

## Summary

Stage 6.6 connects the Home capture view with project selection and the latest transformed thought, while retaining the dedicated Projects, Sessions, Thoughts, Models, and Settings screens.

## Implemented functions

- Unified Home workspace project selector.
- Latest original transcript, cleaned thought, prompt, and clarification preview.
- Direct navigation to the detailed thought workspace.
- Project switching before capture and thought processing.
- Task creation from a prompt.
- Independent requirement splitting into separate tasks.
- Project-aware task linking and duplicate source-task prevention.
- Existing merge and move/delete/history workflows remain available.
- Existing Models UI remains in Settings with local runtimes and memory status.
- Existing Project Index UI remains in Projects.

## Changed modules

- `src/pages/HomePage.tsx`
- `src/App.tsx`
- `src/App.css`
- `src/i18n.tsx`
- `src/pages/ThoughtsPage.tsx`
- `src/database/client.ts`
- `src/types.ts`
- Existing Rust thought, project index, ASR, LLM, and resource modules remain the integration boundary.

## Supported providers

- Ollama
- llama.cpp

## Automated QA

- Frontend production build: passed.
- Frontend lint: passed.
- Rust library build and unit tests: passed.
- SQLite migrations 1-5: verified in an in-memory database.
- Rust tests: 35 passed, 2 ignored for hardware or installed-model requirements.

## Test coverage limitations

No live model-service or GPU-hardware suite is available in the current environment.

The following scenarios require physical desktop execution with a downloaded ASR model and an available Ollama or llama.cpp runtime:

- Russian live ASR.
- English live ASR.
- Mixed-language live ASR.
- Voice clarification answers.
- Sequential ASR/LLM unload timing.
- VRAM pressure and provider recovery.
- Offline end-to-end processing.
- RTX 3070 8 GB and 32 GB RAM measurements.
- Side-by-side model quality and timing comparisons.

## Known limitations

- Live provider availability, model quality, and resource consumption are hardware/runtime dependent.
- RTX 3070 8 GB and 32 GB RAM compatibility is not claimed without a recorded desktop test.
- Automatic merging of independent thoughts is intentionally not enabled; relationships require user confirmation.
- Browser-only preview cannot exercise Tauri SQLite, ASR, GPU, or local provider commands.
