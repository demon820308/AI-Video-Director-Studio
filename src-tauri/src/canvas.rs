use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Arc, Mutex};
use tauri::State;
use tokio::process::Command;

#[cfg(windows)]
mod win_job {
    use std::ffi::c_void;

    #[repr(C)]
    #[derive(Default)]
    struct BasicLimitInfo {
        per_process_user_time_limit: i64,
        per_job_user_time_limit: i64,
        limit_flags: u32,
        minimum_working_set_size: usize,
        maximum_working_set_size: usize,
        active_process_limit: u32,
        affinity: usize,
        priority_class: u32,
        scheduling_class: u32,
    }

    #[repr(C)]
    #[derive(Default)]
    struct IoCounters {
        read_operation_count: u64,
        write_operation_count: u64,
        other_operation_count: u64,
        read_transfer_count: u64,
        write_transfer_count: u64,
        other_transfer_count: u64,
    }

    #[repr(C)]
    #[derive(Default)]
    struct ExtendedLimitInfo {
        basic: BasicLimitInfo,
        io: IoCounters,
        process_memory_limit: usize,
        job_memory_limit: usize,
        peak_process_memory_used: usize,
        peak_job_memory_used: usize,
    }

    const JOB_OBJECT_EXTENDED_LIMIT_INFORMATION: i32 = 9;
    const JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE: u32 = 0x2000;

    extern "system" {
        fn CreateJobObjectW(attrs: *const c_void, name: *const u16) -> *mut c_void;
        fn SetInformationJobObject(
            job: *mut c_void,
            info_class: i32,
            info: *const c_void,
            info_len: u32,
        ) -> i32;
        fn AssignProcessToJobObject(job: *mut c_void, process: *mut c_void) -> i32;
        fn CloseHandle(handle: *mut c_void) -> i32;
    }

    pub struct JobGuard(*mut c_void);
    unsafe impl Send for JobGuard {}

    impl Drop for JobGuard {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe { CloseHandle(self.0) };
                self.0 = std::ptr::null_mut();
            }
        }
    }

    /// Binds a child process to a Windows Job Object with KILL_ON_JOB_CLOSE so
    /// the OS terminates it even if the parent is killed abruptly.
    pub fn bind_kill_on_close(child: &tokio::process::Child) -> Option<JobGuard> {
        let proc_handle = child.raw_handle()?;
        unsafe {
            let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
            if job.is_null() {
                return None;
            }
            let mut info = ExtendedLimitInfo::default();
            info.basic.limit_flags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            let ok_info = SetInformationJobObject(
                job,
                JOB_OBJECT_EXTENDED_LIMIT_INFORMATION,
                &info as *const _ as *const c_void,
                std::mem::size_of::<ExtendedLimitInfo>() as u32,
            );
            if ok_info == 0 || AssignProcessToJobObject(job, proc_handle as *mut c_void) == 0 {
                CloseHandle(job);
                return None;
            }
            Some(JobGuard(job))
        }
    }
}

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
    runtime_url: Option<String>,
    last_error: Option<String>,
}

impl CanvasInner {
    fn effective_url(&self) -> String {
        self.runtime_url
            .clone()
            .unwrap_or_else(|| self.config.canvas_url.clone())
    }
}

#[derive(Clone)]
pub struct CanvasState {
    inner: Arc<Mutex<CanvasInner>>,
    owned_child: Arc<Mutex<Option<tokio::process::Child>>>,
    #[cfg(windows)]
    owned_job: Arc<Mutex<Option<win_job::JobGuard>>>,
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
                runtime_url: None,
                last_error: None,
            })),
            owned_child: Arc::new(Mutex::new(None)),
            #[cfg(windows)]
            owned_job: Arc::new(Mutex::new(None)),
        }
    }

    pub fn has_valid_canvas_dir(&self) -> bool {
        let Ok(g) = self.inner.lock() else {
            return false;
        };
        let dir = g.config.canvas_dir.trim();
        !dir.is_empty() && Path::new(dir).join("local").join("server.ts").is_file()
    }

    pub fn cached_url(&self) -> Option<String> {
        self.inner.lock().ok().map(|g| g.effective_url())
    }

    pub async fn running_url_if_alive(&self) -> Option<String> {
        let url = self.cached_url()?;
        match probe_healthz(&url).await {
            Ok(Some(app)) if app == "yoyo-local" => Some(url),
            _ => None,
        }
    }

    pub fn stop_owned(&self) {
        if let Ok(mut guard) = self.owned_child.lock() {
            if let Some(mut child) = guard.take() {
                let _ = child.start_kill();
            }
        }
        #[cfg(windows)]
        if let Ok(mut job) = self.owned_job.lock() {
            job.take();
        }
    }
}

fn pick_free_local_port() -> Result<u16, String> {
    if let Ok(listener) = std::net::TcpListener::bind("127.0.0.1:3737") {
        if let Ok(addr) = listener.local_addr() {
            return Ok(addr.port());
        }
    }
    let listener = std::net::TcpListener::bind("127.0.0.1:0")
        .map_err(|e| format!("无法分配本地空闲端口: {e}"))?;
    listener
        .local_addr()
        .map(|a| a.port())
        .map_err(|e| format!("读取本地端口失败: {e}"))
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

async fn get_canvas_status_inner(state: &CanvasState) -> Result<CanvasStatus, String> {
    let (url, dir, last_err) = {
        let g = state.inner.lock().map_err(|_| "lock poisoned".to_string())?;
        (
            g.effective_url(),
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
pub async fn get_canvas_status(state: State<'_, CanvasState>) -> Result<CanvasStatus, String> {
    get_canvas_status_inner(&state).await
}

pub async fn ensure_canvas_running_inner(state: &CanvasState) -> Result<CanvasStatus, String> {
    let (existing_runtime_url, dir) = {
        let g = state.inner.lock().map_err(|_| "lock poisoned".to_string())?;
        (g.runtime_url.clone(), g.config.canvas_dir.clone())
    };
    let has_owned = state
        .owned_child
        .lock()
        .map(|mut guard| match guard.as_mut() {
            Some(child) => matches!(child.try_wait(), Ok(None)),
            None => false,
        })
        .unwrap_or(false);

    if has_owned {
        if let Some(ref rt_url) = existing_runtime_url {
            if let Ok(Some(app)) = probe_healthz(rt_url).await {
                if app == "yoyo-local" {
                    return get_canvas_status_inner(state).await;
                }
            }
        }
    }

    let canvas_path = PathBuf::from(&dir);
    if dir.is_empty() || !canvas_path.join("local").join("server.ts").is_file() {
        return Err("未找到有效的 YoYo画布目录（缺少 local/server.ts），请在「模型与设置」中配置画布路径".to_string());
    }

    let port = pick_free_local_port()?;
    let url = format!("http://127.0.0.1:{port}");
    {
        let mut g = state.inner.lock().map_err(|_| "lock poisoned".to_string())?;
        g.runtime_url = Some(url.clone());
    }

    let config_dir = state
        .inner
        .lock()
        .ok()
        .and_then(|g| g.config_path.parent().map(|p| p.to_path_buf()));

    let bun = resolve_bun_bin(&canvas_path)?;
    let mut cmd = Command::new(&bun);
    cmd.arg("./local/server.ts")
        .current_dir(&canvas_path)
        .env("YOYO_LOCAL_PORT", port.to_string())
        .kill_on_drop(true)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    if let Some(ref cfg_dir) = config_dir {
        cmd.env("YOYO_STUDIO_CONFIG_DIR", cfg_dir);
        cmd.env("YOYO_STUDIO_LLM_CONFIG_PATH", cfg_dir.join("llm-config.json"));
    }
    #[cfg(windows)]
    {
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let child = cmd
        .spawn()
        .map_err(|e| format!("拉起 YoYo画布服务失败: {e}"))?;
    #[cfg(windows)]
    {
        let job = win_job::bind_kill_on_close(&child);
        if let Ok(mut job_guard) = state.owned_job.lock() {
            *job_guard = job;
        }
    }
    if let Ok(mut guard) = state.owned_child.lock() {
        if let Some(mut old) = guard.take() {
            let _ = old.start_kill();
        }
        *guard = Some(child);
    }

    for _ in 0..24 {
        tokio::time::sleep(std::time::Duration::from_millis(500)).await;
        if let Ok(Some(app)) = probe_healthz(&url).await {
            if app == "yoyo-local" {
                if let Ok(mut g) = state.inner.lock() {
                    g.last_error = None;
                }
                return get_canvas_status_inner(state).await;
            }
        }
    }

    let err = format!("已启动 YoYo画布进程，但 12 秒内未检测到端口 {port} 就绪");
    if let Ok(mut g) = state.inner.lock() {
        g.last_error = Some(err.clone());
    }
    Err(err)
}

#[tauri::command]
pub async fn ensure_canvas_running(state: State<'_, CanvasState>) -> Result<CanvasStatus, String> {
    ensure_canvas_running_inner(&state).await
}

#[tauri::command]
pub async fn yoyo_canvas_action(
    state: State<'_, CanvasState>,
    action: String,
    args: Value,
) -> Result<Value, String> {
    let url = {
        let g = state.inner.lock().map_err(|_| "lock poisoned".to_string())?;
        g.effective_url()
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
        g.effective_url()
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

#[cfg(all(test, windows))]
mod tests {
    use super::win_job;

    #[test]
    fn job_guard_kills_child_on_drop() {
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .expect("rt");
        rt.block_on(async {
            let mut cmd = tokio::process::Command::new("cmd");
            cmd.args(["/c", "ping -n 10 127.0.0.1 >nul"])
                .creation_flags(super::CREATE_NO_WINDOW);
            let mut child = cmd.spawn().expect("spawn cmd");
            let job = win_job::bind_kill_on_close(&child).expect("bind job");
            drop(job);
            let status = tokio::time::timeout(std::time::Duration::from_secs(2), child.wait())
                .await
                .expect("child should exit when job drops")
                .expect("wait status");
            assert!(!status.success() || status.code().is_some());
        });
    }
}
