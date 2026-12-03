use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::State;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader, Lines};
use tokio::process::{Child, ChildStdin, ChildStdout, Command};
use tokio::sync::Mutex as AsyncMutex;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

const DPAPI_PREFIX: &str = "dpapi:v1:";
const ENC_PREFIX: &str = "enc:v1:";

#[cfg(windows)]
mod secret_box {
    use super::*;
    use std::ffi::c_void;

    #[repr(C)]
    struct DataBlob {
        cb_data: u32,
        pb_data: *mut u8,
    }

    #[link(name = "crypt32")]
    extern "system" {
        fn CryptProtectData(
            p_data_in: *const DataBlob,
            sz_data_descr: *const u16,
            p_optional_entropy: *const DataBlob,
            pv_reserved: *mut c_void,
            p_prompt_struct: *mut c_void,
            dw_flags: u32,
            p_data_out: *mut DataBlob,
        ) -> i32;
        fn CryptUnprotectData(
            p_data_in: *const DataBlob,
            ppsz_data_descr: *mut *mut u16,
            p_optional_entropy: *const DataBlob,
            pv_reserved: *mut c_void,
            p_prompt_struct: *mut c_void,
            dw_flags: u32,
            p_data_out: *mut DataBlob,
        ) -> i32;
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn LocalFree(h_mem: *mut c_void) -> *mut c_void;
    }

    const CRYPTPROTECT_UI_FORBIDDEN: u32 = 0x01;

    pub fn seal(plaintext: &str, _key_path: &Path) -> Result<String, String> {
        let mut bytes = plaintext.as_bytes().to_vec();
        let in_blob = DataBlob {
            cb_data: u32::try_from(bytes.len()).map_err(|_| "API Key 长度超限".to_string())?,
            pb_data: bytes.as_mut_ptr(),
        };
        let mut out_blob = DataBlob {
            cb_data: 0,
            pb_data: std::ptr::null_mut(),
        };
        let ok = unsafe {
            CryptProtectData(
                &in_blob,
                std::ptr::null(),
                std::ptr::null(),
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut out_blob,
            )
        };
        if ok == 0 || out_blob.pb_data.is_null() {
            return Err("Windows DPAPI 加密 API Key 失败".to_string());
        }
        let protected =
            unsafe { std::slice::from_raw_parts(out_blob.pb_data, out_blob.cb_data as usize) }
                .to_vec();
        unsafe {
            LocalFree(out_blob.pb_data.cast());
        }
        Ok(format!("{DPAPI_PREFIX}{}", BASE64.encode(protected)))
    }

    pub fn unseal(stored: &str, _key_path: &Path) -> Result<String, String> {
        let b64 = stored
            .strip_prefix(DPAPI_PREFIX)
            .ok_or_else(|| "无效的 DPAPI 密钥格式".to_string())?;
        let mut cipher = BASE64
            .decode(b64)
            .map_err(|e| format!("解码 DPAPI 密钥失败: {e}"))?;
        let in_blob = DataBlob {
            cb_data: u32::try_from(cipher.len()).map_err(|_| "密钥密文长度无效".to_string())?,
            pb_data: cipher.as_mut_ptr(),
        };
        let mut out_blob = DataBlob {
            cb_data: 0,
            pb_data: std::ptr::null_mut(),
        };
        let ok = unsafe {
            CryptUnprotectData(
                &in_blob,
                std::ptr::null_mut(),
                std::ptr::null(),
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut out_blob,
            )
        };
        if ok == 0 || out_blob.pb_data.is_null() {
            return Err("Windows DPAPI 解密 API Key 失败".to_string());
        }
        let plain =
            unsafe { std::slice::from_raw_parts(out_blob.pb_data, out_blob.cb_data as usize) }
                .to_vec();
        unsafe {
            LocalFree(out_blob.pb_data.cast());
        }
        String::from_utf8(plain).map_err(|e| format!("解密后的密钥不是有效 UTF-8: {e}"))
    }
}

#[cfg(not(windows))]
mod secret_box {
    use super::*;
    use sha2::{Digest, Sha256};
    #[cfg(unix)]
    use std::os::unix::fs::PermissionsExt;

    fn load_or_create_master_key(key_path: &Path) -> Result<[u8; 32], String> {
        if key_path.is_file() {
            let raw = std::fs::read_to_string(key_path)
                .map_err(|e| format!("读取密钥保护文件失败: {e}"))?;
            let decoded = BASE64
                .decode(raw.trim())
                .map_err(|e| format!("解析密钥保护文件失败: {e}"))?;
            if decoded.len() == 32 {
                let mut key = [0u8; 32];
                key.copy_from_slice(&decoded);
                return Ok(key);
            }
        }
        let mut key = [0u8; 32];
        getrandom::getrandom(&mut key).map_err(|e| format!("生成主密钥失败: {e}"))?;
        let encoded = BASE64.encode(key);
        crate::atomic_write_bytes(key_path, encoded.as_bytes())?;
        #[cfg(unix)]
        {
            let _ = std::fs::set_permissions(key_path, std::fs::Permissions::from_mode(0o600));
        }
        Ok(key)
    }

    fn keystream_xor(key: &[u8; 32], nonce: &[u8; 16], data: &[u8]) -> Vec<u8> {
        let mut out = Vec::with_capacity(data.len());
        let mut counter: u32 = 0;
        for chunk in data.chunks(32) {
            let mut h = Sha256::new();
            h.update(b"avds-keystream-v1");
            h.update(key);
            h.update(nonce);
            h.update(counter.to_le_bytes());
            let block = h.finalize();
            for (i, b) in chunk.iter().enumerate() {
                out.push(b ^ block[i]);
            }
            counter = counter.wrapping_add(1);
        }
        out
    }

    fn compute_mac(key: &[u8; 32], nonce: &[u8; 16], cipher: &[u8]) -> [u8; 32] {
        let mut h = Sha256::new();
        h.update(b"avds-mac-v1");
        h.update(key);
        h.update(nonce);
        h.update(cipher);
        h.finalize().into()
    }

    pub fn seal(plaintext: &str, key_path: &Path) -> Result<String, String> {
        let key = load_or_create_master_key(key_path)?;
        let mut nonce = [0u8; 16];
        getrandom::getrandom(&mut nonce).map_err(|e| format!("生成随机数失败: {e}"))?;
        let cipher = keystream_xor(&key, &nonce, plaintext.as_bytes());
        let mac = compute_mac(&key, &nonce, &cipher);
        Ok(format!(
            "{ENC_PREFIX}{}:{}:{}",
            BASE64.encode(nonce),
            BASE64.encode(cipher),
            BASE64.encode(mac)
        ))
    }

    pub fn unseal(stored: &str, key_path: &Path) -> Result<String, String> {
        let rest = stored
            .strip_prefix(ENC_PREFIX)
            .ok_or_else(|| "无效的密文格式".to_string())?;
        let parts: Vec<&str> = rest.split(':').collect();
        if parts.len() != 3 {
            return Err("损坏的密钥密文".to_string());
        }
        let nonce_vec = BASE64.decode(parts[0]).map_err(|e| format!("解码 nonce 失败: {e}"))?;
        let cipher = BASE64.decode(parts[1]).map_err(|e| format!("解码密文失败: {e}"))?;
        let mac = BASE64.decode(parts[2]).map_err(|e| format!("解码校验码失败: {e}"))?;
        if nonce_vec.len() != 16 || mac.len() != 32 {
            return Err("密钥密文校验失败".to_string());
        }
        let mut nonce = [0u8; 16];
        nonce.copy_from_slice(&nonce_vec);
        let key = load_or_create_master_key(key_path)?;
        let expected_mac = compute_mac(&key, &nonce, &cipher);
        let diff = expected_mac
            .iter()
            .zip(mac.iter())
            .fold(0u8, |acc, (a, b)| acc | (a ^ b));
        if diff != 0 {
            return Err("API Key 完整性校验失败".to_string());
        }
        let plain = keystream_xor(&key, &nonce, &cipher);
        String::from_utf8(plain).map_err(|e| format!("解密后的密钥不是有效 UTF-8: {e}"))
    }
}

fn secret_key_file_path(config_path: &Path) -> PathBuf {
    config_path.with_extension("key")
}

fn is_sealed_api_key(val: &str) -> bool {
    val.starts_with(DPAPI_PREFIX) || val.starts_with(ENC_PREFIX)
}

fn seal_store_for_disk(store: &LlmConfigStore, config_path: &Path) -> Result<LlmConfigStore, String> {
    let key_path = secret_key_file_path(config_path);
    let mut disk_store = store.clone();
    for profile in &mut disk_store.profiles {
        let trimmed = profile.api_key.trim();
        if trimmed.is_empty() {
            profile.api_key.clear();
        } else if !is_sealed_api_key(trimmed) {
            profile.api_key = secret_box::seal(trimmed, &key_path)?;
        }
    }
    Ok(disk_store)
}

fn unseal_store_from_disk(mut store: LlmConfigStore, config_path: &Path) -> (LlmConfigStore, bool) {
    let key_path = secret_key_file_path(config_path);
    let mut migrated_plaintext = false;
    for profile in &mut store.profiles {
        let trimmed = profile.api_key.trim();
        if trimmed.is_empty() {
            continue;
        }
        if is_sealed_api_key(trimmed) {
            match secret_box::unseal(trimmed, &key_path) {
                Ok(plain) => profile.api_key = plain,
                Err(_) => profile.api_key.clear(),
            }
        } else {
            migrated_plaintext = true;
        }
    }
    (store, migrated_plaintext)
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LlmProfile {
    pub id: String,
    pub name: String,
    pub vendor: String,
    pub protocol: String, // "openai_compatible" | "anthropic"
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
}

impl Default for LlmConfigStore {
    fn default() -> Self {
        Self {
            active_profile_id: "profile-openai-default".to_string(),
            profiles: vec![LlmProfile {
                id: "profile-openai-default".to_string(),
                name: "OpenAI 兼容默认".to_string(),
                vendor: "OpenAI".to_string(),
                protocol: "openai_compatible".to_string(),
                base_url: "https://api.openai.com/v1".to_string(),
                api_key: String::new(),
                model: "gpt-4.1-mini".to_string(),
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
pub struct LlmModelOption {
    pub id: String,
    pub label: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LlmImageInput {
    pub label: Option<String>,
    pub mime_type: String,
    pub base64: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LlmCompleteRequest {
    pub system_instruction: String,
    pub prompt: String,
    pub json_schema: Option<Value>,
    pub timeout_sec: Option<u64>,
    #[serde(default)]
    pub max_tokens: Option<u32>,
    pub profile_override: Option<LlmProfile>,
    #[serde(default)]
    pub images: Vec<LlmImageInput>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LlmCompleteResponse {
    pub provider: String,
    pub model: String,
    pub text: String,
    pub structured_output: Option<Value>,
}

pub struct LlmState {
    config_path: PathBuf,
    store: Mutex<LlmConfigStore>,
}

impl LlmState {
    pub fn load(config_path: PathBuf) -> Self {
        let store = if config_path.is_file() {
            let raw_store = std::fs::read_to_string(&config_path)
                .map(|raw| LlmConfigStore::from_json_str(&raw))
                .unwrap_or_default();
            let (unsealed, needs_migration) = unseal_store_from_disk(raw_store, &config_path);
            if needs_migration {
                if let Ok(sealed) = seal_store_for_disk(&unsealed, &config_path) {
                    if let Ok(bytes) = serde_json::to_vec_pretty(&sealed) {
                        let _ = crate::atomic_write_bytes(&config_path, &bytes);
                    }
                }
            }
            unsealed
        } else {
            LlmConfigStore::default()
        };
        Self {
            config_path,
            store: Mutex::new(store),
        }
    }

    pub fn active_profile_snapshot(&self) -> Option<LlmProfile> {
        self.store.lock().ok().map(|g| g.active_profile())
    }

    fn current_store(&self) -> Result<LlmConfigStore, String> {
        self.store
            .lock()
            .map(|g| g.clone())
            .map_err(|_| "LLM config lock poisoned".to_string())
    }
}



fn strip_think_blocks(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    loop {
        let lower = rest.to_ascii_lowercase();
        let Some(start) = lower.find("<think>") else {
            out.push_str(rest);
            break;
        };
        out.push_str(&rest[..start]);
        let after_open = &rest[start + "<think>".len()..];
        let after_open_lower = &lower[start + "<think>".len()..];
        if let Some(end_rel) = after_open_lower.find("</think>") {
            rest = &after_open[end_rel + "</think>".len()..];
        } else {
            break;
        }
    }
    out
}

fn try_parse_json_object(candidate: &str) -> Option<Value> {
    match serde_json::from_str::<Value>(candidate.trim()) {
        Ok(Value::Object(map)) => Some(Value::Object(map)),
        _ => None,
    }
}

pub fn extract_json_from_text(text: &str) -> Option<Value> {
    let cleaned = strip_think_blocks(text);
    let trimmed = cleaned.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Some(v) = try_parse_json_object(trimmed) {
        return Some(v);
    }

    // Check all ```...``` fenced blocks.
    let mut fence_rest = trimmed;
    while let Some(open_idx) = fence_rest.find("```") {
        let after_ticks = &fence_rest[open_idx + 3..];
        let body_start = match after_ticks.find('\n') {
            Some(nl) => &after_ticks[nl + 1..],
            None => after_ticks.trim_start_matches(|c: char| c.is_ascii_alphabetic()),
        };
        let Some(close_idx) = body_start.find("```") else {
            break;
        };
        if let Some(v) = try_parse_json_object(&body_start[..close_idx]) {
            return Some(v);
        }
        fence_rest = &body_start[close_idx + 3..];
    }

    // Scan balanced `{ ... }` objects (string/escape aware) to ignore braces in surrounding prose.
    let bytes = trimmed.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] != b'{' {
            i += 1;
            continue;
        }
        let mut depth = 0usize;
        let mut in_string = false;
        let mut escaped = false;
        let mut end = None;
        let mut j = i;
        while j < bytes.len() {
            let b = bytes[j];
            if in_string {
                if escaped {
                    escaped = false;
                } else if b == b'\\' {
                    escaped = true;
                } else if b == b'"' {
                    in_string = false;
                }
            } else if b == b'"' {
                in_string = true;
            } else if b == b'{' {
                depth += 1;
            } else if b == b'}' {
                depth = depth.saturating_sub(1);
                if depth == 0 {
                    end = Some(j);
                    break;
                }
            }
            j += 1;
        }
        if let Some(end_idx) = end {
            if let Some(v) = try_parse_json_object(&trimmed[i..=end_idx]) {
                return Some(v);
            }
            i = end_idx + 1;
        } else {
            i += 1;
        }
    }
    None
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
    let connect_sec = timeout_sec.min(15).max(5);
    let attempt = |no_proxy: bool| async move {
        let mut builder = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(connect_sec))
            .timeout(Duration::from_secs(timeout_sec));
        if no_proxy {
            builder = builder.no_proxy();
        }
        let client = builder
            .build()
            .map_err(|e| (false, format!("创建 HTTP 客户端失败: {e}")))?;
        let mut req = client.post(endpoint).json(body);
        for (k, v) in headers {
            req = req.header(*k, *v);
        }
        let started = Instant::now();
        req.send().await.map_err(|e| {
            // Retry without system proxy on connection failures or fast connect-stage timeouts.
            let retry_no_proxy = (!e.is_timeout() && (e.is_connect() || e.is_request()))
                || (e.is_timeout() && started.elapsed() < Duration::from_secs(connect_sec + 5));
            (
                retry_no_proxy,
                format!("请求{label}失败: {}", format_reqwest_error(&e)),
            )
        })
    };

    match attempt(false).await {
        Ok(resp) => Ok(resp),
        Err((true, first_err)) => attempt(true).await.map_err(|(_, _)| first_err),
        Err((false, err)) => Err(err),
    }
}

async fn complete_with_openai_compatible(
    cfg: &LlmProfile,
    req: &LlmCompleteRequest,
) -> Result<LlmCompleteResponse, String> {
    let base = cfg.base_url.trim().trim_end_matches('/');
    let model = cfg.model.trim();
    if base.is_empty() || model.is_empty() {
        return Err("尚未配置桌面端 OpenAI 兼容接口的 Base URL 或模型名称。请进入左侧「专家与机器设置 → 桌面端多模型与 Antigravity CLI (agy) 推理引擎」补全配置。".to_string());
    }
    let is_local = base.contains("localhost") || base.contains("127.0.0.1");
    if cfg.api_key.trim().is_empty() && !is_local {
        return Err("尚未配置桌面端模型 API Key。请进入左侧「专家与机器设置 → 桌面端多模型与 Antigravity CLI (agy) 推理引擎」填写 API Key。".to_string());
    }

    let endpoint = if base.ends_with("/chat/completions") {
        base.to_string()
    } else {
        format!("{base}/chat/completions")
    };

    let user_content: Value = if req.images.is_empty() {
        json!(req.prompt)
    } else {
        let mut parts: Vec<Value> = vec![json!({ "type": "text", "text": req.prompt })];
        for img in req.images.iter().take(4) {
            if let Some(label) = &img.label {
                parts.push(json!({ "type": "text", "text": format!("[参考图标签] {label}") }));
            }
            let b64 = img.base64.split("base64,").last().unwrap_or(&img.base64).trim();
            parts.push(json!({
                "type": "image_url",
                "image_url": { "url": format!("data:{};base64,{}", img.mime_type, b64) }
            }));
        }
        Value::Array(parts)
    };

    let mut body = json!({
        "model": model,
        "messages": [
            { "role": "system", "content": req.system_instruction },
            { "role": "user", "content": user_content }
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

async fn complete_with_anthropic(
    cfg: &LlmProfile,
    req: &LlmCompleteRequest,
) -> Result<LlmCompleteResponse, String> {
    let model = cfg.model.trim();
    let api_key = cfg.api_key.trim();
    if model.is_empty() || api_key.is_empty() {
        return Err("尚未配置桌面端 Anthropic/Claude 模型名称或 API Key。请进入左侧「专家与机器设置 → 桌面端多模型与 Antigravity CLI (agy) 推理引擎」补全配置。".to_string());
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

    let max_tokens = req.max_tokens.unwrap_or(16384).max(16384);
    let user_content: Value = if req.images.is_empty() {
        json!(req.prompt)
    } else {
        let mut blocks: Vec<Value> = Vec::new();
        for img in req.images.iter().take(4) {
            if let Some(label) = &img.label {
                blocks.push(json!({ "type": "text", "text": format!("[参考图标签] {label}") }));
            }
            let b64 = img.base64.split("base64,").last().unwrap_or(&img.base64).trim();
            blocks.push(json!({
                "type": "image",
                "source": {
                    "type": "base64",
                    "media_type": img.mime_type,
                    "data": b64
                }
            }));
        }
        blocks.push(json!({ "type": "text", "text": req.prompt }));
        Value::Array(blocks)
    };

    let body = json!({
        "model": model,
        "max_tokens": max_tokens,
        "stream": true,
        "system": req.system_instruction,
        "messages": [
            { "role": "user", "content": user_content }
        ]
    });

    let timeout_sec = req.timeout_sec.unwrap_or(300);
    let headers = [
        ("x-api-key", api_key),
        ("anthropic-version", "2023-06-01"),
    ];
    let resp = send_json_post(&endpoint, &headers, &body, timeout_sec, " Claude 接口").await?;
    let status = resp.status();
    let content_type = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_ascii_lowercase();
    let raw_body = resp
        .text()
        .await
        .map_err(|e| format!("读取 Claude 响应失败 ({status}): {}", format_reqwest_error(&e)))?;

    if !status.is_success() {
        let msg = serde_json::from_str::<Value>(&raw_body)
            .ok()
            .and_then(|payload| {
                payload
                    .get("error")
                    .and_then(|e| e.get("message"))
                    .and_then(|m| m.as_str())
                    .or_else(|| payload.get("message").and_then(|m| m.as_str()))
                    .map(|s| s.to_string())
            })
            .unwrap_or_else(|| {
                let preview: String = raw_body.trim().chars().take(200).collect();
                if preview.is_empty() {
                    "Claude 接口返回错误".to_string()
                } else {
                    preview
                }
            });
        return Err(format!("Claude 接口错误 ({status}): {msg}"));
    }

    let trimmed = raw_body.trim_start();
    let text = if content_type.contains("text/event-stream")
        || trimmed.starts_with("event:")
        || trimmed.starts_with("data:")
    {
        parse_anthropic_sse_text(&raw_body)?
    } else {
        let payload: Value = serde_json::from_str(&raw_body)
            .map_err(|e| format!("解析 Claude 响应失败 ({status}): {e}"))?;
        payload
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
            .to_string()
    };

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

fn parse_anthropic_sse_text(raw: &str) -> Result<String, String> {
    let mut out = String::new();
    for line in raw.lines() {
        let trimmed = line.trim();
        let Some(data) = trimmed.strip_prefix("data:") else {
            continue;
        };
        let data = data.trim();
        if data.is_empty() || data == "[DONE]" {
            continue;
        }
        let Ok(ev) = serde_json::from_str::<Value>(data) else {
            continue;
        };
        match ev.get("type").and_then(|t| t.as_str()) {
            Some("error") => {
                let msg = ev
                    .get("error")
                    .and_then(|e| e.get("message"))
                    .and_then(|m| m.as_str())
                    .or_else(|| ev.get("message").and_then(|m| m.as_str()))
                    .unwrap_or("上游流式响应返回错误");
                return Err(format!("Claude 接口错误: {msg}"));
            }
            Some("content_block_delta") => {
                if let Some(delta) = ev.get("delta") {
                    let delta_type = delta.get("type").and_then(|t| t.as_str());
                    if delta_type == Some("text_delta") || delta_type.is_none() {
                        if let Some(t) = delta.get("text").and_then(|s| s.as_str()) {
                            out.push_str(t);
                        }
                    }
                }
            }
            Some("content_block_start") => {
                if let Some(block) = ev.get("content_block") {
                    if block.get("type").and_then(|t| t.as_str()) == Some("text") {
                        if let Some(t) = block.get("text").and_then(|s| s.as_str()) {
                            out.push_str(t);
                        }
                    }
                }
            }
            _ => {}
        }
    }
    Ok(out)
}

#[tauri::command]
pub fn get_llm_config(state: State<'_, LlmState>) -> Result<LlmConfigStore, String> {
    state.current_store()
}

#[tauri::command]
pub async fn save_llm_config(
    state: State<'_, LlmState>,
    config: LlmConfigStore,
) -> Result<LlmConfigStore, String> {
    if config.profiles.is_empty() {
        return Err("至少需要保留一个推理模型配置。".to_string());
    }
    let disk_store = seal_store_for_disk(&config, &state.config_path)?;
    let bytes = serde_json::to_vec_pretty(&disk_store)
        .map_err(|e| format!("Failed to serialize LLM config: {e}"))?;
    crate::atomic_write_bytes(&state.config_path, &bytes)?;
    {
        let mut guard = state
            .store
            .lock()
            .map_err(|_| "LLM config lock poisoned".to_string())?;
        *guard = config.clone();
    }
    Ok(config)
}

pub fn parse_models_json(_provider: &str, payload: &Value) -> Vec<LlmModelOption> {
    let mut out = Vec::new();
    let mut seen = std::collections::HashSet::new();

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
            out.push(LlmModelOption {
                id: id.to_string(),
                label: if label.is_empty() {
                    id.to_string()
                } else {
                    label.to_string()
                },
            });
        }
    }

    out
}

#[tauri::command]
pub async fn fetch_llm_models(profile: LlmProfile) -> Result<Vec<LlmModelOption>, String> {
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
        "openai_compatible" => complete_with_openai_compatible(&profile, &req).await,
        "anthropic" => complete_with_anthropic(&profile, &req).await,
        other => Err(format!("不支持的协议类型: {other}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_openai_models_json() {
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
    }

    #[test]
    fn migrates_legacy_single_llm_config_to_store() {
        let legacy = r#"{"provider":"anthropic","baseUrl":"https://api.minimaxi.com/anthropic/v1","apiKey":"sk-test","model":"MiniMax-M2.5"}"#;
        let store = LlmConfigStore::from_json_str(legacy);
        assert_eq!(store.profiles.len(), 1);
        assert_eq!(store.profiles[0].vendor, "MiniMax");
        assert_eq!(store.profiles[0].protocol, "anthropic");
        assert_eq!(store.profiles[0].model, "MiniMax-M2.5");
        assert_eq!(store.active_profile().api_key, "sk-test");
    }

    #[test]
    fn seals_api_keys_on_disk_and_migrates_legacy_plaintext() {
        let dir = std::env::temp_dir().join(format!("avds-llm-seal-test-{}", std::process::id()));
        let _ = std::fs::create_dir_all(&dir);
        let cfg_path = dir.join("llm-config.json");

        let plain_store = LlmConfigStore {
            active_profile_id: "p1".to_string(),
            profiles: vec![LlmProfile {
                id: "p1".to_string(),
                name: "MiniMax".to_string(),
                vendor: "MiniMax".to_string(),
                protocol: "anthropic".to_string(),
                base_url: "https://api.minimaxi.com/anthropic".to_string(),
                api_key: "sk-ant-secret-plaintext-123456".to_string(),
                model: "MiniMax-M2.7".to_string(),
            }],
        };

        // Simulate legacy plaintext file on disk -> LlmState::load should migrate and scrub disk file
        let legacy_bytes = serde_json::to_vec_pretty(&plain_store).unwrap();
        std::fs::write(&cfg_path, &legacy_bytes).unwrap();

        let state = LlmState::load(cfg_path.clone());
        assert_eq!(
            state.active_profile_snapshot().unwrap().api_key,
            "sk-ant-secret-plaintext-123456"
        );

        let disk_raw = std::fs::read_to_string(&cfg_path).unwrap();
        assert!(!disk_raw.contains("sk-ant-secret-plaintext-123456"));
        assert!(disk_raw.contains(DPAPI_PREFIX) || disk_raw.contains(ENC_PREFIX));

        // Reloading from sealed disk file restores plaintext in memory
        let reloaded = LlmState::load(cfg_path.clone());
        assert_eq!(
            reloaded.active_profile_snapshot().unwrap().api_key,
            "sk-ant-secret-plaintext-123456"
        );

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn parses_anthropic_sse_text_and_ignores_thinking_deltas() {
        let sse = concat!(
            "event: content_block_delta\n",
            "data: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"thinking_delta\",\"thinking\":\"let me think\"}}\n\n",
            "event: content_block_delta\n",
            "data: {\"type\":\"content_block_delta\",\"index\":1,\"delta\":{\"type\":\"text_delta\",\"text\":\"{\\\"shots\\\":[{\\\"title\\\":\"}}\n\n",
            "event: content_block_delta\n",
            "data: {\"type\":\"content_block_delta\",\"index\":1,\"delta\":{\"type\":\"text_delta\",\"text\":\"\\\"雨夜\\\"}]}\"}}\n\n",
            "data: [DONE]\n"
        );
        let text = parse_anthropic_sse_text(sse).unwrap();
        assert_eq!(text, "{\"shots\":[{\"title\":\"雨夜\"}]}");

        let err_sse = "event: error\ndata: {\"type\":\"error\",\"error\":{\"message\":\"overloaded\"}}\n";
        let err = parse_anthropic_sse_text(err_sse).unwrap_err();
        assert!(err.contains("overloaded"));
    }
}
