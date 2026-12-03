// [yoyo-local] ComfyUI 本地/远程生图与生视频集成模块（完整版）
// - 保留工作流零配置适配：UI 画布 JSON / API Prompt JSON、子图展开、@标签/启发式自动映射、模型校准、空 LoadImage 裁剪
// - 融合 YoYo 连接与执行层：ComfyClient（WS 实时节点进度、确认式取消、执行前预检、流式下载）+ ComfyConnectionManager（本机/HTTPS/SSH 隧道与自动恢复）

import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, extname, join, resolve } from "node:path";
import {
  ComfyClient,
  type ComfyExecutionProgress,
  type ComfyOutputFile,
} from "./comfy-client";
import {
  ComfyConnectionManager,
  type ComfyConnectionsSnapshot,
  discoverComfyDir,
  LocalComfyProcessManager,
  readExtraModelPaths,
  verifyComfy,
} from "./comfy-connection";
import { DATA_DIR } from "./config";

export type ComfyCapability = "t2i" | "i2i" | "i2v" | "fl2v";

export type ComfyBindingTarget = {
  nodeId: string;
  input: string;
  mode: "placeholder" | "title" | "fallback" | "manual";
  transform?: string;
};

export type ComfySlotBindings = {
  prompt?: ComfyBindingTarget;
  negative?: ComfyBindingTarget;
  seed?: ComfyBindingTarget;
  steps?: ComfyBindingTarget;
  width?: ComfyBindingTarget;
  height?: ComfyBindingTarget;
  ratio?: ComfyBindingTarget;
  duration?: ComfyBindingTarget;
  firstFrame?: ComfyBindingTarget;
  lastFrame?: ComfyBindingTarget;
  refImages?: ComfyBindingTarget[];
};

export type ComfyModelFieldStatus = {
  nodeId: string;
  classType: string;
  input: string;
  currentModel: string;
  exists: boolean;
  options: string[];
};

export type ComfyNodeInputSummary = {
  name: string;
  valueType: "string" | "number" | "boolean" | "link" | "unknown";
  isLink: boolean;
  linkedFrom: string | null;
  valuePreview: string;
};

export type ComfyNodeSummary = {
  nodeId: string;
  classType: string;
  displayName: string;
  title: string | null;
  bgcolor: string | null;
  inputs: ComfyNodeInputSummary[];
  outputs: string[];
  downstream: string[];
};

export type ComfyWorkflowProfile = {
  id: string;
  name: string;
  capability: ComfyCapability;
  source: "custom" | "builtin";
  status: "ready" | "not_ready";
  issues: string[];
  missingNodes: string[];
  modelFields: ComfyModelFieldStatus[];
  bindings: ComfySlotBindings;
  modelOverrides: Record<string, string>;
  nodes: ComfyNodeSummary[];
  rawWorkflow: Record<string, any>;
  apiPrompt: Record<string, any>;
  updatedAt: number;
  lastDurationMs?: number | null;
};

export type ComfyMediaConfig = {
  defaultImageEngine: "muse" | "comfyui";
  defaultVideoEngine: "muse" | "comfyui";
  comfyuiUrl: string;
  comfyuiDir: string;
  comfyuiAutoLaunch: boolean;
  comfyuiActiveWorkflows: Record<string, string>;
};

export type ComfyStatus = {
  state: "loading" | "ready" | "not_ready";
  running: boolean;
  managedByUs: boolean;
  url: string;
  comfyDir: string;
  detectedDir: string | null;
  vramTotalMb: number | null;
  vramFreeMb: number | null;
  objectInfoLoaded: boolean;
  freevideoActive: boolean;
  nodeCount: number;
  extraModelPaths: string[];
  message: string;
  connection?: ComfyConnectionsSnapshot;
};

const STUDIO_CFG_DIR = process.env.YOYO_STUDIO_CONFIG_DIR?.trim() || DATA_DIR;
const MEDIA_CONFIG_PATH = resolve(STUDIO_CFG_DIR, "media-config.json");
const WORKFLOWS_DIR = resolve(STUDIO_CFG_DIR, "comfyui_workflows");

const DEFAULT_CFG: ComfyMediaConfig = {
  defaultImageEngine: "muse",
  defaultVideoEngine: "muse",
  comfyuiUrl: "http://127.0.0.1:8188",
  comfyuiDir: "",
  comfyuiAutoLaunch: true,
  comfyuiActiveWorkflows: {},
};

export type ComfyJobState = {
  taskId: string;
  status: "queued" | "running" | "succeeded" | "failed" | "cancelled";
  filePath?: string;
  error?: string;
  progress?: ComfyExecutionProgress | null;
};

type ComfyJobInternal = ComfyJobState & {
  controller: AbortController;
  client?: ComfyClient;
  promptId?: string;
  updatedAt: number;
};

const jobRecords = new Map<string, ComfyJobInternal>();
const activeControllers = new Map<string, AbortController>();
const localProcess = new LocalComfyProcessManager();
let gpuQueueTail: Promise<unknown> = Promise.resolve();

function isAnyTaskRunning(): boolean {
  for (const job of jobRecords.values()) {
    if (job.status === "queued" || job.status === "running") return true;
  }
  return activeControllers.size > 0;
}

const connections = new ComfyConnectionManager(
  STUDIO_CFG_DIR,
  () => normalizeUrl(loadComfyMediaConfig().comfyuiUrl),
  isAnyTaskRunning,
);
connections.startRecoveryLoop();

function pruneOldJobs() {
  if (jobRecords.size <= 200) return;
  const completed = [...jobRecords.values()]
    .filter((j) => j.status === "succeeded" || j.status === "failed" || j.status === "cancelled")
    .sort((a, b) => a.updatedAt - b.updatedAt);
  for (const old of completed.slice(0, jobRecords.size - 200)) {
    jobRecords.delete(old.taskId);
  }
}

export function registerComfyTask(
  run: (ctx: { signal: AbortSignal; taskId: string }) => Promise<{ filePath?: string } | void>,
  explicitTaskId?: string,
): string {
  const taskId = explicitTaskId?.trim() || `cf-${randomUUID().slice(0, 12)}`;
  const ac = new AbortController();
  const rec: ComfyJobInternal = {
    taskId,
    status: "queued",
    progress: null,
    controller: ac,
    updatedAt: Date.now(),
  };
  jobRecords.set(taskId, rec);
  activeControllers.set(taskId, ac);
  pruneOldJobs();

  void run({ signal: ac.signal, taskId })
    .then((res) => {
      if (rec.status === "cancelled" || ac.signal.aborted) return;
      rec.status = "succeeded";
      if (res && typeof res.filePath === "string") rec.filePath = res.filePath;
      rec.progress = null;
      rec.updatedAt = Date.now();
    })
    .catch((err) => {
      if (rec.status === "cancelled" || ac.signal.aborted) {
        rec.status = "cancelled";
        rec.error = rec.error || "用户已取消";
      } else {
        rec.status = "failed";
        rec.error = err instanceof Error ? err.message : String(err);
      }
      rec.updatedAt = Date.now();
    })
    .finally(() => {
      activeControllers.delete(taskId);
    });
  return taskId;
}

export function getComfyJobStatus(taskId: string): ComfyJobState | null {
  const rec = jobRecords.get(taskId);
  if (!rec) return null;
  const liveProgress = rec.promptId && rec.client ? rec.client.progress(rec.promptId) : rec.progress;
  return {
    taskId: rec.taskId,
    status: rec.status,
    filePath: rec.filePath,
    error: rec.error,
    progress: liveProgress ?? null,
  };
}

export function cancelComfyTask(taskId: string): boolean {
  const rec = jobRecords.get(taskId);
  const ac = activeControllers.get(taskId) ?? rec?.controller;
  if (!rec && !ac) return false;
  if (rec) {
    if (rec.status === "succeeded" || rec.status === "failed" || rec.status === "cancelled") {
      return false;
    }
    rec.status = "cancelled";
    rec.error = "用户已取消";
    rec.updatedAt = Date.now();
  }
  ac?.abort();
  activeControllers.delete(taskId);
  if (rec?.promptId && rec.client) {
    const pid = rec.promptId;
    const cli = rec.client;
    void cli.cancel(pid).catch(() => {});
  }
  return true;
}

export async function shutdownComfyui(): Promise<void> {
  for (const taskId of [...activeControllers.keys()]) {
    cancelComfyTask(taskId);
  }
  await connections.close();
  await localProcess.stop();
}

function normalizeUrl(url?: string): string {
  return (url || DEFAULT_CFG.comfyuiUrl).trim().replace(/\/+$/, "") || DEFAULT_CFG.comfyuiUrl;
}

export function loadComfyMediaConfig(): ComfyMediaConfig {
  try {
    if (existsSync(MEDIA_CONFIG_PATH)) {
      const raw = JSON.parse(readFileSync(MEDIA_CONFIG_PATH, "utf8")) as Partial<ComfyMediaConfig>;
      return {
        defaultImageEngine:
          raw.defaultImageEngine === "comfyui" ? "comfyui" : DEFAULT_CFG.defaultImageEngine,
        defaultVideoEngine: raw.defaultVideoEngine ?? DEFAULT_CFG.defaultVideoEngine,
        comfyuiUrl: normalizeUrl(raw.comfyuiUrl),
        comfyuiDir: raw.comfyuiDir ?? "",
        comfyuiAutoLaunch: raw.comfyuiAutoLaunch ?? true,
        comfyuiActiveWorkflows: raw.comfyuiActiveWorkflows ?? {},
      };
    }
  } catch {
    // fallback default
  }
  return { ...DEFAULT_CFG };
}

export function saveComfyMediaConfig(patch: Partial<ComfyMediaConfig>): ComfyMediaConfig {
  const prev = loadComfyMediaConfig();
  let fullPrev: Record<string, any> = {};
  try {
    if (existsSync(MEDIA_CONFIG_PATH)) {
      fullPrev = JSON.parse(readFileSync(MEDIA_CONFIG_PATH, "utf8")) as Record<string, any>;
    }
  } catch {
    fullPrev = {};
  }
  const next: ComfyMediaConfig = {
    ...prev,
    ...patch,
    comfyuiUrl: normalizeUrl(patch.comfyuiUrl ?? prev.comfyuiUrl),
    comfyuiActiveWorkflows: {
      ...prev.comfyuiActiveWorkflows,
      ...(patch.comfyuiActiveWorkflows ?? {}),
    },
  };
  mkdirSync(STUDIO_CFG_DIR, { recursive: true });
  const tmp = `${MEDIA_CONFIG_PATH}.${randomUUID()}.tmp`;
  writeFileSync(
    tmp,
    JSON.stringify({ ...fullPrev, ...next }, null, 2),
    "utf8",
  );
  renameSync(tmp, MEDIA_CONFIG_PATH);
  if (patch.comfyuiUrl !== undefined) {
    connections.syncLocalUrl(next.comfyuiUrl);
  }
  return next;
}

// ---------- ComfyUI Discovery / Launch / Stats ----------

async function fetchJsonWithTimeout(url: string, timeoutMs = 4000): Promise<any | null> {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const resp = await fetch(url, { signal: ac.signal });
    if (!resp.ok) return null;
    return await resp.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchObjectInfo(baseUrl: string): Promise<Record<string, any> | undefined> {
  const data = await fetchJsonWithTimeout(`${baseUrl}/object_info`, 8000);
  return data && typeof data === "object" && !Array.isArray(data) ? data : undefined;
}

async function resolveActiveBaseUrl(): Promise<string> {
  const ep = connections.effectiveEndpoint();
  if (ep) return ep;
  const active = connections.activeProfile();
  if (active.target.kind === "ssh") {
    return await connections.ensureActiveEndpoint();
  }
  return normalizeUrl(loadComfyMediaConfig().comfyuiUrl);
}

export async function getComfyStatus(): Promise<ComfyStatus> {
  const cfg = loadComfyMediaConfig();
  const activeProfile = connections.activeProfile();
  const endpoint = connections.effectiveEndpoint();
  const displayUrl =
    endpoint ??
    (activeProfile.target.kind === "ssh"
      ? `ssh://${activeProfile.target.host}:${activeProfile.target.port}`
      : activeProfile.target.url);
  const detectedDir = discoverComfyDir(cfg.comfyuiDir) ?? null;
  const extraModelPaths = readExtraModelPaths(detectedDir || cfg.comfyuiDir);

  if (!endpoint) {
    const connSnap = connections.snapshot();
    return {
      state: "not_ready",
      running: false,
      managedByUs: localProcess.isManagedRunning,
      url: displayUrl,
      comfyDir: cfg.comfyuiDir,
      detectedDir,
      vramTotalMb: null,
      vramFreeMb: null,
      objectInfoLoaded: false,
      freevideoActive: false,
      nodeCount: 0,
      extraModelPaths,
      message: connSnap.error || "SSH 隧道尚未连接（可点击连接或等待自动恢复）",
      connection: connSnap,
    };
  }

  let stats: { vramTotalMb?: number; vramFreeMb?: number } | null = null;
  try {
    stats = await verifyComfy(endpoint, AbortSignal.timeout(2500));
    connections.markConnected(activeProfile.id);
  } catch (err) {
    connections.markDisconnected(activeProfile.id, err instanceof Error ? err.message : undefined);
    stats = null;
  }

  if (!stats) {
    return {
      state: "not_ready",
      running: false,
      managedByUs: localProcess.isManagedRunning,
      url: displayUrl,
      comfyDir: cfg.comfyuiDir,
      detectedDir,
      vramTotalMb: null,
      vramFreeMb: null,
      objectInfoLoaded: false,
      freevideoActive: false,
      nodeCount: 0,
      extraModelPaths,
      message:
        activeProfile.target.kind === "url" && connections.isLocalLoopbackActive()
          ? cfg.comfyuiAutoLaunch
            ? "本地 ComfyUI 未启动（生成时可自动拉起）"
            : "本地 ComfyUI 未启动（需手动启动）"
          : `无法连接 ComfyUI (${displayUrl})`,
      connection: connections.snapshot(),
    };
  }

  const objectInfo = await fetchObjectInfo(endpoint);
  const nodeCount = objectInfo ? Object.keys(objectInfo).length : 0;
  const freevideoActive = Boolean(await fetchJsonWithTimeout(`${endpoint}/studio/freevideo/status`, 1500));
  return {
    state: "ready",
    running: true,
    managedByUs: localProcess.isManagedRunning,
    url: endpoint,
    comfyDir: cfg.comfyuiDir,
    detectedDir,
    vramTotalMb: stats.vramTotalMb ?? null,
    vramFreeMb: stats.vramFreeMb ?? null,
    objectInfoLoaded: nodeCount > 0,
    freevideoActive,
    nodeCount,
    extraModelPaths,
    message: freevideoActive ? "ComfyUI 已连接（FreeVideo 底座已激活）" : "ComfyUI 已连接",
    connection: connections.snapshot(),
  };
}

export async function ensureComfyRunning(): Promise<ComfyStatus> {
  const active = connections.activeProfile();
  if (active.target.kind === "ssh") {
    await connections.ensureActiveEndpoint();
    return getComfyStatus();
  }
  const st = await getComfyStatus();
  if (st.running) return st;
  if (!connections.isLocalLoopbackActive()) {
    throw new Error(`远程 ComfyUI (${st.url}) 当前不可达，请检查服务或使用 SSH 隧道`);
  }

  const cfg = loadComfyMediaConfig();
  await localProcess.start(cfg.comfyuiDir, st.url);
  return getComfyStatus();
}

export async function isComfyReady(): Promise<boolean> {
  const workflows = listComfyWorkflows();
  if (workflows.length === 0) return false;
  const cfg = loadComfyMediaConfig();
  const st = await getComfyStatus();
  return (
    st.running ||
    (connections.isLocalLoopbackActive() &&
      cfg.comfyuiAutoLaunch &&
      Boolean(st.detectedDir || st.comfyDir))
  );
}

// ---------- UI Workflow -> API Prompt Normalization ----------

export function isApiPrompt(val: unknown): boolean {
  if (!val || typeof val !== "object" || Array.isArray(val)) return false;
  const obj = val as Record<string, any>;
  if (Array.isArray(obj.nodes)) return false;
  return Object.values(obj).some(
    (v) => v && typeof v === "object" && typeof v.class_type === "string" && v.inputs && typeof v.inputs === "object",
  );
}

export function extractComboOptions(spec: any): string[] {
  if (!Array.isArray(spec)) return [];
  if (Array.isArray(spec[0])) return spec[0].map(String);
  if (spec[1] && typeof spec[1] === "object" && Array.isArray(spec[1].options)) {
    return spec[1].options.map(String);
  }
  return [];
}

export function matchRatioOption(ratio: string, spec: any): string {
  const opts = extractComboOptions(spec);
  return (
    opts.find((opt) => opt === ratio) ??
    opts.find((opt) => opt.startsWith(`${ratio} `)) ??
    opts.find((opt) => opt.includes(ratio)) ??
    ratio
  );
}

function schemaWidgetNames(nodeSchema: any): string[] {
  const names: string[] = [];
  const inputObj = nodeSchema?.input;
  if (!inputObj || typeof inputObj !== "object") return names;
  for (const section of ["required", "optional"] as const) {
    const fields = inputObj[section];
    if (!fields || typeof fields !== "object") continue;
    const order: string[] = Array.isArray(nodeSchema?.input_order?.[section])
      ? nodeSchema.input_order[section]
      : Object.keys(fields);
    for (const fieldName of order) {
      const spec = fields[fieldName];
      const first = Array.isArray(spec) ? spec[0] : undefined;
      const isWidget =
        Array.isArray(first) ||
        (typeof first === "string" && ["INT", "FLOAT", "STRING", "BOOLEAN", "COMBO"].includes(first));
      if (isWidget) names.push(fieldName);
    }
  }
  return names;
}

function valToIdStr(v: unknown): string | null {
  if (typeof v === "number" && Number.isFinite(v)) return String(v);
  if (typeof v === "string" && v.trim()) return v;
  return null;
}

function parseUiLink(
  link: any,
): { lid: number; oid: string; oslot: number; tid: string; tslot: number } | null {
  if (Array.isArray(link) && link.length >= 5) {
    const lid = Number(link[0]);
    const oid = valToIdStr(link[1]);
    const oslot = Number(link[2]);
    const tid = valToIdStr(link[3]);
    const tslot = Number(link[4]);
    if (
      Number.isFinite(lid) &&
      oid !== null &&
      Number.isFinite(oslot) &&
      tid !== null &&
      Number.isFinite(tslot)
    ) {
      return { lid, oid, oslot, tid, tslot };
    }
  } else if (link && typeof link === "object") {
    const lid = Number(link.id);
    const oid = valToIdStr(link.origin_id);
    const oslot = Number(link.origin_slot);
    const tid = valToIdStr(link.target_id);
    const tslot = Number(link.target_slot);
    if (
      Number.isFinite(lid) &&
      oid !== null &&
      Number.isFinite(oslot) &&
      tid !== null &&
      Number.isFinite(tslot)
    ) {
      return { lid, oid, oslot, tid, tslot };
    }
  }
  return null;
}

function isControlAfterGenerate(v: unknown): boolean {
  return v === "fixed" || v === "increment" || v === "decrement" || v === "randomize";
}

type LinkSrc =
  | { kind: "out"; id: string; slot: number }
  | { kind: "const"; value: any; group: string };

function resolveRemappedOutput(
  oid: string,
  oslot: number,
  outputRemap: Map<string, { id: string; slot: number }>,
): { id: string; slot: number } {
  let curId = oid;
  let curSlot = oslot;
  for (let i = 0; i < 16; i++) {
    const next = outputRemap.get(`${curId}:${curSlot}`);
    if (!next) break;
    curId = next.id;
    curSlot = next.slot;
  }
  return { id: curId, slot: curSlot };
}

function expandUiGraph(params: {
  nodes: any[];
  links: any[];
  subgraphMap: Map<string, any>;
  objectInfo?: Record<string, any>;
  idPrefix: string;
  inputNodeId?: string;
  outerInputs: Map<number, LinkSrc>;
  proxyOverrides: Map<string, any>;
  prompt: Record<string, any>;
  outputRemap: Map<string, { id: string; slot: number }>;
  omittedNodes: Set<string>;
  widgetFallbacks: Map<string, Record<string, any>>;
  depth: number;
}): void {
  const {
    nodes,
    links,
    subgraphMap,
    objectInfo,
    idPrefix,
    inputNodeId,
    outerInputs,
    proxyOverrides,
    prompt,
    outputRemap,
    omittedNodes,
    widgetFallbacks,
    depth,
  } = params;

  if (depth > 8) {
    throw new Error("子图嵌套层数过深（超过 8 层）");
  }

  const linkMap = new Map<number, LinkSrc>();
  for (const link of links) {
    const parsed = parseUiLink(link);
    if (!parsed) continue;
    if (inputNodeId && parsed.oid === inputNodeId) {
      const outer = outerInputs.get(parsed.oslot);
      if (outer) linkMap.set(parsed.lid, outer);
    } else {
      linkMap.set(parsed.lid, { kind: "out", id: `${idPrefix}${parsed.oid}`, slot: parsed.oslot });
    }
  }

  for (const node of nodes) {
    const classType = typeof node?.type === "string" ? node.type : "";
    if (!classType || ["Note", "MarkdownNote", "PrimitiveNode"].includes(classType)) {
      continue;
    }
    const rawId = valToIdStr(node.id);
    if (!rawId) throw new Error("画布节点缺少 id");
    const fullNodeId = `${idPrefix}${rawId}`;
    const nodeInputs: any[] = Array.isArray(node.inputs) ? node.inputs : [];
    const widgets: any[] = Array.isArray(node.widgets_values) ? node.widgets_values : [];
    const mode = typeof node.mode === "number" ? node.mode : 0;

    if (mode === 4 || classType === "Reroute") {
      omittedNodes.add(fullNodeId);
      // Bypassed or Reroute: passthrough first input of matching type (or first linked input)
      const outs: any[] = Array.isArray(node.outputs) ? node.outputs : [];
      outs.forEach((out, oslot) => {
        const ty = out?.type;
        const matched =
          nodeInputs.find((i) => i?.type === ty && typeof i?.link === "number") ??
          (classType === "Reroute" ? nodeInputs.find((i) => typeof i?.link === "number") : undefined);
        const src = matched ? linkMap.get(matched.link) : undefined;
        if (src?.kind === "out") {
          outputRemap.set(`${fullNodeId}:${oslot}`, { id: src.id, slot: src.slot });
        }
      });
      continue;
    }
    if (mode === 2) {
      omittedNodes.add(fullNodeId);
      continue; // muted
    }

    const sg = subgraphMap.get(classType);
    if (sg) {
      const sgOuter = new Map<number, LinkSrc>();
      const sgNamed =
        node?.widgets_values_named && typeof node.widgets_values_named === "object" && !Array.isArray(node.widgets_values_named)
          ? (node.widgets_values_named as Record<string, any>)
          : node?.widgets_values && typeof node.widgets_values === "object" && !Array.isArray(node.widgets_values)
            ? (node.widgets_values as Record<string, any>)
            : null;
      let wIdx = 0;
      nodeInputs.forEach((inp, slotIdx) => {
        const hasWidget = Boolean(inp?.widget);
        const wName = typeof inp?.widget?.name === "string" ? inp.widget.name : typeof inp?.name === "string" ? inp.name : "";
        let widgetVal: any;
        if (hasWidget) {
          if (sgNamed && wName && wName in sgNamed) {
            widgetVal = sgNamed[wName];
          } else {
            widgetVal = widgets[wIdx++];
            if (isControlAfterGenerate(widgets[wIdx])) {
              wIdx++;
            }
          }
        }
        if (typeof inp?.link === "number" && linkMap.has(inp.link)) {
          sgOuter.set(slotIdx, linkMap.get(inp.link)!);
        } else if (widgetVal !== undefined) {
          sgOuter.set(slotIdx, { kind: "const", value: widgetVal, group: `${fullNodeId}:${inp?.name || slotIdx}` });
        }
      });

      const sgOverrides = new Map<string, any>();
      const proxyWidgets: any[] = Array.isArray(node?.properties?.proxyWidgets) ? node.properties.proxyWidgets : [];
      let pwIdx = wIdx < widgets.length ? wIdx : 0;
      for (const pw of proxyWidgets) {
        if (!Array.isArray(pw) || pw.length < 2 || pwIdx >= widgets.length) continue;
        const innerId = valToIdStr(pw[0]);
        const innerField = typeof pw[1] === "string" ? pw[1] : "";
        const val = widgets[pwIdx++];
        if (isControlAfterGenerate(widgets[pwIdx])) {
          pwIdx++;
        }
        if (innerId && innerField && val !== undefined) {
          sgOverrides.set(`${innerId}::${innerField}`, val);
        }
      }

      const sgPrefix = `${fullNodeId}:`;
      const sgInNodeId = valToIdStr(sg.inputNode?.id) ?? "-10";
      const sgOutNodeId = valToIdStr(sg.outputNode?.id) ?? "-20";
      const sgLinks: any[] = Array.isArray(sg.links) ? sg.links : [];

      omittedNodes.add(fullNodeId);
      expandUiGraph({
        nodes: Array.isArray(sg.nodes) ? sg.nodes : [],
        links: sgLinks,
        subgraphMap,
        objectInfo,
        idPrefix: sgPrefix,
        inputNodeId: sgInNodeId,
        outerInputs: sgOuter,
        proxyOverrides: sgOverrides,
        prompt,
        outputRemap,
        omittedNodes,
        widgetFallbacks,
        depth: depth + 1,
      });

      for (const l of sgLinks) {
        const p = parseUiLink(l);
        if (!p || p.tid !== sgOutNodeId) continue;
        if (p.oid === sgInNodeId) {
          const outer = sgOuter.get(p.oslot);
          if (outer?.kind === "out") {
            outputRemap.set(`${fullNodeId}:${p.tslot}`, { id: outer.id, slot: outer.slot });
          }
        } else {
          outputRemap.set(`${fullNodeId}:${p.tslot}`, { id: `${sgPrefix}${p.oid}`, slot: p.oslot });
        }
      }
      continue;
    }

    // Normal node
    const schema = objectInfo?.[classType];
    const schemaWidgets = schemaWidgetNames(schema);
    const explicitWidgetNames: string[] = [];
    for (const inp of nodeInputs) {
      if (!inp?.widget) continue;
      const wn = typeof inp.widget?.name === "string" ? inp.widget.name : typeof inp?.name === "string" ? inp.name : "";
      if (wn) explicitWidgetNames.push(wn);
    }

    const orderedWidgetNames = explicitWidgetNames.length > 0 ? [...explicitWidgetNames] : [...schemaWidgets];
    for (const sw of schemaWidgets) {
      if (!orderedWidgetNames.includes(sw)) orderedWidgetNames.push(sw);
    }

    const widgetsNamed =
      node?.widgets_values_named && typeof node.widgets_values_named === "object" && !Array.isArray(node.widgets_values_named)
        ? (node.widgets_values_named as Record<string, any>)
        : node?.widgets_values && typeof node.widgets_values === "object" && !Array.isArray(node.widgets_values)
          ? (node.widgets_values as Record<string, any>)
          : null;

    const inputs: Record<string, any> = {};

    if (widgetsNamed) {
      const namesToRead =
        orderedWidgetNames.length > 0
          ? orderedWidgetNames
          : Object.keys(widgetsNamed).filter((k) => k !== "control_after_generate");
      for (const wName of namesToRead) {
        const overrideKey = `${rawId}::${wName}`;
        if (proxyOverrides.has(overrideKey)) {
          inputs[wName] = proxyOverrides.get(overrideKey);
        } else if (wName in widgetsNamed) {
          inputs[wName] = widgetsNamed[wName];
        }
      }
    } else {
      let wIdx = 0;
      for (const wName of orderedWidgetNames) {
        if (wIdx >= widgets.length) break;
        const val = widgets[wIdx++];
        if (isControlAfterGenerate(widgets[wIdx])) {
          wIdx++;
        }
        const overrideKey = `${rawId}::${wName}`;
        inputs[wName] = proxyOverrides.has(overrideKey) ? proxyOverrides.get(overrideKey) : val;
      }
    }

    widgetFallbacks.set(fullNodeId, { ...inputs });

    const studioLinks: Record<string, string> = {};
    for (const inp of nodeInputs) {
      const name = typeof inp?.name === "string" ? inp.name : "";
      if (!name) continue;
      if (typeof inp?.link === "number" && linkMap.has(inp.link)) {
        const src = linkMap.get(inp.link)!;
        if (src.kind === "out") {
          const resolved = resolveRemappedOutput(src.id, src.slot, outputRemap);
          inputs[name] = [resolved.id, resolved.slot];
        } else {
          inputs[name] = src.value;
          studioLinks[name] = src.group;
        }
      }
    }

    const entry: Record<string, any> = {
      class_type: classType,
      inputs,
    };
    const meta: Record<string, any> = {};
    if (typeof node.title === "string" && node.title.trim()) {
      meta.title = node.title.trim();
    }
    if (Object.keys(studioLinks).length > 0) {
      meta.studio_links = studioLinks;
    }
    if (Object.keys(meta).length > 0) {
      entry._meta = meta;
    }
    prompt[fullNodeId] = entry;
  }
}

export function convertUiWorkflowToPrompt(
  raw: Record<string, any>,
  objectInfo?: Record<string, any>,
): Record<string, any> {
  if (isApiPrompt(raw)) return raw;
  const nodes = Array.isArray(raw.nodes) ? raw.nodes : null;
  if (!nodes) {
    throw new Error("无法识别的工作流 JSON：既不是 API Prompt 格式，也不是 ComfyUI 画布格式");
  }
  const links = Array.isArray(raw.links) ? raw.links : [];
  const subgraphMap = new Map<string, any>();
  const subgraphs = Array.isArray(raw?.definitions?.subgraphs) ? raw.definitions.subgraphs : [];
  for (const sg of subgraphs) {
    if (typeof sg?.id === "string") subgraphMap.set(sg.id, sg);
  }
  const prompt: Record<string, any> = {};
  const outputRemap = new Map<string, { id: string; slot: number }>();
  const omittedNodes = new Set<string>();
  const widgetFallbacks = new Map<string, Record<string, any>>();
  expandUiGraph({
    nodes,
    links,
    subgraphMap,
    objectInfo,
    idPrefix: "",
    outerInputs: new Map(),
    proxyOverrides: new Map(),
    prompt,
    outputRemap,
    omittedNodes,
    widgetFallbacks,
    depth: 0,
  });

  if (outputRemap.size > 0 || omittedNodes.size > 0) {
    for (const [nid, nodeVal] of Object.entries(prompt)) {
      const inputs = nodeVal?.inputs;
      if (!inputs || typeof inputs !== "object") continue;
      const wf = widgetFallbacks.get(nid);
      for (const [k, val] of Object.entries(inputs)) {
        if (Array.isArray(val) && val.length === 2) {
          const oid = valToIdStr(val[0]);
          const oslot = Number(val[1]);
          if (oid !== null && Number.isFinite(oslot)) {
            const resolved = resolveRemappedOutput(oid, oslot, outputRemap);
            if (omittedNodes.has(resolved.id)) {
              if (wf && k in wf) {
                inputs[k] = wf[k];
              } else {
                delete inputs[k];
              }
            } else {
              inputs[k] = [resolved.id, resolved.slot];
            }
          }
        }
      }
    }
  }

  return prompt;
}

// ---------- @ Tag, Placeholder & Heuristic Auto-Scanner ----------

function normalizeSlotAlias(tag: string): string | null {
  switch (tag.toLowerCase()) {
    case "prompt":
    case "positive":
    case "pos":
      return "prompt";
    case "negative":
    case "neg":
    case "negative_prompt":
      return "negative";
    case "seed":
    case "noise_seed":
      return "seed";
    case "steps":
      return "steps";
    case "width":
    case "w":
      return "width";
    case "height":
    case "h":
      return "height";
    case "ratio":
    case "aspect_ratio":
    case "aspect":
      return "ratio";
    case "duration":
    case "length":
    case "frames":
    case "num_frames":
      return "duration";
    case "first_frame":
    case "first":
    case "start_image":
    case "image":
      return "first_frame";
    case "last_frame":
    case "last":
    case "end_image":
      return "last_frame";
    case "ref":
    case "ref_1":
    case "ref_image":
    case "reference":
    case "reference_image":
      return "ref_image";
    default:
      return null;
  }
}

function candidateInputNamesForSlot(slot: string): string[] {
  switch (slot) {
    case "prompt":
      return ["text", "prompt", "positive", "positive_prompt", "value", "string"];
    case "negative":
      return ["text", "negative", "negative_prompt", "value", "string"];
    case "seed":
      return ["seed", "noise_seed", "value", "int"];
    case "steps":
      return ["steps", "value", "int"];
    case "width":
      return ["width", "image_width", "value", "int"];
    case "height":
      return ["height", "image_height", "value", "int"];
    case "ratio":
      return ["aspect_ratio", "ratio", "aspect", "size"];
    case "duration":
      return ["length", "num_frames", "frames", "duration", "seconds", "value"];
    case "first_frame":
    case "last_frame":
    case "ref_image":
      return ["image", "start_image", "end_image", "first_image", "last_image", "video"];
    default:
      return [];
  }
}

function parseAtTags(title: string): Array<{ tag: string; explicitField?: string }> {
  const tags: Array<{ tag: string; explicitField?: string }> = [];
  for (const token of title.split(/\s+/)) {
    if (!token.startsWith("@")) continue;
    const clean = token.slice(1).replace(/^[^a-zA-Z0-9_=.]+|[^a-zA-Z0-9_=.]+$/g, "");
    if (!clean) continue;
    const eqIdx = clean.indexOf("=");
    if (eqIdx > 0 && eqIdx < clean.length - 1) {
      tags.push({ tag: clean.slice(0, eqIdx), explicitField: clean.slice(eqIdx + 1) });
    } else {
      tags.push({ tag: clean });
    }
  }
  return tags;
}

function assignSlot(bindings: ComfySlotBindings, slot: string, target: ComfyBindingTarget): void {
  if (slot === "prompt" && !bindings.prompt) bindings.prompt = target;
  else if (slot === "negative" && !bindings.negative) bindings.negative = target;
  else if (slot === "seed" && !bindings.seed) bindings.seed = target;
  else if (slot === "steps" && !bindings.steps) bindings.steps = target;
  else if (slot === "width" && !bindings.width) bindings.width = target;
  else if (slot === "height" && !bindings.height) bindings.height = target;
  else if (slot === "ratio" && !bindings.ratio) bindings.ratio = target;
  else if (slot === "duration" && !bindings.duration) bindings.duration = target;
  else if (slot === "first_frame" && !bindings.firstFrame) bindings.firstFrame = target;
  else if (slot === "last_frame" && !bindings.lastFrame) bindings.lastFrame = target;
  else if (slot === "ref_image") {
    bindings.refImages = bindings.refImages ?? [];
    if (!bindings.refImages.some((t) => t.nodeId === target.nodeId && t.input === target.input)) {
      bindings.refImages.push(target);
    }
  }
}

function tracePromptSource(nodes: Record<string, any>, startId: string): { nodeId: string; input: string } | null {
  const queue = [startId];
  const seen = new Set<string>();
  while (queue.length > 0 && seen.size <= 64) {
    const id = queue.shift()!;
    if (seen.has(id)) continue;
    seen.add(id);
    const n = nodes[id];
    if (!n || typeof n !== "object") continue;
    const title = String(n._meta?.title || "").toLowerCase();
    if (["system", "task", "negative"].some((k) => title.includes(k))) continue;
    const inputs = n.inputs;
    if (!inputs || typeof inputs !== "object") continue;
    const key = ["text", "prompt", "positive_prompt", "positive", "value", "string"].find(
      (k) => typeof inputs[k] === "string",
    );
    if (key) return { nodeId: id, input: key };
    for (const v of Object.values(inputs)) {
      if (Array.isArray(v) && v.length > 0) {
        const src = valToIdStr(v[0]);
        if (src) queue.push(src);
      }
    }
  }
  return null;
}

export function scanWorkflowBindings(apiPrompt: Record<string, any>, capability: ComfyCapability): ComfySlotBindings {
  const bindings: ComfySlotBindings = { refImages: [] };
  const entries = Object.entries(apiPrompt);

  // L1: {{placeholder}}
  for (const [nodeId, node] of entries) {
    const inputs = node?.inputs;
    if (!inputs || typeof inputs !== "object") continue;
    for (const [inputName, val] of Object.entries(inputs)) {
      if (typeof val !== "string") continue;
      for (const [ph, slot] of [
        ["{{prompt}}", "prompt"],
        ["{{negative}}", "negative"],
        ["{{seed}}", "seed"],
      ] as const) {
        if (val.includes(ph)) {
          assignSlot(bindings, slot, { nodeId, input: inputName, mode: "placeholder" });
        }
      }
    }
  }

  // L2: @tag or @tag=field in _meta.title
  for (const [nodeId, node] of entries) {
    const title = String(node?._meta?.title || "");
    const inputs = node?.inputs;
    if (!title || !inputs || typeof inputs !== "object") continue;
    for (const { tag, explicitField } of parseAtTags(title)) {
      const slot = normalizeSlotAlias(tag);
      if (!slot) continue;
      let resolvedInput: string | undefined;
      if (explicitField && explicitField in inputs) {
        resolvedInput = explicitField;
      } else {
        resolvedInput = candidateInputNamesForSlot(slot).find(
          (cand) => cand in inputs && !Array.isArray(inputs[cand]),
        );
        if (!resolvedInput) {
          const scalars = Object.entries(inputs)
            .filter(([, v]) => !Array.isArray(v))
            .map(([k]) => k);
          if (scalars.length === 1) resolvedInput = scalars[0];
        }
      }
      if (resolvedInput) {
        const transform =
          slot === "duration" && ["length", "num_frames", "frames"].includes(resolvedInput)
            ? "seconds_to_frames_plus_one"
            : undefined;
        assignSlot(bindings, slot, { nodeId, input: resolvedInput, mode: "title", transform });
      }
    }
  }

  // L3: High-confidence fallback for unlabelled workflows
  const loadImages = entries
    .filter(([, n]) => String(n?.class_type || "").toLowerCase() === "loadimage" && "image" in (n?.inputs || {}))
    .map(([id]) => id);
  if (!bindings.firstFrame && loadImages.length === 1 && loadImages[0] && ["i2i", "i2v", "fl2v"].includes(capability)) {
    bindings.firstFrame = { nodeId: loadImages[0], input: "image", mode: "fallback" };
  }
  if ((bindings.refImages?.length ?? 0) === 0 && loadImages.length >= 2 && ["i2i", "i2v", "fl2v"].includes(capability)) {
    bindings.refImages = resolveRefImageSlots(apiPrompt, bindings, capability);
  }

  const samplers = entries.filter(([, n]) => n?.class_type === "KSampler" || n?.class_type === "KSamplerAdvanced");
  const firstSampler = samplers[0];
  if (samplers.length === 1 && firstSampler) {
    const [sid, snode] = firstSampler;
    const sinp = snode?.inputs || {};
    if (!bindings.seed) {
      const seedKey = (["seed", "noise_seed"] as const).find((k) => k in sinp && !Array.isArray(sinp[k]));
      if (seedKey) bindings.seed = { nodeId: sid, input: seedKey, mode: "fallback" };
    }
    if (!bindings.steps && "steps" in sinp && !Array.isArray(sinp.steps)) {
      bindings.steps = { nodeId: sid, input: "steps", mode: "fallback" };
    }
    const resolveLinkId = (node: any, key: string) => {
      const v = node?.inputs?.[key];
      return Array.isArray(v) ? valToIdStr(v[0]) : null;
    };
    const traceTextNode = (startId: string): string | null => {
      let curId: string | null = startId;
      for (let i = 0; i < 3 && curId; i++) {
        const n = apiPrompt[curId];
        if (!n) break;
        if (typeof n?.inputs?.text === "string") return curId;
        curId = resolveLinkId(n, "conditioning");
      }
      return null;
    };
    if (!bindings.prompt) {
      const posStart = resolveLinkId(snode, "positive");
      const traced = posStart ? tracePromptSource(apiPrompt, posStart) : null;
      if (traced) {
        bindings.prompt = { nodeId: traced.nodeId, input: traced.input, mode: "fallback" };
      } else if (posStart) {
        const tid = traceTextNode(posStart);
        if (tid) bindings.prompt = { nodeId: tid, input: "text", mode: "fallback" };
      }
    }
    if (!bindings.negative) {
      const negStart = resolveLinkId(snode, "negative");
      const nid = negStart ? traceTextNode(negStart) : null;
      if (nid) bindings.negative = { nodeId: nid, input: "text", mode: "fallback" };
    }
    if (!bindings.width || !bindings.height || !bindings.ratio) {
      const latId = resolveLinkId(snode, "latent_image");
      const lnode = latId ? apiPrompt[latId] : null;
      const linp = lnode?.inputs || {};
      if (!bindings.width && "width" in linp && !Array.isArray(linp.width)) {
        bindings.width = { nodeId: latId!, input: "width", mode: "fallback" };
      }
      if (!bindings.height && "height" in linp && !Array.isArray(linp.height)) {
        bindings.height = { nodeId: latId!, input: "height", mode: "fallback" };
      }
      if (!bindings.ratio) {
        const resId = resolveLinkId(lnode, "width") || resolveLinkId(lnode, "height");
        const rnode = resId ? apiPrompt[resId] : null;
        const rkey = (["aspect_ratio", "ratio", "aspect"] as const).find(
          (k) => rnode?.inputs?.[k] !== undefined && !Array.isArray(rnode.inputs[k]),
        );
        if (resId && rkey) bindings.ratio = { nodeId: resId, input: rkey, mode: "fallback" };
      }
    }
  }

  // L4: Direct standard field-name fallback (All-in-One / Subgraph / custom wrapper nodes)
  const sortedIds = Object.keys(apiPrompt).sort((a, b) => {
    const na = Number(a);
    const nb = Number(b);
    if (Number.isFinite(na) && Number.isFinite(nb)) return na - nb;
    return a.localeCompare(b);
  });
  for (const nid of sortedIds) {
    const inputs = apiPrompt[nid]?.inputs;
    if (!inputs || typeof inputs !== "object") continue;
    const scalar = (k: string) => k in inputs && !Array.isArray(inputs[k]);
    if (!bindings.prompt) {
      const k = ["prompt", "positive_prompt", "positive", "text"].find(scalar);
      if (k) assignSlot(bindings, "prompt", { nodeId: nid, input: k, mode: "fallback" });
    }
    if (!bindings.negative) {
      const k = ["negative_prompt", "negative"].find(scalar);
      if (k) assignSlot(bindings, "negative", { nodeId: nid, input: k, mode: "fallback" });
    }
    if (!bindings.seed) {
      const k = ["seed", "noise_seed"].find(scalar);
      if (k) assignSlot(bindings, "seed", { nodeId: nid, input: k, mode: "fallback" });
    }
    if (!bindings.steps && scalar("steps")) {
      assignSlot(bindings, "steps", { nodeId: nid, input: "steps", mode: "fallback" });
    }
    if (!bindings.width && scalar("width")) {
      assignSlot(bindings, "width", { nodeId: nid, input: "width", mode: "fallback" });
    }
    if (!bindings.height && scalar("height")) {
      assignSlot(bindings, "height", { nodeId: nid, input: "height", mode: "fallback" });
    }
    if (!bindings.ratio) {
      const k = ["aspect_ratio", "ratio"].find(scalar);
      if (k) assignSlot(bindings, "ratio", { nodeId: nid, input: k, mode: "fallback" });
    }
    if (!bindings.firstFrame && ["i2i", "i2v", "fl2v"].includes(capability)) {
      const k = ["first_frame", "start_image", "image"].find(scalar);
      if (k) assignSlot(bindings, "first_frame", { nodeId: nid, input: k, mode: "fallback" });
    }
    if (!bindings.lastFrame && capability === "fl2v") {
      const k = ["last_frame", "end_image"].find(scalar);
      if (k) assignSlot(bindings, "last_frame", { nodeId: nid, input: k, mode: "fallback" });
    }
  }

  return bindings;
}

// ---------- Health Inspection & Node Summaries ----------

function targetValid(apiPrompt: Record<string, any>, target?: ComfyBindingTarget): boolean {
  if (!target) return false;
  const node = apiPrompt[target.nodeId];
  if (node?.inputs && target.input in node.inputs) return true;
  const group = `${target.nodeId}:${target.input}`;
  return Object.values(apiPrompt).some((n: any) => {
    const links = n?._meta?.studio_links;
    return links && typeof links === "object" && Object.values(links).includes(group);
  });
}

export function hasBrokenApiPrompt(
  apiPrompt: Record<string, any> | undefined,
  rawWorkflow?: Record<string, any>,
): boolean {
  if (!apiPrompt || typeof apiPrompt !== "object" || Object.keys(apiPrompt).length === 0) {
    return true;
  }
  for (const node of Object.values(apiPrompt)) {
    const inputs = node?.inputs;
    if (!inputs || typeof inputs !== "object") continue;
    for (const val of Object.values(inputs)) {
      if (Array.isArray(val) && val.length >= 2) {
        const srcId = valToIdStr(val[0]);
        if (!srcId || !apiPrompt[srcId]) return true;
      }
    }
  }
  if (Array.isArray(rawWorkflow?.nodes)) {
    for (const un of rawWorkflow.nodes) {
      const uid = valToIdStr(un?.id);
      const named = un?.widgets_values_named;
      if (!uid || !apiPrompt[uid]?.inputs || !named || typeof named !== "object" || Array.isArray(named)) {
        continue;
      }
      const apiInputs = apiPrompt[uid].inputs;
      for (const [k, expected] of Object.entries(named)) {
        if (k === "control_after_generate" || !(k in apiInputs)) continue;
        const actual = apiInputs[k];
        if (Array.isArray(actual)) continue;
        if (expected !== null && actual !== null && typeof expected !== typeof actual) {
          return true;
        }
      }
    }
  }
  return false;
}

const MODEL_INPUT_KEYS = new Set([
  "ckpt_name",
  "unet_name",
  "model_name",
  "vae_name",
  "clip_name",
  "clip_name1",
  "clip_name2",
  "lora_name",
  "control_net_name",
  "upscale_model",
]);

export function inspectWorkflowHealth(params: {
  apiPrompt: Record<string, any>;
  rawWorkflow: Record<string, any>;
  capability: ComfyCapability;
  bindings: ComfySlotBindings;
  modelOverrides?: Record<string, string>;
  objectInfo?: Record<string, any>;
}): {
  status: "ready" | "not_ready";
  issues: string[];
  missingNodes: string[];
  modelFields: ComfyModelFieldStatus[];
  nodes: ComfyNodeSummary[];
} {
  const { apiPrompt, rawWorkflow, capability, bindings, modelOverrides = {}, objectInfo } = params;
  const issues: string[] = [];
  const missingNodes: string[] = [];
  const modelFields: ComfyModelFieldStatus[] = [];

  if (!targetValid(apiPrompt, bindings.prompt)) {
    issues.push("缺少必填映射：提示词 (prompt)");
  }
  if (["i2i", "i2v", "fl2v"].includes(capability) && !targetValid(apiPrompt, bindings.firstFrame)) {
    issues.push("缺少必填映射：参考图 / 首帧 (first_frame)");
  }
  if (capability === "fl2v" && !targetValid(apiPrompt, bindings.lastFrame)) {
    issues.push("缺少必填映射：尾帧 (last_frame)");
  }

  const uiMeta = new Map<string, { bgcolor?: string; outputs: string[] }>();
  if (Array.isArray(rawWorkflow?.nodes)) {
    for (const un of rawWorkflow.nodes) {
      const uid = valToIdStr(un?.id);
      if (!uid) continue;
      const outputs = Array.isArray(un?.outputs)
        ? un.outputs.map((o: any) => String(o?.name || "")).filter(Boolean)
        : [];
      uiMeta.set(uid, {
        bgcolor: typeof un?.bgcolor === "string" ? un.bgcolor : undefined,
        outputs,
      });
    }
  }

  const downstreamMap = new Map<string, string[]>();
  for (const [targetId, node] of Object.entries(apiPrompt)) {
    const targetTitle = node?._meta?.title || node?.class_type || targetId;
    for (const [inpName, val] of Object.entries(node?.inputs || {})) {
      if (Array.isArray(val) && val.length > 0) {
        const srcId = valToIdStr(val[0]);
        if (srcId) {
          const list = downstreamMap.get(srcId) ?? [];
          list.push(`→ #${targetId} ${targetTitle}.${inpName}`);
          downstreamMap.set(srcId, list);
        }
      }
    }
  }

  const missingSet = new Set<string>();
  const nodes: ComfyNodeSummary[] = [];

  for (const [nodeId, node] of Object.entries(apiPrompt)) {
    const classType = String(node?.class_type || "");
    const title = typeof node?._meta?.title === "string" ? node._meta.title : undefined;
    const schema = objectInfo?.[classType];
    if (objectInfo && !schema && classType && !missingSet.has(classType)) {
      missingSet.add(classType);
      missingNodes.push(classType);
    }

    const displayName = typeof schema?.display_name === "string" ? schema.display_name : classType;
    const meta = uiMeta.get(nodeId);
    const outputs =
      meta?.outputs && meta.outputs.length > 0
        ? meta.outputs
        : Array.isArray(schema?.output_name)
          ? schema.output_name.map(String)
          : [];

    const inputSummaries: ComfyNodeInputSummary[] = [];
    for (const [inpName, val] of Object.entries(node?.inputs || {})) {
      if (Array.isArray(val)) {
        const srcId = valToIdStr(val[0]) ?? "";
        const srcNode = apiPrompt[srcId];
        if (!srcNode) {
          issues.push(`节点 #${nodeId} (${classType}) 引用了不存在的上游节点 #${srcId}`);
        }
        const srcTitle = srcNode?._meta?.title || srcNode?.class_type || srcId;
        inputSummaries.push({
          name: inpName,
          valueType: "link",
          isLink: true,
          linkedFrom: `#${srcId} ${srcTitle}`,
          valuePreview: "",
        });
      } else {
        const valueType =
          typeof val === "string"
            ? "string"
            : typeof val === "number"
              ? "number"
              : typeof val === "boolean"
                ? "boolean"
                : "unknown";
        const preview = typeof val === "string" ? val : JSON.stringify(val);
        inputSummaries.push({
          name: inpName,
          valueType,
          isLink: false,
          linkedFrom: null,
          valuePreview: (preview ?? "").slice(0, 120),
        });

        // Model field detection
        if (typeof val === "string" && (MODEL_INPUT_KEYS.has(inpName) || /_name$/.test(inpName))) {
          const fieldSpec = schema?.input?.required?.[inpName] ?? schema?.input?.optional?.[inpName];
          const options = extractComboOptions(fieldSpec);
          if (options.length > 0 || MODEL_INPUT_KEYS.has(inpName)) {
            const effective = modelOverrides[`${nodeId}.${inpName}`] ?? val;
            const exists = options.length === 0 ? true : options.includes(effective);
            if (!exists) {
              issues.push(`节点 #${nodeId} (${classType}) 模型缺失：${effective}`);
            }
            modelFields.push({
              nodeId,
              classType,
              input: inpName,
              currentModel: val,
              exists,
              options,
            });
          }
        }
      }
    }

    nodes.push({
      nodeId,
      classType,
      displayName,
      title: title ?? null,
      bgcolor: meta?.bgcolor ?? null,
      inputs: inputSummaries,
      outputs,
      downstream: downstreamMap.get(nodeId) ?? [],
    });
  }

  if (missingNodes.length > 0) {
    issues.push(`ComfyUI 缺少节点插件：${missingNodes.slice(0, 4).join("、")}`);
  }

  nodes.sort((a, b) => {
    const na = Number(a.nodeId);
    const nb = Number(b.nodeId);
    if (Number.isFinite(na) && Number.isFinite(nb)) return na - nb;
    return a.nodeId.localeCompare(b.nodeId);
  });

  return {
    status: issues.length === 0 ? "ready" : "not_ready",
    issues,
    missingNodes,
    modelFields,
    nodes,
  };
}

// ---------- Workflow CRUD & Remote Import ----------

function saveProfileToDisk(profile: ComfyWorkflowProfile): void {
  mkdirSync(WORKFLOWS_DIR, { recursive: true });
  const target = join(WORKFLOWS_DIR, `${profile.id}.json`);
  const tmp = `${target}.${randomUUID()}.tmp`;
  writeFileSync(tmp, JSON.stringify(profile, null, 2), "utf8");
  renameSync(tmp, target);
}

function normalizeStoredProfile(raw: any, fallbackId: string): ComfyWorkflowProfile {
  const capability: ComfyCapability = (raw.capability as ComfyCapability) || "t2i";
  const rawWorkflow = raw.rawWorkflow && typeof raw.rawWorkflow === "object"
    ? raw.rawWorkflow
    : raw.workflow && typeof raw.workflow === "object"
      ? raw.workflow
      : raw;
  const storedPrompt = raw.apiPrompt && typeof raw.apiPrompt === "object" ? raw.apiPrompt : undefined;
  const needsRepair =
    Boolean(storedPrompt) &&
    Array.isArray(rawWorkflow?.nodes) &&
    hasBrokenApiPrompt(storedPrompt, rawWorkflow);
  const apiPrompt =
    storedPrompt && !needsRepair
      ? storedPrompt
      : isApiPrompt(rawWorkflow)
        ? rawWorkflow
        : convertUiWorkflowToPrompt(rawWorkflow);
  const scannedBindings = scanWorkflowBindings(apiPrompt, capability);
  const bindings: ComfySlotBindings =
    raw.bindings && targetValid(apiPrompt, raw.bindings.prompt) ? raw.bindings : scannedBindings;
  const modelOverrides: Record<string, string> = raw.modelOverrides || {};
  const health = inspectWorkflowHealth({ apiPrompt, rawWorkflow, capability, bindings, modelOverrides });
  const profile: ComfyWorkflowProfile = {
    id: String(raw.id || fallbackId),
    name: String(raw.name || fallbackId),
    capability,
    source: raw.source === "builtin" ? "builtin" : "custom",
    status: !needsRepair && (raw.status === "ready" || raw.status === "not_ready") ? raw.status : health.status,
    issues: !needsRepair && Array.isArray(raw.issues) ? raw.issues : health.issues,
    missingNodes: Array.isArray(raw.missingNodes) ? raw.missingNodes : health.missingNodes,
    modelFields: Array.isArray(raw.modelFields) ? raw.modelFields : health.modelFields,
    bindings,
    modelOverrides,
    nodes: !needsRepair && Array.isArray(raw.nodes)
      ? raw.nodes.map((n: any) => ({
          ...n,
          title: n?.title ?? null,
          bgcolor: n?.bgcolor ?? null,
          inputs: Array.isArray(n?.inputs)
            ? n.inputs.map((inp: any) => ({
                ...inp,
                linkedFrom: inp?.linkedFrom ?? inp?.linkFrom ?? null,
                valuePreview: typeof inp?.valuePreview === "string" ? inp.valuePreview : "",
                valueType: inp?.valueType === "other" ? "unknown" : (inp?.valueType ?? "unknown"),
              }))
            : [],
        }))
      : health.nodes,
    rawWorkflow,
    apiPrompt,
    updatedAt: Number(raw.updatedAt || Date.now()),
    lastDurationMs: typeof raw.lastDurationMs === "number" ? raw.lastDurationMs : null,
  };
  if (needsRepair) {
    try {
      saveProfileToDisk(profile);
    } catch {
      // non-fatal
    }
  }
  return profile;
}

export function listComfyWorkflows(): ComfyWorkflowProfile[] {
  if (!existsSync(WORKFLOWS_DIR)) return [];
  const out: ComfyWorkflowProfile[] = [];
  for (const file of readdirSync(WORKFLOWS_DIR)) {
    if (!file.endsWith(".json")) continue;
    try {
      const raw = JSON.parse(readFileSync(join(WORKFLOWS_DIR, file), "utf8"));
      out.push(normalizeStoredProfile(raw, file.replace(/\.json$/i, "")));
    } catch {
      // skip invalid workflow file
    }
  }
  return out.sort((a, b) => b.updatedAt - a.updatedAt);
}

export async function importComfyWorkflow(params: {
  name?: string;
  capability?: ComfyCapability;
  workflowJson: string;
}): Promise<ComfyWorkflowProfile> {
  const cfg = loadComfyMediaConfig();
  const baseUrl = await resolveActiveBaseUrl();
  const objectInfo = await fetchObjectInfo(baseUrl);
  const rawWorkflow = JSON.parse(params.workflowJson) as Record<string, any>;
  const apiPrompt = convertUiWorkflowToPrompt(rawWorkflow, objectInfo);
  const capability: ComfyCapability = params.capability || "t2i";
  const bindings = scanWorkflowBindings(apiPrompt, capability);
  const health = inspectWorkflowHealth({ apiPrompt, rawWorkflow, capability, bindings, objectInfo });

  const id = `wf-${Date.now().toString(36)}`;
  const profile: ComfyWorkflowProfile = {
    id,
    name: (params.name || "").trim() || `工作流 ${id}`,
    capability,
    source: "custom",
    status: health.status,
    issues: health.issues,
    missingNodes: health.missingNodes,
    modelFields: health.modelFields,
    bindings,
    modelOverrides: {},
    nodes: health.nodes,
    rawWorkflow,
    apiPrompt,
    updatedAt: Date.now(),
    lastDurationMs: null,
  };

  saveProfileToDisk(profile);
  if (profile.status === "ready" && !cfg.comfyuiActiveWorkflows[capability]) {
    saveComfyMediaConfig({
      comfyuiActiveWorkflows: { ...cfg.comfyuiActiveWorkflows, [capability]: id },
    });
  }
  return profile;
}

export async function rescanComfyWorkflow(id: string): Promise<ComfyWorkflowProfile> {
  const existing = listComfyWorkflows().find((w) => w.id === id);
  if (!existing) throw new Error(`工作流不存在：${id}`);
  const baseUrl = await resolveActiveBaseUrl();
  const objectInfo = await fetchObjectInfo(baseUrl);
  const apiPrompt = convertUiWorkflowToPrompt(existing.rawWorkflow, objectInfo);
  const bindings = scanWorkflowBindings(apiPrompt, existing.capability);
  const health = inspectWorkflowHealth({
    apiPrompt,
    rawWorkflow: existing.rawWorkflow,
    capability: existing.capability,
    bindings,
    modelOverrides: existing.modelOverrides,
    objectInfo,
  });
  const next: ComfyWorkflowProfile = {
    ...existing,
    apiPrompt,
    bindings,
    status: health.status,
    issues: health.issues,
    missingNodes: health.missingNodes,
    modelFields: health.modelFields,
    nodes: health.nodes,
    updatedAt: Date.now(),
  };
  saveProfileToDisk(next);
  return next;
}

export async function saveComfyWorkflowBinding(params: {
  id: string;
  capability?: ComfyCapability;
  bindings: ComfySlotBindings;
  modelOverrides?: Record<string, string>;
}): Promise<ComfyWorkflowProfile> {
  const existing = listComfyWorkflows().find((w) => w.id === params.id);
  if (!existing) throw new Error(`工作流不存在：${params.id}`);
  const baseUrl = await resolveActiveBaseUrl();
  const objectInfo = await fetchObjectInfo(baseUrl);
  const capability = params.capability || existing.capability;
  const modelOverrides = params.modelOverrides ?? existing.modelOverrides ?? {};
  const health = inspectWorkflowHealth({
    apiPrompt: existing.apiPrompt,
    rawWorkflow: existing.rawWorkflow,
    capability,
    bindings: params.bindings,
    modelOverrides,
    objectInfo,
  });
  const next: ComfyWorkflowProfile = {
    ...existing,
    capability,
    bindings: params.bindings,
    modelOverrides,
    status: health.status,
    issues: health.issues,
    missingNodes: health.missingNodes,
    modelFields: health.modelFields,
    nodes: health.nodes,
    updatedAt: Date.now(),
  };
  saveProfileToDisk(next);
  return next;
}

export async function listRemoteComfyWorkflows(): Promise<string[]> {
  const baseUrl = await resolveActiveBaseUrl();
  return await new ComfyClient(baseUrl, { liveProgress: false }).listWorkflows();
}

export async function importRemoteComfyWorkflow(
  filename: string,
  capability: ComfyCapability,
): Promise<ComfyWorkflowProfile> {
  const baseUrl = await resolveActiveBaseUrl();
  const workflowJson = await new ComfyClient(baseUrl, { liveProgress: false }).workflowText(filename);
  return importComfyWorkflow({
    name: basename(filename, ".json"),
    capability,
    workflowJson,
  });
}

// ---------- Generation Execution ----------

function ratioToDimensions(ratio: string): [number, number] {
  switch (ratio) {
    case "9:16":
      return [768, 1344];
    case "1:1":
      return [1024, 1024];
    case "4:3":
      return [1152, 896];
    case "3:4":
      return [896, 1152];
    case "16:9":
    default:
      return [1344, 768];
  }
}

export type ComfyOutputItem = { filename: string; subfolder: string; type: string };

const MAX_REF_IMAGES = 9;

/** Resolves up to 9 reference-image LoadImage slots in workflow order (prioritizing explicit bindings, then firstFrame + remaining LoadImage nodes). */
export function resolveRefImageSlots(
  wf: Record<string, any>,
  bindings: Pick<ComfySlotBindings, "firstFrame" | "lastFrame" | "refImages">,
  capability: ComfyCapability,
): ComfyBindingTarget[] {
  if (bindings.refImages && bindings.refImages.length > 0) {
    return bindings.refImages.slice(0, MAX_REF_IMAGES);
  }
  if (!["i2i", "i2v", "fl2v"].includes(capability)) {
    return [];
  }
  const loadImageIds = Object.entries(wf)
    .filter(([, n]) => String(n?.class_type || "").toLowerCase() === "loadimage" && "image" in (n?.inputs || {}))
    .map(([id]) => id)
    .sort((a, b) => {
      const na = Number(a);
      const nb = Number(b);
      return Number.isFinite(na) && Number.isFinite(nb) ? na - nb : a.localeCompare(b);
    });
  if (loadImageIds.length === 0) return [];

  const ordered: string[] = [];
  const firstId = bindings.firstFrame?.nodeId;
  const lastId = capability === "fl2v" ? bindings.lastFrame?.nodeId : undefined;
  if (firstId && loadImageIds.includes(firstId)) {
    ordered.push(firstId);
  }
  for (const id of loadImageIds) {
    if (id !== firstId && id !== lastId) {
      ordered.push(id);
    }
  }
  return ordered.slice(0, MAX_REF_IMAGES).map((nodeId) => ({
    nodeId,
    input: "image",
    mode: "fallback",
  }));
}

/** Removes specific node IDs from `wf` and detaches any downstream input links pointing to them. */
export function pruneNodesAndLinks(wf: Record<string, any>, nodeIds: Iterable<string>): void {
  const removed = new Set(nodeIds);
  if (removed.size === 0) return;
  for (const nid of removed) {
    delete wf[nid];
  }
  for (const node of Object.values(wf)) {
    const inputs = node?.inputs;
    if (!inputs || typeof inputs !== "object") continue;
    for (const [k, v] of Object.entries(inputs)) {
      const srcId = Array.isArray(v) && v.length >= 1 ? valToIdStr(v[0]) : null;
      if (srcId && removed.has(srcId)) {
        delete inputs[k];
      }
    }
  }
}

/** Removes LoadImage nodes with an empty `image` value and detaches links referencing them so ComfyUI doesn't try to open the `input/` directory. */
export function pruneEmptyLoadImages(wf: Record<string, any>): void {
  const emptyIds: string[] = [];
  for (const [nid, node] of Object.entries(wf)) {
    if (!node || typeof node !== "object") continue;
    const ct = String(node.class_type || "").toLowerCase();
    const img = node.inputs?.image;
    if (ct === "loadimage" && typeof img === "string" && img.trim() === "") {
      emptyIds.push(nid);
    }
  }
  pruneNodesAndLinks(wf, emptyIds);
}

const VIDEO_EXT_RE = /\.(mp4|webm|mov|mkv|avi|gif)$/i;

/** Picks the best matching output file from ComfyUI `/history` outputs, prioritizing video nodes over preview images. */
export function pickComfyOutputItem(
  outputs: Record<string, any>,
  capability: ComfyCapability,
): { item: ComfyOutputItem | null; firstImageFilename: string | null } {
  const videoCandidates: Array<{ item: ComfyOutputItem; score: number }> = [];
  const imageCandidates: Array<{ item: ComfyOutputItem; score: number }> = [];

  for (const nodeOut of Object.values(outputs)) {
    if (!nodeOut || typeof nodeOut !== "object") continue;
    const buckets: Array<{ items: unknown; isVideoBucket: boolean }> = [
      { items: nodeOut.videos, isVideoBucket: true },
      { items: nodeOut.gifs, isVideoBucket: true },
      { items: nodeOut.images, isVideoBucket: false },
    ];
    for (const { items, isVideoBucket } of buckets) {
      if (!Array.isArray(items)) continue;
      for (const raw of items) {
        if (!raw || typeof raw !== "object" || typeof raw.filename !== "string") continue;
        const item: ComfyOutputItem = {
          filename: raw.filename,
          subfolder: typeof raw.subfolder === "string" ? raw.subfolder : "",
          type: typeof raw.type === "string" ? raw.type : "output",
        };
        const isOutputType = item.type !== "temp" ? 10 : 0;
        const isVideoFile = isVideoBucket || VIDEO_EXT_RE.test(item.filename);
        if (isVideoFile) {
          const isNonGifVideo = !/\.gif$/i.test(item.filename) ? 5 : 0;
          videoCandidates.push({ item, score: isOutputType + isNonGifVideo });
        } else {
          imageCandidates.push({ item, score: isOutputType });
        }
      }
    }
  }

  if (capability === "i2v" || capability === "fl2v") {
    videoCandidates.sort((a, b) => b.score - a.score);
    const topVideo = videoCandidates[0];
    if (topVideo) {
      return { item: topVideo.item, firstImageFilename: null };
    }
    imageCandidates.sort((a, b) => b.score - a.score);
    return {
      item: null,
      firstImageFilename: imageCandidates[0]?.item.filename ?? null,
    };
  }

  imageCandidates.sort((a, b) => b.score - a.score);
  const topImage = imageCandidates[0];
  if (topImage) {
    return { item: topImage.item, firstImageFilename: topImage.item.filename };
  }
  videoCandidates.sort((a, b) => b.score - a.score);
  return { item: videoCandidates[0]?.item ?? null, firstImageFilename: null };
}

function withGpuLock<T>(fn: () => Promise<T>): Promise<T> {
  const run = gpuQueueTail.then(fn, fn);
  gpuQueueTail = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

export async function generateWithComfyui(params: {
  capability: ComfyCapability;
  workflowId?: string;
  taskId?: string;
  prompt: string;
  negative?: string;
  ratio: string;
  durationSec?: number;
  refFilePaths?: string[];
  outputDir: string;
  fileNameBase: string;
  signal?: AbortSignal;
}): Promise<{ filePath: string }> {
  return withGpuLock(async () => {
    if (params.signal?.aborted) throw new Error("用户已取消");
    const jobRec = params.taskId ? jobRecords.get(params.taskId) : undefined;
    if (jobRec) {
      jobRec.status = "running";
      jobRec.updatedAt = Date.now();
    }

    const cfg = loadComfyMediaConfig();
    if (connections.isLocalLoopbackActive() && cfg.comfyuiAutoLaunch) {
      await ensureComfyRunning();
    }
    const baseUrl = await resolveActiveBaseUrl();
    const client = new ComfyClient(baseUrl);

    const workflows = listComfyWorkflows();
    const activeId = params.workflowId?.trim() || cfg.comfyuiActiveWorkflows[params.capability];
    const fallbackCaps: ComfyCapability[] =
      params.capability === "fl2v" ? ["fl2v", "i2v"] : [params.capability];
    const wfRec =
      (activeId ? workflows.find((w) => w.id === activeId) : undefined) ??
      fallbackCaps
        .map((cap) => workflows.find((w) => w.capability === cap && w.status === "ready"))
        .find(Boolean) ??
      fallbackCaps
        .map((cap) => workflows.find((w) => w.capability === cap))
        .find(Boolean);

    if (!wfRec) {
      throw new Error(`未找到可用的 ${params.capability} ComfyUI 工作流（请先在「ComfyUI」设置中导入并启用对应工作流）`);
    }
    if (wfRec.status !== "ready") {
      throw new Error(`工作流「${wfRec.name}」处于未激活状态：${wfRec.issues.join("；")}`);
    }

    const objectInfo = await client.objectInfo(params.signal);
    let wf = JSON.parse(JSON.stringify(wfRec.apiPrompt)) as Record<string, any>;
    if (Array.isArray(wfRec.rawWorkflow?.nodes) && hasBrokenApiPrompt(wf, wfRec.rawWorkflow)) {
      wf = convertUiWorkflowToPrompt(wfRec.rawWorkflow, objectInfo);
    }
    for (const [key, val] of Object.entries(wfRec.modelOverrides || {})) {
      const dot = key.indexOf(".");
      if (dot > 0) {
        const nid = key.slice(0, dot);
        const inp = key.slice(dot + 1);
        if (wf[nid]?.inputs && val) wf[nid].inputs[inp] = val;
      }
    }

    const b = wfRec.bindings || scanWorkflowBindings(wf, params.capability);
    const [w, h] = ratioToDimensions(params.ratio);

    const applySingleTarget = (target: ComfyBindingTarget, value: unknown) => {
      if (!wf[target.nodeId]?.inputs) return;
      const cur = wf[target.nodeId].inputs[target.input];
      if (target.mode === "placeholder" && typeof cur === "string") {
        wf[target.nodeId].inputs[target.input] = cur
          .replace(/\{\{prompt\}\}/g, String(value))
          .replace(/\{\{negative\}\}/g, String(value))
          .replace(/\{\{seed\}\}/g, String(value));
      } else {
        wf[target.nodeId].inputs[target.input] = value;
      }
    };

    const setSlot = (target: ComfyBindingTarget | undefined, value: unknown) => {
      if (!target) return;
      const directExists = Boolean(wf[target.nodeId]?.inputs && target.input in wf[target.nodeId].inputs);
      if (directExists) {
        applySingleTarget(target, value);
      }
      const group = directExists
        ? wf[target.nodeId]?._meta?.studio_links?.[target.input]
        : `${target.nodeId}:${target.input}`;
      if (typeof group !== "string" || !group) return;
      const finalVal = directExists ? wf[target.nodeId].inputs[target.input] : value;
      for (const [nid, node] of Object.entries(wf)) {
        const links = node?._meta?.studio_links;
        if (!links || typeof links !== "object") continue;
        for (const [inpKey, g] of Object.entries(links)) {
          if (g === group && !(directExists && nid === target.nodeId && inpKey === target.input)) {
            applySingleTarget({ ...target, nodeId: nid, input: inpKey }, finalVal);
          }
        }
      }
    };

    setSlot(b.prompt, params.prompt);
    if (params.negative) setSlot(b.negative, params.negative);
    if (b.seed) setSlot(b.seed, Math.floor(Math.random() * 2_000_000_000));
    if (b.width) setSlot(b.width, w);
    if (b.height) setSlot(b.height, h);
    if (b.ratio) {
      const classType = wf[b.ratio.nodeId]?.class_type || "";
      let nodeSchema = objectInfo?.[classType];
      if (!nodeSchema && classType) {
        const single = await fetchJsonWithTimeout(`${baseUrl}/object_info/${encodeURIComponent(classType)}`, 3000);
        nodeSchema = single?.[classType];
      }
      const spec =
        nodeSchema?.input?.required?.[b.ratio.input] ??
        nodeSchema?.input?.optional?.[b.ratio.input];
      setSlot(b.ratio, matchRatioOption(params.ratio, spec));
    }
    if (b.duration && params.durationSec) {
      const val = b.duration.transform?.includes("frames")
        ? Math.round(params.durationSec * 16) + (b.duration.transform.includes("plus_one") ? 1 : 0)
        : params.durationSec;
      setSlot(b.duration, val);
    }

    const refSlots = resolveRefImageSlots(wf, b, params.capability);
    if (params.refFilePaths && params.refFilePaths.length > 0) {
      const uploaded: string[] = [];
      for (const rp of params.refFilePaths.slice(0, MAX_REF_IMAGES)) {
        if (existsSync(rp)) {
          const bytes = readFileSync(rp);
          uploaded.push(await client.uploadInput(bytes, basename(rp), "application/octet-stream", undefined, params.signal));
        }
      }
      if (uploaded[0]) setSlot(b.firstFrame, uploaded[0]);
      if (uploaded[1]) setSlot(b.lastFrame, uploaded[1]);
      const unusedNodeIds: string[] = [];
      refSlots.forEach((slot, idx) => {
        const img = uploaded[idx];
        if (img) {
          setSlot(slot, img);
        } else if (String(wf[slot.nodeId]?.class_type || "").toLowerCase() === "loadimage") {
          unusedNodeIds.push(slot.nodeId);
        }
      });
      pruneNodesAndLinks(wf, unusedNodeIds);
    }

    pruneEmptyLoadImages(wf);

    const preflightIssues = await client.preflightPrompt(wf, objectInfo);
    if (preflightIssues.length > 0) {
      throw new Error(`工作流预检失败：${preflightIssues.slice(0, 3).join("；")}`);
    }

    const t0 = Date.now();
    const clientId = client.createClientId();
    const promptId = await client.submit(wf, clientId, undefined, params.signal);
    if (jobRec) {
      jobRec.client = client;
      jobRec.promptId = promptId;
      jobRec.updatedAt = Date.now();
    }

    try {
      const deadline = Date.now() + 15 * 60_000;
      let outputItem: ComfyOutputFile | null = null;
      let imageOnlyFallback: string | null = null;

      while (Date.now() < deadline) {
        if (params.signal?.aborted) {
          await client.cancel(promptId).catch(() => {});
          throw new Error("用户已取消");
        }
        await new Promise((r) => setTimeout(r, 600));
        if (params.signal?.aborted) {
          await client.cancel(promptId).catch(() => {});
          throw new Error("用户已取消");
        }
        const entry = await client.history(promptId, params.signal).catch(() => null);
        if (!entry) continue;
        if (entry.status?.status_str === "error") {
          const errMsg = Array.isArray(entry.status?.messages)
            ? (entry.status.messages.find((m: any) => Array.isArray(m) && m[0] === "execution_error") as any)?.[1]
            : null;
          const detail = errMsg
            ? `（#${errMsg.node_id ?? "?"} ${errMsg.node_type ?? ""}: ${String(errMsg.exception_message ?? "").trim()}）`
            : "，请检查 ComfyUI 控制台";
          throw new Error(`ComfyUI 执行工作流报错${detail}`);
        }
        const outputs = entry.outputs as Record<string, any> | undefined;
        if (outputs && Object.keys(outputs).length > 0) {
          const picked = pickComfyOutputItem(outputs, params.capability);
          if (picked.item) {
            outputItem = picked.item;
            break;
          }
          if (picked.firstImageFilename) {
            imageOnlyFallback = picked.firstImageFilename;
          }
          if (entry.status?.completed === true) {
            break;
          }
        }
      }

      if (!outputItem) {
        if (imageOnlyFallback && (params.capability === "i2v" || params.capability === "fl2v")) {
          throw new Error(
            `ComfyUI 工作流「${wfRec.name}」仅输出了图片（${imageOnlyFallback}），未生成视频文件；请检查该 ${params.capability} 工作流是否包含 SaveVideo / VHS_VideoCombine 等视频输出节点，或是否误导入了生图工作流。`,
          );
        }
        throw new Error("ComfyUI 生成超时，未收到输出文件");
      }

      const ext = extname(outputItem.filename) || (params.capability === "i2v" || params.capability === "fl2v" ? ".mp4" : ".png");
      const destPath = join(params.outputDir, `${params.fileNameBase}-${Date.now().toString(36)}${ext}`);
      await client.downloadToFile(outputItem, destPath, params.signal);

      try {
        saveProfileToDisk({ ...wfRec, lastDurationMs: Date.now() - t0 });
      } catch {
        // non-fatal
      }

      return { filePath: destPath };
    } finally {
      if (jobRec) {
        jobRec.progress = client.progress(promptId);
      }
      client.forgetProgress(promptId);
      client.closeProgress();
    }
  });
}

// ---------- HTTP Handler ----------

export async function handleComfyui(req: Request, url: URL): Promise<Response | null> {
  const json = (data: unknown, status = 200) =>
    new Response(JSON.stringify(data), {
      status,
      headers: { "Content-Type": "application/json" },
    });

  try {
    if (req.method === "GET" && url.pathname === "/comfyui/status") {
      return json(await getComfyStatus());
    }
    if (req.method === "POST" && url.pathname === "/comfyui/ensure-running") {
      return json(await ensureComfyRunning());
    }
    if (req.method === "GET" && url.pathname === "/comfyui/config") {
      return json(loadComfyMediaConfig());
    }
    if (req.method === "POST" && url.pathname === "/comfyui/config") {
      const body = (await req.json()) as Partial<ComfyMediaConfig>;
      return json(saveComfyMediaConfig(body));
    }
    if (req.method === "GET" && url.pathname === "/comfyui/workflows") {
      return json({ workflows: listComfyWorkflows() });
    }
    if (req.method === "POST" && url.pathname === "/comfyui/workflows/import") {
      const body = (await req.json()) as {
        name?: string;
        capability?: ComfyCapability;
        workflowJson?: string;
      };
      return json(
        await importComfyWorkflow({
          name: body.name,
          capability: body.capability,
          workflowJson: String(body.workflowJson || "{}"),
        }),
      );
    }
    if (req.method === "POST" && url.pathname === "/comfyui/workflows/rescan") {
      const body = (await req.json()) as { id?: string };
      if (!body.id) return json({ error: "缺少工作流 id" }, 400);
      return json(await rescanComfyWorkflow(body.id));
    }
    if (req.method === "POST" && url.pathname === "/comfyui/workflows/binding") {
      const body = (await req.json()) as {
        id?: string;
        capability?: ComfyCapability;
        bindings?: ComfySlotBindings;
        modelOverrides?: Record<string, string>;
      };
      if (!body.id || !body.bindings) return json({ error: "缺少 id 或 bindings" }, 400);
      return json(
        await saveComfyWorkflowBinding({
          id: body.id,
          capability: body.capability,
          bindings: body.bindings,
          modelOverrides: body.modelOverrides,
        }),
      );
    }
    if (req.method === "POST" && url.pathname === "/comfyui/workflows/delete") {
      const body = (await req.json()) as { id?: string };
      const id = String(body.id || "").replace(/[^a-zA-Z0-9_-]/g, "");
      const target = join(WORKFLOWS_DIR, `${id}.json`);
      if (existsSync(target)) unlinkSync(target);
      return json({ ok: true });
    }
    if (req.method === "GET" && url.pathname === "/comfyui/workflows/remote") {
      return json({ files: await listRemoteComfyWorkflows() });
    }
    if (req.method === "POST" && url.pathname === "/comfyui/workflows/import-remote") {
      const body = (await req.json()) as { filename?: string; capability?: ComfyCapability };
      if (!body.filename) return json({ error: "缺少 filename" }, 400);
      return json(await importRemoteComfyWorkflow(body.filename, body.capability || "t2i"));
    }
    if (req.method === "POST" && url.pathname === "/comfyui/free-vram") {
      const baseUrl = await resolveActiveBaseUrl();
      const client = new ComfyClient(baseUrl, { liveProgress: false });
      const released = await client.freeResourcesIfIdle(AbortSignal.timeout(5000), () => !isAnyTaskRunning());
      if (!released) {
        return json({ ok: false, error: "当前有生成任务正在运行，请等待空闲后再释放显存" }, 409);
      }
      return json({ ok: true });
    }

    // ---------- Connection Management (Local / HTTPS / SSH Tunnel) ----------
    if (req.method === "GET" && url.pathname === "/comfyui/connections") {
      await connections.inspectSelectedDevice().catch(() => {});
      return json(connections.snapshot());
    }
    if (req.method === "POST" && url.pathname === "/comfyui/connections/connect") {
      const body = await req.json().catch(() => ({}));
      const snap = await connections.connect(body);
      if (connections.isLocalLoopbackActive()) {
        const active = connections.activeProfile();
        if (active.target.kind === "url") saveComfyMediaConfig({ comfyuiUrl: active.target.url });
      }
      return json(snap);
    }
    if (req.method === "POST" && url.pathname === "/comfyui/connections/configure") {
      const body = await req.json().catch(() => ({}));
      return json(await connections.configureAndBestEffortConnect(body));
    }
    if (req.method === "POST" && url.pathname === "/comfyui/connections/start") {
      const body = await req.json().catch(() => ({}));
      return json(await connections.startRemoteService(body));
    }
    if (url.pathname.startsWith("/comfyui/connections/") && (req.method === "PATCH" || req.method === "DELETE")) {
      const id = decodeURIComponent(url.pathname.slice("/comfyui/connections/".length));
      if (!id) return json({ error: "缺少连接配置 id" }, 400);
      if (req.method === "PATCH") {
        const body = await req.json().catch(() => ({}));
        return json(await connections.edit(id, body));
      }
      return json(await connections.remove(id));
    }

    // ---------- Async Job Execution (for Studio & Canvas) ----------
    if (req.method === "POST" && url.pathname === "/comfyui/jobs/submit") {
      const body = (await req.json()) as {
        jobId?: string;
        capability: ComfyCapability;
        workflowId?: string;
        prompt: string;
        negative?: string;
        ratio?: string;
        durationSec?: number;
        refFilePaths?: string[];
        outputDir: string;
        fileNameBase?: string;
      };
      if (!body?.prompt?.trim()) return json({ error: "生成提示词不能为空" }, 400);
      if (!body?.outputDir?.trim()) return json({ error: "缺少 outputDir" }, 400);
      const taskId = registerComfyTask(
        ({ signal, taskId: assignedId }) =>
          generateWithComfyui({
            capability: body.capability,
            workflowId: body.workflowId,
            taskId: assignedId,
            prompt: body.prompt,
            negative: body.negative,
            ratio: body.ratio || "16:9",
            durationSec: body.durationSec,
            refFilePaths: body.refFilePaths,
            outputDir: body.outputDir,
            fileNameBase: body.fileNameBase || assignedId,
            signal,
          }),
        body.jobId,
      );
      return json(getComfyJobStatus(taskId) ?? { taskId, status: "queued" });
    }
    if (url.pathname.startsWith("/comfyui/jobs/")) {
      const rest = url.pathname.slice("/comfyui/jobs/".length);
      if (req.method === "POST" && rest.endsWith("/cancel")) {
        const taskId = decodeURIComponent(rest.slice(0, -"/cancel".length));
        return json({ ok: cancelComfyTask(taskId) });
      }
      if (req.method === "GET" && rest && !rest.includes("/")) {
        const taskId = decodeURIComponent(rest);
        const st = getComfyJobStatus(taskId);
        if (!st) return json({ error: "任务不存在" }, 404);
        return json(st);
      }
    }
    if (req.method === "POST" && url.pathname === "/comfyui/shutdown") {
      await shutdownComfyui();
      return json({ ok: true });
    }
  } catch (err) {
    return json({ error: err instanceof Error ? err.message : String(err) }, 400);
  }
  return null;
}
