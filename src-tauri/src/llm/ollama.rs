use super::provider::{
    LlmGenerationOptions, LlmModel, LlmProvider, LlmProviderKind, local_agent, request_json,
    validate_local_endpoint,
};
use serde_json::{Value, json};
use std::io::{BufRead, BufReader};

pub struct OllamaProvider {
    base_url: String,
    agent: ureq::Agent,
}

impl OllamaProvider {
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
}

impl LlmProvider for OllamaProvider {
    fn check_connection(&self) -> Result<String, String> {
        self.get("/api/tags")?;
        Ok("Ollama API is responding.".to_string())
    }

    fn list_models(&self) -> Result<Vec<LlmModel>, String> {
        let response = self.get("/api/tags")?;
        let running = self.get("/api/ps")?;
        let running_models = running["models"].as_array().ok_or_else(|| {
            "Ollama returned a running-model response without a models array.".to_string()
        })?;

        let models = response["models"]
            .as_array()
            .ok_or_else(|| "Ollama returned a model list without a models array.".to_string())?;
        models
            .iter()
            .map(|model| {
                let id = model["model"]
                    .as_str()
                    .or_else(|| model["name"].as_str())
                    .filter(|id| !id.is_empty())
                    .ok_or_else(|| "Ollama returned a model without a name.".to_string())?
                    .to_string();
                let details = &model["details"];
                let running_model = running_models
                    .iter()
                    .find(|running_model| running_model["name"].as_str() == Some(&id));
                Ok(LlmModel {
                    name: model["name"].as_str().unwrap_or(&id).to_string(),
                    id: id.clone(),
                    provider: LlmProviderKind::Ollama,
                    source: "ollama".to_string(),
                    path: None,
                    size_bytes: model["size"].as_u64(),
                    format: details["format"].as_str().map(str::to_string),
                    family: details["family"].as_str().map(str::to_string),
                    parameter_size: details["parameter_size"].as_str().map(str::to_string),
                    quantization: details["quantization_level"].as_str().map(str::to_string),
                    context_length: running_model
                        .and_then(|running_model| running_model["context_length"].as_u64()),
                    loaded: running_model.is_some(),
                    lifecycle_managed: true,
                    compatible: true,
                    compatibility_detail: "Managed by Ollama.".to_string(),
                    supports_chat: true,
                    supports_embeddings: true,
                })
            })
            .collect()
    }

    fn model_details(&self, model: &str) -> Result<Value, String> {
        self.post("/api/show", &json!({ "model": model, "verbose": true }))
    }

    fn load_model(&self, model: &str) -> Result<(), String> {
        self.post(
            "/api/generate",
            &json!({
                "model": model,
                "prompt": "",
                "stream": false,
                "keep_alive": "5m",
                "options": { "num_predict": 0 }
            }),
        )?;
        Ok(())
    }

    fn unload_model(&self, model: &str) -> Result<(), String> {
        self.post(
            "/api/generate",
            &json!({ "model": model, "prompt": "", "stream": false, "keep_alive": 0 }),
        )?;
        Ok(())
    }

    fn pull_model(&self, model: &str, on_progress: &mut dyn FnMut(Value)) -> Result<(), String> {
        let response = self
            .agent
            .post(format!("{}/api/pull", self.base_url))
            .send_json(json!({ "model": model, "stream": true }))
            .map_err(|error| format!("Ollama could not start the model download: {error}"))?;
        let mut lines = BufReader::new(response.into_body().into_reader()).lines();
        for line in &mut lines {
            let line =
                line.map_err(|error| format!("Could not read Ollama download progress: {error}"))?;
            if line.trim().is_empty() {
                continue;
            }
            let event: Value = serde_json::from_str(&line)
                .map_err(|error| format!("Ollama returned invalid download progress: {error}"))?;
            if let Some(message) = event["error"].as_str() {
                return Err(format!("Ollama model download failed: {message}"));
            }
            on_progress(event);
        }
        Ok(())
    }

    fn delete_model(&self, model: &str) -> Result<(), String> {
        request_json(
            &self.agent,
            "DELETE",
            &format!("{}/api/delete", self.base_url),
            Some(&json!({ "model": model })),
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
            "/api/generate",
            &json!({
                "model": model,
                "prompt": prompt,
                "stream": false,
                "options": {
                    "temperature": options.temperature,
                    "top_p": options.top_p,
                    "num_ctx": options.context_length
                }
            }),
        )?;
        response["response"]
            .as_str()
            .map(str::to_string)
            .ok_or_else(|| "Ollama returned a generation response without text.".to_string())
    }
}
