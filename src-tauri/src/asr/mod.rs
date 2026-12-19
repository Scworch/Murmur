mod provider;
mod qwen;
mod service;
mod whisper;

pub use provider::{AsrBackend, AsrCapabilities, AsrProviderKind, AsrStatus};
pub use service::{AsrService, AsrStorageStatus};

use tauri::State;

#[tauri::command]
pub fn get_asr_status(asr: State<'_, AsrService>) -> Result<AsrStatus, String> {
    asr.status()
}

#[tauri::command]
pub async fn wait_for_asr_idle(asr: State<'_, AsrService>) -> Result<(), String> {
    asr.wait_for_transcriptions().await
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

#[tauri::command]
pub fn set_asr_model_directory(
    asr: State<'_, AsrService>,
    directory: Option<String>,
) -> Result<AsrStatus, String> {
    asr.set_model_directory(directory.map(std::path::PathBuf::from))
}

#[tauri::command]
pub fn delete_asr_model(asr: State<'_, AsrService>) -> Result<AsrStatus, String> {
    asr.delete_model()
}

#[tauri::command]
pub fn verify_asr_model(asr: State<'_, AsrService>) -> Result<AsrStatus, String> {
    asr.verify_installed_model()
}

#[tauri::command]
pub fn get_asr_storage_status(asr: State<'_, AsrService>) -> Result<AsrStorageStatus, String> {
    asr.storage_status()
}
