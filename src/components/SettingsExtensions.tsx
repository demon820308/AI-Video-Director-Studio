import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Cpu,
  Lock,
  RotateCcw,
  Play,
  Download,
  Upload,
  CheckCircle2,
  AlertTriangle,
  Package,
  ArrowRight,
  SlidersHorizontal,
  PlugZap,
  RefreshCw,
  Eye,
  EyeOff,
  KeyRound,
  Globe,
  X,
} from 'lucide-react';
import type {
  AIModelConfig,
  AIProviderStatusItem,
  AIProviderType,
  CartridgeExpertSpec,
  Project,
  SkillCartridge,
  WorkspaceView,
} from '../types/studio';
import { VIDEO_PROVIDER_ADAPTERS } from '../machine/compileEngine';
import {
  fetchAIProviders,
  fetchProviderModelList,
  testAIModelConnection,
} from '../machine/aiGeneratorClient';
import { storageAdapter } from '../lib/storageAdapter';
import {
  DEFAULT_LLM_STORE,
  type AgyStatus,
  type LlmConfigStore,
} from '../lib/llmClient';
import { DesktopLlmSettingsPanel } from './DesktopLlmSettingsPanel';
import { resolveCartridgeSoul } from '../packages/baseSouls';

interface SettingsExtensionsProps {
  project: Project;
  activeCartridge: SkillCartridge | null;
  pouchCartridges: SkillCartridge[];
  hydratedExperts: CartridgeExpertSpec[];
  redlineTamperNotices: string[];
  aiModelConfig: AIModelConfig;
  onChangeAIModelConfig: (next: AIModelConfig) => void;
  onNavigate: (view: WorkspaceView) => void;
  onUpdateExpertMethod: (expertId: string, method: string, enabled: boolean) => void;
  onResetExpertMethod: (expertId: string) => void;
  onTestRunExpert: (expertId: string) => void;
  isSkillRunning: boolean;
  onExportJSON: () => void;
  onImportJSON: (rawText: string) => { ok: boolean; message: string };
  onResetWorkspace: () => void;
  workspaceDir?: string | null;
  llmStore?: LlmConfigStore;
  agyStatus?: AgyStatus | null;
  onChangeWorkspaceDir?: (dir: string, migrate?: boolean) => Promise<void>;
  onSaveLlmStore?: (store: LlmConfigStore) => Promise<void>;
  onRefreshAgyStatus?: () => Promise<void>;
}

interface ProviderDraft {
  model: string;
  baseUrl: string;
  apiKey: string;
}

const FALLBACK_PROVIDERS: AIProviderStatusItem[] = [
  {
    id: 'agy',
    label: 'Antigravity CLI (agy)',
    protocol: '本机 AGY CLI 推理引擎（免密钥）',
    configured: false,
    defaultModel: 'gemini-4-neon-medium',
    defaultBaseUrl: '',
    endpointHost: 'local-agy-cli',
    presetModels: [
      'gemini-4-neon-medium',
      'gemini-4-hydrogen-medium',
      'gemini-4-carbon-medium',
      'claude-sonnet-5-5-medium',
    ],
    requiredEnvVar: '',
    optionalEnvVars: [],
  },
  {
    id: 'openai',
    label: 'OpenAI 协议',
    protocol: 'OpenAI Chat Completions (/v1/chat/completions)',
    configured: false,
    defaultModel: 'gpt-4.1',
    defaultBaseUrl: 'https://api.openai.com/v1',
    endpointHost: 'api.openai.com',
    presetModels: ['gpt-4.1', 'gpt-4.1-mini', 'gpt-4o', 'o4-mini'],
    requiredEnvVar: 'OPENAI_API_KEY',
    optionalEnvVars: ['OPENAI_BASE_URL', 'OPENAI_MODEL'],
  },
  {
    id: 'anthropic',
    label: 'Anthropic 协议',
    protocol: 'Anthropic Messages (/v1/messages)',
    configured: false,
    defaultModel: 'claude-sonnet-4-5',
    defaultBaseUrl: 'https://api.anthropic.com',
    endpointHost: 'api.anthropic.com',
    presetModels: ['claude-sonnet-4-5', 'claude-3-7-sonnet-latest', 'claude-3-5-haiku-latest'],
    requiredEnvVar: 'ANTHROPIC_API_KEY',
    optionalEnvVars: ['ANTHROPIC_BASE_URL', 'ANTHROPIC_MODEL'],
  },
];

function pickPreferredModel(provider: AIProviderType, models: string[], currentModel: string): string {
  if (currentModel && models.includes(currentModel)) {
    return currentModel;
  }
  const preferredOrder =
    provider === 'agy'
      ? ['gemini-4-neon-medium', 'gemini-4-hydrogen-medium', 'claude-sonnet-5-5-medium']
      : provider === 'openai'
        ? ['gpt-4.1', 'gpt-4.1-mini', 'gpt-4o', 'gpt-4o-mini']
        : provider === 'anthropic'
          ? ['claude-sonnet-4-5', 'claude-3-7-sonnet', 'claude-3-5-sonnet']
          : ['gemini-4-hydrogen', 'gemini-2.5-flash'];
  for (const hint of preferredOrder) {
    const exact = models.find((m) => m === hint);
    if (exact) return exact;
    const prefixMatch = models.find((m) => m.toLowerCase().startsWith(hint));
    if (prefixMatch) return prefixMatch;
  }
  return models[0] ?? currentModel;
}

export function SettingsExtensions({
  project,
  activeCartridge,
  pouchCartridges,
  hydratedExperts,
  redlineTamperNotices,
  aiModelConfig,
  onChangeAIModelConfig,
  onNavigate,
  onUpdateExpertMethod,
  onResetExpertMethod,
  onTestRunExpert,
  isSkillRunning,
  onExportJSON,
  onImportJSON,
  onResetWorkspace,
  workspaceDir = null,
  llmStore = DEFAULT_LLM_STORE,
  agyStatus = null,
  onChangeWorkspaceDir,
  onSaveLlmStore,
  onRefreshAgyStatus,
}: SettingsExtensionsProps) {
  const isDesktop = storageAdapter.isDesktop();
  const [workspaceInput, setWorkspaceInput] = useState(workspaceDir ?? '');
  const [workspaceBusy, setWorkspaceBusy] = useState(false);
  const [migrateWorkspace, setMigrateWorkspace] = useState(true);
  const [selectedExpertId, setSelectedExpertId] = useState<string>(
    hydratedExperts[0]?.id ?? ''
  );
  const [importFeedback, setImportFeedback] = useState<{ ok: boolean; message: string } | null>(
    null
  );
  const [providerList, setProviderList] = useState<AIProviderStatusItem[]>([]);
  const [providerLoadError, setProviderLoadError] = useState<string | null>(null);
  const [isTestingModel, setIsTestingModel] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string } | null>(null);

  // Per-provider in-memory drafts (so switching tabs retains URL, key, and model selection)
  const [providerDrafts, setProviderDrafts] = useState<Record<AIProviderType, ProviderDraft>>(() => ({
    agy: {
      model: aiModelConfig.provider === 'agy' ? aiModelConfig.model : 'gemini-4-neon-medium',
      baseUrl: '',
      apiKey: '',
    },
    gemini: {
      model: aiModelConfig.provider === 'gemini' ? aiModelConfig.model : 'gemini-4-hydrogen',
      baseUrl: 'https://generativelanguage.googleapis.com',
      apiKey: aiModelConfig.provider === 'gemini' ? aiModelConfig.apiKey ?? '' : '',
    },
    openai: {
      model: aiModelConfig.provider === 'openai' ? aiModelConfig.model : 'gpt-4.1',
      baseUrl:
        aiModelConfig.provider === 'openai' && aiModelConfig.baseUrl
          ? aiModelConfig.baseUrl
          : 'https://api.openai.com/v1',
      apiKey: aiModelConfig.provider === 'openai' ? aiModelConfig.apiKey ?? '' : '',
    },
    anthropic: {
      model: aiModelConfig.provider === 'anthropic' ? aiModelConfig.model : 'claude-sonnet-4-5',
      baseUrl:
        aiModelConfig.provider === 'anthropic' && aiModelConfig.baseUrl
          ? aiModelConfig.baseUrl
          : 'https://api.anthropic.com',
      apiKey: aiModelConfig.provider === 'anthropic' ? aiModelConfig.apiKey ?? '' : '',
    },
  }));

  const [showApiKey, setShowApiKey] = useState(false);
  const [fetchedModelsByProvider, setFetchedModelsByProvider] = useState<
    Partial<Record<AIProviderType, string[]>>
  >({});
  const [isFetchingModels, setIsFetchingModels] = useState(false);
  const [modelFetchStatus, setModelFetchStatus] = useState<{
    ok: boolean;
    message: string;
  } | null>(null);

  const lastAutoFetchFingerprintRef = useRef<string>('');
  const latestConfigRef = useRef<AIModelConfig>(aiModelConfig);
  latestConfigRef.current = aiModelConfig;

  useEffect(() => {
    let active = true;
    fetchAIProviders()
      .then((list) => {
        if (!active) return;
        setProviderList(list);
        setProviderLoadError(null);
        // Hydrate defaultBaseUrl for third-party providers if user hasn't customized
        setProviderDrafts((prev) => {
          const next = { ...prev };
          for (const item of list) {
            if (item.id !== 'gemini' && item.defaultBaseUrl) {
              const isStillDefault =
                !prev[item.id].baseUrl ||
                prev[item.id].baseUrl === 'https://api.openai.com/v1' ||
                prev[item.id].baseUrl === 'https://api.anthropic.com';
              if (isStillDefault) {
                next[item.id] = { ...prev[item.id], baseUrl: item.defaultBaseUrl };
              }
            }
          }
          return next;
        });
      })
      .catch((err) => {
        if (!active) return;
        setProviderLoadError(err instanceof Error ? err.message : '无法加载模型服务信息');
      });
    return () => {
      active = false;
    };
  }, []);

  const providers = providerList.length > 0 ? providerList : FALLBACK_PROVIDERS;
  const activeProviderMeta =
    providers.find((p) => p.id === aiModelConfig.provider) ?? providers[0];
  const isAgyProvider = aiModelConfig.provider === 'agy';
  const isThirdParty = aiModelConfig.provider === 'openai' || aiModelConfig.provider === 'anthropic';
  const activeDraft = providerDrafts[aiModelConfig.provider];
  const activeBaseUrl = isThirdParty
    ? aiModelConfig.baseUrl ?? activeDraft.baseUrl ?? activeProviderMeta.defaultBaseUrl ?? ''
    : '';
  const activeApiKey = isThirdParty ? aiModelConfig.apiKey ?? activeDraft.apiKey ?? '' : '';
  const fetchedModels = fetchedModelsByProvider[aiModelConfig.provider] ?? [];

  const updateActiveThirdPartyFields = (patch: Partial<ProviderDraft>) => {
    const provider = aiModelConfig.provider;
    const nextDraft: ProviderDraft = {
      model: patch.model ?? aiModelConfig.model,
      baseUrl: patch.baseUrl ?? activeBaseUrl,
      apiKey: patch.apiKey ?? activeApiKey,
    };
    setProviderDrafts((prev) => ({ ...prev, [provider]: nextDraft }));
    setTestResult(null);
    if (provider === 'agy') {
      onChangeAIModelConfig({ provider: 'agy', model: nextDraft.model });
    } else {
      onChangeAIModelConfig({
        provider,
        model: nextDraft.model,
        baseUrl: nextDraft.baseUrl,
        apiKey: nextDraft.apiKey,
      });
    }
  };

  const handleSelectProvider = (providerId: AIProviderType) => {
    const meta = providers.find((p) => p.id === providerId);
    const savedDraft = providerDrafts[providerId];
    setTestResult(null);
    setModelFetchStatus(null);
    setShowApiKey(false);
    if (providerId === 'agy') {
      onChangeAIModelConfig({
        provider: 'agy',
        model: savedDraft.model || meta?.defaultModel || 'gemini-4-neon-medium',
      });
    } else {
      onChangeAIModelConfig({
        provider: providerId,
        model: savedDraft.model || meta?.defaultModel || '',
        baseUrl: savedDraft.baseUrl || meta?.defaultBaseUrl || '',
        apiKey: savedDraft.apiKey || '',
      });
    }
  };

  const runFetchModels = useCallback(
    async (
      targetConfig: AIModelConfig,
      source: 'auto' | 'manual'
    ) => {
      const targetProvider = targetConfig.provider;
      if (targetProvider === 'gemini') return;
      setIsFetchingModels(true);
      if (source === 'manual') {
        setModelFetchStatus(null);
      }
      try {
        const res = await fetchProviderModelList(targetConfig);
        // Ignore stale response if user switched provider while in-flight
        if (latestConfigRef.current.provider !== targetProvider) return;

        setFetchedModelsByProvider((prev) => ({
          ...prev,
          [targetProvider]: res.models,
        }));

        if (res.models.length > 0) {
          const currentModel = latestConfigRef.current.model;
          const chosen = pickPreferredModel(targetProvider, res.models, currentModel);
          if (chosen && chosen !== currentModel) {
            setProviderDrafts((prev) => ({
              ...prev,
              [targetProvider]: {
                ...prev[targetProvider],
                model: chosen,
              },
            }));
            onChangeAIModelConfig({
              ...latestConfigRef.current,
              model: chosen,
            });
          }
          setModelFetchStatus({
            ok: true,
            message: `${source === 'auto' ? '已自动获取' : '已刷新'} ${res.models.length} 个可用模型（来源：${res.endpointHost}）`,
          });
        } else {
          setModelFetchStatus({
            ok: false,
            message: `接口（${res.endpointHost}）未返回可用模型列表，可手动输入模型 ID。`,
          });
        }
      } catch (err) {
        if (latestConfigRef.current.provider !== targetProvider) return;
        setModelFetchStatus({
          ok: false,
          message: err instanceof Error ? err.message : '拉取模型列表失败',
        });
      } finally {
        setIsFetchingModels(false);
      }
    },
    [onChangeAIModelConfig]
  );

  // Auto-fetch model list (debounced 650ms) after user enters an API Key & valid HTTPS URL
  useEffect(() => {
    if (aiModelConfig.provider === 'agy' || aiModelConfig.provider === 'gemini') return;
    const trimmedKey = (aiModelConfig.apiKey ?? '').trim();
    const effectiveUrl = (
      aiModelConfig.baseUrl ??
      activeProviderMeta.defaultBaseUrl ??
      ''
    ).trim();

    if (trimmedKey.length < 8) return;
    if (!effectiveUrl.toLowerCase().startsWith('https://')) return;

    const fingerprint = `${aiModelConfig.provider}|${effectiveUrl}|${trimmedKey}`;
    if (lastAutoFetchFingerprintRef.current === fingerprint) return;

    const timer = window.setTimeout(() => {
      lastAutoFetchFingerprintRef.current = fingerprint;
      void runFetchModels(
        {
          provider: aiModelConfig.provider,
          model: aiModelConfig.model,
          baseUrl: effectiveUrl,
          apiKey: trimmedKey,
        },
        'auto'
      );
    }, 650);

    return () => {
      window.clearTimeout(timer);
    };
  }, [
    aiModelConfig.provider,
    aiModelConfig.baseUrl,
    aiModelConfig.apiKey,
    aiModelConfig.model,
    activeProviderMeta.defaultBaseUrl,
    runFetchModels,
  ]);

  const handleManualFetchModels = () => {
    if (isAgyProvider) {
      void runFetchModels({ provider: 'agy', model: aiModelConfig.model }, 'manual');
      return;
    }
    if (!isThirdParty) return;
    const effectiveUrl = (activeBaseUrl || activeProviderMeta.defaultBaseUrl || '').trim();
    const trimmedKey = activeApiKey.trim();
    lastAutoFetchFingerprintRef.current = `${aiModelConfig.provider}|${effectiveUrl}|${trimmedKey}`;
    void runFetchModels(
      {
        provider: aiModelConfig.provider,
        model: aiModelConfig.model,
        baseUrl: effectiveUrl,
        apiKey: trimmedKey,
      },
      'manual'
    );
  };

  const handleTestConnection = async () => {
    setIsTestingModel(true);
    setTestResult(null);
    try {
      const res = await testAIModelConnection(aiModelConfig);
      setTestResult({
        ok: true,
        message: `连通正常：${res.provider} / ${res.model}（往返 ${res.latencyMs} ms）`,
      });
    } catch (err) {
      setTestResult({
        ok: false,
        message: err instanceof Error ? err.message : '模型连通性测试失败',
      });
    } finally {
      setIsTestingModel(false);
    }
  };

  const activeExpert =
    hydratedExperts.find((e) => e.id === selectedExpertId) ?? hydratedExperts[0];

  const latestInPouch = activeCartridge
    ? pouchCartridges.find((c) => c.manifest.id === activeCartridge.manifest.id)
    : undefined;
  const hasNewerPouchVersion = Boolean(
    activeCartridge &&
      latestInPouch &&
      latestInPouch.manifest.version !== (project.cartridgeVersion ?? activeCartridge.manifest.version)
  );

  const handleFileImport = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        const res = onImportJSON(reader.result);
        setImportFeedback(res);
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  const presetOnlyModels = activeProviderMeta.presetModels.filter(
    (m) => !fetchedModels.includes(m)
  );
  const allSelectableModels = [...fetchedModels, ...presetOnlyModels];
  const selectModelValue = allSelectableModels.includes(aiModelConfig.model)
    ? aiModelConfig.model
    : '__custom__';

  return (
    <div className="space-y-6">
      {redlineTamperNotices.length > 0 && (
        <div className="bg-amber-50 border border-amber-300 rounded-lg p-4 text-[12px] text-amber-900 flex items-start gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-[#C2410C]" />
          <div>
            检测到本地存储中存在被篡改的专家红线段（{redlineTamperNotices.join(', ')}
            ），加载期已按项目钉死卡带强行覆盖恢复。
          </div>
        </div>
      )}

      {/* 0. Desktop Multi-Profile + AGY LLM & Media/ComfyUI/Canvas Settings, or Web BYOK */}
      {isDesktop ? (
        <div className="space-y-6">
          <section className="space-y-3">
            <h2 className="text-[14px] font-semibold text-zinc-900 flex items-center gap-2">
              <SlidersHorizontal className="w-4 h-4 text-[#C2410C]" />
              桌面端多模型与 Antigravity CLI (agy) 推理引擎
            </h2>
            <DesktopLlmSettingsPanel
              llmStore={llmStore}
              agyStatus={agyStatus}
              onSaveLlmStore={onSaveLlmStore}
              onRefreshAgyStatus={onRefreshAgyStatus}
            />
          </section>

          <section className="bg-white border border-zinc-200 rounded-lg p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h3 className="text-[13px] font-semibold text-zinc-900">
                图片 / 视频生成与 ComfyUI 设置已统一至 YoYo 画布端
              </h3>
              <p className="text-[12px] text-zinc-500 mt-0.5">
                云生成（Muse）与本地生成（ComfyUI / AGY / Gemini Web）切换、ComfyUI 工作流导入与生图/生视频均在画布顶部「ComfyUI / 生成设置」中配置；画布 Agent 与当前桌面端 LLM 共用同一份配置。
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('storyboard')}
              className="h-8 px-3 rounded-md bg-zinc-900 text-white text-[12px] font-medium hover:bg-zinc-800 shrink-0"
            >
              前往分镜与画布
            </button>
          </section>

          {onChangeWorkspaceDir && (
            <section className="bg-white border border-zinc-200 rounded-lg p-5 space-y-3">
              <h3 className="text-[13px] font-semibold text-zinc-900">本地项目工作区目录</h3>
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (!workspaceInput.trim()) return;
                  setWorkspaceBusy(true);
                  try {
                    await onChangeWorkspaceDir(workspaceInput.trim(), migrateWorkspace);
                  } finally {
                    setWorkspaceBusy(false);
                  }
                }}
                className="flex flex-col sm:flex-row gap-2"
              >
                <input
                  type="text"
                  value={workspaceInput}
                  onChange={(e) => setWorkspaceInput(e.target.value)}
                  placeholder="例如 G:\YoYo-Studio-Workspace"
                  className="flex-1 h-8 px-3 text-[12px] font-mono border border-zinc-300 rounded-md focus:outline-none focus:border-zinc-900"
                />
                <label className="inline-flex items-center gap-1.5 text-[11px] text-zinc-600 px-2">
                  <input
                    type="checkbox"
                    checked={migrateWorkspace}
                    onChange={(e) => setMigrateWorkspace(e.target.checked)}
                  />
                  迁移已有项目文件
                </label>
                <button
                  type="submit"
                  disabled={workspaceBusy || !workspaceInput.trim()}
                  className="h-8 px-3 rounded-md bg-zinc-900 text-white text-[12px] font-medium hover:bg-zinc-800 disabled:opacity-50"
                >
                  {workspaceBusy ? '应用中...' : '应用目录'}
                </button>
              </form>
            </section>
          )}
        </div>
      ) : (
      <section className="bg-white border border-zinc-200 rounded-lg p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h2 className="text-[14px] font-semibold text-zinc-900 flex items-center gap-2">
              <SlidersHorizontal className="w-4 h-4 text-[#C2410C]" />
              AI 推理模型接入（Antigravity CLI / OpenAI 协议 / Anthropic 协议）
            </h2>
            <p className="text-[12px] text-zinc-500 mt-0.5">
              默认直连本机 Antigravity CLI (agy)，免密钥；也可切换 OpenAI / Anthropic 协议，直接在页面填写接口地址与 API Key。
            </p>
          </div>
          <button
            type="button"
            disabled={isTestingModel}
            onClick={handleTestConnection}
            className="inline-flex items-center gap-1.5 h-8 px-3 rounded-md bg-zinc-900 text-white text-[12px] font-medium hover:bg-zinc-800 disabled:opacity-50 shrink-0"
          >
            <PlugZap className="w-3.5 h-3.5" />
            {isTestingModel ? '正在测试连通…' : '测试当前模型连通性'}
          </button>
        </div>

        {/* 3 Protocol Cards */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          {providers.map((item) => {
            const selected = aiModelConfig.provider === item.id;
            const hasSessionKey =
              item.id !== 'agy' && item.id !== 'gemini' && Boolean((providerDrafts[item.id]?.apiKey ?? '').trim());
            const statusText =
              item.id === 'agy'
                ? item.configured
                  ? '本机 CLI 已就绪'
                  : '未检测到 agy'
                : hasSessionKey
                  ? '当前会话密钥已填'
                  : item.configured
                    ? '服务端已配置'
                    : '待填写密钥';
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => handleSelectProvider(item.id)}
                className={`text-left p-3.5 rounded-md border transition-colors space-y-1.5 ${
                  selected
                    ? 'border-zinc-900 bg-zinc-50 ring-1 ring-zinc-900/10'
                    : 'border-zinc-200 bg-white hover:border-zinc-300'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[13px] font-semibold text-zinc-900">{item.label}</span>
                  <span
                    className={`text-[11px] font-mono ${
                      hasSessionKey || item.configured
                        ? 'text-emerald-700 font-medium'
                        : 'text-zinc-400'
                    }`}
                  >
                    {statusText}
                  </span>
                </div>
                <div className="text-[11px] text-zinc-500">{item.protocol}</div>
                <div className="text-[11px] font-mono text-zinc-600 truncate">
                  默认主机：{item.endpointHost}
                </div>
              </button>
            );
          })}
        </div>

        {/* Third-Party Base URL & API Key Form (OpenAI / Anthropic only — never for built-in Gemini) */}
        {isThirdParty && (
          <div className="border border-zinc-200 rounded-md p-4 bg-zinc-50/60 space-y-3.5">
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-3.5">
              {/* Base URL */}
              <div className="lg:col-span-6 space-y-1.5">
                <label
                  htmlFor="ai-base-url-input"
                  className="flex items-center gap-1.5 text-[12px] font-medium text-zinc-800"
                >
                  <Globe className="w-3.5 h-3.5 text-zinc-500" />
                  接口地址（Base URL）
                </label>
                <input
                  id="ai-base-url-input"
                  type="url"
                  value={activeBaseUrl}
                  onChange={(e) => updateActiveThirdPartyFields({ baseUrl: e.target.value })}
                  placeholder={activeProviderMeta.defaultBaseUrl ?? 'https://api.openai.com/v1'}
                  spellCheck={false}
                  autoComplete="off"
                  className="w-full h-9 px-3 text-[12px] font-mono bg-white border border-zinc-200 rounded-md focus:outline-none focus:border-zinc-400"
                />
                <p className="text-[11px] text-zinc-500">
                  支持官方地址或兼容中转网关（仅限公网 <span className="font-mono">https://</span> 地址）。
                </p>
              </div>

              {/* API Key */}
              <div className="lg:col-span-6 space-y-1.5">
                <label
                  htmlFor="ai-api-key-input"
                  className="flex items-center gap-1.5 text-[12px] font-medium text-zinc-800"
                >
                  <KeyRound className="w-3.5 h-3.5 text-zinc-500" />
                  API Key
                </label>
                <div className="flex items-center gap-2">
                  <div className="relative flex-1">
                    <input
                      id="ai-api-key-input"
                      type={showApiKey ? 'text' : 'password'}
                      value={activeApiKey}
                      onChange={(e) => updateActiveThirdPartyFields({ apiKey: e.target.value })}
                      placeholder={
                        aiModelConfig.provider === 'openai'
                          ? 'sk-...（填写后将自动获取模型列表）'
                          : 'sk-ant-...（填写后将自动获取模型列表）'
                      }
                      spellCheck={false}
                      autoComplete="off"
                      className="w-full h-9 pl-3 pr-16 text-[12px] font-mono bg-white border border-zinc-200 rounded-md focus:outline-none focus:border-zinc-400"
                    />
                    <div className="absolute right-1.5 top-1/2 -translate-y-1/2 flex items-center gap-0.5">
                      {activeApiKey && (
                        <button
                          type="button"
                          aria-label="清空 API Key"
                          onClick={() => {
                            lastAutoFetchFingerprintRef.current = '';
                            updateActiveThirdPartyFields({ apiKey: '' });
                            setModelFetchStatus(null);
                          }}
                          className="p-1 text-zinc-400 hover:text-zinc-700 rounded"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      )}
                      <button
                        type="button"
                        aria-label={showApiKey ? '隐藏 API Key' : '显示 API Key'}
                        onClick={() => setShowApiKey((v) => !v)}
                        className="p-1 text-zinc-400 hover:text-zinc-700 rounded"
                      >
                        {showApiKey ? (
                          <EyeOff className="w-3.5 h-3.5" />
                        ) : (
                          <Eye className="w-3.5 h-3.5" />
                        )}
                      </button>
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={isFetchingModels}
                    onClick={handleManualFetchModels}
                    className="inline-flex items-center gap-1.5 h-9 px-3 rounded-md border border-zinc-300 bg-white text-zinc-800 text-[12px] font-medium hover:bg-zinc-100 disabled:opacity-50 shrink-0"
                  >
                    <RefreshCw
                      className={`w-3.5 h-3.5 ${isFetchingModels ? 'animate-spin' : ''}`}
                    />
                    {isFetchingModels ? '获取中…' : '获取模型列表'}
                  </button>
                </div>
                <p className="text-[11px] text-zinc-500">
                  密钥仅保留在当前页面内存并经服务端代理转发，不会写入本地浏览器存储；留空时自动回退至服务端环境变量。
                </p>
              </div>
            </div>

            {modelFetchStatus && (
              <div
                className={`text-[12px] px-3 py-2 rounded-md border flex items-center gap-2 ${
                  modelFetchStatus.ok
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                    : 'bg-amber-50 border-amber-200 text-amber-900'
                }`}
              >
                {modelFetchStatus.ok ? (
                  <CheckCircle2 className="w-3.5 h-3.5 shrink-0 text-emerald-700" />
                ) : (
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-[#C2410C]" />
                )}
                <span>{modelFetchStatus.message}</span>
              </div>
            )}
          </div>
        )}

        {/* Model Selector & Env Fallback Guide */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 pt-2 border-t border-zinc-100">
          <div className="lg:col-span-7 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <label
                htmlFor="ai-model-id-input"
                className="block text-[12px] font-medium text-zinc-800"
              >
                模型名称（Model ID）
              </label>
              {fetchedModels.length > 0 && (
                <span className="text-[11px] font-mono text-emerald-700">
                  已同步 {fetchedModels.length} 个实时模型
                </span>
              )}
            </div>
            <div className="flex flex-col sm:flex-row gap-2">
              <select
                aria-label="选择可用模型"
                value={selectModelValue}
                onChange={(e) => {
                  if (e.target.value !== '__custom__') {
                    updateActiveThirdPartyFields({ model: e.target.value });
                  }
                }}
                className="h-9 px-2.5 text-[12px] bg-white border border-zinc-200 rounded-md sm:w-60 font-mono"
              >
                {fetchedModels.length > 0 && (
                  <optgroup label={`实时模型列表 (${fetchedModels.length})`}>
                    {fetchedModels.map((m) => (
                      <option key={`live-${m}`} value={m}>
                        {m}
                      </option>
                    ))}
                  </optgroup>
                )}
                {presetOnlyModels.length > 0 && (
                  <optgroup label="推荐预设">
                    {presetOnlyModels.map((m) => (
                      <option key={`preset-${m}`} value={m}>
                        {m}
                      </option>
                    ))}
                  </optgroup>
                )}
                <option value="__custom__">自定义模型 ID…</option>
              </select>
              <input
                id="ai-model-id-input"
                type="text"
                value={aiModelConfig.model}
                onChange={(e) => updateActiveThirdPartyFields({ model: e.target.value })}
                placeholder={`默认：${activeProviderMeta.defaultModel}`}
                className="flex-1 h-9 px-3 text-[12px] font-mono border border-zinc-200 rounded-md focus:outline-none focus:border-zinc-400"
              />
            </div>
            <p className="text-[11px] text-zinc-500">
              {isThirdParty
                ? '在页面填写接口地址与 API Key 后会自动拉取模型列表，也可直接手动输入兼容模型 ID。'
                : 'Antigravity CLI (agy) 直接复用本机登录态，免配置密钥，可刷新本机可用模型列表或手动指定模型 ID。'}
            </p>
          </div>

          <div className="lg:col-span-5 border border-zinc-200 rounded-md p-3.5 bg-zinc-50/70 space-y-2 text-[11px] text-zinc-600">
            <div className="font-semibold text-zinc-900">
              {isThirdParty ? '页面直填说明' : 'Antigravity CLI (agy) 本机接入'}
            </div>
            {isAgyProvider ? (
              <>
                <div className="text-zinc-600">
                  无需填写 API Key 或配置环境变量，直接调用本机已登录的 <code className="font-mono text-zinc-900">agy</code> CLI 执行筹备、拆场、拆镜与视觉对账。
                </div>
                <button
                  type="button"
                  disabled={isFetchingModels}
                  onClick={handleManualFetchModels}
                  className="inline-flex items-center gap-1.5 h-8 px-3 rounded-md border border-zinc-300 bg-white text-zinc-800 text-[12px] font-medium hover:bg-zinc-100 disabled:opacity-50"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${isFetchingModels ? 'animate-spin' : ''}`} />
                  {isFetchingModels ? '拉取中…' : '刷新 agy 模型列表'}
                </button>
              </>
            ) : (
              <div className="text-zinc-500">
                在上方直接输入接口地址与 API Key 即可使用，无需设置环境变量；密钥仅保留在当前页面内存中，刷新页面后需重新输入以保护凭据安全。
              </div>
            )}
          </div>
        </div>

        {providerLoadError && (
          <div className="text-[12px] px-3 py-2 rounded-md border border-amber-200 bg-amber-50 text-amber-900">
            {providerLoadError}
          </div>
        )}

        {testResult && (
          <div
            className={`text-[12px] px-3 py-2.5 rounded-md border flex items-start gap-2 ${
              testResult.ok
                ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                : 'bg-red-50 border-red-200 text-red-900'
            }`}
          >
            {testResult.ok ? (
              <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-700" />
            ) : (
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-red-600" />
            )}
            <span>{testResult.message}</span>
          </div>
        )}
      </section>
      )}

      {/* 1. Pinned Cartridge Version Status (No Casual Swap — Formal Protocol Only per PRD 5.1 & 5.7) */}
      <section className="bg-white border border-zinc-200 rounded-lg p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h2 className="text-[14px] font-semibold text-zinc-900 flex items-center gap-2">
              <Cpu className="w-4 h-4 text-zinc-600" />
              当前项目钉死卡带状态（版本隔离保护）
            </h2>
            <p className="text-[12px] text-zinc-500 mt-0.5">
              项目立项或正式插带时将钉死卡带的不可变快照；收纳包后续升级不影响在产项目。如需换带，请前往筹备期履行立项级换带流程。
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => onNavigate('workshop')}
              className="inline-flex items-center gap-1.5 h-8 px-3 rounded-md border border-zinc-200 bg-white text-zinc-800 text-[12px] font-medium hover:bg-zinc-50"
            >
              <Package className="w-3.5 h-3.5" />
              打开收纳包与卡带工坊
            </button>
            <button
              type="button"
              onClick={() => onNavigate('prep')}
              className="inline-flex items-center gap-1.5 h-8 px-3 rounded-md bg-zinc-900 text-white text-[12px] font-medium hover:bg-zinc-800"
            >
              {activeCartridge ? '前往筹备期执行立项级换带' : '前往筹备期正式插带'}
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {activeCartridge ? (
          <div className="border border-zinc-200 rounded-md p-4 bg-zinc-50/70 space-y-2 text-[12px]">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="font-semibold text-zinc-900">
                {activeCartridge.manifest.name}{' '}
                <span className="font-mono text-zinc-500 font-normal">
                  ({activeCartridge.manifest.id} @ v
                  {project.cartridgeVersion ?? activeCartridge.manifest.version})
                </span>
              </div>
              <span className="text-[11px] font-mono text-emerald-700 font-medium">
                {activeCartridge.manifest.source === 'official' ? '官方卡带' : '用户自建'} · 快照已钉死
              </span>
            </div>
            <p className="text-zinc-600">{activeCartridge.manifest.description}</p>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-2 border-t border-zinc-200/80 text-[11px] font-mono text-zinc-600">
              <span>结构字段：{activeCartridge.schema.fields.length}</span>
              <span>QA 规则：{activeCartridge.qaRules.length} 条</span>
              <span>专家组：{activeCartridge.experts.length} 名</span>
              <span>校准时长上限：{activeCartridge.budget.calibratedMaxDurationSec}s</span>
            </div>
            {(() => {
              const soul = resolveCartridgeSoul(activeCartridge);
              const baseNames = activeCartridge.soul?.extendsSoulIds?.length
                ? activeCartridge.soul.extendsSoulIds.join(' + ')
                : 'physical_cinema (默认回落)';
              return (
                <div className="mt-2 pt-2.5 border-t border-zinc-200/80 space-y-1.5 text-[11px] text-zinc-700">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold text-zinc-900">
                      当前卡带灵魂（共魂底座：{baseNames}）
                    </span>
                    <span className="font-mono text-zinc-500">
                      默认出片通道：{soul.promptRecipe.defaultProviderId}
                    </span>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    <span className="px-2 py-0.5 rounded bg-white border border-zinc-200">
                      开机门：{soul.workflowModules.enablePrepGate ? '强校验' : '轻量直拍'}
                    </span>
                    <span className="px-2 py-0.5 rounded bg-white border border-zinc-200">
                      场记单：{soul.workflowModules.enableMemoryLedger ? '开启' : '自动隐藏'}
                    </span>
                    <span className="px-2 py-0.5 rounded bg-white border border-zinc-200">
                      多集模式：{soul.workflowModules.enableMultiEpisode ? '开启' : '单集'}
                    </span>
                  </div>
                  <div>
                    <strong className="text-zinc-900">美学基因：</strong>
                    {soul.aestheticDna.mediumStyle}
                  </div>
                  <div>
                    <strong className="text-zinc-900">声音规范：</strong>
                    {soul.aestheticDna.defaultAudioRule}
                  </div>
                </div>
              );
            })()}
            {hasNewerPouchVersion && latestInPouch && (
              <div className="mt-2 bg-amber-50 border border-amber-200 rounded p-2.5 text-[11px] text-amber-900">
                收纳包中已发布新版本 <strong>v{latestInPouch.manifest.version}</strong>。为保障在产项目一致性，当前项目仍锁定在{' '}
                <strong>v{project.cartridgeVersion}</strong>；如需升级，请前往「筹备期与开机门」发起立项级换带。
              </div>
            )}
          </div>
        ) : (
          <div className="border border-dashed border-amber-300 bg-amber-50/50 rounded-md p-4 text-[12px] text-amber-900">
            当前项目《{project.title}》处于<strong>裸机立项模式（未插带）</strong>。请在筹备期从收纳包选择一套已发布卡带正式插带。
          </div>
        )}
      </section>

      {/* 2. Expert Redline (Locked at Runtime) vs Method (Editable) Isolation */}
      <section className="bg-white border border-zinc-200 rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-[14px] font-semibold text-zinc-900">
              当前项目专家组：运行期红线强锁定与方法段微调
            </h2>
            <p className="text-[11px] text-zinc-500 mt-0.5">
              无论官方带或自建带，进入项目运行期后红线段均强制只读并按钉死版本覆盖；方法段支持项目内创作打法微调。
            </p>
          </div>
          {activeExpert && (
            <button
              type="button"
              disabled={isSkillRunning}
              onClick={() => onTestRunExpert(activeExpert.id)}
              className="inline-flex items-center gap-1.5 h-8 px-3 text-[12px] font-medium bg-zinc-900 text-white rounded-md hover:bg-zinc-800 disabled:opacity-50"
            >
              <Play className="w-3.5 h-3.5" />
              {isSkillRunning ? '专家推理中…' : `试运行：${activeExpert.name}`}
            </button>
          )}
        </div>

        {hydratedExperts.length === 0 ? (
          <div className="border border-dashed border-zinc-200 rounded-md p-6 text-center text-[12px] text-zinc-500">
            当前处于裸机模式，尚未挂载卡带专家组。插入卡带后自动装配对应专家。
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
            <div className="lg:col-span-4 space-y-2">
              {hydratedExperts.map((ex) => {
                const selected = activeExpert?.id === ex.id;
                return (
                  <button
                    key={ex.id}
                    type="button"
                    onClick={() => setSelectedExpertId(ex.id)}
                    className={`w-full text-left p-3 rounded-md border transition-colors ${
                      selected
                        ? 'border-zinc-900 bg-zinc-100'
                        : 'border-zinc-200 bg-white hover:bg-zinc-50'
                    }`}
                  >
                    <div className="flex items-center justify-between text-[12px]">
                      <span className="font-semibold text-zinc-900">{ex.name}</span>
                      <span className="font-mono text-[10px] text-zinc-500">v{ex.version}</span>
                    </div>
                    <div className="text-[11px] text-zinc-500 mt-0.5">{ex.stageScope}</div>
                  </button>
                );
              })}
            </div>

            {activeExpert && (
              <div className="lg:col-span-8 space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-[11px] bg-zinc-50 border border-zinc-200 rounded-md p-3">
                  <div>
                    <span className="font-semibold text-zinc-800">输入契约（仅投喂以下字段）：</span>
                    <div className="font-mono text-zinc-600 mt-0.5">
                      {activeExpert.inputContract.join(', ')}
                    </div>
                  </div>
                  <div>
                    <span className="font-semibold text-zinc-800">写入白名单（禁止触碰受保护字段）：</span>
                    <div className="font-mono text-zinc-600 mt-0.5">
                      {activeExpert.writableFields.join(', ') || '仅建议'}
                    </div>
                  </div>
                </div>

                {/* Redline Locked Block */}
                <div className="border border-zinc-300 rounded-md p-3.5 bg-zinc-100/70 space-y-1.5">
                  <div className="flex items-center justify-between text-[12px]">
                    <span className="font-semibold text-zinc-900 flex items-center gap-1.5">
                      <Lock className="w-3.5 h-3.5 text-[#C2410C]" />
                      红线段（运行期强制只读 · 加载期强覆盖）
                    </span>
                  </div>
                  <p className="text-[12px] text-zinc-700 leading-relaxed whitespace-pre-wrap">
                    {activeExpert.redline}
                  </p>
                </div>

                {/* Editable Method Block */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <label
                      htmlFor="expert-method-editor"
                      className="text-[12px] font-semibold text-zinc-900"
                    >
                      方法段（创作者可定制流派与打法）
                    </label>
                    <button
                      type="button"
                      onClick={() => onResetExpertMethod(activeExpert.id)}
                      className="inline-flex items-center gap-1 text-[11px] text-zinc-600 hover:text-zinc-900"
                    >
                      <RotateCcw className="w-3 h-3" />
                      恢复卡带默认方法
                    </button>
                  </div>
                  <textarea
                    id="expert-method-editor"
                    rows={4}
                    value={activeExpert.method}
                    onChange={(e) =>
                      onUpdateExpertMethod(activeExpert.id, e.target.value, activeExpert.enabled)
                    }
                    className="w-full p-3 text-[12px] border border-zinc-200 rounded-md leading-relaxed focus:outline-none focus:border-zinc-400"
                  />
                </div>
              </div>
            )}
          </div>
        )}
      </section>

      {/* 3. Execution History + Provider Adapters + JSON Import/Export */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <section className="lg:col-span-6 bg-white border border-zinc-200 rounded-lg p-5 space-y-3">
          <h3 className="text-[13px] font-semibold text-zinc-900">
            视频通道适配器注册表（{VIDEO_PROVIDER_ADAPTERS.length}）与 Mock 任务（
            {project.mockJobs.length}）
          </h3>
          <div className="divide-y divide-zinc-100 border border-zinc-200 rounded-md">
            {VIDEO_PROVIDER_ADAPTERS.map((a) => (
              <div key={a.config.id} className="p-3 text-[12px]">
                <div className="flex items-center justify-between">
                  <span className="font-medium text-zinc-900">{a.config.name}</span>
                  <span className="font-mono text-[11px] text-zinc-500">
                    ≤{a.config.maxDurationSec}s · {a.config.supportedAspectRatios.join('/')}
                  </span>
                </div>
                <div className="text-[11px] text-zinc-500 mt-0.5">{a.config.promptFormatNote}</div>
              </div>
            ))}
          </div>
          {project.skillHistory.length > 0 && (
            <div className="pt-2 space-y-1.5">
              <div className="text-[11px] font-semibold text-zinc-700">最近专家白名单执行审计</div>
              {project.skillHistory.slice(0, 4).map((h) => (
                <div
                  key={h.id}
                  className="text-[11px] border border-zinc-200 rounded p-2 flex items-center justify-between gap-2"
                >
                  <span className="truncate text-zinc-700">
                    {h.skillName} · 已应用 {h.appliedCount} / 跳过 {h.skippedCount}
                  </span>
                  <span className="font-mono text-zinc-400 shrink-0">
                    {h.executedAt.slice(11, 19)}
                  </span>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="lg:col-span-6 bg-white border border-zinc-200 rounded-lg p-5 space-y-4">
          <div>
            <h3 className="text-[13px] font-semibold text-zinc-900">
              项目数据备份与旧版 v1.0 兼容导入
            </h3>
            <p className="text-[11px] text-zinc-500 mt-0.5">
              支持导出标准项目 JSON（含钉死卡带版本快照）；导入旧版 v1.0 扁平项目 JSON 时将自动无损迁移。
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={onExportJSON}
              className="inline-flex items-center gap-1.5 h-9 px-3.5 text-[12px] font-medium bg-zinc-900 text-white rounded-md hover:bg-zinc-800"
            >
              <Download className="w-3.5 h-3.5" />
              导出当前项目 JSON
            </button>
            <label className="inline-flex items-center gap-1.5 h-9 px-3.5 text-[12px] font-medium border border-zinc-200 rounded-md text-zinc-700 hover:bg-zinc-50 cursor-pointer">
              <Upload className="w-3.5 h-3.5" />
              导入项目 JSON（兼容 v1.0）
              <input
                type="file"
                accept="application/json,.json"
                onChange={handleFileImport}
                className="hidden"
              />
            </label>
          </div>

          {importFeedback && (
            <div
              className={`text-[12px] px-3 py-2 rounded-md border flex items-center gap-1.5 ${
                importFeedback.ok
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                  : 'bg-red-50 border-red-200 text-red-800'
              }`}
            >
              {importFeedback.ok ? (
                <CheckCircle2 className="w-4 h-4 shrink-0" />
              ) : (
                <AlertTriangle className="w-4 h-4 shrink-0" />
              )}
              <span>{importFeedback.message}</span>
            </div>
          )}

          <div className="pt-4 border-t border-zinc-200 flex items-center justify-between">
            <span className="text-[11px] text-zinc-500">
              重置本地缓存并恢复全部 3 套官方示例项目（收纳包自建卡带不受影响）。
            </span>
            <button
              type="button"
              onClick={onResetWorkspace}
              className="h-8 px-3 text-[12px] font-medium border border-red-200 text-red-700 rounded-md hover:bg-red-50 shrink-0"
            >
              重置示例项目
            </button>
          </div>
        </section>
      </div>
    </div>
  );
}
