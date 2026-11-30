use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::fs::{self, File};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use tauri::ipc::InvokeBody;
use tauri::{AppHandle, Manager, State};

mod canvas;
mod comfy_proxy;
mod llm;
mod media;

static TMP_COUNTER: AtomicU64 = AtomicU64::new(0);

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct WorkspaceConfig {
    workspace_dir: String,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ImportedAssetResponse {
    pub storage_key: String,
    pub file_name: String,
    pub local_path: String,
    pub sha256: String,
    pub deduplicated: bool,
}

pub struct WorkspaceState {
    config_path: PathBuf,
    workspace_dir: Mutex<PathBuf>,
    write_lock: Mutex<()>,
}

impl WorkspaceState {
    pub(crate) fn current_dir(&self) -> Result<PathBuf, String> {
        self.workspace_dir
            .lock()
            .map(|guard| guard.clone())
            .map_err(|_| "Workspace state lock poisoned".to_string())
    }
}

pub(crate) fn validate_safe_id<'a>(id: &'a str, label: &str) -> Result<&'a str, String> {
    if id.is_empty()
        || id.len() > 128
        || id != id.trim()
        || id == "."
        || id == ".."
        || id.chars().any(|c| {
            matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|') || c.is_control()
        })
    {
        return Err(format!("Invalid {label}: {id:?}"));
    }
    Ok(id)
}

fn sanitize_extension(file_name: &str) -> String {
    let ext = Path::new(file_name)
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("");
    let cleaned: String = ext
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .take(10)
        .collect::<String>()
        .to_ascii_lowercase();
    if cleaned.is_empty() {
        "bin".to_string()
    } else {
        cleaned
    }
}

fn percent_decode(input: &str) -> Result<String, String> {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            if i + 2 >= bytes.len() {
                return Err("Malformed percent-encoded header".to_string());
            }
            let hex_pair = std::str::from_utf8(&bytes[i + 1..i + 3])
                .map_err(|_| "Invalid UTF-8 in percent-encoded header".to_string())?;
            let decoded = u8::from_str_radix(hex_pair, 16)
                .map_err(|_| "Invalid hex escape in header".to_string())?;
            out.push(decoded);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).map_err(|_| "Decoded header is not valid UTF-8".to_string())
}

pub(crate) fn atomic_write_bytes(target: &Path, data: &[u8]) -> Result<(), String> {
    let parent = target
        .parent()
        .ok_or_else(|| format!("Target path has no parent directory: {}", target.display()))?;
    fs::create_dir_all(parent)
        .map_err(|e| format!("Failed to create directory {}: {e}", parent.display()))?;

    let seq = TMP_COUNTER.fetch_add(1, Ordering::Relaxed);
    let file_name = target
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("file");
    let tmp_path = parent.join(format!(".{file_name}.tmp.{}.{seq}", std::process::id()));

    let write_res = (|| -> std::io::Result<()> {
        let mut file = File::create(&tmp_path)?;
        file.write_all(data)?;
        file.sync_all()?;
        Ok(())
    })();

    if let Err(err) = write_res {
        let _ = fs::remove_file(&tmp_path);
        return Err(format!("Failed writing temp file {}: {err}", tmp_path.display()));
    }

    if let Err(err) = fs::rename(&tmp_path, target) {
        let _ = fs::remove_file(&tmp_path);
        return Err(format!("Failed renaming temp file to {}: {err}", target.display()));
    }
    Ok(())
}

fn normalize_workspace_path(raw: &str) -> Result<PathBuf, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("Workspace directory path cannot be empty".to_string());
    }
    let abs = std::path::absolute(Path::new(trimmed))
        .map_err(|e| format!("Invalid workspace directory path {trimmed:?}: {e}"))?;
    if abs.exists() && !abs.is_dir() {
        return Err(format!("Path exists and is not a directory: {}", abs.display()));
    }
    fs::create_dir_all(abs.join("projects"))
        .map_err(|e| format!("Failed to initialize workspace directory {}: {e}", abs.display()))?;
    Ok(abs)
}

fn load_workspace_dir(config_path: &Path, default_dir: &Path) -> Result<PathBuf, String> {
    if config_path.exists() {
        if let Ok(raw) = fs::read_to_string(config_path) {
            if let Ok(cfg) = serde_json::from_str::<WorkspaceConfig>(&raw) {
                if let Ok(dir) = normalize_workspace_path(&cfg.workspace_dir) {
                    return Ok(dir);
                }
            }
        }
    }
    fs::create_dir_all(default_dir.join("projects"))
        .map_err(|e| format!("Failed to create default workspace {}: {e}", default_dir.display()))?;
    Ok(default_dir.to_path_buf())
}

fn persist_workspace_config(config_path: &Path, workspace_dir: &Path) -> Result<(), String> {
    let cfg = WorkspaceConfig {
        workspace_dir: workspace_dir.to_string_lossy().into_owned(),
    };
    let bytes = serde_json::to_vec_pretty(&cfg)
        .map_err(|e| format!("Failed to serialize workspace config: {e}"))?;
    atomic_write_bytes(config_path, &bytes)
}

fn copy_dir_recursive(src: &Path, dst: &Path) -> Result<(), String> {
    fs::create_dir_all(dst).map_err(|e| format!("Failed to create {}: {e}", dst.display()))?;
    for entry in fs::read_dir(src).map_err(|e| format!("Failed to read {}: {e}", src.display()))? {
        let entry = entry.map_err(|e| format!("Failed reading entry in {}: {e}", src.display()))?;
        let (from, to) = (entry.path(), dst.join(entry.file_name()));
        if from.is_dir() {
            copy_dir_recursive(&from, &to)?;
        } else {
            fs::copy(&from, &to)
                .map_err(|e| format!("Failed to copy {} -> {}: {e}", from.display(), to.display()))?;
        }
    }
    Ok(())
}

/// Moves every entry under `<old>/projects/` into `<new>/projects/`. Source is removed only after it is fully copied.
fn migrate_workspace_projects(old_dir: &Path, new_dir: &Path) -> Result<usize, String> {
    if old_dir == new_dir {
        return Ok(0);
    }
    if new_dir.starts_with(old_dir) || old_dir.starts_with(new_dir) {
        return Err("新旧工作区目录不能互相嵌套".to_string());
    }
    let old_root = old_dir.join("projects");
    let new_root = new_dir.join("projects");
    if !old_root.is_dir() {
        return Ok(0);
    }
    let entries: Vec<PathBuf> = fs::read_dir(&old_root)
        .map_err(|e| format!("Failed to read {}: {e}", old_root.display()))?
        .filter_map(Result::ok)
        .map(|e| e.path())
        .collect();
    // Check all conflicts up front so nothing is moved when any would clash.
    if let Some(clash) = entries.iter().find(|p| new_root.join(p.file_name().unwrap()).exists()) {
        return Err(format!(
            "目标目录已存在同名项目 {}，已取消迁移",
            clash.file_name().unwrap().to_string_lossy()
        ));
    }
    fs::create_dir_all(&new_root).map_err(|e| format!("Failed to create {}: {e}", new_root.display()))?;
    for src in &entries {
        let dst = new_root.join(src.file_name().unwrap());
        if fs::rename(src, &dst).is_err() {
            // rename fails across drives: copy then delete.
            if src.is_dir() {
                copy_dir_recursive(src, &dst)?;
                fs::remove_dir_all(src)
            } else {
                fs::copy(src, &dst)
                    .map_err(|e| format!("Failed to copy {}: {e}", src.display()))?;
                fs::remove_file(src)
            }
            .map_err(|e| format!("已复制但未能删除原目录 {}: {e}", src.display()))?;
        }
    }
    Ok(entries.len())
}

fn list_projects_in_dir(workspace_dir: &Path) -> Result<Vec<Value>, String> {
    let projects_root = workspace_dir.join("projects");
    if !projects_root.exists() {
        return Ok(Vec::new());
    }

    let entries = fs::read_dir(&projects_root)
        .map_err(|e| format!("Failed to read projects directory {}: {e}", projects_root.display()))?;

    let mut projects = Vec::new();
    for entry in entries {
        let entry = entry.map_err(|e| format!("Failed reading projects entry: {e}"))?;
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }
        let project_file = path.join("project.json");
        if !project_file.is_file() {
            continue;
        }
        let raw = fs::read_to_string(&project_file)
            .map_err(|e| format!("Failed reading {}: {e}", project_file.display()))?;
        let parsed: Value = serde_json::from_str(&raw)
            .map_err(|e| format!("Invalid JSON in {}: {e}", project_file.display()))?;
        let has_valid_id = parsed
            .get("id")
            .and_then(|v| v.as_str())
            .is_some_and(|id| !id.trim().is_empty());
        if has_valid_id {
            projects.push(parsed);
        }
    }

    projects.sort_by(|a, b| {
        let ua = a.get("updatedAt").and_then(|v| v.as_str()).unwrap_or("");
        let ub = b.get("updatedAt").and_then(|v| v.as_str()).unwrap_or("");
        ub.cmp(ua).then_with(|| {
            let ia = a.get("id").and_then(|v| v.as_str()).unwrap_or("");
            let ib = b.get("id").and_then(|v| v.as_str()).unwrap_or("");
            ia.cmp(ib)
        })
    });

    Ok(projects)
}

fn save_project_in_dir(workspace_dir: &Path, project: &Value) -> Result<(), String> {
    let id = project
        .get("id")
        .and_then(|v| v.as_str())
        .ok_or_else(|| "Project JSON must include a string 'id' field".to_string())?;
    validate_safe_id(id, "projectId")?;

    let project_file = workspace_dir
        .join("projects")
        .join(id)
        .join("project.json");
    let bytes = serde_json::to_vec_pretty(project)
        .map_err(|e| format!("Failed to serialize project {id}: {e}"))?;
    atomic_write_bytes(&project_file, &bytes)
}

fn delete_project_in_dir(workspace_dir: &Path, project_id: &str) -> Result<(), String> {
    validate_safe_id(project_id, "projectId")?;
    let project_dir = workspace_dir.join("projects").join(project_id);
    if project_dir.exists() {
        fs::remove_dir_all(&project_dir)
            .map_err(|e| format!("Failed to delete project directory {}: {e}", project_dir.display()))?;
    }
    Ok(())
}

pub(crate) fn import_asset_in_dir(
    workspace_dir: &Path,
    project_id: &str,
    file_name: &str,
    bytes: &[u8],
) -> Result<ImportedAssetResponse, String> {
    validate_safe_id(project_id, "projectId")?;
    if bytes.is_empty() {
        return Err("Cannot import empty asset file".to_string());
    }

    let mut hasher = Sha256::new();
    hasher.update(bytes);
    let sha256 = hex::encode(hasher.finalize());
    let ext = sanitize_extension(file_name);
    let stored_name = format!("{sha256}.{ext}");

    let target_path = workspace_dir
        .join("projects")
        .join(project_id)
        .join("assets")
        .join(&stored_name);

    let deduplicated = target_path.exists();
    if !deduplicated {
        atomic_write_bytes(&target_path, bytes)?;
    }

    Ok(ImportedAssetResponse {
        storage_key: format!("projects/{project_id}/assets/{stored_name}"),
        file_name: stored_name,
        local_path: target_path.to_string_lossy().into_owned(),
        sha256,
        deduplicated,
    })
}

fn resolve_asset_file_name<'a>(project_id: &str, storage_key: &'a str) -> Result<&'a str, String> {
    let normalized = storage_key.trim();
    if normalized.is_empty() || normalized.contains('\\') || normalized.contains("..") {
        return Err(format!("Invalid storageKey: {storage_key:?}"));
    }

    let expected_prefix = format!("projects/{project_id}/assets/");
    let file_name = if let Some(rest) = normalized.strip_prefix(&expected_prefix) {
        rest
    } else if let Some(rest) = normalized.strip_prefix("assets/") {
        rest
    } else {
        normalized
    };

    validate_safe_id(file_name, "asset file name")
}

fn delete_asset_in_dir(
    workspace_dir: &Path,
    project_id: &str,
    storage_key: &str,
) -> Result<bool, String> {
    validate_safe_id(project_id, "projectId")?;
    let file_name = resolve_asset_file_name(project_id, storage_key)?;
    let target_path = workspace_dir
        .join("projects")
        .join(project_id)
        .join("assets")
        .join(file_name);

    if !target_path.exists() {
        return Ok(false);
    }
    fs::remove_file(&target_path)
        .map_err(|e| format!("Failed to delete asset {}: {e}", target_path.display()))?;
    Ok(true)
}

#[tauri::command]
fn get_workspace_dir(state: State<'_, WorkspaceState>) -> Result<String, String> {
    let dir = state.current_dir()?;
    Ok(dir.to_string_lossy().into_owned())
}

#[tauri::command]
fn set_workspace_dir(
    app: AppHandle,
    state: State<'_, WorkspaceState>,
    dir: String,
    migrate: Option<bool>,
) -> Result<String, String> {
    let _guard = state
        .write_lock
        .lock()
        .map_err(|_| "Workspace write lock poisoned".to_string())?;
    let normalized = normalize_workspace_path(&dir)?;
    if migrate.unwrap_or(false) {
        migrate_workspace_projects(&state.current_dir()?, &normalized)?;
    }
    persist_workspace_config(&state.config_path, &normalized)?;

    app.asset_protocol_scope()
        .allow_directory(&normalized, true)
        .map_err(|e| format!("Failed to register asset protocol scope: {e}"))?;

    let mut current = state
        .workspace_dir
        .lock()
        .map_err(|_| "Workspace state lock poisoned".to_string())?;
    *current = normalized.clone();

    Ok(normalized.to_string_lossy().into_owned())
}

#[tauri::command]
fn list_projects(state: State<'_, WorkspaceState>) -> Result<Vec<Value>, String> {
    let dir = state.current_dir()?;
    list_projects_in_dir(&dir)
}

#[tauri::command]
fn save_project(state: State<'_, WorkspaceState>, project: Value) -> Result<(), String> {
    let _guard = state
        .write_lock
        .lock()
        .map_err(|_| "Workspace write lock poisoned".to_string())?;
    let dir = state.current_dir()?;
    save_project_in_dir(&dir, &project)
}

#[tauri::command]
fn delete_project(state: State<'_, WorkspaceState>, project_id: String) -> Result<(), String> {
    let _guard = state
        .write_lock
        .lock()
        .map_err(|_| "Workspace write lock poisoned".to_string())?;
    let dir = state.current_dir()?;
    delete_project_in_dir(&dir, &project_id)
}

#[tauri::command]
fn import_asset_file(
    state: State<'_, WorkspaceState>,
    request: tauri::ipc::Request<'_>,
) -> Result<ImportedAssetResponse, String> {
    let _guard = state
        .write_lock
        .lock()
        .map_err(|_| "Workspace write lock poisoned".to_string())?;
    let dir = state.current_dir()?;

    match request.body() {
        InvokeBody::Raw(bytes) => {
            let headers = request.headers();
            let raw_project_id = headers
                .get("x-project-id")
                .and_then(|v| v.to_str().ok())
                .ok_or_else(|| "Missing x-project-id header".to_string())?;
            let raw_file_name = headers
                .get("x-file-name")
                .and_then(|v| v.to_str().ok())
                .unwrap_or("asset.bin");

            let project_id = percent_decode(raw_project_id)?;
            let file_name = percent_decode(raw_file_name)?;
            import_asset_in_dir(&dir, &project_id, &file_name, bytes)
        }
        InvokeBody::Json(val) => {
            let project_id = val
                .get("projectId")
                .and_then(|v| v.as_str())
                .ok_or_else(|| "Missing projectId".to_string())?;
            let file_name = val
                .get("fileName")
                .and_then(|v| v.as_str())
                .unwrap_or("asset.bin");
            let byte_vals = val
                .get("bytes")
                .and_then(|v| v.as_array())
                .ok_or_else(|| "Missing bytes array".to_string())?;
            let mut bytes = Vec::with_capacity(byte_vals.len());
            for b in byte_vals {
                let n = b
                    .as_u64()
                    .and_then(|n| u8::try_from(n).ok())
                    .ok_or_else(|| "Invalid byte value in bytes array".to_string())?;
                bytes.push(n);
            }
            import_asset_in_dir(&dir, project_id, file_name, &bytes)
        }
    }
}

#[tauri::command]
fn delete_asset_file(
    state: State<'_, WorkspaceState>,
    project_id: String,
    storage_key: String,
) -> Result<bool, String> {
    let _guard = state
        .write_lock
        .lock()
        .map_err(|_| "Workspace write lock poisoned".to_string())?;
    let dir = state.current_dir()?;
    delete_asset_in_dir(&dir, &project_id, &storage_key)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            let default_dir = app
                .path()
                .app_data_dir()
                .map_err(|e| format!("Failed to resolve app_data_dir: {e}"))?;
            let config_dir = app
                .path()
                .app_config_dir()
                .unwrap_or_else(|_| default_dir.clone());
            let config_path = config_dir.join("workspace-config.json");
            let workspace_dir = load_workspace_dir(&config_path, &default_dir)?;

            app.asset_protocol_scope()
                .allow_directory(&workspace_dir, true)?;

            let llm_config_path = config_dir.join("llm-config.json");
            let canvas_state = canvas::CanvasState::load(config_dir.clone());
            let media_state = media::MediaState::load(
                app.handle().clone(),
                config_dir.clone(),
                default_dir.clone(),
                workspace_dir.clone(),
            );

            app.manage(WorkspaceState {
                config_path,
                workspace_dir: Mutex::new(workspace_dir),
                write_lock: Mutex::new(()),
            });
            let llm_state = llm::LlmState::load(llm_config_path);
            if let Some(active) = llm_state.active_profile_snapshot() {
                let daemon = llm_state.agy_daemon.clone();
                tauri::async_runtime::spawn(async move {
                    daemon.sync_with_profile(&active).await;
                });
            }
            app.manage(llm_state);
            app.manage(canvas_state.clone());
            app.manage(media_state.clone());

            // When YoYo Canvas is configured/present, start it alongside Studio;
            // only fall back to the built-in bridge if no Canvas directory exists.
            if canvas_state.has_valid_canvas_dir() {
                let canvas_bg = canvas_state.clone();
                tauri::async_runtime::spawn(async move {
                    let _ = canvas::ensure_canvas_running_inner(&canvas_bg).await;
                });
            } else {
                media::spawn_bridge_server(media_state);
            }

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_workspace_dir,
            set_workspace_dir,
            list_projects,
            save_project,
            delete_project,
            import_asset_file,
            delete_asset_file,
            llm::get_llm_config,
            llm::save_llm_config,
            llm::probe_agy_status,
            llm::fetch_llm_models,
            llm::llm_complete,
            media::get_media_config,
            media::save_media_config,
            media::get_bridge_status,
            media::create_bridge_profile,
            media::activate_bridge_profile,
            media::delete_bridge_profile,
            media::import_bridge_json,
            media::get_gemini_web_status,
            media::start_gemini_web_login,
            media::submit_media_generation,
            media::list_media_jobs,
            media::cancel_media_job,
            canvas::get_canvas_config,
            canvas::save_canvas_config,
            canvas::get_canvas_status,
            canvas::ensure_canvas_running,
            canvas::yoyo_canvas_action,
            canvas::yoyo_replace_node_media_from_workspace,
            canvas::import_canvas_file_to_workspace,
            comfy_proxy::get_comfyui_status,
            comfy_proxy::ensure_comfyui_running_cmd,
            comfy_proxy::list_comfyui_workflows,
            comfy_proxy::import_comfyui_workflow,
            comfy_proxy::rescan_comfyui_workflow,
            comfy_proxy::save_comfyui_workflow_binding,
            comfy_proxy::delete_comfyui_workflow,
            comfy_proxy::free_comfyui_vram,
            comfy_proxy::list_remote_comfyui_workflows,
            comfy_proxy::import_remote_comfyui_workflow,
            comfy_proxy::get_comfyui_connections,
            comfy_proxy::connect_comfyui_target,
            comfy_proxy::configure_comfyui_target,
            comfy_proxy::start_remote_comfyui_service,
            comfy_proxy::update_comfyui_connection,
            comfy_proxy::delete_comfyui_connection
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app_handle, event| {
            if let tauri::RunEvent::Exit = event {
                let canvas = app_handle.state::<canvas::CanvasState>();
                comfy_proxy::shutdown_sidecar_comfy_sync(&canvas);
                canvas.stop_owned();
            }
        });
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    struct TempDirGuard(PathBuf);

    impl TempDirGuard {
        fn new(prefix: &str) -> Self {
            let seq = TMP_COUNTER.fetch_add(1, Ordering::Relaxed);
            let dir = std::env::temp_dir().join(format!(
                "ai_video_director_test_{prefix}_{}_{seq}",
                std::process::id()
            ));
            fs::create_dir_all(&dir).expect("create temp dir");
            Self(dir)
        }
    }

    impl Drop for TempDirGuard {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn rejects_unsafe_ids_and_traversal_keys() {
        assert!(validate_safe_id("proj-01_test", "projectId").is_ok());
        assert!(validate_safe_id("", "projectId").is_err());
        assert!(validate_safe_id("..", "projectId").is_err());
        assert!(validate_safe_id("a/b", "projectId").is_err());
        assert!(validate_safe_id(r"a\b", "projectId").is_err());

        assert_eq!(
            resolve_asset_file_name("p1", "projects/p1/assets/abc.png").unwrap(),
            "abc.png"
        );
        assert!(resolve_asset_file_name("p1", "projects/other/assets/abc.png").is_err());
        assert!(resolve_asset_file_name("p1", "../secret.png").is_err());
    }

    #[test]
    fn project_save_list_delete_round_trip_is_atomic() {
        let tmp = TempDirGuard::new("projects");
        let p1 = json!({
            "id": "proj-alpha",
            "title": "Alpha",
            "updatedAt": "2026-11-28T09:00:00Z"
        });
        let p2 = json!({
            "id": "proj-beta",
            "title": "Beta",
            "updatedAt": "2026-11-28T10:00:00Z"
        });

        save_project_in_dir(&tmp.0, &p1).unwrap();
        save_project_in_dir(&tmp.0, &p2).unwrap();

        let loaded = list_projects_in_dir(&tmp.0).unwrap();
        assert_eq!(loaded.len(), 2);
        assert_eq!(loaded[0]["id"], "proj-beta");
        assert_eq!(loaded[1]["id"], "proj-alpha");

        // Ensure no leftover tmp files
        let entries: Vec<_> = fs::read_dir(tmp.0.join("projects").join("proj-alpha"))
            .unwrap()
            .filter_map(Result::ok)
            .collect();
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].file_name(), "project.json");

        delete_project_in_dir(&tmp.0, "proj-alpha").unwrap();
        let after_delete = list_projects_in_dir(&tmp.0).unwrap();
        assert_eq!(after_delete.len(), 1);
        assert_eq!(after_delete[0]["id"], "proj-beta");
    }

    #[test]
    fn asset_import_deduplicates_by_sha256_and_deletes_safely() {
        let tmp = TempDirGuard::new("assets");
        let bytes = b"fake-png-bytes-for-dedup";

        let first = import_asset_in_dir(&tmp.0, "proj-1", "林深参考图.PNG", bytes).unwrap();
        assert!(!first.deduplicated);
        assert!(first.storage_key.starts_with("projects/proj-1/assets/"));
        assert!(first.storage_key.ends_with(".png"));
        assert!(Path::new(&first.local_path).is_file());

        let second = import_asset_in_dir(&tmp.0, "proj-1", "another_name.png", bytes).unwrap();
        assert!(second.deduplicated);
        assert_eq!(first.storage_key, second.storage_key);
        assert_eq!(first.sha256, second.sha256);

        let removed = delete_asset_in_dir(&tmp.0, "proj-1", &first.storage_key).unwrap();
        assert!(removed);
        assert!(!Path::new(&first.local_path).exists());
        assert!(!delete_asset_in_dir(&tmp.0, "proj-1", &first.storage_key).unwrap());
    }

    #[test]
    fn workspace_config_persists_and_reloads() {
        let tmp = TempDirGuard::new("workspace");
        let cfg = tmp.0.join("workspace-config.json");
        let default_dir = tmp.0.join("default-ws");
        let custom_dir = tmp.0.join("custom-ws");

        let initial = load_workspace_dir(&cfg, &default_dir).unwrap();
        assert_eq!(initial, default_dir);

        let normalized = normalize_workspace_path(custom_dir.to_str().unwrap()).unwrap();
        persist_workspace_config(&cfg, &normalized).unwrap();

        let reloaded = load_workspace_dir(&cfg, &default_dir).unwrap();
        assert_eq!(reloaded, normalized);
        assert!(reloaded.join("projects").is_dir());
    }

    #[test]
    fn migrate_moves_projects_and_refuses_conflicts() {
        let tmp = TempDirGuard::new("migrate");
        let (old_ws, new_ws) = (tmp.0.join("old"), tmp.0.join("new"));
        save_project_in_dir(&old_ws, &json!({ "id": "p1", "updatedAt": "1" })).unwrap();
        import_asset_in_dir(&old_ws, "p1", "a.png", b"img").unwrap();

        assert_eq!(migrate_workspace_projects(&old_ws, &new_ws).unwrap(), 1);
        assert!(!old_ws.join("projects").join("p1").exists());
        assert_eq!(list_projects_in_dir(&new_ws).unwrap().len(), 1);
        assert_eq!(fs::read_dir(new_ws.join("projects/p1/assets")).unwrap().count(), 1);

        save_project_in_dir(&old_ws, &json!({ "id": "p1", "updatedAt": "2" })).unwrap();
        assert!(migrate_workspace_projects(&old_ws, &new_ws).is_err());
        assert!(old_ws.join("projects/p1/project.json").is_file());
        assert!(migrate_workspace_projects(&old_ws, &old_ws.join("sub")).is_err());
    }
}
