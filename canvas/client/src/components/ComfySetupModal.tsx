import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ComfyNodeHoverCard, type ComfyNodeSummary } from "./ComfyNodeHoverCard";
import { CustomSelect } from "./CustomSelect";
import { DialogShell } from "./DialogShell";

type ComfyCapability = "t2i" | "i2i" | "i2v" | "fl2v";

interface ComfyBindingTarget {
  nodeId: string;
  input: string;
  mode: "placeholder" | "title" | "fallback" | "manual";
  transform?: string;
}

interface ComfySlotBindings {
  prompt?: ComfyBindingTarget;
  negative?: ComfyBindingTarget;
  firstFrame?: ComfyBindingTarget;
  lastFrame?: ComfyBindingTarget;
  refImages?: ComfyBindingTarget[];
  seed?: ComfyBindingTarget;
  steps?: ComfyBindingTarget;
  width?: ComfyBindingTarget;
  height?: ComfyBindingTarget;
  ratio?: ComfyBindingTarget;
  duration?: ComfyBindingTarget;
}

interface ComfyModelFieldStatus {
  nodeId: string;
  classType: string;
  input: string;
  currentModel: string;
  exists: boolean;
  options: string[];
}

interface ComfyWorkflowProfile {
  id: string;
  name: string;
  capability: ComfyCapability;
  source: "imported" | "builtin";
  status: "ready" | "not_ready";
  issues: string[];
  modelFields: ComfyModelFieldStatus[];
  bindings: ComfySlotBindings;
  modelOverrides: Record<string, string>;
  nodes: ComfyNodeSummary[];
  updatedAt: number;
  lastDurationMs?: number;
}

interface ComfyConnectionTarget {
  kind: "ssh" | "url";
  name: string;
  host?: string;
  port?: number;
  service?: string;
  url?: string;
}

interface ComfyConnectionsSnapshot {
  activeProfileId: string;
  name: string;
  address: string;
  kind: "ssh" | "url";
  state: string;
  error: string | null;
  profiles: Array<{
    id: string;
    target: ComfyConnectionTarget;
    serviceState: string;
    error: string | null;
  }>;
}

interface ComfyStatus {
  running: boolean;
  managedByUs: boolean;
  url: string;
  comfyDir: string;
  detectedDir?: string | null;
  vramTotalMb?: number | null;
  vramFreeMb?: number | null;
  freevideoActive: boolean;
  nodeCount: number;
  extraModelPaths: string[];
  message: string;
  connection?: ComfyConnectionsSnapshot;
}

interface ComfyConfig {
  defaultImageEngine: "muse" | "gemini-web" | "agy" | "comfyui";
  defaultVideoEngine: "muse" | "comfyui";
  comfyuiUrl: string;
  comfyuiDir: string;
  comfyuiAutoLaunch: boolean;
  comfyuiActiveWorkflows: Record<string, string>;
}

const CAPABILITY_LABELS: Record<ComfyCapability, string> = {
  t2i: "文生图 (t2i)",
  i2i: "图生图 / 垫图 (i2i)",
  i2v: "图生视频 (i2v)",
  fl2v: "首尾帧视频 (fl2v)",
};

const SLOT_DEFS: Array<{
  key: keyof Omit<ComfySlotBindings, "refImages">;
  label: string;
  filterKind: "text" | "image" | "number";
  capabilities: ComfyCapability[];
}> = [
  { key: "prompt", label: "提示词 (prompt) *", filterKind: "text", capabilities: ["t2i", "i2i", "i2v", "fl2v"] },
  { key: "negative", label: "反向提示词 (negative)", filterKind: "text", capabilities: ["t2i", "i2i", "i2v", "fl2v"] },
  { key: "firstFrame", label: "首帧 / 参考图 (first_frame) *", filterKind: "image", capabilities: ["i2i", "i2v", "fl2v"] },
  { key: "lastFrame", label: "尾帧 (last_frame) *", filterKind: "image", capabilities: ["fl2v"] },
  { key: "seed", label: "随机种子 (seed)", filterKind: "number", capabilities: ["t2i", "i2i", "i2v", "fl2v"] },
  { key: "width", label: "宽度 (width)", filterKind: "number", capabilities: ["t2i", "i2i", "i2v", "fl2v"] },
  { key: "height", label: "高度 (height)", filterKind: "number", capabilities: ["t2i", "i2i", "i2v", "fl2v"] },
  { key: "ratio", label: "宽高比 (ratio)", filterKind: "text", capabilities: ["t2i", "i2i", "i2v", "fl2v"] },
  { key: "duration", label: "时长 / 帧数 (duration)", filterKind: "number", capabilities: ["i2v", "fl2v"] },
];

function deriveResolutionFromRatioNode(
  nodes: ComfyNodeSummary[],
  ratioTarget?: ComfyBindingTarget,
): { nodeId: string; width: number; height: number } | null {
  if (!ratioTarget) return null;
  const node = nodes.find((n) => n.nodeId === ratioTarget.nodeId);
  if (!node) return null;
  const ratioRaw = node.inputs.find((i) => i.name === ratioTarget.input && !i.isLink)?.valuePreview ?? "";
  const mpRaw = node.inputs.find(
    (i) => !i.isLink && /^(megapixel|megapixels|mp)$/i.test(i.name),
  )?.valuePreview;
  if (!mpRaw) return null;
  const mp = parseFloat(mpRaw);
  const ratioMatch = ratioRaw.match(/(\d+(?:\.\d+)?)\s*:\s*(\d+(?:\.\d+)?)/);
  if (!ratioMatch || !Number.isFinite(mp) || mp <= 0) return null;
  const rw = parseFloat(ratioMatch[1] ?? "1");
  const rh = parseFloat(ratioMatch[2] ?? "1");
  if (rw <= 0 || rh <= 0) return null;
  const multRaw = node.inputs.find(
    (i) => !i.isLink && /^(divisible_by|multiple|step|align)$/i.test(i.name),
  )?.valuePreview;
  const mult = multRaw && parseInt(multRaw, 10) > 0 ? parseInt(multRaw, 10) : 32;
  const totalPx = mp * 1024 * 1024;
  const width = Math.max(mult, Math.round(Math.sqrt((totalPx * rw) / rh) / mult) * mult);
  const height = Math.max(mult, Math.round(Math.sqrt((totalPx * rh) / rw) / mult) * mult);
  return { nodeId: node.nodeId, width, height };
}

async function apiJson<T>(url: string, init?: RequestInit): Promise<T> {
  const resp = await fetch(url, init);
  const data = (await resp.json().catch(() => ({}))) as T & { error?: string };
  if (!resp.ok) {
    throw new Error(data?.error || `请求失败 (HTTP ${resp.status})`);
  }
  return data;
}

export function ComfySetupModal({
  open,
  onClose,
  showToast,
}: {
  open: boolean;
  onClose: () => void;
  showToast?: (msg: string) => void;
}) {
  const [status, setStatus] = useState<ComfyStatus | null>(null);
  const [config, setConfig] = useState<ComfyConfig>({
    defaultImageEngine: "muse",
    defaultVideoEngine: "muse",
    comfyuiUrl: "http://127.0.0.1:8188",
    comfyuiDir: "",
    comfyuiAutoLaunch: true,
    comfyuiActiveWorkflows: {},
  });
  const [workflows, setWorkflows] = useState<ComfyWorkflowProfile[]>([]);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  const [importCap, setImportCap] = useState<ComfyCapability>("t2i");
  const [importName, setImportName] = useState("");
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasteJson, setPasteJson] = useState("");
  const [remoteFiles, setRemoteFiles] = useState<string[]>([]);
  const [selectedRemoteFile, setSelectedRemoteFile] = useState("");

  const [editingWfId, setEditingWfId] = useState<string | null>(null);
  const [draftBindings, setDraftBindings] = useState<ComfySlotBindings>({});
  const [draftOverrides, setDraftOverrides] = useState<Record<string, string>>({});
  const [showAllNodes, setShowAllNodes] = useState(false);
  const [hoveredNode, setHoveredNode] = useState<{
    node: ComfyNodeSummary;
    slotKey?: keyof Omit<ComfySlotBindings, "refImages">;
  } | null>(null);
  const [connOpen, setConnOpen] = useState(false);
  const [connKind, setConnKind] = useState<"ssh" | "url">("ssh");
  const [connName, setConnName] = useState("");
  const [connAddr, setConnAddr] = useState("");
  const [connPort, setConnPort] = useState("8188");
  const [connService, setConnService] = useState("");

  const queryClient = useQueryClient();
  const editingWf = workflows.find((w) => w.id === editingWfId) ?? null;

  const refresh = async () => {
    try {
      const [st, cfg, wfs] = await Promise.all([
        apiJson<ComfyStatus>("/comfyui/status"),
        apiJson<ComfyConfig>("/comfyui/config"),
        apiJson<{ workflows: ComfyWorkflowProfile[] }>("/comfyui/workflows"),
      ]);
      setStatus(st);
      setConfig(cfg);
      setWorkflows(Array.isArray(wfs.workflows) ? wfs.workflows : []);
      void queryClient.invalidateQueries({ queryKey: ["comfy-status"] });
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    if (open) {
      setFeedback(null);
      void refresh();
    }
  }, [open]);

  if (!open) return null;

  const saveConfig = async (patch: Partial<ComfyConfig>) => {
    setBusy(true);
    try {
      const next = await apiJson<ComfyConfig>("/comfyui/config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });
      setConfig(next);
      showToast?.("已保存生成与 ComfyUI 设置");
      await refresh();
    } catch (err) {
      setFeedback({ kind: "err", text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  };

  const openMapper = (wf: ComfyWorkflowProfile) => {
    setEditingWfId(wf.id);
    setDraftBindings(wf.bindings);
    setDraftOverrides(wf.modelOverrides ?? {});
    setHoveredNode(null);
  };

  const handleImportJson = async (name: string, capability: ComfyCapability, workflowJson: string) => {
    setBusy(true);
    setFeedback(null);
    try {
      const wf = await apiJson<ComfyWorkflowProfile>("/comfyui/workflows/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, capability, workflowJson }),
      });
      setImportName("");
      await refresh();
      if (wf.status !== "ready") openMapper(wf);
      setFeedback({
        kind: wf.status === "ready" ? "ok" : "err",
        text:
          wf.status === "ready"
            ? `工作流「${wf.name}」扫描成功，已激活！`
            : `工作流「${wf.name}」已导入（未激活：${wf.issues.join("；")}）`,
      });
    } catch (err) {
      setFeedback({ kind: "err", text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  };

  const handleImportFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") {
        void handleImportJson(
          importName.trim() || file.name.replace(/\.json$/i, ""),
          importCap,
          reader.result,
        );
      }
      e.target.value = "";
    };
    reader.readAsText(file);
  };

  const handleRescan = async (id: string, syncDraft = false) => {
    setBusy(true);
    setFeedback(null);
    try {
      const updated = await apiJson<ComfyWorkflowProfile>("/comfyui/workflows/rescan", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id }),
      });
      if (syncDraft || editingWfId === id) {
        setDraftBindings(updated.bindings);
        setDraftOverrides(updated.modelOverrides ?? {});
      }
      await refresh();
      setFeedback({
        kind: updated.status === "ready" ? "ok" : "err",
        text:
          updated.status === "ready"
            ? `「${updated.name}」一键自动映射完成并已激活！`
            : `「${updated.name}」已自动映射（仍缺：${updated.issues.join("；")}）`,
      });
    } catch (err) {
      setFeedback({ kind: "err", text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  };

  const handleSaveMapping = async () => {
    if (!editingWf) return;
    setBusy(true);
    setFeedback(null);
    try {
      const updated = await apiJson<ComfyWorkflowProfile>("/comfyui/workflows/binding", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: editingWf.id,
          capability: editingWf.capability,
          bindings: draftBindings,
          modelOverrides: draftOverrides,
        }),
      });
      if (updated.status === "ready" && !config.comfyuiActiveWorkflows?.[updated.capability]) {
        await saveConfig({
          comfyuiActiveWorkflows: {
            ...config.comfyuiActiveWorkflows,
            [updated.capability]: updated.id,
          },
        });
      } else {
        await refresh();
      }
      setFeedback({
        kind: updated.status === "ready" ? "ok" : "err",
        text:
          updated.status === "ready"
            ? `「${updated.name}」已激活！`
            : `已保存，但仍未激活：${updated.issues.join("；")}`,
      });
      if (updated.status === "ready") setEditingWfId(null);
    } catch (err) {
      setFeedback({ kind: "err", text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  };

  const filterNodesForSlot = (nodes: ComfyNodeSummary[], kind: "text" | "image" | "number") => {
    if (showAllNodes) return nodes;
    return nodes.filter((n) => {
      const ct = n.classType.toLowerCase();
      if (kind === "image") return ct.includes("loadimage") || n.inputs.some((i) => !i.isLink && i.name === "image");
      if (kind === "text") return n.inputs.some((i) => !i.isLink && i.valueType === "string");
      return n.inputs.some((i) => !i.isLink && i.valueType === "number");
    });
  };

  const formatNodeOptionSummary = (n: ComfyNodeSummary): string => {
    const firstVal = n.inputs.find((i) => !i.isLink && i.valuePreview)?.valuePreview ?? "";
    const snippet = firstVal ? ` — "${firstVal.slice(0, 26)}"` : "";
    return `#${n.nodeId} · ${n.title || n.displayName}${snippet}`;
  };

  return (
    <DialogShell
      onClose={onClose}
      title="媒体生成与 ComfyUI 工作流设置（导入 · 自动映射 · 手动校准）"
      wide
    >
      <div className="max-h-[76vh] space-y-4 overflow-y-auto pr-1 text-xs text-[var(--text)]">
        {feedback && (
          <div
            className={`rounded-lg border px-3 py-2 text-xs ${
              feedback.kind === "ok"
                ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
                : "border-rose-500/40 bg-rose-500/10 text-rose-300"
            }`}
          >
            {feedback.text}
          </div>
        )}

        {/* Status Bar */}
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-3 py-2">
          <div className="flex flex-wrap items-center gap-2">
            <span className={`h-2.5 w-2.5 rounded-full ${status?.running ? "bg-[var(--teal)]" : "bg-[var(--dim)]"}`} />
            <span className="font-medium">
              {status?.running ? "已连接" : "未启动（生成时自动拉起）"}
              {status?.freevideoActive ? " · FreeVideo 底座" : ""}
              {status?.vramTotalMb ? ` · VRAM ${Math.round(status.vramTotalMb / 1024)}GB` : ""}
              {status?.managedByUs ? "（托管中）" : ""}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                setFeedback(null);
                try {
                  const st = await apiJson<ComfyStatus>("/comfyui/ensure-running", { method: "POST" });
                  setStatus(st);
                  setFeedback({ kind: "ok", text: `本地 ComfyUI 已就绪（已加载 ${st.nodeCount} 个节点定义）。` });
                } catch (err) {
                  setFeedback({ kind: "err", text: err instanceof Error ? err.message : String(err) });
                } finally {
                  setBusy(false);
                }
              }}
              className="rounded border border-[var(--border)] bg-[var(--accent)] px-2.5 py-1 font-medium text-[var(--accent-ink)] disabled:opacity-50"
            >
              {busy ? "启动/检测中..." : "后台启动并扫描环境"}
            </button>
            <button
              type="button"
              onClick={() => void refresh()}
              className="rounded border border-[var(--border)] px-2 py-1 hover:bg-[var(--hover)]"
            >
              刷新状态
            </button>
            {status?.running && (
              <>
                <button
                  type="button"
                  disabled={busy}
                  onClick={async () => {
                    setBusy(true);
                    try {
                      await apiJson("/comfyui/free-vram", { method: "POST" });
                      await refresh();
                      setFeedback({ kind: "ok", text: "已通知 ComfyUI 卸载模型并释放显存。" });
                    } finally {
                      setBusy(false);
                    }
                  }}
                  className="rounded border border-[var(--border)] px-2 py-1 hover:bg-[var(--hover)]"
                >
                  释放显存
                </button>
                <a
                  href={status.url}
                  target="_blank"
                  rel="noreferrer"
                  className="rounded border border-[var(--border)] px-2 py-1 hover:bg-[var(--hover)]"
                >
                  打开 ComfyUI 画布
                </a>
              </>
            )}
          </div>
        </div>

        {/* Cloud vs Local defaults + Path/URL */}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="space-y-1">
            <span className="block font-medium text-[var(--dim)]">默认生图模式（云 / 本地）</span>
            <CustomSelect
              ariaLabel="默认生图模式（云 / 本地）"
              value={config.defaultImageEngine}
              onChange={(v) => void saveConfig({ defaultImageEngine: v as ComfyConfig["defaultImageEngine"] })}
              className="w-full rounded-md border border-[var(--border)] bg-[var(--surface-2)] px-2.5 py-1.5"
              options={[
                { value: "muse", label: "云生成 (Muse 桥)" },
                { value: "comfyui", label: "本地生成 (ComfyUI)" },
                { value: "agy", label: "本地生成 (Nano Banana · AGY)" },
                { value: "gemini-web", label: "网页生成 (Gemini Web)" },
              ]}
            />
          </div>
          <div className="space-y-1">
            <span className="block font-medium text-[var(--dim)]">默认生视频模式（云 / 本地）</span>
            <CustomSelect
              ariaLabel="默认生视频模式（云 / 本地）"
              value={config.defaultVideoEngine}
              onChange={(v) => void saveConfig({ defaultVideoEngine: v as ComfyConfig["defaultVideoEngine"] })}
              className="w-full rounded-md border border-[var(--border)] bg-[var(--surface-2)] px-2.5 py-1.5"
              options={[
                { value: "muse", label: "云生成 (Muse 桥)" },
                { value: "comfyui", label: "本地生成 (ComfyUI)" },
              ]}
            />
          </div>
          <label className="space-y-1">
            <span className="block font-medium text-[var(--dim)]">
              ComfyUI 根目录（留空自动探测{status?.detectedDir ? `：${status.detectedDir}` : ""}）
            </span>
            <input
              type="text"
              value={config.comfyuiDir}
              onChange={(e) => setConfig((c) => ({ ...c, comfyuiDir: e.target.value }))}
              onBlur={() => void saveConfig({ comfyuiDir: config.comfyuiDir })}
              placeholder={status?.detectedDir || "例如 D:\\ComfyUI_windows_portable"}
              className="w-full rounded-md border border-[var(--border)] bg-[var(--surface-2)] px-2.5 py-1.5 font-mono"
            />
          </label>
          <label className="space-y-1">
            <span className="block font-medium text-[var(--dim)]">ComfyUI 服务地址</span>
            <input
              type="text"
              value={config.comfyuiUrl}
              onChange={(e) => setConfig((c) => ({ ...c, comfyuiUrl: e.target.value }))}
              onBlur={() => void saveConfig({ comfyuiUrl: config.comfyuiUrl })}
              className="w-full rounded-md border border-[var(--border)] bg-[var(--surface-2)] px-2.5 py-1.5 font-mono"
            />
          </label>
        </div>

        {status?.extraModelPaths && status.extraModelPaths.length > 0 && (
          <div className="truncate rounded border border-[var(--border)] bg-[var(--surface-2)] px-3 py-1.5 font-mono text-[11px] text-[var(--dim)]">
            已识别 extra_model_paths.yaml 外部模型目录：{status.extraModelPaths.join(" · ")}
          </div>
        )}

        {/* Multi-device Connections (Local / HTTPS / SSH Tunnel) */}
        <div className="space-y-2 rounded-lg border border-[var(--border)] bg-[var(--surface-2)] p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-medium">
              设备连接
              {status?.connection && (
                <span className="ml-2 font-normal text-[var(--dim)]">
                  当前：{status.connection.name} ({status.connection.address})
                </span>
              )}
            </span>
            <button
              type="button"
              onClick={() => setConnOpen((v) => !v)}
              className="rounded border border-[var(--border)] bg-[var(--surface)] px-2 py-1 hover:bg-[var(--hover)]"
            >
              {connOpen ? "收起" : "添加远程设备 (SSH / HTTPS)"}
            </button>
          </div>
          {status?.connection && status.connection.profiles.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {status.connection.profiles.map((prof) => {
                const active = prof.id === status.connection?.activeProfileId;
                return (
                  <div
                    key={prof.id}
                    className={`flex items-center gap-1.5 rounded border px-2 py-1 ${
                      active ? "border-indigo-400/60 bg-indigo-500/15" : "border-[var(--border)] bg-[var(--surface)]"
                    }`}
                  >
                    <button
                      type="button"
                      disabled={busy}
                      onClick={async () => {
                        setBusy(true);
                        setFeedback(null);
                        try {
                          await apiJson("/comfyui/connections/connect", {
                            method: "POST",
                            headers: { "Content-Type": "application/json" },
                            body: JSON.stringify({ profileId: prof.id }),
                          });
                          await refresh();
                          setFeedback({ kind: "ok", text: `已连接设备「${prof.target.name}」` });
                        } catch (err) {
                          setFeedback({ kind: "err", text: err instanceof Error ? err.message : String(err) });
                        } finally {
                          setBusy(false);
                        }
                      }}
                      className="text-left"
                    >
                      <span className="font-medium">{prof.target.name}</span>
                      <span className="ml-1.5 font-mono text-[10px] text-[var(--dim)]">
                        {prof.target.kind === "ssh"
                          ? `ssh://${prof.target.host}:${prof.target.port}`
                          : prof.target.url}
                      </span>
                    </button>
                    {prof.id !== "local" && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={async () => {
                          setBusy(true);
                          try {
                            await apiJson(`/comfyui/connections/${encodeURIComponent(prof.id)}`, {
                              method: "DELETE",
                            });
                            await refresh();
                          } catch (err) {
                            setFeedback({ kind: "err", text: err instanceof Error ? err.message : String(err) });
                          } finally {
                            setBusy(false);
                          }
                        }}
                        className="text-rose-400 hover:text-rose-300"
                      >
                        ×
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          )}
          {connOpen && (
            <div className="grid grid-cols-1 gap-2 pt-1 sm:grid-cols-6">
              <CustomSelect
                ariaLabel="连接方式"
                value={connKind}
                onChange={(v) => setConnKind(v as "ssh" | "url")}
                className="rounded border border-[var(--border)] bg-[var(--surface)] px-2 py-1"
                options={[
                  { value: "ssh", label: "SSH 隧道" },
                  { value: "url", label: "HTTPS / 本机" },
                ]}
              />
              <input
                type="text"
                value={connName}
                onChange={(e) => setConnName(e.target.value)}
                placeholder="名称（可选）"
                className="rounded border border-[var(--border)] bg-[var(--surface)] px-2 py-1"
              />
              <input
                type="text"
                value={connAddr}
                onChange={(e) => setConnAddr(e.target.value)}
                placeholder={connKind === "ssh" ? "user@host" : "https://..."}
                className="sm:col-span-2 rounded border border-[var(--border)] bg-[var(--surface)] px-2 py-1 font-mono"
              />
              {connKind === "ssh" && (
                <>
                  <input
                    type="number"
                    value={connPort}
                    onChange={(e) => setConnPort(e.target.value)}
                    placeholder="8188"
                    className="rounded border border-[var(--border)] bg-[var(--surface)] px-2 py-1 font-mono"
                  />
                  <input
                    type="text"
                    value={connService}
                    onChange={(e) => setConnService(e.target.value)}
                    placeholder="服务名（可选）"
                    className="rounded border border-[var(--border)] bg-[var(--surface)] px-2 py-1 font-mono"
                  />
                </>
              )}
              <button
                type="button"
                disabled={busy || !connAddr.trim()}
                onClick={async () => {
                  setBusy(true);
                  setFeedback(null);
                  try {
                    const target =
                      connKind === "ssh"
                        ? {
                            kind: "ssh",
                            name: connName.trim() || connAddr.trim(),
                            host: connAddr.trim(),
                            port: Number(connPort) || 8188,
                            ...(connService.trim() && connService.trim().endsWith(".service")
                              ? { service: connService.trim() }
                              : {}),
                          }
                        : {
                            kind: "url",
                            name: connName.trim() || connAddr.trim(),
                            url: connAddr.trim(),
                          };
                    await apiJson("/comfyui/connections/connect", {
                      method: "POST",
                      headers: { "Content-Type": "application/json" },
                      body: JSON.stringify(target),
                    });
                    setConnOpen(false);
                    setConnName("");
                    setConnAddr("");
                    setConnService("");
                    await refresh();
                    setFeedback({ kind: "ok", text: "已连接远程 ComfyUI 设备" });
                  } catch (err) {
                    setFeedback({ kind: "err", text: err instanceof Error ? err.message : String(err) });
                  } finally {
                    setBusy(false);
                  }
                }}
                className="rounded bg-[var(--accent)] px-2.5 py-1 font-medium text-[var(--accent-ink)] disabled:opacity-50"
              >
                连接
              </button>
            </div>
          )}
        </div>

        {/* Import Workflow */}
        <div className="space-y-2 rounded-lg border border-[var(--border)] bg-[var(--surface-2)] p-3">
          <div className="flex flex-wrap items-center gap-2">
            <CustomSelect
              ariaLabel="工作流能力类型"
              value={importCap}
              onChange={(v) => setImportCap(v as ComfyCapability)}
              className="rounded border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5"
              options={(Object.keys(CAPABILITY_LABELS) as ComfyCapability[]).map((cap) => ({
                value: cap,
                label: CAPABILITY_LABELS[cap],
              }))}
            />
            <input
              type="text"
              value={importName}
              onChange={(e) => setImportName(e.target.value)}
              placeholder="工作流名称（可选，默认取文件名）"
              className="min-w-[160px] flex-1 rounded border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5"
            />
            <label className="cursor-pointer rounded bg-[var(--accent)] px-3 py-1.5 font-medium text-[var(--accent-ink)]">
              <span>导入并扫描工作流 (.json)</span>
              <input type="file" accept=".json" className="hidden" onChange={handleImportFile} />
            </label>
            <button
              type="button"
              onClick={() => setPasteOpen((v) => !v)}
              className="rounded border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 hover:bg-[var(--hover)]"
            >
              {pasteOpen ? "收起粘贴框" : "粘贴 JSON"}
            </button>
          </div>

          {pasteOpen && (
            <div className="space-y-2 pt-1">
              <textarea
                rows={4}
                value={pasteJson}
                onChange={(e) => setPasteJson(e.target.value)}
                placeholder="直接粘贴 ComfyUI 工作流 JSON（支持普通画布格式或 API 格式）..."
                className="w-full rounded border border-[var(--border)] bg-[var(--surface)] p-2 font-mono text-[11px]"
              />
              <div className="flex justify-end">
                <button
                  type="button"
                  disabled={busy || !pasteJson.trim()}
                  onClick={async () => {
                    await handleImportJson(importName.trim() || "粘贴的工作流", importCap, pasteJson);
                    setPasteJson("");
                    setPasteOpen(false);
                  }}
                  className="rounded bg-[var(--accent)] px-3 py-1.5 font-medium text-[var(--accent-ink)] disabled:opacity-50"
                >
                  解析并扫描
                </button>
              </div>
            </div>
          )}

          {status?.running && (
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <button
                type="button"
                disabled={busy}
                onClick={async () => {
                  setBusy(true);
                  try {
                    const res = await apiJson<{ files: string[] }>("/comfyui/workflows/remote");
                    setRemoteFiles(res.files || []);
                    const firstFile = res.files?.[0];
                    if (firstFile && !selectedRemoteFile) setSelectedRemoteFile(firstFile);
                    if (!res.files?.length) {
                      setFeedback({ kind: "err", text: "ComfyUI userdata/workflows 中暂无已保存的工作流。" });
                    }
                  } catch (err) {
                    setFeedback({ kind: "err", text: err instanceof Error ? err.message : String(err) });
                  } finally {
                    setBusy(false);
                  }
                }}
                className="rounded border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1 hover:bg-[var(--hover)]"
              >
                读取 ComfyUI 已保存工作流
              </button>
              {remoteFiles.length > 0 && (
                <>
                  <CustomSelect
                    ariaLabel="选择 ComfyUI 已保存工作流"
                    value={selectedRemoteFile}
                    onChange={setSelectedRemoteFile}
                    className="min-w-[180px] flex-1 rounded border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1 font-mono"
                    options={remoteFiles.map((f) => ({ value: f, label: f }))}
                  />
                  <button
                    type="button"
                    disabled={busy || !selectedRemoteFile}
                    onClick={async () => {
                      setBusy(true);
                      setFeedback(null);
                      try {
                        const wf = await apiJson<ComfyWorkflowProfile>("/comfyui/workflows/import-remote", {
                          method: "POST",
                          headers: { "Content-Type": "application/json" },
                          body: JSON.stringify({ filename: selectedRemoteFile, capability: importCap }),
                        });
                        await refresh();
                        if (wf.status !== "ready") openMapper(wf);
                        setFeedback({
                          kind: wf.status === "ready" ? "ok" : "err",
                          text:
                            wf.status === "ready"
                              ? `已从 ComfyUI 导入「${wf.name}」并激活！`
                              : `已导入「${wf.name}」（未激活：${wf.issues.join("；")}）`,
                        });
                      } catch (err) {
                        setFeedback({ kind: "err", text: err instanceof Error ? err.message : String(err) });
                      } finally {
                        setBusy(false);
                      }
                    }}
                    className="rounded bg-[var(--accent)] px-3 py-1 font-medium text-[var(--accent-ink)] disabled:opacity-50"
                  >
                    直接导入并扫描
                  </button>
                </>
              )}
            </div>
          )}
        </div>

        {/* Workflow List */}
        <div className="divide-y divide-[var(--border)] rounded-lg border border-[var(--border)]">
          {workflows.length === 0 ? (
            <div className="p-4 text-center text-[var(--dim)]">
              暂无本地工作流。请点击上方「导入并扫描工作流 (.json)」或「粘贴 JSON」添加 ComfyUI 工作流。
            </div>
          ) : (
            workflows.map((wf) => {
              const isDefault = config.comfyuiActiveWorkflows?.[wf.capability] === wf.id;
              const isReady = wf.status === "ready";
              return (
                <div key={wf.id} className="flex flex-wrap items-center justify-between gap-2 p-3">
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-semibold">{wf.name}</span>
                      <span className="rounded bg-[var(--surface-2)] px-2 py-0.5 text-[11px] text-[var(--dim)]">
                        {CAPABILITY_LABELS[wf.capability]}
                      </span>
                      {isReady ? (
                        <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[11px] font-medium text-emerald-400">
                          已激活
                        </span>
                      ) : (
                        <span className="rounded-full bg-rose-500/15 px-2 py-0.5 text-[11px] font-medium text-rose-400">
                          未激活
                        </span>
                      )}
                      {isDefault && (
                        <span className="rounded-full bg-indigo-500/15 px-2 py-0.5 text-[11px] text-indigo-300">
                          当前默认
                        </span>
                      )}
                      {typeof wf.lastDurationMs === "number" && wf.lastDurationMs > 0 && (
                        <span className="font-mono text-[11px] text-[var(--dim)]">
                          {(wf.lastDurationMs / 1000).toFixed(1)}s
                        </span>
                      )}
                    </div>
                    {!isReady && wf.issues.length > 0 && (
                      <div className="text-[11px] text-rose-400">{wf.issues.join("；")}</div>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    {isReady && !isDefault && (
                      <button
                        type="button"
                        onClick={() =>
                          void saveConfig({
                            comfyuiActiveWorkflows: {
                              ...config.comfyuiActiveWorkflows,
                              [wf.capability]: wf.id,
                            },
                          })
                        }
                        className="rounded border border-[var(--border)] px-2 py-1 hover:bg-[var(--hover)]"
                      >
                        设为默认
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => openMapper(wf)}
                      className="rounded border border-[var(--border)] px-2 py-1 hover:bg-[var(--hover)]"
                    >
                      配置映射
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleRescan(wf.id)}
                      className="rounded border border-[var(--border)] px-2 py-1 hover:bg-[var(--hover)] disabled:opacity-50"
                    >
                      自动映射
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        await apiJson("/comfyui/workflows/delete", {
                          method: "POST",
                          headers: { "Content-Type": "application/json" },
                          body: JSON.stringify({ id: wf.id }),
                        });
                        if (editingWfId === wf.id) setEditingWfId(null);
                        await refresh();
                      }}
                      className="rounded border border-[var(--border)] px-2 py-1 text-rose-400 hover:bg-rose-500/10"
                    >
                      删除
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* Manual Mapping & Hover Preview Drawer */}
        {editingWf && (
          <div className="space-y-3 rounded-lg border border-indigo-500/40 bg-indigo-500/5 p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="font-semibold">节点映射校准 · {editingWf.name}</div>
                <div className="text-[11px] text-[var(--dim)]">
                  鼠标悬停或点击候选节点可在右侧预览节点端口与参数，点击右侧字段可直接绑定。
                </div>
              </div>
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleRescan(editingWf.id, true)}
                  className="rounded bg-[var(--accent)] px-2.5 py-1 font-medium text-[var(--accent-ink)] disabled:opacity-50"
                >
                  一键自动映射
                </button>
                <label className="flex cursor-pointer items-center gap-1.5 text-[11px]">
                  <input
                    type="checkbox"
                    checked={showAllNodes}
                    onChange={(e) => setShowAllNodes(e.target.checked)}
                  />
                  <span>显示全部节点（{editingWf.nodes.length}）</span>
                </label>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
              <div className="space-y-2.5 lg:col-span-7">
                {SLOT_DEFS.filter((s) => s.capabilities.includes(editingWf.capability)).map((slot) => {
                  const cur = draftBindings[slot.key] as ComfyBindingTarget | undefined;
                  const candidates = filterNodesForSlot(editingWf.nodes, slot.filterKind);
                  const selectedVal = cur ? `${cur.nodeId}::${cur.input}` : "";

                  return (
                    <div key={slot.key} className="space-y-1.5 rounded border border-[var(--border)] bg-[var(--surface)] p-2.5">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-medium">{slot.label}</span>
                        {cur && (
                          <button
                            type="button"
                            onClick={() => setDraftBindings((prev) => ({ ...prev, [slot.key]: undefined }))}
                            className="text-[11px] text-rose-400 hover:underline"
                          >
                            清除
                          </button>
                        )}
                      </div>

                      <CustomSelect
                        ariaLabel={`${slot.label} 节点输入映射`}
                        value={selectedVal}
                        onChange={(v) => {
                          if (!v) {
                            setDraftBindings((prev) => ({ ...prev, [slot.key]: undefined }));
                            return;
                          }
                          const [nodeId, input] = v.split("::");
                          setDraftBindings((prev) => ({
                            ...prev,
                            [slot.key]: { nodeId, input, mode: "manual" },
                          }));
                        }}
                        className="w-full rounded border border-[var(--border)] bg-[var(--surface-2)] px-2 py-1.5 font-mono"
                        options={[
                          { value: "", label: "-- 未绑定 --" },
                          ...candidates.flatMap((n) =>
                            n.inputs
                              .filter((i) => !i.isLink)
                              .map((i) => ({
                                value: `${n.nodeId}::${i.name}`,
                                label: `${formatNodeOptionSummary(n)} [${i.name}]`,
                              })),
                          ),
                        ]}
                      />

                      <div className="flex flex-wrap gap-1">
                        {candidates.map((n) => (
                          <button
                            key={n.nodeId}
                            type="button"
                            onMouseEnter={() => setHoveredNode({ node: n, slotKey: slot.key })}
                            onClick={() => setHoveredNode({ node: n, slotKey: slot.key })}
                            className={`rounded border px-2 py-0.5 text-[11px] ${
                              hoveredNode?.node.nodeId === n.nodeId
                                ? "border-indigo-500 bg-indigo-600 text-white"
                                : "border-[var(--border)] bg-[var(--surface-2)] text-[var(--dim)] hover:bg-[var(--hover)]"
                            }`}
                          >
                            #{n.nodeId} {n.title || n.displayName}
                          </button>
                        ))}
                      </div>

                      {(slot.key === "width" || slot.key === "height") && !cur && (() => {
                        const derived = deriveResolutionFromRatioNode(editingWf.nodes, draftBindings.ratio);
                        if (!derived) return null;
                        const dim = slot.key === "width" ? derived.width : derived.height;
                        return (
                          <div className="rounded border border-emerald-500/30 bg-emerald-500/10 px-2 py-1 text-[11px] text-emerald-300">
                            已由 #{derived.nodeId}（宽高比 + 百万像素）自动输出：{dim}px（{derived.width} × {derived.height}，无需单独绑定）
                          </div>
                        );
                      })()}
                    </div>
                  );
                })}

                {editingWf.modelFields.length > 0 && (
                  <div className="space-y-2 rounded border border-[var(--border)] bg-[var(--surface)] p-2.5">
                    <div className="font-medium">本机模型文件校准</div>
                    {editingWf.modelFields.map((mf) => {
                      const key = `${mf.nodeId}.${mf.input}`;
                      return (
                        <div key={key} className="space-y-1">
                          <div className="flex items-center justify-between text-[11px]">
                            <span className="font-mono text-[var(--dim)]">
                              #{mf.nodeId} {mf.classType}.{mf.input}
                            </span>
                            <span className={mf.exists ? "text-emerald-400" : "text-rose-400"}>
                              {mf.exists ? "本机已找到" : "未找到，请重选"}
                            </span>
                          </div>
                          <CustomSelect
                            ariaLabel={`${mf.classType}.${mf.input} 模型选择`}
                            value={draftOverrides[key] ?? mf.currentModel}
                            onChange={(v) =>
                              setDraftOverrides((prev) => ({ ...prev, [key]: v }))
                            }
                            className="w-full rounded border border-[var(--border)] bg-[var(--surface-2)] px-2 py-1 font-mono"
                            options={
                              mf.options.length === 0
                                ? [{ value: mf.currentModel, label: mf.currentModel }]
                                : mf.options.map((opt) => ({ value: opt, label: opt }))
                            }
                          />
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              <div className="lg:col-span-5">
                <div className="sticky top-2 space-y-2">
                  <div className="font-medium text-[var(--dim)]">ComfyUI 节点样式预览</div>
                  {hoveredNode ? (
                    <ComfyNodeHoverCard
                      node={hoveredNode.node}
                      comfyUrl={config.comfyuiUrl}
                      onSelectInput={(nodeId, inputName) => {
                        if (!hoveredNode.slotKey) return;
                        setDraftBindings((prev) => ({
                          ...prev,
                          [hoveredNode.slotKey!]: { nodeId, input: inputName, mode: "manual" },
                        }));
                      }}
                    />
                  ) : (
                    <div className="flex h-44 items-center justify-center rounded-lg border border-dashed border-[var(--border)] bg-[var(--surface)] p-4 text-center text-[var(--dim)]">
                      鼠标悬停或点击左侧任意节点标签，这里会显示该节点在 ComfyUI 中的端口、连线和当前参数值。
                    </div>
                  )}
                </div>
              </div>
            </div>

            {editingWf.status !== "ready" && editingWf.issues.length > 0 && (
              <div className="rounded border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-rose-300">
                未激活原因：{editingWf.issues.join("；")}
              </div>
            )}

            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setEditingWfId(null)}
                className="rounded border border-[var(--border)] px-3 py-1.5 hover:bg-[var(--hover)]"
              >
                取消
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleSaveMapping()}
                className="rounded bg-[var(--accent)] px-3 py-1.5 font-medium text-[var(--accent-ink)] disabled:opacity-50"
              >
                保存并校验激活状态
              </button>
            </div>
          </div>
        )}
      </div>
    </DialogShell>
  );
}
