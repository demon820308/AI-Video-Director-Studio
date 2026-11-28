use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Mutex;
use std::time::Duration;
use tauri::State;
use tokio::process::Command;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LlmProfile {
    pub id: String,
    pub name: String,
    pub vendor: String,
    pub protocol: String, // "agy" | "openai_compatible" | "gemini" | "anthropic"
    pub base_url: String,
    pub api_key: String,
    pub model: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LlmConfigStore {
    pub active_profile_id: String,
    pub profiles: Vec<LlmProfile>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LegacyLlmConfig {
    provider: String,
    #[serde(default)]
    base_url: String,
    #[serde(default)]
    api_key: String,
    #[serde(default)]
    model: String,
    #[serde(default)]
    agy_model: String,
}

impl Default for LlmConfigStore {
    fn default() -> Self {
        Self {
            active_profile_id: "profile-agy-default".to_string(),
            profiles: vec![LlmProfile {
                id: "profile-agy-default".to_string(),
                name: "Antigravity CLI 默认".to_string(),
                vendor: "Antigravity CLI".to_string(),
                protocol: "agy".to_string(),
                base_url: String::new(),
                api_key: String::new(),
                model: "gemini-4-hydrogen-medium".to_string(),
            }],
        }
    }
}

impl LlmConfigStore {
    pub fn from_json_str(raw: &str) -> Self {
        if let Ok(store) = serde_json::from_str::<LlmConfigStore>(raw) {
            if !store.profiles.is_empty() {
                return store;
            }
        }
        if let Ok(legacy) = serde_json::from_str::<LegacyLlmConfig>(raw) {
            let protocol = legacy.provider;
            let (vendor, name, model) = match protocol.as_str() {
                "agy" => (
                    "Antigravity CLI".to_string(),
                    "Antigravity CLI".to_string(),
                    if legacy.agy_model.trim().is_empty() {
                        legacy.model
                    } else {
                        legacy.agy_model
                    },
                ),
                "gemini" => ("Google".to_string(), "Google Gemini".to_string(), legacy.model),
                "anthropic" => (
                    if legacy.base_url.contains("minimaxi") || legacy.base_url.contains("minimax") {
                        "MiniMax".to_string()
                    } else {
                        "Anthropic".to_string()
                    },
                    "Anthropic 兼容配置".to_string(),
                    legacy.model,
                ),
                _ => (
                    "OpenAI 兼容".to_string(),
                    "OpenAI 兼容配置".to_string(),
                    legacy.model,
                ),
            };
            return LlmConfigStore {
                active_profile_id: "profile-migrated".to_string(),
                profiles: vec![LlmProfile {
                    id: "profile-migrated".to_string(),
                    name,
                    vendor,
                    protocol,
                    base_url: legacy.base_url,
                    api_key: legacy.api_key,
                    model,
                }],
            };
        }
        Self::default()
    }

    pub fn active_profile(&self) -> LlmProfile {
        self.profiles
            .iter()
            .find(|p| p.id == self.active_profile_id)
            .or_else(|| self.profiles.first())
            .cloned()
            .unwrap_or_else(|| Self::default().profiles.remove(0))
    }
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AgyModelOption {
    pub id: String,
    pub label: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgyStatus {
    pub installed: bool,
    pub bin_path: Option<String>,
    pub logged_in: bool,
    pub models: Vec<AgyModelOption>,
    pub error: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LlmCompleteRequest {
    pub system_instruction: String,
    pub prompt: String,
    pub json_schema: Option<Value>,
    pub timeout_sec: Option<u64>,
    pub profile_override: Option<LlmProfile>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LlmCompleteResponse {
    pub provider: String,
    pub model: String,
    pub text: String,
    pub structured_output: Option<Value>,
}

#[derive(Debug, Deserialize)]
pub(crate) struct AgyEnvelope {
    pub(crate) status: Option<String>,
    pub(crate) response: Option<String>,
    pub(crate) error: Option<String>,
    pub(crate) structured_output: Option<Value>,
}

pub struct LlmState {
    config_path: PathBuf,
    store: Mutex<LlmConfigStore>,
}

impl LlmState {
    pub fn load(config_path: PathBuf) -> Self {
        let store = if config_path.is_file() {
            std::fs::read_to_string(&config_path)
                .map(|raw| LlmConfigStore::from_json_str(&raw))
                .unwrap_or_default()
        } else {
            LlmConfigStore::default()
        };
        Self {
            config_path,
            store: Mutex::new(store),
        }
    }

    fn current_store(&self) -> Result<LlmConfigStore, String> {
        self.store
            .lock()
            .map(|g| g.clone())
            .map_err(|_| "LLM config lock poisoned".to_string())
    }
}

pub(crate) fn resolve_agy_bin() -> Option<PathBuf> {
    let exe_name = if cfg!(windows) { "agy.exe" } else { "agy" };
    if let Ok(path_var) = std::env::var("PATH") {
        for dir in std::env::split_paths(&path_var) {
            let candidate = dir.join(exe_name);
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }

    let mut fallbacks = Vec::new();
    if cfg!(windows) {
        if let Ok(local_app) = std::env::var("LOCALAPPDATA") {
            fallbacks.push(PathBuf::from(local_app).join("agy").join("bin").join("agy.exe"));
        }
        if let Ok(user_profile) = std::env::var("USERPROFILE") {
            fallbacks.push(
                PathBuf::from(user_profile)
                    .join("AppData")
                    .join("Local")
                    .join("agy")
                    .join("bin")
                    .join("agy.exe"),
            );
        }
    } else {
        if let Ok(home) = std::env::var("HOME") {
            fallbacks.push(PathBuf::from(home).join(".local").join("bin").join("agy"));
        }
        fallbacks.push(PathBuf::from("/usr/local/bin/agy"));
    }

    fallbacks.into_iter().find(|p| p.is_file())
}

pub fn parse_agy_models_output(raw: &str) -> Vec<AgyModelOption> {
    let mut out = Vec::new();
    let mut seen = std::collections::HashSet::new();

    for line in raw.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.to_ascii_lowercase().starts_with("fetching") {
            continue;
        }
        if let Some((id, label)) = trimmed.split_once('\t') {
            let id = id.trim();
            let label = label.trim();
            if !id.is_empty() && seen.insert(id.to_string()) {
                out.push(AgyModelOption {
                    id: id.to_string(),
                    label: if label.is_empty() {
                        id.to_string()
                    } else {
                        label.to_string()
                    },
                });
            }
            continue;
        }
        let mut parts = trimmed.splitn(2, "  ");
        if let (Some(id), Some(rest)) = (parts.next(), parts.next()) {
            let id = id.trim();
            let label = rest.trim();
            if !id.is_empty() && !label.is_empty() && seen.insert(id.to_string()) {
                out.push(AgyModelOption {
                    id: id.to_string(),
                    label: label.to_string(),
                });
            }
        }
    }
    out
}

fn configure_hidden_cmd(cmd: &mut Command) {
    cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
}

pub(crate) async fn run_agy_command(bin: &Path, args: &[String], timeout_sec: u64) -> Result<(Option<i32>, String, String), String> {
    let mut cmd = Command::new(bin);
    cmd.args(args);
    configure_hidden_cmd(&mut cmd);

    let child = cmd
        .spawn()
        .map_err(|e| format!("无法启动 agy CLI ({}): {e}", bin.display()))?;

    let output = tokio::time::timeout(Duration::from_secs(timeout_sec), child.wait_with_output())
        .await
        .map_err(|_| format!("agy CLI 执行超时（>{timeout_sec}s）"))?
        .map_err(|e| format!("等待 agy CLI 返回失败: {e}"))?;

    Ok((
        output.status.code(),
        String::from_utf8_lossy(&output.stdout).into_owned(),
        String::from_utf8_lossy(&output.stderr).into_owned(),
    ))
}

pub(crate) fn parse_agy_envelope(stdout: &str) -> Option<AgyEnvelope> {
    let trimmed = stdout.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Ok(env) = serde_json::from_str::<AgyEnvelope>(trimmed) {
        return Some(env);
    }
    for line in trimmed.lines().rev() {
        if let Ok(env) = serde_json::from_str::<AgyEnvelope>(line.trim()) {
            return Some(env);
        }
    }
    None
}

pub fn extract_json_from_text(text: &str) -> Option<Value> {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Ok(v) = serde_json::from_str::<Value>(trimmed) {
        return Some(v);
    }
    let stripped = trimmed
        .strip_prefix("```json")
        .or_else(|| trimmed.strip_prefix("```"))
        .map(str::trim)
        .and_then(|s| s.strip_suffix("```"))
        .map(str::trim);
    if let Some(inner) = stripped {
        if let Ok(v) = serde_json::from_str::<Value>(inner) {
            return Some(v);
        }
    }
    if let (Some(start), Some(end)) = (trimmed.find('{'), trimmed.rfind('}')) {
        if start < end {
            if let Ok(v) = serde_json::from_str::<Value>(&trimmed[start..=end]) {
                return Some(v);
            }
        }
    }
    None
}

async fn complete_with_agy(cfg: &LlmProfile, req: &LlmCompleteRequest) -> Result<LlmCompleteResponse, String> {
    let bin = resolve_agy_bin().ok_or_else(|| "未检测到本机 agy CLI，请先安装并登录 agy。".to_string())?;
    let timeout_sec = req.timeout_sec.unwrap_or(120).clamp(15, 300);

    let full_prompt = if req.system_instruction.trim().is_empty() {
        req.prompt.clone()
    } else {
        format!(
            "[System Instruction]\n{}\n\n[Task]\n{}",
            req.system_instruction.trim(),
            req.prompt.trim()
        )
    };

    let mut args = vec![
        "-p".to_string(),
        full_prompt,
        "--output-format".to_string(),
        "json".to_string(),
        "--disable-slash-commands".to_string(),
        "--dangerously-skip-permissions".to_string(),
        "--print-timeout".to_string(),
        format!("{timeout_sec}s"),
    ];

    let model = cfg.model.trim();
    if !model.is_empty() {
        args.push("--model".to_string());
        args.push(model.to_string());
    }
    if let Some(schema) = &req.json_schema {
        args.push("--json-schema".to_string());
        args.push(schema.to_string());
    }

    let (code, stdout, stderr) = run_agy_command(&bin, &args, timeout_sec + 10).await?;
    let envelope = parse_agy_envelope(&stdout).ok_or_else(|| {
        let detail = if !stderr.trim().is_empty() {
            stderr.trim().to_string()
        } else {
            stdout.trim().to_string()
        };
        if detail.to_ascii_lowercase().contains("authentication required") {
            "agy CLI 未登录或登录已过期，请先在终端运行 agy 完成登录。".to_string()
        } else if detail.is_empty() {
            format!("agy CLI 执行失败（退出码 {:?}）", code)
        } else {
            detail.chars().take(300).collect()
        }
    })?;

    if envelope.status.as_deref() != Some("SUCCESS") {
        let err_msg = envelope
            .error
            .unwrap_or_else(|| stderr.trim().to_string());
        if err_msg.to_ascii_lowercase().contains("authentication required") {
            return Err("agy CLI 未登录或登录已过期，请先在终端运行 agy 完成登录。".to_string());
        }
        return Err(format!(
            "agy CLI 返回失败：{}",
            err_msg.chars().take(300).collect::<String>()
        ));
    }

    let text = envelope.response.unwrap_or_default();
    let structured_output = envelope
        .structured_output
        .or_else(|| extract_json_from_text(&text));

    Ok(LlmCompleteResponse {
        provider: "agy".to_string(),
        model: if model.is_empty() {
            "agy-default".to_string()
        } else {
            model.to_string()
        },
        text,
        structured_output,
    })
}

fn format_reqwest_error(err: &reqwest::Error) -> String {
    use std::error::Error as _;
    let mut parts = vec![err.to_string()];
    let mut cur = err.source();
    while let Some(src) = cur {
        parts.push(src.to_string());
        cur = src.source();
    }
    if err.is_timeout() {
        format!("请求超时: {}", parts.join(" -> "))
    } else {
        parts.join(" -> ")
    }
}

async fn send_json_post(
    endpoint: &str,
    headers: &[(&str, &str)],
    body: &Value,
    timeout_sec: u64,
    label: &str,
) -> Result<reqwest::Response, String> {
    let attempt = |no_proxy: bool| async move {
        let mut builder = reqwest::Client::builder().timeout(Duration::from_secs(timeout_sec));
        if no_proxy {
            builder = builder.no_proxy();
        }
        let client = builder
            .build()
            .map_err(|e| (false, false, format!("创建 HTTP 客户端失败: {e}")))?;
        let mut req = client.post(endpoint).json(body);
        for (k, v) in headers {
            req = req.header(*k, *v);
        }
        req.send().await.map_err(|e| {
            (
                e.is_timeout(),
                e.is_connect() || e.is_request(),
                format!("请求{label}失败: {}", format_reqwest_error(&e)),
            )
        })
    };

    match attempt(false).await {
        Ok(resp) => Ok(resp),
        Err((false, true, first_err)) => attempt(true).await.map_err(|(_, _, _)| first_err),
        Err((_, _, err)) => Err(err),
    }
}

async fn complete_with_openai_compatible(
    cfg: &LlmProfile,
    req: &LlmCompleteRequest,
) -> Result<LlmCompleteResponse, String> {
    let base = cfg.base_url.trim().trim_end_matches('/');
    let model = cfg.model.trim();
    if base.is_empty() || model.is_empty() {
        return Err("请填写完整的 Base URL 与模型名称。".to_string());
    }
    let is_local = base.contains("localhost") || base.contains("127.0.0.1");
    if cfg.api_key.trim().is_empty() && !is_local {
        return Err("请填写 API Key。".to_string());
    }

    let endpoint = if base.ends_with("/chat/completions") {
        base.to_string()
    } else {
        format!("{base}/chat/completions")
    };

    let mut body = json!({
        "model": model,
        "messages": [
            { "role": "system", "content": req.system_instruction },
            { "role": "user", "content": req.prompt }
        ]
    });
    if req.json_schema.is_some() {
        body["response_format"] = json!({ "type": "json_object" });
    }

    let timeout_sec = req.timeout_sec.unwrap_or(180);
    let auth_header = if cfg.api_key.trim().is_empty() {
        String::new()
    } else {
        format!("Bearer {}", cfg.api_key.trim())
    };
    let mut headers: Vec<(&str, &str)> = Vec::new();
    if !auth_header.is_empty() {
        headers.push(("Authorization", &auth_header));
    }

    let resp = send_json_post(&endpoint, &headers, &body, timeout_sec, "模型接口").await?;
    let status = resp.status();
    let payload: Value = resp
        .json()
        .await
        .map_err(|e| format!("解析模型响应 JSON 失败 ({status}): {e}"))?;

    if !status.is_success() {
        let msg = payload
            .get("error")
            .and_then(|e| e.get("message"))
            .and_then(|m| m.as_str())
            .unwrap_or("上游模型返回错误");
        return Err(format!("模型接口错误 ({status}): {msg}"));
    }

    let text = payload
        .get("choices")
        .and_then(|c| c.get(0))
        .and_then(|c| c.get("message"))
        .and_then(|m| m.get("content"))
        .and_then(|t| t.as_str())
        .unwrap_or("")
        .to_string();

    let structured_output = req
        .json_schema
        .as_ref()
        .and_then(|_| extract_json_from_text(&text));

    Ok(LlmCompleteResponse {
        provider: "openai_compatible".to_string(),
        model: model.to_string(),
        text,
        structured_output,
    })
}

async fn complete_with_gemini(
    cfg: &LlmProfile,
    req: &LlmCompleteRequest,
) -> Result<LlmCompleteResponse, String> {
    let model = cfg.model.trim();
    let api_key = cfg.api_key.trim();
    if model.is_empty() || api_key.is_empty() {
        return Err("请填写 Gemini 模型名称与 API Key。".to_string());
    }
    let base = if cfg.base_url.trim().is_empty() {
        "https://generativelanguage.googleapis.com/v1beta"
    } else {
        cfg.base_url.trim().trim_end_matches('/')
    };
    let endpoint = format!("{base}/models/{model}:generateContent?key={api_key}");

    let mut gen_cfg = json!({});
    if req.json_schema.is_some() {
        gen_cfg["responseMimeType"] = json!("application/json");
    }

    let body = json!({
        "systemInstruction": {
            "parts": [{ "text": req.system_instruction }]
        },
        "contents": [{
            "role": "user",
            "parts": [{ "text": req.prompt }]
        }],
        "generationConfig": gen_cfg
    });

    let timeout_sec = req.timeout_sec.unwrap_or(180);
    let resp = send_json_post(&endpoint, &[], &body, timeout_sec, " Gemini 接口").await?;
    let status = resp.status();
    let payload: Value = resp
        .json()
        .await
        .map_err(|e| format!("解析 Gemini 响应失败 ({status}): {e}"))?;

    if !status.is_success() {
        let msg = payload
            .get("error")
            .and_then(|e| e.get("message"))
            .and_then(|m| m.as_str())
            .unwrap_or("Gemini 接口返回错误");
        return Err(format!("Gemini 接口错误 ({status}): {msg}"));
    }

    let text = payload
        .get("candidates")
        .and_then(|c| c.get(0))
        .and_then(|c| c.get("content"))
        .and_then(|c| c.get("parts"))
        .and_then(|p| p.get(0))
        .and_then(|p| p.get("text"))
        .and_then(|t| t.as_str())
        .unwrap_or("")
        .to_string();

    let structured_output = req
        .json_schema
        .as_ref()
        .and_then(|_| extract_json_from_text(&text));

    Ok(LlmCompleteResponse {
        provider: "gemini".to_string(),
        model: model.to_string(),
        text,
        structured_output,
    })
}

async fn complete_with_anthropic(
    cfg: &LlmProfile,
    req: &LlmCompleteRequest,
) -> Result<LlmCompleteResponse, String> {
    let model = cfg.model.trim();
    let api_key = cfg.api_key.trim();
    if model.is_empty() || api_key.is_empty() {
        return Err("请填写 Claude 模型名称与 API Key。".to_string());
    }
    let base = if cfg.base_url.trim().is_empty() {
        "https://api.anthropic.com/v1"
    } else {
        cfg.base_url.trim().trim_end_matches('/')
    };
    let endpoint = if base.ends_with("/messages") {
        base.to_string()
    } else {
        format!("{base}/messages")
    };

    let body = json!({
        "model": model,
        "max_tokens": 4096,
        "system": req.system_instruction,
        "messages": [
            { "role": "user", "content": req.prompt }
        ]
    });

    let timeout_sec = req.timeout_sec.unwrap_or(180);
    let headers = [
        ("x-api-key", api_key),
        ("anthropic-version", "2023-06-01"),
    ];
    let resp = send_json_post(&endpoint, &headers, &body, timeout_sec, " Claude 接口").await?;
    let status = resp.status();
    let payload: Value = resp
        .json()
        .await
        .map_err(|e| format!("解析 Claude 响应失败 ({status}): {e}"))?;

    if !status.is_success() {
        let msg = payload
            .get("error")
            .and_then(|e| e.get("message"))
            .and_then(|m| m.as_str())
            .or_else(|| payload.get("message").and_then(|m| m.as_str()))
            .unwrap_or("Claude 接口返回错误");
        return Err(format!("Claude 接口错误 ({status}): {msg}"));
    }

    let text = payload
        .get("content")
        .and_then(|c| c.as_array())
        .and_then(|blocks| {
            blocks
                .iter()
                .find(|b| b.get("type").and_then(|t| t.as_str()) == Some("text"))
                .or_else(|| blocks.iter().find(|b| b.get("text").is_some()))
        })
        .and_then(|b| b.get("text"))
        .and_then(|t| t.as_str())
        .unwrap_or("")
        .to_string();

    let structured_output = req
        .json_schema
        .as_ref()
        .and_then(|_| extract_json_from_text(&text));

    Ok(LlmCompleteResponse {
        provider: "anthropic".to_string(),
        model: model.to_string(),
        text,
        structured_output,
    })
}

#[tauri::command]
pub fn get_llm_config(state: State<'_, LlmState>) -> Result<LlmConfigStore, String> {
    state.current_store()
}

#[tauri::command]
pub fn save_llm_config(
    state: State<'_, LlmState>,
    config: LlmConfigStore,
) -> Result<LlmConfigStore, String> {
    if config.profiles.is_empty() {
        return Err("至少需要保留一个推理模型配置。".to_string());
    }
    let bytes = serde_json::to_vec_pretty(&config)
        .map_err(|e| format!("Failed to serialize LLM config: {e}"))?;
    crate::atomic_write_bytes(&state.config_path, &bytes)?;
    let mut guard = state
        .store
        .lock()
        .map_err(|_| "LLM config lock poisoned".to_string())?;
    *guard = config.clone();
    Ok(config)
}

#[tauri::command]
pub async fn probe_agy_status() -> Result<AgyStatus, String> {
    let Some(bin) = resolve_agy_bin() else {
        return Ok(AgyStatus {
            installed: false,
            bin_path: None,
            logged_in: false,
            models: Vec::new(),
            error: Some("未在 PATH 或默认安装目录找到 agy CLI".to_string()),
        });
    };

    let bin_str = bin.to_string_lossy().into_owned();
    let args = vec!["models".to_string()];
    match run_agy_command(&bin, &args, 15).await {
        Ok((code, stdout, stderr)) => {
            let models = if code == Some(0) {
                parse_agy_models_output(&stdout)
            } else {
                Vec::new()
            };
            let logged_in = code == Some(0) && !models.is_empty();
            let err = if logged_in {
                None
            } else {
                let raw = if !stderr.trim().is_empty() {
                    stderr.trim()
                } else {
                    stdout.trim()
                };
                Some(if raw.is_empty() {
                    "agy CLI 尚未登录或无法拉取模型列表".to_string()
                } else {
                    raw.chars().take(240).collect()
                })
            };
            Ok(AgyStatus {
                installed: true,
                bin_path: Some(bin_str),
                logged_in,
                models,
                error: err,
            })
        }
        Err(err) => Ok(AgyStatus {
            installed: true,
            bin_path: Some(bin_str),
            logged_in: false,
            models: Vec::new(),
            error: Some(err),
        }),
    }
}

pub fn parse_models_json(provider: &str, payload: &Value) -> Vec<AgyModelOption> {
    let mut out = Vec::new();
    let mut seen = std::collections::HashSet::new();

    match provider {
        "gemini" => {
            if let Some(arr) = payload.get("models").and_then(|m| m.as_array()) {
                for item in arr {
                    let supports_gen = item
                        .get("supportedGenerationMethods")
                        .and_then(|m| m.as_array())
                        .map(|methods| {
                            methods
                                .iter()
                                .any(|v| v.as_str() == Some("generateContent"))
                        })
                        .unwrap_or(true);
                    if !supports_gen {
                        continue;
                    }
                    let Some(raw_name) = item.get("name").and_then(|n| n.as_str()) else {
                        continue;
                    };
                    let id = raw_name.strip_prefix("models/").unwrap_or(raw_name).trim();
                    if id.is_empty() || !seen.insert(id.to_string()) {
                        continue;
                    }
                    let label = item
                        .get("displayName")
                        .and_then(|d| d.as_str())
                        .unwrap_or(id)
                        .trim();
                    out.push(AgyModelOption {
                        id: id.to_string(),
                        label: if label.is_empty() {
                            id.to_string()
                        } else {
                            label.to_string()
                        },
                    });
                }
            }
        }
        _ => {
            let arr = payload
                .get("data")
                .and_then(|d| d.as_array())
                .or_else(|| payload.get("models").and_then(|m| m.as_array()));
            if let Some(items) = arr {
                for item in items {
                    let id = item
                        .get("id")
                        .or_else(|| item.get("name"))
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .trim();
                    if id.is_empty() || !seen.insert(id.to_string()) {
                        continue;
                    }
                    let label = item
                        .get("display_name")
                        .or_else(|| item.get("displayName"))
                        .and_then(|v| v.as_str())
                        .unwrap_or(id)
                        .trim();
                    out.push(AgyModelOption {
                        id: id.to_string(),
                        label: if label.is_empty() {
                            id.to_string()
                        } else {
                            label.to_string()
                        },
                    });
                }
            }
        }
    }

    out
}

#[tauri::command]
pub async fn fetch_llm_models(profile: LlmProfile) -> Result<Vec<AgyModelOption>, String> {
    if profile.protocol == "agy" {
        let status = probe_agy_status().await?;
        return Ok(status.models);
    }

    let base_raw = profile.base_url.trim().trim_end_matches('/');
    let api_key = profile.api_key.trim();
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(20))
        .build()
        .map_err(|e| format!("创建 HTTP 客户端失败: {e}"))?;

    let resp = match profile.protocol.as_str() {
        "openai_compatible" => {
            if base_raw.is_empty() {
                return Err("请先填写 API Base URL。".to_string());
            }
            let is_local = base_raw.contains("localhost") || base_raw.contains("127.0.0.1");
            if api_key.is_empty() && !is_local {
                return Err("请先填写 API Key。".to_string());
            }
            let base = base_raw.strip_suffix("/chat/completions").unwrap_or(base_raw);
            let mut req = client.get(format!("{base}/models"));
            if !api_key.is_empty() {
                req = req.bearer_auth(api_key);
            }
            req.send()
                .await
                .map_err(|e| format!("获取模型列表失败: {e}"))?
        }
        "gemini" => {
            if api_key.is_empty() {
                return Err("请先填写 Gemini API Key。".to_string());
            }
            let base = if base_raw.is_empty() {
                "https://generativelanguage.googleapis.com/v1beta"
            } else {
                base_raw
            };
            client
                .get(format!("{base}/models?key={api_key}"))
                .send()
                .await
                .map_err(|e| format!("获取 Gemini 模型列表失败: {e}"))?
        }
        "anthropic" => {
            if api_key.is_empty() {
                return Err("请先填写 API Key。".to_string());
            }
            let base = if base_raw.is_empty() {
                "https://api.anthropic.com/v1"
            } else {
                base_raw.strip_suffix("/messages").unwrap_or(base_raw)
            };
            client
                .get(format!("{base}/models"))
                .header("x-api-key", api_key)
                .header("anthropic-version", "2023-06-01")
                .send()
                .await
                .map_err(|e| format!("获取模型列表失败: {e}"))?
        }
        other => return Err(format!("不支持的协议类型: {other}")),
    };

    let status = resp.status();
    let payload: Value = resp
        .json()
        .await
        .map_err(|e| format!("解析模型列表响应失败 ({status}): {e}"))?;

    if !status.is_success() {
        let msg = payload
            .get("error")
            .and_then(|e| e.get("message"))
            .and_then(|m| m.as_str())
            .or_else(|| payload.get("message").and_then(|m| m.as_str()))
            .unwrap_or("接口不支持自动拉取模型列表");
        return Err(format!("获取模型列表失败 ({status}): {msg}"));
    }

    let models = parse_models_json(&profile.protocol, &payload);
    if models.is_empty() {
        return Err("接口返回成功但模型列表为空，请手动输入模型名称。".to_string());
    }
    Ok(models)
}

#[tauri::command]
pub async fn llm_complete(
    state: State<'_, LlmState>,
    req: LlmCompleteRequest,
) -> Result<LlmCompleteResponse, String> {
    let profile = match &req.profile_override {
        Some(override_profile) => override_profile.clone(),
        None => state.current_store()?.active_profile(),
    };

    match profile.protocol.as_str() {
        "agy" => complete_with_agy(&profile, &req).await,
        "openai_compatible" => complete_with_openai_compatible(&profile, &req).await,
        "gemini" => complete_with_gemini(&profile, &req).await,
        "anthropic" => complete_with_anthropic(&profile, &req).await,
        other => Err(format!("不支持的协议类型: {other}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_agy_models_table_and_skips_fetching_line() {
        let sample = "\
Fetching available models...
gemini-4-hydrogen-medium\tGemini 4 Hydrogen (Medium)
gemini-4-carbon-medium  Gemini 4 Carbon (Medium)
gemini-4-hydrogen-medium\tDuplicate Should Skip
";
        let parsed = parse_agy_models_output(sample);
        assert_eq!(parsed.len(), 2);
        assert_eq!(parsed[0].id, "gemini-4-hydrogen-medium");
        assert_eq!(parsed[0].label, "Gemini 4 Hydrogen (Medium)");
        assert_eq!(parsed[1].id, "gemini-4-carbon-medium");
        assert_eq!(parsed[1].label, "Gemini 4 Carbon (Medium)");
    }

    #[test]
    fn extracts_json_from_plain_and_fenced_responses() {
        let plain = r#"{"summary":"ok","recommendations":[]}"#;
        assert_eq!(extract_json_from_text(plain).unwrap()["summary"], "ok");

        let fenced = "```json\n{\"issues\":[{\"title\":\"t1\"}]}\n```";
        assert_eq!(
            extract_json_from_text(fenced).unwrap()["issues"][0]["title"],
            "t1"
        );
    }

    #[test]
    fn parses_agy_envelope_from_multiline_stdout() {
        let out = "warning: something\n{\"status\":\"SUCCESS\",\"response\":\"hello\",\"structured_output\":{\"ok\":true}}\n";
        let env = parse_agy_envelope(out).unwrap();
        assert_eq!(env.status.as_deref(), Some("SUCCESS"));
        assert_eq!(env.response.as_deref(), Some("hello"));
        assert_eq!(env.structured_output.unwrap()["ok"], true);
    }

    #[test]
    fn parses_openai_anthropic_and_gemini_models_json() {
        let openai = json!({
            "data": [
                { "id": "deepseek-chat" },
                { "id": "deepseek-reasoner", "display_name": "DeepSeek R1" }
            ]
        });
        let list = parse_models_json("openai_compatible", &openai);
        assert_eq!(list.len(), 2);
        assert_eq!(list[0].id, "deepseek-chat");
        assert_eq!(list[1].label, "DeepSeek R1");

        let gemini = json!({
            "models": [
                {
                    "name": "models/gemini-2.5-flash",
                    "displayName": "Gemini 2.5 Flash",
                    "supportedGenerationMethods": ["generateContent"]
                },
                {
                    "name": "models/embedding-001",
                    "supportedGenerationMethods": ["embedContent"]
                }
            ]
        });
        let glist = parse_models_json("gemini", &gemini);
        assert_eq!(glist.len(), 1);
        assert_eq!(glist[0].id, "gemini-2.5-flash");
        assert_eq!(glist[0].label, "Gemini 2.5 Flash");
    }

    #[test]
    fn migrates_legacy_single_llm_config_to_store() {
        let legacy = r#"{"provider":"anthropic","baseUrl":"https://api.minimaxi.com/anthropic/v1","apiKey":"sk-test","model":"MiniMax-M2.5","agyModel":""}"#;
        let store = LlmConfigStore::from_json_str(legacy);
        assert_eq!(store.profiles.len(), 1);
        assert_eq!(store.profiles[0].vendor, "MiniMax");
        assert_eq!(store.profiles[0].protocol, "anthropic");
        assert_eq!(store.profiles[0].model, "MiniMax-M2.5");
        assert_eq!(store.active_profile().api_key, "sk-test");
    }
}
