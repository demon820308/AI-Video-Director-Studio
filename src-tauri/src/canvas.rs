use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Arc, Mutex};
use tauri::State;
use tokio::process::Command;

use crate::{atomic_write_bytes, validate_safe_id, WorkspaceState};

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

const DEFAULT_CANVAS_URL: &str = "http://127.0.0.1:3737";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CanvasConfig {
    pub canvas_url: String,
    pub canvas_dir: String,
    pub auto_launch: bool,
}

fn is_valid_canvas_root(p: &Path) -> bool {
    p.join("local").join("server.ts").is_file()
}

fn detect_default_canvas_dir() -> String {
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Ok(exe) = std::env::current_exe() {
        if let Some(exe_dir) = exe.parent() {
            candidates.push(exe_dir.join("canvas"));
            candidates.push(exe_dir.join("resources").join("canvas"));
        }
    }
    if let Ok(cwd) = std::env::current_dir() {
        candidates.push(cwd.join("canvas"));
        if let Some(parent) = cwd.parent() {
            candidates.push(parent.join("canvas"));
        }
    }
    if let Some(repo_root) = Path::new(env!("CARGO_MANIFEST_DIR")).parent() {
        candidates.push(repo_root.join("canvas"));
    }
    candidates.push(PathBuf::from("G:\\YoYo-Local-For-Muse"));
    candidates.push(PathBuf::from("D:\\YoYo-Local-For-Muse"));

    candidates
        .into_iter()
        .find(|p| is_valid_canvas_root(p))
        .map(|p| p.to_string_lossy().into_owned())
        .unwrap_or_default()
}

impl Default for CanvasConfig {
    fn default() -> Self {
        Self {
            canvas_url: DEFAULT_CANVAS_URL.to_string(),
            canvas_dir: detect_default_canvas_dir(),
            auto_launch: true,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CanvasStatus {
    pub running: bool,
    pub app: Option<String>,
    pub url: String,
    pub canvas_dir: String,
    pub dir_exists: bool,
    pub last_error: Option<String>,
}

struct CanvasInner {
    config_path: PathBuf,
    config: CanvasConfig,
    last_error: Option<String>,
}

#[derive(Clone)]
pub struct CanvasState {
    inner: Arc<Mutex<CanvasInner>>,
}

impl CanvasState {
    pub fn load(config_dir: PathBuf) -> Self {
        let config_path = config_dir.join("canvas-config.json");
        let config = fs::read_to_string(&config_path)
            .ok()
            .and_then(|s| serde_json::from_str::<CanvasConfig>(&s).ok())
            .unwrap_or_default();
        Self {
            inner: Arc::new(Mutex::new(CanvasInner {
                config_path,
                config,
                last_error: None,
            })),
        }
    }

    pub fn has_valid_canvas_dir(&self) -> bool {
        let Ok(g) = self.inner.lock() else {
            return false;
        };
        let dir = g.config.canvas_dir.trim();
        !dir.is_empty() && Path::new(dir).join("local").join("server.ts").is_file()
    }
}

fn normalize_url(raw: &str) -> String {
    let trimmed = raw.trim().trim_end_matches('/');
    if trimmed.is_empty() {
        DEFAULT_CANVAS_URL.to_string()
    } else {
        trimmed.to_string()
    }
}

async fn probe_healthz(url: &str) -> Result<Option<String>, String> {
    let client = reqwest::Client::builder()
        .no_proxy()
        .timeout(std::time::Duration::from_millis(1500))
        .build()
        .map_err(|e| e.to_string())?;
    let resp = client
        .get(format!("{url}/healthz"))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        return Err(format!("HTTP {}", resp.status()));
    }
    let body: Value = resp.json().await.map_err(|e| e.to_string())?;
    Ok(body
        .get("app")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string()))
}

fn resolve_bun_bin(canvas_dir: &Path) -> Result<String, String> {
    let bundled = canvas_dir.join("runtime").join("bun").join("bun.exe");
    if bundled.is_file() {
        return Ok(bundled.to_string_lossy().into_owned());
    }
    for candidate in ["bun", "bun.exe"] {
        let mut cmd = std::process::Command::new(candidate);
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
            return Ok(candidate.to_string());
        }
    }
    Err("未检测到 bun 运行时（且画布 runtime/bun/bun.exe 不存在），请先运行画布 start.bat 初始化环境".to_string())
}

fn mime_from_ext(path: &Path) -> &'static str {
    match path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase()
        .as_str()
    {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "gif" => "image/gif",
        "mp4" => "video/mp4",
        "webm" => "video/webm",
        "mov" => "video/quicktime",
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        "m4a" => "audio/mp4",
        _ => "application/octet-stream",
    }
}

pub async fn call_canvas_action(url: &str, action: &str, args: Value) -> Result<Value, String> {
    let client = reqwest::Client::builder()
        .no_proxy()
        .timeout(std::time::Duration::from_secs(120))
        .build()
        .map_err(|e| format!("初始化 HTTP 客户端失败: {e}"))?;
    let resp = client
        .post(format!("{url}/actions"))
        .json(&json!({ "action": action, "args": args }))
        .send()
        .await
        .map_err(|e| format!("无法连接 YoYo画布 ({url})：{e}"))?;
    let status = resp.status();
    let text = resp.text().await.map_err(|e| format!("读取画布响应失败: {e}"))?;
    let val: Value = serde_json::from_str(&text)
        .map_err(|_| format!("画布返回非 JSON ({status}): {}", text.chars().take(200).collect::<String>()))?;
    if !status.is_success() {
        let msg = val
            .get("error")
            .and_then(|v| v.as_str())
            .unwrap_or("画布动作执行失败");
        return Err(msg.to_string());
    }
    Ok(val)
}

#[tauri::command]
pub fn get_canvas_config(state: State<'_, CanvasState>) -> Result<CanvasConfig, String> {
    let g = state.inner.lock().map_err(|_| "lock poisoned".to_string())?;
    Ok(g.config.clone())
}

#[tauri::command]
pub fn save_canvas_config(
    state: State<'_, CanvasState>,
    config: CanvasConfig,
) -> Result<CanvasConfig, String> {
    let clean = CanvasConfig {
        canvas_url: normalize_url(&config.canvas_url),
        canvas_dir: config.canvas_dir.trim().to_string(),
        auto_launch: config.auto_launch,
    };
    let mut g = state.inner.lock().map_err(|_| "lock poisoned".to_string())?;
    let bytes = serde_json::to_vec_pretty(&clean).map_err(|e| e.to_string())?;
    atomic_write_bytes(&g.config_path, &bytes)?;
    g.config = clean.clone();
    g.last_error = None;
    Ok(clean)
}

#[tauri::command]
pub async fn get_canvas_status(state: State<'_, CanvasState>) -> Result<CanvasStatus, String> {
    let (url, dir, last_err) = {
        let g = state.inner.lock().map_err(|_| "lock poisoned".to_string())?;
        (
            g.config.canvas_url.clone(),
            g.config.canvas_dir.clone(),
            g.last_error.clone(),
        )
    };
    let dir_exists = !dir.is_empty() && Path::new(&dir).join("local").join("server.ts").is_file();
    match probe_healthz(&url).await {
        Ok(app) => Ok(CanvasStatus {
            running: app.as_deref() == Some("yoyo-local"),
            app,
            url,
            canvas_dir: dir,
            dir_exists,
            last_error: None,
        }),
        Err(err) => Ok(CanvasStatus {
            running: false,
            app: None,
            url,
            canvas_dir: dir,
            dir_exists,
            last_error: last_err.or(Some(err)),
        }),
    }
}

#[tauri::command]
pub async fn ensure_canvas_running(state: State<'_, CanvasState>) -> Result<CanvasStatus, String> {
    let (url, dir) = {
        let g = state.inner.lock().map_err(|_| "lock poisoned".to_string())?;
        (g.config.canvas_url.clone(), g.config.canvas_dir.clone())
    };
    if let Ok(Some(app)) = probe_healthz(&url).await {
        if app == "yoyo-local" {
            return get_canvas_status(state).await;
        }
        return Err(format!(
            "端口 3737 已被其他服务（{app}）占用，请先关闭旧进程后再连接 YoYo画布"
        ));
    }

    let canvas_path = PathBuf::from(&dir);
    if dir.is_empty() || !canvas_path.join("local").join("server.ts").is_file() {
        return Err("未找到有效的 YoYo画布目录（缺少 local/server.ts），请在「模型与设置」中配置画布路径".to_string());
    }

    let bun = resolve_bun_bin(&canvas_path)?;
    let mut cmd = Command::new(&bun);
    cmd.arg("./local/server.ts")
        .current_dir(&canvas_path)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let _child = cmd
        .spawn()
        .map_err(|e| format!("拉起 YoYo画布服务失败: {e}"))?;

    for _ in 0..24 {
        tokio::time::sleep(std::time::Duration::from_millis(500)).await;
        if let Ok(Some(app)) = probe_healthz(&url).await {
            if app == "yoyo-local" {
                if let Ok(mut g) = state.inner.lock() {
                    g.last_error = None;
                }
                return get_canvas_status(state).await;
            }
        }
    }

    let err = "已启动 YoYo画布进程，但 12 秒内未检测到 3737 端口就绪".to_string();
    if let Ok(mut g) = state.inner.lock() {
        g.last_error = Some(err.clone());
    }
    Err(err)
}

#[tauri::command]
pub async fn yoyo_canvas_action(
    state: State<'_, CanvasState>,
    action: String,
    args: Value,
) -> Result<Value, String> {
    let url = {
        let g = state.inner.lock().map_err(|_| "lock poisoned".to_string())?;
        g.config.canvas_url.clone()
    };
    call_canvas_action(&url, &action, args).await
}

#[tauri::command]
pub async fn yoyo_replace_node_media_from_workspace(
    ws_state: State<'_, WorkspaceState>,
    canvas_state: State<'_, CanvasState>,
    project_id: String,
    storage_key: String,
    node_id: String,
    file_name: Option<String>,
) -> Result<Value, String> {
    validate_safe_id(&project_id, "projectId")?;
    let clean = storage_key.trim().replace('\\', "/");
    if clean.is_empty() || clean.contains("..") {
        return Err(format!("无效的 storageKey: {storage_key}"));
    }
    let ws_dir = ws_state.current_dir()?;
    let abs_path = ws_dir.join(&clean);
    if !abs_path.is_file() {
        return Err(format!("本地资产文件不存在：{}", abs_path.display()));
    }
    let bytes = fs::read(&abs_path).map_err(|e| format!("读取本地资产失败: {e}"))?;
    let mime = mime_from_ext(&abs_path);
    let fname = file_name
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| {
            abs_path
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("asset.png")
                .to_string()
        });
    use base64::Engine as _;
    let b64 = base64::engine::general_purpose::STANDARD.encode(&bytes);
    let url = {
        let g = canvas_state.inner.lock().map_err(|_| "lock poisoned".to_string())?;
        g.config.canvas_url.clone()
    };
    call_canvas_action(
        &url,
        "replaceNodeMedia",
        json!({
            "nodeId": node_id,
            "fileName": fname,
            "mimeType": mime,
            "dataBase64": b64,
        }),
    )
    .await
}

#[tauri::command]
pub async fn import_canvas_file_to_workspace(
    ws_state: State<'_, WorkspaceState>,
    project_id: String,
    canvas_file_path: String,
) -> Result<crate::ImportedAssetResponse, String> {
    validate_safe_id(&project_id, "projectId")?;
    let src = PathBuf::from(canvas_file_path.trim());
    if !src.is_file() {
        return Err(format!("画布产物文件不存在：{}", src.display()));
    }
    let bytes = fs::read(&src).map_err(|e| format!("读取画布产物失败: {e}"))?;
    let fname = src
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("canvas-output.png");
    let ws_dir = ws_state.current_dir()?;
    crate::import_asset_in_dir(&ws_dir, &project_id, fname, &bytes)
}
