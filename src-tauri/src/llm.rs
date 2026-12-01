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

#[derive(Debug, Deserialize)]
pub(crate) struct AgyEnvelope {
    pub(crate) status: Option<String>,
    pub(crate) response: Option<String>,
    pub(crate) error: Option<String>,
    pub(crate) structured_output: Option<Value>,
}

const AGY_DAEMON_MAX_TURNS: usize = 20;

struct AgyDaemonProcess {
    model: String,
    child: Child,
    stdin: ChildStdin,
    stdout_lines: Lines<BufReader<ChildStdout>>,
    turns: usize,
}

impl AgyDaemonProcess {
    fn spawn(bin: &Path, model: &str) -> Result<Self, String> {
        let mut cmd = Command::new(bin);
        cmd.args([
            "--input-format",
            "stream-json",
            "--output-format",
            "stream-json",
            "--disable-slash-commands",
            "--dangerously-skip-permissions",
            "-p=",
        ]);
        if !model.is_empty() {
            cmd.args(["--model", model]);
        }
        cmd.stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true);
        #[cfg(windows)]
        {
            cmd.creation_flags(CREATE_NO_WINDOW);
        }

        let mut child = cmd
            .spawn()
            .map_err(|e| format!("无法启动常驻 agy CLI ({}): {e}", bin.display()))?;
        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| "无法获取 agy CLI stdin 管道".to_string())?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| "无法获取 agy CLI stdout 管道".to_string())?;

        Ok(Self {
            model: model.to_string(),
            child,
            stdin,
            stdout_lines: BufReader::new(stdout).lines(),
            turns: 0,
        })
    }

    fn is_reusable(&mut self, model: &str) -> bool {
        self.model == model
            && self.turns < AGY_DAEMON_MAX_TURNS
            && matches!(self.child.try_wait(), Ok(None))
    }

    async fn send_and_wait(&mut self, full_prompt: &str, timeout_sec: u64) -> Result<AgyEnvelope, String> {
        let payload = json!({
            "event": "user",
            "message": {
                "role": "user",
                "content": full_prompt,
            }
        });
        let mut line = serde_json::to_string(&payload)
            .map_err(|e| format!("序列化 agy 请求失败: {e}"))?;
        line.push('\n');

        self.stdin
            .write_all(line.as_bytes())
            .await
            .map_err(|e| format!("写入 agy 常驻进程失败: {e}"))?;
        self.stdin
            .flush()
            .await
            .map_err(|e| format!("刷新 agy 常驻进程管道失败: {e}"))?;

        let deadline = Duration::from_secs(timeout_sec);
        let result = tokio::time::timeout(deadline, async {
            while let Some(raw_line) = self
                .stdout_lines
                .next_line()
                .await
                .map_err(|e| format!("读取 agy 常驻输出失败: {e}"))?
            {
                let trimmed = raw_line.trim();
                if trimmed.is_empty() {
                    continue;
                }
                if let Ok(val) = serde_json::from_str::<Value>(trimmed) {
                    if val.get("event").and_then(|e| e.as_str()) == Some("result") {
                        if let Some(res_val) = val.get("result") {
                            let env = serde_json::from_value::<AgyEnvelope>(res_val.clone())
                                .map_err(|e| format!("解析 agy 返回结果失败: {e}"))?;
                            return Ok(env);
                        }
                    }
                }
            }
            Err("agy 常驻进程已意外退出".to_string())
        })
        .await
        .map_err(|_| format!("agy CLI 执行超时（>{timeout_sec}s）"))??;

        self.turns += 1;
        Ok(result)
    }
}

pub struct AgyDaemonManager {
    inner: AsyncMutex<Option<AgyDaemonProcess>>,
}

impl AgyDaemonManager {
    pub fn new() -> Self {
        Self {
            inner: AsyncMutex::new(None),
        }
    }

    pub async fn sync_with_profile(&self, profile: &LlmProfile) {
        let mut guard = self.inner.lock().await;
        if profile.protocol != "agy" {
            *guard = None;
            return;
        }
        let model = profile.model.trim();
        if let Some(proc) = guard.as_mut() {
            if proc.is_reusable(model) {
                return;
            }
        }
        *guard = resolve_agy_bin().and_then(|bin| AgyDaemonProcess::spawn(&bin, model).ok());
    }

    pub async fn complete(
        &self,
        bin: &Path,
        model: &str,
        full_prompt: &str,
        timeout_sec: u64,
    ) -> Result<AgyEnvelope, String> {
        let mut guard = self.inner.lock().await;
        for attempt in 0..2 {
            let need_spawn = match guard.as_mut() {
                Some(proc) => !proc.is_reusable(model),
                None => true,
            };
            if need_spawn {
                *guard = None;
                *guard = Some(AgyDaemonProcess::spawn(bin, model)?);
            }
            let proc = guard.as_mut().expect("daemon just spawned");
            match proc.send_and_wait(full_prompt, timeout_sec).await {
                Ok(env) => return Ok(env),
                Err(err) => {
                    *guard = None;
                    // Retry once if an already-warmed daemon died before returning.
                    if attempt == 0 && err.contains("意外退出") {
                        continue;
                    }
                    return Err(err);
                }
            }
        }
        Err("agy 常驻进程重试失败".to_string())
    }
}

pub struct LlmState {
    config_path: PathBuf,
    store: Mutex<LlmConfigStore>,
    pub(crate) agy_daemon: Arc<AgyDaemonManager>,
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
            agy_daemon: Arc::new(AgyDaemonManager::new()),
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

async fn complete_with_agy(
    daemon: &AgyDaemonManager,
    cfg: &LlmProfile,
    req: &LlmCompleteRequest,
) -> Result<LlmCompleteResponse, String> {
    if !req.images.is_empty() {
        return Err("当前桌面端 Antigravity CLI (agy) 通道暂不支持直接传图，请切换支持视觉输入的 Gemini / OpenAI / Anthropic 配置，或走 A2 视觉事实表主路线。".to_string());
    }
    let bin = resolve_agy_bin().ok_or_else(|| {
        "未检测到本机 agy CLI（缺少可执行的 agy 程序）。请安装并登录 agy CLI，或进入左侧「专家与机器设置 → 桌面端多模型与 Antigravity CLI (agy) 推理引擎」切换为其它模型配置。".to_string()
    })?;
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

    let model = cfg.model.trim();
    let (envelope, stderr_fallback) = if req.json_schema.is_none() {
        (
            daemon
                .complete(&bin, model, &full_prompt, timeout_sec + 10)
                .await?,
            String::new(),
        )
    } else {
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

        if !model.is_empty() {
            args.push("--model".to_string());
            args.push(model.to_string());
        }
        if let Some(schema) = &req.json_schema {
            args.push("--json-schema".to_string());
            args.push(schema.to_string());
        }

        let (code, stdout, stderr) = run_agy_command(&bin, &args, timeout_sec + 10).await?;
        let env = parse_agy_envelope(&stdout).ok_or_else(|| {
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
        (env, stderr)
    };

    if envelope.status.as_deref() != Some("SUCCESS") {
        let err_msg = envelope
            .error
            .unwrap_or_else(|| stderr_fallback.trim().to_string());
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

async fn complete_with_gemini(
    cfg: &LlmProfile,
    req: &LlmCompleteRequest,
) -> Result<LlmCompleteResponse, String> {
    let model = cfg.model.trim();
    let api_key = cfg.api_key.trim();
    if model.is_empty() || api_key.is_empty() {
        return Err("尚未配置桌面端 Gemini 模型名称或 API Key。请进入左侧「专家与机器设置 → 桌面端多模型与 Antigravity CLI (agy) 推理引擎」补全配置。".to_string());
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

    let mut user_parts: Vec<Value> = Vec::new();
    for img in req.images.iter().take(4) {
        if let Some(label) = &img.label {
            user_parts.push(json!({ "text": format!("[参考图标签] {label}") }));
        }
        let b64 = img.base64.split("base64,").last().unwrap_or(&img.base64).trim();
        user_parts.push(json!({
            "inlineData": {
                "mimeType": img.mime_type,
                "data": b64
            }
        }));
    }
    user_parts.push(json!({ "text": req.prompt }));

    let body = json!({
        "systemInstruction": {
            "parts": [{ "text": req.system_instruction }]
        },
        "contents": [{
            "role": "user",
            "parts": user_parts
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
    let active = config.active_profile();
    state.agy_daemon.sync_with_profile(&active).await;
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
        "agy" => complete_with_agy(&state.agy_daemon, &profile, &req).await,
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

        let with_think_and_trailing_braces = "<think>let me check {draft}</think>\nHere is the result:\n{\"summary\":\"ok\",\"note\":\"a {b} c\"}\nNote: {ignore this}";
        assert_eq!(
            extract_json_from_text(with_think_and_trailing_braces).unwrap()["summary"],
            "ok"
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
