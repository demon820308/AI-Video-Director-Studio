import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  FolderSearch,
  Play,
  Plus,
  RefreshCw,
  Save,
  SlidersHorizontal,
  Trash2,
  Upload,
} from 'lucide-react';
import type {
  ComfyBindingTarget,
  ComfyConnectionsSnapshot,
  ComfyConnectionTarget,
  ComfyNodeSummary,
  ComfySlotBindings,
  ComfyStatus,
  ComfyWorkflowCapability,
  ComfyWorkflowProfile,
  MediaConfig,
} from '../types/studio';
import { mediaClient } from '../lib/mediaClient';
import { ComfyNodeHoverCard } from './ComfyNodeHoverCard';

interface ComfyWorkflowSectionProps {
  config: MediaConfig;
  comfyStatus: ComfyStatus | null;
  workflows: ComfyWorkflowProfile[];
  onSaveConfig: (next: MediaConfig) => Promise<void>;
  onRefresh: () => Promise<void>;
  onFeedback: (fb: { kind: 'ok' | 'err'; text: string } | null) => void;
}

const CAPABILITY_LABELS: Record<ComfyWorkflowCapability, string> = {
  t2i: '文生图 (t2i)',
  i2i: '图生图 / 垫图 (i2i)',
  i2v: '图生视频 (i2v)',
  fl2v: '首尾帧视频 (fl2v)',
};

const DURATION_TRANSFORM_OPTIONS: Array<{ value: string; label: string }> = [
  { value: '', label: '直接传入秒数 (默认)' },
  { value: 'seconds_to_frames', label: '秒数转帧数 (seconds_to_frames)' },
  { value: 'seconds_to_frames_plus_one', label: '秒数转帧数+1 (Wan 等 4n+1 模型)' },
];

const SLOT_DEFS: Array<{
  key: keyof Omit<ComfySlotBindings, 'refImages'>;
  label: string;
  filterKind: 'text' | 'image' | 'number';
  capabilities: ComfyWorkflowCapability[];
}> = [
  { key: 'prompt', label: '提示词 (prompt) *', filterKind: 'text', capabilities: ['t2i', 'i2i', 'i2v', 'fl2v'] },
  { key: 'negative', label: '反向提示词 (negative)', filterKind: 'text', capabilities: ['t2i', 'i2i', 'i2v', 'fl2v'] },
  { key: 'firstFrame', label: '首帧 / 参考图 (first_frame) *', filterKind: 'image', capabilities: ['i2i', 'i2v', 'fl2v'] },
  { key: 'lastFrame', label: '尾帧 (last_frame) *', filterKind: 'image', capabilities: ['fl2v'] },
  { key: 'seed', label: '随机种子 (seed)', filterKind: 'number', capabilities: ['t2i', 'i2i', 'i2v', 'fl2v'] },
  { key: 'steps', label: '采样步数 (steps)', filterKind: 'number', capabilities: ['t2i', 'i2i', 'i2v', 'fl2v'] },
  { key: 'width', label: '宽度 (width)', filterKind: 'number', capabilities: ['t2i', 'i2i', 'i2v', 'fl2v'] },
  { key: 'height', label: '高度 (height)', filterKind: 'number', capabilities: ['t2i', 'i2i', 'i2v', 'fl2v'] },
  { key: 'ratio', label: '宽高比 (ratio)', filterKind: 'text', capabilities: ['t2i', 'i2i', 'i2v', 'fl2v'] },
  { key: 'duration', label: '时长 / 帧数 (duration)', filterKind: 'number', capabilities: ['i2v', 'fl2v'] },
];

function deriveResolutionFromRatioNode(
  nodes: ComfyNodeSummary[],
  ratioTarget?: ComfyBindingTarget,
): { nodeId: string; width: number; height: number } | null {
  if (!ratioTarget) return null;
  const node = nodes.find((n) => n.nodeId === ratioTarget.nodeId);
  if (!node) return null;
  const ratioRaw = node.inputs.find((i) => i.name === ratioTarget.input && !i.isLink)?.valuePreview ?? '';
  const mpRaw = node.inputs.find(
    (i) => !i.isLink && /^(megapixel|megapixels|mp)$/i.test(i.name),
  )?.valuePreview;
  if (!mpRaw) return null;
  const mp = parseFloat(mpRaw);
  const ratioMatch = ratioRaw.match(/(\d+(?:\.\d+)?)\s*:\s*(\d+(?:\.\d+)?)/);
  if (!ratioMatch || !Number.isFinite(mp) || mp <= 0) return null;
  const rw = parseFloat(ratioMatch[1]);
  const rh = parseFloat(ratioMatch[2]);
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

export function ComfyWorkflowSection({
  config,
  comfyStatus,
  workflows,
  onSaveConfig,
  onRefresh,
  onFeedback,
}: ComfyWorkflowSectionProps) {
  const [busy, setBusy] = useState(false);
  const [dirDraft, setDirDraft] = useState(config.comfyuiDir);
  const [urlDraft, setUrlDraft] = useState(config.comfyuiUrl);
  const [capFilter, setCapFilter] = useState<'all' | ComfyWorkflowCapability>('all');
  const [importCap, setImportCap] = useState<ComfyWorkflowCapability>('t2i');
  const [importName, setImportName] = useState('');
  const [editingWfId, setEditingWfId] = useState<string | null>(null);
  const [draftCap, setDraftCap] = useState<ComfyWorkflowCapability>('t2i');
  const [draftBindings, setDraftBindings] = useState<ComfySlotBindings>({});
  const [draftOverrides, setDraftOverrides] = useState<Record<string, string>>({});
  const [showAllNodes, setShowAllNodes] = useState(false);
  const [remoteFiles, setRemoteFiles] = useState<string[]>([]);
  const [selectedRemoteFile, setSelectedRemoteFile] = useState('');
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasteJson, setPasteJson] = useState('');
  const [refCandidateVal, setRefCandidateVal] = useState('');
  const [hoveredNode, setHoveredNode] = useState<{
    node: ComfyNodeSummary;
    slotKey?: keyof Omit<ComfySlotBindings, 'refImages'>;
  } | null>(null);
  const [connections, setConnections] = useState<ComfyConnectionsSnapshot | null>(comfyStatus?.connection ?? null);
  const [addConnOpen, setAddConnOpen] = useState(false);
  const [connKind, setConnKind] = useState<'ssh' | 'url'>('ssh');
  const [connName, setConnName] = useState('');
  const [connAddress, setConnAddress] = useState('');
  const [connPort, setConnPort] = useState('8188');
  const [connService, setConnService] = useState('');

  useEffect(() => {
    setDirDraft(config.comfyuiDir);
    setUrlDraft(config.comfyuiUrl);
  }, [config.comfyuiDir, config.comfyuiUrl]);

  useEffect(() => {
    if (comfyStatus?.connection) {
      setConnections(comfyStatus.connection);
    } else {
      void mediaClient.getComfyuiConnections().then(setConnections).catch(() => {});
    }
  }, [comfyStatus?.connection]);

  const editingWf = workflows.find((w) => w.id === editingWfId) ?? null;
  const serverDirty = dirDraft.trim() !== config.comfyuiDir || (urlDraft.trim() || 'http://127.0.0.1:8188') !== config.comfyuiUrl;

  const commitServerConfig = async (overrideDir?: string, overrideUrl?: string) => {
    const nextDir = (overrideDir ?? dirDraft).trim();
    const nextUrl = (overrideUrl ?? urlDraft).trim() || 'http://127.0.0.1:8188';
    if (nextDir === config.comfyuiDir && nextUrl === config.comfyuiUrl) return;
    await onSaveConfig({ ...config, comfyuiDir: nextDir, comfyuiUrl: nextUrl });
  };

  const handleImportFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = async () => {
      if (typeof reader.result !== 'string') return;
      setBusy(true);
      onFeedback(null);
      try {
        const wf = await mediaClient.importComfyuiWorkflow(
          importName.trim() || file.name.replace(/\.json$/i, ''),
          importCap,
          reader.result,
        );
        setImportName('');
        if (wf.status === 'ready' && !config.comfyuiActiveWorkflows?.[wf.capability]) {
          await onSaveConfig({
            ...config,
            comfyuiActiveWorkflows: {
              ...config.comfyuiActiveWorkflows,
              [wf.capability]: wf.id,
            },
          });
        }
        await onRefresh();
        if (wf.status !== 'ready') {
          setEditingWfId(wf.id);
          setDraftCap(wf.capability);
          setDraftBindings(wf.bindings);
          setDraftOverrides(wf.modelOverrides ?? {});
        }
        onFeedback({
          kind: wf.status === 'ready' ? 'ok' : 'err',
          text:
            wf.status === 'ready'
              ? `工作流「${wf.name}」扫描成功，已激活！`
              : `工作流「${wf.name}」已导入（未激活：${wf.issues.join('；')}）`,
        });
      } catch (err) {
        onFeedback({ kind: 'err', text: err instanceof Error ? err.message : String(err) });
      } finally {
        setBusy(false);
        e.target.value = '';
      }
    };
    reader.readAsText(file);
  };

  const openMapper = (wf: ComfyWorkflowProfile) => {
    setEditingWfId(wf.id);
    setDraftCap(wf.capability);
    setDraftBindings(wf.bindings);
    setDraftOverrides(wf.modelOverrides ?? {});
    setRefCandidateVal('');
    setHoveredNode(null);
  };

  const handleSaveMapping = async () => {
    if (!editingWf) return;
    setBusy(true);
    onFeedback(null);
    try {
      const prevCap = editingWf.capability;
      const updated = await mediaClient.saveComfyuiWorkflowBinding(
        editingWf.id,
        draftCap,
        draftBindings,
        draftOverrides,
      );
      const nextActive = { ...config.comfyuiActiveWorkflows };
      let activeChanged = false;
      if (prevCap !== updated.capability && nextActive[prevCap] === updated.id) {
        delete nextActive[prevCap];
        activeChanged = true;
      }
      if (updated.status === 'ready' && !nextActive[updated.capability]) {
        nextActive[updated.capability] = updated.id;
        activeChanged = true;
      }
      if (activeChanged) {
        await onSaveConfig({ ...config, comfyuiActiveWorkflows: nextActive });
      }
      await onRefresh();
      onFeedback({
        kind: updated.status === 'ready' ? 'ok' : 'err',
        text:
          updated.status === 'ready'
            ? `「${updated.name}」已激活！`
            : `已保存，但仍未激活：${updated.issues.join('；')}`,
      });
      if (updated.status === 'ready') setEditingWfId(null);
    } catch (err) {
      onFeedback({ kind: 'err', text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  };

  const filterNodesForSlot = (nodes: ComfyNodeSummary[], kind: 'text' | 'image' | 'number') => {
    if (showAllNodes) return nodes;
    return nodes.filter((n) => {
      const ct = n.classType.toLowerCase();
      if (kind === 'image') return ct.includes('loadimage') || n.inputs.some((i) => !i.isLink && i.name === 'image');
      if (kind === 'text') return n.inputs.some((i) => !i.isLink && i.valueType === 'string');
      return n.inputs.some((i) => !i.isLink && i.valueType === 'number');
    });
  };

  const formatNodeOptionSummary = (n: ComfyNodeSummary): string => {
    const firstVal = n.inputs.find((i) => !i.isLink && i.valuePreview)?.valuePreview ?? '';
    const snippet = firstVal ? ` — "${firstVal.slice(0, 26)}"` : '';
    return `#${n.nodeId} · ${n.title || n.displayName}${snippet}`;
  };

  const vramText = (() => {
    if (!comfyStatus?.vramTotalMb) return '';
    const totalGb = (comfyStatus.vramTotalMb / 1024).toFixed(comfyStatus.vramTotalMb % 1024 === 0 ? 0 : 1);
    if (typeof comfyStatus.vramFreeMb === 'number') {
      const freeGb = (comfyStatus.vramFreeMb / 1024).toFixed(1);
      return ` · VRAM ${freeGb}/${totalGb}GB`;
    }
    return ` · VRAM ${totalGb}GB`;
  })();

  const stateBadge = comfyStatus?.running ? (
    <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 text-xs">
      <CheckCircle2 className="h-3.5 w-3.5" />
      <span>
        已连接{comfyStatus.freevideoActive ? ' · FreeVideo 底座' : ''}
        {vramText}
        {comfyStatus.managedByUs ? '（托管中）' : ''}
      </span>
    </span>
  ) : (
    <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-amber-50 text-amber-800 border border-amber-200 text-xs">
      <AlertTriangle className="h-3.5 w-3.5" />
      <span>{config.comfyuiAutoLaunch ? '未启动（生成时自动拉起）' : '未启动（需手动启动）'}</span>
    </span>
  );

  const visibleWorkflows = capFilter === 'all' ? workflows : workflows.filter((w) => w.capability === capFilter);

  return (
    <div className="bg-white border border-[#E2E8F0] rounded-lg p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold text-[#111827]">
            ComfyUI 引擎（本机自动拉起 · 远程 HTTPS / SSH 隧道 · 零配置工作流映射）
          </h2>
          <p className="text-xs text-[#64748B] mt-0.5">
            支持普通画布 JSON 与 API JSON；使用 <code className="font-mono">@prompt</code>{' '}
            <code className="font-mono">@first_frame</code> 等节点标题即可零配置激活（与 YoYo 画布共用同一执行层与工作流）。
          </p>
        </div>
        {stateBadge}
      </div>

      {/* Multi-device Connections (Local / Remote HTTPS / SSH Tunnel) */}
      <div className="rounded-md border border-[#E2E8F0] bg-[#F8FAFC] p-3 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="text-xs font-medium text-[#1E293B]">
            生成设备连接
            {connections && (
              <span className="ml-2 font-normal text-[#64748B]">
                当前：{connections.name} ({connections.kind === 'ssh' ? `SSH ${connections.address}` : connections.address})
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={() => setAddConnOpen((v) => !v)}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-[#DCE1E8] bg-white text-xs text-[#334155] hover:bg-[#F1F5F9]"
          >
            <Plus className="h-3 w-3" />
            <span>{addConnOpen ? '收起远程配置' : '添加远程设备 (SSH / HTTPS)'}</span>
          </button>
        </div>

        {connections && connections.profiles.length > 0 && (
          <div className="flex flex-wrap gap-2">
            {connections.profiles.map((prof) => {
              const active = prof.id === connections.activeProfileId;
              const sub =
                prof.target.kind === 'ssh'
                  ? `ssh://${prof.target.host}:${prof.target.port}`
                  : prof.target.url;
              const canStartRemote =
                prof.target.kind === 'ssh' &&
                Boolean(prof.target.service) &&
                Boolean(prof.device?.startup?.allowed);
              return (
                <div
                  key={prof.id}
                  className={`flex items-center gap-2 rounded-md border px-2.5 py-1.5 text-xs ${
                    active
                      ? 'border-indigo-300 bg-indigo-50 text-indigo-950'
                      : 'border-[#DCE1E8] bg-white text-[#334155]'
                  }`}
                >
                  <button
                    type="button"
                    disabled={busy}
                    onClick={async () => {
                      setBusy(true);
                      onFeedback(null);
                      try {
                        const snap = await mediaClient.connectComfyuiTarget({ profileId: prof.id });
                        setConnections(snap);
                        await onRefresh();
                        onFeedback({ kind: 'ok', text: `已连接设备「${prof.target.name}」` });
                      } catch (err) {
                        onFeedback({ kind: 'err', text: err instanceof Error ? err.message : String(err) });
                      } finally {
                        setBusy(false);
                      }
                    }}
                    className="text-left"
                  >
                    <div className="font-medium flex items-center gap-1.5">
                      <span>{prof.target.name}</span>
                      {active && (
                        <span className="text-[10px] px-1.5 py-0.2 rounded bg-indigo-600 text-white">
                          当前
                        </span>
                      )}
                      {prof.serviceState === 'recovering' && (
                        <span className="text-[10px] text-amber-700">恢复中</span>
                      )}
                    </div>
                    <div className="text-[11px] font-mono text-[#64748B] truncate max-w-[240px]">
                      {sub}
                      {prof.device?.gpu?.devices?.[0]
                        ? ` · ${prof.device.gpu.devices[0].name} (${Math.round(prof.device.gpu.devices[0].freeMiB / 1024)}GB空)`
                        : ''}
                    </div>
                  </button>
                  {canStartRemote && prof.target.kind === 'ssh' && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={async () => {
                        setBusy(true);
                        onFeedback(null);
                        try {
                          const snap = await mediaClient.startRemoteComfyuiService(
                            prof.target as Extract<ComfyConnectionTarget, { kind: 'ssh' }>,
                          );
                          setConnections(snap);
                          await onRefresh();
                          onFeedback({ kind: 'ok', text: `远程服务「${prof.target.name}」已启动并连接` });
                        } catch (err) {
                          onFeedback({ kind: 'err', text: err instanceof Error ? err.message : String(err) });
                        } finally {
                          setBusy(false);
                        }
                      }}
                      className="px-2 py-0.5 rounded bg-[#18181B] text-white text-[11px]"
                    >
                      远程启动
                    </button>
                  )}
                  {prof.id !== 'local' && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={async () => {
                        setBusy(true);
                        try {
                          const snap = await mediaClient.deleteComfyuiConnection(prof.id);
                          setConnections(snap);
                          await onRefresh();
                        } catch (err) {
                          onFeedback({ kind: 'err', text: err instanceof Error ? err.message : String(err) });
                        } finally {
                          setBusy(false);
                        }
                      }}
                      className="text-[#94A3B8] hover:text-rose-600"
                      title="删除设备"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {addConnOpen && (
          <div className="grid grid-cols-1 md:grid-cols-12 gap-2 pt-1 border-t border-[#E2E8F0]">
            <select
              value={connKind}
              onChange={(e) => setConnKind(e.target.value as 'ssh' | 'url')}
              className="md:col-span-2 px-2 py-1.5 text-xs rounded border border-[#DCE1E8] bg-white"
            >
              <option value="ssh">SSH 隧道</option>
              <option value="url">HTTPS / 本机地址</option>
            </select>
            <input
              type="text"
              value={connName}
              onChange={(e) => setConnName(e.target.value)}
              placeholder="设备别名（可选）"
              className="md:col-span-2 px-2.5 py-1.5 text-xs rounded border border-[#DCE1E8] bg-white"
            />
            <input
              type="text"
              value={connAddress}
              onChange={(e) => setConnAddress(e.target.value)}
              placeholder={connKind === 'ssh' ? 'user@host 或 SSH 别名' : 'https://comfy.example.com'}
              className="md:col-span-4 px-2.5 py-1.5 text-xs rounded border border-[#DCE1E8] bg-white font-mono"
            />
            {connKind === 'ssh' && (
              <>
                <input
                  type="number"
                  value={connPort}
                  onChange={(e) => setConnPort(e.target.value)}
                  placeholder="8188"
                  className="md:col-span-1 px-2 py-1.5 text-xs rounded border border-[#DCE1E8] bg-white font-mono"
                />
                <input
                  type="text"
                  value={connService}
                  onChange={(e) => setConnService(e.target.value)}
                  placeholder="systemd服务名（可选）"
                  className="md:col-span-2 px-2 py-1.5 text-xs rounded border border-[#DCE1E8] bg-white font-mono"
                />
              </>
            )}
            <button
              type="button"
              disabled={busy || !connAddress.trim()}
              onClick={async () => {
                setBusy(true);
                onFeedback(null);
                try {
                  const target: ComfyConnectionTarget =
                    connKind === 'ssh'
                      ? {
                          kind: 'ssh',
                          name: connName.trim() || connAddress.trim(),
                          host: connAddress.trim(),
                          port: Number(connPort) || 8188,
                          ...(connService.trim() ? { service: connService.trim() } : {}),
                        }
                      : {
                          kind: 'url',
                          name: connName.trim() || connAddress.trim(),
                          url: connAddress.trim(),
                        };
                  const snap = await mediaClient.connectComfyuiTarget(target);
                  setConnections(snap);
                  setAddConnOpen(false);
                  setConnName('');
                  setConnAddress('');
                  setConnService('');
                  await onRefresh();
                  onFeedback({ kind: 'ok', text: `已连接「${snap.name}」` });
                } catch (err) {
                  onFeedback({ kind: 'err', text: err instanceof Error ? err.message : String(err) });
                } finally {
                  setBusy(false);
                }
              }}
              className="md:col-span-1 px-3 py-1.5 rounded bg-[#18181B] text-white text-xs hover:bg-[#27272A] disabled:opacity-50"
            >
              连接
            </button>
          </div>
        )}
      </div>

      {/* ComfyUI Path & Launch */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        <div>
          <div className="flex items-center justify-between gap-2 mb-1">
            <label className="block text-xs font-medium text-[#475569]">
              ComfyUI 根目录（留空自动探测{comfyStatus?.detectedDir ? `：${comfyStatus.detectedDir}` : ''}）
            </label>
            {comfyStatus?.detectedDir && dirDraft.trim() !== comfyStatus.detectedDir && (
              <button
                type="button"
                onClick={() => {
                  setDirDraft(comfyStatus.detectedDir!);
                  void commitServerConfig(comfyStatus.detectedDir!, urlDraft);
                }}
                className="text-[11px] text-indigo-600 hover:underline shrink-0"
              >
                填入探测目录
              </button>
            )}
          </div>
          <input
            type="text"
            value={dirDraft}
            onChange={(e) => setDirDraft(e.target.value)}
            onBlur={() => void commitServerConfig()}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void commitServerConfig();
            }}
            placeholder={comfyStatus?.detectedDir || '例如：D:\\ComfyUI_windows_portable'}
            className="w-full px-3 py-2 text-xs rounded-md border border-[#DCE1E8] font-mono"
          />
        </div>
        <div>
          <label className="block text-xs font-medium text-[#475569] mb-1">ComfyUI 服务地址</label>
          <input
            type="text"
            value={urlDraft}
            onChange={(e) => setUrlDraft(e.target.value)}
            onBlur={() => void commitServerConfig()}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void commitServerConfig();
            }}
            placeholder="http://127.0.0.1:8188"
            className="w-full px-3 py-2 text-xs rounded-md border border-[#DCE1E8] font-mono"
          />
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <label className="inline-flex items-center gap-2 text-xs text-[#334155] cursor-pointer">
          <input
            type="checkbox"
            checked={config.comfyuiAutoLaunch}
            onChange={(e) => void onSaveConfig({ ...config, comfyuiAutoLaunch: e.target.checked })}
          />
          <span>生成时若 ComfyUI 未运行，自动在后台拉起</span>
        </label>
        {serverDirty && (
          <button
            type="button"
            onClick={() => void commitServerConfig()}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-[#18181B] text-white text-xs hover:bg-[#27272A]"
          >
            <Save className="h-3 w-3" />
            <span>保存目录与地址</span>
          </button>
        )}
      </div>

      {comfyStatus?.message && !comfyStatus.running && (
        <div className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded px-3 py-1.5">
          环境状态：{comfyStatus.message}
        </div>
      )}

      {comfyStatus?.extraModelPaths && comfyStatus.extraModelPaths.length > 0 && (
        <div className="text-[11px] text-[#475569] bg-[#F8FAFC] border border-[#E2E8F0] rounded px-3 py-1.5 font-mono truncate">
          已识别 extra_model_paths.yaml 外部模型目录：{comfyStatus.extraModelPaths.join(' · ')}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            onFeedback(null);
            try {
              const st = await mediaClient.ensureComfyuiRunning();
              await onRefresh();
              onFeedback({ kind: 'ok', text: `本地 ComfyUI 已就绪（已加载 ${st.nodeCount} 个节点定义）。` });
            } catch (err) {
              onFeedback({ kind: 'err', text: err instanceof Error ? err.message : String(err) });
            } finally {
              setBusy(false);
            }
          }}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#18181B] text-white text-xs hover:bg-[#27272A] disabled:opacity-50"
        >
          <Play className="h-3.5 w-3.5" />
          <span>{busy ? '启动/检测中...' : '后台启动并扫描环境'}</span>
        </button>
        <button
          type="button"
          onClick={() => void onRefresh()}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[#DCE1E8] text-xs text-[#334155] hover:bg-[#F8FAFC]"
        >
          <RefreshCw className="h-3.5 w-3.5" />
          <span>刷新状态</span>
        </button>
        {comfyStatus?.running && (
          <>
            <button
              type="button"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                try {
                  await mediaClient.freeComfyuiVram();
                  await onRefresh();
                  onFeedback({ kind: 'ok', text: '已通知 ComfyUI 卸载模型并释放显存。' });
                } catch (err) {
                  onFeedback({ kind: 'err', text: err instanceof Error ? err.message : String(err) });
                } finally {
                  setBusy(false);
                }
              }}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-md border border-[#DCE1E8] text-xs text-[#334155] hover:bg-[#F8FAFC] disabled:opacity-50"
            >
              <span>释放显存</span>
            </button>
            <a
              href={comfyStatus.url}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-md border border-[#DCE1E8] text-xs text-[#334155] hover:bg-[#F8FAFC]"
            >
              <ExternalLink className="h-3.5 w-3.5" />
              <span>打开 ComfyUI 画布</span>
            </a>
          </>
        )}
      </div>

      {/* Import Workflow */}
      <div className="flex flex-wrap items-center gap-2 bg-[#F8FAFC] border border-[#E2E8F0] rounded-md p-3">
        <select
          value={importCap}
          onChange={(e) => setImportCap(e.target.value as ComfyWorkflowCapability)}
          className="px-2.5 py-1.5 text-xs rounded border border-[#DCE1E8] bg-white"
        >
          {(Object.keys(CAPABILITY_LABELS) as ComfyWorkflowCapability[]).map((cap) => (
            <option key={cap} value={cap}>
              {CAPABILITY_LABELS[cap]}
            </option>
          ))}
        </select>
        <input
          type="text"
          value={importName}
          onChange={(e) => setImportName(e.target.value)}
          placeholder="工作流名称（可选，默认取文件名）"
          className="flex-1 min-w-[180px] px-2.5 py-1.5 text-xs rounded border border-[#DCE1E8] bg-white"
        />
        <label className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-[#18181B] text-white text-xs cursor-pointer hover:bg-[#27272A]">
          <Upload className="h-3.5 w-3.5" />
          <span>导入并扫描工作流 (.json)</span>
          <input type="file" accept=".json" className="hidden" onChange={handleImportFile} />
        </label>
        <button
          type="button"
          onClick={() => setPasteOpen((v) => !v)}
          className="px-3 py-1.5 rounded border border-[#DCE1E8] bg-white text-xs text-[#334155] hover:bg-[#F1F5F9]"
        >
          {pasteOpen ? '收起粘贴框' : '粘贴 JSON'}
        </button>
      </div>

      {pasteOpen && (
        <div className="bg-[#F8FAFC] border border-[#E2E8F0] rounded-md p-3 space-y-2">
          <textarea
            rows={4}
            value={pasteJson}
            onChange={(e) => setPasteJson(e.target.value)}
            placeholder="直接粘贴 ComfyUI 工作流 JSON（画布格式或 API 格式）..."
            className="w-full px-2.5 py-2 text-xs rounded border border-[#DCE1E8] bg-white font-mono"
          />
          <div className="flex justify-end">
            <button
              type="button"
              disabled={busy || !pasteJson.trim()}
              onClick={async () => {
                setBusy(true);
                onFeedback(null);
                try {
                  const wf = await mediaClient.importComfyuiWorkflow(
                    importName.trim() || '粘贴的工作流',
                    importCap,
                    pasteJson,
                  );
                  setImportName('');
                  setPasteJson('');
                  setPasteOpen(false);
                  if (wf.status === 'ready' && !config.comfyuiActiveWorkflows?.[wf.capability]) {
                    await onSaveConfig({
                      ...config,
                      comfyuiActiveWorkflows: {
                        ...config.comfyuiActiveWorkflows,
                        [wf.capability]: wf.id,
                      },
                    });
                  }
                  await onRefresh();
                  if (wf.status !== 'ready') openMapper(wf);
                  onFeedback({
                    kind: wf.status === 'ready' ? 'ok' : 'err',
                    text:
                      wf.status === 'ready'
                        ? `工作流「${wf.name}」扫描成功，已激活！`
                        : `工作流「${wf.name}」已导入（未激活：${wf.issues.join('；')}）`,
                  });
                } catch (err) {
                  onFeedback({ kind: 'err', text: err instanceof Error ? err.message : String(err) });
                } finally {
                  setBusy(false);
                }
              }}
              className="px-3 py-1.5 rounded bg-[#18181B] text-white text-xs hover:bg-[#27272A] disabled:opacity-50"
            >
              解析并扫描
            </button>
          </div>
        </div>
      )}

      {comfyStatus?.running && (
        <div className="flex flex-wrap items-center gap-2 bg-[#F8FAFC] border border-[#E2E8F0] rounded-md px-3 py-2 text-xs">
          <button
            type="button"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                const list = await mediaClient.listRemoteComfyuiWorkflows();
                setRemoteFiles(list);
                if (list.length > 0 && !selectedRemoteFile) setSelectedRemoteFile(list[0]);
                if (list.length === 0) {
                  onFeedback({ kind: 'err', text: 'ComfyUI userdata/workflows 中暂无已保存的工作流。' });
                }
              } catch (err) {
                onFeedback({ kind: 'err', text: err instanceof Error ? err.message : String(err) });
              } finally {
                setBusy(false);
              }
            }}
            className="px-2.5 py-1 rounded border border-[#DCE1E8] bg-white text-[#334155] hover:bg-[#F1F5F9] disabled:opacity-50"
          >
            读取 ComfyUI 已保存工作流
          </button>
          {remoteFiles.length > 0 && (
            <>
              <select
                value={selectedRemoteFile}
                onChange={(e) => setSelectedRemoteFile(e.target.value)}
                className="flex-1 min-w-[180px] px-2.5 py-1 rounded border border-[#DCE1E8] bg-white font-mono"
              >
                {remoteFiles.map((f) => (
                  <option key={f} value={f}>
                    {f}
                  </option>
                ))}
              </select>
              <button
                type="button"
                disabled={busy || !selectedRemoteFile}
                onClick={async () => {
                  setBusy(true);
                  onFeedback(null);
                  try {
                    const wf = await mediaClient.importRemoteComfyuiWorkflow(
                      selectedRemoteFile,
                      importCap,
                    );
                    if (wf.status === 'ready' && !config.comfyuiActiveWorkflows?.[wf.capability]) {
                      await onSaveConfig({
                        ...config,
                        comfyuiActiveWorkflows: {
                          ...config.comfyuiActiveWorkflows,
                          [wf.capability]: wf.id,
                        },
                      });
                    }
                    await onRefresh();
                    if (wf.status !== 'ready') openMapper(wf);
                    onFeedback({
                      kind: wf.status === 'ready' ? 'ok' : 'err',
                      text:
                        wf.status === 'ready'
                          ? `已从 ComfyUI 导入「${wf.name}」并激活！`
                          : `已导入「${wf.name}」（未激活：${wf.issues.join('；')}）`,
                    });
                  } catch (err) {
                    onFeedback({ kind: 'err', text: err instanceof Error ? err.message : String(err) });
                  } finally {
                    setBusy(false);
                  }
                }}
                className="px-3 py-1 rounded bg-[#18181B] text-white hover:bg-[#27272A] disabled:opacity-50"
              >
                直接导入并扫描
              </button>
            </>
          )}
        </div>
      )}

      {/* Workflow Capability Filter */}
      {workflows.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          <button
            type="button"
            onClick={() => setCapFilter('all')}
            className={`px-2.5 py-1 rounded-full border ${
              capFilter === 'all'
                ? 'bg-[#18181B] text-white border-[#18181B]'
                : 'bg-white text-[#475569] border-[#DCE1E8] hover:bg-[#F8FAFC]'
            }`}
          >
            全部 ({workflows.length})
          </button>
          {(Object.keys(CAPABILITY_LABELS) as ComfyWorkflowCapability[]).map((cap) => {
            const count = workflows.filter((w) => w.capability === cap).length;
            if (count === 0) return null;
            return (
              <button
                key={cap}
                type="button"
                onClick={() => setCapFilter(cap)}
                className={`px-2.5 py-1 rounded-full border ${
                  capFilter === cap
                    ? 'bg-[#18181B] text-white border-[#18181B]'
                    : 'bg-white text-[#475569] border-[#DCE1E8] hover:bg-[#F8FAFC]'
                }`}
              >
                {CAPABILITY_LABELS[cap]} ({count})
              </button>
            );
          })}
        </div>
      )}

      {/* Workflow List */}
      <div className="divide-y divide-[#E2E8F0] border border-[#E2E8F0] rounded-md">
        {visibleWorkflows.length === 0 ? (
          <div className="p-4 text-xs text-[#64748B] text-center">
            {workflows.length === 0
              ? '暂无本地工作流。请点击上方「导入并扫描工作流 (.json)」添加 ComfyUI 工作流。'
              : '当前分类下暂无工作流。'}
          </div>
        ) : (
          visibleWorkflows.map((wf) => {
            const isDefault = config.comfyuiActiveWorkflows?.[wf.capability] === wf.id;
            const isReady = wf.status === 'ready';
            return (
              <div key={wf.id} className="p-3 flex flex-wrap items-center justify-between gap-3 text-xs">
                <div className="space-y-0.5 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold text-[#111827]">{wf.name}</span>
                    {wf.source === 'builtin' && (
                      <span className="px-2 py-0.5 rounded bg-amber-50 text-amber-800 border border-amber-200 text-[11px]">
                        内置预设
                      </span>
                    )}
                    <span className="px-2 py-0.5 rounded bg-slate-100 text-slate-700 text-[11px]">
                      {CAPABILITY_LABELS[wf.capability]}
                    </span>
                    {isReady ? (
                      <span className="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-[11px] font-medium">
                        已激活
                      </span>
                    ) : (
                      <span className="px-2 py-0.5 rounded-full bg-rose-50 text-rose-700 border border-rose-200 text-[11px] font-medium">
                        未激活
                      </span>
                    )}
                    {isDefault && (
                      <span className="px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-700 border border-indigo-200 text-[11px]">
                        当前默认
                      </span>
                    )}
                    {typeof wf.lastDurationMs === 'number' && wf.lastDurationMs > 0 && (
                      <span className="text-[11px] text-[#64748B] font-mono">
                        上次耗时 {(wf.lastDurationMs / 1000).toFixed(1)}s
                      </span>
                    )}
                  </div>
                  {wf.missingNodes && wf.missingNodes.length > 0 && (
                    <div className="text-[11px] text-amber-800 font-mono">
                      缺失节点：{wf.missingNodes.join(' · ')}
                    </div>
                  )}
                  {!isReady && wf.issues.length > 0 && (
                    <div className="text-[11px] text-rose-700">{wf.issues.join('；')}</div>
                  )}
                </div>

                <div className="flex items-center gap-1.5">
                  {isReady && !isDefault && (
                    <button
                      type="button"
                      onClick={() =>
                        void onSaveConfig({
                          ...config,
                          comfyuiActiveWorkflows: {
                            ...config.comfyuiActiveWorkflows,
                            [wf.capability]: wf.id,
                          },
                        })
                      }
                      className="px-2.5 py-1 rounded border border-[#DCE1E8] hover:bg-[#F8FAFC]"
                    >
                      设为默认
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => openMapper(wf)}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-[#DCE1E8] hover:bg-[#F8FAFC]"
                  >
                    <SlidersHorizontal className="h-3 w-3" />
                    <span>配置映射</span>
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={async () => {
                      setBusy(true);
                      onFeedback(null);
                      try {
                        const updated = await mediaClient.rescanComfyuiWorkflow(wf.id);
                        if (editingWfId === wf.id) {
                          setDraftCap(updated.capability);
                          setDraftBindings(updated.bindings);
                          setDraftOverrides(updated.modelOverrides ?? {});
                        }
                        await onRefresh();
                        onFeedback({
                          kind: updated.status === 'ready' ? 'ok' : 'err',
                          text:
                            updated.status === 'ready'
                              ? `「${updated.name}」自动映射完成并已激活！`
                              : `「${updated.name}」已自动映射（未激活：${updated.issues.join('；')}）`,
                        });
                      } finally {
                        setBusy(false);
                      }
                    }}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-[#DCE1E8] bg-white text-[#334155] hover:bg-[#F8FAFC] disabled:opacity-50"
                  >
                    <FolderSearch className="h-3 w-3" />
                    <span>自动映射</span>
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      await mediaClient.deleteComfyuiWorkflow(wf.id);
                      if (config.comfyuiActiveWorkflows?.[wf.capability] === wf.id) {
                        const nextActive = { ...config.comfyuiActiveWorkflows };
                        delete nextActive[wf.capability];
                        await onSaveConfig({ ...config, comfyuiActiveWorkflows: nextActive });
                      }
                      if (editingWfId === wf.id) setEditingWfId(null);
                      await onRefresh();
                    }}
                    className="p-1.5 rounded text-[#64748B] hover:text-rose-600 hover:bg-rose-50"
                    title="删除"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Manual Mapping & Hover Preview Drawer */}
      {editingWf && (
        <div className="border border-indigo-200 bg-indigo-50/30 rounded-lg p-4 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2 text-xs font-semibold text-[#111827]">
                <span>节点映射校准 · {editingWf.name}</span>
                <select
                  value={draftCap}
                  onChange={(e) => setDraftCap(e.target.value as ComfyWorkflowCapability)}
                  className="px-2 py-0.5 text-[11px] font-normal rounded border border-[#DCE1E8] bg-white"
                >
                  {(Object.keys(CAPABILITY_LABELS) as ComfyWorkflowCapability[]).map((cap) => (
                    <option key={cap} value={cap}>
                      {CAPABILITY_LABELS[cap]}
                    </option>
                  ))}
                </select>
              </div>
              <div className="text-[11px] text-[#64748B]">
                鼠标移到右侧候选节点上即可预览它在 ComfyUI 中的样式、端口连线与当前值，点击字段可直接绑定。
              </div>
            </div>
            <div className="flex items-center gap-3">
              <button
                type="button"
                disabled={busy}
                onClick={async () => {
                  setBusy(true);
                  onFeedback(null);
                  try {
                    const updated = await mediaClient.rescanComfyuiWorkflow(editingWf.id);
                    setDraftCap(updated.capability);
                    setDraftBindings(updated.bindings);
                    setDraftOverrides(updated.modelOverrides ?? {});
                    await onRefresh();
                    onFeedback({
                      kind: updated.status === 'ready' ? 'ok' : 'err',
                      text:
                        updated.status === 'ready'
                          ? `「${updated.name}」一键自动映射完成并已激活！`
                          : `已自动填充可识别节点（仍缺：${updated.issues.join('；')}）`,
                    });
                  } finally {
                    setBusy(false);
                  }
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-[#18181B] text-white text-xs hover:bg-[#27272A] disabled:opacity-50"
              >
                <FolderSearch className="h-3 w-3" />
                <span>一键自动映射</span>
              </button>
              <label className="inline-flex items-center gap-1.5 text-xs text-[#334155] cursor-pointer">
                <input
                  type="checkbox"
                  checked={showAllNodes}
                  onChange={(e) => setShowAllNodes(e.target.checked)}
                />
                <span>显示全部节点（{editingWf.nodes.length}）</span>
              </label>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            <div className="lg:col-span-7 space-y-2.5">
              {SLOT_DEFS.filter((s) => s.capabilities.includes(draftCap)).map((slot) => {
                const cur = draftBindings[slot.key] as ComfyBindingTarget | undefined;
                const candidates = filterNodesForSlot(editingWf.nodes, slot.filterKind);
                const selectedVal = cur ? `${cur.nodeId}::${cur.input}` : '';

                return (
                  <div key={slot.key} className="bg-white border border-[#E2E8F0] rounded p-2.5 space-y-1.5">
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="font-medium text-[#111827]">{slot.label}</span>
                      {cur && (
                        <button
                          type="button"
                          onClick={() =>
                            setDraftBindings((prev) => ({ ...prev, [slot.key]: undefined }))
                          }
                          className="text-[11px] text-rose-600 hover:underline"
                        >
                          清除
                        </button>
                      )}
                    </div>

                    <select
                      value={selectedVal}
                      onChange={(e) => {
                        const v = e.target.value;
                        if (!v) {
                          setDraftBindings((prev) => ({ ...prev, [slot.key]: undefined }));
                          return;
                        }
                        const [nodeId, input] = v.split('::');
                        setDraftBindings((prev) => ({
                          ...prev,
                          [slot.key]: {
                            nodeId,
                            input,
                            mode: 'manual',
                            ...(slot.key === 'duration' && prev.duration?.transform
                              ? { transform: prev.duration.transform }
                              : {}),
                          },
                        }));
                      }}
                      className="w-full px-2 py-1.5 text-xs rounded border border-[#DCE1E8] bg-white font-mono"
                    >
                      <option value="">-- 未绑定 --</option>
                      {candidates.map((n) =>
                        n.inputs
                          .filter((i) => !i.isLink)
                          .map((i) => (
                            <option key={`${n.nodeId}::${i.name}`} value={`${n.nodeId}::${i.name}`}>
                              {formatNodeOptionSummary(n)} [{i.name}]
                            </option>
                          )),
                      )}
                    </select>

                    {slot.key === 'duration' && cur && (
                      <div className="flex items-center gap-2 text-[11px]">
                        <span className="text-[#64748B] shrink-0">时长换算：</span>
                        <select
                          value={cur.transform ?? ''}
                          onChange={(e) =>
                            setDraftBindings((prev) => ({
                              ...prev,
                              duration: prev.duration
                                ? { ...prev.duration, transform: e.target.value || undefined }
                                : undefined,
                            }))
                          }
                          className="flex-1 px-2 py-1 rounded border border-[#DCE1E8] bg-white"
                        >
                          {DURATION_TRANSFORM_OPTIONS.map((opt) => (
                            <option key={opt.value} value={opt.value}>
                              {opt.label}
                            </option>
                          ))}
                        </select>
                      </div>
                    )}

                    {/* Quick hover chips for candidate nodes */}
                    <div className="flex flex-wrap gap-1">
                      {candidates.map((n) => (
                        <button
                          key={n.nodeId}
                          type="button"
                          onMouseEnter={() => setHoveredNode({ node: n, slotKey: slot.key })}
                          onClick={() => setHoveredNode({ node: n, slotKey: slot.key })}
                          className={`px-2 py-0.5 rounded text-[11px] border ${
                            hoveredNode?.node.nodeId === n.nodeId
                              ? 'bg-indigo-600 text-white border-indigo-600'
                              : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                          }`}
                        >
                          #{n.nodeId} {n.title || n.displayName}
                        </button>
                      ))}
                    </div>
                    {(slot.key === 'width' || slot.key === 'height') && !cur && (() => {
                      const derived = deriveResolutionFromRatioNode(editingWf.nodes, draftBindings.ratio);
                      if (!derived) return null;
                      const dim = slot.key === 'width' ? derived.width : derived.height;
                      return (
                        <div className="text-[11px] text-emerald-700 bg-emerald-50 border border-emerald-200 rounded px-2 py-1">
                          已由 #{derived.nodeId}（宽高比 + 百万像素）自动输出：{dim}px（{derived.width} × {derived.height}，无需单独绑定）
                        </div>
                      );
                    })()}
                  </div>
                );
              })}

              {/* Multi-reference image bindings (refImages) */}
              {draftCap !== 't2i' && (
                <div className="bg-white border border-[#E2E8F0] rounded p-2.5 space-y-2">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-medium text-[#111827]">
                      多参考图槽位 (ref_images · 可选)
                    </span>
                    <span className="text-[11px] text-[#64748B]">按顺序传入多张参考图</span>
                  </div>
                  {(draftBindings.refImages ?? []).length > 0 && (
                    <div className="space-y-1">
                      {(draftBindings.refImages ?? []).map((t, idx) => (
                        <div
                          key={`${t.nodeId}::${t.input}::${idx}`}
                          className="flex items-center justify-between gap-2 px-2 py-1 rounded bg-slate-50 border border-slate-200 text-[11px] font-mono"
                        >
                          <span>
                            @ref{idx + 1} → #{t.nodeId} [{t.input}]
                          </span>
                          <button
                            type="button"
                            onClick={() =>
                              setDraftBindings((prev) => ({
                                ...prev,
                                refImages: (prev.refImages ?? []).filter((_, i) => i !== idx),
                              }))
                            }
                            className="text-rose-600 hover:underline font-sans"
                          >
                            移除
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                  <div className="flex items-center gap-2">
                    <select
                      value={refCandidateVal}
                      onChange={(e) => setRefCandidateVal(e.target.value)}
                      className="flex-1 px-2 py-1.5 text-xs rounded border border-[#DCE1E8] bg-white font-mono"
                    >
                      <option value="">-- 选择图像输入节点添加 --</option>
                      {filterNodesForSlot(editingWf.nodes, 'image').map((n) =>
                        n.inputs
                          .filter((i) => !i.isLink)
                          .map((i) => (
                            <option key={`ref-${n.nodeId}::${i.name}`} value={`${n.nodeId}::${i.name}`}>
                              {formatNodeOptionSummary(n)} [{i.name}]
                            </option>
                          )),
                      )}
                    </select>
                    <button
                      type="button"
                      disabled={!refCandidateVal}
                      onClick={() => {
                        if (!refCandidateVal) return;
                        const [nodeId, input] = refCandidateVal.split('::');
                        setDraftBindings((prev) => ({
                          ...prev,
                          refImages: [...(prev.refImages ?? []), { nodeId, input, mode: 'manual' }],
                        }));
                        setRefCandidateVal('');
                      }}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-[#DCE1E8] bg-white text-xs text-[#334155] hover:bg-[#F8FAFC] disabled:opacity-50"
                    >
                      <Plus className="h-3 w-3" />
                      <span>添加</span>
                    </button>
                  </div>
                </div>
              )}

              {/* Model overrides */}
              {editingWf.modelFields.length > 0 && (
                <div className="bg-white border border-[#E2E8F0] rounded p-2.5 space-y-2">
                  <div className="text-xs font-medium text-[#111827]">本机模型文件校准</div>
                  {editingWf.modelFields.map((mf) => {
                    const key = `${mf.nodeId}.${mf.input}`;
                    return (
                      <div key={key} className="space-y-1 text-xs">
                        <div className="flex items-center justify-between text-[11px]">
                          <span className="font-mono text-[#475569]">
                            #{mf.nodeId} {mf.classType}.{mf.input}
                          </span>
                          <span className={mf.exists ? 'text-emerald-700' : 'text-rose-700'}>
                            {mf.exists ? '本机已找到' : '未找到，请重选'}
                          </span>
                        </div>
                        <select
                          value={draftOverrides[key] ?? mf.currentModel}
                          onChange={(e) =>
                            setDraftOverrides((prev) => ({ ...prev, [key]: e.target.value }))
                          }
                          className="w-full px-2 py-1 text-xs rounded border border-[#DCE1E8] font-mono"
                        >
                          {mf.options.length === 0 ? (
                            <option value={mf.currentModel}>{mf.currentModel}</option>
                          ) : (
                            mf.options.map((opt) => (
                              <option key={opt} value={opt}>
                                {opt}
                              </option>
                            ))
                          )}
                        </select>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Right column: Hover LiteGraph Node Preview */}
            <div className="lg:col-span-5">
              <div className="sticky top-4 space-y-2">
                <div className="text-xs font-medium text-[#334155]">ComfyUI 节点样式预览</div>
                {hoveredNode ? (
                  <ComfyNodeHoverCard
                    node={hoveredNode.node}
                    comfyUrl={config.comfyuiUrl}
                    onSelectInput={(nodeId, inputName) => {
                      if (!hoveredNode.slotKey) return;
                      setDraftBindings((prev) => ({
                        ...prev,
                        [hoveredNode.slotKey!]: { nodeId, input: inputName, mode: 'manual' },
                      }));
                    }}
                  />
                ) : (
                  <div className="h-48 rounded-lg border border-dashed border-[#CBD5E1] bg-white/60 flex items-center justify-center text-xs text-[#64748B] p-4 text-center">
                    鼠标悬停或点击左侧任意节点标签，这里会显示该节点在 ComfyUI 中的端口、连线和当前参数值。
                  </div>
                )}
              </div>
            </div>
          </div>

          {editingWf.missingNodes && editingWf.missingNodes.length > 0 && (
            <div className="rounded bg-amber-50 border border-amber-200 px-3 py-2 text-xs text-amber-900 font-mono">
              缺失的自定义节点：{editingWf.missingNodes.join(' · ')}
            </div>
          )}

          {editingWf.status !== 'ready' && editingWf.issues.length > 0 && (
            <div className="rounded bg-rose-50 border border-rose-200 px-3 py-2 text-xs text-rose-800">
              未激活原因：{editingWf.issues.join('；')}
            </div>
          )}

          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => setEditingWfId(null)}
              className="px-3 py-1.5 rounded border border-[#DCE1E8] bg-white text-xs text-[#334155]"
            >
              取消
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleSaveMapping()}
              className="px-3 py-1.5 rounded bg-[#18181B] text-white text-xs hover:bg-[#27272A] disabled:opacity-50"
            >
              保存并校验激活状态
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
