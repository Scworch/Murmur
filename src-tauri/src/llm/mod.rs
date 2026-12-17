use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{process::Command, time::Duration};

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum LlmProviderKind {
    Ollama,
    LlamaCpp,
    Strata,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LlmModelInfo {
    pub id: String,
    pub name: String,
    pub provider: LlmProviderKind,
    pub size_bytes: Option<u64>,
    pub parameter_count: Option<String>,
    pub quantization: Option<String>,
    pub context_length: Option<u32>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LlmStatus {
    pub provider: LlmProviderKind,
    pub available: bool,
    pub base_url: String,
    pub detail: String,
    pub loaded_model: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ThoughtPromptResult {
    pub original_transcript: String,
    pub cleaned_thought: String,
    pub generated_prompt: String,
    pub clarification_questions: Vec<ClarificationQuestion>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClarificationQuestion {
    pub uncertainty: String,
    pub question: String,
    pub options: Vec<String>,
    pub allow_custom: bool,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LlmRequest {
    pub provider: LlmProviderKind,
    pub base_url: Option<String>,
    pub model: String,
    pub transcript: String,
    pub project_summary: Option<String>,
    pub project_terms: Option<String>,
    pub temperature: Option<f32>,
    pub max_context_tokens: Option<u32>,
}

fn provider_base_url(provider: LlmProviderKind, override_url: Option<&str>) -> String {
    if let Some(url) = override_url {
        return url.trim_end_matches('/').to_string();
    }
    match provider {
        LlmProviderKind::Ollama => "http://127.0.0.1:11434".to_string(),
        LlmProviderKind::LlamaCpp => "http://127.0.0.1:8080".to_string(),
        LlmProviderKind::Strata => "http://127.0.0.1:8080".to_string(),
    }
}

fn http_agent() -> ureq::Agent {
    ureq::Agent::config_builder()
        .timeout_global(Some(Duration::from_secs(30)))
        .build()
        .new_agent()
}

fn read_json_response(response: ureq::http::Response<ureq::Body>) -> Result<Value, String> {
    response
        .into_body()
        .read_json()
        .map_err(|error| format!("Could not decode the local LLM response: {error}"))
}

#[tauri::command]
pub fn get_llm_status(provider: LlmProviderKind, base_url: Option<String>) -> LlmStatus {
    let base_url = provider_base_url(provider, base_url.as_deref());
    let models_path = if matches!(provider, LlmProviderKind::Ollama) {
        format!("{base_url}/api/tags")
    } else {
        format!("{base_url}/v1/models")
    };
    match http_agent().get(&models_path).call() {
        Ok(response) => {
            let available = response.status().is_success();
            LlmStatus {
                provider,
                available,
                base_url,
                detail: if available {
                    "Local provider is reachable."
                } else {
                    "Local provider returned an unsuccessful status."
                }
                .to_string(),
                loaded_model: None,
            }
        }
        Err(error) => LlmStatus {
            provider,
            available: false,
            base_url,
            detail: format!("Local provider is unavailable: {error}"),
            loaded_model: None,
        },
    }
}

#[tauri::command]
pub fn list_llm_models(
    provider: LlmProviderKind,
    base_url: Option<String>,
) -> Result<Vec<LlmModelInfo>, String> {
    let base_url = provider_base_url(provider, base_url.as_deref());
    if provider == LlmProviderKind::Strata {
        if let Ok(output) = Command::new("strata")
            .args(["models", "list", "--output", "json"])
            .output()
        {
            if output.status.success()
                && let Ok(value) = serde_json::from_slice::<Value>(&output.stdout)
                && let Some(models) = value.as_array()
            {
                return Ok(models
                    .iter()
                    .filter_map(|model| {
                        let id = model
                            .get("id")
                            .and_then(Value::as_str)
                            .or_else(|| model.get("name").and_then(Value::as_str))?;
                        Some(LlmModelInfo {
                            id: id.to_string(),
                            name: model
                                .get("name")
                                .and_then(Value::as_str)
                                .unwrap_or(id)
                                .to_string(),
                            provider,
                            size_bytes: model.get("size_bytes").and_then(Value::as_u64),
                            parameter_count: model
                                .get("parameters")
                                .and_then(Value::as_str)
                                .map(str::to_string),
                            quantization: model
                                .get("quantization")
                                .and_then(Value::as_str)
                                .map(str::to_string),
                            context_length: model
                                .get("context")
                                .and_then(Value::as_u64)
                                .and_then(|value| u32::try_from(value).ok()),
                        })
                    })
                    .collect());
            }
        }
    }

    let models_path = if provider == LlmProviderKind::Ollama {
        format!("{base_url}/api/tags")
    } else {
        format!("{base_url}/v1/models")
    };
    let response = http_agent()
        .get(&models_path)
        .call()
        .map_err(|error| format!("Could not list local {provider:?} models: {error}"))?;
    let value = read_json_response(response)?;

    if provider == LlmProviderKind::Ollama {
        return Ok(value
            .get("models")
            .and_then(Value::as_array)
            .unwrap_or(&Vec::new())
            .iter()
            .filter_map(|model| {
                let id = model.get("name").and_then(Value::as_str)?;
                Some(LlmModelInfo {
                    id: id.to_string(),
                    name: id.to_string(),
                    provider,
                    size_bytes: model.get("size").and_then(Value::as_u64),
                    parameter_count: model
                        .get("details")
                        .and_then(|details| details.get("parameter_size"))
                        .and_then(Value::as_str)
                        .map(str::to_string),
                    quantization: model
                        .get("details")
                        .and_then(|details| details.get("quantization_level"))
                        .and_then(Value::as_str)
                        .map(str::to_string),
                    context_length: None,
                })
            })
            .collect());
    }

    Ok(value
        .get("data")
        .and_then(Value::as_array)
        .unwrap_or(&Vec::new())
        .iter()
        .filter_map(|model| {
            let id = model.get("id").and_then(Value::as_str)?;
            Some(LlmModelInfo {
                id: id.to_string(),
                name: id.to_string(),
                provider,
                size_bytes: None,
                parameter_count: None,
                quantization: None,
                context_length: None,
            })
        })
        .collect())
}

#[tauri::command]
pub fn generate_thought_prompt(request: LlmRequest) -> Result<ThoughtPromptResult, String> {
    let base_url = provider_base_url(request.provider, request.base_url.as_deref());
    let system = r#"You are Murmur's local thought-to-prompt processor.
Preserve the user's technical meaning. Remove speech noise and repetition.
Do not invent requirements or assumptions. Return concise, implementation-ready requirements.
Return only strict JSON with keys cleaned_thought, generated_prompt, clarification_questions.
clarification_questions must be an array; each item has uncertainty, question, options (2 or more strings), allow_custom.
"#;
    let mut user = format!("Original transcript:\n{}\n\n", request.transcript.trim());
    if let Some(summary) = request
        .project_summary
        .filter(|value| !value.trim().is_empty())
    {
        user.push_str(&format!("Project summary:\n{summary}\n\n"));
    }
    if let Some(terms) = request
        .project_terms
        .filter(|value| !value.trim().is_empty())
    {
        user.push_str(&format!("Relevant project terms:\n{terms}\n\n"));
    }
    user.push_str("Process this thought and return JSON only.");

    let temperature = request.temperature.unwrap_or(0.15).clamp(0.0, 1.0);
    let max_tokens = request.max_context_tokens.unwrap_or(8192).clamp(512, 32768);
    let payload = json!({
        "model": request.model,
        "messages": [
            {"role": "system", "content": system},
            {"role": "user", "content": user}
        ],
        "temperature": temperature,
        "max_tokens": max_tokens,
        "stream": false
    });
    let response = if request.provider == LlmProviderKind::Ollama {
        http_agent()
            .post(format!("{base_url}/api/chat").as_str())
            .header("Content-Type", "application/json")
            .send_json(json!({
                "model": request.model,
                "messages": [
                    {"role": "system", "content": system},
                    {"role": "user", "content": user}
                ],
                "stream": false,
                "options": {"temperature": temperature, "num_ctx": max_tokens}
            }))
    } else {
        http_agent()
            .post(format!("{base_url}/v1/chat/completions").as_str())
            .header("Content-Type", "application/json")
            .send_json(payload)
    }
    .map_err(|error| format!("Could not contact the local LLM: {error}"))?;
    let value = read_json_response(response)?;
    let content = if request.provider == LlmProviderKind::Ollama {
        value
            .pointer("/message/content")
            .and_then(Value::as_str)
            .unwrap_or_default()
    } else {
        value
            .pointer("/choices/0/message/content")
            .and_then(Value::as_str)
            .unwrap_or_default()
    };
    parse_thought_result(request.transcript, content)
}

fn parse_thought_result(original: String, content: &str) -> Result<ThoughtPromptResult, String> {
    let trimmed = content.trim();
    let json_text = trimmed
        .strip_prefix("```json")
        .unwrap_or(trimmed)
        .strip_suffix("```")
        .unwrap_or(trimmed)
        .trim();
    let value: Value = serde_json::from_str(json_text).map_err(|error| {
        format!("The local LLM returned invalid JSON: {error}. Response: {trimmed}")
    })?;
    let cleaned = value
        .get("cleaned_thought")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    let prompt = value
        .get("generated_prompt")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    let questions = value
        .get("clarification_questions")
        .and_then(Value::as_array)
        .unwrap_or(&Vec::new())
        .iter()
        .filter_map(|question| {
            let uncertainty = question.get("uncertainty").and_then(Value::as_str)?.trim();
            let question_text = question.get("question").and_then(Value::as_str)?.trim();
            if uncertainty.is_empty() || question_text.is_empty() {
                return None;
            }
            let options = question
                .get("options")
                .and_then(Value::as_array)?
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .filter(|option| !option.trim().is_empty())
                .collect::<Vec<_>>();
            if options.len() < 2 {
                return None;
            }
            Some(ClarificationQuestion {
                uncertainty: uncertainty.to_string(),
                question: question_text.to_string(),
                options,
                allow_custom: question
                    .get("allow_custom")
                    .and_then(Value::as_bool)
                    .unwrap_or(true),
            })
        })
        .take(5)
        .collect();
    Ok(ThoughtPromptResult {
        original_transcript: original,
        cleaned_thought: cleaned,
        generated_prompt: prompt,
        clarification_questions: questions,
    })
}

#[cfg(test)]
mod tests {
    use super::parse_thought_result;

    #[test]
    fn parse_rejects_invalid_provider_output() {
        assert!(parse_thought_result("hello".to_string(), "not json").is_err());
    }

    #[test]
    fn parse_accepts_clean_prompt_and_questions() {
        let result = parse_thought_result(
            "add sorting".to_string(),
            r#"{"cleaned_thought":"Add sorting.","generated_prompt":"Add sorting to the list.","clarification_questions":[]}"#,
        ).unwrap();
        assert_eq!(result.cleaned_thought, "Add sorting.");
        assert_eq!(result.generated_prompt, "Add sorting to the list.");
    }
}
