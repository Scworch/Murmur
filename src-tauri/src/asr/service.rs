use super::{
    provider::{AsrBackend, AsrCapabilities, AsrProvider, AsrState, AsrStatus, TranscriptUpdate},
    whisper::WhisperProvider,
};
use crate::audio::AudioSegment;
use sha2::{Digest, Sha256};
use std::{
    ffi::OsString,
    fs::{self, File},
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicUsize, Ordering},
        mpsc::{self, Receiver, Sender},
    },
    thread::{self, JoinHandle},
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter};

const MODEL_FILENAME: &str = "ggml-large-v3-turbo.bin";
const MODEL_SIZE_BYTES: u64 = 1_624_555_275;
const MODEL_SHA256: &str = "1fc70f774d38eb169993ac391eea357ef47c88757ef72ee5943879b7e8e2bc69";
const MODEL_DOWNLOAD_URL: &str = "https://huggingface.co/ggerganov/whisper.cpp/resolve/5359861c739e955e79d9a303bcbc70fb988958b1/ggml-large-v3-turbo.bin";
const MAX_QUEUED_SEGMENTS: usize = 4;
const DOWNLOAD_BUFFER_SIZE: usize = 1024 * 1024;

enum WorkerMessage {
    LoadModel(AsrBackend),
    UnloadModel,
    Transcribe(AudioSegment),
    Shutdown,
}

struct AsrServiceInner {
    sender: Sender<WorkerMessage>,
    app: AppHandle,
    model_path: PathBuf,
    status: Arc<Mutex<AsrStatus>>,
    capabilities: AsrCapabilities,
    queued_segments: Arc<AtomicUsize>,
    downloading: Arc<AtomicBool>,
    shutdown: Arc<AtomicBool>,
    worker_thread: Mutex<Option<JoinHandle<()>>>,
    download_thread: Mutex<Option<JoinHandle<()>>>,
}

impl Drop for AsrServiceInner {
    fn drop(&mut self) {
        self.shutdown.store(true, Ordering::Release);
        let _ = self.sender.send(WorkerMessage::Shutdown);

        join_thread(&mut self.download_thread, "ASR model download");
        join_thread(&mut self.worker_thread, "ASR worker");
    }
}

fn join_thread(slot: &mut Mutex<Option<JoinHandle<()>>>, name: &str) {
    let handle = match slot.get_mut() {
        Ok(handle) => handle,
        Err(poisoned) => poisoned.into_inner(),
    };
    if let Some(handle) = handle.take() {
        if handle.join().is_err() {
            log::error!("{name} thread stopped unexpectedly.");
        }
    }
}

#[derive(Clone)]
pub struct AsrService {
    inner: Arc<AsrServiceInner>,
}

impl AsrService {
    pub fn new(app: AppHandle, model_directory: PathBuf) -> Result<Self, String> {
        fs::create_dir_all(&model_directory)
            .map_err(|error| format!("Could not create the local model directory: {error}"))?;
        let model_path = model_directory.join(MODEL_FILENAME);
        let model_downloaded = model_file_has_expected_size(&model_path);
        let status = Arc::new(Mutex::new(initial_status(&model_path, model_downloaded)));
        let capabilities =
            WhisperProvider::new(Arc::new(AtomicBool::new(false))).get_capabilities();
        let queued_segments = Arc::new(AtomicUsize::new(0));
        let shutdown = Arc::new(AtomicBool::new(false));
        let (sender, receiver) = mpsc::channel();

        let worker_app = app.clone();
        let worker_status = Arc::clone(&status);
        let worker_queue = Arc::clone(&queued_segments);
        let worker_shutdown = Arc::clone(&shutdown);
        let worker_model_path = model_path.clone();
        let worker_thread = thread::Builder::new()
            .name("murmur-asr-worker".to_string())
            .spawn(move || {
                run_worker(
                    worker_app,
                    receiver,
                    worker_status,
                    worker_queue,
                    worker_model_path,
                    worker_shutdown,
                )
            })
            .map_err(|error| format!("Could not start the ASR worker thread: {error}"))?;

        Ok(Self {
            inner: Arc::new(AsrServiceInner {
                sender,
                app,
                model_path,
                status,
                capabilities,
                queued_segments,
                downloading: Arc::new(AtomicBool::new(false)),
                shutdown,
                worker_thread: Mutex::new(Some(worker_thread)),
                download_thread: Mutex::new(None),
            }),
        })
    }

    pub fn status(&self) -> Result<AsrStatus, String> {
        self.inner
            .status
            .lock()
            .map(|status| status.clone())
            .map_err(|_| "ASR status lock is unavailable.".to_string())
    }

    pub fn capabilities(&self) -> AsrCapabilities {
        self.inner.capabilities.clone()
    }

    pub fn load_model(&self, backend: AsrBackend) -> Result<AsrStatus, String> {
        {
            let mut status = self
                .inner
                .status
                .lock()
                .map_err(|_| "ASR status lock is unavailable.".to_string())?;
            if !status.model_downloaded {
                return Err("Download the Whisper model before loading it.".to_string());
            }
            if status.model_loaded {
                return Err("The Whisper model is already loaded.".to_string());
            }
            if matches!(status.state, AsrState::Downloading | AsrState::Loading) {
                return Err("Wait for the current model operation to finish.".to_string());
            }
            status.state = AsrState::Loading;
            status.detail = "Loading Whisper large-v3 Turbo into memory.".to_string();
            status.error = None;
            publish_status(&self.inner.app, &status);
        }

        if let Err(error) = self.inner.sender.send(WorkerMessage::LoadModel(backend)) {
            let message =
                format!("Could not send the model load request to the ASR worker: {error}");
            set_failure(&self.inner.status, &self.inner.app, message.clone());
            return Err(message);
        }
        self.status()
    }

    pub fn unload_model(&self) -> Result<AsrStatus, String> {
        {
            let mut status = self
                .inner
                .status
                .lock()
                .map_err(|_| "ASR status lock is unavailable.".to_string())?;
            if !status.model_loaded {
                return Err("The Whisper model is not loaded.".to_string());
            }
            if status.state == AsrState::Transcribing
                || self.inner.queued_segments.load(Ordering::Acquire) > 0
            {
                return Err(
                    "Wait for pending transcription to finish before unloading Whisper."
                        .to_string(),
                );
            }
            status.state = AsrState::Loading;
            status.detail = "Unloading Whisper from memory.".to_string();
            status.error = None;
            publish_status(&self.inner.app, &status);
        }

        if let Err(error) = self.inner.sender.send(WorkerMessage::UnloadModel) {
            let message =
                format!("Could not send the model unload request to the ASR worker: {error}");
            set_failure(&self.inner.status, &self.inner.app, message.clone());
            return Err(message);
        }
        self.status()
    }

    pub fn download_model(&self) -> Result<AsrStatus, String> {
        if self.inner.downloading.swap(true, Ordering::AcqRel) {
            return Err("The Whisper model is already downloading.".to_string());
        }
        let status_result = self.inner.status.lock();
        let mut status = match status_result {
            Ok(status) => status,
            Err(error) => {
                self.inner.downloading.store(false, Ordering::Release);
                return Err(format!("ASR status lock is unavailable: {error}"));
            }
        };
        {
            if status.model_downloaded {
                self.inner.downloading.store(false, Ordering::Release);
                return Err("The Whisper model is already downloaded.".to_string());
            }
            if status.model_loaded
                || matches!(status.state, AsrState::Loading | AsrState::Transcribing)
            {
                self.inner.downloading.store(false, Ordering::Release);
                return Err("Wait for the current ASR operation to finish.".to_string());
            }
            status.state = AsrState::Downloading;
            status.downloaded_bytes = 0;
            status.total_bytes = Some(MODEL_SIZE_BYTES);
            status.detail = "Downloading Whisper large-v3 Turbo from Hugging Face.".to_string();
            status.error = None;
            publish_status(&self.inner.app, &status);
        }
        drop(status);

        let previous = self
            .inner
            .download_thread
            .lock()
            .map_err(|_| "ASR download thread lock is unavailable.".to_string())?
            .take();
        if let Some(previous) = previous {
            if previous.join().is_err() {
                self.inner.downloading.store(false, Ordering::Release);
                let message =
                    "The previous model download thread stopped unexpectedly.".to_string();
                set_failure(&self.inner.status, &self.inner.app, message.clone());
                return Err(message);
            }
        }

        let status = Arc::clone(&self.inner.status);
        let app = self.inner.app.clone();
        let path = self.inner.model_path.clone();
        let cancel = Arc::clone(&self.inner.shutdown);
        let downloading = Arc::clone(&self.inner.downloading);
        let download_thread = thread::Builder::new()
            .name("murmur-model-download".to_string())
            .spawn(move || {
                let result = download_model_file(&path, &cancel, |received| {
                    update_download_progress(&status, &app, received);
                });
                downloading.store(false, Ordering::Release);
                match result {
                    Ok(()) => {
                        update_status(&status, &app, |current| {
                            current.state = AsrState::Idle;
                            current.model_downloaded = true;
                            current.downloaded_bytes = MODEL_SIZE_BYTES;
                            current.total_bytes = Some(MODEL_SIZE_BYTES);
                            current.detail =
                                "Whisper model verified and ready to load.".to_string();
                            current.error = None;
                        });
                    }
                    Err(error) => {
                        if cancel.load(Ordering::Acquire) {
                            log::info!(
                                "Whisper model download stopped during application shutdown."
                            );
                        } else {
                            set_failure(&status, &app, format!("Model download failed: {error}"));
                        }
                    }
                }
            })
            .map_err(|error| {
                self.inner.downloading.store(false, Ordering::Release);
                let message = format!("Could not start the model download thread: {error}");
                set_failure(&self.inner.status, &self.inner.app, message.clone());
                message
            })?;

        *self
            .inner
            .download_thread
            .lock()
            .map_err(|_| "ASR download thread lock is unavailable.".to_string())? =
            Some(download_thread);
        self.status()
    }

    pub fn submit_segment(&self, segment: AudioSegment) -> Result<(), String> {
        let status = self
            .inner
            .status
            .lock()
            .map_err(|_| "ASR status lock is unavailable.".to_string())?;
        if !status.model_loaded
            || !matches!(status.state, AsrState::Loaded | AsrState::Transcribing)
        {
            return Ok(());
        }

        let queued = self.inner.queued_segments.fetch_add(1, Ordering::AcqRel);
        if queued >= MAX_QUEUED_SEGMENTS {
            self.inner.queued_segments.fetch_sub(1, Ordering::AcqRel);
            return Err(
                "Whisper queue is full; this audio segment was not transcribed.".to_string(),
            );
        }
        if let Err(error) = self.inner.sender.send(WorkerMessage::Transcribe(segment)) {
            self.inner.queued_segments.fetch_sub(1, Ordering::AcqRel);
            return Err(format!("Could not queue audio for Whisper: {error}"));
        }
        drop(status);
        Ok(())
    }
}

fn initial_status(model_path: &Path, model_downloaded: bool) -> AsrStatus {
    let detail = if model_downloaded {
        "Whisper model downloaded; load it to enable transcription."
    } else {
        "Whisper large-v3 Turbo is not downloaded."
    };
    AsrStatus {
        state: AsrState::Idle,
        model_path: model_path.display().to_string(),
        model_downloaded,
        model_loaded: false,
        backend: None,
        detail: detail.to_string(),
        downloaded_bytes: if model_downloaded {
            MODEL_SIZE_BYTES
        } else {
            0
        },
        total_bytes: Some(MODEL_SIZE_BYTES),
        error: None,
    }
}

fn model_file_has_expected_size(path: &Path) -> bool {
    fs::metadata(path)
        .map(|metadata| metadata.is_file() && metadata.len() == MODEL_SIZE_BYTES)
        .unwrap_or(false)
}

#[allow(deprecated)]
fn model_download_tls_crypto_provider() -> Arc<rustls::crypto::CryptoProvider> {
    // Avoid AWS-LC's AVX-512 entropy path on CPUs where AVX-512 is unavailable.
    Arc::new(rustls::crypto::ring::default_provider())
}

fn run_worker(
    app: AppHandle,
    receiver: Receiver<WorkerMessage>,
    status: Arc<Mutex<AsrStatus>>,
    queued_segments: Arc<AtomicUsize>,
    model_path: PathBuf,
    shutdown: Arc<AtomicBool>,
) {
    let mut provider = WhisperProvider::new(Arc::clone(&shutdown));
    if let Err(error) = provider.initialize() {
        set_failure(
            &status,
            &app,
            format!("Whisper initialization failed: {error}"),
        );
    }

    while let Ok(message) = receiver.recv() {
        if shutdown.load(Ordering::Acquire) && !matches!(&message, WorkerMessage::Shutdown) {
            if matches!(&message, WorkerMessage::Transcribe(_)) {
                queued_segments.fetch_sub(1, Ordering::AcqRel);
            }
            continue;
        }
        match message {
            WorkerMessage::LoadModel(backend) => match provider.load_model(&model_path, backend) {
                Ok(actual_backend) => update_status(&status, &app, |current| {
                    current.state = AsrState::Loaded;
                    current.model_loaded = true;
                    current.backend = Some(actual_backend);
                    current.detail = provider.get_status().detail;
                    current.error = None;
                }),
                Err(error) => set_failure(&status, &app, error),
            },
            WorkerMessage::UnloadModel => match provider.unload_model() {
                Ok(()) => update_status(&status, &app, |current| {
                    current.state = AsrState::Idle;
                    current.model_loaded = false;
                    current.backend = None;
                    current.detail = "Whisper model unloaded.".to_string();
                    current.error = None;
                }),
                Err(error) => set_failure(&status, &app, error),
            },
            WorkerMessage::Transcribe(segment) => {
                if shutdown.load(Ordering::Acquire) {
                    queued_segments.fetch_sub(1, Ordering::AcqRel);
                    continue;
                }
                if !provider.get_status().model_loaded {
                    queued_segments.fetch_sub(1, Ordering::AcqRel);
                    emit_asr_error(&app, "Whisper model is not loaded; audio segment skipped.");
                    continue;
                }

                let outstanding = queued_segments.load(Ordering::Acquire);
                update_status(&status, &app, |current| {
                    current.state = AsrState::Transcribing;
                    current.detail = format!(
                        "Recognizing speech{}.",
                        if outstanding > 1 {
                            format!("; {} segment(s) queued", outstanding - 1)
                        } else {
                            String::new()
                        }
                    );
                    current.error = None;
                });
                let callback_app = app.clone();
                let on_partial: Arc<dyn Fn(TranscriptUpdate) + Send + Sync> =
                    Arc::new(move |update| emit_transcript_update(&callback_app, update));
                let result = provider.transcribe(&segment, on_partial);
                match result {
                    Ok(final_update) => {
                        emit_transcript_update(&app, final_update);
                        let provider_status = provider.get_status();
                        update_status(&status, &app, |current| {
                            current.state = AsrState::Loaded;
                            current.model_loaded = provider_status.model_loaded;
                            current.backend = provider_status.backend;
                            current.detail = provider_status.detail;
                            current.error = None;
                        });
                    }
                    Err(error) => {
                        emit_asr_error(&app, &error);
                        let provider_status = provider.get_status();
                        update_status(&status, &app, |current| {
                            current.state = if provider_status.model_loaded {
                                AsrState::Loaded
                            } else {
                                AsrState::Error
                            };
                            current.model_loaded = provider_status.model_loaded;
                            current.backend = provider_status.backend;
                            current.detail =
                                "Whisper is ready; the last segment failed.".to_string();
                            current.error = Some(error);
                        });
                    }
                }
                queued_segments.fetch_sub(1, Ordering::AcqRel);
            }
            WorkerMessage::Shutdown => break,
        }
    }

    if let Err(error) = provider.shutdown() {
        log::error!("Could not shut down the Whisper provider cleanly: {error}");
    }
}

fn update_download_progress(status: &Arc<Mutex<AsrStatus>>, app: &AppHandle, received: u64) {
    update_status(status, app, |current| {
        current.downloaded_bytes = received;
        current.total_bytes = Some(MODEL_SIZE_BYTES);
        current.detail = format!(
            "Downloading Whisper model: {:.1} of {:.1} GiB.",
            received as f64 / 1_073_741_824.0,
            MODEL_SIZE_BYTES as f64 / 1_073_741_824.0
        );
    });
}

fn download_model_file(
    destination: &Path,
    cancel: &AtomicBool,
    mut on_progress: impl FnMut(u64),
) -> Result<(), String> {
    if model_file_has_expected_size(destination) {
        return Ok(());
    }

    let temporary_path = append_suffix(destination, ".download");
    let backup_path = append_suffix(destination, ".backup");
    if temporary_path.exists() {
        fs::remove_file(&temporary_path)
            .map_err(|error| format!("Could not remove an incomplete model download: {error}"))?;
    }

    let result = (|| {
        let tls_config = ureq::tls::TlsConfig::builder()
            .unversioned_rustls_crypto_provider(model_download_tls_crypto_provider())
            .build();
        let agent = ureq::Agent::config_builder()
            .tls_config(tls_config)
            .build()
            .new_agent();
        let response = agent
            .get(MODEL_DOWNLOAD_URL)
            .call()
            .map_err(|error| format!("Could not connect to Hugging Face: {error}"))?;
        let mut reader = response.into_body().into_reader();
        let mut file = File::create(&temporary_path)
            .map_err(|error| format!("Could not create the temporary model file: {error}"))?;
        let mut hasher = Sha256::new();
        let mut buffer = vec![0_u8; DOWNLOAD_BUFFER_SIZE];
        let mut received = 0_u64;
        let mut last_update = Instant::now();

        loop {
            if cancel.load(Ordering::Acquire) {
                return Err(
                    "Download canceled because the application is shutting down.".to_string(),
                );
            }
            let count = reader
                .read(&mut buffer)
                .map_err(|error| format!("Could not read the model download: {error}"))?;
            if count == 0 {
                break;
            }
            file.write_all(&buffer[..count])
                .map_err(|error| format!("Could not write the model file: {error}"))?;
            hasher.update(&buffer[..count]);
            received = received.saturating_add(count as u64);
            if last_update.elapsed() >= Duration::from_millis(500) {
                on_progress(received);
                last_update = Instant::now();
            }
        }
        file.sync_all()
            .map_err(|error| format!("Could not flush the downloaded model: {error}"))?;

        let checksum = format!("{:x}", hasher.finalize());
        verify_model_integrity(received, &checksum, MODEL_SIZE_BYTES, MODEL_SHA256)?;
        if cancel.load(Ordering::Acquire) {
            return Err("Download canceled because the application is shutting down.".to_string());
        }

        install_verified_file(&temporary_path, destination, &backup_path)?;
        on_progress(MODEL_SIZE_BYTES);
        Ok(())
    })();

    if result.is_err() && temporary_path.exists() {
        if let Err(error) = fs::remove_file(&temporary_path) {
            log::warn!("Could not clean up an incomplete Whisper model file: {error}");
        }
    }
    result
}

fn verify_model_integrity(
    received_bytes: u64,
    checksum: &str,
    expected_bytes: u64,
    expected_checksum: &str,
) -> Result<(), String> {
    if received_bytes != expected_bytes {
        return Err(format!(
            "Downloaded model size mismatch: expected {expected_bytes} bytes, got {received_bytes}."
        ));
    }
    if checksum != expected_checksum {
        return Err(
            "Downloaded model checksum does not match the published Hugging Face file.".to_string(),
        );
    }
    Ok(())
}

fn install_verified_file(
    temporary: &Path,
    destination: &Path,
    backup: &Path,
) -> Result<(), String> {
    let had_previous = destination.exists();
    if had_previous {
        if backup.exists() {
            return Err(format!(
                "A previous model backup already exists at {}.",
                backup.display()
            ));
        }
        fs::rename(destination, backup)
            .map_err(|error| format!("Could not preserve the existing model file: {error}"))?;
    }

    if let Err(error) = fs::rename(temporary, destination) {
        if had_previous {
            if let Err(restore_error) = fs::rename(backup, destination) {
                return Err(format!(
                    "Could not install the verified model ({error}) or restore the previous file ({restore_error})."
                ));
            }
        }
        return Err(format!("Could not install the verified model: {error}"));
    }

    if had_previous {
        if let Err(error) = fs::remove_file(backup) {
            log::warn!("Could not remove the replaced model backup: {error}");
        }
    }
    Ok(())
}

fn append_suffix(path: &Path, suffix: &str) -> PathBuf {
    let mut name = OsString::from(path.file_name().unwrap_or_default());
    name.push(suffix);
    path.with_file_name(name)
}

fn update_status(
    status: &Arc<Mutex<AsrStatus>>,
    app: &AppHandle,
    update: impl FnOnce(&mut AsrStatus),
) {
    let snapshot = match status.lock() {
        Ok(mut current) => {
            update(&mut current);
            current.clone()
        }
        Err(error) => {
            log::error!("ASR status lock is unavailable: {error}");
            return;
        }
    };
    publish_status(app, &snapshot);
}

fn set_failure(status: &Arc<Mutex<AsrStatus>>, app: &AppHandle, message: String) {
    update_status(status, app, |current| {
        current.state = AsrState::Error;
        current.model_loaded = false;
        current.backend = None;
        current.detail = message.clone();
        current.error = Some(message.clone());
    });
    emit_asr_error(app, &message);
}

fn publish_status(app: &AppHandle, status: &AsrStatus) {
    if let Err(error) = app.emit("asr-status", status) {
        log::error!("Failed to emit ASR status: {error}");
    }
}

fn emit_transcript_update(app: &AppHandle, update: TranscriptUpdate) {
    if let Err(error) = app.emit("asr-transcript-update", update) {
        log::error!("Failed to emit a transcript update: {error}");
    }
}

fn emit_asr_error(app: &AppHandle, message: &str) {
    if let Err(error) = app.emit("asr-error", message.to_string()) {
        log::error!("Failed to emit an ASR error: {error}");
    }
}

#[cfg(test)]
mod tests {
    use super::verify_model_integrity;

    const ABC_SHA256: &str = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";

    #[test]
    fn model_integrity_verification_accepts_the_expected_size_and_digest() {
        assert!(verify_model_integrity(3, ABC_SHA256, 3, ABC_SHA256).is_ok());
    }

    #[test]
    fn model_integrity_verification_rejects_size_or_digest_mismatches() {
        assert!(verify_model_integrity(2, ABC_SHA256, 3, ABC_SHA256).is_err());
        assert!(verify_model_integrity(3, "invalid", 3, ABC_SHA256).is_err());
    }
}
