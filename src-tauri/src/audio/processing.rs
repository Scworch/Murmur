use super::{AudioMeter, AudioSegment, AudioSettings};
use crate::audio::vad::SileroVad;
use rubato::{
    Resampler, SincFixedIn, SincInterpolationParameters, SincInterpolationType, WindowFunction,
};
use std::{
    collections::VecDeque,
    sync::{
        Arc,
        atomic::{AtomicU64, Ordering},
    },
    time::{Instant, SystemTime, UNIX_EPOCH},
};

const TARGET_RATE: u32 = 16000;
const FRAME_SAMPLES: usize = 512;
const RESAMPLER_CHUNK: usize = 256;
const MAX_SEGMENT_SAMPLES: usize = TARGET_RATE as usize * 30;
const WAVEFORM_BUCKETS: usize = 48;
static NEXT_SEGMENT_ID: AtomicU64 = AtomicU64::new(1);

pub struct AudioProcessor {
    input_rate: u32,
    channels: u16,
    settings: AudioSettings,
    resampler: Option<SincFixedIn<f32>>,
    input_chunk: Vec<f32>,
    pcm_frame: VecDeque<i16>,
    vad: Option<SileroVad>,
    segmenter: SpeechSegmenter,
    capture_samples: u64,
    resampler_delay: u64,
    input_samples_seen: u64,
    resampled_samples: u64,
    last_meter_at: Instant,
    last_processing_ms: f32,
}

impl AudioProcessor {
    pub fn new(input_rate: u32, channels: u16, settings: AudioSettings) -> Result<Self, String> {
        let resampler = if input_rate == TARGET_RATE {
            None
        } else {
            Some(
                SincFixedIn::<f32>::new(
                    TARGET_RATE as f64 / input_rate as f64,
                    2.0,
                    SincInterpolationParameters {
                        sinc_len: 256,
                        f_cutoff: 0.95,
                        interpolation: SincInterpolationType::Linear,
                        oversampling_factor: 128,
                        window: WindowFunction::BlackmanHarris2,
                    },
                    RESAMPLER_CHUNK,
                    1,
                )
                .map_err(|error| error.to_string())?,
            )
        };
        let initial_output_delay = resampler
            .as_ref()
            .map(|resampler| resampler.output_delay() as u64)
            .unwrap_or_default();
        let vad = if settings.vad_enabled {
            Some(SileroVad::new()?)
        } else {
            None
        };

        Ok(Self {
            input_rate,
            channels,
            settings: settings.clone(),
            resampler,
            input_chunk: Vec::with_capacity(RESAMPLER_CHUNK),
            pcm_frame: VecDeque::with_capacity(FRAME_SAMPLES * 2),
            vad,
            segmenter: SpeechSegmenter::new(&settings),
            capture_samples: initial_output_delay,
            resampler_delay: initial_output_delay,
            input_samples_seen: 0,
            resampled_samples: 0,
            last_meter_at: Instant::now(),
            last_processing_ms: 0.0,
        })
    }

    pub fn finish(&mut self) -> Result<Vec<AudioSegment>, String> {
        let mut completed = Vec::new();
        if self.resampler.is_some() && self.input_samples_seen > 0 {
            let mut final_input = self.input_chunk.clone();
            final_input.resize(RESAMPLER_CHUNK, 0.0);
            let resampler = self
                .resampler
                .as_mut()
                .ok_or_else(|| "Audio resampler is unavailable for buffered input.".to_string())?;
            let output = resampler
                .process(&[final_input.as_slice()], None)
                .map_err(|error| error.to_string())?;
            let expected_samples = (self.input_samples_seen as u128 * TARGET_RATE as u128
                + self.input_rate as u128 / 2)
                / self.input_rate as u128;
            let expected_samples = expected_samples.saturating_sub(self.resampler_delay as u128);
            let remaining =
                expected_samples.saturating_sub(self.resampled_samples as u128) as usize;
            for sample in output[0]
                .iter()
                .take(remaining)
                .copied()
                .collect::<Vec<_>>()
            {
                let (_, mut segments) = self.push_resampled_sample(sample, 0.0, 0, 0)?;
                completed.append(&mut segments);
            }
            self.input_chunk.clear();
        }
        let end_sample = self.capture_samples + self.pcm_frame.len() as u64;
        let partial_frame = self.pcm_frame.make_contiguous();
        if let Some(segment) = self.segmenter.finish(end_sample, partial_frame) {
            completed.push(segment);
        }
        Ok(completed)
    }

    pub fn push_input_sample(
        &mut self,
        sample: f32,
        queue_latency_ms: f32,
        dropped_samples: u64,
        buffer_discontinuities: u64,
    ) -> Result<(Option<AudioMeter>, Vec<AudioSegment>), String> {
        self.input_samples_seen += 1;
        if let Some(resampler) = &mut self.resampler {
            self.input_chunk.push(sample);
            if self.input_chunk.len() == RESAMPLER_CHUNK {
                let started = Instant::now();
                let output = resampler
                    .process(&[self.input_chunk.as_slice()], None)
                    .map_err(|error| error.to_string())?;
                self.input_chunk.clear();
                self.last_processing_ms = started.elapsed().as_secs_f32() * 1000.0;
                let mut segments = Vec::new();
                let mut meter = None;
                for value in &output[0] {
                    let (next_meter, mut next_segments) = self.push_resampled_sample(
                        *value,
                        queue_latency_ms,
                        dropped_samples,
                        buffer_discontinuities,
                    )?;
                    meter = next_meter.or(meter);
                    segments.append(&mut next_segments);
                }
                return Ok((meter, segments));
            }
            return Ok((None, Vec::new()));
        }

        let (meter, segments) = self.push_resampled_sample(
            sample,
            queue_latency_ms,
            dropped_samples,
            buffer_discontinuities,
        )?;
        Ok((meter, segments))
    }

    fn push_resampled_sample(
        &mut self,
        sample: f32,
        queue_latency_ms: f32,
        dropped_samples: u64,
        buffer_discontinuities: u64,
    ) -> Result<(Option<AudioMeter>, Vec<AudioSegment>), String> {
        self.resampled_samples += 1;
        let pcm = (sample.clamp(-1.0, 1.0) * 32767.0).round() as i16;
        self.pcm_frame.push_back(pcm);

        let mut segments = Vec::new();
        let mut meter = None;
        while self.pcm_frame.len() >= FRAME_SAMPLES {
            let frame: Vec<i16> = self.pcm_frame.drain(..FRAME_SAMPLES).collect();
            let frame_start = self.capture_samples;
            self.capture_samples += FRAME_SAMPLES as u64;
            let started = Instant::now();
            let probability = match &mut self.vad {
                Some(vad) => vad.probability(&frame)?,
                None => 0.0,
            };
            let speech_active = self.segmenter.push_frame(frame_start, &frame, probability);
            if let Some(segment) = self.segmenter.take_completed() {
                segments.push(segment);
            }
            self.last_processing_ms = started.elapsed().as_secs_f32() * 1000.0;

            if self.last_meter_at.elapsed().as_millis() >= 100 {
                let rms = (frame
                    .iter()
                    .map(|sample| {
                        let value = *sample as f64 / 32768.0;
                        value * value
                    })
                    .sum::<f64>()
                    / frame.len() as f64)
                    .sqrt() as f32;
                let peak = frame
                    .iter()
                    .map(|sample| (*sample as f32 / 32768.0).abs())
                    .fold(0.0, f32::max);
                meter = Some(AudioMeter {
                    rms,
                    peak,
                    speech_probability: probability,
                    speech_active,
                    vad_enabled: self.settings.vad_enabled,
                    queue_latency_ms,
                    pipeline_latency_ms: queue_latency_ms
                        + self.input_chunk.len() as f32 * 1000.0 / self.input_rate as f32
                        + self.resampler_delay as f32 * 1000.0 / TARGET_RATE as f32
                        + FRAME_SAMPLES as f32 * 1000.0 / TARGET_RATE as f32
                        + self.last_processing_ms,
                    processing_ms: self.last_processing_ms,
                    dropped_samples,
                    buffer_discontinuities,
                    input_sample_rate: self.input_rate,
                    channels: self.channels,
                    capture_ms: self.capture_samples * 1000 / TARGET_RATE as u64,
                });
                self.last_meter_at = Instant::now();
            }
        }
        Ok((meter, segments))
    }
}

#[derive(Default)]
struct SpeechSegmenter {
    threshold: f32,
    silence_samples: usize,
    pre_roll_samples: usize,
    post_roll_samples: usize,
    active: bool,
    silence_start: Option<u64>,
    segment_start: u64,
    segment: Vec<i16>,
    pre_roll: VecDeque<i16>,
    peak_probability: f32,
    completed: Option<AudioSegment>,
}

impl SpeechSegmenter {
    fn new(settings: &AudioSettings) -> Self {
        Self {
            threshold: settings.vad_threshold,
            silence_samples: settings.vad_silence_duration_ms as usize * TARGET_RATE as usize
                / 1000,
            pre_roll_samples: settings.vad_pre_roll_ms as usize * TARGET_RATE as usize / 1000,
            post_roll_samples: settings.vad_post_roll_ms as usize * TARGET_RATE as usize / 1000,
            segment: Vec::with_capacity(MAX_SEGMENT_SAMPLES),
            pre_roll: VecDeque::with_capacity(TARGET_RATE as usize),
            ..Self::default()
        }
    }

    fn push_frame(&mut self, frame_start: u64, frame: &[i16], probability: f32) -> bool {
        if !self.active {
            self.push_pre_roll(frame);
            if probability < self.threshold {
                return false;
            }
            self.active = true;
            self.segment_start = frame_start.saturating_sub(self.pre_roll.len() as u64);
            self.segment.extend(self.pre_roll.iter().copied());
            self.pre_roll.clear();
            self.segment.extend_from_slice(frame);
            self.peak_probability = probability;
            return true;
        }

        self.peak_probability = self.peak_probability.max(probability);
        if self.segment.len() + frame.len() > MAX_SEGMENT_SAMPLES {
            self.complete(frame_start);
            self.active = probability >= self.threshold;
            self.segment_start = frame_start;
            if self.active {
                self.segment.extend_from_slice(frame);
                self.peak_probability = probability;
            } else {
                self.push_pre_roll(frame);
                return false;
            }
        } else {
            self.segment.extend_from_slice(frame);
        }

        if probability >= self.threshold {
            self.silence_start = None;
        } else {
            let silence_start = *self.silence_start.get_or_insert(frame_start);
            let frame_end = frame_start + frame.len() as u64;
            if frame_end.saturating_sub(silence_start) >= self.silence_samples as u64 {
                let end = (silence_start + self.post_roll_samples as u64).min(frame_end);
                self.complete(end);
                self.active = false;
                self.silence_start = None;
                self.push_pre_roll(frame);
                return false;
            }
        }
        self.active
    }

    fn push_pre_roll(&mut self, frame: &[i16]) {
        if self.pre_roll_samples == 0 {
            return;
        }
        self.pre_roll.extend(frame.iter().copied());
        while self.pre_roll.len() > self.pre_roll_samples {
            self.pre_roll.pop_front();
        }
    }

    fn complete(&mut self, end_sample: u64) {
        let target_len = end_sample
            .saturating_sub(self.segment_start)
            .min(self.segment.len() as u64) as usize;
        self.segment.truncate(target_len);
        if self.segment.is_empty() {
            return;
        }
        let start_ms = self.segment_start * 1000 / TARGET_RATE as u64;
        let end_ms = self.segment_start.saturating_add(self.segment.len() as u64) * 1000
            / TARGET_RATE as u64;
        self.completed = Some(AudioSegment {
            id: NEXT_SEGMENT_ID.fetch_add(1, Ordering::Relaxed),
            start_ms,
            end_ms,
            duration_ms: end_ms.saturating_sub(start_ms),
            speech_probability: self.peak_probability,
            waveform: waveform(&self.segment),
            completed_at_unix_ms: SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_millis() as u64,
            pcm_16khz: Arc::from(self.segment.clone()),
        });
        self.segment.clear();
        self.peak_probability = 0.0;
    }

    fn take_completed(&mut self) -> Option<AudioSegment> {
        self.completed.take()
    }

    fn finish(&mut self, end_sample: u64, partial_frame: &[i16]) -> Option<AudioSegment> {
        if !self.active {
            return None;
        }
        self.segment.extend_from_slice(partial_frame);
        self.complete(end_sample);
        self.active = false;
        self.take_completed()
    }
}

fn waveform(samples: &[i16]) -> Vec<f32> {
    let bucket_size = samples.len().div_ceil(WAVEFORM_BUCKETS).max(1);
    samples
        .chunks(bucket_size)
        .take(WAVEFORM_BUCKETS)
        .map(|chunk| {
            chunk
                .iter()
                .map(|sample| (*sample as f32 / 32768.0).abs())
                .fold(0.0, f32::max)
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;

    fn settings() -> AudioSettings {
        AudioSettings {
            device_id: None,
            vad_enabled: true,
            vad_threshold: 0.5,
            vad_silence_duration_ms: 100,
            vad_pre_roll_ms: 32,
            vad_post_roll_ms: 16,
        }
    }

    #[test]
    fn segmenter_tracks_preroll_silence_and_postroll() {
        let mut segmenter = SpeechSegmenter::new(&settings());
        let silence = [0_i16; FRAME_SAMPLES];
        let speech = [12000_i16; FRAME_SAMPLES];

        assert!(!segmenter.push_frame(0, &silence, 0.0));
        assert!(segmenter.push_frame(512, &speech, 0.9));
        assert!(segmenter.push_frame(1024, &silence, 0.0));
        assert!(segmenter.push_frame(1536, &silence, 0.0));
        assert!(segmenter.push_frame(2048, &silence, 0.0));
        assert!(!segmenter.push_frame(2560, &silence, 0.0));

        let segment = segmenter
            .take_completed()
            .expect("expected a speech segment");
        assert_eq!(segment.start_ms, 0);
        assert_eq!(segment.duration_ms, 80);
        assert_eq!(segment.waveform.len(), WAVEFORM_BUCKETS);
        assert_eq!(segment.pcm_16khz.len(), 1280);
    }

    #[test]
    fn raw_pcm_is_excluded_from_the_serialized_ui_segment() {
        let segment = AudioSegment {
            id: 1,
            start_ms: 0,
            end_ms: 1,
            duration_ms: 1,
            speech_probability: 0.9,
            waveform: vec![0.5],
            completed_at_unix_ms: 1,
            pcm_16khz: Arc::from([1_i16, 2_i16]),
        };

        let serialized = serde_json::to_value(segment).unwrap();
        assert!(serialized.get("pcm16Khz").is_none());
    }

    #[test]
    fn segmenter_emits_no_segments_for_silence() {
        let mut segmenter = SpeechSegmenter::new(&settings());
        for frame_index in 0..20 {
            assert!(!segmenter.push_frame(frame_index * 512, &[0_i16; FRAME_SAMPLES], 0.0));
        }
        assert!(segmenter.take_completed().is_none());
    }

    #[test]
    fn resampler_produces_16khz_samples_at_common_device_rates() {
        let mut settings = settings();
        settings.vad_enabled = false;
        for input_rate in [8000, 16000, 32000, 44100, 48000, 96000] {
            let mut processor = AudioProcessor::new(input_rate, 2, settings.clone()).unwrap();
            for _ in 0..input_rate {
                let _ = processor.push_input_sample(0.0, 0.0, 0, 0).unwrap();
            }
            processor.finish().unwrap();
            let emitted = processor.capture_samples as usize + processor.pcm_frame.len();
            assert_eq!(
                emitted, TARGET_RATE as usize,
                "one second at {input_rate} Hz did not yield 16 kHz output"
            );
        }
    }

    #[test]
    fn meter_reports_buffer_discontinuities() {
        let mut settings = settings();
        settings.vad_enabled = false;
        let mut processor = AudioProcessor::new(TARGET_RATE, 1, settings).unwrap();
        processor.last_meter_at = Instant::now() - std::time::Duration::from_secs(1);

        let mut meter = None;
        for _ in 0..FRAME_SAMPLES {
            let (next_meter, _) = processor.push_input_sample(0.0, 0.0, 0, 3).unwrap();
            meter = next_meter.or(meter);
        }

        assert_eq!(
            meter
                .expect("meter should be emitted after one PCM frame")
                .buffer_discontinuities,
            3
        );
    }

    #[test]
    fn stopping_flushes_a_speech_segment_with_its_partial_frame() {
        let mut segmenter = SpeechSegmenter::new(&settings());
        let speech = [12000_i16; FRAME_SAMPLES];
        assert!(segmenter.push_frame(0, &speech, 0.9));

        let segment = segmenter
            .finish(768, &[12000_i16; 256])
            .expect("active speech should be emitted on stop");
        assert_eq!(segment.duration_ms, 48);
    }
}
