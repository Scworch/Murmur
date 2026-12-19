use super::{
    provider::{
        AsrBackend, AsrCapabilities, AsrProvider, AsrProviderKind, AsrState, AsrStatus,
        TranscriptUpdate,
    },
    qwen::{QwenProvider, qwen_model_is_downloaded, verify_qwen_model_integrity},
    whisper::WhisperProvider,
};
use crate::audio::AudioSegment;
use serde::Serialize;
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
const QWEN_MODEL_SIZE_BYTES: u64 = 4_698_521_512;
const MODEL_SHA256: &str = "1fc70f774d38eb169993ac391eea357ef47c88757ef72ee5943879b7e8e2bc69";
const MODEL_DOWNLOAD_URL: &str = "https://huggingface.co/ggerganov/whisper.cpp/resolve/5359861c739e955e79d9a303bcbc70fb988958b1/ggml-large-v3-turbo.bin";
const MAX_QUEUED_SEGMENTS: usize = 4;
const DOWNLOAD_BUFFER_SIZE: usize = 1024 * 1024;

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AsrStorageStatus {
    directory: String,
    free_bytes: u64,
}

enum WorkerMessage {
    SelectProvider(AsrProviderKind),
    SetModelDirectory(PathBuf),
    DownloadModel,
    CancelDownload,
    LoadModel(AsrBackend),
    UnloadModel,
    Transcribe(AudioSegment),
    Shutdown,
}

struct AsrServiceInner {
    sender: Sender<WorkerMessage>,
    app: AppHandle,
    model_directory: Mutex<PathBuf>,
    default_model_directory: PathBuf,
    qwen_runtime_path: PathBuf,
    selected_provider: Mutex<AsrProviderKind>,
    status: Arc<Mutex<AsrStatus>>,
    capabilities: Mutex<AsrCapabilities>,
    queued_segments: Arc<AtomicUsize>,
    downloading: Arc<AtomicBool>,
    cancel_download: Arc<AtomicBool>,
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
    pub fn new(
        app: AppHandle,
        model_directory: PathBuf,
        qwen_runtime_path: PathBuf,
    ) -> Result<Self, String> {
        fs::create_dir_all(&model_directory)
            .map_err(|error| format!("Could not create the local model directory: {error}"))?;
        let model_directory = model_directory
            .canonicalize()
            .map_err(|error| format!("Could not resolve the local model directory: {error}"))?;
        let whisper_directory = model_directory.join("whisper");
        fs::create_dir_all(&whisper_directory)
            .map_err(|error| format!("Could not create the Whisper model directory: {error}"))?;
        let model_path = whisper_directory.join(MODEL_FILENAME);
        ensure_model_path_within_root(&model_path, &model_directory)?;
        ensure_model_path_within_root(&model_directory.join("qwen3-asr-1.7b"), &model_directory)?;
        let model_downloaded = model_file_has_expected_size(&model_path);
        let status = Arc::new(Mutex::new(initial_status(
            AsrProviderKind::Whisper,
            &model_path,
            model_downloaded,
            MODEL_SIZE_BYTES,
        )));
        let capabilities =
            WhisperProvider::new(Arc::new(AtomicBool::new(false))).get_capabilities();
        let queued_segments = Arc::new(AtomicUsize::new(0));
        let shutdown = Arc::new(AtomicBool::new(false));
        let (sender, receiver) = mpsc::channel();

        let worker_app = app.clone();
        let worker_status = Arc::clone(&status);
        let worker_queue = Arc::clone(&queued_segments);
        let worker_shutdown = Arc::clone(&shutdown);
        let worker_model_directory = model_directory.clone();
        let worker_qwen_runtime_path = qwen_runtime_path.clone();
        let worker_downloading = Arc::new(AtomicBool::new(false));
        let cancel_download = Arc::new(AtomicBool::new(false));
        let worker_downloading_flag = Arc::clone(&worker_downloading);
        let worker_thread = thread::Builder::new()
            .name("murmur-asr-worker".to_string())
            .spawn(move || {
                run_worker(
                    worker_app,
                    receiver,
                    worker_status,
                    worker_queue,
                    worker_model_directory,
                    worker_qwen_runtime_path,
                    worker_downloading_flag,
                    worker_shutdown,
                )
            })
            .map_err(|error| format!("Could not start the ASR worker thread: {error}"))?;

        Ok(Self {
            inner: Arc::new(AsrServiceInner {
                sender,
                app,
                model_directory: Mutex::new(model_directory.clone()),
                default_model_directory: model_directory,
                qwen_runtime_path,
                selected_provider: Mutex::new(AsrProviderKind::Whisper),
                status,
                capabilities: Mutex::new(capabilities),
                queued_segments,
                downloading: worker_downloading,
                cancel_download,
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

    pub async fn wait_for_transcriptions(&self) -> Result<(), String> {
        let deadline = Instant::now() + Duration::from_secs(180);
        while self.inner.queued_segments.load(Ordering::Acquire) > 0 {
            if Instant::now() >= deadline {
                return Err("ASR did not finish queued transcription within 3 minutes.".to_string());
            }
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
        Ok(())
    }

    pub fn storage_status(&self) -> Result<AsrStorageStatus, String> {
        let directory = self
            .inner
            .model_directory
            .lock()
            .map_err(|_| "ASR model directory lock is unavailable.".to_string())?
            .clone();
        let free_bytes = fs2::available_space(&directory)
            .map_err(|error| format!("Could not check free model storage space: {error}"))?;
        Ok(AsrStorageStatus {
            directory: directory.display().to_string(),
            free_bytes,
        })
    }

    fn model_paths(&self) -> Result<(PathBuf, PathBuf), String> {
        let directory = self
            .inner
            .model_directory
            .lock()
            .map_err(|_| "ASR model directory lock is unavailable.".to_string())?
            .clone();
        Ok((
            directory.join("whisper").join(MODEL_FILENAME),
            directory.join("qwen3-asr-1.7b"),
        ))
    }

    pub fn set_model_directory(&self, directory: Option<PathBuf>) -> Result<AsrStatus, String> {
        if self.inner.downloading.load(Ordering::Acquire)
            || self.inner.queued_segments.load(Ordering::Acquire) > 0
        {
            return Err(
                "Wait for the current model operation to finish before changing model storage."
                    .to_string(),
            );
        }
        let mut status = self
            .inner
            .status
            .lock()
            .map_err(|_| "ASR status lock is unavailable.".to_string())?;
        if status.model_loaded
            || matches!(
                status.state,
                AsrState::Downloading | AsrState::Loading | AsrState::Transcribing
            )
        {
            return Err(
                "Unload the ASR model and wait for current operations before changing model storage."
                    .to_string(),
            );
        }

        let directory = directory.unwrap_or_else(|| self.inner.default_model_directory.clone());
        fs::create_dir_all(&directory)
            .map_err(|error| format!("Could not create the selected model directory: {error}"))?;
        let directory = directory
            .canonicalize()
            .map_err(|error| format!("Could not resolve the selected model directory: {error}"))?;
        fs::create_dir_all(directory.join("whisper"))
            .map_err(|error| format!("Could not create the Whisper model directory: {error}"))?;
        ensure_model_path_within_root(&directory.join("whisper").join(MODEL_FILENAME), &directory)?;
        ensure_model_path_within_root(&directory.join("qwen3-asr-1.7b"), &directory)?;
        *self
            .inner
            .model_directory
            .lock()
            .map_err(|_| "ASR model directory lock is unavailable.".to_string())? =
            directory.clone();
        self.inner
            .sender
            .send(WorkerMessage::SetModelDirectory(directory))
            .map_err(|error| {
                format!("Could not update the ASR worker's model directory: {error}")
            })?;

        let (whisper_path, qwen_path) = match self.model_paths() {
            Ok(paths) => paths,
            Err(error) => return Err(error),
        };
        let (path, downloaded, model_size) = match status.provider {
            AsrProviderKind::Whisper => (
                whisper_path.clone(),
                model_file_has_expected_size(&whisper_path),
                MODEL_SIZE_BYTES,
            ),
            AsrProviderKind::Qwen3 => (
                qwen_path.clone(),
                qwen_model_is_downloaded(&qwen_path),
                QWEN_MODEL_SIZE_BYTES,
            ),
        };
        status.model_path = path.display().to_string();
        status.model_downloaded = downloaded;
        status.downloaded_bytes = if downloaded { model_size } else { 0 };
        status.total_bytes = Some(model_size);
        status.detail = if downloaded {
            "Model storage updated; the selected model is available.".to_string()
        } else {
            "Model storage updated; download the selected model to continue.".to_string()
        };
        status.error = None;
        publish_status(&self.inner.app, &status);
        Ok(status.clone())
    }

    pub fn delete_model(&self) -> Result<AsrStatus, String> {
        if self.inner.downloading.load(Ordering::Acquire)
            || self.inner.queued_segments.load(Ordering::Acquire) > 0
        {
            return Err(
                "Wait for the current model operation to finish before deleting it.".to_string(),
            );
        }
        let mut status = self
            .inner
            .status
            .lock()
            .map_err(|_| "ASR status lock is unavailable.".to_string())?;
        if status.model_loaded
            || matches!(
                status.state,
                AsrState::Downloading | AsrState::Loading | AsrState::Transcribing
            )
        {
            return Err(
                "Unload the ASR model and wait for current operations before deleting it."
                    .to_string(),
            );
        }
        let (whisper_path, qwen_path) = self.model_paths()?;
        let (path, is_directory) = match status.provider {
            AsrProviderKind::Whisper => (whisper_path, false),
            AsrProviderKind::Qwen3 => (qwen_path, true),
        };
        let model_root = match self.inner.model_directory.lock() {
            Ok(directory) => directory.clone(),
            Err(_) => return Err("ASR model directory lock is unavailable.".to_string()),
        };
        ensure_model_path_within_root(&path, &model_root)?;
        let metadata = fs::symlink_metadata(&path)
            .map_err(|error| format!("Could not inspect the selected model files: {error}"))?;
        if metadata.file_type().is_symlink() {
            return Err("Murmur will not delete a model path that is a symbolic link.".to_string());
        }
        if is_directory {
            if !metadata.is_dir() {
                return Err("The Qwen model path is not a regular directory.".to_string());
            }
            if !path.join("config.json").is_file()
                || !path.join("model.safetensors.index.json").is_file()
            {
                return Err(
                    "Murmur will not delete a directory that is not a recognized Qwen model."
                        .to_string(),
                );
            }
            fs::remove_dir_all(&path)
                .map_err(|error| format!("Could not delete the Qwen model files: {error}"))?;
        } else {
            if !metadata.is_file() {
                return Err("The Whisper model path is not a regular file.".to_string());
            }
            fs::remove_file(&path)
                .map_err(|error| format!("Could not delete the Whisper model file: {error}"))?;
        }
        status.model_downloaded = false;
        status.downloaded_bytes = 0;
        status.detail = "The selected ASR model was deleted.".to_string();
        status.error = None;
        publish_status(&self.inner.app, &status);
        Ok(status.clone())
    }

    pub fn verify_installed_model(&self) -> Result<AsrStatus, String> {
        if self.inner.downloading.load(Ordering::Acquire)
            || self.inner.queued_segments.load(Ordering::Acquire) > 0
        {
            return Err(
                "Wait for the current model operation to finish before verifying it.".to_string(),
            );
        }
        let status = self
            .inner
            .status
            .lock()
            .map_err(|_| "ASR status lock is unavailable.".to_string())?;
        if !status.model_downloaded || status.model_loaded {
            return Err("Unload the model before verifying its files.".to_string());
        }
        if matches!(
            status.state,
            AsrState::Downloading | AsrState::Loading | AsrState::Transcribing
        ) {
            return Err(
                "Wait for the current ASR operation to finish before verifying the model."
                    .to_string(),
            );
        }
        let provider = status.provider;
        drop(status);

        let (whisper_path, qwen_path) = match self.model_paths() {
            Ok(paths) => paths,
            Err(error) => {
                self.inner.downloading.store(false, Ordering::Release);
                return Err(error);
            }
        };
        match provider {
            AsrProviderKind::Whisper => {
                let root = self
                    .inner
                    .model_directory
                    .lock()
                    .map_err(|_| "ASR model directory lock is unavailable.".to_string())?
                    .clone();
                ensure_model_path_within_root(&whisper_path, &root)?;
                verify_installed_file(
                    &whisper_path,
                    MODEL_SIZE_BYTES,
                    MODEL_SHA256,
                    "Whisper large-v3 Turbo",
                )?
            }
            AsrProviderKind::Qwen3 => {
                let root = self
                    .inner
                    .model_directory
                    .lock()
                    .map_err(|_| "ASR model directory lock is unavailable.".to_string())?
                    .clone();
                ensure_model_path_within_root(&qwen_path, &root)?;
                verify_qwen_model_integrity(&qwen_path)?
            }
        }
        update_status(&self.inner.status, &self.inner.app, |current| {
            current.detail = "Model files passed the SHA-256 integrity check.".to_string();
            current.error = None;
        });
        self.status()
    }

    pub fn capabilities(&self) -> AsrCapabilities {
        self.inner
            .capabilities
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone()
    }

    pub fn select_provider(&self, provider: AsrProviderKind) -> Result<AsrStatus, String> {
        let current_provider = *self
            .inner
            .selected_provider
            .lock()
            .map_err(|_| "ASR provider selection lock is unavailable.".to_string())?;
        if provider == current_provider {
            return self.status();
        }

        let mut status = self
            .inner
            .status
            .lock()
            .map_err(|_| "ASR status lock is unavailable.".to_string())?;
        if matches!(
            status.state,
            AsrState::Downloading | AsrState::Loading | AsrState::Transcribing
        ) || self.inner.queued_segments.load(Ordering::Acquire) > 0
        {
            return Err(
                "Wait for the current ASR operation to finish before switching providers."
                    .to_string(),
            );
        }

        let (whisper_path, qwen_path) = self.model_paths()?;
        let (model_path, downloaded, model_size) = match provider {
            AsrProviderKind::Whisper => (
                whisper_path.clone(),
                model_file_has_expected_size(&whisper_path),
                MODEL_SIZE_BYTES,
            ),
            AsrProviderKind::Qwen3 => (
                qwen_path.clone(),
                qwen_model_is_downloaded(&qwen_path),
                QWEN_MODEL_SIZE_BYTES,
            ),
        };
        *self
            .inner
            .selected_provider
            .lock()
            .map_err(|_| "ASR provider selection lock is unavailable.".to_string())? = provider;
        status.provider = provider;
        status.state = AsrState::Loading;
        status.model_path = model_path.display().to_string();
        status.model_downloaded = downloaded;
        status.model_loaded = false;
        status.backend = None;
        status.downloaded_bytes = if downloaded { model_size } else { 0 };
        status.total_bytes = Some(model_size);
        status.detail = "Switching ASR provider and releasing the previous model.".to_string();
        status.error = None;
        publish_status(&self.inner.app, &status);
        drop(status);

        let capabilities = match provider {
            AsrProviderKind::Whisper => {
                WhisperProvider::new(Arc::clone(&self.inner.shutdown)).get_capabilities()
            }
            AsrProviderKind::Qwen3 => QwenProvider::new(
                self.inner.qwen_runtime_path.clone(),
                Arc::clone(&self.inner.shutdown),
            )
            .get_capabilities(),
        };
        *self
            .inner
            .capabilities
            .lock()
            .map_err(|_| "ASR capabilities lock is unavailable.".to_string())? = capabilities;

        if let Err(error) = self
            .inner
            .sender
            .send(WorkerMessage::SelectProvider(provider))
        {
            let message = format!("Could not switch the ASR provider: {error}");
            set_failure(&self.inner.status, &self.inner.app, message.clone());
            return Err(message);
        }
        self.status()
    }

    pub fn load_model(&self, backend: AsrBackend) -> Result<AsrStatus, String> {
        {
            let mut status = self
                .inner
                .status
                .lock()
                .map_err(|_| "ASR status lock is unavailable.".to_string())?;
            if !status.model_downloaded {
                return Err(match status.provider {
                    AsrProviderKind::Whisper => {
                        "Download the Whisper model before loading it.".to_string()
                    }
                    AsrProviderKind::Qwen3 => {
                        "Download the Qwen3-ASR model before loading it.".to_string()
                    }
                });
            }
            if status.model_loaded {
                return Err("The selected ASR model is already loaded.".to_string());
            }
            if matches!(status.state, AsrState::Downloading | AsrState::Loading) {
                return Err("Wait for the current model operation to finish.".to_string());
            }
            status.state = AsrState::Loading;
            status.detail = match status.provider {
                AsrProviderKind::Whisper => {
                    "Loading Whisper large-v3 Turbo into memory.".to_string()
                }
                AsrProviderKind::Qwen3 => {
                    "Preparing the local Qwen runtime and loading Qwen3-ASR.".to_string()
                }
            };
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
                return Err("The selected ASR model is not loaded.".to_string());
            }
            if status.state == AsrState::Transcribing
                || self.inner.queued_segments.load(Ordering::Acquire) > 0
            {
                return Err(
                    "Wait for pending transcription to finish before unloading the model."
                        .to_string(),
                );
            }
            status.state = AsrState::Loading;
            status.detail = "Unloading the selected ASR model from memory.".to_string();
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
            return Err("An ASR model download is already in progress.".to_string());
        }
        self.inner.cancel_download.store(false, Ordering::Release);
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
                return Err("The selected ASR model is already downloaded.".to_string());
            }
            if status.model_loaded
                || matches!(status.state, AsrState::Loading | AsrState::Transcribing)
            {
                self.inner.downloading.store(false, Ordering::Release);
                return Err("Wait for the current ASR operation to finish.".to_string());
            }
            let (whisper_path, qwen_path) = self.model_paths()?;
            let (path, model_size, is_directory) = match status.provider {
                AsrProviderKind::Whisper => (whisper_path, MODEL_SIZE_BYTES, false),
                AsrProviderKind::Qwen3 => (qwen_path, QWEN_MODEL_SIZE_BYTES, true),
            };
            let model_root = match self.inner.model_directory.lock() {
                Ok(directory) => directory.clone(),
                Err(_) => {
                    self.inner.downloading.store(false, Ordering::Release);
                    return Err("ASR model directory lock is unavailable.".to_string());
                }
            };
            if let Err(error) =
                ensure_model_download_space(&path, &model_root, model_size, is_directory)
            {
                self.inner.downloading.store(false, Ordering::Release);
                return Err(error);
            }
            status.state = AsrState::Downloading;
            status.downloaded_bytes = 0;
            let (total_bytes, detail) = match status.provider {
                AsrProviderKind::Whisper => (
                    Some(MODEL_SIZE_BYTES),
                    "Downloading Whisper large-v3 Turbo from Hugging Face.".to_string(),
                ),
                AsrProviderKind::Qwen3 => (
                    None,
                    "Preparing the local Qwen runtime and downloading Qwen3-ASR from Hugging Face."
                        .to_string(),
                ),
            };
            status.total_bytes = total_bytes;
            status.detail = detail;
            status.error = None;
            publish_status(&self.inner.app, &status);
        }
        let selected_provider = status.provider;
        drop(status);

        if selected_provider == AsrProviderKind::Qwen3 {
            if let Err(error) = self.inner.sender.send(WorkerMessage::DownloadModel) {
                self.inner.downloading.store(false, Ordering::Release);
                let message = format!("Could not send the Qwen model download request: {error}");
                set_failure(&self.inner.status, &self.inner.app, message.clone());
                return Err(message);
            }
            return self.status();
        }

        let previous = match self.inner.download_thread.lock() {
            Ok(mut download_thread) => download_thread.take(),
            Err(_) => {
                self.inner.downloading.store(false, Ordering::Release);
                return Err("ASR download thread lock is unavailable.".to_string());
            }
        };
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
        let path = match self.model_paths() {
            Ok((whisper_path, _)) => whisper_path,
            Err(error) => {
                self.inner.downloading.store(false, Ordering::Release);
                return Err(error);
            }
        };
        let cancel = Arc::clone(&self.inner.cancel_download);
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
                            log::info!("Whisper model download was canceled.");
                            update_status(&status, &app, |current| {
                                current.state = AsrState::Idle;
                                current.detail = "Download canceled.".to_string();
                                current.error = None;
                                current.downloaded_bytes = 0;
                            });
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

    pub fn cancel_model_download(&self) -> Result<AsrStatus, String> {
        if !self.inner.downloading.load(Ordering::Acquire) {
            return self.status();
        }
        self.inner.cancel_download.store(true, Ordering::Release);
        if let Err(error) = self.inner.sender.send(WorkerMessage::CancelDownload) {
            let message = format!("Could not cancel the ASR model download: {error}");
            set_failure(&self.inner.status, &self.inner.app, message.clone());
            return Err(message);
        }
        update_status(&self.inner.status, &self.inner.app, |current| {
            current.state = AsrState::Idle;
            current.detail = "Model download canceled.".to_string();
            current.error = None;
        });
        self.inner.downloading.store(false, Ordering::Release);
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
            return Err("ASR queue is full; this audio segment was not transcribed.".to_string());
        }
        if let Err(error) = self.inner.sender.send(WorkerMessage::Transcribe(segment)) {
            self.inner.queued_segments.fetch_sub(1, Ordering::AcqRel);
            return Err(format!("Could not queue audio for ASR: {error}"));
        }
        drop(status);
        Ok(())
    }
}

fn initial_status(
    provider: AsrProviderKind,
    model_path: &Path,
    model_downloaded: bool,
    model_size: u64,
) -> AsrStatus {
    let detail = match (provider, model_downloaded) {
        (AsrProviderKind::Whisper, true) => {
            "Whisper model downloaded; load it to enable transcription."
        }
        (AsrProviderKind::Whisper, false) => "Whisper large-v3 Turbo is not downloaded.",
        (AsrProviderKind::Qwen3, true) => {
            "Qwen3-ASR model downloaded; load it to enable transcription."
        }
        (AsrProviderKind::Qwen3, false) => "Qwen3-ASR-1.7B is not downloaded.",
    };
    AsrStatus {
        provider,
        state: AsrState::Idle,
        model_path: model_path.display().to_string(),
        model_downloaded,
        model_loaded: false,
        backend: None,
        detail: detail.to_string(),
        downloaded_bytes: if model_downloaded { model_size } else { 0 },
        total_bytes: Some(model_size),
        error: None,
    }
}

fn model_file_has_expected_size(path: &Path) -> bool {
    fs::metadata(path)
        .map(|metadata| metadata.is_file() && metadata.len() == MODEL_SIZE_BYTES)
        .unwrap_or(false)
}

fn ensure_model_path_within_root(path: &Path, root: &Path) -> Result<(), String> {
    let root = root
        .canonicalize()
        .map_err(|error| format!("Could not resolve the model storage directory: {error}"))?;
    let parent = path
        .parent()
        .ok_or_else(|| "The selected model path has no parent directory.".to_string())?;
    let parent = parent
        .canonicalize()
        .map_err(|error| format!("Could not resolve the selected model directory: {error}"))?;
    if !parent.starts_with(&root) {
        return Err(
            "The selected model path resolves outside the model storage directory.".to_string(),
        );
    }
    match fs::symlink_metadata(path) {
        Ok(metadata) if metadata.file_type().is_symlink() => {
            return Err("Murmur will not access a model path that is a symbolic link.".to_string());
        }
        Ok(_) => {}
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(error) => {
            return Err(format!(
                "Could not inspect the selected model path: {error}"
            ));
        }
    }
    Ok(())
}

fn ensure_model_download_space(
    path: &Path,
    model_root: &Path,
    model_size: u64,
    is_directory: bool,
) -> Result<(), String> {
    let parent = path
        .parent()
        .ok_or_else(|| "The selected model path has no parent directory.".to_string())?;
    fs::create_dir_all(parent)
        .map_err(|error| format!("Could not prepare the model directory: {error}"))?;
    ensure_model_path_within_root(path, model_root)?;
    if path.exists()
        && if is_directory {
            !path.is_dir()
        } else {
            !path.is_file()
        }
    {
        return Err(if is_directory {
            "The selected model path is not a regular directory.".to_string()
        } else {
            "The selected model path is not a regular file.".to_string()
        });
    }
    let available = fs2::available_space(parent)
        .map_err(|error| format!("Could not check free model storage space: {error}"))?;
    let required = model_size.saturating_add(512 * 1024 * 1024);
    if available < required {
        return Err(format!(
            "Not enough free space for the model: need {:.1} GB including a safety margin; {:.1} GB is available.",
            required as f64 / 1_000_000_000.0,
            available as f64 / 1_000_000_000.0
        ));
    }
    Ok(())
}

fn verify_installed_file(
    path: &Path,
    expected_size: u64,
    expected_sha256: &str,
    label: &str,
) -> Result<(), String> {
    let mut file = File::open(path)
        .map_err(|error| format!("Could not open the {label} model file: {error}"))?;
    let mut hasher = Sha256::new();
    let mut buffer = vec![0_u8; DOWNLOAD_BUFFER_SIZE];
    let mut received = 0_u64;
    loop {
        let count = file
            .read(&mut buffer)
            .map_err(|error| format!("Could not verify the {label} model file: {error}"))?;
        if count == 0 {
            break;
        }
        received = received.saturating_add(count as u64);
        hasher.update(&buffer[..count]);
    }
    let actual_sha256 = format!("{:x}", hasher.finalize());
    verify_model_integrity(received, &actual_sha256, expected_size, expected_sha256)
        .map_err(|error| format!("{label} model integrity check failed: {error}"))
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
    model_directory: PathBuf,
    qwen_runtime_path: PathBuf,
    downloading: Arc<AtomicBool>,
    shutdown: Arc<AtomicBool>,
) {
    let mut model_path = model_directory.join("whisper").join(MODEL_FILENAME);
    let mut qwen_model_path = model_directory.join("qwen3-asr-1.7b");
    let mut active_kind = AsrProviderKind::Whisper;
    let mut active_model_path = model_path.clone();
    let mut provider: Box<dyn AsrProvider> = Box::new(WhisperProvider::new(Arc::clone(&shutdown)));
    if let Err(error) = provider.initialize() {
        set_failure(
            &status,
            &app,
            format!("ASR provider initialization failed: {error}"),
        );
    }

    loop {
        let message = match receiver.recv_timeout(Duration::from_millis(250)) {
            Ok(message) => message,
            Err(mpsc::RecvTimeoutError::Disconnected) => break,
            Err(mpsc::RecvTimeoutError::Timeout) => {
                if let Err(error) = provider.check_health() {
                    update_status(&status, &app, |current| {
                        current.state = AsrState::Error;
                        current.model_loaded = false;
                        current.backend = None;
                        current.detail = error.clone();
                        current.error = Some(error.clone());
                    });
                    emit_asr_error(&app, &error);
                }
                continue;
            }
        };
        if shutdown.load(Ordering::Acquire) && !matches!(&message, WorkerMessage::Shutdown) {
            if matches!(&message, WorkerMessage::Transcribe(_)) {
                queued_segments.fetch_sub(1, Ordering::AcqRel);
            }
            if matches!(&message, WorkerMessage::DownloadModel) {
                downloading.store(false, Ordering::Release);
            }
            continue;
        }
        match message {
            WorkerMessage::SelectProvider(kind) => {
                if provider.get_status().model_loaded
                    && let Err(error) = provider.unload_model()
                {
                    log::warn!("Could not unload the previous ASR provider cleanly: {error}");
                }
                if let Err(error) = provider.shutdown() {
                    log::warn!("Could not shut down the previous ASR provider cleanly: {error}");
                }
                active_kind = kind;
                let (next_provider, next_model_path, model_downloaded, model_size) = match kind {
                    AsrProviderKind::Whisper => (
                        Box::new(WhisperProvider::new(Arc::clone(&shutdown)))
                            as Box<dyn AsrProvider>,
                        model_path.clone(),
                        model_file_has_expected_size(&model_path),
                        MODEL_SIZE_BYTES,
                    ),
                    AsrProviderKind::Qwen3 => {
                        let mut qwen_provider =
                            QwenProvider::new(qwen_runtime_path.clone(), Arc::clone(&shutdown));
                        let progress_status = Arc::clone(&status);
                        let progress_app = app.clone();
                        qwen_provider.set_progress_callback(Arc::new(move |detail| {
                            update_status(&progress_status, &progress_app, |current| {
                                current.detail = detail;
                                current.error = None;
                            });
                        }));
                        (
                            Box::new(qwen_provider) as Box<dyn AsrProvider>,
                            qwen_model_path.clone(),
                            qwen_model_is_downloaded(&qwen_model_path),
                            QWEN_MODEL_SIZE_BYTES,
                        )
                    }
                };
                provider = next_provider;
                active_model_path = next_model_path;
                if let Err(error) = provider.initialize() {
                    set_failure(&status, &app, error);
                    continue;
                }
                let initial =
                    initial_status(kind, &active_model_path, model_downloaded, model_size);
                update_status(&status, &app, |current| *current = initial);
            }
            WorkerMessage::SetModelDirectory(directory) => {
                model_path = directory.join("whisper").join(MODEL_FILENAME);
                qwen_model_path = directory.join("qwen3-asr-1.7b");
                active_model_path = match active_kind {
                    AsrProviderKind::Whisper => model_path.clone(),
                    AsrProviderKind::Qwen3 => qwen_model_path.clone(),
                };
            }
            WorkerMessage::DownloadModel => {
                if active_kind != AsrProviderKind::Qwen3 {
                    downloading.store(false, Ordering::Release);
                    set_failure(
                        &status,
                        &app,
                        "Qwen download was requested while another provider was selected."
                            .to_string(),
                    );
                    continue;
                }
                let progress_stop = Arc::new(AtomicBool::new(false));
                let monitor_stop = Arc::clone(&progress_stop);
                let monitor_status = Arc::clone(&status);
                let monitor_app = app.clone();
                let monitor_path = active_model_path.clone();
                let progress_monitor = thread::Builder::new()
                    .name("murmur-qwen-download-progress".to_string())
                    .spawn(move || {
                        while !monitor_stop.load(Ordering::Acquire) {
                            match qwen_model_bytes(&monitor_path) {
                                Ok(received) if received > 0 => {
                                    update_status(&monitor_status, &monitor_app, |current| {
                                        current.downloaded_bytes =
                                            received.min(QWEN_MODEL_SIZE_BYTES);
                                        current.total_bytes = Some(QWEN_MODEL_SIZE_BYTES);
                                        current.detail = format!(
                                            "Downloading Qwen3-ASR model: {:.1} of {:.1} GB.",
                                            current.downloaded_bytes as f64 / 1_000_000_000.0,
                                            QWEN_MODEL_SIZE_BYTES as f64 / 1_000_000_000.0
                                        );
                                    });
                                }
                                Ok(_) => {}
                                Err(error) => {
                                    log::debug!(
                                        "Could not read Qwen model download progress: {error}"
                                    );
                                }
                            }
                            thread::sleep(Duration::from_millis(400));
                        }
                    });
                let result = match progress_monitor {
                    Ok(progress_monitor) => {
                        let result = provider.download_model(&active_model_path);
                        progress_stop.store(true, Ordering::Release);
                        if progress_monitor.join().is_err() {
                            log::error!("The Qwen model progress monitor stopped unexpectedly.");
                        }
                        result
                    }
                    Err(error) => {
                        progress_stop.store(true, Ordering::Release);
                        Err(format!(
                            "Could not monitor the Qwen model download: {error}"
                        ))
                    }
                };
                downloading.store(false, Ordering::Release);
                match result {
                    Ok(()) => update_status(&status, &app, |current| {
                        current.state = AsrState::Idle;
                        current.model_downloaded = qwen_model_is_downloaded(&active_model_path);
                        current.downloaded_bytes = if current.model_downloaded {
                            QWEN_MODEL_SIZE_BYTES
                        } else {
                            0
                        };
                        current.total_bytes = Some(QWEN_MODEL_SIZE_BYTES);
                        current.detail = provider.get_status().detail;
                        current.error = None;
                    }),
                    Err(error) => {
                        set_failure(&status, &app, format!("Qwen download failed: {error}"));
                    }
                }
            }
            WorkerMessage::CancelDownload => {
                if let Err(error) = provider.shutdown() {
                    log::warn!("Could not stop the ASR provider while canceling download: {error}");
                }
                downloading.store(false, Ordering::Release);
                update_status(&status, &app, |current| {
                    current.state = AsrState::Idle;
                    current.model_loaded = false;
                    current.backend = None;
                    current.detail = "Model download canceled.".to_string();
                    current.error = None;
                });
            }
            WorkerMessage::LoadModel(backend) => {
                match provider.load_model(&active_model_path, backend) {
                    Ok(actual_backend) => update_status(&status, &app, |current| {
                        current.state = AsrState::Loaded;
                        current.model_loaded = true;
                        current.backend = Some(actual_backend);
                        current.detail = provider.get_status().detail;
                        current.error = None;
                    }),
                    Err(error) => set_failure(&status, &app, error),
                }
            }
            WorkerMessage::UnloadModel => match provider.unload_model() {
                Ok(()) => update_status(&status, &app, |current| {
                    current.state = AsrState::Idle;
                    current.model_loaded = false;
                    current.backend = None;
                    current.detail = provider.get_status().detail;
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
                    emit_asr_error(&app, "ASR model is not loaded; audio segment skipped.");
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
                                "ASR provider is ready; the last segment failed.".to_string();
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
        log::error!("Could not shut down the ASR provider cleanly: {error}");
    }
}

fn update_download_progress(status: &Arc<Mutex<AsrStatus>>, app: &AppHandle, received: u64) {
    update_status(status, app, |current| {
        current.downloaded_bytes = received;
        current.total_bytes = Some(MODEL_SIZE_BYTES);
        current.detail = format!(
            "Downloading Whisper model: {:.1} of {:.1} GB.",
            received as f64 / 1_000_000_000.0,
            MODEL_SIZE_BYTES as f64 / 1_000_000_000.0
        );
    });
}

fn qwen_model_bytes(directory: &Path) -> Result<u64, String> {
    let entries = match fs::read_dir(directory) {
        Ok(entries) => entries,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(0),
        Err(error) => return Err(format!("Could not scan the Qwen model directory: {error}")),
    };
    let mut total = 0_u64;
    for entry in entries {
        let entry = entry.map_err(|error| format!("Could not read a Qwen model file: {error}"))?;
        let file_type = entry
            .file_type()
            .map_err(|error| format!("Could not inspect a Qwen model file: {error}"))?;
        if file_type.is_dir() {
            total = total.saturating_add(qwen_model_bytes(&entry.path())?);
        } else if file_type.is_file() && is_qwen_weight_file(&entry.path()) {
            let size = entry
                .metadata()
                .map_err(|error| format!("Could not read Qwen model file size: {error}"))?
                .len();
            total = total.saturating_add(size);
        }
    }
    Ok(total)
}

fn is_qwen_weight_file(path: &Path) -> bool {
    let filename = path
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or_default();
    path.extension()
        .and_then(|extension| extension.to_str())
        .is_some_and(|extension| extension.eq_ignore_ascii_case("safetensors"))
        || (filename.contains(".safetensors") && filename.ends_with(".incomplete"))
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
    use super::{ensure_model_path_within_root, qwen_model_bytes, verify_model_integrity};

    const ABC_SHA256: &str = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";

    #[test]
    fn qwen_download_progress_counts_completed_and_partial_weight_files() {
        let directory = std::env::temp_dir().join(format!(
            "murmur-qwen-progress-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let download_cache = directory
            .join(".cache")
            .join("huggingface")
            .join("download");
        std::fs::create_dir_all(&download_cache).unwrap();
        std::fs::File::create(directory.join("model.safetensors"))
            .unwrap()
            .set_len(11)
            .unwrap();
        std::fs::File::create(download_cache.join("model-00002.safetensors.incomplete"))
            .unwrap()
            .set_len(7)
            .unwrap();
        std::fs::File::create(directory.join("config.json"))
            .unwrap()
            .set_len(13)
            .unwrap();

        assert_eq!(qwen_model_bytes(&directory).unwrap(), 18);

        std::fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn model_integrity_verification_accepts_the_expected_size_and_digest() {
        assert!(verify_model_integrity(3, ABC_SHA256, 3, ABC_SHA256).is_ok());
    }

    #[test]
    fn model_integrity_verification_rejects_size_or_digest_mismatches() {
        assert!(verify_model_integrity(2, ABC_SHA256, 3, ABC_SHA256).is_err());
        assert!(verify_model_integrity(3, "invalid", 3, ABC_SHA256).is_err());
    }

    #[test]
    fn model_paths_cannot_escape_the_selected_storage_root() {
        let directory = std::env::temp_dir().join(format!(
            "murmur-model-storage-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let root = directory.join("models");
        let outside = directory.join("outside");
        std::fs::create_dir_all(&root).unwrap();
        std::fs::create_dir_all(&outside).unwrap();

        assert!(ensure_model_path_within_root(&root.join("model.bin"), &root).is_ok());
        assert!(ensure_model_path_within_root(&outside.join("model.bin"), &root).is_err());

        std::fs::remove_dir_all(directory).unwrap();
    }
}
