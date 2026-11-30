// Thin Rust proxy that forwards all Studio ComfyUI commands and execution to the
// unified Canvas Bun sidecar (`canvas/local/comfyui.ts` + `comfy-client.ts` + `comfy-connection.ts`).

use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs;
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::State;

use crate::canvas::{ensure_canvas_running_inner, CanvasState};
use crate::media::{now_ms, MediaInner};
use crate::{import_asset_in_dir, ImportedAssetResponse};

fn build_http_client(timeout_secs: u64) -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(timeout_secs))
        .build()
        .map_err(|e| format!("初始化本地 HTTP 客户端失败: {e}"))
}

pub async fn ensure_canvas_url(canvas_state: &CanvasState) -> Result<String, String> {
    if let Some(url) = canvas_state.running_url_if_alive().await {
        return Ok(url);
    }
    let st = ensure_canvas_running_inner(canvas_state).await?;
    Ok(st.url)
}

async fn send_sidecar_json(
    method: reqwest::Method,
    url: &str,
    body: Option<Value>,
    timeout_secs: u64,
) -> Result<Value, String> {
    let client = build_http_client(timeout_secs)?;
    let mut req = client.request(method, url);
    if let Some(b) = body {
        req = req.json(&b);
    }
    let resp = req
        .send()
        .await
        .map_err(|e| format!("请求本地 ComfyUI 服务失败 ({url}): {e}"))?;
    let status = resp.status();
    let text = resp
        .text()
        .await
        .map_err(|e| format!("读取本地 ComfyUI 响应失败: {e}"))?;
    let parsed: Value = serde_json::from_str(&text).unwrap_or_else(|_| json!({ "raw": text }));
    if !status.is_success() {
        let msg = parsed
            .get("error")
            .and_then(|v| v.as_str())
            .filter(|s| !s.trim().is_empty())
            .unwrap_or("ComfyUI 操作失败");
        return Err(msg.to_string());
    }
    Ok(parsed)
}

pub async fn sync_config_to_sidecar(canvas_state: &CanvasState, config: Value) {
    if let Some(url) = canvas_state.running_url_if_alive().await {
        let _ = send_sidecar_json(
            reqwest::Method::POST,
            &format!("{url}/comfyui/config"),
            Some(config),
            5,
        )
        .await;
    }
}

pub fn shutdown_sidecar_comfy_sync(canvas_state: &CanvasState) {
    if let Some(url) = canvas_state.cached_url() {
        let _ = tauri::async_runtime::block_on(async {
            if let Ok(client) = build_http_client(1) {
                let _ = client.post(format!("{url}/comfyui/shutdown")).send().await;
            }
        });
    }
}

pub fn cancel_comfy_job_sync(canvas_state: &CanvasState, job_id: &str) {
    let state = canvas_state.clone();
    let jid = job_id.to_string();
    tauri::async_runtime::spawn(async move {
        if let Some(url) = state.running_url_if_alive().await {
            let _ = send_sidecar_json(
                reqwest::Method::POST,
                &format!("{url}/comfyui/jobs/{jid}/cancel"),
                Some(json!({})),
                10,
            )
            .await;
        }
    });
}

pub async fn run_comfyui_job(
    canvas_state: &CanvasState,
    media_inner: &Arc<Mutex<MediaInner>>,
    app_data_dir: &Path,
    ws_dir: &Path,
    project_id: &str,
    job_id: &str,
    capability: &str,
    workflow_id: Option<&str>,
    prompt_text: &str,
    ratio: &str,
    duration_sec: Option<u32>,
    ref_paths: &[String],
) -> Result<ImportedAssetResponse, String> {
    let base_url = ensure_canvas_url(canvas_state).await?;
    let out_dir = app_data_dir.join("comfyui-out");
    let _ = fs::create_dir_all(&out_dir);

    let submit_payload = json!({
        "jobId": job_id,
        "capability": capability,
        "workflowId": workflow_id,
        "prompt": prompt_text,
        "ratio": ratio,
        "durationSec": duration_sec,
        "refFilePaths": ref_paths,
        "outputDir": out_dir.to_string_lossy(),
        "fileNameBase": job_id,
    });

    send_sidecar_json(
        reqwest::Method::POST,
        &format!("{base_url}/comfyui/jobs/submit"),
        Some(submit_payload),
        30,
    )
    .await?;

    // Poll sidecar job status (receives live WebSocket progress + completion/error)
    for _ in 0..1800 {
        tokio::time::sleep(Duration::from_millis(500)).await;
        let cancelled = media_inner
            .lock()
            .ok()
            .and_then(|g| {
                g.jobs
                    .iter()
                    .find(|j| j.job_id == job_id)
                    .map(|j| j.status == "cancelled")
            })
            .unwrap_or(false);
        if cancelled {
            return Err("用户已取消".to_string());
        }

        let Ok(state_val) = send_sidecar_json(
            reqwest::Method::GET,
            &format!("{base_url}/comfyui/jobs/{job_id}"),
            None,
            10,
        )
        .await
        else {
            continue;
        };

        let status = state_val
            .get("status")
            .and_then(|v| v.as_str())
            .unwrap_or("queued");
        let progress = state_val.get("progress").cloned().filter(|v| !v.is_null());

        if let Ok(mut g) = media_inner.lock() {
            if let Some(j) = g.jobs.iter_mut().find(|x| x.job_id == job_id) {
                j.progress = progress;
                j.updated_at = now_ms();
            }
        }

        if status == "succeeded" {
            let fp = state_val
                .get("filePath")
                .and_then(|v| v.as_str())
                .ok_or_else(|| "ComfyUI 任务完成但未返回文件路径".to_string())?;
            let bytes = fs::read(fp).map_err(|e| format!("读取 ComfyUI 生成文件失败: {e}"))?;
            let fname = Path::new(fp)
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("comfy_output.png");
            let imported = import_asset_in_dir(ws_dir, project_id, fname, &bytes)?;
            let _ = fs::remove_file(fp);
            return Ok(imported);
        }
        if status == "failed" {
            let err = state_val
                .get("error")
                .and_then(|v| v.as_str())
                .unwrap_or("ComfyUI 生成失败");
            return Err(err.to_string());
        }
        if status == "cancelled" {
            return Err("用户已取消".to_string());
        }
    }

    Err("ComfyUI 生成超时，请检查 ComfyUI 控制台".to_string())
}

// ---------- Tauri Commands (Forwarded to Canvas Sidecar) ----------

#[tauri::command]
pub async fn get_comfyui_status(canvas_state: State<'_, CanvasState>) -> Result<Value, String> {
    let url = ensure_canvas_url(&canvas_state).await?;
    send_sidecar_json(reqwest::Method::GET, &format!("{url}/comfyui/status"), None, 15).await
}

#[tauri::command]
pub async fn ensure_comfyui_running_cmd(
    canvas_state: State<'_, CanvasState>,
) -> Result<Value, String> {
    let url = ensure_canvas_url(&canvas_state).await?;
    send_sidecar_json(
        reqwest::Method::POST,
        &format!("{url}/comfyui/ensure-running"),
        Some(json!({})),
        60,
    )
    .await
}

#[tauri::command]
pub async fn list_comfyui_workflows(
    canvas_state: State<'_, CanvasState>,
) -> Result<Vec<Value>, String> {
    let url = ensure_canvas_url(&canvas_state).await?;
    let val = send_sidecar_json(
        reqwest::Method::GET,
        &format!("{url}/comfyui/workflows"),
        None,
        15,
    )
    .await?;
    Ok(val
        .get("workflows")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default())
}

#[tauri::command]
pub async fn import_comfyui_workflow(
    canvas_state: State<'_, CanvasState>,
    name: String,
    capability: String,
    workflow_json: String,
) -> Result<Value, String> {
    let url = ensure_canvas_url(&canvas_state).await?;
    send_sidecar_json(
        reqwest::Method::POST,
        &format!("{url}/comfyui/workflows/import"),
        Some(json!({
            "name": name,
            "capability": capability,
            "workflowJson": workflow_json,
        })),
        30,
    )
    .await
}

#[tauri::command]
pub async fn rescan_comfyui_workflow(
    canvas_state: State<'_, CanvasState>,
    workflow_id: String,
) -> Result<Value, String> {
    let url = ensure_canvas_url(&canvas_state).await?;
    send_sidecar_json(
        reqwest::Method::POST,
        &format!("{url}/comfyui/workflows/rescan"),
        Some(json!({ "id": workflow_id })),
        30,
    )
    .await
}

#[tauri::command]
pub async fn save_comfyui_workflow_binding(
    canvas_state: State<'_, CanvasState>,
    workflow_id: String,
    capability: String,
    bindings: Value,
    model_overrides: HashMap<String, String>,
) -> Result<Value, String> {
    let url = ensure_canvas_url(&canvas_state).await?;
    send_sidecar_json(
        reqwest::Method::POST,
        &format!("{url}/comfyui/workflows/binding"),
        Some(json!({
            "id": workflow_id,
            "capability": capability,
            "bindings": bindings,
            "modelOverrides": model_overrides,
        })),
        30,
    )
    .await
}

#[tauri::command]
pub async fn delete_comfyui_workflow(
    canvas_state: State<'_, CanvasState>,
    workflow_id: String,
) -> Result<bool, String> {
    let url = ensure_canvas_url(&canvas_state).await?;
    let val = send_sidecar_json(
        reqwest::Method::POST,
        &format!("{url}/comfyui/workflows/delete"),
        Some(json!({ "id": workflow_id })),
        10,
    )
    .await?;
    Ok(val.get("ok").and_then(|v| v.as_bool()).unwrap_or(true))
}

#[tauri::command]
pub async fn free_comfyui_vram(canvas_state: State<'_, CanvasState>) -> Result<bool, String> {
    let url = ensure_canvas_url(&canvas_state).await?;
    let val = send_sidecar_json(
        reqwest::Method::POST,
        &format!("{url}/comfyui/free-vram"),
        Some(json!({})),
        15,
    )
    .await?;
    Ok(val.get("ok").and_then(|v| v.as_bool()).unwrap_or(false))
}

#[tauri::command]
pub async fn list_remote_comfyui_workflows(
    canvas_state: State<'_, CanvasState>,
) -> Result<Vec<String>, String> {
    let url = ensure_canvas_url(&canvas_state).await?;
    let val = send_sidecar_json(
        reqwest::Method::GET,
        &format!("{url}/comfyui/workflows/remote"),
        None,
        15,
    )
    .await?;
    Ok(val
        .get("files")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|item| item.as_str().map(|s| s.to_string()))
                .collect()
        })
        .unwrap_or_default())
}

#[tauri::command]
pub async fn import_remote_comfyui_workflow(
    canvas_state: State<'_, CanvasState>,
    filename: String,
    capability: String,
) -> Result<Value, String> {
    let url = ensure_canvas_url(&canvas_state).await?;
    send_sidecar_json(
        reqwest::Method::POST,
        &format!("{url}/comfyui/workflows/import-remote"),
        Some(json!({ "filename": filename, "capability": capability })),
        30,
    )
    .await
}

// ---------- Connection Management Commands (Local / HTTPS / SSH Tunnel) ----------

#[tauri::command]
pub async fn get_comfyui_connections(canvas_state: State<'_, CanvasState>) -> Result<Value, String> {
    let url = ensure_canvas_url(&canvas_state).await?;
    send_sidecar_json(reqwest::Method::GET, &format!("{url}/comfyui/connections"), None, 20).await
}

#[tauri::command]
pub async fn connect_comfyui_target(
    canvas_state: State<'_, CanvasState>,
    target: Value,
) -> Result<Value, String> {
    let url = ensure_canvas_url(&canvas_state).await?;
    send_sidecar_json(
        reqwest::Method::POST,
        &format!("{url}/comfyui/connections/connect"),
        Some(target),
        35,
    )
    .await
}

#[tauri::command]
pub async fn configure_comfyui_target(
    canvas_state: State<'_, CanvasState>,
    target: Value,
) -> Result<Value, String> {
    let url = ensure_canvas_url(&canvas_state).await?;
    send_sidecar_json(
        reqwest::Method::POST,
        &format!("{url}/comfyui/connections/configure"),
        Some(target),
        35,
    )
    .await
}

#[tauri::command]
pub async fn start_remote_comfyui_service(
    canvas_state: State<'_, CanvasState>,
    target: Value,
) -> Result<Value, String> {
    let url = ensure_canvas_url(&canvas_state).await?;
    send_sidecar_json(
        reqwest::Method::POST,
        &format!("{url}/comfyui/connections/start"),
        Some(target),
        45,
    )
    .await
}

#[tauri::command]
pub async fn update_comfyui_connection(
    canvas_state: State<'_, CanvasState>,
    profile_id: String,
    target: Value,
) -> Result<Value, String> {
    let url = ensure_canvas_url(&canvas_state).await?;
    send_sidecar_json(
        reqwest::Method::PATCH,
        &format!("{url}/comfyui/connections/{profile_id}"),
        Some(target),
        15,
    )
    .await
}

#[tauri::command]
pub async fn delete_comfyui_connection(
    canvas_state: State<'_, CanvasState>,
    profile_id: String,
) -> Result<Value, String> {
    let url = ensure_canvas_url(&canvas_state).await?;
    send_sidecar_json(
        reqwest::Method::DELETE,
        &format!("{url}/comfyui/connections/{profile_id}"),
        None,
        15,
    )
    .await
}
