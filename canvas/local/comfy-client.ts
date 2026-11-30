// [yoyo-local] ComfyUI 执行客户端、WebSocket 实时进度追踪与执行前预检（源自 YoYo executor-comfy）。

import { createWriteStream, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

export type ComfyPromptNode = {
  class_type: string;
  inputs: Record<string, unknown>;
  _meta?: { title?: string; [key: string]: unknown };
};

export type ComfyPrompt = Record<string, ComfyPromptNode>;
export type ComfyObjectInfo = Record<
  string,
  {
    input?: {
      required?: Record<string, unknown>;
      optional?: Record<string, unknown>;
    };
    input_order?: {
      required?: string[];
      optional?: string[];
    };
    display_name?: string;
    output_name?: string[];
    output?: string[];
  }
>;

export type ComfyOutputFile = { filename: string; subfolder: string; type: string };

export type ComfyExecutionProgress = {
  phase: "queued" | "running" | "collecting";
  label: string;
  detail: string;
  percent: number | null;
  nodeId: string | null;
  queueRemaining: number | null;
  source: "comfy_websocket";
  updatedAt: string;
};

export type PromptIssue = {
  nodeId: string;
  field?: string;
  kind: "missing_node" | "missing_input" | "missing_origin";
  detail: string;
};

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function requiredInputNames(field: string, definition: unknown, inputs: Record<string, unknown>) {
  if (!Array.isArray(definition) || definition[0] !== "COMFY_AUTOGROW_V3") return [field];
  const template = record(record(definition[1]).template);
  const minimum = template.min;
  const group = Object.entries(record(template.input)).find(
    ([, value]) => Object.keys(record(value)).length > 0,
  );
  if (group && typeof minimum === "number" && Number.isInteger(minimum) && minimum >= 0) {
    if (group[0] !== "required" || minimum === 0) return [];
    const names = Array.isArray(template.names)
      ? template.names.filter((name): name is string => typeof name === "string")
      : typeof template.prefix === "string" &&
          typeof template.max === "number" &&
          template.max >= minimum &&
          template.max <= 100
        ? Array.from({ length: template.max }, (_, index) => `${template.prefix}${index}`)
        : [];
    if (names.length >= minimum) return names.slice(0, minimum).map((name) => `${field}.${name}`);
  }
  return Object.keys(inputs).some(
    (key) => key.startsWith(`${field}.`) && key.length > field.length + 1,
  )
    ? []
    : [field];
}

/** Validates prompt nodes, required inputs (including V3 Autogrow), and upstream link targets against `/object_info`. */
export function inspectPromptInputs(
  prompt: ComfyPrompt,
  objectInfo: ComfyObjectInfo,
): PromptIssue[] {
  const issues: PromptIssue[] = [];
  for (const [nodeId, node] of Object.entries(prompt)) {
    const definition = objectInfo[node.class_type];
    if (!definition) {
      issues.push({ nodeId, kind: "missing_node", detail: node.class_type });
      continue;
    }
    for (const [field, spec] of Object.entries(definition.input?.required ?? {})) {
      for (const required of requiredInputNames(field, spec, node.inputs)) {
        if (!(required in node.inputs)) {
          issues.push({ nodeId, field: required, kind: "missing_input", detail: required });
        }
      }
    }
    for (const [field, value] of Object.entries(node.inputs)) {
      if (
        Array.isArray(value) &&
        value.length === 2 &&
        typeof value[0] === "string" &&
        Number.isInteger(value[1]) &&
        !prompt[value[0]]
      ) {
        issues.push({ nodeId, field, kind: "missing_origin", detail: value[0] });
      }
    }
  }
  return issues;
}

type ProgressEntry = ComfyExecutionProgress & {
  clientId: string;
  nodeLabels: Map<string, string>;
};

type ComfyMessage = {
  type?: string;
  data?: Record<string, unknown>;
};

function promptIdFromData(data: Record<string, unknown>) {
  return typeof data.prompt_id === "string" ? data.prompt_id : null;
}

function buildNodeLabels(prompt: ComfyPrompt | undefined) {
  return new Map(
    Object.entries(prompt ?? {}).map(([id, node]) => [
      id,
      node._meta?.title?.trim() || node.class_type,
    ]),
  );
}

function websocketUrl(baseUrl: string, clientId: string) {
  const url = new URL(baseUrl);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  url.pathname = `${url.pathname.replace(/\/$/, "")}/ws`;
  url.search = new URLSearchParams({ clientId }).toString();
  return url.toString();
}

export class ComfyProgressTracker {
  private readonly entries = new Map<string, ProgressEntry>();
  private readonly pending = new Map<string, Map<string, string>>();
  private readonly buffered = new Map<string, Array<{ clientId: string; message: ComfyMessage }>>();
  private readonly sockets = new Map<string, WebSocket>();

  constructor(
    private readonly baseUrl: string,
    private readonly enabled = true,
  ) {}

  connect(clientId: string, prompt?: ComfyPrompt) {
    if (prompt) this.pending.set(clientId, buildNodeLabels(prompt));
    if (!this.enabled || typeof WebSocket === "undefined") return;
    const current = this.sockets.get(clientId);
    if (current && current.readyState <= WebSocket.OPEN) return;
    try {
      const socket = new WebSocket(websocketUrl(this.baseUrl, clientId));
      this.sockets.set(clientId, socket);
      socket.addEventListener("message", (event) => {
        if (typeof event.data !== "string") return;
        try {
          this.ingest(clientId, JSON.parse(event.data) as ComfyMessage);
        } catch {
          // Binary previews and third-party messages are intentionally ignored.
        }
      });
      socket.addEventListener("close", () => {
        if (this.sockets.get(clientId) === socket) this.sockets.delete(clientId);
      });
      socket.addEventListener(
        "error",
        () => {
          if (this.sockets.get(clientId) === socket) this.sockets.delete(clientId);
          if (socket.readyState === WebSocket.OPEN) socket.close();
        },
        { once: true },
      );
    } catch {
      // Generation remains available when live progress cannot connect.
    }
  }

  register(promptIdValue: string, clientId: string, executionNumber?: number | null) {
    const labels = this.pending.get(clientId) ?? new Map<string, string>();
    this.entries.set(promptIdValue, {
      phase: "queued",
      label: "已进入 ComfyUI 队列",
      detail:
        typeof executionNumber === "number"
          ? `执行序号 ${executionNumber} · 等待开始`
          : "等待执行端开始任务",
      percent: null,
      nodeId: null,
      queueRemaining: null,
      source: "comfy_websocket",
      updatedAt: new Date().toISOString(),
      clientId,
      nodeLabels: labels,
    });
    const messages = this.buffered.get(promptIdValue) ?? [];
    this.buffered.delete(promptIdValue);
    for (const item of messages) this.ingest(item.clientId, item.message);
  }

  watch(promptIdValue: string, clientId: string) {
    if (!this.entries.has(promptIdValue)) this.register(promptIdValue, clientId);
    this.connect(clientId);
  }

  get(promptIdValue: string): ComfyExecutionProgress | null {
    const entry = this.entries.get(promptIdValue);
    if (!entry) return null;
    const { clientId: _clientId, nodeLabels: _nodeLabels, ...progress } = entry;
    return progress;
  }

  forget(promptIdValue: string) {
    const entry = this.entries.get(promptIdValue);
    this.entries.delete(promptIdValue);
    if (!entry) return;
    const hasOtherPrompts = [...this.entries.values()].some(
      (candidate) => candidate.clientId === entry.clientId,
    );
    if (hasOtherPrompts) return;
    this.pending.delete(entry.clientId);
    this.sockets.get(entry.clientId)?.close();
    this.sockets.delete(entry.clientId);
  }

  abandon(clientId: string) {
    for (const [id, entry] of this.entries.entries()) {
      if (entry.clientId === clientId) this.entries.delete(id);
    }
    this.pending.delete(clientId);
    for (const [id, messages] of this.buffered) {
      const remaining = messages.filter((message) => message.clientId !== clientId);
      if (remaining.length === 0) this.buffered.delete(id);
      else this.buffered.set(id, remaining);
    }
    this.sockets.get(clientId)?.close();
    this.sockets.delete(clientId);
  }

  closeAll() {
    for (const socket of this.sockets.values()) {
      try {
        socket.close();
      } catch {
        // ignore close error
      }
    }
    this.sockets.clear();
    this.entries.clear();
    this.pending.clear();
    this.buffered.clear();
  }

  ingest(clientId: string, message: ComfyMessage) {
    const data = message.data ?? {};
    if (message.type === "status") {
      const execInfo =
        data.status && typeof data.status === "object"
          ? (data.status as Record<string, unknown>).exec_info
          : data.exec_info;
      const queueRemaining =
        execInfo && typeof execInfo === "object"
          ? (execInfo as Record<string, unknown>).queue_remaining
          : null;
      if (typeof queueRemaining === "number") {
        for (const entry of this.entries.values()) {
          if (entry.clientId !== clientId) continue;
          entry.queueRemaining = queueRemaining;
          entry.updatedAt = new Date().toISOString();
        }
      }
      return;
    }
    const id = promptIdFromData(data);
    if (!id) return;
    const entry = this.entries.get(id);
    if (!entry) {
      const messages = this.buffered.get(id) ?? [];
      if (messages.length < 24) messages.push({ clientId, message });
      this.buffered.set(id, messages);
      return;
    }
    if (entry.clientId !== clientId) return;
    const updatedAt = new Date().toISOString();
    if (message.type === "execution_start") {
      Object.assign(entry, {
        phase: "running",
        label: "ComfyUI 已开始执行",
        detail: "正在载入工作流节点",
        percent: null,
        updatedAt,
      });
      return;
    }
    if (message.type === "executing") {
      const nodeId = typeof data.node === "string" ? data.node : null;
      if (!nodeId) {
        Object.assign(entry, {
          phase: "collecting",
          label: "工作流执行完成",
          detail: "正在回收生成文件",
          percent: 100,
          nodeId: null,
          updatedAt,
        });
        return;
      }
      const label = entry.nodeLabels.get(nodeId) ?? `节点 ${nodeId}`;
      Object.assign(entry, {
        phase: "running",
        label: `正在执行：${label}`,
        detail: "此节点没有提供步进百分比",
        percent: null,
        nodeId,
        updatedAt,
      });
      return;
    }
    if (message.type === "progress") {
      const value = typeof data.value === "number" ? data.value : 0;
      const max = typeof data.max === "number" && data.max > 0 ? data.max : 0;
      const nodeId = typeof data.node === "string" ? data.node : entry.nodeId;
      const label = nodeId ? (entry.nodeLabels.get(nodeId) ?? `节点 ${nodeId}`) : "当前节点";
      Object.assign(entry, {
        phase: "running",
        label: `正在生成：${label}`,
        detail: max > 0 ? `真实步进 ${Math.min(value, max)} / ${max}` : "执行端正在计算",
        percent: max > 0 ? Math.max(0, Math.min(100, Math.round((value / max) * 100))) : null,
        nodeId,
        updatedAt,
      });
      return;
    }
    if (message.type === "execution_success") {
      Object.assign(entry, {
        phase: "collecting",
        label: "生成完成",
        detail: "正在将结果保存到项目",
        percent: 100,
        nodeId: null,
        updatedAt,
      });
      return;
    }
    if (message.type === "execution_error" || message.type === "execution_interrupted") {
      Object.assign(entry, {
        detail: message.type === "execution_interrupted" ? "执行已停止" : "ComfyUI 执行失败",
        percent: null,
        updatedAt,
      });
    }
  }
}

function formatSubmitError(status: number, rawText: string): string {
  let detail = rawText.slice(0, 500);
  try {
    const parsed = JSON.parse(rawText) as {
      node_errors?: Record<string, { class_type?: string; errors?: Array<{ message?: string; details?: string }> }>;
      error?: { message?: string; details?: string } | string;
    };
    const nodeErrors = parsed?.node_errors;
    if (nodeErrors && typeof nodeErrors === "object" && Object.keys(nodeErrors).length > 0) {
      const parts: string[] = [];
      for (const [nid, ne] of Object.entries(nodeErrors)) {
        const ct = ne?.class_type ? ` (${ne.class_type})` : "";
        const errs = Array.isArray(ne?.errors)
          ? ne.errors.map((e) => [e?.message, e?.details].filter(Boolean).join(": ")).join("; ")
          : "";
        parts.push(`节点 #${nid}${ct}: ${errs || JSON.stringify(ne)}`);
      }
      detail = parts.join(" | ");
    } else if (parsed?.error && typeof parsed.error === "object") {
      detail = [parsed.error.message, parsed.error.details].filter(Boolean).join(": ");
    } else if (typeof parsed?.error === "string") {
      detail = parsed.error;
    }
  } catch {
    // keep raw slice
  }
  return `ComfyUI 提交任务失败 (HTTP ${status}): ${detail}`;
}

export class ComfyClient {
  private readonly progressTracker: ComfyProgressTracker;

  constructor(
    readonly baseUrl: string,
    private readonly options: { liveProgress?: boolean; cancelConfirmationTimeoutMs?: number } = {},
  ) {
    this.progressTracker = new ComfyProgressTracker(baseUrl, options.liveProgress ?? true);
  }

  async uploadInput(
    bytes: Uint8Array,
    filename: string,
    mimeType = "application/octet-stream",
    subfolder?: string,
    signal?: AbortSignal,
  ) {
    const body = new FormData();
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    body.set("image", new Blob([copy.buffer], { type: mimeType }), filename);
    body.set("overwrite", "true");
    if (subfolder) body.set("subfolder", subfolder);
    const reqSignal = signal
      ? AbortSignal.any([signal, AbortSignal.timeout(30_000)])
      : AbortSignal.timeout(30_000);
    const response = await fetch(`${this.baseUrl}/upload/image`, {
      method: "POST",
      body,
      signal: reqSignal,
    });
    if (!response.ok) throw new Error(`上传参考图到 ComfyUI 失败 (HTTP ${response.status})`);
    const result = (await response.json()) as { name?: string; subfolder?: string };
    if (!result.name) throw new Error("ComfyUI /upload/image 未返回文件名");
    return result.subfolder ? `${result.subfolder}/${result.name}` : result.name;
  }

  createClientId() {
    return `yoyo-studio-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  }

  watchProgress(promptId: string, clientId: string) {
    this.progressTracker.watch(promptId, clientId);
  }

  progress(promptId: string) {
    return this.progressTracker.get(promptId);
  }

  forgetProgress(promptId: string) {
    this.progressTracker.forget(promptId);
  }

  closeProgress() {
    this.progressTracker.closeAll();
  }

  async submit(
    prompt: ComfyPrompt,
    clientId = this.createClientId(),
    requestedPromptId?: string,
    signal?: AbortSignal,
  ) {
    this.progressTracker.connect(clientId, prompt);
    const reqSignal = signal
      ? AbortSignal.any([signal, AbortSignal.timeout(30_000)])
      : AbortSignal.timeout(30_000);
    try {
      const response = await fetch(`${this.baseUrl}/prompt`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          prompt,
          client_id: clientId,
          ...(requestedPromptId ? { prompt_id: requestedPromptId } : {}),
        }),
        signal: reqSignal,
      });
      const rawText = await response.text();
      if (!response.ok) {
        throw new Error(formatSubmitError(response.status, rawText));
      }
      const result = JSON.parse(rawText) as {
        prompt_id?: string;
        number?: number;
      };
      if (!result.prompt_id) {
        throw new Error(`ComfyUI 未返回 prompt_id: ${rawText.slice(0, 300)}`);
      }
      if (requestedPromptId && result.prompt_id !== requestedPromptId) {
        throw new Error("ComfyUI did not preserve the requested task identity");
      }
      this.progressTracker.register(result.prompt_id, clientId, result.number);
      return result.prompt_id;
    } catch (error) {
      this.progressTracker.abandon(clientId);
      throw error;
    }
  }

  async queueState(promptId: string) {
    const queueResponse = await fetch(`${this.baseUrl}/queue`, {
      signal: AbortSignal.timeout(15_000),
    });
    if (!queueResponse.ok) throw new Error("取消前检查 ComfyUI 队列失败");
    const queue = (await queueResponse.json()) as {
      queue_running?: unknown[];
      queue_pending?: unknown[];
    };
    if (!Array.isArray(queue.queue_running) || !Array.isArray(queue.queue_pending)) {
      throw new Error("ComfyUI 返回了无效队列结构");
    }
    const containsPrompt = (entries: unknown[] | undefined) =>
      (entries ?? []).some(
        (entry) => Array.isArray(entry) && entry.some((value) => value === promptId),
      );
    return {
      running: containsPrompt(queue.queue_running),
      pending: containsPrompt(queue.queue_pending),
    };
  }

  async cancel(promptId: string): Promise<boolean> {
    const response = await fetch(
      `${this.baseUrl}/api/jobs/${encodeURIComponent(promptId)}/cancel`,
      {
        method: "POST",
        signal: AbortSignal.timeout(15_000),
      },
    );
    if (response.status === 404) {
      const { running, pending } = await this.queueState(promptId);
      if (!running && !pending) return true;
      const actions: Promise<Response>[] = [];
      if (running) {
        actions.push(
          fetch(`${this.baseUrl}/interrupt`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ prompt_id: promptId }),
            signal: AbortSignal.timeout(15_000),
          }),
        );
      }
      if (pending) {
        actions.push(
          fetch(`${this.baseUrl}/queue`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ delete: [promptId] }),
            signal: AbortSignal.timeout(15_000),
          }),
        );
      }
      const results = await Promise.all(actions);
      if (results.some((result) => !result.ok)) {
        throw new Error("ComfyUI 精准取消任务失败");
      }
      return await this.waitUntilStopped(promptId);
    }
    if (!response.ok) throw new Error(`ComfyUI 任务取消失败 (HTTP ${response.status})`);
    const result = (await response.json()) as { cancelled?: boolean };
    if (result.cancelled) return await this.waitUntilStopped(promptId);
    const state = await this.queueState(promptId);
    return !state.running && !state.pending;
  }

  private async waitUntilStopped(promptId: string) {
    const deadline = Date.now() + (this.options.cancelConfirmationTimeoutMs ?? 5_000);
    do {
      const state = await this.queueState(promptId);
      if (!state.running && !state.pending) return true;
      if (Date.now() >= deadline) return false;
      await new Promise((resolve) => setTimeout(resolve, 250));
    } while (Date.now() <= deadline);
    return false;
  }

  async isIdle(signal: AbortSignal = AbortSignal.timeout(3000)) {
    const queueResponse = await fetch(`${this.baseUrl}/queue`, { signal });
    if (!queueResponse.ok) return false;
    const queue = (await queueResponse.json()) as {
      queue_running?: unknown[];
      queue_pending?: unknown[];
    };
    return (
      Array.isArray(queue.queue_running) &&
      Array.isArray(queue.queue_pending) &&
      queue.queue_running.length === 0 &&
      queue.queue_pending.length === 0
    );
  }

  async freeResourcesIfIdle(
    signal: AbortSignal = AbortSignal.timeout(5000),
    canRelease: () => boolean = () => true,
  ) {
    if (!(await this.isIdle(signal)) || !canRelease()) return false;
    await fetch(`${this.baseUrl}/studio/freevideo/release`, {
      method: "POST",
      signal,
    }).catch(() => {});
    const response = await fetch(`${this.baseUrl}/free`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ unload_models: true, free_memory: true }),
      signal,
    });
    return response.ok;
  }

  async objectInfo(signal: AbortSignal = AbortSignal.timeout(15_000)): Promise<ComfyObjectInfo> {
    const response = await fetch(`${this.baseUrl}/object_info`, { signal });
    if (!response.ok) throw new Error(`ComfyUI /object_info 返回 HTTP ${response.status}`);
    const data = (await response.json()) as unknown;
    if (!data || typeof data !== "object" || Array.isArray(data)) {
      throw new Error("ComfyUI /object_info 返回了无效数据");
    }
    return data as ComfyObjectInfo;
  }

  async preflightPrompt(prompt: ComfyPrompt, cachedObjectInfo?: ComfyObjectInfo) {
    const objectInfo = cachedObjectInfo ?? (await this.objectInfo());
    return inspectPromptInputs(prompt, objectInfo).map((issue) =>
      issue.kind === "missing_node"
        ? `节点 #${issue.nodeId}: 缺少节点类 ${issue.detail}`
        : issue.kind === "missing_input"
          ? `节点 #${issue.nodeId}: 缺少必填参数 ${issue.detail}`
          : `节点 #${issue.nodeId}.${issue.field}: 上游来源节点 #${issue.detail} 不存在`,
    );
  }

  async listWorkflows(signal: AbortSignal = AbortSignal.timeout(10_000)): Promise<string[]> {
    const response = await fetch(`${this.baseUrl}/api/userdata?dir=workflows`, { signal });
    if (!response.ok) {
      throw new Error(`读取 ComfyUI 工作流列表失败 (HTTP ${response.status})`);
    }
    const data = (await response.json()) as unknown;
    if (!Array.isArray(data)) return [];
    return data
      .map((item) =>
        typeof item === "string"
          ? item
          : item && typeof item === "object"
            ? String((item as { path?: unknown; name?: unknown }).path ?? (item as { name?: unknown }).name ?? "")
            : "",
      )
      .filter((s) => s.toLowerCase().endsWith(".json"));
  }

  async workflowText(filename: string, signal: AbortSignal = AbortSignal.timeout(15_000)): Promise<string> {
    const clean = filename.trim().replace(/^workflows\//, "").replace(/^\/+/, "");
    const encoded = `workflows%2F${clean.split("/").map(encodeURIComponent).join("%2F")}`;
    const response = await fetch(`${this.baseUrl}/api/userdata/${encoded}`, { signal });
    if (!response.ok) {
      throw new Error(`读取 ComfyUI 远程工作流失败 (HTTP ${response.status})`);
    }
    return await response.text();
  }

  async history(promptId: string, signal?: AbortSignal) {
    const reqSignal = signal
      ? AbortSignal.any([signal, AbortSignal.timeout(10_000)])
      : AbortSignal.timeout(10_000);
    const response = await fetch(`${this.baseUrl}/history/${encodeURIComponent(promptId)}`, {
      signal: reqSignal,
    });
    if (!response.ok) return null;
    const history = (await response.json()) as Record<
      string,
      {
        outputs?: Record<
          string,
          {
            videos?: ComfyOutputFile[];
            images?: ComfyOutputFile[];
            gifs?: ComfyOutputFile[];
          }
        >;
        status?: { status_str?: string; completed?: boolean; messages?: unknown[] };
      }
    >;
    return history[promptId] ?? null;
  }

  async downloadResponse(file: ComfyOutputFile, signal?: AbortSignal) {
    const query = new URLSearchParams({
      filename: file.filename,
      subfolder: file.subfolder || "",
      type: file.type || "output",
    });
    const reqSignal = signal
      ? AbortSignal.any([signal, AbortSignal.timeout(30 * 60_000)])
      : AbortSignal.timeout(30 * 60_000);
    const response = await fetch(`${this.baseUrl}/view?${query}`, {
      signal: reqSignal,
    });
    if (!response.ok) throw new Error(`下载 ComfyUI 输出失败 (HTTP ${response.status})`);
    return response;
  }

  /** Streams large output files directly to disk without buffering the full video in memory. */
  async downloadToFile(file: ComfyOutputFile, destPath: string, signal?: AbortSignal): Promise<void> {
    const response = await this.downloadResponse(file, signal);
    mkdirSync(dirname(destPath), { recursive: true });
    if (!response.body) {
      const buf = Buffer.from(await response.arrayBuffer());
      await Bun.write(destPath, buf);
      return;
    }
    const nodeReadable = Readable.fromWeb(response.body as unknown as import("node:stream/web").ReadableStream);
    await pipeline(nodeReadable, createWriteStream(destPath));
  }
}
