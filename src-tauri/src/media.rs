use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Manager, State};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::process::Command;

use crate::llm;
use crate::{atomic_write_bytes, import_asset_in_dir, validate_safe_id, WorkspaceState};

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

const BRIDGE_PORT: u16 = 3737;
const MAX_BRIDGE_PROFILES: usize = 8;
const MAX_RESULT_BYTES: usize = 256 * 1024 * 1024;
const MAX_CHUNK_BYTES: usize = 16 * 1024 * 1024;
static JOB_SEQ: AtomicU64 = AtomicU64::new(1);

pub(crate) fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn generate_hex_token(byte_len: usize) -> String {
    let mut buf = vec![0u8; byte_len];
    if getrandom::getrandom(&mut buf).is_ok() {
        return hex::encode(buf);
    }
    let mut seed = Vec::with_capacity(64);
    seed.extend_from_slice(&now_ms().to_le_bytes());
    seed.extend_from_slice(&std::process::id().to_le_bytes());
    seed.extend_from_slice(&JOB_SEQ.fetch_add(1, Ordering::Relaxed).to_le_bytes());
    let mut hasher = Sha256::new();
    hasher.update(&seed);
    let digest = hex::encode(hasher.finalize());
    digest.chars().take(byte_len * 2).collect()
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

// ---------- Config & Profiles ----------

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct MediaConfig {
    pub default_image_engine: String, // "muse" | "gemini-web" | "agy" | "comfyui"
    pub default_video_engine: String, // "muse" | "comfyui"
    pub agy_image_model: String,
    pub gemini_web_enabled: bool,
    #[serde(default = "default_comfyui_url")]
    pub comfyui_url: String,
    #[serde(default)]
    pub comfyui_dir: String,
    #[serde(default = "default_true")]
    pub comfyui_auto_launch: bool,
    #[serde(default)]
    pub comfyui_active_workflows: HashMap<String, String>,
}

fn default_comfyui_url() -> String {
    "http://127.0.0.1:8188".to_string()
}

fn default_true() -> bool {
    true
}

impl Default for MediaConfig {
    fn default() -> Self {
        Self {
            default_image_engine: "muse".to_string(),
            default_video_engine: "muse".to_string(),
            agy_image_model: String::new(),
            gemini_web_enabled: true,
            comfyui_url: default_comfyui_url(),
            comfyui_dir: String::new(),
            comfyui_auto_launch: true,
            comfyui_active_workflows: HashMap::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BridgeProfile {
    pub id: String,
    pub label: String,
    pub token: String,
    pub created_at: u64,
    pub ever_connected_at: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct BridgeProfilesStore {
    pub profiles: Vec<BridgeProfile>,
    pub active_profile_id: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BridgeProfilePublic {
    pub id: String,
    pub label: String,
    pub token_preview: String,
    pub is_active: bool,
    pub created_at: u64,
    pub ever_connected_at: Option<u64>,
    pub last_seen_at: Option<u64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BridgeStatus {
    pub port: u16,
    pub listening: bool,
    pub listen_error: Option<String>,
    pub active_profile_id: Option<String>,
    pub profiles: Vec<BridgeProfilePublic>,
    pub tunnel_hostname: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CreatedBridgeProfile {
    pub profile: BridgeProfilePublic,
    pub token: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GeminiWebStatus {
    pub browser_found: bool,
    pub browser_name: Option<String>,
    pub browser_path: Option<String>,
    pub logged_in: bool,
    pub last_error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GeminiWebLoginResult {
    pub ok: bool,
    pub logged_in: bool,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaJob {
    pub job_id: String,
    pub project_id: String,
    pub target_type: String, // "asset" | "shot"
    pub target_id: String,
    pub kind: String,        // "image" | "video"
    pub engine: String,      // "muse" | "gemini-web" | "agy"
    pub bridge_kind: Option<String>, // "direct-image" | "task-image" | "task-video"
    pub status: String,      // "queued" | "claimed" | "running" | "succeeded" | "failed" | "cancelled"
    pub prompt: String,
    pub ratio: String,
    pub duration_sec: Option<u32>,
    pub ref_paths: Vec<String>,
    pub ref_titles: Vec<String>,
    pub output_storage_key: Option<String>,
    pub output_file_name: Option<String>,
    pub error: Option<String>,
    #[serde(default)]
    pub progress: Option<Value>,
    pub created_at: u64,
    pub updated_at: u64,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaGenSubmitRequest {
    pub project_id: String,
    pub target_type: String, // "asset" | "shot"
    pub target_id: String,
    pub kind: String,        // "image" | "video"
    pub engine: String,      // "muse" | "gemini-web" | "agy"
    pub prompt: String,
    pub ratio: Option<String>,
    pub duration_sec: Option<u32>,
    pub ref_storage_keys: Option<Vec<String>>,
    pub ref_titles: Option<Vec<String>>,
}

pub(crate) struct MediaInner {
    config_path: PathBuf,
    bridge_path: PathBuf,
    app_data_dir: PathBuf,
    workspace_dir: PathBuf,
    pub(crate) config: MediaConfig,
    bridge_store: BridgeProfilesStore,
    last_seen_by_profile: HashMap<String, u64>,
    pub(crate) jobs: Vec<MediaJob>,
    bridge_listening: bool,
    bridge_listen_error: Option<String>,
}

#[derive(Clone)]
pub struct MediaState {
    app: Option<AppHandle>,
    pub(crate) inner: Arc<Mutex<MediaInner>>,
}

impl MediaState {
    pub fn load(
        app: AppHandle,
        config_dir: PathBuf,
        app_data_dir: PathBuf,
        workspace_dir: PathBuf,
    ) -> Self {
        Self::new_inner(Some(app), config_dir, app_data_dir, workspace_dir)
    }

    fn new_inner(
        app: Option<AppHandle>,
        config_dir: PathBuf,
        app_data_dir: PathBuf,
        workspace_dir: PathBuf,
    ) -> Self {
        let config_path = config_dir.join("media-config.json");
        let bridge_path = config_dir.join("bridge-profiles.json");
        let config = fs::read_to_string(&config_path)
            .ok()
            .and_then(|s| serde_json::from_str::<MediaConfig>(&s).ok())
            .unwrap_or_default();
        let bridge_store = fs::read_to_string(&bridge_path)
            .ok()
            .and_then(|s| parse_bridge_store_json(&s).ok())
            .unwrap_or_default();
        Self {
            app,
            inner: Arc::new(Mutex::new(MediaInner {
                config_path,
                bridge_path,
                app_data_dir,
                workspace_dir,
                config,
                bridge_store,
                last_seen_by_profile: HashMap::new(),
                jobs: Vec::new(),
                bridge_listening: false,
                bridge_listen_error: None,
            })),
        }
    }

    fn sync_workspace_dir(&self, ws_dir: PathBuf) {
        if let Ok(mut g) = self.inner.lock() {
            g.workspace_dir = ws_dir;
        }
    }
}

fn mask_token(token: &str) -> String {
    let chars: Vec<char> = token.chars().collect();
    if chars.len() <= 8 {
        return "****".to_string();
    }
    let head: String = chars.iter().take(4).collect();
    let tail: String = chars.iter().skip(chars.len() - 4).collect();
    format!("{head}****{tail}")
}

fn to_public_profile(
    p: &BridgeProfile,
    active_id: Option<&str>,
    last_seen: &HashMap<String, u64>,
) -> BridgeProfilePublic {
    BridgeProfilePublic {
        id: p.id.clone(),
        label: p.label.clone(),
        token_preview: mask_token(&p.token),
        is_active: active_id == Some(p.id.as_str()),
        created_at: p.created_at,
        ever_connected_at: p.ever_connected_at,
        last_seen_at: last_seen.get(&p.id).copied(),
    }
}

pub fn parse_bridge_store_json(raw: &str) -> Result<BridgeProfilesStore, String> {
    let val: Value = serde_json::from_str(raw).map_err(|e| format!("JSON 解析失败: {e}"))?;
    if let Some(arr) = val.get("profiles").and_then(|v| v.as_array()) {
        let mut profiles = Vec::new();
        for item in arr.iter().take(MAX_BRIDGE_PROFILES) {
            let id = item.get("id").and_then(|v| v.as_str()).unwrap_or("").trim();
            let token = item.get("token").and_then(|v| v.as_str()).unwrap_or("").trim();
            if id.is_empty() || token.is_empty() {
                continue;
            }
            let label = item
                .get("label")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("未命名账号")
                .to_string();
            let created_at = item.get("createdAt").and_then(|v| v.as_u64()).unwrap_or(0);
            let ever_connected_at = item.get("everConnectedAt").and_then(|v| v.as_u64());
            profiles.push(BridgeProfile {
                id: id.to_string(),
                label,
                token: token.to_string(),
                created_at,
                ever_connected_at,
            });
        }
        let active_id = val
            .get("activeProfileId")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string())
            .filter(|id| profiles.iter().any(|p| &p.id == id))
            .or_else(|| profiles.first().map(|p| p.id.clone()));
        return Ok(BridgeProfilesStore {
            profiles,
            active_profile_id: active_id,
        });
    }
    if let Some(tok) = val.get("token").and_then(|v| v.as_str()).map(str::trim).filter(|s| !s.is_empty()) {
        let id = "imported-primary".to_string();
        return Ok(BridgeProfilesStore {
            profiles: vec![BridgeProfile {
                id: id.clone(),
                label: "主账号".to_string(),
                token: tok.to_string(),
                created_at: now_ms(),
                ever_connected_at: None,
            }],
            active_profile_id: Some(id),
        });
    }
    Err("未在 JSON 中找到有效的 profiles 或 token 字段".to_string())
}

fn read_cloudflared_hostname() -> Option<String> {
    let home = std::env::var("USERPROFILE").or_else(|_| std::env::var("HOME")).ok()?;
    let cfg_path = PathBuf::from(home).join(".cloudflared").join("config.yml");
    let raw = fs::read_to_string(cfg_path).ok()?;
    for line in raw.lines() {
        let trimmed = line.trim();
        if let Some(rest) = trimmed.strip_prefix("hostname:").or_else(|| trimmed.strip_prefix("- hostname:")) {
            let host = rest.trim().trim_matches('"').trim_matches('\'');
            if !host.is_empty() {
                return Some(host.to_string());
            }
        }
    }
    None
}

fn persist_bridge_store(path: &Path, store: &BridgeProfilesStore) -> Result<(), String> {
    let bytes = serde_json::to_vec_pretty(store)
        .map_err(|e| format!("序列化桥配置失败: {e}"))?;
    atomic_write_bytes(path, &bytes)
}

// ---------- Ratio & Pixel Calibration (aligned with YoYoBridge) ----------

pub fn normalize_image_ratio(ratio: Option<&str>) -> &'static str {
    let raw = ratio.unwrap_or("").trim();
    match raw {
        "16:9" => "16:9",
        "9:16" => "9:16",
        "1:1" => "1:1",
        "3:2" => "3:2",
        "2:3" => "2:3",
        "4:3" => "4:3",
        "3:4" => "3:4",
        "21:9" | "2.39:1" => "21:9",
        _ => "16:9",
    }
}

pub fn image_size_for_ratio(ratio: &str) -> &'static str {
    match ratio {
        "16:9" => "2048x1152",
        "9:16" => "1152x2048",
        "1:1" => "1600x1600",
        "3:2" => "1920x1280",
        "2:3" => "1280x1920",
        "4:3" => "1792x1344",
        "3:4" => "1344x1792",
        "21:9" => "2352x1008",
        _ => "2048x1152",
    }
}

pub fn compute_video_size(ratio: Option<&str>) -> String {
    let raw = ratio.unwrap_or("").trim();
    let (w, h) = match raw.split_once(':') {
        Some((a, b)) => match (a.trim().parse::<f64>(), b.trim().parse::<f64>()) {
            (Ok(w), Ok(h)) if w > 0.0 && h > 0.0 => (w, h),
            _ => (16.0, 9.0),
        },
        None => (16.0, 9.0),
    };
    let even = |v: f64| -> u32 { ((v / 2.0).round() as u32).max(1) * 2 };
    if w >= h {
        let width = even(720.0 * w / h);
        format!("{width}x720")
    } else {
        let height = even(720.0 * h / w);
        format!("720x{height}")
    }
}

pub fn build_bridge_job_wire(job: &MediaJob) -> Value {
    let bridge_kind = job.bridge_kind.as_deref().unwrap_or("direct-image");
    let payload = if bridge_kind == "direct-image" {
        json!({
            "prompt": job.prompt,
            "ratio": normalize_image_ratio(Some(&job.ratio)),
        })
    } else if bridge_kind == "task-image" {
        let ratio = normalize_image_ratio(Some(&job.ratio));
        let size = image_size_for_ratio(ratio);
        let refs: Vec<Value> = job
            .ref_paths
            .iter()
            .enumerate()
            .map(|(i, p)| {
                let ext = Path::new(p).extension().and_then(|e| e.to_str()).unwrap_or("png");
                let title = job.ref_titles.get(i).cloned().unwrap_or_else(|| format!("参考图 {}", i + 1));
                json!({
                    "kind": "image",
                    "title": title,
                    "relPath": format!("_bridge/{}/ref-{}.{}", job.job_id, i + 1, ext),
                })
            })
            .collect();
        json!({
            "message": format!("画幅比例：{ratio}，确切像素尺寸：{size}（宽x高）\n{}", job.prompt),
            "parsed": {
                "prompt": job.prompt,
                "refs": refs,
            }
        })
    } else {
        // task-video
        let size = compute_video_size(Some(&job.ratio));
        let duration = job.duration_sec.unwrap_or(5).clamp(1, 30);
        let refs: Vec<Value> = job
            .ref_paths
            .iter()
            .enumerate()
            .map(|(i, p)| {
                let ext = Path::new(p).extension().and_then(|e| e.to_str()).unwrap_or("png");
                let title = job.ref_titles.get(i).cloned().unwrap_or_else(|| format!("参考图 {}", i + 1));
                json!({
                    "kind": "image",
                    "title": title,
                    "relPath": format!("_bridge/{}/ref-{}.{}", job.job_id, i + 1, ext),
                })
            })
            .collect();
        json!({
            "message": format!("画幅比例：{}，确切像素尺寸：{size}（宽x高）\n{}", job.ratio, job.prompt),
            "parsed": {
                "prompt": job.prompt,
                "durationSeconds": duration,
                "refs": refs,
            }
        })
    };

    json!({
        "jobId": job.job_id,
        "kind": bridge_kind,
        "status": job.status,
        "projectId": job.project_id,
        "nodeId": null,
        "expectsAction": null,
        "payload": payload,
        "error": job.error,
        "createdAt": job.created_at,
        "updatedAt": job.updated_at,
    })
}

// ---------- Embedded HTTP Bridge Server (127.0.0.1:3737) ----------

pub fn spawn_bridge_server(state: MediaState) {
    tauri::async_runtime::spawn(async move {
        match TcpListener::bind(("127.0.0.1", BRIDGE_PORT)).await {
            Ok(listener) => {
                if let Ok(mut g) = state.inner.lock() {
                    g.bridge_listening = true;
                    g.bridge_listen_error = None;
                }
                loop {
                    if let Ok((stream, _)) = listener.accept().await {
                        let st = state.clone();
                        tokio::spawn(async move {
                            let _ = handle_http_conn(stream, st).await;
                        });
                    }
                }
            }
            Err(err) => {
                if let Ok(mut g) = state.inner.lock() {
                    g.bridge_listening = false;
                    g.bridge_listen_error = Some(format!(
                        "端口 {BRIDGE_PORT} 已被占用（如旧版 YoYo 正在运行请先关闭）：{err}"
                    ));
                }
            }
        }
    });
}

struct ParsedHttpReq {
    method: String,
    path: String,
    headers: HashMap<String, String>,
    body: Vec<u8>,
}

async fn read_http_request(stream: &mut TcpStream) -> Result<ParsedHttpReq, String> {
    let mut buf = Vec::with_capacity(8192);
    let mut tmp = [0u8; 4096];
    let header_end = loop {
        let n = stream.read(&mut tmp).await.map_err(|e| e.to_string())?;
        if n == 0 {
            return Err("eof".to_string());
        }
        buf.extend_from_slice(&tmp[..n]);
        if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
            break pos;
        }
        if buf.len() > 64 * 1024 {
            return Err("headers_too_large".to_string());
        }
    };

    let head_str = String::from_utf8_lossy(&buf[..header_end]);
    let mut lines = head_str.split("\r\n");
    let req_line = lines.next().ok_or_else(|| "empty_request".to_string())?;
    let mut parts = req_line.split_whitespace();
    let method = parts.next().unwrap_or("").to_ascii_uppercase();
    let raw_target = parts.next().unwrap_or("/");
    let path = raw_target.split('?').next().unwrap_or("/").to_string();

    let mut headers = HashMap::new();
    for line in lines {
        if let Some((k, v)) = line.split_once(':') {
            headers.insert(k.trim().to_ascii_lowercase(), v.trim().to_string());
        }
    }

    let content_len = headers
        .get("content-length")
        .and_then(|v| v.parse::<usize>().ok())
        .unwrap_or(0);
    if content_len > MAX_RESULT_BYTES {
        return Err("body_too_large".to_string());
    }

    let mut body = buf[header_end + 4..].to_vec();
    while body.len() < content_len {
        let n = stream.read(&mut tmp).await.map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        body.extend_from_slice(&tmp[..n]);
    }
    body.truncate(content_len);

    Ok(ParsedHttpReq {
        method,
        path,
        headers,
        body,
    })
}

async fn write_http_response(
    stream: &mut TcpStream,
    status: u16,
    status_text: &str,
    extra_headers: &[(&str, String)],
    body: &[u8],
) -> Result<(), String> {
    let mut head = format!(
        "HTTP/1.1 {status} {status_text}\r\nContent-Length: {}\r\nConnection: close\r\n",
        body.len()
    );
    for (k, v) in extra_headers {
        head.push_str(&format!("{k}: {v}\r\n"));
    }
    head.push_str("\r\n");
    stream.write_all(head.as_bytes()).await.map_err(|e| e.to_string())?;
    if !body.is_empty() {
        stream.write_all(body).await.map_err(|e| e.to_string())?;
    }
    stream.flush().await.map_err(|e| e.to_string())
}

async fn write_json_response(stream: &mut TcpStream, status: u16, val: Value) -> Result<(), String> {
    let text = match status {
        200 => "OK",
        400 => "Bad Request",
        401 => "Unauthorized",
        404 => "Not Found",
        409 => "Conflict",
        413 => "Payload Too Large",
        422 => "Unprocessable Entity",
        503 => "Service Unavailable",
        _ => "Error",
    };
    let bytes = serde_json::to_vec(&val).unwrap_or_else(|_| b"{}".to_vec());
    write_http_response(
        stream,
        status,
        text,
        &[("Content-Type", "application/json; charset=utf-8".to_string())],
        &bytes,
    )
    .await
}

async fn handle_http_conn(mut stream: TcpStream, state: MediaState) -> Result<(), String> {
    let req = read_http_request(&mut stream).await?;
    if req.path == "/healthz" {
        return write_json_response(
            &mut stream,
            200,
            json!({ "ok": true, "app": "ai-video-director-studio-bridge" }),
        )
        .await;
    }

    if !req.path.starts_with("/bridge/") {
        return write_json_response(&mut stream, 404, json!({ "error": "not_found" })).await;
    }

    let presented_token = req
        .headers
        .get("x-bridge-token")
        .cloned()
        .or_else(|| {
            req.headers
                .get("authorization")
                .and_then(|v| v.strip_prefix("Bearer ").or_else(|| v.strip_prefix("bearer ")))
                .map(|s| s.trim().to_string())
        });

    enum AuthResult {
        Unconfigured,
        Invalid,
        Valid { is_active: bool },
    }

    let auth = {
        let mut g = state.inner.lock().map_err(|_| "lock poisoned".to_string())?;
        if g.bridge_store.profiles.is_empty() {
            AuthResult::Unconfigured
        } else if let Some(tok) = presented_token.as_deref() {
            let matched = g
                .bridge_store
                .profiles
                .iter()
                .position(|p| constant_time_eq(p.token.as_bytes(), tok.as_bytes()));
            if let Some(idx) = matched {
                let pid = g.bridge_store.profiles[idx].id.clone();
                let is_active = g.bridge_store.active_profile_id.as_deref() == Some(pid.as_str());
                let ts = now_ms();
                g.last_seen_by_profile.insert(pid, ts);
                if g.bridge_store.profiles[idx].ever_connected_at.is_none() {
                    g.bridge_store.profiles[idx].ever_connected_at = Some(ts);
                    let _ = persist_bridge_store(&g.bridge_path, &g.bridge_store);
                }
                AuthResult::Valid { is_active }
            } else {
                AuthResult::Invalid
            }
        } else {
            AuthResult::Invalid
        }
    };

    let is_active = match auth {
        AuthResult::Unconfigured => {
            return write_json_response(&mut stream, 503, json!({ "error": "bridge_not_configured" })).await;
        }
        AuthResult::Invalid => {
            return write_json_response(&mut stream, 401, json!({ "error": "invalid_bridge_token" })).await;
        }
        AuthResult::Valid { is_active } => is_active,
    };

    if req.method == "GET" && req.path == "/bridge/pending" {
        if !is_active {
            return write_json_response(&mut stream, 200, json!({ "jobs": [], "inactive": true })).await;
        }
        let jobs: Vec<Value> = {
            let g = state.inner.lock().map_err(|_| "lock poisoned".to_string())?;
            g.jobs
                .iter()
                .filter(|j| j.engine == "muse" && j.status == "queued")
                .take(3)
                .map(build_bridge_job_wire)
                .collect()
        };
        return write_json_response(&mut stream, 200, json!({ "jobs": jobs })).await;
    }

    if req.method == "POST" && req.path == "/bridge/ack-claim" {
        let body: Value = serde_json::from_slice(&req.body).unwrap_or(Value::Null);
        let job_id = body.get("jobId").and_then(|v| v.as_str()).unwrap_or("");
        if !is_active {
            return write_json_response(&mut stream, 200, json!({ "jobId": job_id, "status": "inactive" })).await;
        }
        if job_id.is_empty() {
            return write_json_response(&mut stream, 400, json!({ "error": "jobId_required" })).await;
        }
        let ack = {
            let mut g = state.inner.lock().map_err(|_| "lock poisoned".to_string())?;
            if let Some(job) = g.jobs.iter_mut().find(|j| j.job_id == job_id) {
                if job.status == "queued" {
                    job.status = "claimed".to_string();
                    job.updated_at = now_ms();
                }
                Some((job.job_id.clone(), job.status.clone()))
            } else {
                None
            }
        };
        if let Some((jid, st)) = ack {
            return write_json_response(&mut stream, 200, json!({ "jobId": jid, "status": st })).await;
        }
        return write_json_response(&mut stream, 404, json!({ "error": "job_not_found" })).await;
    }

    if req.method == "GET" && req.path.starts_with("/bridge/files/_bridge/") {
        let rest = &req.path["/bridge/files/_bridge/".len()..];
        let mut segs = rest.splitn(2, '/');
        let job_id = segs.next().unwrap_or("");
        let file_seg = segs.next().unwrap_or("");
        let target_path = {
            let g = state.inner.lock().map_err(|_| "lock poisoned".to_string())?;
            let job = g.jobs.iter().find(|j| j.job_id == job_id);
            let idx = file_seg
                .strip_prefix("ref-")
                .and_then(|s| s.split('.').next())
                .and_then(|n| n.parse::<usize>().ok())
                .and_then(|n| n.checked_sub(1));
            match (job, idx) {
                (Some(j), Some(i)) => j.ref_paths.get(i).map(PathBuf::from),
                _ => None,
            }
        };
        let Some(path) = target_path else {
            return write_json_response(&mut stream, 404, json!({ "error": "file_not_found" })).await;
        };
        let Ok(bytes) = fs::read(&path) else {
            return write_json_response(&mut stream, 404, json!({ "error": "file_not_found" })).await;
        };
        let total = bytes.len();
        if let Some(range) = req.headers.get("range").and_then(|r| r.strip_prefix("bytes=")) {
            if let Some((s, e)) = range.split_once('-') {
                let start = s.parse::<usize>().unwrap_or(0);
                let end = if e.is_empty() {
                    total.saturating_sub(1)
                } else {
                    e.parse::<usize>().unwrap_or(total.saturating_sub(1)).min(total.saturating_sub(1))
                };
                if start >= total || end < start {
                    return write_http_response(
                        &mut stream,
                        416,
                        "Range Not Satisfiable",
                        &[("Content-Range", format!("bytes */{total}"))],
                        &[],
                    )
                    .await;
                }
                return write_http_response(
                    &mut stream,
                    206,
                    "Partial Content",
                    &[
                        ("Content-Type", "application/octet-stream".to_string()),
                        ("Accept-Ranges", "bytes".to_string()),
                        ("Content-Range", format!("bytes {start}-{end}/{total}")),
                    ],
                    &bytes[start..=end],
                )
                .await;
            }
        }
        return write_http_response(
            &mut stream,
            200,
            "OK",
            &[
                ("Content-Type", "application/octet-stream".to_string()),
                ("Accept-Ranges", "bytes".to_string()),
            ],
            &bytes,
        )
        .await;
    }

    if req.method == "POST" && req.path == "/bridge/fail" {
        let body: Value = serde_json::from_slice(&req.body).unwrap_or(Value::Null);
        let job_id = body.get("jobId").and_then(|v| v.as_str()).unwrap_or("");
        if job_id.is_empty() {
            return write_json_response(&mut stream, 400, json!({ "error": "jobId_required" })).await;
        }
        let error = body
            .get("error")
            .and_then(|v| v.as_str())
            .unwrap_or("云端生成失败")
            .chars()
            .take(1000)
            .collect::<String>();
        let outcome = {
            let mut g = state.inner.lock().map_err(|_| "lock poisoned".to_string())?;
            if let Some(job) = g.jobs.iter_mut().find(|j| j.job_id == job_id) {
                if job.status == "succeeded" || job.status == "failed" {
                    Some((job.job_id.clone(), job.status.clone(), true))
                } else {
                    job.status = "failed".to_string();
                    job.error = Some(error);
                    job.updated_at = now_ms();
                    Some((job.job_id.clone(), "failed".to_string(), false))
                }
            } else {
                None
            }
        };
        let Some((jid, st, dup)) = outcome else {
            return write_json_response(&mut stream, 404, json!({ "error": "job_not_found" })).await;
        };
        if dup {
            return write_json_response(&mut stream, 200, json!({ "jobId": jid, "status": st, "duplicate": true })).await;
        }
        return write_json_response(&mut stream, 200, json!({ "jobId": jid, "status": "failed" })).await;
    }

    if req.method == "POST" && req.path == "/bridge/result" {
        return handle_bridge_result(&mut stream, &req, &state).await;
    }

    write_json_response(&mut stream, 404, json!({ "error": "unknown_bridge_route" })).await
}

async fn handle_bridge_result(
    stream: &mut TcpStream,
    req: &ParsedHttpReq,
    state: &MediaState,
) -> Result<(), String> {
    let job_id = req.headers.get("x-job-id").cloned().unwrap_or_default();
    if job_id.is_empty() {
        return write_json_response(stream, 400, json!({ "error": "jobId_required" })).await;
    }

    let found = {
        let g = state.inner.lock().map_err(|_| "lock poisoned".to_string())?;
        g.jobs.iter().find(|j| j.job_id == job_id).map(|job| {
            (
                job.project_id.clone(),
                if job.status == "succeeded" || job.status == "failed" {
                    Some(job.status.clone())
                } else {
                    None
                },
                g.app_data_dir.clone(),
                g.workspace_dir.clone(),
            )
        })
    };
    let Some((project_id, already_settled, app_data_dir, workspace_dir)) = found else {
        return write_json_response(stream, 404, json!({ "error": "job_not_found" })).await;
    };

    if let Some(st) = already_settled {
        return write_json_response(stream, 200, json!({ "jobId": job_id, "status": st, "duplicate": true })).await;
    }

    let tmp_dir = app_data_dir.join("bridge-tmp");
    let _ = fs::create_dir_all(&tmp_dir);
    let tmp_path = tmp_dir.join(format!("{job_id}.part"));
    let count_path = tmp_dir.join(format!("{job_id}.chunks"));

    let chunk_idx = req.headers.get("x-chunk-index").and_then(|v| v.parse::<usize>().ok());
    let chunk_total = req.headers.get("x-chunk-total").and_then(|v| v.parse::<usize>().ok());

    let final_bytes: Vec<u8> = if let (Some(idx), Some(total)) = (chunk_idx, chunk_total) {
        if total == 0 || idx >= total {
            return write_json_response(stream, 400, json!({ "error": "invalid_chunk_headers" })).await;
        }
        if req.body.is_empty() {
            return write_json_response(stream, 400, json!({ "error": "empty_chunk" })).await;
        }
        if req.body.len() > MAX_CHUNK_BYTES {
            return write_json_response(stream, 413, json!({ "error": "chunk_too_large" })).await;
        }
        let received = fs::read_to_string(&count_path)
            .ok()
            .and_then(|s| s.trim().parse::<usize>().ok())
            .unwrap_or(0);
        if idx < received {
            return write_json_response(stream, 200, json!({ "jobId": job_id, "status": "chunk_received", "index": idx, "duplicate": true })).await;
        }
        if idx > received {
            return write_json_response(stream, 409, json!({ "error": "chunk_out_of_order", "expected": received })).await;
        }
        if idx == 0 {
            fs::write(&tmp_path, &req.body).map_err(|e| e.to_string())?;
        } else {
            use std::io::Write;
            let mut f = fs::OpenOptions::new().append(true).open(&tmp_path).map_err(|e| e.to_string())?;
            f.write_all(&req.body).map_err(|e| e.to_string())?;
        }
        fs::write(&count_path, (received + 1).to_string()).map_err(|e| e.to_string())?;
        if idx + 1 < total {
            return write_json_response(stream, 200, json!({ "jobId": job_id, "status": "chunk_received", "index": idx })).await;
        }
        let bytes = fs::read(&tmp_path).map_err(|e| e.to_string())?;
        let _ = fs::remove_file(&tmp_path);
        let _ = fs::remove_file(&count_path);
        bytes
    } else {
        if req.body.is_empty() {
            return write_json_response(stream, 400, json!({ "error": "empty_body" })).await;
        }
        req.body.clone()
    };

    if let Some(expected_sha) = req.headers.get("x-content-sha256").map(|s| s.trim().to_ascii_lowercase()) {
        if !expected_sha.is_empty() {
            let mut hasher = Sha256::new();
            hasher.update(&final_bytes);
            let actual = hex::encode(hasher.finalize());
            if actual != expected_sha {
                return write_json_response(stream, 422, json!({ "error": "checksum_mismatch" })).await;
            }
        }
    }

    let raw_name = req
        .headers
        .get("x-file-name")
        .cloned()
        .unwrap_or_else(|| format!("bridge-{job_id}.bin"));
    let file_name = Path::new(&raw_name)
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("result.bin");

    let imported = import_asset_in_dir(&workspace_dir, &project_id, file_name, &final_bytes)?;
    {
        let mut g = state.inner.lock().map_err(|_| "lock poisoned".to_string())?;
        if let Some(job) = g.jobs.iter_mut().find(|j| j.job_id == job_id) {
            job.status = "succeeded".to_string();
            job.output_storage_key = Some(imported.storage_key);
            job.output_file_name = Some(imported.file_name);
            job.updated_at = now_ms();
        }
    }
    write_json_response(stream, 200, json!({ "jobId": job_id, "status": "done" })).await
}

// ---------- Gemini Web Worker Helper ----------

fn resolve_gemini_worker_script(app: Option<&AppHandle>) -> Result<PathBuf, String> {
    if let Some(handle) = app {
        if let Ok(res_dir) = handle.path().resource_dir() {
            let candidate = res_dir.join("resources").join("gemini-web-worker.mjs");
            if candidate.is_file() {
                return Ok(candidate);
            }
            let direct = res_dir.join("gemini-web-worker.mjs");
            if direct.is_file() {
                return Ok(direct);
            }
        }
    }
    let dev_path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("resources")
        .join("gemini-web-worker.mjs");
    if dev_path.is_file() {
        return Ok(dev_path);
    }
    Err("未找到 gemini-web-worker.mjs 脚本资源".to_string())
}

fn resolve_js_runtime() -> Result<String, String> {
    for bin in ["node", "bun"] {
        let mut cmd = std::process::Command::new(bin);
        cmd.arg("--version")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }
        if cmd.status().is_ok_and(|s| s.success()) {
            return Ok(bin.to_string());
        }
    }
    Err("未检测到 node (>=22) 或 bun 运行时，无法启动 Gemini 网页生图".to_string())
}

async fn run_gemini_worker(
    app: Option<&AppHandle>,
    args: &[String],
    timeout_sec: u64,
) -> Result<Value, String> {
    let runtime = resolve_js_runtime()?;
    let script = resolve_gemini_worker_script(app)?;
    let mut cmd = Command::new(&runtime);
    cmd.arg(&script).args(args);
    cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let child = cmd.spawn().map_err(|e| format!("启动 Gemini Worker 失败: {e}"))?;
    let output = tokio::time::timeout(
        std::time::Duration::from_secs(timeout_sec),
        child.wait_with_output(),
    )
    .await
    .map_err(|_| format!("Gemini Worker 执行超时（>{timeout_sec}s）"))?
    .map_err(|e| format!("等待 Gemini Worker 失败: {e}"))?;

    let stdout = String::from_utf8_lossy(&output.stdout);
    let last_line = stdout.lines().rev().find(|l| !l.trim().is_empty()).unwrap_or("{}");
    let val: Value = serde_json::from_str(last_line).map_err(|_| {
        let err_tail = String::from_utf8_lossy(&output.stderr);
        format!("Gemini Worker 返回无效 JSON: {} {}", last_line, err_tail.trim())
    })?;
    if val.get("ok").and_then(|v| v.as_bool()) == Some(false) {
        let msg = val
            .get("error")
            .and_then(|v| v.as_str())
            .or_else(|| val.get("message").and_then(|v| v.as_str()))
            .unwrap_or("Gemini 网页生图失败");
        return Err(msg.to_string());
    }
    Ok(val)
}

// ---------- Tauri Commands ----------

#[tauri::command]
pub fn get_media_config(state: State<'_, MediaState>) -> Result<MediaConfig, String> {
    let mut g = state.inner.lock().map_err(|_| "lock poisoned".to_string())?;
    if let Ok(raw) = fs::read_to_string(&g.config_path) {
        if let Ok(disk_cfg) = serde_json::from_str::<MediaConfig>(&raw) {
            g.config = disk_cfg;
        }
    }
    Ok(g.config.clone())
}

#[tauri::command]
pub async fn save_media_config(
    state: State<'_, MediaState>,
    canvas_state: State<'_, crate::canvas::CanvasState>,
    config: MediaConfig,
) -> Result<MediaConfig, String> {
    let val = serde_json::to_value(&config).map_err(|e| e.to_string())?;
    {
        let mut g = state.inner.lock().map_err(|_| "lock poisoned".to_string())?;
        let bytes = serde_json::to_vec_pretty(&config).map_err(|e| e.to_string())?;
        atomic_write_bytes(&g.config_path, &bytes)?;
        g.config = config.clone();
    }
    crate::comfy_proxy::sync_config_to_sidecar(&canvas_state, val).await;
    Ok(config)
}

#[tauri::command]
pub fn get_bridge_status(state: State<'_, MediaState>) -> Result<BridgeStatus, String> {
    let g = state.inner.lock().map_err(|_| "lock poisoned".to_string())?;
    let active_id = g.bridge_store.active_profile_id.as_deref();
    let profiles = g
        .bridge_store
        .profiles
        .iter()
        .map(|p| to_public_profile(p, active_id, &g.last_seen_by_profile))
        .collect();
    Ok(BridgeStatus {
        port: BRIDGE_PORT,
        listening: g.bridge_listening,
        listen_error: g.bridge_listen_error.clone(),
        active_profile_id: g.bridge_store.active_profile_id.clone(),
        profiles,
        tunnel_hostname: read_cloudflared_hostname(),
    })
}

#[tauri::command]
pub fn create_bridge_profile(
    state: State<'_, MediaState>,
    label: String,
) -> Result<CreatedBridgeProfile, String> {
    let mut g = state.inner.lock().map_err(|_| "lock poisoned".to_string())?;
    if g.bridge_store.profiles.len() >= MAX_BRIDGE_PROFILES {
        return Err(format!("最多保存 {MAX_BRIDGE_PROFILES} 个 Muse 桥账号"));
    }
    let clean_label = if label.trim().is_empty() {
        format!("Muse 账号 {}", g.bridge_store.profiles.len() + 1)
    } else {
        label.trim().to_string()
    };
    let id = format!("prof-{}", generate_hex_token(6));
    let token = generate_hex_token(24);
    let profile = BridgeProfile {
        id: id.clone(),
        label: clean_label,
        token: token.clone(),
        created_at: now_ms(),
        ever_connected_at: None,
    };
    g.bridge_store.profiles.push(profile.clone());
    if g.bridge_store.active_profile_id.is_none() {
        g.bridge_store.active_profile_id = Some(id);
    }
    persist_bridge_store(&g.bridge_path, &g.bridge_store)?;
    let pub_prof = to_public_profile(
        &profile,
        g.bridge_store.active_profile_id.as_deref(),
        &g.last_seen_by_profile,
    );
    Ok(CreatedBridgeProfile {
        profile: pub_prof,
        token,
    })
}

#[tauri::command]
pub fn activate_bridge_profile(
    state: State<'_, MediaState>,
    profile_id: String,
) -> Result<BridgeStatus, String> {
    {
        let mut g = state.inner.lock().map_err(|_| "lock poisoned".to_string())?;
        if !g.bridge_store.profiles.iter().any(|p| p.id == profile_id) {
            return Err("未找到指定桥账号".to_string());
        }
        g.bridge_store.active_profile_id = Some(profile_id);
        persist_bridge_store(&g.bridge_path, &g.bridge_store)?;
    }
    get_bridge_status(state)
}

#[tauri::command]
pub fn delete_bridge_profile(
    state: State<'_, MediaState>,
    profile_id: String,
) -> Result<BridgeStatus, String> {
    {
        let mut g = state.inner.lock().map_err(|_| "lock poisoned".to_string())?;
        g.bridge_store.profiles.retain(|p| p.id != profile_id);
        if g.bridge_store.active_profile_id.as_deref() == Some(profile_id.as_str()) {
            g.bridge_store.active_profile_id = g.bridge_store.profiles.first().map(|p| p.id.clone());
        }
        persist_bridge_store(&g.bridge_path, &g.bridge_store)?;
    }
    get_bridge_status(state)
}

#[tauri::command]
pub fn import_bridge_json(
    state: State<'_, MediaState>,
    path_or_json: String,
) -> Result<BridgeStatus, String> {
    let raw = if path_or_json.trim_start().starts_with('{') {
        path_or_json
    } else {
        fs::read_to_string(path_or_json.trim())
            .map_err(|e| format!("读取桥配置文件失败: {e}"))?
    };
    let imported = parse_bridge_store_json(&raw)?;
    if imported.profiles.is_empty() {
        return Err("文件中没有有效的 Muse 桥账号".to_string());
    }
    {
        let mut g = state.inner.lock().map_err(|_| "lock poisoned".to_string())?;
        for prof in imported.profiles {
            if let Some(existing) = g.bridge_store.profiles.iter_mut().find(|p| p.id == prof.id) {
                *existing = prof;
            } else if g.bridge_store.profiles.len() < MAX_BRIDGE_PROFILES {
                g.bridge_store.profiles.push(prof);
            }
        }
        if let Some(active) = imported.active_profile_id {
            if g.bridge_store.profiles.iter().any(|p| p.id == active) {
                g.bridge_store.active_profile_id = Some(active);
            }
        } else if g.bridge_store.active_profile_id.is_none() {
            g.bridge_store.active_profile_id = g.bridge_store.profiles.first().map(|p| p.id.clone());
        }
        persist_bridge_store(&g.bridge_path, &g.bridge_store)?;
    }
    get_bridge_status(state)
}

#[tauri::command]
pub async fn get_gemini_web_status(
    state: State<'_, MediaState>,
    refresh: Option<bool>,
) -> Result<GeminiWebStatus, String> {
    let profile_dir = {
        let g = state.inner.lock().map_err(|_| "lock poisoned".to_string())?;
        g.app_data_dir.join("gemini-web-profile")
    };
    let app = state.app.clone();
    let mut args = vec![
        "status".to_string(),
        "--profile-dir".to_string(),
        profile_dir.to_string_lossy().into_owned(),
    ];
    if refresh.unwrap_or(false) {
        args.push("--refresh".to_string());
    }
    let val = run_gemini_worker(app.as_ref(), &args, 30).await?;
    serde_json::from_value::<GeminiWebStatus>(val).map_err(|e| format!("解析状态失败: {e}"))
}

#[tauri::command]
pub async fn start_gemini_web_login(
    state: State<'_, MediaState>,
) -> Result<GeminiWebLoginResult, String> {
    let profile_dir = {
        let g = state.inner.lock().map_err(|_| "lock poisoned".to_string())?;
        g.app_data_dir.join("gemini-web-profile")
    };
    let app = state.app.clone();
    let args = vec![
        "login".to_string(),
        "--profile-dir".to_string(),
        profile_dir.to_string_lossy().into_owned(),
    ];
    let val = run_gemini_worker(app.as_ref(), &args, 300).await?;
    Ok(GeminiWebLoginResult {
        ok: val.get("ok").and_then(|v| v.as_bool()).unwrap_or(false),
        logged_in: val.get("loggedIn").and_then(|v| v.as_bool()).unwrap_or(false),
        message: val
            .get("message")
            .and_then(|v| v.as_str())
            .unwrap_or("登录流程已结束")
            .to_string(),
    })
}

#[tauri::command]
pub async fn submit_media_generation(
    ws_state: State<'_, WorkspaceState>,
    media_state: State<'_, MediaState>,
    canvas_state: State<'_, crate::canvas::CanvasState>,
    req: MediaGenSubmitRequest,
) -> Result<MediaJob, String> {
    validate_safe_id(&req.project_id, "projectId")?;
    let prompt = req.prompt.trim().to_string();
    if prompt.is_empty() {
        return Err("生成提示词不能为空".to_string());
    }
    if req.kind != "image" && req.kind != "video" {
        return Err(format!("不支持的生成类型: {}", req.kind));
    }
    if req.kind == "video" && req.engine != "muse" && req.engine != "comfyui" {
        return Err("目前仅 Muse 云端桥与本地 ComfyUI 支持视频生成".to_string());
    }

    let ws_dir = ws_state.current_dir()?;
    media_state.sync_workspace_dir(ws_dir.clone());

    let mut ref_paths = Vec::new();
    for key in req.ref_storage_keys.unwrap_or_default() {
        let clean = key.trim().replace('\\', "/");
        if clean.is_empty() || clean.contains("..") {
            continue;
        }
        let abs = ws_dir.join(&clean);
        if abs.is_file() {
            ref_paths.push(abs.to_string_lossy().into_owned());
        }
    }

    let ratio = req.ratio.unwrap_or_else(|| "16:9".to_string());
    let bridge_kind = if req.engine == "muse" {
        if req.kind == "video" {
            Some("task-video".to_string())
        } else if ref_paths.is_empty()
            && matches!(normalize_image_ratio(Some(&ratio)), "16:9" | "9:16" | "1:1")
        {
            Some("direct-image".to_string())
        } else {
            Some("task-image".to_string())
        }
    } else {
        None
    };

    let job_id = format!("mjob-{}", generate_hex_token(8));
    let ts = now_ms();
    let initial_status = if req.engine == "muse" { "queued" } else { "running" };
    let job = MediaJob {
        job_id: job_id.clone(),
        project_id: req.project_id.clone(),
        target_type: req.target_type.clone(),
        target_id: req.target_id.clone(),
        kind: req.kind.clone(),
        engine: req.engine.clone(),
        bridge_kind,
        status: initial_status.to_string(),
        prompt: prompt.clone(),
        ratio: ratio.clone(),
        duration_sec: req.duration_sec,
        ref_paths: ref_paths.clone(),
        ref_titles: req.ref_titles.unwrap_or_default(),
        output_storage_key: None,
        output_file_name: None,
        error: None,
        progress: None,
        created_at: ts,
        updated_at: ts,
    };

    let (app_data_dir, agy_model, media_cfg) = {
        let mut g = media_state.inner.lock().map_err(|_| "lock poisoned".to_string())?;
        if req.engine == "muse" && g.bridge_store.profiles.is_empty() {
            return Err("尚未配置 Muse 云端桥账号，请先在设置中新建或导入 bridge.json".to_string());
        }
        g.jobs.insert(0, job.clone());
        (
            g.app_data_dir.clone(),
            g.config.agy_image_model.clone(),
            g.config.clone(),
        )
    };
    let app = media_state.app.clone();

    if req.engine == "gemini-web" {
        let st = media_state.inner.clone();
        let ws = ws_dir.clone();
        let pid = req.project_id.clone();
        let jid = job_id.clone();
        tauri::async_runtime::spawn(async move {
            let out_dir = app_data_dir.join("gemini-web-out");
            let dl_dir = app_data_dir.join("gemini-web-downloads");
            let prof_dir = app_data_dir.join("gemini-web-profile");
            let mut args = vec![
                "generate".to_string(),
                "--profile-dir".to_string(),
                prof_dir.to_string_lossy().into_owned(),
                "--download-dir".to_string(),
                dl_dir.to_string_lossy().into_owned(),
                "--output-dir".to_string(),
                out_dir.to_string_lossy().into_owned(),
                "--prompt".to_string(),
                prompt,
                "--ratio".to_string(),
                ratio,
                "--name".to_string(),
                jid.clone(),
            ];
            for r in &ref_paths {
                args.push("--ref".to_string());
                args.push(r.clone());
            }
            let res = run_gemini_worker(app.as_ref(), &args, 180).await.and_then(|val| {
                let fp = val
                    .get("filePath")
                    .and_then(|v| v.as_str())
                    .ok_or_else(|| "Gemini Worker 未返回图片路径".to_string())?;
                let bytes = fs::read(fp).map_err(|e| format!("读取生成图片失败: {e}"))?;
                let fname = Path::new(fp)
                    .file_name()
                    .and_then(|n| n.to_str())
                    .unwrap_or("gemini.png");
                let imported = import_asset_in_dir(&ws, &pid, fname, &bytes)?;
                let _ = fs::remove_file(fp);
                Ok(imported)
            });
            if let Ok(mut g) = st.lock() {
                if let Some(j) = g.jobs.iter_mut().find(|x| x.job_id == jid) {
                    j.updated_at = now_ms();
                    match res {
                        Ok(imp) => {
                            j.status = "succeeded".to_string();
                            j.output_storage_key = Some(imp.storage_key);
                            j.output_file_name = Some(imp.file_name);
                        }
                        Err(err) => {
                            j.status = "failed".to_string();
                            j.error = Some(err);
                        }
                    }
                }
            }
        });
    } else if req.engine == "agy" {
        let st = media_state.inner.clone();
        let ws = ws_dir.clone();
        let pid = req.project_id.clone();
        let jid = job_id.clone();
        tauri::async_runtime::spawn(async move {
            let res = run_agy_image_job(&ws, &pid, &jid, &prompt, &ratio, &ref_paths, &agy_model).await;
            if let Ok(mut g) = st.lock() {
                if let Some(j) = g.jobs.iter_mut().find(|x| x.job_id == jid) {
                    j.updated_at = now_ms();
                    match res {
                        Ok(imp) => {
                            j.status = "succeeded".to_string();
                            j.output_storage_key = Some(imp.storage_key);
                            j.output_file_name = Some(imp.file_name);
                        }
                        Err(err) => {
                            j.status = "failed".to_string();
                            j.error = Some(err);
                        }
                    }
                }
            }
        });
    } else if req.engine == "comfyui" {
        let st = media_state.inner.clone();
        let canvas = canvas_state.inner().clone();
        let app_dir = app_data_dir.clone();
        let ws = ws_dir.clone();
        let pid = req.project_id.clone();
        let jid = job_id.clone();
        let dur = req.duration_sec;
        let cap = match (req.kind.as_str(), ref_paths.len()) {
            ("image", 0) => "t2i",
            ("image", _) => "i2i",
            ("video", 0..=1) => "i2v",
            _ => "fl2v",
        }
        .to_string();
        let wf_id = media_cfg.comfyui_active_workflows.get(&cap).cloned();
        tauri::async_runtime::spawn(async move {
            let res = crate::comfy_proxy::run_comfyui_job(
                &canvas,
                &st,
                &app_dir,
                &ws,
                &pid,
                &jid,
                &cap,
                wf_id.as_deref(),
                &prompt,
                &ratio,
                dur,
                &ref_paths,
            )
            .await;
            if let Ok(mut g) = st.lock() {
                if let Some(j) = g.jobs.iter_mut().find(|x| x.job_id == jid) {
                    j.updated_at = now_ms();
                    j.progress = None;
                    match res {
                        Ok(imp) => {
                            j.status = "succeeded".to_string();
                            j.output_storage_key = Some(imp.storage_key);
                            j.output_file_name = Some(imp.file_name);
                        }
                        Err(err) => {
                            if j.status != "cancelled" {
                                j.status = "failed".to_string();
                                j.error = Some(err);
                            }
                        }
                    }
                }
            }
        });
    }

    Ok(job)
}

async fn run_agy_image_job(
    ws_dir: &Path,
    project_id: &str,
    job_id: &str,
    prompt: &str,
    ratio: &str,
    ref_paths: &[String],
    model: &str,
) -> Result<crate::ImportedAssetResponse, String> {
    let bin = llm::resolve_agy_bin()
        .ok_or_else(|| "未检测到本机 agy CLI，请先安装并登录 agy".to_string())?;
    let aspect = normalize_image_ratio(Some(ratio));
    let ref_section = if ref_paths.is_empty() {
        "无参考图（纯文生图）。".to_string()
    } else {
        format!(
            "ImagePaths: {}\n参考图片路径列表：\n{}",
            serde_json::to_string(ref_paths).unwrap_or_default(),
            ref_paths
                .iter()
                .enumerate()
                .map(|(i, p)| format!("{}. {p}", i + 1))
                .collect::<Vec<_>>()
                .join("\n")
        )
    };
    let full_prompt = format!(
        "请调用 invoke_subagent（TypeName 必须为 \"image-generator\"）生成一张图片，不要修改任何代码文件，也不要跳过生图直接编造路径。\n\n\
        AspectRatio: {aspect}\nImageName: {job_id}\n{ref_section}\n\n画面描述：{prompt}\n\n\
        拿到 image-generator 返回的已保存图片绝对路径后，严格返回 JSON：{{\"filePath\": \"<图片绝对路径>\"}}。"
    );
    let schema = json!({
        "type": "object",
        "properties": { "filePath": { "type": "string" } },
        "required": ["filePath"]
    });
    let mut args = vec![
        "-p".to_string(),
        full_prompt,
        "--output-format".to_string(),
        "json".to_string(),
        "--disable-slash-commands".to_string(),
        "--dangerously-skip-permissions".to_string(),
        "--print-timeout".to_string(),
        "180s".to_string(),
        "--json-schema".to_string(),
        schema.to_string(),
    ];
    if !model.trim().is_empty() {
        args.push("--model".to_string());
        args.push(model.trim().to_string());
    }
    let (_code, stdout, stderr) = llm::run_agy_command(&bin, &args, 190).await?;
    let env = llm::parse_agy_envelope(&stdout).ok_or_else(|| {
        let detail = if !stderr.trim().is_empty() { stderr.trim() } else { stdout.trim() };
        format!("agy 生图调用失败：{}", detail.chars().take(240).collect::<String>())
    })?;
    if env.status.as_deref() != Some("SUCCESS") {
        return Err(env.error.unwrap_or_else(|| "agy 生图返回失败".to_string()));
    }
    let text = env.response.unwrap_or_default();
    let structured = env.structured_output.or_else(|| llm::extract_json_from_text(&text));
    let fp = structured
        .as_ref()
        .and_then(|v| v.get("filePath"))
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty() && Path::new(s).is_file())
        .ok_or_else(|| "agy 未返回有效的生成图片路径".to_string())?;
    let bytes = fs::read(fp).map_err(|e| format!("读取 agy 生成图片失败: {e}"))?;
    let fname = Path::new(fp)
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("agy.png");
    import_asset_in_dir(ws_dir, project_id, fname, &bytes)
}

#[tauri::command]
pub fn list_media_jobs(
    state: State<'_, MediaState>,
    project_id: Option<String>,
) -> Result<Vec<MediaJob>, String> {
    let g = state.inner.lock().map_err(|_| "lock poisoned".to_string())?;
    let out = g
        .jobs
        .iter()
        .filter(|j| project_id.as_deref().is_none_or(|pid| j.project_id == pid))
        .cloned()
        .collect();
    Ok(out)
}

#[tauri::command]
pub fn cancel_media_job(
    state: State<'_, MediaState>,
    canvas_state: State<'_, crate::canvas::CanvasState>,
    job_id: String,
) -> Result<bool, String> {
    let (cancelled, is_comfy) = {
        let mut g = state.inner.lock().map_err(|_| "lock poisoned".to_string())?;
        if let Some(j) = g.jobs.iter_mut().find(|x| x.job_id == job_id) {
            if j.status == "queued" || j.status == "claimed" || j.status == "running" {
                j.status = "cancelled".to_string();
                j.error = Some("用户已取消".to_string());
                j.progress = None;
                j.updated_at = now_ms();
                (true, j.engine == "comfyui")
            } else {
                (false, false)
            }
        } else {
            (false, false)
        }
    };
    if cancelled && is_comfy {
        crate::comfy_proxy::cancel_comfy_job_sync(&canvas_state, &job_id);
    }
    Ok(cancelled)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ratio_and_video_size_match_yoyo_bridge_contract() {
        assert_eq!(normalize_image_ratio(Some("2.39:1")), "21:9");
        assert_eq!(image_size_for_ratio("21:9"), "2352x1008");
        assert_eq!(compute_video_size(Some("16:9")), "1280x720");
        assert_eq!(compute_video_size(Some("9:16")), "720x1280");
        assert_eq!(compute_video_size(Some("2.39:1")), "1720x720");
    }

    #[test]
    fn parse_bridge_store_supports_legacy_and_multi_profile() {
        let multi = r#"{"profiles":[{"id":"a1","label":"acc1","token":"tok12345678","createdAt":1}],"activeProfileId":"a1"}"#;
        let parsed = parse_bridge_store_json(multi).unwrap();
        assert_eq!(parsed.profiles.len(), 1);
        assert_eq!(parsed.active_profile_id.as_deref(), Some("a1"));

        let legacy = r#"{"token":"legacy_tok_123"}"#;
        let parsed_legacy = parse_bridge_store_json(legacy).unwrap();
        assert_eq!(parsed_legacy.profiles[0].label, "主账号");
        assert_eq!(parsed_legacy.profiles[0].token, "legacy_tok_123");
    }

    #[test]
    fn bridge_job_wire_includes_exact_pixel_line_for_task_video() {
        let job = MediaJob {
            job_id: "j1".into(),
            project_id: "p1".into(),
            target_type: "shot".into(),
            target_id: "s1".into(),
            kind: "video".into(),
            engine: "muse".into(),
            bridge_kind: Some("task-video".into()),
            status: "queued".into(),
            prompt: "rainy alley tracking shot".into(),
            ratio: "16:9".into(),
            duration_sec: Some(6),
            ref_paths: vec!["C:\\tmp\\ref.png".into()],
            ref_titles: vec!["Lin".into()],
            output_storage_key: None,
            output_file_name: None,
            error: None,
            progress: None,
            created_at: 1,
            updated_at: 1,
        };
        let wire = build_bridge_job_wire(&job);
        let msg = wire["payload"]["message"].as_str().unwrap();
        assert!(msg.contains("确切像素尺寸：1280x720"));
        assert_eq!(wire["payload"]["parsed"]["durationSeconds"], 6);
        assert_eq!(
            wire["payload"]["parsed"]["refs"][0]["relPath"],
            "_bridge/j1/ref-1.png"
        );
    }
}
