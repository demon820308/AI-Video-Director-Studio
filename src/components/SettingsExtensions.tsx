import { useEffect, useState } from 'react';
import {
  Play,
  Download,
  Upload,
  RotateCcw,
  CheckCircle2,
  RefreshCw,
  Plus,
  Trash2,
  Copy,
  Eye,
  EyeOff,
} from 'lucide-react';
import type { Project, SkillDefinition, SkillId } from '../types/studio';
import { VIDEO_PROVIDER_ADAPTERS } from '../providers/providerRegistry';
import { PROJECTS_STORAGE_KEY, storageAdapter } from '../lib/storageAdapter';
import { MediaSettingsPanel } from './MediaSettingsPanel';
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

interface SettingsExtensionsProps {
  project: Project;
  skills: SkillDefinition[];
  workspaceDir?: string | null;
  llmStore?: LlmConfigStore;
  agyStatus?: AgyStatus | null;
  onChangeWorkspaceDir?: (dir: string, migrate?: boolean) => Promise<void>;
  onSaveLlmStore?: (store: LlmConfigStore) => Promise<void>;
  onRefreshAgyStatus?: () => Promise<void>;
  onUpdateSkills: (skills: SkillDefinition[]) => void;
  onTestSkill: (skillId: SkillId) => void;
  onExportJSON: () => void;
  onExportMarkdown: () => void;
  onImportJSON: (raw: string) => void;
  onResetDemoData: () => void;
}

const PROTOCOL_LABELS: Record<LlmProtocol, string> = {
  agy: 'Antigravity CLI',
  openai_compatible: 'OpenAI 兼容',
  gemini: 'Gemini API',
  anthropic: 'Anthropic 协议',
};

export function SettingsExtensions({
  project,
  skills,
  workspaceDir = null,
  llmStore = DEFAULT_LLM_STORE,
  agyStatus = null,
  onChangeWorkspaceDir,
  onSaveLlmStore,
  onRefreshAgyStatus,
  onUpdateSkills,
  onTestSkill,
  onExportJSON,
  onExportMarkdown,
  onImportJSON,
  onResetDemoData,
}: SettingsExtensionsProps) {
  const [activeTab, setActiveTab] = useState<'skills' | 'llm' | 'media' | 'providers' | 'storage'>('skills');
  const [editingSkillId, setEditingSkillId] = useState<SkillId>('director');
  const [importError, setImportError] = useState('');
  const [workspaceInput, setWorkspaceInput] = useState(workspaceDir ?? '');
  const [workspaceBusy, setWorkspaceBusy] = useState(false);
  const [migrateWorkspace, setMigrateWorkspace] = useState(true);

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
    setWorkspaceInput(workspaceDir ?? '');
  }, [workspaceDir]);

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
    if (activeTab !== 'llm' || draftProfile.protocol === 'agy' || !storageAdapter.isDesktop()) {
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
  }, [activeTab, draftProfile.id, draftProfile.protocol, draftProfile.baseUrl, draftProfile.apiKey]);

  const activeSkill = skills.find((s) => s.id === editingSkillId) ?? skills[0];

  const storageBytes = (() => {
    if (workspaceDir) return null;
    try {
      const raw = localStorage.getItem(PROJECTS_STORAGE_KEY) || '';
      return (new Blob([raw]).size / 1024).toFixed(1);
    } catch {
      return '0.0';
    }
  })();

  const handleWorkspaceSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!onChangeWorkspaceDir || !workspaceInput.trim()) return;
    setWorkspaceBusy(true);
    try {
      await onChangeWorkspaceDir(workspaceInput.trim(), migrateWorkspace);
    } finally {
      setWorkspaceBusy(false);
    }
  };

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

  const handleToggleSkill = (id: SkillId) => {
    onUpdateSkills(
      skills.map((s) => (s.id === id ? { ...s, enabled: !s.enabled } : s))
    );
  };

  const handleUpdateSkillPrompt = (id: SkillId, systemPrompt: string) => {
    onUpdateSkills(
      skills.map((s) => (s.id === id ? { ...s, systemPrompt } : s))
    );
  };

  const handleFileImport = (file: File | undefined) => {
    if (!file) return;
    setImportError('');
    const reader = new FileReader();
    reader.onload = () => {
      const content = typeof reader.result === 'string' ? reader.result : '';
      if (!content) {
        setImportError('读取文件失败。');
        return;
      }
      onImportJSON(content);
    };
    reader.readAsText(file);
  };

  return (
    <div className="max-w-[1280px] mx-auto px-4 sm:px-6 lg:px-8 py-7 space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-[#111827]">设置与扩展中心</h1>
        <p className="text-sm text-[#64748B] mt-1">
          独立管理五大专业 Skill 模块、标准化视频生成 Provider Adapter 注册表、以及本地存储与资料包导入导出。
        </p>
      </div>

      {/* Tab Navigation */}
      <div className="flex items-center gap-1 p-1 bg-[#EEF1F5] rounded-lg w-fit max-w-full overflow-x-auto">
        <button
          type="button"
          onClick={() => setActiveTab('skills')}
          className={`px-3.5 py-1.5 text-xs font-medium rounded-md whitespace-nowrap ${
            activeTab === 'skills' ? 'bg-white text-[#111827] shadow-xs' : 'text-[#475569]'
          }`}
        >
          五大专业 Skill 注册表
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('llm')}
          className={`px-3.5 py-1.5 text-xs font-medium rounded-md whitespace-nowrap ${
            activeTab === 'llm' ? 'bg-white text-[#111827] shadow-xs' : 'text-[#475569]'
          }`}
        >
          文本推理模型 (LLM &amp; AGY)
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('media')}
          className={`px-3.5 py-1.5 text-xs font-medium rounded-md whitespace-nowrap ${
            activeTab === 'media' ? 'bg-white text-[#111827] shadow-xs' : 'text-[#475569]'
          }`}
        >
          媒体生成引擎 (生图 / 生视频)
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('providers')}
          className={`px-3.5 py-1.5 text-xs font-medium rounded-md whitespace-nowrap ${
            activeTab === 'providers' ? 'bg-white text-[#111827] shadow-xs' : 'text-[#475569]'
          }`}
        >
          Provider Adapter 注册表与任务记录
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('storage')}
          className={`px-3.5 py-1.5 text-xs font-medium rounded-md whitespace-nowrap ${
            activeTab === 'storage' ? 'bg-white text-[#111827] shadow-xs' : 'text-[#475569]'
          }`}
        >
          导入导出与本地存储
        </button>
      </div>

      {activeTab === 'skills' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          <div className="lg:col-span-5 bg-white border border-[#E2E8F0] rounded-lg divide-y divide-[#ECEEF2] overflow-hidden">
            {skills.map((skill) => {
              const isSelected = skill.id === activeSkill.id;
              return (
                <div
                  key={skill.id}
                  className={`p-4 flex items-start justify-between gap-3 ${
                    isSelected ? 'bg-[#F1F4F8]' : 'hover:bg-[#FAFBFD]'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => setEditingSkillId(skill.id)}
                    className="text-left flex-1 min-w-0"
                  >
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-semibold text-[#111827]">{skill.name}</span>
                      <span className="font-mono text-[11px] text-[#64748B]">v{skill.version}</span>
                    </div>
                    <p className="text-xs text-[#64748B] mt-1">{skill.stageScope}</p>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleToggleSkill(skill.id)}
                    className={`px-2.5 py-1 rounded text-xs font-medium border whitespace-nowrap shrink-0 ${
                      skill.enabled
                        ? 'border-[#BBF7D0] bg-[#F0FDF4] text-[#15803D]'
                        : 'border-[#DCE1E8] bg-white text-[#64748B]'
                    }`}
                  >
                    {skill.enabled ? '已启用' : '已停用'}
                  </button>
                </div>
              );
            })}
          </div>

          <div className="lg:col-span-7 bg-white border border-[#E2E8F0] rounded-lg p-6 space-y-5">
            <div className="flex flex-wrap items-start justify-between gap-3 pb-4 border-b border-[#ECEEF2]">
              <div>
                <div className="font-mono text-xs text-[#64748B]">
                  {activeSkill.englishName} · v{activeSkill.version}
                </div>
                <h2 className="text-lg font-bold text-[#111827] mt-0.5">{activeSkill.name}</h2>
              </div>
              <button
                type="button"
                disabled={!activeSkill.enabled}
                onClick={() => onTestSkill(activeSkill.id)}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md bg-[#18181B] text-xs font-medium text-white hover:bg-[#27272A] disabled:opacity-40 whitespace-nowrap"
              >
                <Play className="h-3.5 w-3.5" />
                <span>独立运行测试</span>
              </button>
            </div>

            <p className="text-[13px] text-[#475569] leading-relaxed">{activeSkill.description}</p>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
              <div className="p-3.5 rounded-md bg-[#FAFBFD] border border-[#ECEEF2]">
                <div className="font-semibold text-[#334155] mb-1.5">输入数据契约（Input）</div>
                <div className="font-mono text-[#475569] space-y-1">
                  {activeSkill.inputContract.map((item) => (
                    <div key={item}>· {item}</div>
                  ))}
                </div>
              </div>
              <div className="p-3.5 rounded-md bg-[#FAFBFD] border border-[#ECEEF2]">
                <div className="font-semibold text-[#334155] mb-1.5">输出提案契约（Output）</div>
                <div className="font-mono text-[#475569] space-y-1">
                  {activeSkill.outputContract.map((item) => (
                    <div key={item}>· {item}</div>
                  ))}
                </div>
              </div>
            </div>

            <div>
              <label htmlFor="skill-system-prompt" className="block text-xs font-semibold text-[#334155] mb-1.5">
                独立 Skill 专业规则指令（可热修改、不硬编码进业务页面）
              </label>
              <textarea
                id="skill-system-prompt"
                rows={4}
                value={activeSkill.systemPrompt}
                onChange={(e) => handleUpdateSkillPrompt(activeSkill.id, e.target.value)}
                className="w-full rounded-md border border-[#DCE1E8] bg-[#FAFBFD] px-3 py-2 text-xs leading-relaxed text-[#111827] focus:border-[#18181B] focus:bg-white focus:outline-none"
              />
            </div>

            {/* Execution History */}
            <div className="pt-4 border-t border-[#ECEEF2]">
              <h3 className="text-xs font-semibold text-[#334155] mb-2">
                本项目 Skill 调用追溯记录（{project.skillHistory.length} 次）
              </h3>
              {project.skillHistory.length === 0 ? (
                <p className="text-xs text-[#64748B]">尚无调用记录。</p>
              ) : (
                <div className="divide-y divide-[#ECEEF2]">
                  {project.skillHistory.slice(0, 6).map((rec) => (
                    <div key={rec.id} className="py-2 text-xs flex items-start justify-between gap-3">
                      <div>
                        <span className="font-semibold text-[#111827]">{rec.skillName}</span>
                        <span className="text-[#64748B]"> · {rec.targetLabel}</span>
                        <p className="text-[#475569] mt-0.5">{rec.summary}</p>
                      </div>
                      <span className="text-[11px] text-[#16A34A] shrink-0">
                        {rec.applied ? '已确认应用' : '仅查阅'}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {activeTab === 'llm' && (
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
      )}

      {activeTab === 'media' && <MediaSettingsPanel agyStatus={agyStatus} />}

      {activeTab === 'providers' && (
        <div className="space-y-6">
          <div className="bg-white border border-[#E2E8F0] rounded-lg overflow-hidden">
            <div className="px-5 py-3.5 border-b border-[#ECEEF2]">
              <h2 className="text-sm font-semibold text-[#111827]">
                视频生成 Provider Adapter 能力目录（第一阶段标准规范与 Mock 接口）
              </h2>
            </div>
            <div className="divide-y divide-[#ECEEF2]">
              {VIDEO_PROVIDER_ADAPTERS.map(({ config }) => (
                <div key={config.id} className="p-5 flex flex-col md:flex-row md:items-start justify-between gap-4">
                  <div className="space-y-1">
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-bold text-[#111827]">{config.name}</span>
                      <span className="font-mono text-xs text-[#64748B]">({config.id})</span>
                    </div>
                    <p className="text-xs text-[#475569] leading-relaxed">{config.promptFormatNote}</p>
                    <div className="text-xs text-[#64748B] font-mono tabular-nums pt-1">
                      支持画幅：{config.supportedAspectRatios.join(' / ')} · 单镜上限 {config.maxDurationSec}s · 负面提示词：
                      {config.supportsNegativePrompt ? '原生支持' : '内联转换'}
                    </div>
                  </div>
                  <div className="inline-flex items-center gap-1.5 text-xs font-medium text-[#16A34A] shrink-0">
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    <span>{config.status === 'standard' ? '标准基准规范' : 'Mock 适配器就绪'}</span>
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="bg-white border border-[#E2E8F0] rounded-lg overflow-hidden">
            <div className="px-5 py-3.5 border-b border-[#ECEEF2] flex items-center justify-between">
              <h3 className="text-sm font-semibold text-[#111827]">Mock 生成预检任务日志</h3>
              <span className="font-mono text-xs text-[#64748B] tabular-nums">
                {project.mockJobs.length} 条记录
              </span>
            </div>
            {project.mockJobs.length === 0 ? (
              <div className="p-8 text-center text-xs text-[#64748B]">
                暂无 Mock 任务。可在「Prompt 工作台」点击「提交 Mock Provider 预检任务」测试适配器契约。
              </div>
            ) : (
              <div className="divide-y divide-[#ECEEF2]">
                {project.mockJobs.map((job) => (
                  <div key={job.id} className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
                    <div>
                      <span className="font-mono font-semibold text-[#111827]">{job.id}</span>
                      <span className="text-[#64748B]">
                        {' '}
                        · {job.shotCode} (Prompt v{job.promptVersion}) → {job.providerName}
                      </span>
                    </div>
                    <span className="font-mono text-[#16A34A] shrink-0">VALIDATED_MOCK</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {activeTab === 'storage' && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          <div className="bg-white border border-[#E2E8F0] rounded-lg p-6 space-y-4">
            <h2 className="text-sm font-semibold text-[#111827]">制作资料包导出</h2>
            <p className="text-xs text-[#64748B] leading-relaxed">
              导出当前项目《{project.title}》的完整结构化 JSON 备份或人类可读的 Markdown 导演制作包（包含 Bible、资产、场次、分镜、Prompt 与 QA 摘要）。
            </p>
            <div className="flex flex-wrap gap-2.5 pt-1">
              <button
                type="button"
                onClick={onExportMarkdown}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md border border-[#DCE1E8] bg-white text-xs font-medium text-[#111827] hover:bg-[#F8FAFC]"
              >
                <Download className="h-3.5 w-3.5" />
                <span>导出 Markdown 制作包 (.md)</span>
              </button>
              <button
                type="button"
                onClick={onExportJSON}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md bg-[#18181B] text-xs font-medium text-white hover:bg-[#27272A]"
              >
                <Download className="h-3.5 w-3.5" />
                <span>导出项目数据备份 (.json)</span>
              </button>
            </div>
          </div>

          <div className="bg-white border border-[#E2E8F0] rounded-lg p-6 space-y-4">
            <h2 className="text-sm font-semibold text-[#111827]">导入项目与本地存储</h2>
            {workspaceDir ? (
              <div className="space-y-3">
                <p className="text-xs text-[#64748B] leading-relaxed">
                  当前桌面端项目与资产已自动落盘至本地工作区（<span className="font-mono text-[#111827]">projects/&lt;id&gt;/project.json</span> 与 <span className="font-mono text-[#111827]">assets/</span>），支持 SHA-256 资产去重与原子写入。
                </p>
                {onChangeWorkspaceDir && (
                  <form onSubmit={handleWorkspaceSubmit} className="flex flex-col sm:flex-row gap-2">
                    <input
                      type="text"
                      value={workspaceInput}
                      onChange={(e) => setWorkspaceInput(e.target.value)}
                      aria-label="本地工作区目录"
                      className="flex-1 rounded-md border border-[#DCE1E8] bg-[#FAFBFD] px-3 py-1.5 font-mono text-xs text-[#111827] focus:border-[#18181B] focus:bg-white focus:outline-none"
                    />
                    <button
                      type="submit"
                      disabled={workspaceBusy || !workspaceInput.trim() || workspaceInput.trim() === workspaceDir}
                      className="px-3.5 py-1.5 rounded-md border border-[#DCE1E8] bg-white text-xs font-medium text-[#111827] hover:bg-[#F8FAFC] disabled:opacity-50 whitespace-nowrap"
                    >
                      {workspaceBusy ? (migrateWorkspace ? '迁移中...' : '切换中...') : '切换工作区目录'}
                    </button>
                  </form>
                )}
                {onChangeWorkspaceDir && (
                  <label className="flex items-center gap-2 text-xs text-[#475569]">
                    <input
                      type="checkbox"
                      checked={migrateWorkspace}
                      onChange={(e) => setMigrateWorkspace(e.target.checked)}
                    />
                    <span>将原目录下所有项目与资产迁移到新目录（迁移后原目录中的项目会被移走）</span>
                  </label>
                )}
              </div>
            ) : (
              <p className="text-xs text-[#64748B] leading-relaxed">
                当前所有项目数据自动保存在浏览器本地存储中（已占用 <span className="font-mono text-[#111827]">{storageBytes} KB</span>），无云端账号依赖。
              </p>
            )}
            {importError && <p className="text-xs text-[#DC2626]">{importError}</p>}
            <div className="flex flex-wrap gap-2.5 pt-1">
              <label className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md border border-[#DCE1E8] bg-white text-xs font-medium text-[#111827] hover:bg-[#F8FAFC] cursor-pointer">
                <Upload className="h-3.5 w-3.5" />
                <span>导入项目 JSON</span>
                <input
                  type="file"
                  accept="application/json"
                  className="sr-only"
                  onChange={(e) => handleFileImport(e.target.files?.[0])}
                />
              </label>
              <button
                type="button"
                onClick={onResetDemoData}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md border border-[#FCA5A5] bg-white text-xs font-medium text-[#DC2626] hover:bg-[#FEF2F2]"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                <span>重置初始示例项目</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
