mod devices;
mod processing;
mod service;
mod vad;

pub use service::AudioService;

use serde::{Deserialize, Serialize};
use std::sync::Arc;
use tauri::{AppHandle, Emitter, State};

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioDevice {
    pub id: String,
    pub name: String,
    pub is_default: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioStatus {
    pub state: String,
    pub device_name: Option<String>,
    pub detail: String,
    pub input_sample_rate: Option<u32>,
    pub channels: Option<u16>,
}

impl Default for AudioStatus {
    fn default() -> Self {
        Self {
            state: "stopped".to_string(),
            device_name: None,
            detail: "Capture stopped".to_string(),
            input_sample_rate: None,
            channels: None,
        }
    }
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioSettings {
    pub device_id: Option<String>,
    pub vad_enabled: bool,
    pub vad_threshold: f32,
    pub vad_silence_duration_ms: u32,
    pub vad_pre_roll_ms: u32,
    pub vad_post_roll_ms: u32,
}

impl AudioSettings {
    pub fn validate(&self) -> Result<(), String> {
        if !self.vad_threshold.is_finite() || !(0.1..=0.9).contains(&self.vad_threshold) {
            return Err("VAD threshold must be between 0.1 and 0.9.".to_string());
        }
        if !(100..=3000).contains(&self.vad_silence_duration_ms) {
            return Err("VAD silence duration must be between 100 and 3000 ms.".to_string());
        }
        if self.vad_pre_roll_ms > 1000 || self.vad_post_roll_ms > 1000 {
            return Err("VAD pre-roll and post-roll must not exceed 1000 ms.".to_string());
        }
        Ok(())
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioMeter {
    pub rms: f32,
    pub peak: f32,
    pub speech_probability: f32,
    pub speech_active: bool,
    pub vad_enabled: bool,
    pub queue_latency_ms: f32,
    pub pipeline_latency_ms: f32,
    pub processing_ms: f32,
    pub dropped_samples: u64,
    pub buffer_discontinuities: u64,
    pub input_sample_rate: u32,
    pub channels: u16,
    pub capture_ms: u64,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioSegment {
    pub id: u64,
    pub start_ms: u64,
    pub end_ms: u64,
    pub duration_ms: u64,
    pub speech_probability: f32,
    pub waveform: Vec<f32>,
    pub completed_at_unix_ms: u64,
    #[serde(skip)]
    pub pcm_16khz: Arc<[i16]>,
}

#[tauri::command]
pub fn list_audio_devices() -> Result<Vec<AudioDevice>, String> {
    devices::list_audio_devices()
}

#[tauri::command]
pub fn get_audio_status(audio: State<'_, AudioService>) -> Result<AudioStatus, String> {
    audio.status()
}

#[tauri::command]
pub fn start_audio_capture(
    app: AppHandle,
    audio: State<'_, AudioService>,
    settings: AudioSettings,
) -> Result<AudioStatus, String> {
    audio.start(app, settings)
}

#[tauri::command]
pub fn stop_audio_capture(audio: State<'_, AudioService>) -> Result<AudioStatus, String> {
    audio.stop()
}

fn emit_status(app: &AppHandle, status: &AudioStatus) {
    if let Err(error) = app.emit("audio-status", status) {
        log::error!("Failed to emit audio status: {error}");
    }
}

fn emit_meter(app: &AppHandle, meter: &AudioMeter) {
    if let Err(error) = app.emit("audio-meter", meter) {
        log::error!("Failed to emit audio meter: {error}");
    }
}

fn emit_segment(app: &AppHandle, segment: &AudioSegment) {
    if let Err(error) = app.emit("audio-segment", segment) {
        log::error!("Failed to emit audio segment: {error}");
    }
}

fn emit_error(app: &AppHandle, message: &str) {
    if let Err(error) = app.emit("audio-error", message.to_string()) {
        log::error!("Failed to emit audio error: {error}");
    }
}

fn shared_status() -> Arc<std::sync::Mutex<AudioStatus>> {
    Arc::new(std::sync::Mutex::new(AudioStatus::default()))
}
