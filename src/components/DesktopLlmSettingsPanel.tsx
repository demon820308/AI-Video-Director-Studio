import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  RefreshCw,
  Plus,
  Trash2,
  Copy,
  Eye,
  EyeOff,
} from 'lucide-react';
import { storageAdapter } from '../lib/storageAdapter';
import {
  DEFAULT_LLM_STORE,
  fetchLlmModels,
  formatTauriError,
  LLM_PROFILE_TEMPLATES,
  testLlmConnectivity,
  type AgyModelOption,
  type AgyStatus,
  type LlmConfigStore,
  type LlmProfile,
  type LlmProtocol,
} from '../lib/llmClient';

const PROTOCOL_LABELS: Record<LlmProtocol, string> = {
  agy: 'Antigravity CLI',
  openai_compatible: 'OpenAI 兼容',
  gemini: 'Gemini API',
  anthropic: 'Anthropic 协议',
};

interface DesktopLlmSettingsPanelProps {
  llmStore?: LlmConfigStore;
  agyStatus?: AgyStatus | null;
  onSaveLlmStore?: (store: LlmConfigStore) => Promise<void>;
  onRefreshAgyStatus?: () => Promise<void>;
}

export function DesktopLlmSettingsPanel({
  llmStore = DEFAULT_LLM_STORE,
  agyStatus = null,
  onSaveLlmStore,
  onRefreshAgyStatus,
}: DesktopLlmSettingsPanelProps) {
  const [selectedProfileId, setSelectedProfileId] = useState<string>(llmStore.activeProfileId);
  const [draftProfile, setDraftProfile] = useState<LlmProfile>(
    () =>
      llmStore.profiles.find((p) => p.id === llmStore.activeProfileId) ??
      llmStore.profiles[0] ??
      DEFAULT_LLM_STORE.profiles[0]
  );
  const [showApiKey, setShowApiKey] = useState(false);
  const [llmSaving, setLlmSaving] = useState(false);
  const [llmTesting, setLlmTesting] = useState(false);
  const [agyRefreshing, setAgyRefreshing] = useState(false);
  const [fetchedModels, setFetchedModels] = useState<AgyModelOption[]>([]);
  const [modelsLoading, setModelsLoading] = useState(false);
  const [modelsNote, setModelsNote] = useState('');
  const [customModelMode, setCustomModelMode] = useState(false);
  const [llmFeedback, setLlmFeedback] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  useEffect(() => {
    const found =
      llmStore.profiles.find((p) => p.id === selectedProfileId) ??
      llmStore.profiles.find((p) => p.id === llmStore.activeProfileId) ??
      llmStore.profiles[0];
    if (found) {
      setSelectedProfileId(found.id);
      setDraftProfile(found);
    }
  }, [llmStore, selectedProfileId]);

  useEffect(() => {
    if (draftProfile.protocol === 'agy' || !storageAdapter.isDesktop()) {
      return;
    }
    const base = draftProfile.baseUrl.trim();
    const key = draftProfile.apiKey.trim();
    const isLocal = base.includes('localhost') || base.includes('127.0.0.1');
    const readyToFetch =
      draftProfile.protocol === 'openai_compatible'
        ? Boolean(base && (key || isLocal))
        : Boolean(key);

    if (!readyToFetch) {
      setFetchedModels([]);
      setModelsNote('');
      return;
    }

    let cancelled = false;
    const timer = window.setTimeout(async () => {
      setModelsLoading(true);
      setModelsNote('');
      try {
        const list = await fetchLlmModels(draftProfile);
        if (cancelled) return;
        setFetchedModels(list);
        setCustomModelMode(false);
        setModelsNote(`已自动获取 ${list.length} 个可用模型`);
        setDraftProfile((prev) =>
          list.some((m) => m.id === prev.model) ? prev : { ...prev, model: list[0].id }
        );
      } catch (err) {
        if (cancelled) return;
        setFetchedModels([]);
        setModelsNote(formatTauriError(err, '未能自动获取模型列表，请手动填写模型名称'));
      } finally {
        if (!cancelled) setModelsLoading(false);
      }
    }, 600);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [draftProfile.id, draftProfile.protocol, draftProfile.baseUrl, draftProfile.apiKey]);

  const handleSelectProfile = (profile: LlmProfile) => {
    setSelectedProfileId(profile.id);
    setDraftProfile(profile);
    setFetchedModels([]);
    setModelsNote('');
    setCustomModelMode(false);
    setLlmFeedback(null);
  };

  const handleAddProfileFromTemplate = async (templateId: string) => {
    if (!onSaveLlmStore) return;
    const tpl =
      LLM_PROFILE_TEMPLATES.find((t) => t.id === templateId) ?? LLM_PROFILE_TEMPLATES[0];
    const created: LlmProfile = {
      id: `profile-${Date.now().toString(36)}`,
      name: tpl.name,
      vendor: tpl.vendor,
      protocol: tpl.protocol,
      baseUrl: tpl.baseUrl,
      apiKey: '',
      model: tpl.model,
    };
    const nextStore: LlmConfigStore = {
      ...llmStore,
      profiles: [...llmStore.profiles, created],
    };
    await onSaveLlmStore(nextStore);
    handleSelectProfile(created);
    setLlmFeedback({ kind: 'ok', text: `已新建「${created.name}」，请补充密钥或点击设为当前使用。` });
  };

  const handleDuplicateProfile = async (profile: LlmProfile) => {
    if (!onSaveLlmStore) return;
    const copy: LlmProfile = {
      ...profile,
      id: `profile-${Date.now().toString(36)}`,
      name: `${profile.name} 副本`,
    };
    await onSaveLlmStore({
      ...llmStore,
      profiles: [...llmStore.profiles, copy],
    });
    handleSelectProfile(copy);
  };

  const handleDeleteProfile = async (profileId: string) => {
    if (!onSaveLlmStore || llmStore.profiles.length <= 1) return;
    const remaining = llmStore.profiles.filter((p) => p.id !== profileId);
    const nextActiveId =
      llmStore.activeProfileId === profileId ? remaining[0].id : llmStore.activeProfileId;
    await onSaveLlmStore({
      activeProfileId: nextActiveId,
      profiles: remaining,
    });
    if (selectedProfileId === profileId) {
      handleSelectProfile(remaining[0]);
    }
  };

  const handleActivateProfile = async (profileToActivate: LlmProfile) => {
    if (!onSaveLlmStore) return;
    setLlmFeedback(null);
    setLlmSaving(true);
    try {
      const exists = llmStore.profiles.some((p) => p.id === profileToActivate.id);
      const nextProfiles = exists
        ? llmStore.profiles.map((p) => (p.id === profileToActivate.id ? profileToActivate : p))
        : [...llmStore.profiles, profileToActivate];
      await onSaveLlmStore({
        activeProfileId: profileToActivate.id,
        profiles: nextProfiles,
      });
      setLlmFeedback({
        kind: 'ok',
        text: `已切换当前推理模型为：${profileToActivate.vendor} · ${profileToActivate.model || profileToActivate.name}`,
      });
    } catch (err) {
      setLlmFeedback({ kind: 'err', text: formatTauriError(err, '切换模型失败') });
    } finally {
      setLlmSaving(false);
    }
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!onSaveLlmStore) return;
    setLlmFeedback(null);
    setLlmSaving(true);
    try {
      const exists = llmStore.profiles.some((p) => p.id === draftProfile.id);
      const nextProfiles = exists
        ? llmStore.profiles.map((p) => (p.id === draftProfile.id ? draftProfile : p))
        : [...llmStore.profiles, draftProfile];
      await onSaveLlmStore({
        activeProfileId: llmStore.activeProfileId,
        profiles: nextProfiles,
      });
      setLlmFeedback({ kind: 'ok', text: `已保存「${draftProfile.name}」配置。` });
    } catch (err) {
      setLlmFeedback({
        kind: 'err',
        text: formatTauriError(err, '保存模型配置失败'),
      });
    } finally {
      setLlmSaving(false);
    }
  };

  const handleFetchModelsManual = async () => {
    if (!storageAdapter.isDesktop()) {
      setModelsNote('请在 Tauri 桌面端获取远端模型列表。');
      return;
    }
    setModelsLoading(true);
    setModelsNote('');
    try {
      const list = await fetchLlmModels(draftProfile);
      setFetchedModels(list);
      setCustomModelMode(false);
      setModelsNote(`已获取 ${list.length} 个可用模型`);
      if (list.length > 0 && !list.some((m) => m.id === draftProfile.model)) {
        setDraftProfile((prev) => ({ ...prev, model: list[0].id }));
      }
    } catch (err) {
      setFetchedModels([]);
      setModelsNote(formatTauriError(err, '未能获取模型列表，请手动填写模型名称'));
    } finally {
      setModelsLoading(false);
    }
  };

  const handleTestLlm = async () => {
    if (!storageAdapter.isDesktop()) {
      setLlmFeedback({
        kind: 'err',
        text: '当前为浏览器预览模式，请在 Tauri 桌面端测试直连推理与 agy CLI。',
      });
      return;
    }
    setLlmFeedback(null);
    setLlmTesting(true);
    try {
      const res = await testLlmConnectivity(draftProfile);
      setLlmFeedback({
        kind: 'ok',
        text: `连通正常（${res.model} · ${res.elapsedMs}ms）：${res.reply}`,
      });
    } catch (err) {
      setLlmFeedback({
        kind: 'err',
        text: formatTauriError(err, '模型连通性测试失败'),
      });
    } finally {
      setLlmTesting(false);
    }
  };

  const handleRefreshAgy = async () => {
    if (!onRefreshAgyStatus) return;
    setAgyRefreshing(true);
    try {
      await onRefreshAgyStatus();
    } finally {
      setAgyRefreshing(false);
    }
  };

  return (
    <>
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Left: Multi-profile list + quick template creator */}
          <div className="lg:col-span-5 bg-white border border-[#E2E8F0] rounded-lg overflow-hidden">
            <div className="px-4 py-3.5 border-b border-[#ECEEF2] flex items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold text-[#111827]">已配置推理模型</h2>
                <p className="text-[11px] text-[#64748B]">
                  支持保存多个模型，点击「选用」随时切换
                </p>
              </div>
              <div className="relative">
                <select
                  aria-label="从预设模板新增模型"
                  value=""
                  onChange={(e) => {
                    if (e.target.value) {
                      void handleAddProfileFromTemplate(e.target.value);
                    }
                  }}
                  className="appearance-none rounded-md bg-[#18181B] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#27272A] cursor-pointer focus:outline-none"
                >
                  <option value="" disabled>
                    + 新增模型
                  </option>
                  {LLM_PROFILE_TEMPLATES.map((tpl) => (
                    <option key={tpl.id} value={tpl.id} className="bg-white text-[#111827]">
                      {tpl.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="divide-y divide-[#ECEEF2]">
              {llmStore.profiles.map((profile) => {
                const isSelected = profile.id === draftProfile.id;
                const isActive = profile.id === llmStore.activeProfileId;
                return (
                  <div
                    key={profile.id}
                    className={`p-4 transition-colors ${
                      isSelected ? 'bg-[#F1F4F8]' : 'hover:bg-[#FAFBFD]'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <button
                        type="button"
                        onClick={() => handleSelectProfile(profile)}
                        className="text-left flex-1 min-w-0"
                      >
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="text-sm font-semibold text-[#111827] truncate">
                            {profile.name}
                          </span>
                          {isActive && (
                            <span className="px-1.5 py-0.5 rounded bg-[#DCFCE7] text-[#15803D] text-[10px] font-semibold">
                              当前使用
                            </span>
                          )}
                        </div>
                        <div className="mt-1 flex items-center gap-1.5 text-[11px] text-[#64748B] flex-wrap">
                          <span className="px-1.5 py-0.5 rounded bg-[#EEF1F5] text-[#334155] font-medium">
                            {profile.vendor}
                          </span>
                          <span>·</span>
                          <span>{PROTOCOL_LABELS[profile.protocol]}</span>
                        </div>
                        <div className="mt-1 font-mono text-[11px] text-[#475569] truncate">
                          {profile.model || '未填写模型 ID'}
                        </div>
                      </button>

                      <div className="flex items-center gap-1 shrink-0">
                        {!isActive && (
                          <button
                            type="button"
                            onClick={() => void handleActivateProfile(profile)}
                            className="px-2.5 py-1 rounded border border-[#DCE1E8] bg-white text-[11px] font-medium text-[#111827] hover:border-[#18181B]"
                          >
                            选用
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => void handleDuplicateProfile(profile)}
                          aria-label={`复制配置 ${profile.name}`}
                          className="p-1.5 rounded border border-[#DCE1E8] bg-white text-[#64748B] hover:text-[#111827]"
                        >
                          <Copy className="h-3 w-3" />
                        </button>
                        {llmStore.profiles.length > 1 && (
                          <button
                            type="button"
                            onClick={() => void handleDeleteProfile(profile.id)}
                            aria-label={`删除配置 ${profile.name}`}
                            className="p-1.5 rounded border border-[#DCE1E8] bg-white text-[#64748B] hover:text-[#DC2626] hover:border-[#FCA5A5]"
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Right: Profile editor & connection tester */}
          <form
            onSubmit={handleSaveProfile}
            className="lg:col-span-7 bg-white border border-[#E2E8F0] rounded-lg p-6 space-y-5"
          >
            <div className="flex flex-wrap items-start justify-between gap-3 pb-4 border-b border-[#ECEEF2]">
              <div>
                <div className="text-xs font-mono text-[#64748B]">
                  {draftProfile.vendor} · {PROTOCOL_LABELS[draftProfile.protocol]}
                </div>
                <h3 className="text-lg font-bold text-[#111827] mt-0.5">{draftProfile.name}</h3>
              </div>
              {draftProfile.id === llmStore.activeProfileId ? (
                <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-[#F0FDF4] border border-[#BBF7D0] text-xs font-medium text-[#15803D]">
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  <span>当前启用中</span>
                </span>
              ) : (
                <button
                  type="button"
                  disabled={llmSaving}
                  onClick={() => void handleActivateProfile(draftProfile)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[#18181B] bg-white text-xs font-medium text-[#111827] hover:bg-[#18181B] hover:text-white transition-colors"
                >
                  <Plus className="h-3.5 w-3.5 rotate-45 hidden" />
                  <span>设为当前使用</span>
                </button>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div>
                <label htmlFor="llm-profile-name" className="block text-xs font-medium text-[#475569] mb-1">
                  配置名称
                </label>
                <input
                  id="llm-profile-name"
                  type="text"
                  value={draftProfile.name}
                  onChange={(e) => setDraftProfile((prev) => ({ ...prev, name: e.target.value }))}
                  placeholder="例如：MiniMax 主力"
                  className="w-full rounded-md border border-[#DCE1E8] px-3 py-2 text-xs focus:border-[#18181B] focus:outline-none"
                />
              </div>
              <div>
                <label htmlFor="llm-profile-vendor" className="block text-xs font-medium text-[#475569] mb-1">
                  提供商 (Vendor)
                </label>
                <input
                  id="llm-profile-vendor"
                  type="text"
                  value={draftProfile.vendor}
                  onChange={(e) => setDraftProfile((prev) => ({ ...prev, vendor: e.target.value }))}
                  placeholder="MiniMax / DeepSeek / OpenAI..."
                  className="w-full rounded-md border border-[#DCE1E8] px-3 py-2 text-xs focus:border-[#18181B] focus:outline-none"
                />
              </div>
              <div>
                <label htmlFor="llm-profile-protocol" className="block text-xs font-medium text-[#475569] mb-1">
                  接口协议 (Protocol)
                </label>
                <select
                  id="llm-profile-protocol"
                  value={draftProfile.protocol}
                  onChange={(e) => {
                    const nextProto = e.target.value as LlmProtocol;
                    setFetchedModels([]);
                    setModelsNote('');
                    setCustomModelMode(false);
                    setDraftProfile((prev) => ({
                      ...prev,
                      protocol: nextProto,
                      baseUrl:
                        nextProto === 'agy'
                          ? ''
                          : nextProto === 'gemini' && !prev.baseUrl
                          ? 'https://generativelanguage.googleapis.com/v1beta'
                          : nextProto === 'anthropic' && !prev.baseUrl
                          ? 'https://api.anthropic.com/v1'
                          : nextProto === 'openai_compatible' && !prev.baseUrl
                          ? 'https://api.deepseek.com/v1'
                          : prev.baseUrl,
                    }));
                  }}
                  className="w-full rounded-md border border-[#DCE1E8] bg-white px-3 py-2 text-xs focus:border-[#18181B] focus:outline-none"
                >
                  <option value="agy">Antigravity CLI (agy)</option>
                  <option value="openai_compatible">OpenAI 兼容 (/chat/completions)</option>
                  <option value="anthropic">Anthropic 协议 (/messages)</option>
                  <option value="gemini">Google Gemini API</option>
                </select>
              </div>
            </div>

            {draftProfile.protocol === 'agy' ? (
              <div className="p-4 rounded-lg border border-[#ECEEF2] bg-[#FAFBFD] space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-xs space-y-0.5">
                    <div className="font-semibold text-[#111827]">
                      agy CLI 状态：
                      {agyStatus?.installed ? (
                        agyStatus.loggedIn ? (
                          <span className="text-[#16A34A] ml-1">
                            已就绪（{agyStatus.models.length} 个可用模型）
                          </span>
                        ) : (
                          <span className="text-[#B45309] ml-1">已安装但未登录</span>
                        )
                      ) : (
                        <span className="text-[#DC2626] ml-1">未检测到 agy CLI</span>
                      )}
                    </div>
                    {agyStatus?.binPath && (
                      <div className="font-mono text-[11px] text-[#64748B]">{agyStatus.binPath}</div>
                    )}
                    {agyStatus?.error && <div className="text-[11px] text-[#B45309]">{agyStatus.error}</div>}
                  </div>
                  <button
                    type="button"
                    onClick={handleRefreshAgy}
                    disabled={agyRefreshing}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[#DCE1E8] bg-white text-xs font-medium text-[#111827] hover:bg-[#F8FAFC] disabled:opacity-50"
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${agyRefreshing ? 'animate-spin' : ''}`} />
                    <span>刷新 agy 状态</span>
                  </button>
                </div>

                <div>
                  <label htmlFor="agy-model-select" className="block text-xs font-medium text-[#475569] mb-1">
                    agy 推理模型
                  </label>
                  {agyStatus && agyStatus.models.length > 0 ? (
                    <select
                      id="agy-model-select"
                      value={draftProfile.model}
                      onChange={(e) => setDraftProfile((prev) => ({ ...prev, model: e.target.value }))}
                      className="w-full rounded-md border border-[#DCE1E8] bg-white px-3 py-2 text-xs text-[#111827] focus:border-[#18181B] focus:outline-none"
                    >
                      {!agyStatus.models.some((m) => m.id === draftProfile.model) && draftProfile.model && (
                        <option value={draftProfile.model}>{draftProfile.model}</option>
                      )}
                      {agyStatus.models.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.label} ({m.id})
                        </option>
                      ))}
                    </select>
                  ) : (
                    <input
                      id="agy-model-select"
                      type="text"
                      value={draftProfile.model}
                      onChange={(e) => setDraftProfile((prev) => ({ ...prev, model: e.target.value }))}
                      placeholder="例如：gemini-4-hydrogen-medium"
                      className="w-full rounded-md border border-[#DCE1E8] bg-white px-3 py-2 font-mono text-xs text-[#111827] focus:border-[#18181B] focus:outline-none"
                    />
                  )}
                </div>
              </div>
            ) : (
              <div className="space-y-4">
                <div>
                  <label htmlFor="llm-base-url" className="block text-xs font-medium text-[#475569] mb-1">
                    API Base URL
                  </label>
                  <input
                    id="llm-base-url"
                    type="text"
                    value={draftProfile.baseUrl}
                    onChange={(e) => setDraftProfile((prev) => ({ ...prev, baseUrl: e.target.value }))}
                    placeholder="https://api.minimaxi.com/anthropic/v1"
                    className="w-full rounded-md border border-[#DCE1E8] px-3 py-2 font-mono text-xs focus:border-[#18181B] focus:outline-none"
                  />
                </div>

                <div>
                  <label htmlFor="llm-api-key" className="block text-xs font-medium text-[#475569] mb-1">
                    API Key（Ollama 本地服务可留空）
                  </label>
                  <div className="relative">
                    <input
                      id="llm-api-key"
                      type={showApiKey ? 'text' : 'password'}
                      value={draftProfile.apiKey}
                      onChange={(e) => setDraftProfile((prev) => ({ ...prev, apiKey: e.target.value }))}
                      placeholder="sk-..."
                      className="w-full rounded-md border border-[#DCE1E8] pl-3 pr-9 py-2 font-mono text-xs focus:border-[#18181B] focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => setShowApiKey((v) => !v)}
                      aria-label={showApiKey ? '隐藏 API Key' : '显示 API Key'}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[#64748B] hover:text-[#111827]"
                    >
                      {showApiKey ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                    </button>
                  </div>
                </div>

                <div>
                  <div className="flex items-center justify-between gap-2 mb-1">
                    <label htmlFor="llm-model-name" className="block text-xs font-medium text-[#475569]">
                      模型名称 (Model)
                    </label>
                    <div className="flex items-center gap-2">
                      {fetchedModels.length > 0 && (
                        <button
                          type="button"
                          onClick={() => setCustomModelMode((v) => !v)}
                          className="text-[11px] text-[#64748B] hover:text-[#111827] underline"
                        >
                          {customModelMode ? '选列表' : '手填'}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={handleFetchModelsManual}
                        disabled={modelsLoading}
                        className="inline-flex items-center gap-1 text-[11px] font-medium text-[#111827] hover:underline disabled:opacity-50"
                      >
                        <RefreshCw className={`h-3 w-3 ${modelsLoading ? 'animate-spin' : ''}`} />
                        <span>{modelsLoading ? '获取中...' : '获取模型列表'}</span>
                      </button>
                    </div>
                  </div>
                  {fetchedModels.length > 0 && !customModelMode ? (
                    <select
                      id="llm-model-name"
                      value={draftProfile.model}
                      onChange={(e) => setDraftProfile((prev) => ({ ...prev, model: e.target.value }))}
                      className="w-full rounded-md border border-[#DCE1E8] bg-white px-3 py-2 font-mono text-xs focus:border-[#18181B] focus:outline-none"
                    >
                      {!fetchedModels.some((m) => m.id === draftProfile.model) && draftProfile.model && (
                        <option value={draftProfile.model}>{draftProfile.model}</option>
                      )}
                      {fetchedModels.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.label === m.id ? m.id : `${m.label} (${m.id})`}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <input
                      id="llm-model-name"
                      type="text"
                      value={draftProfile.model}
                      onChange={(e) => setDraftProfile((prev) => ({ ...prev, model: e.target.value }))}
                      placeholder="例如：MiniMax-M2.5 / deepseek-chat"
                      className="w-full rounded-md border border-[#DCE1E8] px-3 py-2 font-mono text-xs focus:border-[#18181B] focus:outline-none"
                    />
                  )}
                  {modelsNote && <p className="text-[11px] text-[#64748B] mt-1">{modelsNote}</p>}
                </div>
              </div>
            )}

            <div className="pt-1">
              <label htmlFor="llm-cost-per-call" className="block text-xs font-medium text-[#475569] mb-1">
                单次调用参考单价 (USD/次，选填，用于立项成本拆解)
              </label>
              <input
                id="llm-cost-per-call"
                type="number"
                min={0}
                step="0.001"
                value={draftProfile.costPerCallUsd ?? ''}
                onChange={(e) => {
                  const val = e.target.value.trim();
                  const num = val ? Number(val) : undefined;
                  setDraftProfile((prev) => ({
                    ...prev,
                    costPerCallUsd: num !== undefined && Number.isFinite(num) && num > 0 ? num : undefined,
                  }));
                }}
                placeholder="留空则立项成本拆解显示「未配置单价」"
                className="w-full sm:w-64 rounded-md border border-[#DCE1E8] px-3 py-1.5 font-mono text-xs focus:border-[#18181B] focus:outline-none"
              />
            </div>

            {llmFeedback && (
              <p
                className={`text-xs font-medium ${
                  llmFeedback.kind === 'ok' ? 'text-[#16A34A]' : 'text-[#DC2626]'
                }`}
              >
                {llmFeedback.text}
              </p>
            )}

            <div className="flex flex-wrap items-center gap-2.5 pt-2 border-t border-[#ECEEF2]">
              <button
                type="submit"
                disabled={llmSaving}
                className="px-4 py-2 rounded-md bg-[#18181B] text-xs font-medium text-white hover:bg-[#27272A] disabled:opacity-50"
              >
                {llmSaving ? '保存中...' : '保存配置'}
              </button>
              <button
                type="button"
                onClick={handleTestLlm}
                disabled={llmTesting}
                className="px-4 py-2 rounded-md border border-[#DCE1E8] bg-white text-xs font-medium text-[#111827] hover:bg-[#F8FAFC] disabled:opacity-50"
              >
                {llmTesting ? '测试中...' : '测试连通性'}
              </button>
            </div>
          </form>
        </div>
    </>
  );
}
