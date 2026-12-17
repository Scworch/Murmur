use super::provider::{AsrBackend, AsrCapabilities, AsrProvider, ProviderStatus, TranscriptUpdate};
use crate::audio::AudioSegment;
use std::{
    env,
    path::{Path, PathBuf},
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
};
use whisper_rs::{
    FullParams, SamplingStrategy, SegmentCallbackData, WhisperContext, WhisperContextParameters,
    get_lang_str,
};

const MODEL_NAME: &str = "Whisper large-v3 Turbo";
const MODEL_SIZE_BYTES: u64 = 1_624_555_275;

pub struct WhisperProvider {
    context: Option<WhisperContext>,
    backend: Option<AsrBackend>,
    detail: String,
    shutdown: Arc<AtomicBool>,
}

impl WhisperProvider {
    pub fn new(shutdown: Arc<AtomicBool>) -> Self {
        Self {
            context: None,
            backend: None,
            detail: "Whisper runtime initialized.".to_string(),
            shutdown,
        }
    }

    fn load_context(model_path: &Path, use_gpu: bool) -> Result<WhisperContext, String> {
        let mut parameters = WhisperContextParameters::default();
        parameters.use_gpu(use_gpu);
        WhisperContext::new_with_params(model_path, parameters)
            .map_err(|error| format!("Could not load Whisper model: {error}"))
    }

    fn cuda_compiled() -> bool {
        cfg!(windows)
    }

    fn cuda_driver_available() -> bool {
        #[cfg(windows)]
        {
            Path::new(r"C:\Windows\System32\nvcuda.dll").is_file()
        }
        #[cfg(not(windows))]
        {
            false
        }
    }

    fn cuda_runtime_available() -> bool {
        #[cfg(windows)]
        {
            let mut search_paths =
                env::split_paths(&env::var_os("PATH").unwrap_or_default()).collect::<Vec<_>>();
            if let Ok(executable) = env::current_exe()
                && let Some(directory) = executable.parent()
            {
                search_paths.push(PathBuf::from(directory));
            }
            search_paths.iter().any(|directory| {
                directory.join("cublas64_13.dll").is_file()
                    && directory.join("cublasLt64_13.dll").is_file()
            })
        }
        #[cfg(not(windows))]
        {
            false
        }
    }

    fn load_cpu(&mut self, model_path: &Path, detail: String) -> Result<AsrBackend, String> {
        self.context = Some(Self::load_context(model_path, false)?);
        self.backend = Some(AsrBackend::Cpu);
        self.detail = detail;
        Ok(AsrBackend::Cpu)
    }
}

impl AsrProvider for WhisperProvider {
    fn initialize(&mut self) -> Result<(), String> {
        self.detail = "Whisper runtime initialized.".to_string();
        Ok(())
    }

    fn load_model(&mut self, model_path: &Path, backend: AsrBackend) -> Result<AsrBackend, String> {
        if self.context.is_some() {
            return Err("Unload the current Whisper model before loading another.".to_string());
        }
        if !model_path.is_file() {
            return Err(format!(
                "Whisper model file was not found: {}",
                model_path.display()
            ));
        }

        match backend {
            AsrBackend::Cpu => self.load_cpu(model_path, "Whisper loaded on CPU.".to_string()),
            AsrBackend::Cuda => {
                if !Self::cuda_compiled() {
                    return Err("This build does not include the CUDA backend.".to_string());
                }
                if !Self::cuda_driver_available() {
                    return Err(
                        "The NVIDIA CUDA driver is not available on this system.".to_string()
                    );
                }
                if !Self::cuda_runtime_available() {
                    return Err(
                        "The CUDA cuBLAS runtime is not available on this system.".to_string()
                    );
                }
                self.context = Some(Self::load_context(model_path, true)?);
                self.backend = Some(AsrBackend::Cuda);
                self.detail = "Whisper loaded on CUDA.".to_string();
                Ok(AsrBackend::Cuda)
            }
            AsrBackend::Auto => {
                if Self::cuda_compiled()
                    && Self::cuda_driver_available()
                    && Self::cuda_runtime_available()
                {
                    match Self::load_context(model_path, true) {
                        Ok(context) => {
                            self.context = Some(context);
                            self.backend = Some(AsrBackend::Cuda);
                            self.detail = "Whisper loaded on CUDA.".to_string();
                            Ok(AsrBackend::Cuda)
                        }
                        Err(cuda_error) => self.load_cpu(
                            model_path,
                            format!("CUDA initialization failed; using CPU fallback. {cuda_error}"),
                        ),
                    }
                } else {
                    self.load_cpu(
                        model_path,
                        "CUDA driver or cuBLAS runtime is unavailable; Whisper loaded on CPU."
                            .to_string(),
                    )
                }
            }
        }
    }

    fn unload_model(&mut self) -> Result<(), String> {
        self.context = None;
        self.backend = None;
        self.detail = "Whisper model unloaded.".to_string();
        Ok(())
    }

    fn transcribe(
        &mut self,
        segment: &AudioSegment,
        on_partial: Arc<dyn Fn(TranscriptUpdate) + Send + Sync>,
    ) -> Result<TranscriptUpdate, String> {
        let context = self
            .context
            .as_ref()
            .ok_or_else(|| "Whisper model is not loaded.".to_string())?;
        if segment.pcm_16khz.is_empty() {
            return Err("The audio segment contains no PCM samples.".to_string());
        }

        let audio: Vec<f32> = segment
            .pcm_16khz
            .iter()
            .map(|sample| *sample as f32 / 32768.0)
            .collect();
        let mut state = context
            .create_state()
            .map_err(|error| format!("Could not create Whisper state: {error}"))?;
        let thread_count = std::thread::available_parallelism()
            .map(|count| count.get())
            .unwrap_or(4)
            .clamp(1, 8) as i32;
        let shutdown = Arc::clone(&self.shutdown);
        let segment_id = segment.id;
        let start_ms = segment.start_ms;
        let end_ms = segment.end_ms;
        let mut partial_text = String::new();
        let mut parameters = FullParams::new(SamplingStrategy::Greedy { best_of: 1 });
        parameters.set_n_threads(thread_count);
        parameters.set_language(None);
        parameters.set_detect_language(true);
        parameters.set_no_context(true);
        parameters.set_print_progress(false);
        parameters.set_print_realtime(false);
        parameters.set_print_timestamps(false);
        let segment_callback: Box<dyn FnMut(SegmentCallbackData)> =
            Box::new(move |update: SegmentCallbackData| {
                partial_text.push_str(&update.text);
                let text = partial_text.trim().to_string();
                if !text.is_empty() {
                    on_partial(TranscriptUpdate {
                        segment_id,
                        start_ms: start_ms
                            .saturating_add(update.start_timestamp.max(0) as u64 * 10),
                        end_ms: start_ms
                            .saturating_add(update.end_timestamp.max(0) as u64 * 10)
                            .min(end_ms),
                        text,
                        language: None,
                        is_final: false,
                    });
                }
            });
        parameters
            .set_segment_callback_safe::<_, Box<dyn FnMut(SegmentCallbackData)>>(segment_callback);
        let abort_callback: Box<dyn FnMut() -> bool> =
            Box::new(move || shutdown.load(Ordering::Acquire));
        parameters.set_abort_callback_safe::<_, Box<dyn FnMut() -> bool>>(abort_callback);
        state
            .full(parameters, &audio)
            .map_err(|error| format!("Whisper transcription failed: {error}"))?;

        let mut text = String::new();
        for index in 0..state.full_n_segments() {
            let segment_text = state
                .get_segment(index)
                .ok_or_else(|| "Whisper returned an invalid segment index.".to_string())?
                .to_str()
                .map_err(|error| format!("Could not read Whisper result text: {error}"))?
                .to_string();
            text.push_str(&segment_text);
        }
        let language = get_lang_str(state.full_lang_id_from_state()).map(str::to_string);
        Ok(TranscriptUpdate {
            segment_id: segment.id,
            start_ms: segment.start_ms,
            end_ms: segment.end_ms,
            text: text.trim().to_string(),
            language,
            is_final: true,
        })
    }

    fn get_status(&self) -> ProviderStatus {
        ProviderStatus {
            model_loaded: self.context.is_some(),
            backend: self.backend,
            detail: self.detail.clone(),
        }
    }

    fn get_capabilities(&self) -> AsrCapabilities {
        AsrCapabilities {
            model_name: MODEL_NAME.to_string(),
            model_size_bytes: MODEL_SIZE_BYTES,
            supported_languages: vec!["ru".to_string(), "en".to_string()],
            automatic_language_detection: true,
            cuda_compiled: Self::cuda_compiled(),
            cuda_driver_available: Self::cuda_driver_available(),
            cuda_runtime_available: Self::cuda_runtime_available(),
        }
    }

    fn shutdown(&mut self) -> Result<(), String> {
        self.unload_model()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[ignore = "Requires MURMUR_WHISPER_MODEL and a CUDA runtime."]
    fn explicit_cuda_backend_loads_the_local_model() {
        let model_path = env::var_os("MURMUR_WHISPER_MODEL")
            .map(PathBuf::from)
            .expect("MURMUR_WHISPER_MODEL must point to a local Whisper model");
        let mut provider = WhisperProvider::new(Arc::new(AtomicBool::new(false)));
        provider.initialize().unwrap();
        assert_eq!(
            provider.load_model(&model_path, AsrBackend::Cuda).unwrap(),
            AsrBackend::Cuda
        );
        provider.shutdown().unwrap();
    }
}
