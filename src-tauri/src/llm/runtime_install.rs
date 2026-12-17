use super::provider::{LlmProviderKind, agent};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs::{self, OpenOptions};
use std::io::{Read, Write};
use std::path::{Component, Path, PathBuf};
use std::process::{Command, Stdio};
use std::thread;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeInstallStatus {
    pub provider: LlmProviderKind,
    pub installed: bool,
    pub running: bool,
    pub executable_path: Option<String>,
    pub detail: String,
}

#[derive(Deserialize)]
struct GithubAsset {
    name: String,
    size: u64,
    #[serde(default)]
    digest: Option<String>,
    browser_download_url: String,
}

#[derive(Deserialize)]
struct GithubRelease {
    #[serde(default)]
    tag_name: String,
    #[serde(default)]
    assets: Vec<GithubAsset>,
}

pub fn get_llm_runtime_status(
    app: AppHandle,
    provider: LlmProviderKind,
    endpoint: String,
) -> Result<RuntimeInstallStatus, String> {
    let running = match provider {
        LlmProviderKind::Ollama => agent()
            .get(format!("{}/api/tags", endpoint.trim_end_matches('/')))
            .call()
            .is_ok(),
        LlmProviderKind::LlamaCpp => {
            let endpoint = endpoint.trim_end_matches('/');
            agent()
                .get(format!("{endpoint}/models"))
                .call()
                .or_else(|_| agent().get(format!("{endpoint}/v1/models")).call())
                .is_ok()
        }
    };
    let executable_path = match provider {
        LlmProviderKind::Ollama => find_ollama_executable(),
        LlmProviderKind::LlamaCpp => find_llama_server(&app),
    };
    let installed = executable_path
        .as_ref()
        .is_some_and(|path| Path::new(path).is_file());
    let detail = if running {
        "Runtime is running and responding locally.".to_string()
    } else if installed {
        "Runtime is installed but not currently responding.".to_string()
    } else {
        "Runtime is not installed.".to_string()
    };
    Ok(RuntimeInstallStatus {
        provider,
        installed,
        running,
        executable_path: executable_path.map(|path| path.to_string_lossy().into_owned()),
        detail,
    })
}

pub fn install_llm_runtime(
    app: AppHandle,
    provider: LlmProviderKind,
) -> Result<RuntimeInstallStatus, String> {
    match provider {
        LlmProviderKind::Ollama => install_ollama(&app),
        LlmProviderKind::LlamaCpp => install_llama_cpp(&app),
    }
}

pub fn start_llm_runtime(
    app: AppHandle,
    provider: LlmProviderKind,
    endpoint: String,
    directories: Vec<String>,
) -> Result<RuntimeInstallStatus, String> {
    if provider != LlmProviderKind::LlamaCpp {
        return Err(
            "Starting an installed runtime from Murmur is supported for llama.cpp only."
                .to_string(),
        );
    }

    let endpoint = super::provider::validate_local_endpoint(&endpoint)?;
    let current = get_llm_runtime_status(app.clone(), provider, endpoint.clone())?;
    if current.running {
        return Ok(current);
    }
    let executable = current.executable_path.map(PathBuf::from).ok_or_else(|| {
        "llama-server.exe was not found. Install llama.cpp or add its folder to PATH.".to_string()
    })?;
    let (models, _) = super::gguf::scan_directories(&directories);
    let model_directory = models
        .iter()
        .filter_map(|model| model.path.as_deref())
        .filter_map(|path| Path::new(path).parent())
        .find(|directory| directory.is_dir())
        .ok_or_else(|| {
            "No valid GGUF models were found in the selected search folders.".to_string()
        })?;
    let port = local_endpoint_port(&endpoint)?;
    let mut command = Command::new(&executable);
    command
        .arg("--host")
        .arg("127.0.0.1")
        .arg("--port")
        .arg(port.to_string())
        .arg("--models-dir")
        .arg(model_directory)
        .arg("--models-max")
        .arg("1")
        .arg("--no-ui")
        .arg("--no-models-autoload")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .current_dir(executable.parent().unwrap_or(Path::new(".")));
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    let mut process = command
        .spawn()
        .map_err(|error| format!("Could not start llama.cpp server: {error}"))?;

    let deadline = Instant::now() + Duration::from_secs(20);
    while Instant::now() < deadline {
        if llama_server_responds(&endpoint) {
            return get_llm_runtime_status(app, provider, endpoint);
        }
        let process_status = match process.try_wait() {
            Ok(status) => status,
            Err(error) => {
                if let Err(kill_error) = process.kill() {
                    log::warn!("Could not stop the unresponsive llama.cpp process: {kill_error}");
                }
                if let Err(wait_error) = process.wait() {
                    log::warn!("Could not reap the llama.cpp process: {wait_error}");
                }
                return Err(format!(
                    "Could not check the llama.cpp server process: {error}"
                ));
            }
        };
        if let Some(status) = process_status {
            return Err(format!(
                "llama.cpp server exited before becoming ready ({status}). Check that the selected folder contains a supported GGUF model."
            ));
        }
        thread::sleep(Duration::from_millis(300));
    }

    if let Err(error) = process.kill() {
        log::warn!("Could not stop the llama.cpp process after startup timed out: {error}");
    }
    if let Err(error) = process.wait() {
        log::warn!("Could not reap the llama.cpp process after startup timed out: {error}");
    }
    Err(format!(
        "llama.cpp server did not respond at {endpoint} within 20 seconds. Check its model files and port."
    ))
}

fn install_ollama(app: &AppHandle) -> Result<RuntimeInstallStatus, String> {
    if cfg!(not(windows)) {
        return Err(
            "Automatic runtime installation is currently supported only on Windows.".to_string(),
        );
    }
    if let Some(executable) = find_ollama_executable() {
        if executable.is_file() {
            return get_llm_runtime_status(
                app.clone(),
                LlmProviderKind::Ollama,
                "http://127.0.0.1:11434".to_string(),
            );
        }
    }

    let download_dir = app
        .path()
        .app_local_data_dir()
        .map_err(|error| format!("Could not resolve Murmur's local data directory: {error}"))?
        .join("runtime-installers");
    fs::create_dir_all(&download_dir)
        .map_err(|error| format!("Could not create the runtime installer directory: {error}"))?;
    let free_bytes = fs2::available_space(&download_dir)
        .map_err(|error| format!("Could not check free disk space: {error}"))?;
    if free_bytes < 512 * 1024 * 1024 {
        return Err(
            "Not enough disk space to download the Ollama installer (512 MiB required)."
                .to_string(),
        );
    }
    let installer = download_dir.join("OllamaSetup.exe");
    if installer.exists() {
        fs::remove_file(&installer)
            .map_err(|error| format!("Could not replace the previous Ollama installer: {error}"))?;
    }
    let response = agent()
        .get("https://ollama.com/download/OllamaSetup.exe")
        .call()
        .map_err(|error| format!("Could not download the official Ollama installer: {error}"))?;
    let mut reader = response.into_body().into_reader();
    let mut output = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&installer)
        .map_err(|error| format!("Could not create the Ollama installer: {error}"))?;
    let mut buffer = vec![0_u8; 1024 * 1024];
    let mut received = 0_u64;
    let mut last_emit = Instant::now();
    loop {
        let count = reader
            .read(&mut buffer)
            .map_err(|error| format!("Could not read the Ollama installer: {error}"))?;
        if count == 0 {
            break;
        }
        output
            .write_all(&buffer[..count])
            .map_err(|error| format!("Could not write the Ollama installer: {error}"))?;
        received = received.saturating_add(count as u64);
        if last_emit.elapsed() >= Duration::from_millis(400) {
            emit_install_progress(
                app,
                LlmProviderKind::Ollama,
                "downloading",
                received,
                None,
                None,
            );
            last_emit = Instant::now();
        }
    }
    output
        .sync_all()
        .map_err(|error| format!("Could not flush the Ollama installer: {error}"))?;
    if received < 1_000_000 {
        let _ = fs::remove_file(&installer);
        return Err("The downloaded Ollama installer is unexpectedly small.".to_string());
    }

    emit_install_progress(
        app,
        LlmProviderKind::Ollama,
        "launching",
        received,
        Some(received),
        None,
    );
    let result = Command::new(&installer)
        .spawn()
        .map_err(|error| format!("Could not launch the Ollama installer: {error}"))?;
    let result_status = RuntimeInstallStatus {
        provider: LlmProviderKind::Ollama,
        installed: find_ollama_executable().is_some(),
        running: false,
        executable_path: find_ollama_executable().map(|path| path.to_string_lossy().into_owned()),
        detail: format!(
            "Ollama installer launched (process {}). Complete installation in the installer window; Murmur will refresh the runtime status after it is available.",
            result.id()
        ),
    };
    Ok(result_status)
}

fn install_llama_cpp(app: &AppHandle) -> Result<RuntimeInstallStatus, String> {
    if cfg!(not(windows)) {
        return Err(
            "Automatic llama.cpp installation is currently supported only on Windows.".to_string(),
        );
    }
    if let Some(executable) = find_llama_server(app) {
        if executable.is_file() {
            return get_llm_runtime_status(
                app.clone(),
                LlmProviderKind::LlamaCpp,
                "http://127.0.0.1:8080".to_string(),
            );
        }
    }

    let response = agent()
        .get("https://api.github.com/repos/ggml-org/llama.cpp/releases?per_page=10")
        .header("Accept", "application/vnd.github+json")
        .header("X-Github-Api-Version", "2022-11-28")
        .call()
        .map_err(|error| format!("Could not read llama.cpp releases: {error}"))?;
    let mut release_text = String::new();
    response
        .into_body()
        .into_reader()
        .read_to_string(&mut release_text)
        .map_err(|error| format!("Could not read llama.cpp release metadata: {error}"))?;
    let releases: Vec<GithubRelease> = serde_json::from_str(&release_text)
        .map_err(|error| format!("llama.cpp returned invalid release metadata: {error}"))?;

    let (asset, tag) = select_llama_asset(&releases).ok_or_else(|| {
        "No Windows CPU binary archive was found in recent llama.cpp releases.".to_string()
    })?;

    let install_dir = app
        .path()
        .app_local_data_dir()
        .map_err(|error| format!("Could not resolve Murmur's local data directory: {error}"))?
        .join("llama.cpp")
        .join(tag.trim_start_matches('v'));
    if install_dir.exists() {
        fs::remove_dir_all(&install_dir).map_err(|error| {
            format!("Could not replace the previous llama.cpp installation: {error}")
        })?;
    }
    fs::create_dir_all(&install_dir).map_err(|error| {
        format!("Could not create the llama.cpp installation directory: {error}")
    })?;

    let free_bytes = fs2::available_space(&install_dir)
        .map_err(|error| format!("Could not check free disk space: {error}"))?;
    let required_bytes = asset.size.saturating_add(512 * 1024 * 1024);
    if free_bytes < required_bytes {
        return Err(format!(
            "Not enough disk space for llama.cpp: need {:.1} GiB including a safety margin; {:.1} GiB is available.",
            required_bytes as f64 / 1_073_741_824.0,
            free_bytes as f64 / 1_073_741_824.0
        ));
    }

    let download_dir = install_dir
        .parent()
        .and_then(Path::parent)
        .unwrap_or(&install_dir)
        .join("runtime-installers");
    fs::create_dir_all(&download_dir)
        .map_err(|error| format!("Could not create the llama.cpp download directory: {error}"))?;
    let archive = download_dir.join(&asset.name);
    if archive.exists() {
        fs::remove_file(&archive).map_err(|error| {
            format!("Could not replace the previous llama.cpp archive: {error}")
        })?;
    }
    download_github_asset(
        app,
        &asset.browser_download_url,
        &archive,
        asset.size,
        LlmProviderKind::LlamaCpp,
    )?;
    verify_github_digest(&archive, asset.digest.as_deref())?;

    extract_zip_archive(&archive, &install_dir)
        .map_err(|error| format!("Could not install llama.cpp: {error}"))?;
    let _ = fs::remove_file(&archive);

    let executable = find_llama_server_in_dir(&install_dir).ok_or_else(|| {
        "llama.cpp archive installed but llama-server.exe was not found.".to_string()
    })?;
    emit_install_progress(
        app,
        LlmProviderKind::LlamaCpp,
        "installed",
        asset.size,
        Some(asset.size),
        None,
    );
    Ok(RuntimeInstallStatus {
        provider: LlmProviderKind::LlamaCpp,
        installed: executable.is_file(),
        running: false,
        executable_path: Some(executable.to_string_lossy().into_owned()),
        detail: format!("llama.cpp {tag} installed locally."),
    })
}

fn download_github_asset(
    app: &AppHandle,
    url: &str,
    destination: &Path,
    expected_size: u64,
    provider: LlmProviderKind,
) -> Result<(), String> {
    let response = agent()
        .get(url)
        .call()
        .map_err(|error| format!("Could not download the llama.cpp archive: {error}"))?;
    let mut reader = response.into_body().into_reader();
    let mut output = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(destination)
        .map_err(|error| format!("Could not create the llama.cpp archive: {error}"))?;
    let mut buffer = vec![0_u8; 1024 * 1024];
    let mut received = 0_u64;
    let mut last_emit = Instant::now();
    loop {
        let count = reader
            .read(&mut buffer)
            .map_err(|error| format!("Could not read the llama.cpp archive: {error}"))?;
        if count == 0 {
            break;
        }
        output
            .write_all(&buffer[..count])
            .map_err(|error| format!("Could not write the llama.cpp archive: {error}"))?;
        received = received.saturating_add(count as u64);
        if last_emit.elapsed() >= Duration::from_millis(400) {
            emit_install_progress(
                app,
                provider,
                "downloading",
                received,
                Some(expected_size),
                None,
            );
            last_emit = Instant::now();
        }
    }
    output
        .sync_all()
        .map_err(|error| format!("Could not flush the llama.cpp archive: {error}"))?;
    if received != expected_size {
        let _ = fs::remove_file(destination);
        return Err(format!(
            "llama.cpp download size mismatch: expected {} bytes, received {}.",
            expected_size, received
        ));
    }
    emit_install_progress(
        app,
        provider,
        "verifying",
        received,
        Some(expected_size),
        None,
    );
    Ok(())
}

fn verify_github_digest(path: &Path, digest: Option<&str>) -> Result<(), String> {
    let Some(digest) = digest else {
        return Ok(());
    };
    let expected = digest
        .strip_prefix("sha256:")
        .unwrap_or(digest)
        .to_ascii_lowercase();
    if expected.len() != 64 {
        return Err("llama.cpp release metadata contained an invalid SHA-256 digest.".to_string());
    }
    let bytes =
        fs::read(path).map_err(|error| format!("Could not verify llama.cpp archive: {error}"))?;
    let actual = format!("{:x}", Sha256::digest(&bytes));
    if actual != expected {
        let _ = fs::remove_file(path);
        return Err("llama.cpp archive failed its SHA-256 integrity check.".to_string());
    }
    Ok(())
}

fn extract_zip_archive(archive: &Path, destination: &Path) -> Result<(), String> {
    let file = std::fs::File::open(archive)
        .map_err(|error| format!("Could not open llama.cpp archive: {error}"))?;
    let mut zip = zip::ZipArchive::new(file)
        .map_err(|error| format!("llama.cpp release is not a valid ZIP archive: {error}"))?;
    let mut extracted_bytes = 0_u64;
    for index in 0..zip.len() {
        let mut entry = zip
            .by_index(index)
            .map_err(|error| format!("Could not read llama.cpp archive entry: {error}"))?;
        if entry
            .unix_mode()
            .is_some_and(|mode| mode & 0o170000 == 0o120000)
        {
            return Err("llama.cpp archive contains a symbolic-link entry.".to_string());
        }
        let Some(relative) = entry.enclosed_name() else {
            return Err("llama.cpp archive contains an unsafe path.".to_string());
        };
        if relative
            .components()
            .any(|component| matches!(component, Component::ParentDir))
        {
            return Err("llama.cpp archive contains a parent-directory path.".to_string());
        }
        let target = destination.join(relative);
        if entry.is_dir() {
            fs::create_dir_all(&target)
                .map_err(|error| format!("Could not create llama.cpp directory: {error}"))?;
            continue;
        }
        if let Some(parent) = target.parent() {
            fs::create_dir_all(parent)
                .map_err(|error| format!("Could not create llama.cpp target directory: {error}"))?;
        }
        extracted_bytes = extracted_bytes.saturating_add(entry.size());
        if extracted_bytes > 2 * 1024 * 1024 * 1024 {
            return Err("llama.cpp archive exceeds the 2 GiB extraction limit.".to_string());
        }
        let mut output = OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(true)
            .open(&target)
            .map_err(|error| format!("Could not extract llama.cpp file: {error}"))?;
        std::io::copy(&mut entry, &mut output)
            .map_err(|error| format!("Could not extract llama.cpp file: {error}"))?;
    }
    Ok(())
}

fn find_ollama_executable() -> Option<PathBuf> {
    let local_app_data = std::env::var_os("LOCALAPPDATA").map(PathBuf::from);
    let candidates = [
        local_app_data
            .as_ref()
            .map(|path| path.join("Programs").join("Ollama").join("ollama.exe")),
        local_app_data
            .as_ref()
            .map(|path| path.join("Programs").join("Ollama").join("ollama app.exe")),
        std::env::var_os("PATH").and_then(|paths| {
            std::env::split_paths(&paths).find_map(|directory| {
                let candidate = directory.join("ollama.exe");
                candidate.is_file().then_some(candidate)
            })
        }),
    ];
    candidates.into_iter().flatten().find(|path| path.is_file())
}

fn find_llama_server(app: &AppHandle) -> Option<PathBuf> {
    let bundled = app
        .path()
        .app_local_data_dir()
        .ok()
        .and_then(|directory| find_llama_server_in_dir(&directory.join("llama.cpp")));
    bundled.or_else(|| {
        std::env::var_os("PATH").and_then(|paths| {
            std::env::split_paths(&paths).find_map(|directory| {
                let candidate = directory.join("llama-server.exe");
                candidate.is_file().then_some(candidate)
            })
        })
    })
}

fn find_llama_server_in_dir(directory: &Path) -> Option<PathBuf> {
    let mut candidates = vec![directory.join("llama-server.exe")];
    if directory.is_dir() {
        candidates.extend(
            fs::read_dir(directory)
                .ok()?
                .filter_map(Result::ok)
                .flat_map(|entry| {
                    let path = entry.path();
                    let mut nested = Vec::new();
                    if path.is_dir() {
                        nested.push(path.join("llama-server.exe"));
                        nested.push(path.join("bin").join("llama-server.exe"));
                    }
                    nested
                }),
        );
    }
    candidates.into_iter().find(|path| path.is_file())
}

fn emit_install_progress(
    app: &AppHandle,
    provider: LlmProviderKind,
    status: &str,
    completed: u64,
    total: Option<u64>,
    error: Option<&str>,
) {
    let payload = serde_json::json!({
        "provider": provider,
        "status": status,
        "completed": completed,
        "total": total,
        "error": error,
    });
    if let Err(error) = app.emit("llm-runtime-install-progress", payload) {
        log::error!("Could not report local runtime installation progress: {error}");
    }
}

fn llama_server_responds(endpoint: &str) -> bool {
    let endpoint = endpoint.trim_end_matches('/');
    agent()
        .get(format!("{endpoint}/models"))
        .call()
        .or_else(|_| agent().get(format!("{endpoint}/v1/models")).call())
        .is_ok()
}

fn local_endpoint_port(endpoint: &str) -> Result<u16, String> {
    let authority = endpoint
        .strip_prefix("http://")
        .ok_or_else(|| "The llama.cpp address must use http://.".to_string())?;
    let port = if authority.starts_with('[') {
        authority
            .split_once(']')
            .and_then(|(_, remainder)| remainder.strip_prefix(':'))
    } else {
        authority.rsplit_once(':').map(|(_, port)| port)
    };
    port.unwrap_or("80")
        .parse::<u16>()
        .map_err(|_| "The llama.cpp address has an invalid port.".to_string())
}

fn select_llama_asset(releases: &[GithubRelease]) -> Option<(&GithubAsset, &str)> {
    for release in releases {
        if let Some(asset) = release.assets.iter().find(|asset| {
            asset
                .name
                .to_ascii_lowercase()
                .contains("-bin-win-cpu-x64.zip")
        }) {
            return Some((asset, &release.tag_name));
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    fn asset(name: &str) -> GithubAsset {
        GithubAsset {
            name: name.to_string(),
            size: 1024,
            digest: Some("sha256:".to_string()),
            browser_download_url: "https://github.com/example/archive.zip".to_string(),
        }
    }

    #[test]
    fn selects_windows_cpu_llama_archive() {
        let releases = vec![GithubRelease {
            tag_name: "b1234".to_string(),
            assets: vec![
                asset("llama-b1234-bin-win-cuda-x64.zip"),
                asset("llama-b1234-bin-win-cpu-x64.zip"),
            ],
        }];
        let (selected, tag) = select_llama_asset(&releases).unwrap();
        assert_eq!(selected.name, "llama-b1234-bin-win-cpu-x64.zip");
        assert_eq!(tag, "b1234");
    }

    #[test]
    fn ignores_releases_without_windows_archive() {
        let releases = vec![GithubRelease {
            tag_name: "b1234".to_string(),
            assets: vec![asset("llama-b1234-bin-macos-arm64.zip")],
        }];
        assert!(select_llama_asset(&releases).is_none());
    }

    #[test]
    fn extracts_ports_from_ipv4_and_ipv6_loopback_endpoints() {
        assert_eq!(local_endpoint_port("http://127.0.0.1:8080").unwrap(), 8080);
        assert_eq!(local_endpoint_port("http://[::1]:9090").unwrap(), 9090);
        assert_eq!(local_endpoint_port("http://localhost").unwrap(), 80);
    }
}
