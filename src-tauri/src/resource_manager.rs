use serde::{Deserialize, Serialize};
use std::collections::VecDeque;
use std::sync::{Mutex, OnceLock};

#[derive(Clone, Copy, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ManagedModelKind {
    None,
    Asr,
    Llm,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelManagerStatus {
    pub active_model: ManagedModelKind,
    pub queue_length: usize,
    pub ram_total_bytes: u64,
    pub ram_available_bytes: u64,
    pub gpu_memory_detected: bool,
    pub gpu_memory_bytes: Option<u64>,
    pub gpu_memory_used_bytes: Option<u64>,
    pub detail: String,
}

#[derive(Clone, Debug)]
pub struct ModelOperation {
    pub kind: &'static str,
    pub model: String,
}

static ACTIVE_MODEL: OnceLock<Mutex<ManagedModelKind>> = OnceLock::new();
static OPERATION_QUEUE: OnceLock<Mutex<VecDeque<ModelOperation>>> = OnceLock::new();

fn active_model() -> &'static Mutex<ManagedModelKind> {
    ACTIVE_MODEL.get_or_init(|| Mutex::new(ManagedModelKind::None))
}

fn operation_queue() -> &'static Mutex<VecDeque<ModelOperation>> {
    OPERATION_QUEUE.get_or_init(|| Mutex::new(VecDeque::new()))
}

pub fn set_active_model(kind: ManagedModelKind) -> Result<(), String> {
    *active_model()
        .lock()
        .map_err(|_| "The model manager state is unavailable.".to_string())? = kind;
    Ok(())
}

#[tauri::command]
pub fn set_model_manager_active(active_model: ManagedModelKind) -> Result<(), String> {
    set_active_model(active_model)
}

pub fn enqueue_operation(operation: ModelOperation) -> Result<usize, String> {
    let mut queue = operation_queue()
        .lock()
        .map_err(|_| "The model operation queue is unavailable.".to_string())?;
    queue.push_back(operation);
    Ok(queue.len())
}

pub fn complete_next_operation() -> Result<Option<ModelOperation>, String> {
    let mut queue = operation_queue()
        .lock()
        .map_err(|_| "The model operation queue is unavailable.".to_string())?;
    Ok(queue.pop_front())
}

pub fn clear_operations() -> Result<(), String> {
    operation_queue()
        .lock()
        .map_err(|_| "The model operation queue is unavailable.".to_string())?
        .clear();
    Ok(())
}

#[tauri::command]
pub fn get_model_manager_status() -> Result<ModelManagerStatus, String> {
    let (ram_total_bytes, ram_available_bytes) = system_memory_snapshot();
    let queue_length = operation_queue()
        .lock()
        .map_err(|_| "The model operation queue is unavailable.".to_string())?
        .len();
    let active_model = *active_model()
        .lock()
        .map_err(|_| "The model manager state is unavailable.".to_string())?;

    #[cfg(windows)]
    let gpu_detected = hypomnesis::device_count()
        .map(|count| count > 0)
        .unwrap_or(false);
    #[cfg(target_os = "linux")]
    let gpu_detected = std::process::Command::new("nvidia-smi")
        .args(["--query-gpu=name", "--format=csv,noheader"])
        .output()
        .map(|output| output.status.success() && !output.stdout.is_empty())
        .unwrap_or(false);
    #[cfg(not(any(windows, target_os = "linux")))]
    let gpu_detected = false;
    let gpu_memory_bytes = None;

    let detail = match active_model {
        ManagedModelKind::Asr => "ASR model is active.".to_string(),
        ManagedModelKind::Llm => "LLM is active.".to_string(),
        ManagedModelKind::None => "No heavy Murmur model is marked as active.".to_string(),
    };
    Ok(ModelManagerStatus {
        active_model,
        queue_length,
        ram_total_bytes,
        ram_available_bytes,
        gpu_memory_detected: gpu_detected,
        gpu_memory_bytes,
        gpu_memory_used_bytes: gpu_memory_bytes,
        detail,
    })
}

pub fn system_memory_snapshot() -> (u64, u64) {
    let mut system = sysinfo::System::new();
    system.refresh_memory();
    (system.total_memory(), system.available_memory())
}

#[tauri::command]
pub fn clear_model_operation_queue() -> Result<(), String> {
    clear_operations()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn model_operations_are_fifo() {
        clear_operations().unwrap();
        enqueue_operation(ModelOperation {
            kind: "load",
            model: "asr".to_string(),
        })
        .unwrap();
        enqueue_operation(ModelOperation {
            kind: "load",
            model: "llm".to_string(),
        })
        .unwrap();
        assert_eq!(complete_next_operation().unwrap().unwrap().model, "asr");
        assert_eq!(complete_next_operation().unwrap().unwrap().model, "llm");
        clear_operations().unwrap();
    }

    #[test]
    fn active_model_can_be_changed() {
        set_active_model(ManagedModelKind::Asr).unwrap();
        assert!(matches!(
            active_model().lock().unwrap().clone(),
            ManagedModelKind::Asr
        ));
        set_active_model(ManagedModelKind::None).unwrap();
    }
}
