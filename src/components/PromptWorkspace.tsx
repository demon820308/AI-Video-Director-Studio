import { useEffect, useMemo, useState } from 'react';
import {
  Copy,
  Check,
  RefreshCw,
  Save,
  Download,
  GitCompare,
  CheckCircle2,
  AlertCircle,
  Send,
} from 'lucide-react';
import type { MediaConfig, MediaGenerationJob, Project, PromptVersion } from '../types/studio';
import { DEFAULT_MEDIA_CONFIG, type MediaGenSubmitInput } from '../lib/mediaClient';
import {
  computePromptDiff,
  computePromptSourceHash,
  evaluatePromptCompleteness,
  getActivePromptVersion,
  getLinkedAssets,
  isPromptStale,
  synthesizeMasterPrompt,
} from '../engine/promptEngine';
import {
  VIDEO_PROVIDER_ADAPTERS,
  createMockGenerationJob,
  getProviderAdapter,
  loadPreferredProviderId,
  savePreferredProviderId,
} from '../providers/providerRegistry';

interface PromptWorkspaceProps {
  project: Project;
  initialShotId?: string;
  mediaJobs?: MediaGenerationJob[];
  mediaConfig?: MediaConfig;
  onGenerateMedia?: (req: MediaGenSubmitInput) => Promise<void>;
  onUpdateProject: (updater: (prev: Project) => Project, logSummary?: string) => void;
  onExportMarkdown: (providerId: string) => void;
  onExportJSON: () => void;
  onNotify: (msg: string) => void;
}

export function PromptWorkspace({
  project,
  initialShotId,
  mediaJobs = [],
  mediaConfig = DEFAULT_MEDIA_CONFIG,
  onGenerateMedia,
  onUpdateProject,
  onExportMarkdown,
  onExportJSON,
  onNotify,
}: PromptWorkspaceProps) {
  const [selectedShotId, setSelectedShotId] = useState<string>(
    initialShotId || project.shots[0]?.id || ''
  );
  const [providerId, setProviderId] = useState<string>(() => loadPreferredProviderId());
  const updateProviderId = (nextId: string) => {
    setProviderId(nextId);
    savePreferredProviderId(nextId);
  };
  const [copied, setCopied] = useState(false);

  const activeShot =
    project.shots.find((s) => s.id === selectedShotId) ?? project.shots[0] ?? null;

  const activeVersion = activeShot ? getActivePromptVersion(activeShot) : undefined;

  const [draftPrompt, setDraftPrompt] = useState(activeVersion?.masterPrompt ?? '');
  const [draftNegative, setDraftNegative] = useState(activeVersion?.negativeConstraints ?? '');
  const [draftContinuity, setDraftContinuity] = useState(
    activeVersion?.continuityConstraints ?? ''
  );
  const [versionNote, setVersionNote] = useState('');

  // Version diff state
  const [showDiff, setShowDiff] = useState(false);
  const [compareFromVer, setCompareFromVer] = useState<number>(1);
  const [compareToVer, setCompareToVer] = useState<number>(activeShot?.activePromptVersion ?? 1);

  useEffect(() => {
    if (!activeShot) return;
    const pv = getActivePromptVersion(activeShot);
    setDraftPrompt(pv?.masterPrompt ?? '');
    setDraftNegative(pv?.negativeConstraints ?? '');
    setDraftContinuity(pv?.continuityConstraints ?? '');
    const versions = activeShot.promptVersions.map((v) => v.version);
    setCompareFromVer(versions[0] ?? 1);
    setCompareToVer(activeShot.activePromptVersion);
  }, [activeShot?.id, activeShot?.activePromptVersion]);

  const linkedAssets = useMemo(
    () => (activeShot ? getLinkedAssets(project, activeShot) : []),
    [project, activeShot]
  );

  const completeness = useMemo(() => {
    if (!activeShot) return null;
    return evaluatePromptCompleteness(activeShot, {
      id: 'draft',
      version: activeShot.activePromptVersion,
      createdAt: '',
      author: '创作者',
      note: '',
      masterPrompt: draftPrompt,
      negativeConstraints: draftNegative,
      continuityConstraints: draftContinuity,
    });
  }, [activeShot, draftPrompt, draftNegative, draftContinuity]);

  const adaptedPreview = useMemo(() => {
    if (!activeShot) return null;
    const adapter = getProviderAdapter(providerId);
    return adapter.adaptPrompt({
      project,
      shot: activeShot,
      masterPrompt: draftPrompt,
      negativeConstraints: draftNegative,
      continuityConstraints: draftContinuity,
    });
  }, [project, activeShot, providerId, draftPrompt, draftNegative, draftContinuity]);

  const diffLines = useMemo(() => {
    if (!activeShot || !showDiff) return [];
    const fromObj = activeShot.promptVersions.find((v) => v.version === compareFromVer);
    const toObj = activeShot.promptVersions.find((v) => v.version === compareToVer);
    return computePromptDiff(fromObj?.masterPrompt ?? '', toObj?.masterPrompt ?? '');
  }, [activeShot, showDiff, compareFromVer, compareToVer]);

  const handleResynthesize = () => {
    if (!activeShot) return;
    const compiled = synthesizeMasterPrompt(project, activeShot);
    setDraftPrompt(compiled.masterPrompt);
    setDraftNegative(compiled.negativeConstraints);
    setDraftContinuity(compiled.continuityConstraints);
    setVersionNote('根据当前镜头规格与锁定资产重新合成');
    onNotify(`已从 ${activeShot.code} 结构化规格重新合成草稿（请点击「保存为新版本」存档）`);
  };

  const activeShotStale = useMemo(
    () => (activeShot ? isPromptStale(project, activeShot, activeVersion) : false),
    [project, activeShot, activeVersion]
  );

  const handleSaveNewVersion = () => {
    if (!activeShot || !draftPrompt.trim()) {
      onNotify('主提示词不能为空，请先填写或合成 Prompt。');
      return;
    }
    const nextVer =
      activeShot.promptVersions.reduce((max, v) => Math.max(max, v.version), 0) + 1;
    const newVersion: PromptVersion = {
      id: `pv-${activeShot.id}-v${nextVer}`,
      version: nextVer,
      createdAt: new Date().toISOString(),
      author: '创作者',
      note: versionNote.trim() || `更新版本 v${nextVer}`,
      masterPrompt: draftPrompt.trim(),
      negativeConstraints: draftNegative.trim(),
      continuityConstraints: draftContinuity.trim(),
      sourceHash: computePromptSourceHash(project, activeShot),
    };

    onUpdateProject(
      (prev) => ({
        ...prev,
        shots: prev.shots.map((sh) =>
          sh.id === activeShot.id
            ? {
                ...sh,
                activePromptVersion: nextVer,
                promptVersions: [...sh.promptVersions, newVersion],
              }
            : sh
        ),
      }),
      `保存 ${activeShot.code} Prompt 新版本 v${nextVer}`
    );
    setVersionNote('');
    onNotify(`已保存 ${activeShot.code} Prompt v${nextVer}`);
  };

  const handleCopyPrompt = async () => {
    if (!adaptedPreview) return;
    try {
      await navigator.clipboard.writeText(adaptedPreview.adaptedPrompt);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
      onNotify('已复制当前适配视图 Prompt 到剪贴板');
    } catch {
      onNotify('浏览器限制了剪贴板权限，请手动选中复制。');
    }
  };

  const handleSubmitMockJob = () => {
    if (!activeShot || !adaptedPreview) return;
    const job = createMockGenerationJob(
      project,
      activeShot,
      providerId,
      adaptedPreview.adaptedPrompt
    );
    onUpdateProject(
      (prev) => ({
        ...prev,
        mockJobs: [job, ...prev.mockJobs],
      }),
      `通过 ${job.providerName} 提交 Mock 校验任务 ${job.id}（${job.shotCode}）`
    );
    onNotify(`已通过 Provider Adapter 接口创建 Mock 预检任务 ${job.id}（未改动原始资产）`);
  };

  return (
    <div className="max-w-[1360px] mx-auto px-4 sm:px-6 lg:px-8 py-7 space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[#111827]">Prompt 工作台</h1>
          <p className="text-sm text-[#64748B] mt-1">
            将结构化镜头与资产规范转为通用模型无关 Prompt，支持 Provider Adapter 只读适配预览、版本对比与制作包导出。
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => onExportMarkdown(providerId)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md border border-[#DCE1E8] bg-white text-xs font-medium text-[#111827] hover:bg-[#F8FAFC] whitespace-nowrap"
          >
            <Download className="h-3.5 w-3.5" />
            <span>导出 Markdown 制作包</span>
          </button>
          <button
            type="button"
            onClick={onExportJSON}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md bg-[#18181B] text-xs font-medium text-white hover:bg-[#27272A] whitespace-nowrap"
          >
            <Download className="h-3.5 w-3.5" />
            <span>导出结构化 JSON</span>
          </button>
        </div>
      </div>

      {/* Shot Selector & Provider Adapter Switcher */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 bg-white border border-[#E2E8F0] rounded-lg p-4">
        <div className="flex items-center gap-3 flex-wrap">
          <label htmlFor="prompt-shot-select" className="text-xs font-medium text-[#64748B]">
            选择镜头
          </label>
          <select
            id="prompt-shot-select"
            value={activeShot?.id ?? ''}
            onChange={(e) => setSelectedShotId(e.target.value)}
            className="rounded-md border border-[#DCE1E8] bg-[#FAFBFD] px-3 py-1.5 text-xs font-medium text-[#111827]"
          >
            {project.shots.map((sh) => (
              <option key={sh.id} value={sh.id}>
                {sh.code} · {sh.title}（当前 v{sh.activePromptVersion}）
              </option>
            ))}
          </select>
        </div>

        <div className="flex items-center gap-1 p-1 bg-[#EEF1F5] rounded-md overflow-x-auto">
          {VIDEO_PROVIDER_ADAPTERS.map((adapter) => (
            <button
              key={adapter.config.id}
              type="button"
              onClick={() => updateProviderId(adapter.config.id)}
              className={`px-2.5 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap ${
                providerId === adapter.config.id
                  ? 'bg-white text-[#111827] shadow-xs'
                  : 'text-[#475569] hover:text-[#111827]'
              }`}
            >
              {adapter.config.id === 'universal'
                ? 'Universal 通用'
                : adapter.config.name.replace('（Mock 预留接口）', ' (Mock)')}
            </button>
          ))}
        </div>
      </div>

      {!activeShot ? (
        <div className="bg-white border border-[#E2E8F0] rounded-lg p-12 text-center text-sm text-[#64748B]">
          当前项目暂无镜头，请先在「分镜与镜头工作台」添加镜头。
        </div>
      ) : (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
          {/* Left: Model-Agnostic Master Prompt Editor + Version History */}
          <div className="xl:col-span-7 space-y-5">
            <div className="bg-white border border-[#E2E8F0] rounded-lg p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="flex items-center gap-2">
                    <h2 className="text-sm font-semibold text-[#111827]">
                      通用模型无关 Master Prompt（{activeShot.code} · v{activeShot.activePromptVersion}）
                    </h2>
                    {activeShotStale && (
                      <span className="inline-flex items-center px-2 py-0.5 rounded text-[11px] font-medium bg-amber-50 text-amber-700 border border-amber-200">
                        规格已变更 · 建议重新合成
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-[#64748B] mt-0.5">
                    编辑并版本化管理核心提示词，不绑定具体视频模型语法。
                  </p>
                </div>
                <button
                  type="button"
                  onClick={handleResynthesize}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[#DCE1E8] bg-white text-xs font-medium text-[#111827] hover:bg-[#F8FAFC] whitespace-nowrap"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  <span>从镜头规格重新合成</span>
                </button>
              </div>

              <div>
                <label htmlFor="master-prompt-input" className="sr-only">
                  主提示词
                </label>
                <textarea
                  id="master-prompt-input"
                  rows={8}
                  value={draftPrompt}
                  onChange={(e) => setDraftPrompt(e.target.value)}
                  className="w-full rounded-md border border-[#DCE1E8] bg-[#FAFBFD] px-3.5 py-3 text-[13px] leading-relaxed text-[#111827] focus:border-[#18181B] focus:bg-white focus:outline-none"
                />
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label htmlFor="negative-constraints" className="block text-xs font-medium text-[#475569] mb-1">
                    负面约束（Negative Constraints）
                  </label>
                  <textarea
                    id="negative-constraints"
                    rows={3}
                    value={draftNegative}
                    onChange={(e) => setDraftNegative(e.target.value)}
                    placeholder="禁止出现的元素、画质缺陷或风格漂移"
                    className="w-full rounded-md border border-[#DCE1E8] bg-[#FAFBFD] px-3 py-2 text-xs text-[#111827] focus:border-[#18181B] focus:bg-white focus:outline-none"
                  />
                </div>
                <div>
                  <label htmlFor="continuity-constraints" className="block text-xs font-medium text-[#475569] mb-1">
                    连续性约束（Continuity Locks）
                  </label>
                  <textarea
                    id="continuity-constraints"
                    rows={3}
                    value={draftContinuity}
                    onChange={(e) => setDraftContinuity(e.target.value)}
                    placeholder="轴线、视线、服装与道具前后承接约束"
                    className="w-full rounded-md border border-[#DCE1E8] bg-[#FAFBFD] px-3 py-2 text-xs text-[#111827] focus:border-[#18181B] focus:bg-white focus:outline-none"
                  />
                </div>
              </div>

              <div className="pt-3 border-t border-[#ECEEF2] flex flex-col sm:flex-row sm:items-center gap-2.5">
                <label htmlFor="prompt-version-note" className="sr-only">
                  版本变更说明
                </label>
                <input
                  id="prompt-version-note"
                  type="text"
                  value={versionNote}
                  onChange={(e) => setVersionNote(e.target.value)}
                  placeholder="填写本次 Prompt 版本修订备注（可选）..."
                  className="flex-1 rounded-md border border-[#DCE1E8] bg-[#FAFBFD] px-3 py-2 text-xs text-[#111827] focus:border-[#18181B] focus:bg-white focus:outline-none"
                />
                <button
                  type="button"
                  onClick={handleSaveNewVersion}
                  className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-md bg-[#18181B] text-xs font-medium text-white hover:bg-[#27272A] whitespace-nowrap shrink-0"
                >
                  <Save className="h-3.5 w-3.5" />
                  <span>保存为新版本 (v{activeShot.promptVersions.length + 1})</span>
                </button>
              </div>
            </div>

            {/* Version History & Diff Comparison */}
            <div className="bg-white border border-[#E2E8F0] rounded-lg p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-semibold text-[#111827]">
                  Prompt 版本历史与对比（共 {activeShot.promptVersions.length} 版）
                </h3>
                <button
                  type="button"
                  disabled={activeShot.promptVersions.length < 2}
                  onClick={() => setShowDiff((v) => !v)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[#DCE1E8] bg-white text-xs font-medium text-[#111827] hover:bg-[#F8FAFC] disabled:opacity-40 whitespace-nowrap"
                >
                  <GitCompare className="h-3.5 w-3.5" />
                  <span>{showDiff ? '收起版本对比' : '版本差异对比'}</span>
                </button>
              </div>

              {showDiff && activeShot.promptVersions.length >= 2 && (
                <div className="p-4 rounded-md border border-[#DCE1E8] bg-[#FAFBFD] space-y-3">
                  <div className="flex items-center gap-3 text-xs">
                    <label className="text-[#64748B]">
                      基准版本
                      <select
                        value={compareFromVer}
                        onChange={(e) => setCompareFromVer(Number(e.target.value))}
                        className="ml-1.5 rounded border border-[#DCE1E8] bg-white px-2 py-1 font-mono"
                      >
                        {activeShot.promptVersions.map((v) => (
                          <option key={v.id} value={v.version}>
                            v{v.version}
                          </option>
                        ))}
                      </select>
                    </label>
                    <span className="text-[#94A3B8]">→</span>
                    <label className="text-[#64748B]">
                      目标版本
                      <select
                        value={compareToVer}
                        onChange={(e) => setCompareToVer(Number(e.target.value))}
                        className="ml-1.5 rounded border border-[#DCE1E8] bg-white px-2 py-1 font-mono"
                      >
                        {activeShot.promptVersions.map((v) => (
                          <option key={v.id} value={v.version}>
                            v{v.version}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>

                  <div className="font-mono text-xs space-y-1 bg-white border border-[#ECEEF2] rounded p-3 overflow-x-auto">
                    {diffLines.map((line, idx) => (
                      <div
                        key={idx}
                        className={`px-2 py-0.5 rounded whitespace-pre-wrap ${
                          line.type === 'added'
                            ? 'bg-[#ECFDF5] text-[#065F46]'
                            : line.type === 'removed'
                            ? 'bg-[#FEF2F2] text-[#991B1B] line-through'
                            : 'text-[#475569]'
                        }`}
                      >
                        {line.type === 'added' ? '+ ' : line.type === 'removed' ? '- ' : '  '}
                        {line.text}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div className="divide-y divide-[#ECEEF2]">
                {[...activeShot.promptVersions].reverse().map((pv) => {
                  const isCurrent = pv.version === activeShot.activePromptVersion;
                  return (
                    <div key={pv.id} className="py-3 flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 text-xs">
                          <span className="font-mono font-semibold text-[#111827]">
                            v{pv.version}
                          </span>
                          <span className="text-[#64748B]">· {pv.author}</span>
                          {isCurrent && (
                            <span className="text-[#16A34A] font-medium">· 当前生效</span>
                          )}
                        </div>
                        <p className="text-xs text-[#475569] mt-1">{pv.note}</p>
                      </div>
                      {!isCurrent && (
                        <button
                          type="button"
                          onClick={() =>
                            onUpdateProject(
                              (prev) => ({
                                ...prev,
                                shots: prev.shots.map((sh) =>
                                  sh.id === activeShot.id
                                    ? { ...sh, activePromptVersion: pv.version }
                                    : sh
                                ),
                              }),
                              `将 ${activeShot.code} Prompt 切换至 v${pv.version}`
                            )
                          }
                          className="text-xs font-medium text-[#C2410C] hover:underline shrink-0"
                        >
                          恢复此版本
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Right: Provider Adapter Preview + Completeness + Referenced Assets */}
          <div className="xl:col-span-5 space-y-5">
            {adaptedPreview && (
              <div className="bg-white border border-[#E2E8F0] rounded-lg p-5 space-y-4">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <h2 className="text-sm font-semibold text-[#111827]">
                      Provider 适配输出预览
                    </h2>
                    <p className="text-xs text-[#64748B] mt-0.5">
                      {adaptedPreview.providerName}（只读转换，不覆盖资产原数据）
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={handleCopyPrompt}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[#DCE1E8] bg-white text-xs font-medium text-[#111827] hover:bg-[#F8FAFC] whitespace-nowrap shrink-0"
                  >
                    {copied ? (
                      <>
                        <Check className="h-3.5 w-3.5 text-[#16A34A]" />
                        <span>已复制</span>
                      </>
                    ) : (
                      <>
                        <Copy className="h-3.5 w-3.5" />
                        <span>复制 Prompt</span>
                      </>
                    )}
                  </button>
                </div>

                {adaptedPreview.warnings.length > 0 && (
                  <div className="p-3 rounded-md bg-[#FFFBEB] border border-[#FDE68A] text-xs text-[#92400E] space-y-1">
                    {adaptedPreview.warnings.map((w, idx) => (
                      <div key={idx}>· {w}</div>
                    ))}
                  </div>
                )}

                <pre className="p-3.5 rounded-md bg-[#F8FAFC] border border-[#E2E8F0] text-xs font-mono text-[#1E293B] whitespace-pre-wrap leading-relaxed overflow-x-auto">
                  {adaptedPreview.adaptedPrompt}
                </pre>

                <div className="text-xs text-[#475569] space-y-1">
                  <div className="font-medium text-[#334155]">适配参数包：</div>
                  <div className="font-mono text-[11px] text-[#64748B]">
                    {Object.entries(adaptedPreview.parameters)
                      .map(([k, v]) => `${k}=${String(v)}`)
                      .join(' · ')}
                  </div>
                </div>

                {onGenerateMedia && (() => {
                  const activeImgJob = mediaJobs.find(
                    (j) =>
                      j.targetType === 'shot' &&
                      j.targetId === activeShot.id &&
                      j.kind === 'image' &&
                      (j.status === 'queued' || j.status === 'claimed' || j.status === 'running')
                  );
                  const activeVidJob = mediaJobs.find(
                    (j) =>
                      j.targetType === 'shot' &&
                      j.targetId === activeShot.id &&
                      j.kind === 'video' &&
                      (j.status === 'queued' || j.status === 'claimed' || j.status === 'running')
                  );
                  const refAssets = linkedAssets.filter((a) => Boolean(a.referenceStorageKey));
                  return (
                    <div className="grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        disabled={Boolean(activeImgJob)}
                        onClick={() =>
                          void onGenerateMedia({
                            projectId: project.id,
                            targetType: 'shot',
                            targetId: activeShot.id,
                            kind: 'image',
                            engine: mediaConfig.defaultImageEngine,
                            prompt: adaptedPreview.adaptedPrompt,
                            ratio: project.aspectRatio,
                            refStorageKeys: refAssets.map((a) => a.referenceStorageKey!),
                            refTitles: refAssets.map((a) => a.name),
                          })
                        }
                        className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-md bg-[#C2410C] text-xs font-medium text-white hover:bg-[#9A3412] disabled:opacity-50"
                      >
                        <span>{activeImgJob ? '生成分镜图中...' : '生成分镜图'}</span>
                      </button>
                      <button
                        type="button"
                        disabled={Boolean(activeVidJob)}
                        onClick={() =>
                          void onGenerateMedia({
                            projectId: project.id,
                            targetType: 'shot',
                            targetId: activeShot.id,
                            kind: 'video',
                            engine: 'muse',
                            prompt: adaptedPreview.adaptedPrompt,
                            ratio: project.aspectRatio,
                            durationSec: activeShot.durationSec,
                            refStorageKeys: [
                              ...(activeShot.previewImageStorageKey
                                ? [activeShot.previewImageStorageKey]
                                : []),
                              ...refAssets.map((a) => a.referenceStorageKey!),
                            ],
                            refTitles: [
                              ...(activeShot.previewImageStorageKey
                                ? [`${activeShot.code} 分镜首帧`]
                                : []),
                              ...refAssets.map((a) => a.name),
                            ],
                          })
                        }
                        className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-md bg-[#18181B] text-xs font-medium text-white hover:bg-[#27272A] disabled:opacity-50"
                      >
                        <span>{activeVidJob ? '生成视频中...' : '生成镜头视频'}</span>
                      </button>
                    </div>
                  );
                })()}

                <button
                  type="button"
                  onClick={handleSubmitMockJob}
                  className="w-full inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-md border border-[#DCE1E8] bg-[#FAFBFD] text-xs font-medium text-[#111827] hover:bg-[#F1F5F9]"
                >
                  <Send className="h-3.5 w-3.5 text-[#C2410C]" />
                  <span>提交 Mock Provider 预检任务（阶段一模拟接口）</span>
                </button>
              </div>
            )}

            {/* Completeness Check */}
            {completeness && (
              <div className="bg-white border border-[#E2E8F0] rounded-lg p-5 space-y-3">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-semibold text-[#111827]">Prompt 完整性检查</h3>
                  <span
                    className={`font-mono text-xs font-semibold tabular-nums ${
                      completeness.passedCount === completeness.totalCount
                        ? 'text-[#16A34A]'
                        : 'text-[#C2410C]'
                    }`}
                  >
                    {completeness.passedCount} / {completeness.totalCount} 通过
                  </span>
                </div>
                <div className="divide-y divide-[#ECEEF2]">
                  {completeness.items.map((item) => (
                    <div key={item.key} className="py-2 flex items-start justify-between gap-3 text-xs">
                      <div>
                        <div className="font-medium text-[#111827]">{item.label}</div>
                        <div className="text-[11px] text-[#64748B] mt-0.5">{item.detail}</div>
                      </div>
                      {item.passed ? (
                        <CheckCircle2 className="h-4 w-4 text-[#16A34A] shrink-0 mt-0.5" />
                      ) : (
                        <AlertCircle className="h-4 w-4 text-[#DC2626] shrink-0 mt-0.5" />
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Reference Assets Checklist */}
            <div className="bg-white border border-[#E2E8F0] rounded-lg p-5 space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-[#111827]">参考资产清单</h3>
                <span className="text-xs text-[#64748B] tabular-nums">
                  {linkedAssets.length} 项关联
                </span>
              </div>
              {linkedAssets.length === 0 ? (
                <p className="text-xs text-[#64748B]">当前镜头未关联参考资产，建议在分镜工作台补充。</p>
              ) : (
                <div className="divide-y divide-[#ECEEF2]">
                  {linkedAssets.map((asset) => (
                    <div key={asset.id} className="py-2.5 text-xs">
                      <div className="flex items-center justify-between">
                        <span className="font-semibold text-[#111827]">
                          <span className="font-mono text-[#C2410C] mr-1.5">{asset.code}</span>
                          {asset.name}
                        </span>
                        <span className="font-mono text-[#64748B]">
                          v{asset.version} · {asset.status}
                        </span>
                      </div>
                      <p className="text-[#64748B] mt-0.5 line-clamp-1">{asset.summary}</p>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
