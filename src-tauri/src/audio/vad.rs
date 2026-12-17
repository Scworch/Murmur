use ort::{environment::Environment, session::Session, value::Tensor};
use std::sync::{Mutex, OnceLock};

const MODEL: &[u8] = include_bytes!("../../models/silero_vad.onnx");
const FRAME_SAMPLES: usize = 512;
const CONTEXT_SAMPLES: usize = 64;
const STATE_SAMPLES: usize = 2 * 128;
static ENVIRONMENT: OnceLock<Mutex<Option<Environment>>> = OnceLock::new();

pub struct SileroVad {
    _environment: Environment,
    session: Session,
    state: [f32; STATE_SAMPLES],
    context: [f32; CONTEXT_SAMPLES],
}

impl SileroVad {
    pub fn new() -> Result<Self, String> {
        let environment = environment()?;
        let session = Session::builder(&environment)
            .map_err(|error| error.to_string())?
            .with_intra_threads(1)
            .map_err(|error| error.to_string())?
            .commit_from_memory(MODEL)
            .map_err(|error| error.to_string())?;
        Ok(Self {
            _environment: environment,
            session,
            state: [0.0; STATE_SAMPLES],
            context: [0.0; CONTEXT_SAMPLES],
        })
    }

    pub fn probability(&mut self, pcm: &[i16]) -> Result<f32, String> {
        if pcm.len() != FRAME_SAMPLES {
            return Err(format!(
                "Silero VAD expects {FRAME_SAMPLES} samples per frame, received {}.",
                pcm.len()
            ));
        }

        let mut input = Vec::with_capacity(CONTEXT_SAMPLES + FRAME_SAMPLES);
        input.extend_from_slice(&self.context);
        input.extend(pcm.iter().map(|sample| *sample as f32 / 32768.0));

        let input = Tensor::from_array(([1usize, input.len()], input.into_boxed_slice()))
            .map_err(|error| error.to_string())?;
        let state = Tensor::from_array(([2usize, 1, 128], self.state.to_vec().into_boxed_slice()))
            .map_err(|error| error.to_string())?;
        let sample_rate = Tensor::from_array(([1usize], vec![16000_i64].into_boxed_slice()))
            .map_err(|error| error.to_string())?;

        let outputs = self
            .session
            .run(ort::inputs! {
              "input" => input,
              "state" => state,
              "sr" => sample_rate,
            })
            .map_err(|error| error.to_string())?;

        let (_, probability) = outputs["output"]
            .try_extract_tensor::<f32>()
            .map_err(|error| error.to_string())?;
        let probability = *probability
            .first()
            .ok_or_else(|| "Silero VAD returned an empty probability tensor.".to_string())?;

        let (_, next_state) = outputs["stateN"]
            .try_extract_tensor::<f32>()
            .map_err(|error| error.to_string())?;
        if next_state.len() != self.state.len() {
            return Err(format!(
                "Silero VAD returned {} state values; expected {}.",
                next_state.len(),
                self.state.len()
            ));
        }
        self.state.copy_from_slice(next_state);
        self.context.copy_from_slice(&input_frame_tail(pcm));

        if !probability.is_finite() || !(0.0..=1.0).contains(&probability) {
            return Err(format!(
                "Silero VAD returned invalid probability {probability}."
            ));
        }
        Ok(probability)
    }
}

fn environment() -> Result<Environment, String> {
    let environment = ENVIRONMENT.get_or_init(|| Mutex::new(None));
    let mut guard = environment
        .lock()
        .map_err(|_| "ONNX Runtime environment lock is unavailable.".to_string())?;
    if let Some(environment) = guard.as_ref() {
        return Ok(environment.clone());
    }
    let created = ort::init()
        .with_name("Murmur Silero VAD")
        .with_telemetry(false)
        .build()
        .map_err(|error| error.to_string())?;
    *guard = Some(created.clone());
    Ok(created)
}

fn input_frame_tail(frame: &[i16]) -> [f32; CONTEXT_SAMPLES] {
    let mut context = [0.0; CONTEXT_SAMPLES];
    for (target, sample) in context
        .iter_mut()
        .zip(&frame[FRAME_SAMPLES - CONTEXT_SAMPLES..])
    {
        *target = *sample as f32 / 32768.0;
    }
    context
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Instant;

    #[test]
    fn bundled_model_runs_within_the_vad_frame_budget() {
        let mut vad = SileroVad::new().expect("bundled Silero model should load");
        let silence = [0_i16; FRAME_SAMPLES];
        let mut timings_us = Vec::with_capacity(200);
        for _ in 0..200 {
            let started = Instant::now();
            let probability = vad
                .probability(&silence)
                .expect("model inference should succeed");
            assert!((0.0..=1.0).contains(&probability));
            timings_us.push(started.elapsed().as_micros() as u64);
        }
        timings_us.sort_unstable();
        let mean_us = timings_us.iter().sum::<u64>() / timings_us.len() as u64;
        let p95_us = timings_us[timings_us.len() * 95 / 100];
        let max_us = *timings_us
            .last()
            .expect("latency sample set should not be empty");
        println!(
            "Silero CPU inference latency: mean={mean_us} us, p95={p95_us} us, max={max_us} us"
        );
        assert!(
            p95_us < 32_000,
            "p95 inference exceeded one 32 ms VAD frame"
        );
    }
}
