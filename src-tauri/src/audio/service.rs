use super::{
    AudioDevice, AudioSettings, AudioStatus, emit_error, emit_meter, emit_segment, emit_status,
    shared_status,
};
use crate::asr::AsrService;
use crate::audio::{devices, processing::AudioProcessor};
#[cfg(windows)]
use cpal::BufferSize;
use cpal::{
    Device, DeviceId, SampleFormat, SizedSample, StreamConfig,
    traits::{DeviceTrait, HostTrait, StreamTrait},
};
use crossbeam_queue::ArrayQueue;
use std::{
    str::FromStr,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicU64, Ordering},
        mpsc::{self, SyncSender, TryRecvError},
    },
    thread::{self, JoinHandle},
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter};

const DEFAULT_DEVICE_ID: &str = "default";
const INPUT_QUEUE_SECONDS: usize = 2;
const MONITOR_INTERVAL: Duration = Duration::from_millis(100);

pub struct AudioService {
    session: Mutex<Option<CaptureSession>>,
    status: Arc<Mutex<AudioStatus>>,
    asr: AsrService,
}

impl AudioService {
    pub fn new(asr: AsrService) -> Self {
        Self {
            session: Mutex::new(None),
            status: shared_status(),
            asr,
        }
    }

    pub fn list_devices(&self) -> Result<Vec<AudioDevice>, String> {
        devices::list_audio_devices()
    }

    pub fn status(&self) -> Result<AudioStatus, String> {
        self.status
            .lock()
            .map(|status| status.clone())
            .map_err(|_| "Audio status lock is unavailable.".to_string())
    }

    pub fn start(&self, app: AppHandle, settings: AudioSettings) -> Result<AudioStatus, String> {
        settings.validate()?;
        let mut session = self
            .session
            .lock()
            .map_err(|_| "Audio capture lock is unavailable.".to_string())?;
        if let Some(existing) = session.as_ref() {
            if existing.active.load(Ordering::Acquire) {
                return Err("Audio capture is already running.".to_string());
            }
        }
        if let Some(previous) = session.take() {
            previous.shutdown();
        }

        let stop = Arc::new(AtomicBool::new(false));
        let active = Arc::new(AtomicBool::new(false));
        let status = Arc::clone(&self.status);
        let supervisor_stop = Arc::clone(&stop);
        let supervisor_active = Arc::clone(&active);
        let supervisor_app = app.clone();
        let supervisor_asr = self.asr.clone();
        let (startup_tx, startup_rx) = mpsc::sync_channel(1);
        let thread = thread::Builder::new()
            .name("murmur-audio-capture".to_string())
            .spawn(move || {
                capture_supervisor(
                    supervisor_app,
                    settings,
                    supervisor_stop,
                    supervisor_active,
                    status,
                    supervisor_asr,
                    startup_tx,
                )
            })
            .map_err(|error| format!("Could not start audio capture thread: {error}"))?;

        match startup_rx.recv_timeout(Duration::from_secs(10)) {
            Ok(Ok(())) => {
                *session = Some(CaptureSession {
                    app,
                    stop,
                    active,
                    thread: Some(thread),
                });
                self.status()
            }
            Ok(Err(error)) => {
                let _ = thread.join();
                Err(error)
            }
            Err(error) => {
                stop.store(true, Ordering::Release);
                let _ = thread.join();
                Err(format!("Audio capture did not start in time: {error}"))
            }
        }
    }

    pub fn stop(&self) -> Result<AudioStatus, String> {
        let mut session = self
            .session
            .lock()
            .map_err(|_| "Audio capture lock is unavailable.".to_string())?;
        if let Some(capture) = session.take() {
            let app = capture.app.clone();
            capture.shutdown();
            let status = AudioStatus::default();
            update_status(&self.status, &status)?;
            emit_status(&app, &status);
        }
        self.status()
    }
}

impl Drop for AudioService {
    fn drop(&mut self) {
        if let Ok(session) = self.session.get_mut() {
            if let Some(capture) = session.take() {
                capture.shutdown();
            }
        }
    }
}

struct CaptureSession {
    app: AppHandle,
    stop: Arc<AtomicBool>,
    active: Arc<AtomicBool>,
    thread: Option<JoinHandle<()>>,
}

impl CaptureSession {
    fn shutdown(mut self) {
        self.stop.store(true, Ordering::Release);
        if let Some(thread) = self.thread.take() {
            if thread.join().is_err() {
                emit_error(&self.app, "Audio capture worker stopped unexpectedly.");
            }
        }
        self.active.store(false, Ordering::Release);
    }
}

fn capture_supervisor(
    app: AppHandle,
    settings: AudioSettings,
    stop: Arc<AtomicBool>,
    active: Arc<AtomicBool>,
    status: Arc<Mutex<AudioStatus>>,
    asr: AsrService,
    startup: SyncSender<Result<(), String>>,
) {
    let result = open_capture(&app, &settings);
    let (device, device_id, device_name, config, sample_format) = match result {
        Ok(capture) => capture,
        Err(error) => {
            let status_value = AudioStatus {
                state: "error".to_string(),
                device_name: None,
                detail: error.clone(),
                input_sample_rate: None,
                channels: None,
            };
            let _ = update_status(&status, &status_value);
            emit_status(&app, &status_value);
            emit_error(&app, &error);
            let _ = startup.send(Err(error));
            return;
        }
    };

    let input_rate = config.sample_rate;
    let channels = config.channels;
    let queue_capacity = (input_rate as usize)
        .saturating_mul(INPUT_QUEUE_SECONDS)
        .max(2048);
    let queue = Arc::new(ArrayQueue::new(queue_capacity));
    let dropped_samples = Arc::new(AtomicU64::new(0));
    let buffer_discontinuities = Arc::new(AtomicU64::new(0));
    let worker_stop = Arc::new(AtomicBool::new(false));
    let (stream_error_tx, stream_error_rx) = mpsc::sync_channel(1);
    let (stream_warning_tx, stream_warning_rx) = mpsc::sync_channel(4);
    let stream = match build_stream(
        &device,
        config.clone(),
        sample_format,
        queue.clone(),
        Arc::clone(&dropped_samples),
        Arc::clone(&buffer_discontinuities),
        stream_warning_tx,
        stream_error_tx,
    ) {
        Ok(stream) => stream,
        Err(error) => {
            let message = format!("Could not create microphone stream: {error}");
            let _ = update_status(
                &status,
                &AudioStatus {
                    state: "error".to_string(),
                    device_name: Some(device_name),
                    detail: message.clone(),
                    input_sample_rate: Some(input_rate),
                    channels: Some(channels),
                },
            );
            emit_error(&app, &message);
            let _ = startup.send(Err(message));
            return;
        }
    };

    let (processing_error_tx, processing_error_rx) = mpsc::sync_channel(1);
    let worker_stop_signal = Arc::clone(&worker_stop);
    let worker_app = app.clone();
    let worker_asr = asr.clone();
    let worker_queue = Arc::clone(&queue);
    let worker_dropped_samples = Arc::clone(&dropped_samples);
    let worker_buffer_discontinuities = Arc::clone(&buffer_discontinuities);
    let settings_for_worker = settings.clone();
    let processing_worker = match thread::Builder::new()
        .name("murmur-audio-processor".to_string())
        .spawn(move || {
            process_audio(
                worker_app,
                worker_queue,
                worker_dropped_samples,
                worker_buffer_discontinuities,
                worker_stop_signal,
                worker_asr,
                settings_for_worker,
                input_rate,
                channels,
                processing_error_tx,
            )
        }) {
        Ok(worker) => worker,
        Err(error) => {
            let message = format!("Could not start audio processing thread: {error}");
            let _ = startup.send(Err(message.clone()));
            return;
        }
    };

    if let Err(error) = stream.play() {
        stop.store(true, Ordering::Release);
        drop(stream);
        worker_stop.store(true, Ordering::Release);
        let _ = processing_worker.join();
        let message = format!("Could not start microphone stream: {error}");
        let status_value = AudioStatus {
            state: "error".to_string(),
            device_name: Some(device_name),
            detail: message.clone(),
            input_sample_rate: Some(input_rate),
            channels: Some(channels),
        };
        let _ = update_status(&status, &status_value);
        emit_status(&app, &status_value);
        emit_error(&app, &message);
        let _ = startup.send(Err(message));
        return;
    }

    active.store(true, Ordering::Release);
    let active_status = AudioStatus {
        state: "capturing".to_string(),
        device_name: Some(device_name),
        detail: "Capturing locally; audio is held in memory only.".to_string(),
        input_sample_rate: Some(input_rate),
        channels: Some(channels),
    };
    let _ = update_status(&status, &active_status);
    emit_status(&app, &active_status);
    if startup.send(Ok(())).is_err() {
        stop.store(true, Ordering::Release);
    }

    let host = cpal::default_host();
    let mut terminal_error = None;
    let mut last_device_check = Instant::now();
    while !stop.load(Ordering::Acquire) {
        if let Ok(error) = stream_error_rx.try_recv() {
            terminal_error = Some(format!("Microphone stream failed: {error}"));
            break;
        }
        while let Ok(warning) = stream_warning_rx.try_recv() {
            log::warn!("Recoverable microphone stream warning: {warning}");
        }
        match processing_error_rx.try_recv() {
            Ok(error) => {
                terminal_error = Some(error);
                break;
            }
            Err(TryRecvError::Disconnected) => {
                terminal_error = Some("Audio processing thread stopped unexpectedly.".to_string());
                break;
            }
            Err(TryRecvError::Empty) => {}
        }
        if last_device_check.elapsed() >= Duration::from_secs(1) {
            if host.device_by_id(&device_id).is_none() {
                terminal_error = Some("The selected microphone was disconnected.".to_string());
                break;
            }
            last_device_check = Instant::now();
        }
        thread::sleep(MONITOR_INTERVAL);
    }

    stop.store(true, Ordering::Release);
    drop(stream);
    worker_stop.store(true, Ordering::Release);
    if processing_worker.join().is_err() && terminal_error.is_none() {
        terminal_error = Some("Audio processing thread stopped unexpectedly.".to_string());
    }
    if terminal_error.is_none() {
        if let Ok(error) = processing_error_rx.try_recv() {
            terminal_error = Some(error);
        }
    }
    active.store(false, Ordering::Release);

    if let Some(error) = terminal_error {
        let status_value = AudioStatus {
            state: "error".to_string(),
            device_name: active_status.device_name,
            detail: error.clone(),
            input_sample_rate: Some(input_rate),
            channels: Some(channels),
        };
        let _ = update_status(&status, &status_value);
        emit_status(&app, &status_value);
        emit_error(&app, &error);
    } else {
        let stopped_status = AudioStatus::default();
        let _ = update_status(&status, &stopped_status);
        emit_status(&app, &stopped_status);
    }
}

fn open_capture(
    _app: &AppHandle,
    settings: &AudioSettings,
) -> Result<(Device, DeviceId, String, StreamConfig, SampleFormat), String> {
    let host = cpal::default_host();
    let device = match settings.device_id.as_deref() {
        None | Some(DEFAULT_DEVICE_ID) => host
            .default_input_device()
            .ok_or_else(|| "No default input device is available.".to_string())?,
        Some(device_id) => {
            let id = DeviceId::from_str(device_id)
                .map_err(|error| format!("Invalid microphone device ID: {error}"))?;
            host.device_by_id(&id)
                .ok_or_else(|| "The selected microphone is not available.".to_string())?
        }
    };
    let device_id = device.id().map_err(|error| error.to_string())?;
    let description = device.description().map_err(|error| error.to_string())?;
    let supported_config = device
        .default_input_config()
        .map_err(|error| format!("Could not read microphone configuration: {error}"))?;
    let sample_format = supported_config.sample_format();
    let mut config = supported_config.config();
    #[cfg(windows)]
    {
        // Keep WASAPI's ring buffer tolerant of brief scheduling delays.
        config.buffer_size = BufferSize::Fixed((config.sample_rate / 10).max(1));
    }
    if config.channels == 0 || config.sample_rate == 0 {
        return Err("The microphone reported an invalid input format.".to_string());
    }
    Ok((
        device,
        device_id,
        description.name().to_string(),
        config,
        sample_format,
    ))
}

fn build_stream(
    device: &Device,
    config: StreamConfig,
    sample_format: SampleFormat,
    queue: Arc<ArrayQueue<f32>>,
    dropped_samples: Arc<AtomicU64>,
    buffer_discontinuities: Arc<AtomicU64>,
    warning_tx: SyncSender<String>,
    error_tx: SyncSender<String>,
) -> Result<cpal::Stream, String> {
    match sample_format {
        SampleFormat::F32 => build_typed_stream::<f32>(
            device,
            config,
            queue,
            dropped_samples,
            buffer_discontinuities,
            warning_tx,
            error_tx,
        ),
        SampleFormat::F64 => build_typed_stream::<f64>(
            device,
            config,
            queue,
            dropped_samples,
            buffer_discontinuities,
            warning_tx,
            error_tx,
        ),
        SampleFormat::I8 => build_typed_stream::<i8>(
            device,
            config,
            queue,
            dropped_samples,
            buffer_discontinuities,
            warning_tx,
            error_tx,
        ),
        SampleFormat::I16 => build_typed_stream::<i16>(
            device,
            config,
            queue,
            dropped_samples,
            buffer_discontinuities,
            warning_tx,
            error_tx,
        ),
        SampleFormat::I24 => build_24bit_stream(
            device,
            config,
            SampleFormat::I24,
            queue,
            dropped_samples,
            buffer_discontinuities,
            warning_tx,
            error_tx,
        ),
        SampleFormat::I32 => build_typed_stream::<i32>(
            device,
            config,
            queue,
            dropped_samples,
            buffer_discontinuities,
            warning_tx,
            error_tx,
        ),
        SampleFormat::I64 => build_typed_stream::<i64>(
            device,
            config,
            queue,
            dropped_samples,
            buffer_discontinuities,
            warning_tx,
            error_tx,
        ),
        SampleFormat::U8 => build_typed_stream::<u8>(
            device,
            config,
            queue,
            dropped_samples,
            buffer_discontinuities,
            warning_tx,
            error_tx,
        ),
        SampleFormat::U16 => build_typed_stream::<u16>(
            device,
            config,
            queue,
            dropped_samples,
            buffer_discontinuities,
            warning_tx,
            error_tx,
        ),
        SampleFormat::U24 => build_24bit_stream(
            device,
            config,
            SampleFormat::U24,
            queue,
            dropped_samples,
            buffer_discontinuities,
            warning_tx,
            error_tx,
        ),
        SampleFormat::U32 => build_typed_stream::<u32>(
            device,
            config,
            queue,
            dropped_samples,
            buffer_discontinuities,
            warning_tx,
            error_tx,
        ),
        SampleFormat::U64 => build_typed_stream::<u64>(
            device,
            config,
            queue,
            dropped_samples,
            buffer_discontinuities,
            warning_tx,
            error_tx,
        ),
        format => Err(format!("Unsupported microphone sample format: {format:?}")),
    }
}

fn build_24bit_stream(
    device: &Device,
    config: StreamConfig,
    format: SampleFormat,
    queue: Arc<ArrayQueue<f32>>,
    dropped_samples: Arc<AtomicU64>,
    buffer_discontinuities: Arc<AtomicU64>,
    warning_tx: SyncSender<String>,
    error_tx: SyncSender<String>,
) -> Result<cpal::Stream, String> {
    let channels = config.channels as usize;
    device
        .build_input_stream_raw(
            config,
            format,
            move |data, _| {
                for frame in data.bytes().chunks_exact(channels * 4) {
                    let mut mono = 0.0;
                    for sample in frame.chunks_exact(4) {
                        let raw = i32::from_ne_bytes([sample[0], sample[1], sample[2], sample[3]]);
                        mono += match format {
                            SampleFormat::I24 => {
                                let value = raw & 0x00ff_ffff;
                                let signed = if value & 0x0080_0000 != 0 {
                                    value | !0x00ff_ffff
                                } else {
                                    value
                                };
                                signed as f32 / 8_388_608.0
                            }
                            SampleFormat::U24 => {
                                let value = raw as u32 & 0x00ff_ffff;
                                value as f32 / 8_388_607.5 - 1.0
                            }
                            _ => return,
                        };
                    }
                    if queue
                        .push((mono / channels as f32).clamp(-1.0, 1.0))
                        .is_err()
                    {
                        dropped_samples.fetch_add(1, Ordering::Relaxed);
                    }
                }
            },
            move |error| {
                handle_stream_error(error, &error_tx, &warning_tx, &buffer_discontinuities);
            },
            None,
        )
        .map_err(|error| error.to_string())
}

trait ToNormalizedF32: Copy {
    fn to_normalized_f32(self) -> f32;
}

impl ToNormalizedF32 for f32 {
    fn to_normalized_f32(self) -> f32 {
        if self.is_finite() {
            self.clamp(-1.0, 1.0)
        } else {
            0.0
        }
    }
}

impl ToNormalizedF32 for f64 {
    fn to_normalized_f32(self) -> f32 {
        if self.is_finite() {
            self.clamp(-1.0, 1.0) as f32
        } else {
            0.0
        }
    }
}

macro_rules! signed_to_f32 {
    ($type:ty) => {
        impl ToNormalizedF32 for $type {
            fn to_normalized_f32(self) -> f32 {
                self as f32 / (1_u64 << (<$type>::BITS - 1)) as f32
            }
        }
    };
}

macro_rules! unsigned_to_f32 {
    ($type:ty) => {
        impl ToNormalizedF32 for $type {
            fn to_normalized_f32(self) -> f32 {
                (self as f64 / <$type>::MAX as f64 * 2.0 - 1.0) as f32
            }
        }
    };
}

signed_to_f32!(i8);
signed_to_f32!(i16);
signed_to_f32!(i32);
signed_to_f32!(i64);
unsigned_to_f32!(u8);
unsigned_to_f32!(u16);
unsigned_to_f32!(u32);
unsigned_to_f32!(u64);

fn build_typed_stream<T: SizedSample + ToNormalizedF32>(
    device: &Device,
    config: StreamConfig,
    queue: Arc<ArrayQueue<f32>>,
    dropped_samples: Arc<AtomicU64>,
    buffer_discontinuities: Arc<AtomicU64>,
    warning_tx: SyncSender<String>,
    error_tx: SyncSender<String>,
) -> Result<cpal::Stream, String> {
    let channels = config.channels as usize;
    device
        .build_input_stream(
            config,
            move |data: &[T], _| {
                for frame in data.chunks_exact(channels) {
                    let mono = frame
                        .iter()
                        .map(|sample| sample.to_normalized_f32())
                        .sum::<f32>()
                        / channels as f32;
                    if queue.push(mono).is_err() {
                        dropped_samples.fetch_add(1, Ordering::Relaxed);
                    }
                }
            },
            move |error| {
                handle_stream_error(error, &error_tx, &warning_tx, &buffer_discontinuities);
            },
            None,
        )
        .map_err(|error| error.to_string())
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum StreamErrorClass {
    Discontinuity,
    Recoverable,
    Fatal,
}

fn classify_stream_error(error: &cpal::Error) -> StreamErrorClass {
    match error.kind() {
        cpal::ErrorKind::Xrun => StreamErrorClass::Discontinuity,
        cpal::ErrorKind::DeviceChanged | cpal::ErrorKind::RealtimeDenied => {
            StreamErrorClass::Recoverable
        }
        _ => StreamErrorClass::Fatal,
    }
}

fn handle_stream_error(
    error: cpal::Error,
    error_tx: &SyncSender<String>,
    warning_tx: &SyncSender<String>,
    buffer_discontinuities: &AtomicU64,
) {
    match classify_stream_error(&error) {
        StreamErrorClass::Discontinuity => {
            buffer_discontinuities.fetch_add(1, Ordering::Relaxed);
        }
        StreamErrorClass::Recoverable => {
            let _ = warning_tx.try_send(error.to_string());
        }
        StreamErrorClass::Fatal => {
            let _ = error_tx.try_send(error.to_string());
        }
    }
}

fn process_audio(
    app: AppHandle,
    queue: Arc<ArrayQueue<f32>>,
    dropped_samples: Arc<AtomicU64>,
    buffer_discontinuities: Arc<AtomicU64>,
    worker_stop: Arc<AtomicBool>,
    asr: AsrService,
    settings: AudioSettings,
    input_rate: u32,
    channels: u16,
    error_tx: SyncSender<String>,
) {
    let mut processor = match AudioProcessor::new(input_rate, channels, settings) {
        Ok(processor) => processor,
        Err(error) => {
            let _ = error_tx.try_send(format!("Could not initialize audio processing: {error}"));
            return;
        }
    };

    while !worker_stop.load(Ordering::Acquire) || !queue.is_empty() {
        let mut processed = false;
        while let Some(sample) = queue.pop() {
            processed = true;
            let queue_latency_ms = queue.len() as f32 * 1000.0 / input_rate as f32;
            match processor.push_input_sample(
                sample,
                queue_latency_ms,
                dropped_samples.load(Ordering::Relaxed),
                buffer_discontinuities.load(Ordering::Relaxed),
            ) {
                Ok((meter, segments)) => {
                    if let Some(meter) = meter {
                        emit_meter(&app, &meter);
                    }
                    for segment in segments {
                        forward_segment_to_asr(&app, &asr, &segment);
                        emit_segment(&app, &segment);
                    }
                }
                Err(error) => {
                    let _ = error_tx.try_send(format!("Audio processing failed: {error}"));
                    return;
                }
            }
        }
        if !processed {
            thread::sleep(Duration::from_millis(2));
        }
    }
    match processor.finish() {
        Ok(segments) => {
            for segment in segments {
                forward_segment_to_asr(&app, &asr, &segment);
                emit_segment(&app, &segment);
            }
        }
        Err(error) => {
            let _ = error_tx.try_send(format!("Could not flush audio processing: {error}"));
        }
    }
}

fn forward_segment_to_asr(app: &AppHandle, asr: &AsrService, segment: &super::AudioSegment) {
    if let Err(error) = asr.submit_segment(segment.clone()) {
        if let Err(emit_error) = app.emit("asr-error", error.clone()) {
            log::error!("Failed to emit ASR queue error: {emit_error}");
        }
        log::warn!("Could not queue an audio segment for transcription: {error}");
    }
}

fn update_status(status: &Arc<Mutex<AudioStatus>>, next: &AudioStatus) -> Result<(), String> {
    let mut current = status
        .lock()
        .map_err(|_| "Audio status lock is unavailable.".to_string())?;
    *current = next.clone();
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{StreamErrorClass, classify_stream_error};

    #[test]
    fn buffer_discontinuities_do_not_mark_the_stream_fatal() {
        let error = cpal::Error::new(cpal::ErrorKind::Xrun);

        assert_eq!(
            classify_stream_error(&error),
            StreamErrorClass::Discontinuity
        );
    }

    #[test]
    fn unavailable_devices_remain_fatal() {
        let error = cpal::Error::new(cpal::ErrorKind::DeviceNotAvailable);

        assert_eq!(classify_stream_error(&error), StreamErrorClass::Fatal);
    }
}
