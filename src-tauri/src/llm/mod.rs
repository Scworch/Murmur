mod download;
mod gguf;
mod llama_cpp;
mod ollama;
mod provider;
mod runtime_install;

use provider::LlmProvider;
pub use provider::{
    LlmDiscovery, LlmGenerationOptions, LlmModel, LlmProviderKind, ModelStorageStatus,
};
pub use runtime_install::RuntimeInstallStatus;
use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Emitter};

pub(crate) fn create_provider(
    provider: LlmProviderKind,
    endpoint: &str,
) -> Result<Box<dyn LlmProvider>, String> {
    match provider {
        LlmProviderKind::Ollama => Ok(Box::new(ollama::OllamaProvider::new(endpoint)?)),
        LlmProviderKind::LlamaCpp => Ok(Box::new(llama_cpp::LlamaCppProvider::new(endpoint)?)),
    }
}

fn merge_llama_cpp_models(
    mut runtime_models: Vec<LlmModel>,
    local_models: Vec<LlmModel>,
) -> Vec<LlmModel> {
    let mut unmatched_local_models = Vec::new();
    for local in local_models {
        let matched = runtime_models.iter().position(|model| {
            (model.path.is_some() && model.path == local.path)
                || model.id.eq_ignore_ascii_case(&local.name)
                || Path::new(&model.id)
                    .file_name()
                    .and_then(|name| name.to_str())
                    .is_some_and(|name| name.eq_ignore_ascii_case(&local.name))
        });
        if let Some(index) = matched {
            let runtime_model = &mut runtime_models[index];
            runtime_model.name = local.name;
            runtime_model.path = local.path;
            runtime_model.size_bytes = local.size_bytes.or(runtime_model.size_bytes);
            runtime_model.format = local.format.or_else(|| runtime_model.format.take());
            runtime_model.family = local.family.or_else(|| runtime_model.family.take());
            runtime_model.parameter_size = local
                .parameter_size
                .or_else(|| runtime_model.parameter_size.take());
            runtime_model.quantization = local
                .quantization
                .or_else(|| runtime_model.quantization.take());
            runtime_model.context_length = local.context_length.or(runtime_model.context_length);
            runtime_model.compatibility_detail =
                "Indexed by the connected llama.cpp router.".to_string();
        } else {
            unmatched_local_models.push(local);
        }
    }
    runtime_models.extend(unmatched_local_models);
    runtime_models
}

#[tauri::command]
pub fn discover_llm_models(
    provider: LlmProviderKind,
    endpoint: String,
    directories: Vec<String>,
) -> Result<LlmDiscovery, String> {
    let (mut local_models, scan_errors) = gguf::scan_directories(&directories);
    let runtime = create_provider(provider, &endpoint)?;
    let (runtime_available, runtime_detail, runtime_models) = match runtime.check_connection() {
        Ok(detail) => match runtime.list_models() {
            Ok(models) => (true, detail, models),
            Err(error) => (false, error, Vec::new()),
        },
        Err(error) => (false, error, Vec::new()),
    };

    let runtime_models = match provider {
        LlmProviderKind::LlamaCpp => merge_llama_cpp_models(runtime_models, local_models),
        LlmProviderKind::Ollama => {
            for local in &mut local_models {
                local.compatibility_detail =
                    "GGUF files cannot be loaded by Ollama through its documented model API."
                        .to_string();
            }
            runtime_models.into_iter().chain(local_models).collect()
        }
    };
    Ok(LlmDiscovery {
        runtime_available,
        runtime_detail,
        models: runtime_models,
        scan_errors,
    })
}

#[tauri::command]
pub fn get_llm_model_details(
    provider: LlmProviderKind,
    endpoint: String,
    model: String,
) -> Result<Value, String> {
    create_provider(provider, &endpoint)?.model_details(&model)
}

#[tauri::command]
pub fn load_llm_model(
    provider: LlmProviderKind,
    endpoint: String,
    model: String,
) -> Result<(), String> {
    create_provider(provider, &endpoint)?.load_model(&model)
}

#[tauri::command]
pub fn unload_llm_model(
    provider: LlmProviderKind,
    endpoint: String,
    model: String,
) -> Result<(), String> {
    create_provider(provider, &endpoint)?.unload_model(&model)
}

#[tauri::command]
pub fn pull_llm_model(
    app: AppHandle,
    provider: LlmProviderKind,
    endpoint: String,
    model: String,
) -> Result<(), String> {
    let runtime = create_provider(provider, &endpoint)?;
    runtime.pull_model(&model, &mut |progress| {
        if let Err(error) = app.emit(
            "llm-download-progress",
            json!({ "provider": provider, "model": model.clone(), "progress": progress }),
        ) {
            log::error!("Could not report LLM model download progress: {error}");
        }
    })
}

#[tauri::command]
pub fn download_gguf_model(
    app: AppHandle,
    model_id: String,
    directory: String,
) -> Result<String, String> {
    download::download_catalog_model(&app, &model_id, Path::new(&directory))
        .map(|path| path.to_string_lossy().into_owned())
}

#[tauri::command]
pub fn delete_llm_model(
    provider: LlmProviderKind,
    endpoint: String,
    model: String,
) -> Result<(), String> {
    create_provider(provider, &endpoint)?.delete_model(&model)
}

#[tauri::command]
pub fn generate_llm_text(
    provider: LlmProviderKind,
    endpoint: String,
    model: String,
    prompt: String,
    options: LlmGenerationOptions,
) -> Result<String, String> {
    create_provider(provider, &endpoint)?.generate(&model, &prompt, &options)
}

#[tauri::command]
pub fn get_llm_runtime_status(
    app: AppHandle,
    provider: LlmProviderKind,
    endpoint: String,
) -> Result<RuntimeInstallStatus, String> {
    runtime_install::get_llm_runtime_status(app, provider, endpoint)
}

#[tauri::command]
pub fn install_llm_runtime(
    app: AppHandle,
    provider: LlmProviderKind,
) -> Result<RuntimeInstallStatus, String> {
    runtime_install::install_llm_runtime(app, provider)
}

pub(crate) fn validate_local_endpoint(endpoint: &str) -> Result<String, String> {
    provider::validate_local_endpoint(endpoint)
}

#[tauri::command]
pub fn get_model_storage_status(directory: String) -> Result<ModelStorageStatus, String> {
    let path = PathBuf::from(directory.trim());
    if path.as_os_str().is_empty() {
        return Err("Choose a model directory before checking disk space.".to_string());
    }
    let directory_exists = path.is_dir();
    let mut existing = path.as_path();
    while !existing.is_dir() {
        existing = existing.parent().ok_or_else(|| {
            "No existing parent directory is available for this path.".to_string()
        })?;
    }
    let canonical_existing = existing
        .canonicalize()
        .map_err(|error| format!("Could not resolve the model directory: {error}"))?;
    let free_bytes = fs2::available_space(&canonical_existing)
        .map_err(|error| format!("Could not read available disk space: {error}"))?;
    Ok(ModelStorageStatus {
        directory: path.to_string_lossy().into_owned(),
        directory_exists,
        free_bytes,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_model(id: &str, path: Option<&str>, size_bytes: Option<u64>) -> LlmModel {
        LlmModel {
            id: id.to_string(),
            name: id.to_string(),
            provider: LlmProviderKind::LlamaCpp,
            source: "llamaCpp".to_string(),
            path: path.map(str::to_string),
            size_bytes,
            format: None,
            family: None,
            parameter_size: None,
            quantization: None,
            context_length: None,
            loaded: false,
            lifecycle_managed: true,
            compatible: true,
            compatibility_detail: String::new(),
            supports_chat: true,
            supports_embeddings: true,
        }
    }

    #[test]
    fn loopback_urls_are_accepted_but_remote_hosts_are_rejected() {
        assert!(provider::validate_local_endpoint("http://127.0.0.1:11434").is_ok());
        assert!(provider::validate_local_endpoint("http://[::1]:8080/").is_ok());
        assert!(provider::validate_local_endpoint("http://example.com:11434").is_err());
        assert!(provider::validate_local_endpoint("http://localhost:11434/path").is_err());
    }

    #[test]
    fn query_component_escapes_router_model_names() {
        assert_eq!(
            provider::query_component("Qwen/model:Q4_K_M"),
            "Qwen%2Fmodel%3AQ4_K_M"
        );
    }

    #[test]
    fn llama_cpp_router_entries_merge_with_matching_local_gguf_files() {
        let runtime = test_model("model.gguf", None, None);
        let local = test_model("model.gguf", Some("C:\\models\\model.gguf"), Some(1024));
        let unmatched = test_model("other.gguf", Some("C:\\models\\other.gguf"), Some(2048));

        let models = merge_llama_cpp_models(vec![runtime], vec![local, unmatched]);

        assert_eq!(models.len(), 2);
        assert_eq!(models[0].path.as_deref(), Some("C:\\models\\model.gguf"));
        assert_eq!(models[0].size_bytes, Some(1024));
    }
}
