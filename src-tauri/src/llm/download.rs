use crate::llm::provider::agent;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::fs::{self, OpenOptions};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};

struct CatalogFile {
    id: &'static str,
    repository: &'static str,
    quantization: &'static str,
}

const CATALOG_FILES: &[CatalogFile] = &[
    CatalogFile {
        id: "qwen3-06b",
        repository: "Qwen/Qwen3-0.6B-GGUF",
        quantization: "Q8_0",
    },
    CatalogFile {
        id: "qwen3-17b",
        repository: "Qwen/Qwen3-1.7B-GGUF",
        quantization: "Q8_0",
    },
    CatalogFile {
        id: "qwen3-4b",
        repository: "unsloth/Qwen3-4B-Instruct-2507-GGUF",
        quantization: "Q4_K_M",
    },
    CatalogFile {
        id: "gemma3n-e2b",
        repository: "unsloth/gemma-3n-E2B-it-GGUF",
        quantization: "Q4_K_M",
    },
    CatalogFile {
        id: "gemma3n-e4b",
        repository: "unsloth/gemma-3n-E4B-it-GGUF",
        quantization: "Q4_K_M",
    },
    CatalogFile {
        id: "qwen3-8b",
        repository: "Qwen/Qwen3-8B-GGUF",
        quantization: "Q4_K_M",
    },
    CatalogFile {
        id: "qwen3-14b",
        repository: "Qwen/Qwen3-14B-GGUF",
        quantization: "Q4_K_M",
    },
    CatalogFile {
        id: "qwen3-30b",
        repository: "unsloth/Qwen3-30B-A3B-Instruct-2507-GGUF",
        quantization: "Q4_K_M",
    },
];

pub fn download_catalog_model(
    app: &AppHandle,
    model_id: &str,
    directory: &Path,
) -> Result<PathBuf, String> {
    let catalog_file = CATALOG_FILES
        .iter()
        .find(|model| model.id == model_id)
        .ok_or_else(|| {
            "The requested model is not in Murmur's verified download catalog.".to_string()
        })?;
    let directory = directory
        .canonicalize()
        .map_err(|error| format!("Could not resolve the selected download directory: {error}"))?;
    if !directory.is_dir() {
        return Err("The selected model download location is not a directory.".to_string());
    }

    let metadata_url = format!(
        "https://huggingface.co/api/models/{}/tree/main?recursive=false",
        catalog_file.repository
    );
    let response = agent()
        .get(&metadata_url)
        .call()
        .map_err(|error| format!("Could not read the public model file catalog: {error}"))?;
    let mut metadata_text = String::new();
    response
        .into_body()
        .into_reader()
        .read_to_string(&mut metadata_text)
        .map_err(|error| format!("Could not read model file metadata: {error}"))?;
    let files: Vec<Value> = serde_json::from_str(&metadata_text)
        .map_err(|error| format!("The model host returned invalid file metadata: {error}"))?;
    let file = files
        .iter()
        .find(|file| {
            file["type"].as_str() == Some("file")
                && file["path"].as_str().is_some_and(|path| {
                    path.ends_with(".gguf")
                        && path
                            .to_ascii_uppercase()
                            .contains(catalog_file.quantization)
                })
        })
        .ok_or_else(|| {
            format!(
                "The catalog's {} file was not found in {}.",
                catalog_file.quantization, catalog_file.repository
            )
        })?;
    let filename = file["path"]
        .as_str()
        .and_then(|path| Path::new(path).file_name())
        .and_then(|name| name.to_str())
        .ok_or_else(|| "The model host returned an invalid GGUF filename.".to_string())?;
    if filename.contains('/')
        || filename.contains('\\')
        || !filename.to_ascii_lowercase().ends_with(".gguf")
    {
        return Err("The model host returned an unsafe GGUF filename.".to_string());
    }
    let expected_size = file["size"]
        .as_u64()
        .ok_or_else(|| "The model host did not report the GGUF file size.".to_string())?;
    let expected_hash = file["lfs"]["oid"]
        .as_str()
        .and_then(|value| value.strip_prefix("sha256:").or(Some(value)))
        .ok_or_else(|| "The model host did not provide a SHA-256 checksum.".to_string())?;
    if expected_hash.len() != 64 || !expected_hash.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Err("The model host provided an invalid SHA-256 checksum.".to_string());
    }
    let free_bytes = fs2::available_space(&directory)
        .map_err(|error| format!("Could not read free space in the selected directory: {error}"))?;
    let required_bytes = expected_size.saturating_add(512 * 1024 * 1024);
    if free_bytes < required_bytes {
        return Err(format!(
            "Not enough free space for {filename}: need {:.1} GiB including a safety margin; {:.1} GiB is available.",
            required_bytes as f64 / 1_073_741_824.0,
            free_bytes as f64 / 1_073_741_824.0
        ));
    }

    let destination = directory.join(filename);
    if destination.exists() {
        return Err(format!(
            "The destination already contains {filename}; Murmur will not overwrite existing files."
        ));
    }
    let temporary_path = directory.join(format!("{filename}.murmur-download"));
    let mut output = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&temporary_path)
        .map_err(|error| format!("Could not create a temporary GGUF download file: {error}"))?;

    let download_url = format!(
        "https://huggingface.co/{}/resolve/main/{}",
        catalog_file.repository, filename
    );
    let download_result = (|| {
        let response = agent().get(&download_url).call().map_err(|error| {
            format!("Could not download the GGUF model from Hugging Face: {error}")
        })?;
        let mut reader = response.into_body().into_reader();
        let mut hasher = Sha256::new();
        let mut buffer = vec![0_u8; 1024 * 1024];
        let mut received = 0_u64;
        let mut last_update = Instant::now();
        loop {
            let count = reader
                .read(&mut buffer)
                .map_err(|error| format!("Could not read the GGUF download: {error}"))?;
            if count == 0 {
                break;
            }
            output
                .write_all(&buffer[..count])
                .map_err(|error| format!("Could not write the GGUF model file: {error}"))?;
            hasher.update(&buffer[..count]);
            received = received.saturating_add(count as u64);
            if last_update.elapsed() >= Duration::from_millis(500) {
                emit_progress(app, model_id, received, expected_size);
                last_update = Instant::now();
            }
        }
        output
            .sync_all()
            .map_err(|error| format!("Could not flush the downloaded GGUF model: {error}"))?;
        if received != expected_size {
            return Err(format!(
                "The downloaded GGUF size did not match the model catalog: expected {expected_size} bytes, received {received}."
            ));
        }
        let actual_hash = format!("{:x}", hasher.finalize());
        if !actual_hash.eq_ignore_ascii_case(expected_hash) {
            return Err("The downloaded GGUF failed its SHA-256 integrity check.".to_string());
        }
        fs::rename(&temporary_path, &destination)
            .map_err(|error| format!("Could not install the verified GGUF model: {error}"))?;
        emit_progress(app, model_id, expected_size, expected_size);
        Ok(())
    })();

    if download_result.is_err() {
        drop(output);
        if let Err(error) = fs::remove_file(&temporary_path) {
            if error.kind() != std::io::ErrorKind::NotFound {
                log::warn!("Could not remove an incomplete GGUF download: {error}");
            }
        }
    }
    download_result.map(|()| destination)
}

fn emit_progress(app: &AppHandle, model: &str, completed: u64, total: u64) {
    if let Err(error) = app.emit(
        "llm-download-progress",
        serde_json::json!({
            "provider": "llamaCpp",
            "model": model,
            "progress": {
                "status": "downloading",
                "completed": completed,
                "total": total
            }
        }),
    ) {
        log::error!("Could not report GGUF download progress: {error}");
    }
}
