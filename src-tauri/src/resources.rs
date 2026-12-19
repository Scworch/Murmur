use serde::Serialize;
use std::{
    collections::{HashMap, HashSet},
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
    pub ram_total_bytes: u64,
    pub gpu_memory_bytes: Option<u64>,
    pub gpu_memory_total_bytes: Option<u64>,
    pub process_count: usize,
    pub processes: Vec<ProcessResourceMetrics>,
    pub updated_at_unix_ms: u64,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProcessResourceMetrics {
    pub pid: u32,
    pub name: String,
    pub process_type: Option<String>,
    pub parent_pid: Option<u32>,
    pub cpu_percent: f32,
    pub gpu_percent: Option<f32>,
    pub ram_bytes: u64,
    pub gpu_memory_bytes: Option<u64>,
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
    let mut cached_gpu_memory: Option<HashMap<u32, u64>> = None;
    let mut cached_gpu_total_memory: Option<u64> = None;
    let mut previous_children = HashSet::new();

    while !stop.load(Ordering::Acquire) {
        system.refresh_processes(ProcessesToUpdate::All, true);
        system.refresh_memory();
        let process_tree = collect_process_tree(&system, root_pid);
        let pids: HashSet<u32> = process_tree
            .iter()
            .filter_map(|pid| u32::try_from(pid.as_u32()).ok())
            .collect();
        let cpu_count = system.cpus().len().max(1) as f32;
        let cpu_percent = process_tree
            .iter()
            .filter_map(|pid| system.process(*pid))
            .map(|process| process.cpu_usage())
            .sum::<f32>()
            / cpu_count;
        let ram_bytes = process_tree
            .iter()
            .filter_map(|pid| system.process(*pid))
            .map(|process| process.memory())
            .sum();

        let gpu_usage_by_pid = match gpu_counter.as_mut() {
            Some(counter) => match counter.collect_for_processes(&pids) {
                Ok(usage) => usage,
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
                Ok(memory_by_pid) => cached_gpu_memory = memory_by_pid,
                Err(error) => {
                    log::debug!("Per-process GPU memory is unavailable: {error}");
                    cached_gpu_memory = None;
                }
            }
            cached_gpu_total_memory = match gpu::total_memory_bytes() {
                Ok(memory) => Some(memory),
                Err(error) => {
                    log::debug!("Total GPU memory is unavailable: {error}");
                    None
                }
            };
            last_gpu_memory_at = std::time::Instant::now();
        }

        let gpu_percent = gpu_usage_by_pid
            .as_ref()
            .map(|usage| usage.values().sum::<f32>().clamp(0.0, 100.0));
        let gpu_memory_bytes = cached_gpu_memory.as_ref().map(|memory_by_pid| {
            let used: u64 = memory_by_pid.values().copied().sum();
            cached_gpu_total_memory.map_or(used, |total| used.min(total))
        });
        let mut processes: Vec<_> = process_tree
            .iter()
            .filter_map(|pid| {
                let pid_u32 = u32::try_from(pid.as_u32()).ok()?;
                let process = system.process(*pid)?;
                Some(ProcessResourceMetrics {
                    pid: pid_u32,
                    name: process.name().to_string_lossy().into_owned(),
                    process_type: process_type_from_command(process.cmd()),
                    parent_pid: process
                        .parent()
                        .and_then(|parent| u32::try_from(parent.as_u32()).ok()),
                    cpu_percent: (process.cpu_usage() / cpu_count).max(0.0),
                    gpu_percent: gpu_usage_by_pid
                        .as_ref()
                        .map(|usage| usage.get(&pid_u32).copied().unwrap_or(0.0)),
                    ram_bytes: process.memory(),
                    gpu_memory_bytes: cached_gpu_memory.as_ref().map(|memory_by_pid| {
                        let used = memory_by_pid.get(&pid_u32).copied().unwrap_or(0);
                        cached_gpu_total_memory.map_or(used, |total| used.min(total))
                    }),
                })
            })
            .collect();
        processes.sort_by(|left, right| {
            right
                .cpu_percent
                .total_cmp(&left.cpu_percent)
                .then_with(|| right.ram_bytes.cmp(&left.ram_bytes))
                .then_with(|| left.name.cmp(&right.name))
        });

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
            ram_total_bytes: system.total_memory(),
            gpu_memory_bytes,
            gpu_memory_total_bytes: cached_gpu_total_memory,
            process_count: process_tree.len(),
            processes,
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

fn process_type_from_command(command: &[std::ffi::OsString]) -> Option<String> {
    command.iter().find_map(|argument| {
        let argument = argument.to_string_lossy();
        argument
            .strip_prefix("--type=")
            .filter(|process_type| !process_type.is_empty())
            .map(str::to_owned)
    })
}

#[cfg(test)]
mod tests {
    use super::process_type_from_command;
    use std::ffi::OsString;

    #[test]
    fn identifies_browser_process_roles_without_exposing_command_arguments() {
        let command = [
            OsString::from("msedgewebview2.exe"),
            OsString::from("--embedded-browser-webview=1"),
            OsString::from("--type=renderer"),
        ];

        assert_eq!(
            process_type_from_command(&command),
            Some("renderer".to_string())
        );
        assert_eq!(
            process_type_from_command(&[OsString::from("murmur.exe")]),
            None
        );
    }
}

#[cfg(windows)]
fn gpu_memory_for_processes(pids: &HashSet<u32>) -> Result<Option<HashMap<u32, u64>>, String> {
    let device_count = hypomnesis::device_count().map_err(|error| error.to_string())?;
    if device_count == 0 {
        return Ok(None);
    }

    let mut memory_by_pid = HashMap::new();
    let mut selected_adapter_usage = 0_u64;
    let mut found_device = false;
    let mut failures = Vec::new();
    for device_index in 0..device_count {
        match hypomnesis::gpu_processes(device_index) {
            Ok(entries) => {
                found_device = true;
                let mut adapter_memory_by_pid = HashMap::new();
                for entry in entries.iter().filter(|entry| pids.contains(&entry.pid)) {
                    let memory = adapter_memory_by_pid.entry(entry.pid).or_insert(0_u64);
                    *memory = memory.saturating_add(entry.used_bytes);
                }
                let adapter_usage = adapter_memory_by_pid.values().copied().sum();
                if adapter_usage > selected_adapter_usage {
                    selected_adapter_usage = adapter_usage;
                    memory_by_pid = adapter_memory_by_pid;
                }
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
        Ok(Some(memory_by_pid))
    } else {
        Err("No GPU process-memory backend could read an adapter.".to_string())
    }
}

#[cfg(target_os = "linux")]
mod gpu {
    use std::{
        collections::{HashMap, HashSet},
        process::Command,
    };

    pub fn total_memory_bytes() -> Result<u64, String> {
        let output = Command::new("nvidia-smi")
            .args(["--query-gpu=memory.total", "--format=csv,noheader,nounits"])
            .output()
            .map_err(|error| format!("Could not start nvidia-smi: {error}"))?;
        if !output.status.success() {
            return Err("nvidia-smi could not read GPU memory.".to_string());
        }
        let total_mib = String::from_utf8_lossy(&output.stdout)
            .lines()
            .filter_map(|line| line.trim().parse::<u64>().ok())
            .max()
            .ok_or_else(|| "No NVIDIA GPU memory was reported.".to_string())?;
        Ok(total_mib.saturating_mul(1_000_000))
    }

    pub struct GpuEngineCounter;

    impl GpuEngineCounter {
        pub fn new() -> Result<Self, String> {
            let output = Command::new("nvidia-smi")
                .args(["--query-gpu=name", "--format=csv,noheader"])
                .output()
                .map_err(|error| format!("Could not start nvidia-smi: {error}"))?;
            if !output.status.success() || output.stdout.is_empty() {
                return Err("No NVIDIA GPU is available through nvidia-smi.".to_string());
            }
            Ok(Self)
        }

        pub fn collect_for_processes(
            &self,
            pids: &HashSet<u32>,
        ) -> Result<Option<HashMap<u32, f32>>, String> {
            let output = Command::new("nvidia-smi")
                .args(["pmon", "-c", "1", "-s", "u"])
                .output()
                .map_err(|error| format!("Could not read NVIDIA process utilization: {error}"))?;
            if !output.status.success() {
                return Err("nvidia-smi could not read per-process GPU utilization.".to_string());
            }
            let mut usage_by_pid = HashMap::new();
            for line in String::from_utf8_lossy(&output.stdout).lines() {
                let columns: Vec<_> = line.split_whitespace().collect();
                if columns.len() < 4 {
                    continue;
                }
                let (Ok(pid), Ok(utilization)) =
                    (columns[1].parse::<u32>(), columns[3].parse::<f32>())
                else {
                    continue;
                };
                if pids.contains(&pid) {
                    *usage_by_pid.entry(pid).or_insert(0.0) += utilization;
                }
            }
            Ok(Some(
                usage_by_pid
                    .into_iter()
                    .map(|(pid, utilization)| (pid, utilization.clamp(0.0, 100.0)))
                    .collect(),
            ))
        }
    }
}

#[cfg(target_os = "linux")]
fn gpu_memory_for_processes(pids: &HashSet<u32>) -> Result<Option<HashMap<u32, u64>>, String> {
    let output = std::process::Command::new("nvidia-smi")
        .args([
            "--query-compute-apps=pid,used_gpu_memory",
            "--format=csv,noheader,nounits",
        ])
        .output()
        .map_err(|error| format!("Could not read NVIDIA process memory: {error}"))?;
    if !output.status.success() {
        return Err("nvidia-smi could not read per-process GPU memory.".to_string());
    }

    let mut memory_by_pid = HashMap::new();
    for line in String::from_utf8_lossy(&output.stdout).lines() {
        let Some((pid, memory)) = line.split_once(',') else {
            continue;
        };
        let (Ok(pid), Ok(memory_mib)) = (pid.trim().parse::<u32>(), memory.trim().parse::<u64>())
        else {
            continue;
        };
        if pids.contains(&pid) {
            *memory_by_pid.entry(pid).or_insert(0_u64) += memory_mib.saturating_mul(1_000_000);
        }
    }
    Ok(Some(memory_by_pid))
}

#[cfg(windows)]
mod gpu {
    use std::{
        collections::{HashMap, HashSet},
        mem::size_of,
        slice,
    };
    use windows::{
        Win32::Graphics::Dxgi::{CreateDXGIFactory1, IDXGIFactory1},
        Win32::System::Performance::{
            PDH_CSTATUS_INVALID_DATA, PDH_CSTATUS_NEW_DATA, PDH_CSTATUS_VALID_DATA,
            PDH_FMT_COUNTERVALUE_ITEM_W, PDH_FMT_DOUBLE, PDH_HCOUNTER, PDH_HQUERY, PDH_MORE_DATA,
            PdhAddEnglishCounterW, PdhCloseQuery, PdhCollectQueryData,
            PdhGetFormattedCounterArrayW, PdhOpenQueryW,
        },
        core::w,
    };

    pub fn total_memory_bytes() -> Result<u64, String> {
        let factory: IDXGIFactory1 = unsafe { CreateDXGIFactory1() }
            .map_err(|error| format!("Could not enumerate display adapters: {error}"))?;
        let mut total_bytes = 0_u64;
        let mut index = 0_u32;
        loop {
            let adapter = match unsafe { factory.EnumAdapters1(index) } {
                Ok(adapter) => adapter,
                Err(_) => break,
            };
            let description = unsafe { adapter.GetDesc1() }
                .map_err(|error| format!("Could not read adapter memory: {error}"))?;
            total_bytes = total_bytes.max(description.DedicatedVideoMemory as u64);
            index = index.saturating_add(1);
        }

        let reported_bytes = nvidia_smi_total_memory_bytes().unwrap_or(total_bytes);
        if reported_bytes == 0 {
            Err("No dedicated GPU memory was reported by the display adapters.".to_string())
        } else {
            Ok(reported_bytes)
        }
    }

    fn nvidia_smi_total_memory_bytes() -> Option<u64> {
        let mut command = std::process::Command::new("nvidia-smi");
        command.args(["--query-gpu=memory.total", "--format=csv,noheader,nounits"]);
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x08000000);
        }
        let output = command.output().ok()?;
        if !output.status.success() {
            return None;
        }
        String::from_utf8_lossy(&output.stdout)
            .lines()
            .filter_map(|line| line.trim().parse::<u64>().ok())
            .max()
            .map(|mib| mib.saturating_mul(1_000_000))
    }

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

        pub fn collect_for_processes(
            &self,
            pids: &HashSet<u32>,
        ) -> Result<Option<HashMap<u32, f32>>, String> {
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
                return Ok(Some(HashMap::new()));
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
            let mut utilization_by_pid = HashMap::new();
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
                let utilization = unsafe { item.FmtValue.Anonymous.doubleValue };
                let process_utilization = utilization_by_pid.entry(pid).or_insert(0.0_f64);
                *process_utilization += utilization;
            }
            Ok(Some(
                utilization_by_pid
                    .into_iter()
                    .map(|(pid, utilization)| (pid, utilization.clamp(0.0, 100.0) as f32))
                    .collect(),
            ))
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
            let utilization = sample
                .expect("GPU counters should become valid after startup")
                .values()
                .sum::<f32>()
                .clamp(0.0, 100.0);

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
