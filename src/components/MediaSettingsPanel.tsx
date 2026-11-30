import { useEffect, useState } from 'react';
import { CheckCircle2, Copy, Plus, RefreshCw, Trash2, Upload, AlertTriangle, Layers, Play } from 'lucide-react';
import type {
  BridgeStatus,
  ComfyStatus,
  ComfyWorkflowProfile,
  GeminiWebStatus,
  MediaConfig,
  MediaEngineId,
} from '../types/studio';
import type { AgyStatus } from '../lib/llmClient';
import { DEFAULT_MEDIA_CONFIG, mediaClient } from '../lib/mediaClient';
import { storageAdapter } from '../lib/storageAdapter';
import { yoyoCanvasClient, type CanvasConfig, type CanvasStatus } from '../lib/yoyoCanvasClient';
import { ComfyWorkflowSection } from './ComfyWorkflowSection';

interface MediaSettingsPanelProps {
  agyStatus?: AgyStatus | null;
  onConfigChanged?: (cfg: MediaConfig) => void;
}

export function MediaSettingsPanel({ agyStatus = null, onConfigChanged }: MediaSettingsPanelProps) {
  const isDesktop = storageAdapter.isDesktop();
  const [config, setConfig] = useState<MediaConfig>(DEFAULT_MEDIA_CONFIG);
  const [bridge, setBridge] = useState<BridgeStatus | null>(null);
  const [gemini, setGemini] = useState<GeminiWebStatus | null>(null);
  const [newLabel, setNewLabel] = useState('');
  const [createdToken, setCreatedToken] = useState<string | null>(null);
  const [importPath, setImportPath] = useState('G:\\YoYo-Local-For-Muse\\data\\bridge.json');
  const [busy, setBusy] = useState(false);
  const [geminiBusy, setGeminiBusy] = useState(false);
  const [canvasConfig, setCanvasConfig] = useState<CanvasConfig>({
    canvasUrl: 'http://127.0.0.1:3737',
    canvasDir: '',
    autoLaunch: true,
  });
  const [canvasStatus, setCanvasStatus] = useState<CanvasStatus | null>(null);
  const [canvasBusy, setCanvasBusy] = useState(false);
  const [comfyStatus, setComfyStatus] = useState<ComfyStatus | null>(null);
  const [comfyWorkflows, setComfyWorkflows] = useState<ComfyWorkflowProfile[]>([]);
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  const loadAll = async (refreshGemini = false) => {
    if (!isDesktop) return;
    try {
      const [cfg, br, cCfg, cSt, cmfSt, cmfWfs] = await Promise.all([
        mediaClient.getConfig(),
        mediaClient.getBridgeStatus(),
        yoyoCanvasClient.getConfig(),
        yoyoCanvasClient.getStatus(),
        mediaClient.getComfyuiStatus().catch(() => null),
        mediaClient.listComfyuiWorkflows().catch(() => []),
      ]);
      setConfig(cfg);
      setBridge(br);
      setCanvasConfig(cCfg);
      setCanvasStatus(cSt);
      setComfyStatus(cmfSt);
      setComfyWorkflows(cmfWfs);
      onConfigChanged?.(cfg);
      mediaClient
        .getGeminiWebStatus(refreshGemini)
        .then(setGemini)
        .catch(() => {});
    } catch (err) {
      setFeedback({ kind: 'err', text: err instanceof Error ? err.message : String(err) });
    }
  };

  useEffect(() => {
    void loadAll(false);
  }, []);

  const handleSaveConfig = async (next: MediaConfig) => {
    setConfig(next);
    if (!isDesktop) return;
    try {
      const saved = await mediaClient.saveConfig(next);
      setConfig(saved);
      onConfigChanged?.(saved);
      setFeedback({ kind: 'ok', text: '已保存默认媒体生成引擎配置。' });
    } catch (err) {
      setFeedback({ kind: 'err', text: err instanceof Error ? err.message : String(err) });
    }
  };

  const handleCreateProfile = async () => {
    setBusy(true);
    setFeedback(null);
    setCreatedToken(null);
    try {
      const res = await mediaClient.createBridgeProfile(newLabel);
      setCreatedToken(res.token);
      setNewLabel('');
      setBridge(await mediaClient.getBridgeStatus());
      setFeedback({ kind: 'ok', text: `已生成新账号「${res.profile.label}」，请立即复制令牌到 Muse Space。` });
    } catch (err) {
      setFeedback({ kind: 'err', text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  };

  const handleImportBridge = async (pathOrJson: string) => {
    if (!pathOrJson.trim()) return;
    setBusy(true);
    setFeedback(null);
    try {
      const next = await mediaClient.importBridgeJson(pathOrJson.trim());
      setBridge(next);
      setFeedback({ kind: 'ok', text: `已导入 ${next.profiles.length} 个 Muse 云端桥账号。` });
    } catch (err) {
      setFeedback({ kind: 'err', text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  };

  const handleImportBridgeFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        void handleImportBridge(reader.result);
      }
    };
    reader.readAsText(file);
  };

  const handleGeminiLogin = async () => {
    setGeminiBusy(true);
    setFeedback(null);
    try {
      const res = await mediaClient.startGeminiWebLogin();
      setFeedback({ kind: res.ok ? 'ok' : 'err', text: res.message });
      setGemini(await mediaClient.getGeminiWebStatus(true));
    } catch (err) {
      setFeedback({ kind: 'err', text: err instanceof Error ? err.message : String(err) });
    } finally {
      setGeminiBusy(false);
    }
  };

  if (!isDesktop) {
    return (
      <div className="bg-amber-50 border border-amber-200 rounded-lg p-5 text-sm text-amber-900">
        当前处于浏览器预览模式。Muse 云端桥、Gemini 网页无头生图与 Agy CLI 生图仅在 Tauri 桌面端应用中可用。
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {feedback && (
        <div
          className={`rounded-lg px-4 py-3 text-xs border ${
            feedback.kind === 'ok'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : 'bg-rose-50 border-rose-200 text-rose-900'
          }`}
        >
          {feedback.text}
        </div>
      )}

      {/* YoYo Canvas Unified Engine */}
      <div className="bg-white border border-[#E2E8F0] rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-[#111827] flex items-center gap-2">
              <Layers className="h-4 w-4 text-[#C2410C]" />
              <span>YoYo无限画布 · 统一媒体执行底座（3737 端口）</span>
            </h2>
            <p className="text-xs text-[#64748B] mt-0.5">
              生图、出视频、Muse 云端桥、AGY、Gemini 网页无头版与 ffmpeg 成片合成均统一由 YoYo画布执行。
            </p>
          </div>
          {canvasStatus?.running ? (
            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 text-xs">
              <CheckCircle2 className="h-3.5 w-3.5" />
              <span>已连接 ({canvasStatus.url})</span>
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-amber-50 text-amber-800 border border-amber-200 text-xs">
              <AlertTriangle className="h-3.5 w-3.5" />
              <span>{canvasStatus?.app ? `端口被 ${canvasStatus.app} 占用` : '未启动'}</span>
            </span>
          )}
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <div>
            <label className="block text-xs font-medium text-[#475569] mb-1">YoYo画布本地目录</label>
            <input
              type="text"
              value={canvasConfig.canvasDir}
              onChange={(e) => setCanvasConfig({ ...canvasConfig, canvasDir: e.target.value })}
              placeholder="例如：G:\YoYo-Local-For-Muse"
              className="w-full px-3 py-2 text-xs rounded-md border border-[#DCE1E8] font-mono"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-[#475569] mb-1">画布服务地址</label>
            <input
              type="text"
              value={canvasConfig.canvasUrl}
              onChange={(e) => setCanvasConfig({ ...canvasConfig, canvasUrl: e.target.value })}
              placeholder="http://127.0.0.1:3737"
              className="w-full px-3 py-2 text-xs rounded-md border border-[#DCE1E8] font-mono"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={canvasBusy}
            onClick={async () => {
              setCanvasBusy(true);
              setFeedback(null);
              try {
                const saved = await yoyoCanvasClient.saveConfig(canvasConfig);
                setCanvasConfig(saved);
                const st = await yoyoCanvasClient.ensureRunning();
                setCanvasStatus(st);
                setFeedback({ kind: 'ok', text: `YoYo画布已就绪：${st.url}` });
              } catch (err) {
                setFeedback({ kind: 'err', text: err instanceof Error ? err.message : String(err) });
              } finally {
                setCanvasBusy(false);
              }
            }}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#18181B] text-white text-xs hover:bg-[#27272A] disabled:opacity-50"
          >
            <Play className="h-3.5 w-3.5" />
            <span>{canvasBusy ? '连接/启动中...' : '保存并拉起 YoYo画布'}</span>
          </button>
          <button
            type="button"
            onClick={() => void loadAll(false)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[#DCE1E8] text-xs text-[#334155] hover:bg-[#F8FAFC]"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            <span>检测画布状态</span>
          </button>
        </div>
      </div>

      {/* Default Engines */}
      <div className="bg-white border border-[#E2E8F0] rounded-lg p-5 space-y-4">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-sm font-semibold text-[#111827]">默认生图 / 生视频引擎</h2>
            <p className="text-xs text-[#64748B] mt-0.5">
              在资产中心和分镜工作台点击生成时优先使用以下本地/云端桥引擎。
            </p>
          </div>
          <button
            type="button"
            onClick={() => void loadAll(true)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[#DCE1E8] text-xs text-[#334155] hover:bg-[#F8FAFC]"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            <span>刷新全部状态</span>
          </button>
        </div>

        {/* Quick Cloud vs Local Switch */}
        <div className="flex flex-wrap items-center gap-3 rounded-md bg-[#F8FAFC] border border-[#E2E8F0] px-3 py-2 text-xs">
          <span className="font-medium text-[#334155]">一键切换生成模式：</span>
          <div className="inline-flex rounded-md border border-[#DCE1E8] bg-white p-0.5">
            <button
              type="button"
              onClick={() =>
                void handleSaveConfig({
                  ...config,
                  defaultImageEngine: config.defaultImageEngine === 'comfyui' ? 'muse' : config.defaultImageEngine,
                })
              }
              className={`px-2.5 py-1 rounded ${
                config.defaultImageEngine !== 'comfyui'
                  ? 'bg-[#18181B] text-white'
                  : 'text-[#475569] hover:bg-slate-100'
              }`}
            >
              生图：云端 ({config.defaultImageEngine === 'comfyui' ? 'muse' : config.defaultImageEngine})
            </button>
            <button
              type="button"
              onClick={() =>
                void handleSaveConfig({ ...config, defaultImageEngine: 'comfyui' })
              }
              className={`px-2.5 py-1 rounded ${
                config.defaultImageEngine === 'comfyui'
                  ? 'bg-[#18181B] text-white'
                  : 'text-[#475569] hover:bg-slate-100'
              }`}
            >
              生图：本地 ComfyUI
            </button>
          </div>
          <div className="inline-flex rounded-md border border-[#DCE1E8] bg-white p-0.5">
            <button
              type="button"
              onClick={() => void handleSaveConfig({ ...config, defaultVideoEngine: 'muse' })}
              className={`px-2.5 py-1 rounded ${
                config.defaultVideoEngine !== 'comfyui'
                  ? 'bg-[#18181B] text-white'
                  : 'text-[#475569] hover:bg-slate-100'
              }`}
            >
              视频：云端 (muse)
            </button>
            <button
              type="button"
              onClick={() => void handleSaveConfig({ ...config, defaultVideoEngine: 'comfyui' })}
              className={`px-2.5 py-1 rounded ${
                config.defaultVideoEngine === 'comfyui'
                  ? 'bg-[#18181B] text-white'
                  : 'text-[#475569] hover:bg-slate-100'
              }`}
            >
              视频：本地 ComfyUI
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div>
            <label className="block text-xs font-medium text-[#475569] mb-1">默认生图引擎</label>
            <select
              value={config.defaultImageEngine}
              onChange={(e) =>
                void handleSaveConfig({
                  ...config,
                  defaultImageEngine: e.target.value as MediaEngineId,
                })
              }
              className="w-full px-3 py-2 text-xs rounded-md border border-[#DCE1E8] bg-white"
            >
              <option value="muse">Muse 云端桥（支持文生图 / 参考图）</option>
              <option value="gemini-web">Gemini 网页无头版（Chrome / Edge）</option>
              <option value="agy">Antigravity CLI（Nano Banana）</option>
              <option value="comfyui">本地 ComfyUI（自定义工作流）</option>
            </select>
          </div>

          <div>
            <label className="block text-xs font-medium text-[#475569] mb-1">默认生视频引擎</label>
            <select
              value={config.defaultVideoEngine}
              onChange={(e) =>
                void handleSaveConfig({
                  ...config,
                  defaultVideoEngine: e.target.value as 'muse' | 'comfyui',
                })
              }
              className="w-full px-3 py-2 text-xs rounded-md border border-[#DCE1E8] bg-white"
            >
              <option value="muse">Muse 云端桥（支持参考图 / 首帧生视频）</option>
              <option value="comfyui">本地 ComfyUI（自定义视频工作流）</option>
            </select>
          </div>

          <div>
            <label className="block text-xs font-medium text-[#475569] mb-1">Agy 生图模型（可选留空）</label>
            <input
              type="text"
              value={config.agyImageModel}
              onChange={(e) => setConfig({ ...config, agyImageModel: e.target.value })}
              onBlur={() => void handleSaveConfig(config)}
              placeholder="留空则使用 agy 默认模型"
              className="w-full px-3 py-2 text-xs rounded-md border border-[#DCE1E8]"
            />
          </div>
        </div>
      </div>

      <ComfyWorkflowSection
        config={config}
        comfyStatus={comfyStatus}
        workflows={comfyWorkflows}
        onSaveConfig={handleSaveConfig}
        onRefresh={() => loadAll(false)}
        onFeedback={setFeedback}
      />

      {/* Muse Cloud Bridge */}
      <div className="bg-white border border-[#E2E8F0] rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-[#111827]">Muse 云端桥（本地 3737 端口 · 生图 &amp; 生视频）</h2>
            <p className="text-xs text-[#64748B] mt-0.5">
              内置兼容 YoYo桥 的 `/bridge/*` 服务端；同时只激活一个当前账号领单。
            </p>
          </div>
          <div className="flex items-center gap-2 text-xs">
            {bridge?.listening ? (
              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200">
                <CheckCircle2 className="h-3.5 w-3.5" />
                <span>127.0.0.1:{bridge.port} 监听中</span>
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-rose-50 text-rose-700 border border-rose-200">
                <AlertTriangle className="h-3.5 w-3.5" />
                <span>未监听</span>
              </span>
            )}
            {bridge?.tunnelHostname && (
              <span className="px-2.5 py-1 rounded-full bg-[#F1F5F9] text-[#334155]">
                隧道：{bridge.tunnelHostname}
              </span>
            )}
          </div>
        </div>

        {bridge?.listenError && (
          <div className="rounded-md bg-rose-50 border border-rose-200 px-3 py-2 text-xs text-rose-800">
            {bridge.listenError}
          </div>
        )}

        {/* Import existing bridge.json */}
        <div className="flex flex-wrap items-center gap-2 bg-[#F8FAFC] border border-[#E2E8F0] rounded-md p-3">
          <input
            type="text"
            value={importPath}
            onChange={(e) => setImportPath(e.target.value)}
            placeholder="输入已有 bridge.json 路径"
            className="flex-1 min-w-[240px] px-2.5 py-1.5 text-xs rounded border border-[#DCE1E8] bg-white font-mono"
          />
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleImportBridge(importPath)}
            className="inline-flex items-center gap-1 px-3 py-1.5 rounded bg-[#1818B] bg-[#18181B] text-white text-xs hover:bg-[#27272A] disabled:opacity-50"
          >
            <Upload className="h-3.5 w-3.5" />
            <span>从路径导入 bridge.json</span>
          </button>
          <label className="inline-flex items-center gap-1 px-3 py-1.5 rounded border border-[#DCE1E8] bg-white text-xs text-[#334155] cursor-pointer hover:bg-[#F1F5F9]">
            <span>选择文件导入</span>
            <input type="file" accept=".json" className="hidden" onChange={handleImportBridgeFile} />
          </label>
        </div>

        {/* Create new profile */}
        <div className="flex items-center gap-2">
          <input
            type="text"
            value={newLabel}
            onChange={(e) => setNewLabel(e.target.value)}
            placeholder="新 Muse 账号备注名（如：主号 / 备用号）"
            className="flex-1 max-w-xs px-3 py-1.5 text-xs rounded-md border border-[#DCE1E8]"
          />
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleCreateProfile()}
            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-md border border-[#DCE1E8] bg-white text-xs font-medium text-[#111827] hover:bg-[#F8FAFC] disabled:opacity-50"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>生成新账号令牌</span>
          </button>
        </div>

        {createdToken && (
          <div className="bg-amber-50 border border-amber-200 rounded-md p-3 flex items-center justify-between gap-3">
            <div className="text-xs text-amber-900">
              <div className="font-semibold">新令牌仅显示一次，请立即复制到 Muse Space 设置：</div>
              <code className="font-mono break-all select-all">{createdToken}</code>
            </div>
            <button
              type="button"
              onClick={() => void navigator.clipboard.writeText(createdToken)}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-white border border-amber-300 text-xs text-amber-900 shrink-0"
            >
              <Copy className="h-3.5 w-3.5" />
              <span>复制</span>
            </button>
          </div>
        )}

        {/* Profiles list */}
        <div className="divide-y divide-[#E2E8F0] border border-[#E2E8F0] rounded-md">
          {(!bridge || bridge.profiles.length === 0) ? (
            <div className="p-4 text-xs text-[#64748B] text-center">
              暂无 Muse 云端桥账号。可点击上方「从路径导入 bridge.json」直接导入现有账号，或新建令牌。
            </div>
          ) : (
            bridge.profiles.map((prof) => (
              <div key={prof.id} className="p-3 flex items-center justify-between gap-3 text-xs">
                <div className="space-y-0.5">
                  <div className="flex items-center gap-2">
                    <span className="font-semibold text-[#111827]">{prof.label}</span>
                    {prof.isActive && (
                      <span className="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-[11px] font-medium">
                        当前激活
                      </span>
                    )}
                    <code className="text-[11px] text-[#64748B] font-mono">{prof.tokenPreview}</code>
                  </div>
                  <div className="text-[11px] text-[#64748B]">
                    {prof.lastSeenAt
                      ? `最近心跳：${new Date(prof.lastSeenAt).toLocaleTimeString()}`
                      : prof.everConnectedAt
                      ? `曾连接：${new Date(prof.everConnectedAt).toLocaleDateString()}`
                      : '尚未收到云端桥心跳'}
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  {!prof.isActive && (
                    <button
                      type="button"
                      onClick={() =>
                        void mediaClient.activateBridgeProfile(prof.id).then(setBridge)
                      }
                      className="px-2.5 py-1 rounded border border-[#DCE1E8] hover:bg-[#F8FAFC]"
                    >
                      设为当前
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() =>
                      void mediaClient.deleteBridgeProfile(prof.id).then(setBridge)
                    }
                    className="p-1.5 rounded text-[#64748B] hover:text-rose-600 hover:bg-rose-50"
                    title="删除账号"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      </div>

      {/* Gemini Web & Agy */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div className="bg-white border border-[#E2E8F0] rounded-lg p-5 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-[#111827]">Gemini 网页无头版（生图）</h3>
            <span
              className={`px-2 py-0.5 rounded-full text-[11px] font-medium ${
                gemini?.loggedIn
                  ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                  : 'bg-slate-100 text-slate-700'
              }`}
            >
              {gemini?.loggedIn ? '已登录可用' : '未登录 / 未检测'}
            </span>
          </div>
          <p className="text-xs text-[#64748B]">
            浏览器：{gemini?.browserName ?? '未检测到 Chrome/Edge'}
            {gemini?.lastError ? ` · ${gemini.lastError}` : ''}
          </p>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={geminiBusy}
              onClick={() => void handleGeminiLogin()}
              className="px-3 py-1.5 rounded-md bg-[#18181B] text-white text-xs hover:bg-[#27272A] disabled:opacity-50"
            >
              {geminiBusy ? '等待登录中...' : '打开浏览器登录 Gemini'}
            </button>
            <button
              type="button"
              onClick={() => void mediaClient.getGeminiWebStatus(true).then(setGemini)}
              className="px-3 py-1.5 rounded-md border border-[#DCE1E8] text-xs text-[#334155] hover:bg-[#F8FAFC]"
            >
              验证登录态
            </button>
          </div>
        </div>

        <div className="bg-white border border-[#E2E8F0] rounded-lg p-5 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-[#111827]">Antigravity CLI（Nano Banana 生图）</h3>
            <span
              className={`px-2 py-0.5 rounded-full text-[11px] font-medium ${
                agyStatus?.installed && agyStatus?.loggedIn
                  ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                  : 'bg-slate-100 text-slate-700'
              }`}
            >
              {agyStatus?.installed
                ? agyStatus.loggedIn
                  ? '已就绪'
                  : '已安装未登录'
                : '未检测到 agy'}
            </span>
          </div>
          <p className="text-xs text-[#64748B]">
            复用本机 `agy` CLI 调用内置 `image-generator` 生成图片（支持参考图融合）。
          </p>
        </div>
      </div>
    </div>
  );
}
