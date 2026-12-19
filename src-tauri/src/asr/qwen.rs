use super::provider::{AsrBackend, AsrCapabilities, AsrProvider, ProviderStatus, TranscriptUpdate};
use crate::audio::AudioSegment;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    env, fs,
    io::{BufRead, BufReader, Read, Write},
    path::{Path, PathBuf},
    process::{Child, ChildStdin, Command, Output, Stdio},
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
        mpsc::{self, Receiver, RecvTimeoutError},
    },
    thread::{self, JoinHandle},
    time::Duration,
};

const MODEL_REPO: &str = "Qwen/Qwen3-ASR-1.7B";
const MODEL_REVISION: &str = "7278e1e70fe206f11671096ffdd38061171dd6e5";
const MODEL_SIZE_BYTES: u64 = 4_698_521_512;
const MODEL_WEIGHT_HASHES: [(&str, &str); 2] = [
    (
        "model-00001-of-00002.safetensors",
        "a4cd1f1a04d90b757dc7f7dd26254e69a013b19e80efe590a83c6a3bde8608d6",
    ),
    (
        "model-00002-of-00002.safetensors",
        "6e0b9d9e09e2e0238e7ef3cc8a484ab387e91b90f1900bedf88bc92d7929ccfc",
    ),
];
#[cfg(windows)]
const PYTHON_INSTALL_ARCHIVE_URL: &str = "https://github.com/astral-sh/python-build-standalone/releases/download/20261215/cpython-3.12.16%2B20261215-x86_64-pc-windows-msvc-install_only_stripped.tar.gz";
#[cfg(windows)]
const PYTHON_INSTALL_ARCHIVE_SHA256: &str =
    "51ce1061f62891598a63d3adefd55d4e6381ac82f2d2dbc7fe352511789831da";
#[cfg(target_os = "linux")]
const PYTHON_INSTALL_ARCHIVE_URL: &str = "https://github.com/astral-sh/python-build-standalone/releases/download/20261215/cpython-3.12.16%2B20261215-x86_64-unknown-linux-gnu-install_only_stripped.tar.gz";
#[cfg(target_os = "linux")]
const PYTHON_INSTALL_ARCHIVE_SHA256: &str =
    "482ab7e324d42b0701f9ae88a8a86e9591b84a9a89d69e91d760796474609aad";
#[cfg(not(any(windows, target_os = "linux")))]
const PYTHON_INSTALL_ARCHIVE_URL: &str = "";
#[cfg(not(any(windows, target_os = "linux")))]
const PYTHON_INSTALL_ARCHIVE_SHA256: &str = "";
const PYTHON_INSTALL_BODY_TIMEOUT: Duration = Duration::from_secs(10 * 60);
const QWEN_PACKAGE: &str = "qwen-asr==0.0.6";
const CUDA_TORCH_INDEX: &str = "https://download.pytorch.org/whl/cu128";
const CPU_TORCH_INDEX: &str = "https://download.pytorch.org/whl/cpu";

type QwenProgressCallback = Arc<dyn Fn(String) + Send + Sync>;

pub struct QwenProvider {
    runtime_directory: PathBuf,
    shutdown_requested: Arc<AtomicBool>,
    progress_callback: Option<QwenProgressCallback>,
    worker: Option<QwenWorker>,
    backend: Option<AsrBackend>,
    detail: String,
}

impl QwenProvider {
    pub fn new(runtime_directory: PathBuf, shutdown_requested: Arc<AtomicBool>) -> Self {
        Self {
            runtime_directory,
            shutdown_requested,
            progress_callback: None,
            worker: None,
            backend: None,
            detail: "Qwen3-ASR runtime is not installed.".to_string(),
        }
    }

    pub(super) fn set_progress_callback(&mut self, callback: QwenProgressCallback) {
        self.progress_callback = Some(callback);
    }

    fn report_progress(&self, detail: impl Into<String>) {
        if let Some(callback) = &self.progress_callback {
            callback(detail.into());
        }
    }

    fn python_path(&self) -> PathBuf {
        virtualenv_python_path(&self.runtime_directory.join("venv"))
    }

    fn ensure_worker(&mut self) -> Result<&mut QwenWorker, String> {
        if self.worker.is_none() {
            self.prepare_runtime()?;
            let worker_script = self.runtime_directory.join("qwen_worker.py");
            fs::write(&worker_script, include_str!("qwen_worker.py"))
                .map_err(|error| format!("Could not write the Qwen worker script: {error}"))?;

            let python = self.python_path();
            let mut command = Command::new(&python);
            command
                .arg("-u")
                .arg(&worker_script)
                .current_dir(&self.runtime_directory)
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .stderr(Stdio::piped())
                .env("PYTHONUTF8", "1")
                .env("HF_HUB_DISABLE_TELEMETRY", "1")
                .env("TRANSFORMERS_VERBOSITY", "error")
                .env("TOKENIZERS_PARALLELISM", "false");
            #[cfg(windows)]
            {
                use std::os::windows::process::CommandExt;
                command.creation_flags(0x08000000);
            }
            let child = command.spawn().map_err(|error| {
                format!(
                    "Could not start the Qwen Python worker with {}: {error}",
                    python.display()
                )
            })?;
            self.worker = Some(QwenWorker::new(child)?);
            self.detail = "Qwen Python worker is ready.".to_string();
        }
        let worker = self
            .worker
            .as_mut()
            .ok_or_else(|| "Qwen Python worker failed to start.".to_string())?;
        worker.check_health()?;
        Ok(worker)
    }

    fn prepare_runtime(&mut self) -> Result<(), String> {
        self.report_progress("Preparing the local Qwen Python runtime.");
        fs::create_dir_all(&self.runtime_directory)
            .map_err(|error| format!("Could not create the Qwen runtime directory: {error}"))?;

        let python = self.python_path();
        if !python.is_file() {
            self.report_progress("Downloading the managed Python 3.12 runtime.");
            let source_python =
                find_python_interpreter(&self.runtime_directory, self.progress_callback.as_ref())?;
            self.report_progress("Creating the isolated Qwen Python environment.");
            let mut command = Command::new(&source_python);
            command
                .args(["-m", "venv"])
                .arg(self.runtime_directory.join("venv"));
            let output = run_process(&mut command, &self.shutdown_requested)?;
            ensure_command_success(output, "create the Qwen Python environment")?;
        }

        let mut check_command = Command::new(&python);
        self.report_progress("Checking installed Qwen runtime packages.");
        let require_cuda = cuda_driver_available();
        check_command.args([
            "-c",
            "import importlib.util,sys; q=importlib.util.find_spec('qwen_asr') is not None; t=importlib.util.find_spec('torch') is not None; cuda=t and __import__('torch').version.cuda is not None; print(int(q and t and (sys.argv[1] != '1' or cuda)))",
            if require_cuda { "1" } else { "0" },
        ]);
        let installed = run_process(&mut check_command, &self.shutdown_requested)?;
        if installed.status.success() && String::from_utf8_lossy(&installed.stdout).trim() == "1" {
            return Ok(());
        }

        self.detail =
            "Installing the local Qwen Python runtime; this may take several minutes.".to_string();
        self.report_progress("Installing Qwen ASR Python packages.");
        log::info!(
            "Installing the official qwen-asr runtime into the managed virtual environment."
        );
        let mut package_command = Command::new(&python);
        package_command.args(["-m", "pip", "install", QWEN_PACKAGE]);
        let progress_callback = self.progress_callback.clone();
        let package_output =
            run_process_with_progress(&mut package_command, &self.shutdown_requested, |elapsed| {
                emit_progress(
                    progress_callback.as_ref(),
                    format!(
                        "Installing Qwen ASR Python packages; elapsed {}.",
                        format_elapsed(elapsed)
                    ),
                );
            })?;
        ensure_command_success(package_output, "install qwen-asr")?;

        let torch_index = if cuda_driver_available() {
            CUDA_TORCH_INDEX
        } else {
            CPU_TORCH_INDEX
        };
        self.report_progress(if torch_index == CUDA_TORCH_INDEX {
            "Installing the CUDA-enabled PyTorch runtime."
        } else {
            "Installing the CPU PyTorch runtime."
        });
        let mut torch_command = Command::new(&python);
        torch_command.args(["-m", "pip", "install"]);
        if torch_index == CUDA_TORCH_INDEX {
            torch_command.args(["--upgrade", "--force-reinstall"]);
        }
        torch_command.args(["torch", "--index-url", torch_index]);
        let progress_callback = self.progress_callback.clone();
        let torch_output =
            run_process_with_progress(&mut torch_command, &self.shutdown_requested, |elapsed| {
                emit_progress(
                    progress_callback.as_ref(),
                    format!("Installing PyTorch; elapsed {}.", format_elapsed(elapsed)),
                );
            })?;
        if !torch_output.status.success() && torch_index == CUDA_TORCH_INDEX {
            log::warn!(
                "CUDA PyTorch installation failed; trying the supported CPU runtime. {}",
                command_error(&torch_output)
            );
            self.report_progress("CUDA PyTorch installation failed; installing CPU PyTorch.");
            let mut cpu_command = Command::new(&python);
            cpu_command.args([
                "-m",
                "pip",
                "install",
                "torch",
                "--index-url",
                CPU_TORCH_INDEX,
            ]);
            let progress_callback = self.progress_callback.clone();
            let cpu_output =
                run_process_with_progress(&mut cpu_command, &self.shutdown_requested, |elapsed| {
                    emit_progress(
                        progress_callback.as_ref(),
                        format!(
                            "Installing CPU PyTorch; elapsed {}.",
                            format_elapsed(elapsed)
                        ),
                    );
                })?;
            ensure_command_success(cpu_output, "install the CPU PyTorch runtime")?;
        } else {
            ensure_command_success(torch_output, "install the PyTorch runtime")?;
        }
        self.detail = "Qwen Python runtime installed.".to_string();
        Ok(())
    }
}

impl AsrProvider for QwenProvider {
    fn initialize(&mut self) -> Result<(), String> {
        self.detail = if self.python_path().is_file() {
            "Qwen Python runtime is available; model operations start on request.".to_string()
        } else {
            "Qwen Python runtime will be installed when the model is downloaded or loaded."
                .to_string()
        };
        Ok(())
    }

    fn download_model(&mut self, model_path: &Path) -> Result<(), String> {
        self.detail = "Preparing the local Qwen runtime and downloading the model.".to_string();
        self.report_progress("Connecting to Hugging Face and downloading Qwen3-ASR weights.");
        let request = json!({
            "command": "download_model",
            "repo_id": MODEL_REPO,
            "revision": MODEL_REVISION,
            "model_path": model_path.to_string_lossy(),
        });
        let shutdown = Arc::clone(&self.shutdown_requested);
        self.ensure_worker()?.request(request, None, &shutdown)?;
        verify_qwen_model_integrity(model_path)?;
        self.detail = "Qwen3-ASR model downloaded and ready to load.".to_string();
        Ok(())
    }

    fn load_model(&mut self, model_path: &Path, backend: AsrBackend) -> Result<AsrBackend, String> {
        if self.backend.is_some() {
            return Err("Unload the current Qwen model before loading another.".to_string());
        }
        if !qwen_model_is_downloaded(model_path) {
            return Err(format!(
                "Qwen3-ASR model files are missing from {}. Download the model first.",
                model_path.display()
            ));
        }
        self.report_progress("Loading the Qwen3-ASR model; elapsed 0s.");
        let shutdown = Arc::clone(&self.shutdown_requested);
        let progress_callback = self.progress_callback.clone();
        let mut last_report = Duration::ZERO;
        let result = self.ensure_worker()?.request_with_progress(
            json!({
                "command": "load_model",
                "model_path": model_path.to_string_lossy(),
                "backend": match backend {
                    AsrBackend::Auto => "auto",
                    AsrBackend::Cuda => "cuda",
                    AsrBackend::Cpu => "cpu",
                },
            }),
            None,
            &shutdown,
            |elapsed| {
                if elapsed.saturating_sub(last_report) >= Duration::from_secs(1) {
                    emit_progress(
                        progress_callback.as_ref(),
                        format!(
                            "Loading the Qwen3-ASR model; elapsed {}.",
                            format_elapsed(elapsed)
                        ),
                    );
                    last_report = elapsed;
                }
            },
        )?;
        let actual_backend = parse_backend(
            result
                .get("backend")
                .and_then(Value::as_str)
                .ok_or_else(|| {
                    "Qwen worker did not report the active compute backend.".to_string()
                })?,
        )?;
        self.backend = Some(actual_backend);
        self.detail = result
            .get("detail")
            .and_then(Value::as_str)
            .unwrap_or("Qwen3-ASR model loaded.")
            .to_string();
        Ok(actual_backend)
    }

    fn unload_model(&mut self) -> Result<(), String> {
        if self.backend.is_none() {
            return Err("The Qwen model is not loaded.".to_string());
        }
        let shutdown = Arc::clone(&self.shutdown_requested);
        self.ensure_worker()?
            .request(json!({ "command": "unload_model" }), None, &shutdown)?;
        self.backend = None;
        self.detail = "Qwen3-ASR model unloaded.".to_string();
        Ok(())
    }

    fn transcribe(
        &mut self,
        segment: &AudioSegment,
        _on_partial: Arc<dyn Fn(TranscriptUpdate) + Send + Sync>,
    ) -> Result<TranscriptUpdate, String> {
        if self.backend.is_none() {
            return Err("Qwen model is not loaded.".to_string());
        }
        if segment.pcm_16khz.is_empty() {
            return Err("The audio segment contains no PCM samples.".to_string());
        }
        let pcm = segment
            .pcm_16khz
            .iter()
            .flat_map(|sample| sample.to_le_bytes())
            .collect::<Vec<_>>();
        let shutdown = Arc::clone(&self.shutdown_requested);
        let result = self.ensure_worker()?.request(
            json!({
                "command": "transcribe",
                "sample_count": segment.pcm_16khz.len(),
                "payload_bytes": pcm.len(),
            }),
            Some(&pcm),
            &shutdown,
        )?;
        let text = result
            .get("text")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .trim()
            .to_string();
        let language = result
            .get("language")
            .and_then(Value::as_str)
            .map(normalize_language);
        Ok(TranscriptUpdate {
            segment_id: segment.id,
            start_ms: segment.start_ms,
            end_ms: segment.end_ms,
            text,
            language,
            is_final: true,
        })
    }

    fn get_status(&self) -> ProviderStatus {
        ProviderStatus {
            model_loaded: self.backend.is_some(),
            backend: self.backend,
            detail: self.detail.clone(),
        }
    }

    fn get_capabilities(&self) -> AsrCapabilities {
        let cuda_available = cuda_driver_available();
        AsrCapabilities {
            model_name: "Qwen3-ASR-1.7B".to_string(),
            model_size_bytes: MODEL_SIZE_BYTES,
            supported_languages: [
                "Arabic",
                "Chinese",
                "Czech",
                "Danish",
                "Dutch",
                "English",
                "Filipino",
                "Finnish",
                "French",
                "German",
                "Greek",
                "Hindi",
                "Hungarian",
                "Indonesian",
                "Italian",
                "Japanese",
                "Korean",
                "Malay",
                "Macedonian",
                "Persian",
                "Polish",
                "Portuguese",
                "Romanian",
                "Russian",
                "Spanish",
                "Swedish",
                "Thai",
                "Turkish",
                "Vietnamese",
                "Cantonese",
            ]
            .into_iter()
            .map(str::to_string)
            .collect(),
            automatic_language_detection: true,
            cuda_compiled: true,
            cuda_driver_available: cuda_available,
            cuda_runtime_available: cuda_available && self.python_path().is_file(),
        }
    }

    fn shutdown(&mut self) -> Result<(), String> {
        if let Some(mut worker) = self.worker.take() {
            if self.shutdown_requested.load(Ordering::Acquire) {
                worker.stop();
                self.backend = None;
                return Ok(());
            }
            let shutdown_result = worker.request(
                json!({ "command": "shutdown" }),
                None,
                &self.shutdown_requested,
            );
            worker.stop();
            self.backend = None;
            return shutdown_result.map(|_| ());
        }
        self.backend = None;
        Ok(())
    }

    fn check_health(&mut self) -> Result<(), String> {
        let Some(worker) = self.worker.as_mut() else {
            return Ok(());
        };
        if let Err(error) = worker.check_health() {
            self.worker = None;
            self.backend = None;
            self.detail = format!("Qwen worker exited unexpectedly: {error}");
            return Err(self.detail.clone());
        }
        Ok(())
    }
}

struct QwenWorker {
    child: Child,
    stdin: ChildStdin,
    responses: Receiver<Result<Value, String>>,
    reader_threads: Vec<JoinHandle<()>>,
    next_id: u64,
}

impl QwenWorker {
    fn new(mut child: Child) -> Result<Self, String> {
        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| "Could not open the Qwen worker input pipe.".to_string())?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| "Could not open the Qwen worker output pipe.".to_string())?;
        let stderr = child
            .stderr
            .take()
            .ok_or_else(|| "Could not open the Qwen worker error pipe.".to_string())?;
        let (sender, responses) = mpsc::channel();
        let stdout_thread = thread::Builder::new()
            .name("murmur-qwen-stdout".to_string())
            .spawn(move || {
                let reader = BufReader::new(stdout);
                for line in reader.lines() {
                    let response = line
                        .map_err(|error| {
                            format!("Could not read the Qwen worker response: {error}")
                        })
                        .and_then(|line| {
                            serde_json::from_str::<Value>(&line)
                                .map_err(|error| format!("Qwen worker sent invalid JSON: {error}"))
                        });
                    if sender.send(response).is_err() {
                        break;
                    }
                }
            })
            .map_err(|error| format!("Could not start the Qwen response reader: {error}"))?;
        let stderr_thread = thread::Builder::new()
            .name("murmur-qwen-stderr".to_string())
            .spawn(move || {
                let reader = BufReader::new(stderr);
                for line in reader.lines() {
                    match line {
                        Ok(line) => log::debug!("Qwen worker: {line}"),
                        Err(error) => {
                            log::warn!("Could not read Qwen worker diagnostics: {error}");
                            break;
                        }
                    }
                }
            })
            .map_err(|error| format!("Could not start the Qwen diagnostic reader: {error}"))?;
        Ok(Self {
            child,
            stdin,
            responses,
            reader_threads: vec![stdout_thread, stderr_thread],
            next_id: 0,
        })
    }

    fn request(
        &mut self,
        request: Value,
        payload: Option<&[u8]>,
        shutdown: &AtomicBool,
    ) -> Result<Value, String> {
        self.request_with_progress(request, payload, shutdown, |_| {})
    }

    fn request_with_progress(
        &mut self,
        mut request: Value,
        payload: Option<&[u8]>,
        shutdown: &AtomicBool,
        mut on_wait: impl FnMut(Duration),
    ) -> Result<Value, String> {
        self.check_health()?;
        let started_at = std::time::Instant::now();
        self.next_id = self.next_id.wrapping_add(1);
        let request_id = self.next_id;
        request["id"] = json!(request_id);
        if let Some(payload) = payload {
            request["payload_bytes"] = json!(payload.len());
        }
        serde_json::to_writer(&mut self.stdin, &request)
            .map_err(|error| format!("Could not encode the Qwen worker request: {error}"))?;
        self.stdin
            .write_all(b"\n")
            .map_err(|error| format!("Could not write the Qwen worker request: {error}"))?;
        if let Some(payload) = payload {
            self.stdin
                .write_all(payload)
                .map_err(|error| format!("Could not send PCM audio to Qwen: {error}"))?;
        }
        self.stdin
            .flush()
            .map_err(|error| format!("Could not flush the Qwen worker request: {error}"))?;

        loop {
            if shutdown.load(Ordering::Acquire) {
                return Err(
                    "Qwen worker request was canceled during application shutdown.".to_string(),
                );
            }
            match self.responses.recv_timeout(Duration::from_millis(250)) {
                Ok(Ok(response)) => {
                    let response_id = response
                        .get("id")
                        .and_then(Value::as_u64)
                        .ok_or_else(|| "Qwen worker response has no request ID.".to_string())?;
                    if response_id != request_id {
                        return Err(
                            "Qwen worker response ID did not match the request.".to_string()
                        );
                    }
                    if response.get("ok").and_then(Value::as_bool) != Some(true) {
                        return Err(response
                            .get("error")
                            .and_then(Value::as_str)
                            .unwrap_or("Qwen worker returned an unspecified error.")
                            .to_string());
                    }
                    return Ok(response.get("result").cloned().unwrap_or(Value::Null));
                }
                Ok(Err(error)) => return Err(error),
                Err(RecvTimeoutError::Disconnected) => {
                    return Err("Qwen worker closed its output pipe.".to_string());
                }
                Err(RecvTimeoutError::Timeout) => {
                    on_wait(started_at.elapsed());
                    if let Some(status) = self.child.try_wait().map_err(|error| {
                        format!("Could not check the Qwen worker process: {error}")
                    })? {
                        return Err(format!("Qwen worker exited with status {status}."));
                    }
                }
            }
        }
    }

    fn check_health(&mut self) -> Result<(), String> {
        match self
            .child
            .try_wait()
            .map_err(|error| format!("Could not check the Qwen worker process: {error}"))?
        {
            Some(status) => Err(format!("worker process exited with status {status}")),
            None => Ok(()),
        }
    }

    fn stop(&mut self) {
        let is_running = self.child.try_wait().ok().flatten().is_none();
        if is_running {
            if let Err(error) = self.child.kill() {
                log::warn!("Could not stop the Qwen worker process: {error}");
            }
            if let Err(error) = self.child.wait() {
                log::warn!("Could not wait for the Qwen worker process to exit: {error}");
            }
        }
        for handle in self.reader_threads.drain(..) {
            if handle.join().is_err() {
                log::warn!("A Qwen worker pipe reader stopped unexpectedly.");
            }
        }
    }
}

impl Drop for QwenWorker {
    fn drop(&mut self) {
        self.stop();
    }
}

fn find_python_interpreter(
    runtime_directory: &Path,
    progress_callback: Option<&QwenProgressCallback>,
) -> Result<PathBuf, String> {
    if let Some(path) = env::var_os("MURMUR_QWEN_PYTHON") {
        let path = PathBuf::from(path);
        if verify_python(&path) {
            return Ok(path);
        }
        return Err(format!(
            "MURMUR_QWEN_PYTHON does not point to a supported Python executable: {}",
            path.display()
        ));
    }

    let managed_python = managed_python_path(runtime_directory);
    if verify_python(&managed_python) {
        return Ok(managed_python);
    }
    install_managed_python(runtime_directory, progress_callback)?;
    if verify_python(&managed_python) {
        return Ok(managed_python);
    }
    Err("The managed Python runtime was installed but could not be started.".to_string())
}

fn managed_python_path(runtime_directory: &Path) -> PathBuf {
    #[cfg(windows)]
    {
        runtime_directory.join("python").join("python.exe")
    }
    #[cfg(target_os = "linux")]
    {
        runtime_directory
            .join("python")
            .join("bin")
            .join("python3.12")
    }
    #[cfg(not(any(windows, target_os = "linux")))]
    {
        runtime_directory.join("python").join("python")
    }
}

fn virtualenv_python_path(virtualenv_directory: &Path) -> PathBuf {
    #[cfg(windows)]
    {
        virtualenv_directory.join("Scripts").join("python.exe")
    }
    #[cfg(target_os = "linux")]
    {
        virtualenv_directory.join("bin").join("python")
    }
    #[cfg(not(any(windows, target_os = "linux")))]
    {
        virtualenv_directory.join("bin").join("python")
    }
}

fn install_managed_python(
    runtime_directory: &Path,
    progress_callback: Option<&QwenProgressCallback>,
) -> Result<(), String> {
    if PYTHON_INSTALL_ARCHIVE_URL.is_empty() {
        return Err(
            "The managed Qwen Python runtime is supported on Windows and Linux only.".to_string(),
        );
    }
    fs::create_dir_all(runtime_directory)
        .map_err(|error| format!("Could not create the Qwen runtime directory: {error}"))?;
    let staging_directory = runtime_directory.join(format!(
        "python-install-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos()
    ));
    fs::create_dir(&staging_directory)
        .map_err(|error| format!("Could not prepare the managed Python runtime: {error}"))?;
    let archive_path = staging_directory.join("python-runtime.tar.gz.download");

    let install_result = (|| {
        download_python_runtime(&archive_path, |received, total| {
            let detail = match total {
                Some(total) if total > 0 => format!(
                    "Downloading Python runtime: {:.1} of {:.1} MB.",
                    received as f64 / 1_000_000.0,
                    total as f64 / 1_000_000.0
                ),
                _ => format!(
                    "Downloading Python runtime: {:.1} MB received.",
                    received as f64 / 1_000_000.0
                ),
            };
            emit_progress(progress_callback, detail);
        })?;
        let archive = fs::File::open(&archive_path).map_err(|error| {
            format!("Could not open the managed Python runtime archive: {error}")
        })?;
        let mut archive = tar::Archive::new(flate2::read::GzDecoder::new(archive));
        archive
            .unpack(&staging_directory)
            .map_err(|error| format!("Could not extract the managed Python runtime: {error}"))?;

        let staged_python = managed_python_path(&staging_directory);
        if !verify_python(&staged_python) {
            return Err(
                "The Python runtime archive did not contain a working Python 3.12 interpreter."
                    .to_string(),
            );
        }

        let runtime_directory_path = runtime_directory.join("python");
        if runtime_directory_path.exists() {
            let metadata = fs::symlink_metadata(&runtime_directory_path).map_err(|error| {
                format!("Could not inspect the existing managed Python runtime: {error}")
            })?;
            if metadata.file_type().is_symlink() || !metadata.is_dir() {
                return Err(
                    "The managed Python runtime path is not a regular directory.".to_string(),
                );
            }
            fs::remove_dir_all(&runtime_directory_path).map_err(|error| {
                format!("Could not replace the incomplete managed Python runtime: {error}")
            })?;
        }
        fs::rename(staging_directory.join("python"), &runtime_directory_path)
            .map_err(|error| format!("Could not install the managed Python runtime: {error}"))?;
        Ok(())
    })();

    if staging_directory.exists() {
        if let Err(error) = fs::remove_dir_all(&staging_directory) {
            log::warn!("Could not clean the temporary Python runtime directory: {error}");
        }
    }
    install_result
}

fn download_python_runtime(
    destination: &Path,
    mut on_progress: impl FnMut(u64, Option<u64>),
) -> Result<(), String> {
    let tls_config = ureq::tls::TlsConfig::builder()
        .unversioned_rustls_crypto_provider(Arc::new(rustls::crypto::ring::default_provider()))
        .build();
    let agent = ureq::Agent::config_builder()
        .tls_config(tls_config)
        .timeout_connect(Some(Duration::from_secs(10)))
        .timeout_recv_response(Some(Duration::from_secs(30)))
        .timeout_recv_body(Some(PYTHON_INSTALL_BODY_TIMEOUT))
        .build()
        .new_agent();
    let response = agent
        .get(PYTHON_INSTALL_ARCHIVE_URL)
        .call()
        .map_err(|error| format!("Could not download the managed Python runtime: {error}"))?;
    let total_bytes = response
        .headers()
        .get("content-length")
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.parse::<u64>().ok());
    let mut reader = response.into_body().into_reader();
    let mut file = fs::File::create(destination)
        .map_err(|error| format!("Could not create the Python runtime archive: {error}"))?;
    let mut hasher = Sha256::new();
    let mut buffer = vec![0_u8; 1024 * 1024];
    let mut received = 0_u64;
    let mut last_update = std::time::Instant::now();
    loop {
        let count = reader
            .read(&mut buffer)
            .map_err(|error| format!("Could not read the Python runtime archive: {error}"))?;
        if count == 0 {
            break;
        }
        file.write_all(&buffer[..count])
            .map_err(|error| format!("Could not save the Python runtime archive: {error}"))?;
        hasher.update(&buffer[..count]);
        received = received.saturating_add(count as u64);
        if last_update.elapsed() >= Duration::from_secs(2) {
            on_progress(received, total_bytes);
            last_update = std::time::Instant::now();
        }
    }
    on_progress(received, total_bytes);
    file.sync_all()
        .map_err(|error| format!("Could not flush the Python runtime archive: {error}"))?;
    let actual_hash = format!("{:x}", hasher.finalize());
    if !actual_hash.eq_ignore_ascii_case(PYTHON_INSTALL_ARCHIVE_SHA256) {
        return Err(
            "The downloaded Python runtime failed its SHA-256 integrity check.".to_string(),
        );
    }
    Ok(())
}

fn verify_python(path: &Path) -> bool {
    if !path.is_file() {
        return false;
    }
    Command::new(path)
        .args([
            "-c",
            "import sys; raise SystemExit(0 if (3, 9) <= sys.version_info[:2] < (3, 14) else 1)",
        ])
        .status()
        .map(|status| status.success())
        .unwrap_or(false)
}

fn ensure_command_success(output: std::process::Output, action: &str) -> Result<(), String> {
    if output.status.success() {
        return Ok(());
    }
    Err(format!("Could not {action}: {}", command_error(&output)))
}

fn run_process(command: &mut Command, shutdown: &AtomicBool) -> Result<Output, String> {
    run_process_with_progress(command, shutdown, |_| {})
}

fn run_process_with_progress(
    command: &mut Command,
    shutdown: &AtomicBool,
    mut on_progress: impl FnMut(Duration),
) -> Result<Output, String> {
    if shutdown.load(Ordering::Acquire) {
        return Err("Qwen runtime setup was canceled during application shutdown.".to_string());
    }
    command.stdout(Stdio::piped()).stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    let mut child = command
        .spawn()
        .map_err(|error| format!("Could not start the Qwen runtime setup process: {error}"))?;
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| "Could not read Qwen runtime setup output.".to_string())?;
    let stderr = child
        .stderr
        .take()
        .ok_or_else(|| "Could not read Qwen runtime setup errors.".to_string())?;
    let stdout_reader = thread::spawn(move || {
        let mut bytes = Vec::new();
        let result = BufReader::new(stdout).read_to_end(&mut bytes);
        (bytes, result)
    });
    let stderr_reader = thread::spawn(move || {
        let mut bytes = Vec::new();
        let result = BufReader::new(stderr).read_to_end(&mut bytes);
        (bytes, result)
    });

    let started_at = std::time::Instant::now();
    let mut last_progress = started_at;
    let status = loop {
        if shutdown.load(Ordering::Acquire) {
            let _ = child.kill();
            let _ = child.wait();
            return Err("Qwen runtime setup was canceled during application shutdown.".to_string());
        }
        if last_progress.elapsed() >= Duration::from_secs(1) {
            on_progress(started_at.elapsed());
            last_progress = std::time::Instant::now();
        }
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) => thread::sleep(Duration::from_millis(250)),
            Err(error) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(format!("Could not monitor the Qwen setup process: {error}"));
            }
        }
    };
    let (stdout, stdout_result) = stdout_reader
        .join()
        .map_err(|_| "Qwen runtime stdout reader stopped unexpectedly.".to_string())?;
    stdout_result.map_err(|error| format!("Could not read Qwen setup output: {error}"))?;
    let (stderr, stderr_result) = stderr_reader
        .join()
        .map_err(|_| "Qwen runtime stderr reader stopped unexpectedly.".to_string())?;
    stderr_result.map_err(|error| format!("Could not read Qwen setup errors: {error}"))?;
    Ok(Output {
        status,
        stdout,
        stderr,
    })
}

fn emit_progress(progress_callback: Option<&QwenProgressCallback>, detail: String) {
    if let Some(callback) = progress_callback {
        callback(detail);
    } else {
        log::info!("{detail}");
    }
}

fn format_elapsed(elapsed: Duration) -> String {
    let seconds = elapsed.as_secs();
    if seconds >= 60 {
        format!("{}m {}s", seconds / 60, seconds % 60)
    } else {
        format!("{seconds}s")
    }
}

fn command_error(output: &std::process::Output) -> String {
    let stderr = String::from_utf8_lossy(&output.stderr);
    let stdout = String::from_utf8_lossy(&output.stdout);
    let detail = stderr.trim().lines().rev().take(8).collect::<Vec<_>>();
    if !detail.is_empty() {
        detail.into_iter().rev().collect::<Vec<_>>().join("\n")
    } else {
        let detail = stdout.trim().lines().rev().take(8).collect::<Vec<_>>();
        if detail.is_empty() {
            format!("process exited with {}", output.status)
        } else {
            detail.into_iter().rev().collect::<Vec<_>>().join("\n")
        }
    }
}

fn cuda_driver_available() -> bool {
    #[cfg(windows)]
    {
        Path::new(r"C:\Windows\System32\nvcuda.dll").is_file()
    }
    #[cfg(target_os = "linux")]
    {
        Command::new("nvidia-smi")
            .args(["--query-gpu=name", "--format=csv,noheader"])
            .output()
            .is_ok_and(|output| output.status.success() && !output.stdout.is_empty())
    }
    #[cfg(not(any(windows, target_os = "linux")))]
    {
        false
    }
}

pub fn qwen_model_is_downloaded(path: &Path) -> bool {
    path.join("config.json").is_file()
        && path.join("model.safetensors.index.json").is_file()
        && model_weight_sizes_match(path, 4_220_320_824, 478_200_688)
}

pub fn verify_qwen_model_integrity(path: &Path) -> Result<(), String> {
    if !qwen_model_is_downloaded(path) {
        return Err("The Qwen3-ASR model is incomplete or has an invalid file size.".to_string());
    }
    for (filename, expected_hash) in MODEL_WEIGHT_HASHES {
        let model_file = path.join(filename);
        let mut file = fs::File::open(&model_file)
            .map_err(|error| format!("Could not open Qwen model file {filename}: {error}"))?;
        let mut hasher = Sha256::new();
        let mut buffer = vec![0_u8; 1024 * 1024];
        loop {
            let count = file
                .read(&mut buffer)
                .map_err(|error| format!("Could not verify Qwen model file {filename}: {error}"))?;
            if count == 0 {
                break;
            }
            hasher.update(&buffer[..count]);
        }
        if !format!("{:x}", hasher.finalize()).eq_ignore_ascii_case(expected_hash) {
            return Err(format!(
                "Qwen model file {filename} failed its SHA-256 integrity check."
            ));
        }
    }
    Ok(())
}

fn model_weight_sizes_match(path: &Path, first_size: u64, second_size: u64) -> bool {
    fs::metadata(path.join("model-00001-of-00002.safetensors"))
        .map(|metadata| metadata.len() == first_size)
        .unwrap_or(false)
        && fs::metadata(path.join("model-00002-of-00002.safetensors"))
            .map(|metadata| metadata.len() == second_size)
            .unwrap_or(false)
}

fn parse_backend(backend: &str) -> Result<AsrBackend, String> {
    match backend {
        "cuda" => Ok(AsrBackend::Cuda),
        "cpu" => Ok(AsrBackend::Cpu),
        _ => Err(format!(
            "Qwen worker reported an unknown backend: {backend}"
        )),
    }
}

fn normalize_language(language: &str) -> String {
    language
        .split(',')
        .map(
            |language| match language.trim().to_ascii_lowercase().as_str() {
                "english" | "en" => "en",
                "russian" | "ru" => "ru",
                _ => language.trim(),
            },
        )
        .collect::<Vec<_>>()
        .join(",")
}

#[cfg(test)]
mod tests {
    use super::{
        model_weight_sizes_match, normalize_language, parse_backend, qwen_model_is_downloaded,
    };
    use crate::asr::provider::AsrBackend;
    use std::{fs, path::PathBuf, time::SystemTime};

    #[test]
    fn language_names_are_normalized_without_discarding_mixed_language_results() {
        assert_eq!(normalize_language("Russian,English"), "ru,en");
        assert_eq!(normalize_language("English"), "en");
    }

    #[test]
    fn backend_response_is_validated() {
        assert_eq!(parse_backend("cuda").unwrap(), AsrBackend::Cuda);
        assert_eq!(parse_backend("cpu").unwrap(), AsrBackend::Cpu);
        assert!(parse_backend("vllm").is_err());
    }

    #[test]
    fn model_is_available_only_when_all_required_weight_files_exist() {
        let path = PathBuf::from(std::env::temp_dir()).join(format!(
            "murmur-qwen-test-{}",
            SystemTime::now()
                .duration_since(SystemTime::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&path).unwrap();
        for file in ["config.json", "model.safetensors.index.json"] {
            fs::write(path.join(file), b"").unwrap();
        }
        fs::write(path.join("model-00001-of-00002.safetensors"), b"123").unwrap();
        fs::write(path.join("model-00002-of-00002.safetensors"), b"12").unwrap();
        assert!(model_weight_sizes_match(&path, 3, 2));
        assert!(!qwen_model_is_downloaded(&path));
        fs::remove_file(path.join("model-00002-of-00002.safetensors")).unwrap();
        assert!(!qwen_model_is_downloaded(&path));
        fs::remove_dir_all(path).unwrap();
    }
}
