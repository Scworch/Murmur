use crate::audio::AudioSegment;
use serde::{Deserialize, Serialize};
use std::path::Path;
use std::sync::Arc;

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum AsrProviderKind {
    Whisper,
    Qwen3,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum AsrBackend {
    Auto,
    Cuda,
    Cpu,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AsrCapabilities {
    pub model_name: String,
    pub model_size_bytes: u64,
    pub supported_languages: Vec<String>,
    pub automatic_language_detection: bool,
    pub cuda_compiled: bool,
    pub cuda_driver_available: bool,
    pub cuda_runtime_available: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AsrStatus {
    pub provider: AsrProviderKind,
    pub state: AsrState,
    pub model_path: String,
    pub model_downloaded: bool,
    pub model_loaded: bool,
    pub backend: Option<AsrBackend>,
    pub detail: String,
    pub downloaded_bytes: u64,
    pub total_bytes: Option<u64>,
    pub error: Option<String>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum AsrState {
    Idle,
    Downloading,
    Loading,
    Loaded,
    Transcribing,
    Error,
}

#[derive(Clone, Debug)]
pub struct ProviderStatus {
    pub model_loaded: bool,
    pub backend: Option<AsrBackend>,
    pub detail: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TranscriptUpdate {
    pub segment_id: u64,
    pub start_ms: u64,
    pub end_ms: u64,
    pub text: String,
    pub language: Option<String>,
    pub is_final: bool,
}

pub trait AsrProvider {
    fn initialize(&mut self) -> Result<(), String>;
    fn download_model(&mut self, _model_path: &Path) -> Result<(), String> {
        Err("Model download is not supported by this ASR provider.".to_string())
    }
    fn load_model(&mut self, model_path: &Path, backend: AsrBackend) -> Result<AsrBackend, String>;
    fn unload_model(&mut self) -> Result<(), String>;
    fn transcribe(
        &mut self,
        segment: &AudioSegment,
        on_partial: Arc<dyn Fn(TranscriptUpdate) + Send + Sync>,
    ) -> Result<TranscriptUpdate, String>;
    fn get_status(&self) -> ProviderStatus;
    fn get_capabilities(&self) -> AsrCapabilities;
    fn shutdown(&mut self) -> Result<(), String>;
    fn check_health(&mut self) -> Result<(), String> {
        Ok(())
    }
}
