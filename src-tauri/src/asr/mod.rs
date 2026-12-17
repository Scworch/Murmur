mod provider;
mod qwen;
mod service;
mod whisper;

pub use provider::{AsrBackend, AsrCapabilities, AsrProviderKind, AsrStatus};
pub use service::AsrService;

use tauri::State;

#[tauri::command]
pub fn get_asr_status(asr: State<'_, AsrService>) -> Result<AsrStatus, String> {
    asr.status()
}

#[tauri::command]
pub fn get_asr_capabilities(asr: State<'_, AsrService>) -> AsrCapabilities {
    asr.capabilities()
}

#[tauri::command]
pub fn select_asr_provider(
    asr: State<'_, AsrService>,
    provider: AsrProviderKind,
) -> Result<AsrStatus, String> {
    asr.select_provider(provider)
}

#[tauri::command]
pub fn download_asr_model(asr: State<'_, AsrService>) -> Result<AsrStatus, String> {
    asr.download_model()
}

#[tauri::command]
pub fn load_asr_model(
    asr: State<'_, AsrService>,
    backend: AsrBackend,
) -> Result<AsrStatus, String> {
    asr.load_model(backend)
}

#[tauri::command]
pub fn unload_asr_model(asr: State<'_, AsrService>) -> Result<AsrStatus, String> {
    asr.unload_model()
}

#[tauri::command]
pub fn cancel_asr_model_download(asr: State<'_, AsrService>) -> Result<AsrStatus, String> {
    asr.cancel_model_download()
}
