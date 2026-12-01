import React, { useEffect, useRef, useState } from 'react';
import {
  RefreshCw,
  Save,
  AlertTriangle,
  CheckCircle2,
  Play,
  Copy,
  Download,
  Film,
  Sparkles,
  Clapperboard,
} from 'lucide-react';
import type { Episode, Project, Shot, SkillCartridge } from '../types/studio';
import {
  VIDEO_PROVIDER_ADAPTERS,
  compileClipGroupPrompt,
  computeClipDeliveryGroups,
  computePromptDiff,
  deriveNegativeConstraints,
  getActivePromptVersion,
  getProviderAdapter,
  hasUntranslatedH3Chinese,
  isPromptStale,
} from '../machine/compileEngine';
import { validateStageArtifact } from '../machine/governanceEngine';
import { resolveCartridgeSoul } from '../packages/baseSouls';

interface PromptWorkspaceProps {
  project: Project;
  episode: Episode;
  cartridge: SkillCartridge | null;
  selectedShotId: string;
  onSelectShot: (shotId: string) => void;
  onCompileShot: (episodeId: string, shotId: string) => void;
  onCompileAllStale: (episodeId: string) => void;
  onSaveManualPrompt: (
    episodeId: string,
    shotId: string,
    masterPrompt: string,
    continuityConstraints: string,
    note: string
  ) => void;
  onUpdateManualNegatives: (episodeId: string, shotId: string, manualNegatives: string) => void;
  onSwitchPromptVersion: (episodeId: string, shotId: string, version: number) => void;
  onRunMockJob: (episodeId: string, shotId: string, providerId: string) => void;
  onExportMarkdown: (providerId: string) => void;
  onChangeProviderId?: (providerId: string) => void;
  onGenerateShotMedia?: (shot: Shot, kind: 'image' | 'video', providerId: string) => void;
  generatingShotIds?: Set<string>;
  onMergeFinalVideo?: (orderedNodeIds: string[], title?: string) => Promise<void> | void;
  isMergingVideo?: boolean;
  translatingH3?: boolean;
  onTranslateH3Prompts?: (shotIds?: string[], force?: boolean, silent?: boolean) => void;
}

export function PromptWorkspace({
  project,
  episode,
  cartridge,
  selectedShotId,
  onSelectShot,
  onCompileShot,
  onCompileAllStale,
  onSaveManualPrompt,
  onUpdateManualNegatives,
  onSwitchPromptVersion,
  onRunMockJob,
  onExportMarkdown,
  onChangeProviderId,
  onGenerateShotMedia,
  generatingShotIds,
  onMergeFinalVideo,
  isMergingVideo,
  translatingH3 = false,
  onTranslateH3Prompts,
}: PromptWorkspaceProps) {
  const soul = resolveCartridgeSoul(cartridge);
  const initialProviderId =
    project.preferredProviderId ||
    soul.promptRecipe.defaultProviderId ||
    VIDEO_PROVIDER_ADAPTERS[0].config.id;
  const [providerId, setProviderId] = useState(initialProviderId);
  const [draftMaster, setDraftMaster] = useState('');
  const [draftContinuity, setDraftContinuity] = useState('');
  const [draftNote, setDraftNote] = useState('');
  const [compareVersion, setCompareVersion] = useState<number | null>(null);
  const [copiedNotice, setCopiedNotice] = useState(false);
  const [selectedClipGroupId, setSelectedClipGroupId] = useState<string | null>(null);
  const [copiedClipNotice, setCopiedClipNotice] = useState(false);

  useEffect(() => {
    const next =
      project.preferredProviderId ||
      soul.promptRecipe.defaultProviderId ||
      VIDEO_PROVIDER_ADAPTERS[0].config.id;
    setProviderId(next);
  }, [project.id, project.preferredProviderId, soul.promptRecipe.defaultProviderId]);

  const sortedShots = [...episode.shots].sort((a, b) => a.order - b.order);
  const activeShot: Shot | undefined =
    episode.shots.find((s) => s.id === selectedShotId) ?? sortedShots[0];

  const activePv = activeShot ? getActivePromptVersion(activeShot) : undefined;

  useEffect(() => {
    if (activePv) {
      setDraftMaster(activePv.masterPrompt);
      setDraftContinuity(activePv.continuityConstraints);
      setDraftNote('');
      setCompareVersion(null);
    }
  }, [activeShot?.id, activePv?.version, activePv?.masterPrompt]);

  const adapter = getProviderAdapter(providerId);
  const clipGroups = computeClipDeliveryGroups(
    episode.shots,
    Math.min(cartridge?.budget.defaultClipMaxSec ?? 10, adapter.config.maxDurationSec)
  );

  const staleCount = episode.shots.filter(
    (s) => isPromptStale(project, episode, s, cartridge).stale
  ).length;

  const activeStale = activeShot
    ? isPromptStale(project, episode, activeShot, cartridge)
    : null;
  const derivedNeg = activeShot
    ? deriveNegativeConstraints(project, activeShot, cartridge)
    : null;
  const adapted =
    activeShot && activePv
      ? adapter.adaptPrompt({ project, shot: activeShot, promptVersion: activePv, cartridge })
      : null;

  const autoTranslatedH3KeysRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (
      providerId !== 'minimax_h3' ||
      !onTranslateH3Prompts ||
      translatingH3 ||
      !activeShot ||
      !activePv ||
      !adapted
    ) {
      return;
    }
    const key = `${activeShot.id}:${activePv.sourceHash}`;
    if (autoTranslatedH3KeysRef.current.has(key)) return;
    if (hasUntranslatedH3Chinese(adapted.adaptedPrompt)) {
      autoTranslatedH3KeysRef.current.add(key);
      onTranslateH3Prompts([activeShot.id], false, true);
    }
  }, [providerId, activeShot?.id, activePv?.sourceHash, translatingH3]);

  const readyVideoNodeIds = sortedShots
    .map((sh) => {
      const videoTake = [...episode.takes]
        .filter((t) => t.shotId === sh.id && t.kind === 'video' && t.nodeId)
        .sort((a, b) => b.takeNumber - a.takeNumber)[0];
      return sh.selectedTakeNodeId || videoTake?.nodeId || null;
    })
    .filter((id): id is string => Boolean(id));

  const selectedClipGroup = selectedClipGroupId
    ? clipGroups.find((g) => g.groupId === selectedClipGroupId) ?? null
    : null;
  const selectedClipPrompt = selectedClipGroup
    ? compileClipGroupPrompt(project, episode, selectedClipGroup, cartridge)
    : '';

  const comparePv =
    activeShot && compareVersion !== null
      ? activeShot.promptVersions.find((v) => v.version === compareVersion)
      : undefined;

  const handleCopy = async () => {
    if (!adapted) return;
    try {
      await navigator.clipboard.writeText(adapted.adaptedPrompt);
      setCopiedNotice(true);
      setTimeout(() => setCopiedNotice(false), 1800);
    } catch {
      setCopiedNotice(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Top Delivery CLIP Groups & Global Recompile Bar */}
      <section className="bg-white border border-zinc-200 rounded-lg p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="text-[13px] font-semibold text-zinc-900">
              {episode.id} 双轨交付分组（CLIP）与确定性编译状态
            </div>
            <div className="text-[11px] text-zinc-500 mt-0.5">
              同源编译哈希校验：当前分集 {staleCount > 0 ? `有 ${staleCount} 个过期失步镜头` : '全部镜头成词已同步'}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {staleCount > 0 && (
              <button
                type="button"
                onClick={() => onCompileAllStale(episode.id)}
                className="inline-flex items-center gap-1.5 h-8 px-3 text-[12px] font-medium bg-[#C2410C] text-white rounded-md hover:bg-orange-800"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                批量重编译 {staleCount} 个过期镜头
              </button>
            )}
            <select
              aria-label="选择导出适配通道"
              value={providerId}
              onChange={(e) => {
                setProviderId(e.target.value);
                onChangeProviderId?.(e.target.value);
              }}
              className="h-8 px-2.5 text-[12px] bg-white border border-zinc-200 rounded-md"
            >
              {VIDEO_PROVIDER_ADAPTERS.map((a) => (
                <option key={a.config.id} value={a.config.id}>
                  适配通道：{a.config.name}
                </option>
              ))}
            </select>
            {onMergeFinalVideo && (
              <button
                type="button"
                disabled={isMergingVideo || readyVideoNodeIds.length < 2}
                onClick={() => onMergeFinalVideo(readyVideoNodeIds, `${episode.id} 粗剪成片`)}
                title={
                  readyVideoNodeIds.length < 2
                    ? '至少需要 2 个已出片分镜视频才能合成粗剪成片'
                    : `按分镜顺序合成 ${readyVideoNodeIds.length} 段视频`
                }
                className="inline-flex items-center gap-1.5 h-8 px-3 text-[12px] font-medium bg-emerald-700 text-white rounded-md hover:bg-emerald-800 disabled:opacity-45"
              >
                <Clapperboard className="w-3.5 h-3.5" />
                {isMergingVideo
                  ? '合成粗剪中…'
                  : `合成全片粗剪 (${readyVideoNodeIds.length}/${sortedShots.length})`}
              </button>
            )}
            <button
              type="button"
              onClick={() => onExportMarkdown(providerId)}
              className="inline-flex items-center gap-1.5 h-8 px-3 text-[12px] font-medium bg-zinc-900 text-white rounded-md hover:bg-zinc-800"
            >
              <Download className="w-3.5 h-3.5" />
              导出洁净交付包 (.md)
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
          {clipGroups.map((grp) => {
            const isPicked = selectedClipGroupId === grp.groupId;
            return (
              <button
                key={grp.groupId}
                type="button"
                onClick={() =>
                  setSelectedClipGroupId(isPicked ? null : grp.groupId)
                }
                className={`text-left border rounded-md px-3 py-2 text-[11px] transition-colors ${
                  isPicked
                    ? 'border-zinc-900 bg-zinc-900 text-white'
                    : 'border-zinc-200 bg-zinc-50/60 hover:border-zinc-400'
                }`}
              >
                <div className="flex items-center justify-between font-mono">
                  <span className={`font-semibold ${isPicked ? 'text-white' : 'text-zinc-900'}`}>
                    {grp.groupId}
                  </span>
                  <span className={`tabular-nums ${isPicked ? 'text-zinc-300' : 'text-zinc-500'}`}>
                    {grp.totalDurationSec}s
                  </span>
                </div>
                <div className={`mt-0.5 font-mono truncate ${isPicked ? 'text-zinc-200' : 'text-zinc-700'}`}>
                  {grp.shotCodes.join(' → ')}
                </div>
              </button>
            );
          })}
        </div>

        {selectedClipGroup && selectedClipPrompt && (
          <div className="border border-zinc-200 rounded-md p-3 bg-zinc-50 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[12px] font-semibold text-zinc-900">
                {selectedClipGroup.groupId} 多镜连续时间轴提示词（{selectedClipGroup.totalDurationSec}s）
              </span>
              <button
                type="button"
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(selectedClipPrompt);
                    setCopiedClipNotice(true);
                    setTimeout(() => setCopiedClipNotice(false), 1800);
                  } catch {
                    setCopiedClipNotice(false);
                  }
                }}
                className="inline-flex items-center gap-1 h-7 px-2.5 text-[11px] bg-white border border-zinc-200 rounded hover:bg-zinc-100"
              >
                <Copy className="w-3 h-3" />
                {copiedClipNotice ? '已复制时间轴词' : '复制多镜时间轴词'}
              </button>
            </div>
            <pre className="p-3 bg-zinc-950 text-zinc-100 rounded text-[11px] font-mono whitespace-pre-wrap leading-relaxed overflow-x-auto">
              {selectedClipPrompt}
            </pre>
          </div>
        )}

        {(project.deliverables?.length ?? 0) > 0 && (
          <div className="border-t border-zinc-200 pt-3 space-y-2">
            <div className="text-[12px] font-semibold text-zinc-900">
              已合成粗剪成片（{project.deliverables!.length} 版）
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {project.deliverables!.slice(0, 2).map((item) => (
                <div
                  key={item.id}
                  className="border border-zinc-200 rounded-md p-2.5 bg-zinc-50 space-y-1.5"
                >
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="font-semibold text-zinc-900">{item.title}</span>
                    <span className="font-mono text-zinc-500">
                      {item.durationSec ? `${item.durationSec.toFixed(1)}s` : ''} {item.genSize || ''}
                    </span>
                  </div>
                  {item.videoUrl && (
                    <video
                      src={item.videoUrl}
                      controls
                      className="w-full max-h-48 rounded bg-black"
                    />
                  )}
                </div>
              ))}
            </div>
          </div>
        )}
      </section>

      {/* Main Split */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
        {/* Left Shot Selector */}
        <div className="xl:col-span-4 bg-white border border-zinc-200 rounded-lg overflow-hidden">
          <div className="px-4 py-3 border-b border-zinc-200 text-[12px] font-semibold text-zinc-900">
            分镜提示词清单（{sortedShots.length} 镜）
          </div>
          <div className="divide-y divide-zinc-100 max-h-[70vh] overflow-y-auto">
            {sortedShots.map((shot) => {
              const selected = activeShot?.id === shot.id;
              const stale = isPromptStale(project, episode, shot, cartridge);
              const pv = getActivePromptVersion(shot);
              return (
                <button
                  key={shot.id}
                  type="button"
                  onClick={() => onSelectShot(shot.id)}
                  className={`w-full text-left p-3.5 transition-colors ${
                    selected ? 'bg-zinc-100' : 'hover:bg-zinc-50'
                  }`}
                >
                  <div className="flex items-center justify-between text-[11px] font-mono">
                    <span className="font-semibold text-zinc-900">
                      {shot.code} · v{pv?.version ?? 0}
                    </span>
                    <span
                      className={
                        stale.stale ? 'text-[#C2410C] font-medium' : 'text-emerald-700'
                      }
                    >
                      {stale.stale ? '哈希失步' : '已同步'}
                    </span>
                  </div>
                  <div className="text-[12px] font-medium text-zinc-800 truncate mt-0.5">
                    {shot.title}
                  </div>
                  <div className="text-[10px] font-mono text-zinc-400 mt-0.5">
                    {pv?.sourceHash || 'MISSING'} {pv?.isManualOverride ? '· 人工改稿' : ''}
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* Right Compiler & Non-Silent Adapter View */}
        <div className="xl:col-span-8 space-y-5">
          {!activeShot || !activePv ? (
            <div className="bg-white border border-zinc-200 rounded-lg p-12 text-center text-[13px] text-zinc-500">
              当前无选定镜头。
            </div>
          ) : (
            <>
              <section className="bg-white border border-zinc-200 rounded-lg p-5 space-y-4">
                <div className="flex flex-wrap items-start justify-between gap-3 pb-3 border-b border-zinc-200">
                  <div>
                    <div className="text-[11px] font-mono text-zinc-500">
                      {activeShot.code} · 当前生效 v{activePv.version} · 哈希 {activePv.sourceHash}
                      {activePv.isManualOverride ? ' · 人工改稿生效（优先交付）' : ' · 确定性编译'}
                    </div>
                    <h2 className="text-[15px] font-semibold text-zinc-900 mt-0.5">
                      {activeShot.title} · Master Prompt 工作台
                    </h2>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => onCompileShot(episode.id, activeShot.id)}
                      className="inline-flex items-center gap-1.5 h-8 px-3 text-[12px] font-medium border border-zinc-200 rounded-md hover:bg-zinc-50"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      确定性重编译
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        onSaveManualPrompt(
                          episode.id,
                          activeShot.id,
                          draftMaster,
                          draftContinuity,
                          draftNote.trim() || '人工精修定稿'
                        )
                      }
                      className="inline-flex items-center gap-1.5 h-8 px-3 text-[12px] font-medium bg-zinc-900 text-white rounded-md hover:bg-zinc-800"
                    >
                      <Save className="w-3.5 h-3.5" />
                      保存为新版本
                    </button>
                  </div>
                </div>

                {activeStale?.stale && (
                  <div className="bg-amber-50 border border-amber-200 rounded-md px-3.5 py-2.5 text-[12px] text-amber-900 flex items-center justify-between gap-2">
                    <span>
                      ⚠ 上游分镜契约、视觉宪法或锁定资产已变更（当前哈希 {activeStale.currentHash}{' '}
                      ≠ 生效词哈希 {activeStale.promptHash}），建议重新确定性编译。
                    </span>
                  </div>
                )}

                {(() => {
                  const craftErrors = validateStageArtifact(project, 'prompt_compile_adapt', episode);
                  if (craftErrors.length === 0) return null;
                  return (
                    <div className="bg-red-50 border border-red-200 rounded-md px-3.5 py-2.5 text-[12px] text-red-900 space-y-1">
                      <div className="font-semibold flex items-center gap-1.5">
                        <AlertTriangle className="w-3.5 h-3.5 text-red-600" />
                        修饰层出口门未通过（D1–D4 / P2–P3 · {craftErrors.length} 项）
                      </div>
                      {craftErrors.slice(0, 4).map((err, idx) => (
                        <div key={idx} className="text-[11px] font-mono">
                          [{err.fieldPath}] {err.message}
                        </div>
                      ))}
                    </div>
                  );
                })()}

                <div>
                  <label className="block text-[11px] font-medium text-zinc-600 mb-1">
                    主提示词（Master Prompt · 导出时逐字交付）
                  </label>
                  <textarea
                    rows={6}
                    value={draftMaster}
                    onChange={(e) => setDraftMaster(e.target.value)}
                    className="w-full p-3 text-[12px] font-mono leading-relaxed border border-zinc-200 rounded-md bg-zinc-50/40 focus:bg-white focus:outline-none focus:border-zinc-400"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-medium text-zinc-600 mb-1">
                    连续性锁定锚点（Continuity Constraints）
                  </label>
                  <input
                    type="text"
                    value={draftContinuity}
                    onChange={(e) => setDraftContinuity(e.target.value)}
                    className="w-full h-9 px-3 text-[12px] border border-zinc-200 rounded-md"
                  />
                </div>

                {/* Single Source of Truth Negative Derivation + Manual Preservation */}
                <div className="border border-zinc-200 rounded-md p-3.5 bg-zinc-50/50 space-y-2.5">
                  <div className="flex items-center justify-between text-[12px]">
                    <span className="font-semibold text-zinc-900">
                      负面约束单一真相派生（上限 {cartridge?.budget.negativeConstraintMaxCount ?? 6} 条 + 人工附加永久保留）
                    </span>
                    <span className="font-mono text-[11px] text-zinc-500">
                      共 {derivedNeg?.items.length ?? 0} 条
                    </span>
                  </div>
                  <div className="text-[12px] text-zinc-700 leading-relaxed">
                    {activePv.negativeConstraints}
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-zinc-600 mb-1">
                      人工附加负面项（分号分隔；重编译时永不静默丢弃）
                    </label>
                    <input
                      type="text"
                      value={activeShot.manualNegativeAdditions ?? ''}
                      onChange={(e) =>
                        onUpdateManualNegatives(episode.id, activeShot.id, e.target.value)
                      }
                      placeholder="例如：禁止前景玻璃出现现代广告牌反光"
                      className="w-full h-8 px-2.5 text-[12px] bg-white border border-zinc-200 rounded-md"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-[11px] font-medium text-zinc-600 mb-1">
                    本次人工保存版本说明（选填）
                  </label>
                  <input
                    type="text"
                    value={draftNote}
                    onChange={(e) => setDraftNote(e.target.value)}
                    placeholder="例如：微调高光与雨滴反光用词"
                    className="w-full h-8 px-2.5 text-[12px] border border-zinc-200 rounded-md"
                  />
                </div>
              </section>

              {/* Non-Silent Provider Adapter Preview */}
              {adapted && (
                <section className="bg-white border border-zinc-200 rounded-lg p-5 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h3 className="text-[14px] font-semibold text-zinc-900">
                        非静默通道适配预览：{adapted.providerName}
                      </h3>
                      <p className="text-[11px] text-zinc-500 mt-0.5">
                        {adapter.config.promptFormatNote}
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={handleCopy}
                        className="inline-flex items-center gap-1 h-8 px-2.5 text-[12px] border border-zinc-200 rounded-md hover:bg-zinc-50"
                      >
                        <Copy className="w-3.5 h-3.5" />
                        {copiedNotice ? '已复制' : '复制适配词'}
                      </button>
                      {onGenerateShotMedia && activeShot && (
                        <>
                          <button
                            type="button"
                            disabled={generatingShotIds?.has(activeShot.id)}
                            onClick={() => onGenerateShotMedia(activeShot, 'image', providerId)}
                            className="inline-flex items-center gap-1 h-8 px-2.5 text-[12px] font-medium border border-zinc-300 bg-white text-zinc-800 rounded-md hover:bg-zinc-50 disabled:opacity-50"
                          >
                            <Sparkles className="w-3.5 h-3.5 text-[#C2410C]" />
                            {generatingShotIds?.has(activeShot.id) ? '生成中…' : '生成首帧'}
                          </button>
                          <button
                            type="button"
                            disabled={generatingShotIds?.has(activeShot.id)}
                            onClick={() => onGenerateShotMedia(activeShot, 'video', providerId)}
                            className="inline-flex items-center gap-1 h-8 px-3 text-[12px] font-medium bg-zinc-900 text-white rounded-md hover:bg-zinc-800 disabled:opacity-50"
                          >
                            <Film className="w-3.5 h-3.5" />
                            按此适配词生视频
                          </button>
                        </>
                      )}
                      <button
                        type="button"
                        onClick={() => onRunMockJob(episode.id, activeShot.id, providerId)}
                        className="inline-flex items-center gap-1 h-8 px-2.5 text-[11px] text-zinc-600 border border-zinc-200 rounded-md hover:bg-zinc-50"
                      >
                        <Play className="w-3 h-3" />
                        Mock 校验
                      </button>
                    </div>
                  </div>

                  {/* Explicit Warnings (Zero Silent Drop) */}
                  {adapted.warnings.length > 0 ? (
                    <div className="bg-amber-50 border border-amber-200 rounded-md p-3 space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <div className="text-[12px] font-semibold text-amber-900 flex items-center gap-1.5">
                          <AlertTriangle className="w-4 h-4 text-[#C2410C]" />
                          适配器显式警告（{adapted.warnings.length} 条 · 将同步携带进导出交付包）
                        </div>
                        {providerId === 'minimax_h3' &&
                          hasUntranslatedH3Chinese(adapted.adaptedPrompt) &&
                          onTranslateH3Prompts && (
                            <button
                              type="button"
                              disabled={translatingH3}
                              onClick={() => onTranslateH3Prompts([activeShot.id], true, false)}
                              className="px-2.5 py-1 rounded text-[11px] font-medium border border-amber-300 bg-white text-amber-900 hover:bg-amber-100 disabled:opacity-60"
                            >
                              {translatingH3 ? '正在编译纯英文…' : '立即补译为纯英文'}
                            </button>
                          )}
                      </div>
                      {adapted.warnings.map((w, i) => (
                        <div key={i} className="text-[12px] text-amber-900">
                          • {w}
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="text-[12px] text-emerald-700 flex items-center gap-1.5">
                      <CheckCircle2 className="w-4 h-4" />
                      当前镜头参数与提示词可无损交付至 {adapted.providerName}。
                    </div>
                  )}

                  {adapted.chinesePrompt ? (
                    <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
                      <div className="space-y-1.5">
                        <div className="text-[11px] font-semibold text-zinc-700">
                          英文交付 Prompt（复制 / 出片实际使用）
                        </div>
                        <pre className="p-3.5 bg-zinc-950 text-zinc-100 rounded-md text-[11px] font-mono whitespace-pre-wrap leading-relaxed overflow-x-auto">
                          {adapted.adaptedPrompt}
                        </pre>
                      </div>
                      <div className="space-y-1.5">
                        <div className="text-[11px] font-semibold text-zinc-600">
                          中文对照 Prompt（方便核对镜头内容）
                        </div>
                        <pre className="p-3.5 bg-zinc-100 text-zinc-800 border border-zinc-200 rounded-md text-[11px] whitespace-pre-wrap leading-relaxed overflow-x-auto">
                          {adapted.chinesePrompt}
                        </pre>
                      </div>
                    </div>
                  ) : (
                    <pre className="p-3.5 bg-zinc-950 text-zinc-100 rounded-md text-[11px] font-mono whitespace-pre-wrap leading-relaxed overflow-x-auto">
                      {adapted.adaptedPrompt}
                    </pre>
                  )}

                  <div className="text-[11px] font-mono text-zinc-500 flex flex-wrap gap-x-4 gap-y-1">
                    {Object.entries(adapted.parameters).map(([k, v]) => (
                      <span key={k}>
                        {k}: <strong className="text-zinc-800">{String(v)}</strong>
                      </span>
                    ))}
                  </div>
                </section>
              )}

              {/* Prompt Version History & Diff */}
              <section className="bg-white border border-zinc-200 rounded-lg p-5 space-y-3">
                <div className="text-[13px] font-semibold text-zinc-900">
                  版本历史与差异比对（共 {activeShot.promptVersions.length} 版）
                </div>
                <div className="divide-y divide-zinc-100 border border-zinc-200 rounded-md">
                  {[...activeShot.promptVersions]
                    .sort((a, b) => b.version - a.version)
                    .map((pv) => {
                      const isCurrent = pv.version === activeShot.activePromptVersion;
                      return (
                        <div
                          key={pv.id}
                          className="p-3 text-[12px] flex flex-wrap items-center justify-between gap-2"
                        >
                          <div>
                            <span className="font-mono font-semibold text-zinc-900">
                              v{pv.version}
                            </span>
                            <span className="text-zinc-500 ml-2">
                              {pv.author} · {pv.note}
                            </span>
                            <span className="font-mono text-[11px] text-zinc-400 ml-2">
                              {pv.sourceHash}
                            </span>
                          </div>
                          <div className="flex items-center gap-2">
                            {!isCurrent && (
                              <>
                                <button
                                  type="button"
                                  onClick={() =>
                                    setCompareVersion(
                                      compareVersion === pv.version ? null : pv.version
                                    )
                                  }
                                  className="text-[11px] text-zinc-600 hover:text-zinc-900 underline"
                                >
                                  {compareVersion === pv.version ? '收起对比' : '对比差异'}
                                </button>
                                <button
                                  type="button"
                                  onClick={() =>
                                    onSwitchPromptVersion(episode.id, activeShot.id, pv.version)
                                  }
                                  className="h-7 px-2.5 text-[11px] font-medium border border-zinc-200 rounded hover:bg-zinc-50"
                                >
                                  切换生效
                                </button>
                              </>
                            )}
                            {isCurrent && (
                              <span className="text-[11px] font-medium text-emerald-700">
                                当前生效
                              </span>
                            )}
                          </div>
                        </div>
                      );
                    })}
                </div>

                {comparePv && (
                  <div className="border border-zinc-200 rounded-md p-3 bg-zinc-50 font-mono text-[11px] space-y-1">
                    <div className="font-semibold text-zinc-800 mb-1.5">
                      差异比对：v{comparePv.version} → 当前 v{activePv.version}
                    </div>
                    {computePromptDiff(comparePv.masterPrompt, activePv.masterPrompt).map(
                      (line, idx) => (
                        <div
                          key={idx}
                          className={
                            line.type === 'added'
                              ? 'bg-emerald-100/70 text-emerald-900 px-1.5 py-0.5'
                              : line.type === 'removed'
                              ? 'bg-red-100/70 text-red-900 px-1.5 py-0.5'
                              : 'text-zinc-600 px-1.5 py-0.5'
                          }
                        >
                          {line.type === 'added' ? '+ ' : line.type === 'removed' ? '- ' : '  '}
                          {line.text}
                        </div>
                      )
                    )}
                  </div>
                )}
              </section>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
