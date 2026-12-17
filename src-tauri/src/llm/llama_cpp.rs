use super::provider::{
    LlmGenerationOptions, LlmModel, LlmProvider, LlmProviderKind, local_agent, query_component,
    request_json, validate_local_endpoint,
};
use serde_json::{Value, json};

pub struct LlamaCppProvider {
    base_url: String,
    agent: ureq::Agent,
}

impl LlamaCppProvider {
    pub fn new(base_url: &str) -> Result<Self, String> {
        Ok(Self {
            base_url: validate_local_endpoint(base_url)?,
            agent: local_agent(),
        })
    }

    fn get(&self, route: &str) -> Result<Value, String> {
        request_json(
            &self.agent,
            "GET",
            &format!("{}{route}", self.base_url),
            None,
        )
    }

    fn post(&self, route: &str, body: &Value) -> Result<Value, String> {
        request_json(
            &self.agent,
            "POST",
            &format!("{}{route}", self.base_url),
            Some(body),
        )
    }

    fn router_models(&self) -> Result<Vec<Value>, String> {
        let response = self.get("/models")?;
        response["data"].as_array().cloned().ok_or_else(|| {
            "llama.cpp router returned a model list without a data array.".to_string()
        })
    }
}

impl LlmProvider for LlamaCppProvider {
    fn check_connection(&self) -> Result<String, String> {
        self.router_models().or_else(|_| {
            let response = self.get("/v1/models")?;
            response["data"].as_array().cloned().ok_or_else(|| {
                "llama.cpp returned a model response without a data array.".to_string()
            })
        })?;
        Ok("llama.cpp server is responding.".to_string())
    }

    fn list_models(&self) -> Result<Vec<LlmModel>, String> {
        let (models, lifecycle_managed) = match self.router_models() {
            Ok(models) => (models, true),
            Err(router_error) => {
                let response = self.get("/v1/models").map_err(|error| {
                    format!(
                        "Could not list llama.cpp router models ({router_error}); the OpenAI-compatible fallback also failed: {error}"
                    )
                })?;
                (
                    response["data"].as_array().cloned().ok_or_else(|| {
                        "llama.cpp returned a model response without a data array.".to_string()
                    })?,
                    false,
                )
            }
        };
        models
            .iter()
            .map(|model| {
                let id = model["id"]
                    .as_str()
                    .filter(|id| !id.is_empty())
                    .ok_or_else(|| "llama.cpp returned a model without an id.".to_string())?
                    .to_string();
                let path = model["path"].as_str().map(str::to_string);
                let status = model["status"]["value"].as_str().unwrap_or_default();
                let size = model["size"].as_u64().or_else(|| {
                    model["memory"]["min"]["devices"]
                        .as_array()
                        .and_then(|devices| {
                            devices.iter().map(|device| device["model"].as_u64()).sum()
                        })
                });
                let source = model["source"].as_str();
                Ok(LlmModel {
                    name: id.clone(),
                    id,
                    provider: LlmProviderKind::LlamaCpp,
                    source: source.unwrap_or("llamaCpp").to_string(),
                    path,
                    size_bytes: size,
                    format: Some("GGUF".to_string()),
                    family: model["architecture"].as_str().map(str::to_string),
                    parameter_size: None,
                    quantization: None,
                    context_length: model["memory"]["min"]["n_ctx"].as_u64(),
                    loaded: status == "loaded"
                        || status == "sleeping"
                        || (!lifecycle_managed && model["object"].as_str() == Some("model")),
                    lifecycle_managed: lifecycle_managed && source.is_some(),
                    compatible: true,
                    compatibility_detail: "Listed by the connected llama.cpp server.".to_string(),
                    supports_chat: true,
                    supports_embeddings: true,
                })
            })
            .collect()
    }

    fn model_details(&self, model: &str) -> Result<Value, String> {
        let router_query = format!("/props?model={}", query_component(model));
        self.get(&router_query).or_else(|_| self.get("/props"))
    }

    fn load_model(&self, model: &str) -> Result<(), String> {
        self.post("/models/load", &json!({ "model": model }))?;
        Ok(())
    }

    fn unload_model(&self, model: &str) -> Result<(), String> {
        self.post(
            &format!("/models/unload?wait=1"),
            &json!({ "model": model }),
        )?;
        Ok(())
    }

    fn pull_model(&self, model: &str, on_progress: &mut dyn FnMut(Value)) -> Result<(), String> {
        let response = self.post("/models", &json!({ "model": model }))?;
        on_progress(json!({
            "status": if response["success"].as_bool() == Some(true) {
                "download_started"
            } else {
                "download_status_unknown"
            },
            "total": null,
            "completed": null
        }));
        if response["success"].as_bool() == Some(true) {
            Ok(())
        } else {
            Err(response["error"]["message"]
                .as_str()
                .unwrap_or("llama.cpp did not confirm the model download.")
                .to_string())
        }
    }

    fn delete_model(&self, model: &str) -> Result<(), String> {
        let route = format!("/models?model={}", query_component(model));
        request_json(
            &self.agent,
            "DELETE",
            &format!("{}{route}", self.base_url),
            None,
        )?;
        Ok(())
    }

    fn generate(
        &self,
        model: &str,
        prompt: &str,
        options: &LlmGenerationOptions,
    ) -> Result<String, String> {
        let response = self.post(
            "/v1/chat/completions",
            &json!({
                "model": model,
                "messages": [{ "role": "user", "content": prompt }],
                "stream": false,
                "temperature": options.temperature,
                "top_p": options.top_p,
            }),
        )?;
        response["choices"][0]["message"]["content"]
            .as_str()
            .map(str::to_string)
            .ok_or_else(|| "llama.cpp returned a generation response without text.".to_string())
    }
}
