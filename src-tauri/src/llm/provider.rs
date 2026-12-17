use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::sync::Arc;
use std::time::Duration;

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum LlmProviderKind {
    Ollama,
    LlamaCpp,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LlmModel {
    pub id: String,
    pub name: String,
    pub provider: LlmProviderKind,
    pub source: String,
    pub path: Option<String>,
    pub size_bytes: Option<u64>,
    pub format: Option<String>,
    pub family: Option<String>,
    pub parameter_size: Option<String>,
    pub quantization: Option<String>,
    pub context_length: Option<u64>,
    pub loaded: bool,
    pub lifecycle_managed: bool,
    pub compatible: bool,
    pub compatibility_detail: String,
    pub supports_chat: bool,
    pub supports_embeddings: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LlmDiscovery {
    pub runtime_available: bool,
    pub runtime_detail: String,
    pub models: Vec<LlmModel>,
    pub scan_errors: Vec<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LlmGenerationOptions {
    pub temperature: f32,
    pub top_p: f32,
    pub context_length: u32,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelStorageStatus {
    pub directory: String,
    pub directory_exists: bool,
    pub free_bytes: u64,
}

pub trait LlmProvider {
    fn check_connection(&self) -> Result<String, String>;
    fn list_models(&self) -> Result<Vec<LlmModel>, String>;
    fn model_details(&self, model: &str) -> Result<Value, String>;
    fn load_model(&self, model: &str) -> Result<(), String>;
    fn unload_model(&self, model: &str) -> Result<(), String>;
    fn pull_model(&self, model: &str, on_progress: &mut dyn FnMut(Value)) -> Result<(), String>;
    fn delete_model(&self, model: &str) -> Result<(), String>;
    fn generate(
        &self,
        model: &str,
        prompt: &str,
        options: &LlmGenerationOptions,
    ) -> Result<String, String>;
}

pub fn agent() -> ureq::Agent {
    ureq::Agent::config_builder()
        .tls_config(tls_config())
        .timeout_connect(Some(Duration::from_secs(3)))
        .timeout_recv_response(Some(Duration::from_secs(15)))
        .timeout_recv_body(Some(Duration::from_secs(60 * 60)))
        .build()
        .new_agent()
}

pub fn local_agent() -> ureq::Agent {
    ureq::Agent::config_builder()
        .tls_config(tls_config())
        .max_redirects(0)
        .timeout_connect(Some(Duration::from_secs(3)))
        .timeout_recv_response(Some(Duration::from_secs(15)))
        .timeout_recv_body(Some(Duration::from_secs(60 * 60)))
        .build()
        .new_agent()
}

#[allow(deprecated)]
fn tls_config() -> ureq::tls::TlsConfig {
    ureq::tls::TlsConfig::builder()
        .unversioned_rustls_crypto_provider(Arc::new(rustls::crypto::ring::default_provider()))
        .build()
}

pub fn validate_local_endpoint(endpoint: &str) -> Result<String, String> {
    let endpoint = endpoint.trim().trim_end_matches('/');
    let authority = endpoint
        .strip_prefix("http://")
        .ok_or_else(|| "Local providers must use an http:// loopback address.".to_string())?;
    if authority.contains('/') || authority.contains('@') || authority.contains('?') {
        return Err(
            "The provider address must contain only a local host and optional port.".to_string(),
        );
    }

    let (host, port) = if authority.starts_with('[') {
        let (host, remainder) = authority
            .split_once(']')
            .ok_or_else(|| "The provider address has an invalid IPv6 host.".to_string())?;
        let port = if remainder.is_empty() {
            None
        } else {
            Some(
                remainder
                    .strip_prefix(':')
                    .ok_or_else(|| "The provider address has an invalid IPv6 port.".to_string())?,
            )
        };
        (&host[1..], port)
    } else {
        match authority.rsplit_once(':') {
            Some((host, port)) => {
                if host.contains(':') {
                    return Err("IPv6 provider addresses must use brackets.".to_string());
                }
                (host, Some(port))
            }
            None => (authority, None),
        }
    };
    let is_loopback = host.eq_ignore_ascii_case("localhost")
        || host
            .parse::<std::net::IpAddr>()
            .map(|address| address.is_loopback())
            .unwrap_or(false);
    if !is_loopback {
        return Err(
            "The provider address must resolve to this device's loopback interface.".to_string(),
        );
    }
    if host.is_empty()
        || port.is_some_and(|port| {
            port.parse::<u16>()
                .map(|parsed| parsed == 0)
                .unwrap_or(true)
        })
    {
        return Err("The provider address has an invalid host or port.".to_string());
    }
    Ok(endpoint.to_string())
}

pub fn request_json(
    agent: &ureq::Agent,
    method: &str,
    url: &str,
    body: Option<&Value>,
) -> Result<Value, String> {
    let response = match (method, body) {
        ("GET", _) => agent.get(url).call(),
        ("POST", Some(body)) => agent.post(url).send_json(body),
        ("DELETE", Some(body)) => agent.delete(url).force_send_body().send_json(body),
        ("DELETE", None) => agent.delete(url).call(),
        _ => {
            return Err(format!(
                "Unsupported LLM provider request method: {method}."
            ));
        }
    }
    .map_err(|error| format!("LLM provider request to {url} failed: {error}"))?;

    let mut reader = response.into_body().into_reader();
    let mut text = String::new();
    std::io::Read::read_to_string(&mut reader, &mut text)
        .map_err(|error| format!("Could not read the LLM provider response: {error}"))?;
    if text.trim().is_empty() {
        return Ok(Value::Null);
    }
    serde_json::from_str(&text)
        .map_err(|error| format!("LLM provider returned invalid JSON: {error}"))
}

pub fn query_component(value: &str) -> String {
    let mut encoded = String::new();
    for byte in value.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~') {
            encoded.push(byte as char);
        } else {
            encoded.push_str(&format!("%{byte:02X}"));
        }
    }
    encoded
}
