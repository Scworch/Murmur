use serde::Serialize;
use std::{
    collections::HashSet,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    thread::{self, JoinHandle},
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use sysinfo::{Pid, ProcessesToUpdate, System};
use tauri::{AppHandle, Emitter};

const SAMPLE_INTERVAL: Duration = Duration::from_secs(1);
const GPU_MEMORY_INTERVAL: Duration = Duration::from_secs(3);

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ResourceMetrics {
    pub cpu_percent: f32,
    pub gpu_percent: Option<f32>,
    pub ram_bytes: u64,
    pub gpu_memory_bytes: Option<u64>,
    pub process_count: usize,
    pub updated_at_unix_ms: u64,
}

pub struct ResourceMonitor {
    stop: Arc<AtomicBool>,
    worker: Option<JoinHandle<()>>,
}

impl ResourceMonitor {
    pub fn start(app: AppHandle) -> Result<Self, String> {
        let stop = Arc::new(AtomicBool::new(false));
        let worker_stop = Arc::clone(&stop);
        let worker = thread::Builder::new()
            .name("murmur-resource-monitor".to_string())
            .spawn(move || monitor_resources(app, worker_stop))
            .map_err(|error| format!("Could not start resource monitor: {error}"))?;
        Ok(Self {
            stop,
            worker: Some(worker),
        })
    }
}

impl Drop for ResourceMonitor {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Release);
        if let Some(worker) = self.worker.take() {
            if worker.join().is_err() {
                log::error!("The resource monitoring thread stopped unexpectedly.");
            }
        }
    }
}

fn monitor_resources(app: AppHandle, stop: Arc<AtomicBool>) {
    let root_pid = Pid::from(std::process::id() as usize);
    let mut system = System::new_all();
    system.refresh_processes(ProcessesToUpdate::All, true);
    thread::sleep(sysinfo::MINIMUM_CPU_UPDATE_INTERVAL);
    let mut gpu_counter = match gpu::GpuEngineCounter::new() {
        Ok(counter) => Some(counter),
        Err(error) => {
            log::warn!("GPU utilization counters are unavailable: {error}");
            None
        }
    };
    let mut last_gpu_memory_at = std::time::Instant::now() - GPU_MEMORY_INTERVAL;
    let mut cached_gpu_memory = None;
    let mut gpu_memory_is_available = false;
    let mut previous_children = HashSet::new();

    while !stop.load(Ordering::Acquire) {
        system.refresh_processes(ProcessesToUpdate::All, true);
        let process_tree = collect_process_tree(&system, root_pid);
        let pids: HashSet<u32> = process_tree
            .iter()
            .filter_map(|pid| u32::try_from(pid.as_u32()).ok())
            .collect();
        let cpu_percent = process_tree
            .iter()
            .filter_map(|pid| system.process(*pid))
            .map(|process| process.cpu_usage())
            .sum::<f32>()
            / system.cpus().len().max(1) as f32;
        let ram_bytes = process_tree
            .iter()
            .filter_map(|pid| system.process(*pid))
            .map(|process| process.memory())
            .sum();

        let gpu_percent = match gpu_counter.as_mut() {
            Some(counter) => match counter.collect_for_processes(&pids) {
                Ok(percent) => percent,
                Err(error) => {
                    log::warn!("Could not read GPU utilization: {error}");
                    gpu_counter = None;
                    None
                }
            },
            None => None,
        };

        if last_gpu_memory_at.elapsed() >= GPU_MEMORY_INTERVAL {
            match gpu_memory_for_processes(&pids) {
                Ok(memory_bytes) => {
                    cached_gpu_memory = memory_bytes;
                    gpu_memory_is_available = true;
                }
                Err(error) => {
                    log::debug!("Per-process GPU memory is unavailable: {error}");
                    gpu_memory_is_available = false;
                    cached_gpu_memory = None;
                }
            }
            last_gpu_memory_at = std::time::Instant::now();
        }

        if pids != previous_children {
            previous_children.clone_from(&pids);
            log::debug!(
                "Resource monitor is tracking {} application processes.",
                pids.len()
            );
        }

        let metrics = ResourceMetrics {
            cpu_percent: cpu_percent.max(0.0),
            gpu_percent,
            ram_bytes,
            gpu_memory_bytes: if gpu_memory_is_available {
                cached_gpu_memory
            } else {
                None
            },
            process_count: process_tree.len(),
            updated_at_unix_ms: SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_millis() as u64,
        };
        if let Err(error) = app.emit("resource-metrics", metrics) {
            log::debug!("Could not emit resource metrics: {error}");
        }

        let elapsed = std::time::Instant::now();
        while !stop.load(Ordering::Acquire) && elapsed.elapsed() < SAMPLE_INTERVAL {
            thread::sleep(Duration::from_millis(100));
        }
    }
}

fn collect_process_tree(system: &System, root_pid: Pid) -> HashSet<Pid> {
    let mut tree = HashSet::from([root_pid]);
    loop {
        let initial_size = tree.len();
        for (pid, process) in system.processes() {
            if process
                .parent()
                .is_some_and(|parent| tree.contains(&parent))
            {
                tree.insert(*pid);
            }
        }
        if tree.len() == initial_size {
            return tree;
        }
    }
}

fn gpu_memory_for_processes(pids: &HashSet<u32>) -> Result<Option<u64>, String> {
    let device_count = hypomnesis::device_count().map_err(|error| error.to_string())?;
    if device_count == 0 {
        return Ok(None);
    }

    let mut total_bytes = 0_u64;
    let mut found_device = false;
    let mut failures = Vec::new();
    for device_index in 0..device_count {
        match hypomnesis::gpu_processes(device_index) {
            Ok(entries) => {
                found_device = true;
                total_bytes = total_bytes.saturating_add(
                    entries
                        .iter()
                        .filter(|entry| pids.contains(&entry.pid))
                        .map(|entry| entry.used_bytes)
                        .sum::<u64>(),
                );
            }
            Err(error) => {
                failures.push(format!("adapter {device_index}: {error}"));
            }
        }
    }

    if !failures.is_empty() {
        Err(format!(
            "GPU process memory was unavailable for {}.",
            failures.join("; ")
        ))
    } else if found_device {
        Ok(Some(total_bytes))
    } else {
        Err("No GPU process-memory backend could read an adapter.".to_string())
    }
}

mod gpu {
    use std::{collections::HashSet, mem::size_of, slice};
    use windows::{
        Win32::System::Performance::{
            PDH_CSTATUS_INVALID_DATA, PDH_CSTATUS_NEW_DATA, PDH_CSTATUS_VALID_DATA,
            PDH_FMT_COUNTERVALUE_ITEM_W, PDH_FMT_DOUBLE, PDH_HCOUNTER, PDH_HQUERY, PDH_MORE_DATA,
            PdhAddEnglishCounterW, PdhCloseQuery, PdhCollectQueryData,
            PdhGetFormattedCounterArrayW, PdhOpenQueryW,
        },
        core::w,
    };

    pub struct GpuEngineCounter {
        query: PDH_HQUERY,
        counter: PDH_HCOUNTER,
    }

    impl GpuEngineCounter {
        pub fn new() -> Result<Self, String> {
            let mut query = PDH_HQUERY::default();
            let open_status = unsafe { PdhOpenQueryW(None, 0, &mut query) };
            if open_status != 0 || query.is_invalid() {
                return Err(format!(
                    "PdhOpenQueryW failed with status {open_status:#x}."
                ));
            }

            let mut counter = PDH_HCOUNTER::default();
            let add_status = unsafe {
                PdhAddEnglishCounterW(
                    query,
                    w!("\\GPU Engine(*)\\Utilization Percentage"),
                    0,
                    &mut counter,
                )
            };
            if add_status != 0 {
                unsafe {
                    PdhCloseQuery(query);
                }
                return Err(format!(
                    "GPU Engine utilization counter is unavailable ({add_status:#x})."
                ));
            }

            Ok(Self { query, counter })
        }

        pub fn collect_for_processes(&self, pids: &HashSet<u32>) -> Result<Option<f32>, String> {
            let collect_status = unsafe { PdhCollectQueryData(self.query) };
            if collect_status != 0 {
                return Err(format!(
                    "PdhCollectQueryData failed with status {collect_status:#x}."
                ));
            }

            let mut buffer_bytes = 0_u32;
            let mut item_count = 0_u32;
            let size_status = unsafe {
                PdhGetFormattedCounterArrayW(
                    self.counter,
                    PDH_FMT_DOUBLE,
                    &mut buffer_bytes,
                    &mut item_count,
                    None,
                )
            };
            if size_status != PDH_MORE_DATA && size_status != 0 {
                return Err(format!("Could not size GPU counters ({size_status:#x})."));
            }
            if item_count == 0 || buffer_bytes == 0 {
                return Ok(Some(0.0));
            }

            let word_count = (buffer_bytes as usize).div_ceil(size_of::<u64>());
            let mut buffer = vec![0_u64; word_count];
            let read_status = unsafe {
                PdhGetFormattedCounterArrayW(
                    self.counter,
                    PDH_FMT_DOUBLE,
                    &mut buffer_bytes,
                    &mut item_count,
                    Some(buffer.as_mut_ptr().cast::<PDH_FMT_COUNTERVALUE_ITEM_W>()),
                )
            };
            if read_status == PDH_CSTATUS_INVALID_DATA {
                return Ok(None);
            }
            if read_status != 0 {
                return Err(format!("Could not read GPU counters ({read_status:#x})."));
            }

            let items = unsafe {
                slice::from_raw_parts(
                    buffer.as_ptr().cast::<PDH_FMT_COUNTERVALUE_ITEM_W>(),
                    item_count as usize,
                )
            };
            let mut utilization = 0.0_f64;
            for item in items {
                let name = unsafe { item.szName.to_string() }
                    .map_err(|error| format!("Invalid GPU counter instance: {error}"))?;
                let Some(pid) = process_id_from_instance(&name) else {
                    continue;
                };
                if !pids.contains(&pid)
                    || (item.FmtValue.CStatus != PDH_CSTATUS_VALID_DATA
                        && item.FmtValue.CStatus != PDH_CSTATUS_NEW_DATA)
                {
                    continue;
                }
                utilization += unsafe { item.FmtValue.Anonymous.doubleValue };
            }
            Ok(Some(utilization.clamp(0.0, 100.0) as f32))
        }
    }

    impl Drop for GpuEngineCounter {
        fn drop(&mut self) {
            unsafe {
                PdhCloseQuery(self.query);
            }
        }
    }

    fn process_id_from_instance(instance: &str) -> Option<u32> {
        let pid = instance.split("pid_").nth(1)?.split('_').next()?;
        pid.parse().ok()
    }

    #[cfg(test)]
    mod tests {
        use super::process_id_from_instance;

        #[test]
        #[ignore = "Requires Windows GPU Engine performance counters."]
        fn reads_gpu_engine_counters_for_current_process() {
            let counter = super::GpuEngineCounter::new().expect("GPU counters should initialize");
            let processes = std::collections::HashSet::from([std::process::id()]);
            let mut sample = None;
            for _ in 0..3 {
                sample = counter
                    .collect_for_processes(&processes)
                    .expect("GPU counters should return a sample");
                if sample.is_some() {
                    break;
                }
                std::thread::sleep(std::time::Duration::from_millis(100));
            }
            let utilization = sample.expect("GPU counters should become valid after startup");

            assert!((0.0..=100.0).contains(&utilization));
            println!("Current-process GPU Engine utilization: {utilization:.1}%");
        }

        #[test]
        fn parses_windows_gpu_engine_process_ids() {
            assert_eq!(
                process_id_from_instance(
                    "luid_0x00000000_0x0000aabb_phys_0_eng_0_engtype_3D_pid_1234"
                ),
                Some(1234)
            );
            assert_eq!(process_id_from_instance("engtype_3D"), None);
        }
    }
}
