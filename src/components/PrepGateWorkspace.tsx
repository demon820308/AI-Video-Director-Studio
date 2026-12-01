import React, { useState } from 'react';
import {
  Lock,
  Unlock,
  CheckCircle2,
  AlertTriangle,
  ArrowRight,
  Plus,
  History,
  X,
  Sparkles,
} from 'lucide-react';
import type {
  AIPrepProposal,
  CharacterProfile,
  Project,
  RoutingTags,
  SkillCartridge,
  StoryData,
  UnfreezeRecord,
  VisualConstitution,
  WorkspaceView,
} from '../types/studio';
import { PIPELINE_STAGES } from '../machine/pipelineManifest';
import {
  evaluateGreenlightGate,
  evaluateWritersRoomGate,
  calculateImpactScope,
} from '../machine/greenlightGate';

interface PrepGateWorkspaceProps {
  project: Project;
  cartridge: SkillCartridge | null;
  publishedCartridges: SkillCartridge[];
  onInsertOrSwapCartridge: (nextCartridge: SkillCartridge, reason: string) => void;
  onUpdateSynopsis: (synopsis: string) => void;
  onRunAIPrep: (directive?: string) => Promise<AIPrepProposal | null>;
  isAIPrepRunning: boolean;
  aiPrepError: string | null;
  onApplyAIPrep: (
    proposal: AIPrepProposal,
    options: {
      applyRouting: boolean;
      applyConstitution: boolean;
      applyProfiles: boolean;
      applyAssets: boolean;
    }
  ) => void;
  onUpdateRoutingTags: (tags: RoutingTags) => void;
  onSelectTone: (toneId: string) => void;
  onLockTone: () => void;
  onUpdateVisualConstitution: (patch: Partial<VisualConstitution>) => void;
  onUpdateStory?: (patch: Partial<StoryData>) => void;
  onUpdateCharacterProfile?: (profileId: string, patch: Partial<CharacterProfile>) => void;
  onLockVisualConstitution: () => void;
  onToggleKeyDecision: (decisionId: string) => void;
  onAddKeyDecision: (topic: string, decision: string, rationale: string) => void;
  onUpdateProjectExtension: (key: string, value: string) => void;
  onApproveGreenlightGate: () => void;
  onUnfreezeItem: (params: {
    targetType: Exclude<UnfreezeRecord['targetType'], 'cartridge_swap'>;
    targetId: string;
    targetLabel: string;
    reason: string;
  }) => void;
  onNavigate: (view: WorkspaceView) => void;
}

export function PrepGateWorkspace({
  project,
  cartridge,
  publishedCartridges,
  onInsertOrSwapCartridge,
  onUpdateSynopsis,
  onRunAIPrep,
  isAIPrepRunning,
  aiPrepError,
  onApplyAIPrep,
  onUpdateRoutingTags,
  onSelectTone,
  onLockTone,
  onUpdateVisualConstitution,
  onUpdateStory,
  onUpdateCharacterProfile,
  onLockVisualConstitution,
  onToggleKeyDecision,
  onAddKeyDecision,
  onUpdateProjectExtension,
  onApproveGreenlightGate,
  onUnfreezeItem,
  onNavigate,
}: PrepGateWorkspaceProps) {
  const [unfreezeTarget, setUnfreezeTarget] = useState<{
    targetType: Exclude<UnfreezeRecord['targetType'], 'cartridge_swap'>;
    targetId: string;
    targetLabel: string;
  } | null>(null);
  const [unfreezeReason, setUnfreezeReason] = useState('');
  const [unfreezeError, setUnfreezeError] = useState('');

  // Formal Project-Level Cartridge Insert / Swap Modal (PRD 5.1 & 5.7)
  const [swapModalOpen, setSwapModalOpen] = useState(false);
  const [swapTargetId, setSwapTargetId] = useState<string>(
    publishedCartridges[0]?.manifest.id ?? ''
  );
  const [swapReason, setSwapReason] = useState('');
  const [swapError, setSwapError] = useState('');

  // AI Prep Analysis State (Proposal-Only)
  const [aiDirective, setAiDirective] = useState('');
  const [aiProposal, setAiProposal] = useState<AIPrepProposal | null>(null);
  const [applyRouting, setApplyRouting] = useState(true);
  const [applyConstitution, setApplyConstitution] = useState(true);
  const [applyProfiles, setApplyProfiles] = useState(true);
  const [applyAssets, setApplyAssets] = useState(true);

  const [newDecTopic, setNewDecTopic] = useState('');
  const [newDecContent, setNewDecContent] = useState('');
  const [newDecRationale, setNewDecRationale] = useState('');
  const [newWhiteSpaceItem, setNewWhiteSpaceItem] = useState('');
  const [newWhiteSpaceReason, setNewWhiteSpaceReason] = useState('');

  const gate = evaluateGreenlightGate(project);
  const writersGate = evaluateWritersRoomGate(project);
  const projectSchemaFields = (cartridge?.schema.fields ?? []).filter((f) => f.level === 'project');
  const vc = project.visualConstitution;

  const prepStages = PIPELINE_STAGES.filter((s) => s.phase === 'prep');
  const shootingStages = PIPELINE_STAGES.filter((s) => s.phase === 'shooting');

  const getCheckpointStatus = (stageId: string) => {
    const ck = project.checkpoints.find((c) => c.stageId === stageId);
    return ck?.status ?? null;
  };

  const handleToggleConstraint = (val: string) => {
    const exists = project.routingTags.constraintTags.includes(val);
    const nextConstraints = exists
      ? project.routingTags.constraintTags.filter((c) => c !== val)
      : [...project.routingTags.constraintTags, val];
    onUpdateRoutingTags({
      ...project.routingTags,
      constraintTags: nextConstraints,
    });
  };

  const handleConfirmUnfreeze = () => {
    if (!unfreezeTarget) return;
    if (!unfreezeReason.trim()) {
      setUnfreezeError('立项级解冻必须填写明确的理由。');
      return;
    }
    onUnfreezeItem({
      ...unfreezeTarget,
      reason: unfreezeReason.trim(),
    });
    setUnfreezeTarget(null);
    setUnfreezeReason('');
    setUnfreezeError('');
  };

  const impactPreview = unfreezeTarget
    ? calculateImpactScope(project, unfreezeTarget.targetType, unfreezeTarget.targetId)
    : [];

  return (
    <div className="space-y-6">
      {/* 1. Two-Phase Pipeline Manifest Strip */}
      <section className="bg-white border border-zinc-200 rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-[14px] font-semibold text-zinc-900">
              两期生产管线与检查点总览（Pipeline Manifest）
            </h2>
            <p className="text-[12px] text-zinc-500 mt-0.5">
              筹备期在项目层只运行一次，过开机总门后锁定为只读权威；拍摄期按集循环生产。
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[11px] font-mono text-zinc-600">
              {cartridge
                ? `已钉死：${cartridge.manifest.name} v${project.cartridgeVersion ?? cartridge.manifest.version}（${cartridge.manifest.source === 'official' ? '官方' : '自建'}）`
                : '裸机模式（未插带）'}
            </span>
            <button
              type="button"
              onClick={() => {
                setSwapTargetId(publishedCartridges[0]?.manifest.id ?? '');
                setSwapReason('');
                setSwapError('');
                setSwapModalOpen(true);
              }}
              className="h-7 px-2.5 text-[11px] font-medium border border-zinc-300 bg-white text-zinc-800 rounded hover:bg-zinc-50"
            >
              {cartridge ? '立项级换带' : '从收纳包正式插带'}
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="border border-zinc-200 rounded-md p-3.5 bg-zinc-50/50">
            <div className="text-[11px] font-semibold text-zinc-700 mb-2.5">
              第一期 · 筹备期（项目级 · 1–7）
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
              {prepStages.map((st) => {
                const ck = getCheckpointStatus(st.id);
                const isCurrent = project.currentStage === st.id;
                return (
                  <div
                    key={st.id}
                    className={`p-2 rounded border text-[11px] ${
                      isCurrent
                        ? 'border-zinc-900 bg-white'
                        : 'border-zinc-200 bg-white/80'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1">
                      <span className="font-mono text-zinc-400">0{st.index}</span>
                      <span
                        className={
                          ck === 'completed'
                            ? 'text-emerald-700 font-medium'
                            : st.requiresHumanGate
                            ? 'text-[#C2410C]'
                            : 'text-zinc-400'
                        }
                      >
                        {ck === 'completed' ? '已完成' : st.requiresHumanGate ? '人工门' : '自动'}
                      </span>
                    </div>
                    <div className="mt-0.5 font-medium text-zinc-900 truncate">{st.label}</div>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="border border-zinc-200 rounded-md p-3.5 bg-zinc-50/50">
            <div className="text-[11px] font-semibold text-zinc-700 mb-2.5">
              第二期 · 拍摄期（按集循环 · 8–12 · 当前 {project.activeEpisodeId}）
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
              {shootingStages.map((st) => {
                const ck = getCheckpointStatus(st.id);
                const isCurrent = project.currentStage === st.id;
                return (
                  <div
                    key={st.id}
                    className={`p-2 rounded border text-[11px] ${
                      isCurrent
                        ? 'border-zinc-900 bg-white'
                        : 'border-zinc-200 bg-white/80'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1">
                      <span className="font-mono text-zinc-400">
                        {st.index < 10 ? `0${st.index}` : st.index}
                      </span>
                      <span
                        className={
                          ck === 'completed'
                            ? 'text-emerald-700 font-medium'
                            : st.requiresHumanGate
                            ? 'text-[#C2410C]'
                            : 'text-zinc-400'
                        }
                      >
                        {ck === 'completed' ? '已完成' : st.requiresHumanGate ? '人工门' : '自动'}
                      </span>
                    </div>
                    <div className="mt-0.5 font-medium text-zinc-900 truncate">{st.label}</div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </section>

      {/* 1.5 AI-Driven Prep One-Click Structured Analysis (Proposal-Only) */}
      <section className="bg-white border border-zinc-200 rounded-lg p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h2 className="text-[14px] font-semibold text-zinc-900 flex items-center gap-1.5">
              <Sparkles className="w-4 h-4 text-[#C2410C]" />
              AI 筹备一键解析（从原始剧情自动转译路由、宪法、人物档案与资产草案）
            </h2>
            <p className="text-[12px] text-zinc-500 mt-0.5">
              严格基于下方你喂入的原始剧情/Brief 转译提取，绝不无中生有；所有产出均以提案形式展示，勾选确认后才落盘。
            </p>
          </div>
          <button
            type="button"
            disabled={isAIPrepRunning || !project.synopsis.trim()}
            onClick={async () => {
              const res = await onRunAIPrep(aiDirective);
              if (res) {
                setAiProposal(res);
                setApplyRouting(Boolean(cartridge && !project.selectedToneLocked));
                setApplyConstitution(!project.visualConstitution.locked);
                setApplyProfiles(res.characterProfiles.length > 0);
                setApplyAssets(res.assetsDraft.length > 0);
              }
            }}
            className="inline-flex items-center justify-center gap-1.5 h-9 px-4 rounded-md bg-zinc-900 text-white text-[12px] font-medium hover:bg-zinc-800 disabled:opacity-50 shrink-0"
          >
            <Sparkles className="w-3.5 h-3.5 text-amber-300" />
            {isAIPrepRunning ? 'AI 筹备解析中…' : '运行 AI 筹备解析'}
          </button>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-3">
          <div className="lg:col-span-8">
            <label className="block text-[11px] font-medium text-zinc-600 mb-1">
              喂入原始内容（原始剧情梗概 / 品牌 Brief · 筹备期唯一事实源）
            </label>
            <textarea
              rows={3}
              value={project.synopsis}
              onChange={(e) => onUpdateSynopsis(e.target.value)}
              placeholder="粘贴你的原始剧情、故事梗概或品牌需求 Brief…"
              className="w-full p-2.5 text-[12px] border border-zinc-200 rounded-md focus:outline-none focus:border-zinc-400 leading-relaxed"
            />
          </div>
          <div className="lg:col-span-4">
            <label className="block text-[11px] font-medium text-zinc-600 mb-1">
              导演补充倾向（可选）
            </label>
            <textarea
              rows={3}
              value={aiDirective}
              onChange={(e) => setAiDirective(e.target.value)}
              placeholder="例如：偏写实低饱和冷峻影调，减少角色数量，突出核心道具特写…"
              className="w-full p-2.5 text-[12px] border border-zinc-200 rounded-md focus:outline-none focus:border-zinc-400 leading-relaxed"
            />
          </div>
        </div>

        {aiPrepError && (
          <div className="bg-red-50 border border-red-200 rounded-md px-3.5 py-2.5 text-[12px] text-red-800 flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-red-600" />
            <span>{aiPrepError}</span>
          </div>
        )}

        {aiProposal && (
          <div className="border border-zinc-200 rounded-lg p-4 bg-zinc-50/70 space-y-3 text-[12px]">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-zinc-200">
              <div className="font-semibold text-zinc-900">
                AI 筹备结构化提案（模型：{aiProposal.model}）
              </div>
              <button
                type="button"
                onClick={() => setAiProposal(null)}
                className="text-zinc-500 hover:text-zinc-900 text-[11px]"
              >
                收起提案
              </button>
            </div>
            <p className="text-zinc-700">{aiProposal.summary}</p>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {aiProposal.routingRecommendation && cartridge && (
                <label className="flex items-start gap-2 p-3 bg-white border border-zinc-200 rounded-md cursor-pointer">
                  <input
                    type="checkbox"
                    checked={applyRouting}
                    disabled={project.selectedToneLocked}
                    onChange={(e) => setApplyRouting(e.target.checked)}
                    className="mt-0.5"
                  />
                  <div className="space-y-0.5">
                    <div className="font-semibold text-zinc-900">
                      四维路由推荐
                      {project.selectedToneLocked ? '（定调已锁定，需先解冻）' : ''}
                    </div>
                    <div className="text-[11px] font-mono text-zinc-600">
                      {aiProposal.routingRecommendation.genrePrimary} ·{' '}
                      {aiProposal.routingRecommendation.emotionPrimary} ·{' '}
                      {aiProposal.routingRecommendation.formatPrimary}
                    </div>
                    <div className="text-[11px] text-zinc-500">
                      {aiProposal.routingRecommendation.rationale}
                    </div>
                  </div>
                </label>
              )}

              {(aiProposal.visualConstitutionDraft || aiProposal.literaryScriptDraft) && (
                <label className="flex items-start gap-2 p-3 bg-white border border-zinc-200 rounded-md cursor-pointer">
                  <input
                    type="checkbox"
                    checked={applyConstitution}
                    disabled={project.visualConstitution.locked}
                    onChange={(e) => setApplyConstitution(e.target.checked)}
                    className="mt-0.5"
                  />
                  <div className="space-y-0.5">
                    <div className="font-semibold text-zinc-900">
                      编剧定版稿、意象留白与视觉宪法
                      {project.visualConstitution.locked ? '（宪法已锁定，需先解冻）' : ''}
                    </div>
                    {aiProposal.themeOneLiner && (
                      <div className="text-[11px] text-zinc-700">
                        主题：{aiProposal.themeOneLiner}
                      </div>
                    )}
                    <div className="text-[11px] text-zinc-600">
                      定版稿 {aiProposal.literaryScriptDraft?.length ?? 0} 字 · 意象「
                      {aiProposal.imagerySystemDraft?.systemName || '-'}」· 留白{' '}
                      {aiProposal.whiteSpaceDraft?.length ?? 0} 项 · 增删理由{' '}
                      {aiProposal.adaptationLogDraft?.length ?? 0} 条
                    </div>
                    {aiProposal.visualConstitutionDraft && (
                      <div className="text-[11px] text-zinc-500 line-clamp-2">
                        光比 {aiProposal.visualConstitutionDraft.lightingRatio || '-'} · 色温{' '}
                        {aiProposal.visualConstitutionDraft.colorTempSpec || '-'} ·{' '}
                        {aiProposal.visualConstitutionDraft.colorScript}
                      </div>
                    )}
                  </div>
                </label>
              )}

              <label className="flex items-start gap-2 p-3 bg-white border border-zinc-200 rounded-md cursor-pointer">
                <input
                  type="checkbox"
                  checked={applyProfiles}
                  disabled={aiProposal.characterProfiles.length === 0}
                  onChange={(e) => setApplyProfiles(e.target.checked)}
                  className="mt-0.5"
                />
                <div className="space-y-0.5">
                  <div className="font-semibold text-zinc-900">
                    提取的人物档案（{aiProposal.characterProfiles.length} 位 · 附原文出处）
                  </div>
                  <div className="text-[11px] text-zinc-600">
                    {aiProposal.characterProfiles.length > 0
                      ? aiProposal.characterProfiles
                          .map((p) => `${p.name}（${p.roleInStory || '待补定位'}）`)
                          .join('、')
                      : '原文未提取到明确人物档案'}
                  </div>
                </div>
              </label>

              <label className="flex items-start gap-2 p-3 bg-white border border-zinc-200 rounded-md cursor-pointer">
                <input
                  type="checkbox"
                  checked={applyAssets}
                  disabled={aiProposal.assetsDraft.length === 0}
                  onChange={(e) => setApplyAssets(e.target.checked)}
                  className="mt-0.5"
                />
                <div className="space-y-0.5">
                  <div className="font-semibold text-zinc-900">
                    导入资产草案到资产库（{aiProposal.assetsDraft.length} 项 · 草案待定版）
                  </div>
                  <div className="text-[11px] text-zinc-600">
                    {aiProposal.assetsDraft.length > 0
                      ? aiProposal.assetsDraft
                          .map((a) => `${a.code} ${a.name}`)
                          .join('、')
                      : '未检出新增资产草案'}
                  </div>
                </div>
              </label>
            </div>

            <div className="pt-2 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setAiProposal(null)}
                className="h-8 px-3 rounded-md border border-zinc-200 bg-white text-zinc-700 text-[12px] hover:bg-zinc-50"
              >
                放弃提案
              </button>
              <button
                type="button"
                onClick={() => {
                  onApplyAIPrep(aiProposal, {
                    applyRouting,
                    applyConstitution,
                    applyProfiles,
                    applyAssets,
                  });
                  setAiProposal(null);
                }}
                className="h-8 px-3.5 rounded-md bg-zinc-900 text-white text-[12px] font-medium hover:bg-zinc-800"
              >
                人工确认并应用勾选提案
              </button>
            </div>
          </div>
        )}
      </section>

      {/* 2. 4-Pillar Greenlight Gate */}
      <section className="bg-white border border-zinc-200 rounded-lg p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-[14px] font-semibold text-zinc-900">
                开机总门（Greenlight Gate · 四项全绿硬关卡）
              </h2>
              <span
                className={`text-[12px] font-medium ${
                  gate.passed ? 'text-emerald-700' : 'text-[#C2410C]'
                }`}
              >
                {gate.passed ? '· 四项全绿已通过' : `· 阻断中（缺 ${gate.blockers.length} 项）`}
              </span>
            </div>
            <p className="text-[12px] text-zinc-500 mt-0.5">
              单集与多集项目统一执行此硬门；任何一项未定版锁定前，拍摄期不得正式开机。
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {!gate.passed ? (
              <button
                type="button"
                onClick={() => onNavigate('assets')}
                className="inline-flex items-center gap-1.5 h-8 px-3 text-[12px] font-medium border border-zinc-200 rounded-md text-zinc-700 hover:bg-zinc-50"
              >
                前往资产定版
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            ) : (
              <>
                <button
                  type="button"
                  onClick={onApproveGreenlightGate}
                  className="inline-flex items-center gap-1.5 h-8 px-3.5 text-[12px] font-medium bg-zinc-900 text-white rounded-md hover:bg-zinc-800"
                >
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  写入开机总门检查点
                </button>
                <button
                  type="button"
                  onClick={() => onNavigate('episodes')}
                  className="inline-flex items-center gap-1.5 h-8 px-3 text-[12px] font-medium border border-zinc-200 rounded-md text-zinc-800 hover:bg-zinc-50"
                >
                  进入拍摄期拆场
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              </>
            )}
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3">
          {gate.checks.map((chk) => (
            <div
              key={chk.key}
              className={`border rounded-md p-3.5 ${
                chk.passed
                  ? 'border-emerald-200 bg-emerald-50/40'
                  : 'border-amber-200 bg-amber-50/40'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-[12px] font-semibold text-zinc-900">{chk.label}</span>
                {chk.passed ? (
                  <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
                ) : (
                  <AlertTriangle className="w-4 h-4 text-[#C2410C] shrink-0" />
                )}
              </div>
              <p className="mt-1.5 text-[11px] leading-relaxed text-zinc-600">{chk.detail}</p>
            </div>
          ))}
        </div>
      </section>

      {/* 3. Four-Dimensional Routing & Tone Direction (or Bare Machine Notice) */}
      {!cartridge ? (
        <section className="bg-amber-50/60 border border-amber-300 rounded-lg p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="space-y-1">
            <h2 className="text-[14px] font-semibold text-amber-950 flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-[#C2410C]" />
              裸机立项模式（当前未插入任何卡带）
            </h2>
            <p className="text-[12px] text-amber-900 leading-relaxed">
              依据总 PRD 第 6.1 节，裸机状态仅提供通用机器能力（剧情整理、资产建档、基础记忆账本）；四维标签路由、定调三方案与专属 QA 规则需从收纳包正式插入一套已发布卡带后才可启用。
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => onNavigate('workshop')}
              className="h-8 px-3 text-[12px] font-medium border border-amber-300 bg-white text-amber-950 rounded-md hover:bg-amber-50"
            >
              前往收纳包与工坊
            </button>
            <button
              type="button"
              onClick={() => {
                setSwapTargetId(publishedCartridges[0]?.manifest.id ?? '');
                setSwapReason('');
                setSwapError('');
                setSwapModalOpen(true);
              }}
              className="h-8 px-3.5 text-[12px] font-medium bg-zinc-900 text-white rounded-md hover:bg-zinc-800"
            >
              立即从收纳包插带
            </button>
          </div>
        </section>
      ) : (
      <section className="grid grid-cols-1 xl:grid-cols-12 gap-5">
        <div className="xl:col-span-6 bg-white border border-zinc-200 rounded-lg p-5 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h2 className="text-[14px] font-semibold text-zinc-900">
                四维标签路由与《路由单》裁决
              </h2>
              <p className="text-[11px] text-zinc-500 mt-0.5">
                冲突裁决硬编码优先级：光线听情绪维 · 拍摄听形式维 · 景别节奏听题材维 · 约束维一票否决
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label htmlFor="route-genre" className="block text-[11px] font-medium text-zinc-600 mb-1">
                题材维（控景别节奏）
              </label>
              <select
                id="route-genre"
                value={project.routingTags.genrePrimary}
                onChange={(e) =>
                  onUpdateRoutingTags({ ...project.routingTags, genrePrimary: e.target.value })
                }
                className="w-full h-9 px-2.5 text-[12px] bg-white border border-zinc-200 rounded-md"
              >
                {cartridge.routing.genreDim.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="route-emotion" className="block text-[11px] font-medium text-zinc-600 mb-1">
                情绪维（控光线色温）
              </label>
              <select
                id="route-emotion"
                value={project.routingTags.emotionPrimary}
                onChange={(e) =>
                  onUpdateRoutingTags({ ...project.routingTags, emotionPrimary: e.target.value })
                }
                className="w-full h-9 px-2.5 text-[12px] bg-white border border-zinc-200 rounded-md"
              >
                {cartridge.routing.emotionDim.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="route-format" className="block text-[11px] font-medium text-zinc-600 mb-1">
                形式维（控机位拍法）
              </label>
              <select
                id="route-format"
                value={project.routingTags.formatPrimary}
                onChange={(e) =>
                  onUpdateRoutingTags({ ...project.routingTags, formatPrimary: e.target.value })
                }
                className="w-full h-9 px-2.5 text-[12px] bg-white border border-zinc-200 rounded-md"
              >
                {cartridge.routing.formatDim.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Constraint Veto checkboxes */}
          <div>
            <div className="text-[11px] font-medium text-zinc-600 mb-1.5">
              约束维（一票否决，覆盖所有其他维度冲突）
            </div>
            <div className="space-y-1.5">
              {cartridge.routing.constraintDim.map((c) => {
                const checked = project.routingTags.constraintTags.includes(c.value);
                return (
                  <label
                    key={c.value}
                    className="flex items-start gap-2 text-[12px] text-zinc-700 cursor-pointer"
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => handleToggleConstraint(c.value)}
                      className="mt-0.5 rounded border-zinc-300"
                    />
                    <span>
                      <span className="font-medium text-zinc-900">{c.label}</span>
                      {c.vetoConstraint && (
                        <span className="text-zinc-500"> — {c.vetoConstraint}</span>
                      )}
                    </span>
                  </label>
                );
              })}
            </div>
          </div>

          {/* Low confidence human arbitration bar */}
          {project.routingTags.confidence === 'low' && !project.routingTags.userConfirmed && (
            <div className="bg-amber-50 border border-amber-200 rounded-md p-3 flex items-center justify-between gap-3">
              <div className="text-[12px] text-amber-900">
                当前四维标签置信度偏低，按防静默规则必须经人工裁定确认后才可定调。
              </div>
              <button
                type="button"
                onClick={() =>
                  onUpdateRoutingTags({
                    ...project.routingTags,
                    confidence: 'high',
                    userConfirmed: true,
                  })
                }
                className="h-8 px-3 text-[12px] font-medium bg-zinc-900 text-white rounded-md shrink-0"
              >
                人工裁定确认标签
              </button>
            </div>
          )}

          {/* Live Routing Sheet Resolution Table */}
          <div className="border-t border-zinc-200 pt-3">
            <div className="text-[11px] font-semibold text-zinc-800 mb-2">
              实时《路由单》裁决结果
            </div>
            <div className="divide-y divide-zinc-100 border border-zinc-200 rounded-md">
              {project.routingSheet.resolutions.map((res) => (
                <div key={res.dimension} className="px-3 py-2 text-[12px]">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium text-zinc-900">{res.ruleLabel}</span>
                    <span className="text-[11px] text-zinc-500">{res.winningSource}</span>
                  </div>
                  <div className="mt-0.5 text-zinc-600">{res.resolvedValue}</div>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* Tone Direction Proposals */}
        <div className="xl:col-span-6 bg-white border border-zinc-200 rounded-lg p-5 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h2 className="text-[14px] font-semibold text-zinc-900">定调拍板（三选一人工锁定）</h2>
              <p className="text-[11px] text-zinc-500 mt-0.5">
                仅展示基于卡带预算可验证的场次与镜头量级，严禁虚构货币成本数字。
              </p>
            </div>
            {project.selectedToneLocked ? (
              <button
                type="button"
                onClick={() =>
                  setUnfreezeTarget({
                    targetType: 'tone',
                    targetId: project.selectedToneId,
                    targetLabel: '项目定调方向',
                  })
                }
                className="inline-flex items-center gap-1.5 h-8 px-3 text-[12px] font-medium border border-amber-300 text-amber-900 bg-amber-50 rounded-md hover:bg-amber-100"
              >
                <Unlock className="w-3.5 h-3.5" />
                申请解冻定调
              </button>
            ) : (
              <button
                type="button"
                onClick={onLockTone}
                className="inline-flex items-center gap-1.5 h-8 px-3 text-[12px] font-medium bg-zinc-900 text-white rounded-md hover:bg-zinc-800"
              >
                <Lock className="w-3.5 h-3.5" />
                选定并锁定定调
              </button>
            )}
          </div>

          <div className="space-y-3">
            {project.toneOptions.map((opt) => {
              const selected = project.selectedToneId === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  disabled={project.selectedToneLocked}
                  onClick={() => onSelectTone(opt.id)}
                  className={`w-full text-left p-3.5 rounded-md border transition-colors ${
                    selected
                      ? 'border-zinc-900 bg-zinc-50'
                      : 'border-zinc-200 bg-white hover:border-zinc-300'
                  } disabled:opacity-80`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[13px] font-semibold text-zinc-900">{opt.title}</span>
                    <span className="text-[11px] font-mono tabular-nums text-zinc-500">
                      预估 {opt.estimatedScenes} 场 · {opt.estimatedShots} 镜
                    </span>
                  </div>
                  <p className="mt-1 text-[12px] text-zinc-600">{opt.summary}</p>
                  <div className="mt-2 grid grid-cols-1 sm:grid-cols-3 gap-2 text-[11px] text-zinc-500 pt-2 border-t border-zinc-200/70">
                    <div>
                      <span className="text-zinc-400">光线：</span>
                      {opt.lightingKey}
                    </div>
                    <div>
                      <span className="text-zinc-400">拍法：</span>
                      {opt.cameraKey}
                    </div>
                    <div>
                      <span className="text-zinc-400">节奏：</span>
                      {opt.pacingKey}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      </section>
      )}

      {/* 3b. Writers' Room Taste Gate & Finalized Literary Artifacts (W1-W4 / P1) */}
      <section className="bg-white border border-zinc-200 rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-[14px] font-semibold text-zinc-900">
              编剧部定版工坊与品味四门（W1–W4 / P1）
            </h2>
            <p className="text-[12px] text-zinc-500 mt-0.5">
              以创作种子产出文学剧本定版稿、单一意象体系与留白清单；增删须附指向主题的理由，品味四门全绿才可定稿。
            </p>
          </div>
          <span
            className={`text-[12px] font-medium px-2.5 py-1 rounded border ${
              writersGate.passed
                ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                : 'bg-amber-50 text-amber-800 border-amber-200'
            }`}
          >
            {writersGate.passed ? '品味门全绿通过' : `尚有 ${writersGate.blockers.length} 项待补`}
          </span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
          {writersGate.checks.map((ck) => (
            <div
              key={ck.key}
              className={`rounded-md border px-3 py-2 text-[11px] ${
                ck.passed
                  ? 'border-emerald-200 bg-emerald-50/50 text-emerald-900'
                  : 'border-amber-200 bg-amber-50/70 text-amber-900'
              }`}
            >
              <div className="font-semibold">{ck.label}</div>
              <div className="mt-0.5 opacity-90">{ck.detail}</div>
            </div>
          ))}
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div>
            <label className="block text-[11px] font-medium text-zinc-600 mb-1">
              W3① 一句话核心主题（≤120字）
            </label>
            <input
              type="text"
              disabled={vc.locked}
              value={project.story.themeOneLiner ?? vc.coreTheme}
              onChange={(e) => {
                onUpdateStory?.({ themeOneLiner: e.target.value, themeStatement: e.target.value });
                onUpdateVisualConstitution({ coreTheme: e.target.value });
              }}
              placeholder="用一句话说清本片真正想表达的核心主题…"
              className="w-full h-9 px-3 text-[12px] border border-zinc-200 rounded-md disabled:bg-zinc-50"
            />
          </div>
          <div>
            <label className="block text-[11px] font-medium text-zinc-600 mb-1">
              W3② 单一核心意象体系名称与核心意象（斜杠分隔）
            </label>
            <div className="grid grid-cols-2 gap-2">
              <input
                type="text"
                disabled={vc.locked}
                value={project.story.imagerySystem?.systemName ?? ''}
                onChange={(e) =>
                  onUpdateStory?.({
                    imagerySystem: {
                      systemName: e.target.value,
                      coreMotifs: project.story.imagerySystem?.coreMotifs ?? [],
                      conflictFreeNote: project.story.imagerySystem?.conflictFreeNote ?? '',
                    },
                  })
                }
                placeholder="体系名（如：模拟磁带时间孤岛）"
                className="h-9 px-2.5 text-[12px] border border-zinc-200 rounded-md disabled:bg-zinc-50"
              />
              <input
                type="text"
                disabled={vc.locked}
                value={(project.story.imagerySystem?.coreMotifs ?? []).join(' / ')}
                onChange={(e) =>
                  onUpdateStory?.({
                    imagerySystem: {
                      systemName: project.story.imagerySystem?.systemName ?? '',
                      coreMotifs: e.target.value
                        .split(/[/、,，]/)
                        .map((s) => s.trim())
                        .filter(Boolean),
                      conflictFreeNote:
                        project.story.imagerySystem?.conflictFreeNote || '全片统一物理意象体系',
                    },
                  })
                }
                placeholder="意象1 / 意象2"
                className="h-9 px-2.5 text-[12px] border border-zinc-200 rounded-md disabled:bg-zinc-50"
              />
            </div>
          </div>
        </div>

        <div>
          <label className="block text-[11px] font-medium text-zinc-600 mb-1">
            W1 文学剧本定版稿（下游拆场唯一文本定版）
          </label>
          <textarea
            rows={4}
            disabled={vc.locked}
            value={project.story.literaryScript ?? ''}
            onChange={(e) => onUpdateStory?.({ literaryScript: e.target.value })}
            placeholder="编剧部产出的完整文学剧本定版稿（可由 AI 筹备解析从一句话种子扩写定稿）…"
            className="w-full p-2.5 text-[12px] border border-zinc-200 rounded-md disabled:bg-zinc-50 leading-relaxed"
          />
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="border border-zinc-200 rounded-md p-3 space-y-2">
            <div className="text-[12px] font-semibold text-zinc-900">
              W3④ 留白清单（本可解释、决定不解释）
            </div>
            {(project.story.whiteSpaceList ?? []).map((ws) => (
              <div key={ws.id} className="text-[11px] bg-zinc-50 border border-zinc-200 rounded p-2">
                <div className="font-medium text-zinc-900">{ws.item}</div>
                <div className="text-zinc-500 mt-0.5">不解释理由：{ws.deliberateReason}</div>
              </div>
            ))}
            {!vc.locked && (
              <div className="flex flex-col sm:flex-row gap-2 pt-1">
                <input
                  type="text"
                  value={newWhiteSpaceItem}
                  onChange={(e) => setNewWhiteSpaceItem(e.target.value)}
                  placeholder="留白设定（本可解释的事）"
                  className="flex-1 h-8 px-2 text-[11px] border border-zinc-200 rounded"
                />
                <input
                  type="text"
                  value={newWhiteSpaceReason}
                  onChange={(e) => setNewWhiteSpaceReason(e.target.value)}
                  placeholder="决定不解释的理由"
                  className="flex-1 h-8 px-2 text-[11px] border border-zinc-200 rounded"
                />
                <button
                  type="button"
                  onClick={() => {
                    if (!newWhiteSpaceItem.trim() || !newWhiteSpaceReason.trim()) return;
                    onUpdateStory?.({
                      whiteSpaceList: [
                        ...(project.story.whiteSpaceList ?? []),
                        {
                          id: `ws-${Date.now().toString(36)}`,
                          item: newWhiteSpaceItem.trim(),
                          deliberateReason: newWhiteSpaceReason.trim(),
                        },
                      ],
                    });
                    setNewWhiteSpaceItem('');
                    setNewWhiteSpaceReason('');
                  }}
                  className="h-8 px-2.5 text-[11px] font-medium bg-zinc-900 text-white rounded shrink-0"
                >
                  添加留白
                </button>
              </div>
            )}
          </div>

          <div className="border border-zinc-200 rounded-md p-3 space-y-2">
            <div className="text-[12px] font-semibold text-zinc-900">
              W2 编剧增删改写记录（每条须附主题理由）
            </div>
            {(project.story.adaptationLog ?? []).length === 0 ? (
              <div className="text-[11px] text-zinc-500">暂无相对于种子的增删改写登记。</div>
            ) : (
              (project.story.adaptationLog ?? []).map((entry) => (
                <div
                  key={entry.id}
                  className={`text-[11px] rounded p-2 border ${
                    entry.themeRationale.trim()
                      ? 'bg-zinc-50 border-zinc-200'
                      : 'bg-red-50 border-red-200 text-red-900'
                  }`}
                >
                  <div className="font-medium">
                    [{entry.changeType}] {entry.target}：{entry.detail}
                  </div>
                  <div className="mt-0.5 opacity-80">
                    主题理由：{entry.themeRationale.trim() || '⚠ 缺失主题理由（W2 退回项）'}
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      </section>

      {/* 4. Visual Constitution & Cartridge Project Schema Extensions */}
      <section className="bg-white border border-zinc-200 rounded-lg p-5 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-[14px] font-semibold text-zinc-900">
                视觉宪法与光学档位（Visual Constitution）
              </h2>
              <span
                className={`text-[12px] font-medium ${
                  vc.locked ? 'text-emerald-700' : 'text-[#C2410C]'
                }`}
              >
                {vc.locked ? '· 已定稿只读' : '· 草稿编辑中'}
              </span>
            </div>
            <p className="text-[12px] text-zinc-500 mt-0.5">
              全片共享的色板、光比、色温与焦段规范；定稿锁定后若需修改须走立项级解冻。
            </p>
          </div>
          {vc.locked ? (
            <button
              type="button"
              onClick={() =>
                setUnfreezeTarget({
                  targetType: 'visual_constitution',
                  targetId: project.id,
                  targetLabel: '项目视觉宪法',
                })
              }
              className="inline-flex items-center gap-1.5 h-8 px-3 text-[12px] font-medium border border-amber-300 text-amber-900 bg-amber-50 rounded-md hover:bg-amber-100"
            >
              <Unlock className="w-3.5 h-3.5" />
              申请解冻视觉宪法
            </button>
          ) : (
            <button
              type="button"
              onClick={onLockVisualConstitution}
              className="inline-flex items-center gap-1.5 h-8 px-3.5 text-[12px] font-medium bg-zinc-900 text-white rounded-md hover:bg-zinc-800"
            >
              <Lock className="w-3.5 h-3.5" />
              人工定稿并锁定视觉宪法
            </button>
          )}
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div>
            <label className="block text-[11px] font-medium text-zinc-600 mb-1">光比档位</label>
            <input
              type="text"
              disabled={vc.locked}
              value={vc.lightingRatio}
              onChange={(e) => onUpdateVisualConstitution({ lightingRatio: e.target.value })}
              className="w-full h-9 px-3 text-[13px] font-mono border border-zinc-200 rounded-md disabled:bg-zinc-50 disabled:text-zinc-600"
            />
          </div>
          <div>
            <label className="block text-[11px] font-medium text-zinc-600 mb-1">色温规范</label>
            <input
              type="text"
              disabled={vc.locked}
              value={vc.colorTempSpec}
              onChange={(e) => onUpdateVisualConstitution({ colorTempSpec: e.target.value })}
              className="w-full h-9 px-3 text-[13px] font-mono border border-zinc-200 rounded-md disabled:bg-zinc-50 disabled:text-zinc-600"
            />
          </div>
          <div>
            <label className="block text-[11px] font-medium text-zinc-600 mb-1">镜头焦段规范</label>
            <input
              type="text"
              disabled={vc.locked}
              value={vc.focalLengthSpec}
              onChange={(e) => onUpdateVisualConstitution({ focalLengthSpec: e.target.value })}
              className="w-full h-9 px-3 text-[13px] font-mono border border-zinc-200 rounded-md disabled:bg-zinc-50 disabled:text-zinc-600"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div>
            <label className="block text-[11px] font-medium text-zinc-600 mb-1">色彩脚本</label>
            <textarea
              rows={2}
              disabled={vc.locked}
              value={vc.colorScript}
              onChange={(e) => onUpdateVisualConstitution({ colorScript: e.target.value })}
              className="w-full p-2.5 text-[12px] border border-zinc-200 rounded-md disabled:bg-zinc-50 disabled:text-zinc-600"
            />
          </div>
          <div>
            <label className="block text-[11px] font-medium text-zinc-600 mb-1">全片连续性铁律</label>
            <textarea
              rows={2}
              disabled={vc.locked}
              value={vc.continuityRules}
              onChange={(e) => onUpdateVisualConstitution({ continuityRules: e.target.value })}
              className="w-full p-2.5 text-[12px] border border-zinc-200 rounded-md disabled:bg-zinc-50 disabled:text-zinc-600"
            />
          </div>
          <div>
            <label className="block text-[11px] font-medium text-zinc-600 mb-1">灯光执行规范</label>
            <textarea
              rows={2}
              disabled={vc.locked}
              value={vc.lightingRules}
              onChange={(e) => onUpdateVisualConstitution({ lightingRules: e.target.value })}
              className="w-full p-2.5 text-[12px] border border-zinc-200 rounded-md disabled:bg-zinc-50 disabled:text-zinc-600"
            />
          </div>
          <div>
            <label className="block text-[11px] font-medium text-zinc-600 mb-1">摄影机运动规范</label>
            <textarea
              rows={2}
              disabled={vc.locked}
              value={vc.cameraRules}
              onChange={(e) => onUpdateVisualConstitution({ cameraRules: e.target.value })}
              className="w-full p-2.5 text-[12px] border border-zinc-200 rounded-md disabled:bg-zinc-50 disabled:text-zinc-600"
            />
          </div>
        </div>

        {/* D2 Global Craft Locks Table */}
        <div className="pt-4 border-t border-zinc-200 space-y-3">
          <div className="text-[12px] font-semibold text-zinc-900">
            D2 全局工艺锁定表（音乐 / 光位基线 / 色温配额，全片锁定后修饰层仅引用）
          </div>
          {(() => {
            const locks = vc.globalLocks ?? {
              musicPolicy: 'none_na' as const,
              musicDefaultCue: 'N/A',
              lightingBaseline: vc.lightingRules,
              colorTempQuota: vc.colorTempSpec.match(/\d{4,5}K/gi) ?? [],
            };
            return (
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                <div>
                  <label className="block text-[11px] font-medium text-zinc-600 mb-1">
                    全片音乐策略（musicPolicy / defaultCue）
                  </label>
                  <div className="grid grid-cols-2 gap-2">
                    <select
                      disabled={vc.locked}
                      value={locks.musicPolicy}
                      onChange={(e) => {
                        const nextPolicy = e.target.value as typeof locks.musicPolicy;
                        onUpdateVisualConstitution({
                          globalLocks: {
                            ...locks,
                            musicPolicy: nextPolicy,
                            musicDefaultCue:
                              nextPolicy === 'none_na' ? 'N/A' : locks.musicDefaultCue || '克制环境铺垫',
                          },
                        });
                      }}
                      className="h-9 px-2 text-[12px] bg-white border border-zinc-200 rounded-md disabled:bg-zinc-50"
                    >
                      <option value="none_na">全片 N/A 无配乐</option>
                      <option value="scene_arc">按场次锁定弧线</option>
                      <option value="diegetic_only">仅场内实景声</option>
                    </select>
                    <input
                      type="text"
                      disabled={vc.locked}
                      value={locks.musicDefaultCue}
                      onChange={(e) =>
                        onUpdateVisualConstitution({
                          globalLocks: { ...locks, musicDefaultCue: e.target.value },
                        })
                      }
                      className="h-9 px-2.5 text-[12px] font-mono border border-zinc-200 rounded-md disabled:bg-zinc-50"
                    />
                  </div>
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-zinc-600 mb-1">
                    光位基线锁定（lightingBaseline）
                  </label>
                  <input
                    type="text"
                    disabled={vc.locked}
                    value={locks.lightingBaseline}
                    onChange={(e) =>
                      onUpdateVisualConstitution({
                        globalLocks: { ...locks, lightingBaseline: e.target.value },
                      })
                    }
                    className="w-full h-9 px-2.5 text-[12px] border border-zinc-200 rounded-md disabled:bg-zinc-50"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-zinc-600 mb-1">
                    允许色温配额（如 2800K / 5600K）
                  </label>
                  <input
                    type="text"
                    disabled={vc.locked}
                    value={locks.colorTempQuota.join(' / ')}
                    onChange={(e) =>
                      onUpdateVisualConstitution({
                        globalLocks: {
                          ...locks,
                          colorTempQuota: (e.target.value.match(/\d{4,5}K/gi) ?? []).map((t) =>
                            t.toUpperCase()
                          ),
                        },
                      })
                    }
                    className="w-full h-9 px-2.5 text-[12px] font-mono border border-zinc-200 rounded-md disabled:bg-zinc-50"
                  />
                </div>
              </div>
            );
          })()}
        </div>

        {/* Dynamic Project-level Cartridge Schema Fields */}
        {cartridge && projectSchemaFields.length > 0 && (
          <div className="pt-4 border-t border-zinc-200 space-y-3">
            <div className="text-[12px] font-semibold text-zinc-900">
              当前卡带专属项目结构字段（由「{cartridge.manifest.name}」schema.json 挂载）
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {projectSchemaFields.map((field) => (
                <div key={field.key}>
                  <label className="block text-[11px] font-medium text-zinc-700 mb-1">
                    {field.label} {field.required ? '*' : ''}
                  </label>
                  {field.fieldType === 'textarea' ? (
                    <textarea
                      rows={2}
                      value={project.typeExtensions[field.key] ?? ''}
                      onChange={(e) => onUpdateProjectExtension(field.key, e.target.value)}
                      placeholder={field.placeholder}
                      className="w-full p-2.5 text-[12px] border border-zinc-200 rounded-md"
                    />
                  ) : (
                    <input
                      type="text"
                      value={project.typeExtensions[field.key] ?? ''}
                      onChange={(e) => onUpdateProjectExtension(field.key, e.target.value)}
                      placeholder={field.placeholder}
                      className="w-full h-9 px-3 text-[12px] border border-zinc-200 rounded-md"
                    />
                  )}
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Key Decisions + Character Profiles */}
        <div className="pt-4 border-t border-zinc-200 grid grid-cols-1 lg:grid-cols-2 gap-5">
          <div className="space-y-3">
            <div className="text-[12px] font-semibold text-zinc-900">关键创作决策记录</div>
            <div className="space-y-2">
              {vc.keyDecisions.map((dec) => (
                <div
                  key={dec.id}
                  className="border border-zinc-200 rounded-md p-3 flex items-start justify-between gap-3"
                >
                  <div className="min-w-0">
                    <div className="text-[12px] font-medium text-zinc-900">{dec.topic}</div>
                    <div className="text-[12px] text-zinc-600 mt-0.5">{dec.decision}</div>
                    <div className="text-[11px] text-zinc-400 mt-1">依据：{dec.rationale}</div>
                  </div>
                  <button
                    type="button"
                    onClick={() => onToggleKeyDecision(dec.id)}
                    className={`h-7 px-2.5 text-[11px] font-medium rounded border shrink-0 ${
                      dec.status === '已锁定'
                        ? 'border-emerald-200 text-emerald-700 bg-emerald-50/60'
                        : 'border-amber-200 text-amber-800 bg-amber-50'
                    }`}
                  >
                    {dec.status}
                  </button>
                </div>
              ))}
            </div>

            <div className="border border-zinc-200 rounded-md p-3 bg-zinc-50/70 space-y-2">
              <div className="text-[11px] font-medium text-zinc-700">新增创作决策</div>
              <input
                type="text"
                value={newDecTopic}
                onChange={(e) => setNewDecTopic(e.target.value)}
                placeholder="决策议题（例如：片尾声音处理）"
                className="w-full h-8 px-2.5 text-[12px] bg-white border border-zinc-200 rounded"
              />
              <input
                type="text"
                value={newDecContent}
                onChange={(e) => setNewDecContent(e.target.value)}
                placeholder="拟定结论"
                className="w-full h-8 px-2.5 text-[12px] bg-white border border-zinc-200 rounded"
              />
              <div className="flex gap-2">
                <input
                  type="text"
                  value={newDecRationale}
                  onChange={(e) => setNewDecRationale(e.target.value)}
                  placeholder="理由"
                  className="flex-1 min-w-0 h-8 px-2.5 text-[12px] bg-white border border-zinc-200 rounded"
                />
                <button
                  type="button"
                  onClick={() => {
                    if (!newDecTopic.trim() || !newDecContent.trim()) return;
                    onAddKeyDecision(newDecTopic.trim(), newDecContent.trim(), newDecRationale.trim());
                    setNewDecTopic('');
                    setNewDecContent('');
                    setNewDecRationale('');
                  }}
                  className="inline-flex items-center gap-1 h-8 px-3 text-[12px] font-medium bg-zinc-900 text-white rounded hover:bg-zinc-800 shrink-0"
                >
                  <Plus className="w-3.5 h-3.5" />
                  添加
                </button>
              </div>
            </div>
          </div>

          <div className="space-y-3">
            <div className="text-[12px] font-semibold text-zinc-900">
              人物小传（W4/P1：必填无用细节与四维表演基线；未给定履历留空）
            </div>
            {project.characterProfiles.length === 0 ? (
              <div className="border border-dashed border-zinc-200 rounded-md p-6 text-center text-[12px] text-zinc-500">
                当前项目暂无独立人物档案（或属于非人物叙事类卡带）。
              </div>
            ) : (
              <div className="space-y-2.5">
                {project.characterProfiles.map((cp) => (
                  <div key={cp.id} className="border border-zinc-200 rounded-md p-3 space-y-1.5">
                    <div className="flex items-center justify-between">
                      <span className="text-[13px] font-semibold text-zinc-900">{cp.name}</span>
                      <span className="text-[11px] text-zinc-500">{cp.roleSummary}</span>
                    </div>
                    <div className="text-[12px] text-zinc-700">
                      <span className="text-zinc-400">动机：</span>
                      {cp.motivationFromScript || '（种子未写，留空）'}
                    </div>
                    <div className="text-[11px] text-zinc-700">
                      <span className="text-zinc-500 font-medium">无用细节（W3③）：</span>
                      {onUpdateCharacterProfile && !vc.locked ? (
                        <input
                          type="text"
                          value={cp.uselessDetail ?? ''}
                          onChange={(e) =>
                            onUpdateCharacterProfile(cp.id, { uselessDetail: e.target.value })
                          }
                          placeholder="写一处与剧情无关的人性细节…"
                          className="mt-1 w-full h-7 px-2 text-[11px] border border-zinc-200 rounded"
                        />
                      ) : (
                        cp.uselessDetail || '（待补全无用细节）'
                      )}
                    </div>
                    <div className="text-[11px] text-zinc-700 bg-zinc-50 border border-zinc-200 rounded p-2 space-y-1">
                      <div className="font-medium text-zinc-800">表演基线（P1）：</div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                        {(
                          [
                            ['rhythm', '节奏'],
                            ['voiceTexture', '声线质地'],
                            ['habitualAction', '习惯动作'],
                            ['emotionExternalization', '情绪外化方式'],
                          ] as const
                        ).map(([pbKey, pbLabel]) => {
                          const currentPb = cp.performanceBaseline ?? {
                            rhythm: '',
                            voiceTexture: '',
                            habitualAction: '',
                            emotionExternalization: '',
                          };
                          return onUpdateCharacterProfile && !vc.locked ? (
                            <input
                              key={pbKey}
                              type="text"
                              value={currentPb[pbKey]}
                              onChange={(e) =>
                                onUpdateCharacterProfile(cp.id, {
                                  performanceBaseline: { ...currentPb, [pbKey]: e.target.value },
                                })
                              }
                              placeholder={`${pbLabel}（必填）`}
                              className="h-7 px-2 text-[11px] bg-white border border-zinc-200 rounded"
                            />
                          ) : (
                            <div key={pbKey}>
                              {pbLabel}：{currentPb[pbKey] || '待补'}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                    {(cp.want || cp.need || cp.arc || cp.contradiction) && (
                      <div className="text-[11px] text-zinc-600 space-y-0.5 pt-0.5">
                        {cp.want && <div><span className="text-zinc-400">Want（外在目标）：</span>{cp.want}</div>}
                        {cp.need && <div><span className="text-zinc-400">Need（内在需求）：</span>{cp.need}</div>}
                        {cp.arc && <div><span className="text-zinc-400">弧光：</span>{cp.arc}</div>}
                        {cp.contradiction && <div><span className="text-zinc-400">反差：</span>{cp.contradiction}</div>}
                      </div>
                    )}
                    <div className="text-[12px] text-zinc-700">
                      <span className="text-zinc-400">视觉锚点：</span>
                      {cp.visualAnchorFromScript || '（种子未写，留空）'}
                    </div>
                    <div className="text-[11px] text-zinc-400">出处引文：{cp.sourceQuote}</div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </section>

      {/* 5. Append-Only Unfreeze Audit Log */}
      {project.unfreezeRecords.length > 0 && (
        <section className="bg-white border border-zinc-200 rounded-lg p-5 space-y-3">
          <div className="flex items-center gap-2 text-[13px] font-semibold text-zinc-900">
            <History className="w-4 h-4 text-zinc-500" />
            解冻审计账本（仅追加，不可删除）
          </div>
          <div className="divide-y divide-zinc-100 border border-zinc-200 rounded-md">
            {project.unfreezeRecords.map((rec) => (
              <div key={rec.id} className="p-3 text-[12px]">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium text-zinc-900">
                    解冻「{rec.targetLabel}」
                  </span>
                  <span className="font-mono text-[11px] text-zinc-400">
                    {rec.unfrozenAt.slice(0, 19).replace('T', ' ')}
                  </span>
                </div>
                <div className="mt-1 text-zinc-700">解冻理由：{rec.reason}</div>
                <div className="mt-1 text-[11px] text-zinc-500">
                  受影响并已标过期下游产物（{rec.impactedItems.length} 项）：
                  {rec.impactedItems.slice(0, 5).join('、') || '暂无已建下游分镜'}
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Formal Unfreeze Modal */}
      {unfreezeTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div
            className="fixed inset-0 bg-zinc-950/40"
            onClick={() => setUnfreezeTarget(null)}
            aria-hidden="true"
          />
          <div
            role="dialog"
            aria-modal="true"
            className="relative z-10 w-full max-w-lg bg-white border border-zinc-200 rounded-lg shadow-lg overflow-hidden"
          >
            <div className="px-5 py-4 border-b border-zinc-200 flex items-center justify-between">
              <h3 className="text-[14px] font-semibold text-zinc-900">
                立项级正式解冻：{unfreezeTarget.targetLabel}
              </h3>
              <button
                type="button"
                onClick={() => setUnfreezeTarget(null)}
                aria-label="关闭解冻弹窗"
                className="p-1 text-zinc-400 hover:text-zinc-800"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-4 text-[12px]">
              <div className="bg-amber-50 border border-amber-200 rounded-md p-3 text-amber-900 space-y-1">
                <div className="font-semibold">
                  影响范围计算：本次解冻将牵连 {impactPreview.length} 项下游产物
                </div>
                <div className="text-[11px] text-amber-800">
                  解冻后开机总门自动回退为待过门，受影响镜头将被标记过期并在解冻账本永久留痕。
                </div>
                {impactPreview.length > 0 && (
                  <div className="text-[11px] font-mono pt-1 text-amber-900">
                    {impactPreview.slice(0, 6).join(' · ')}
                    {impactPreview.length > 6 ? ` 等共 ${impactPreview.length} 项` : ''}
                  </div>
                )}
              </div>

              <div>
                <label htmlFor="unfreeze-reason-input" className="block font-medium text-zinc-800 mb-1">
                  解冻理由（必填）*
                </label>
                <textarea
                  id="unfreeze-reason-input"
                  rows={3}
                  value={unfreezeReason}
                  onChange={(e) => {
                    setUnfreezeReason(e.target.value);
                    setUnfreezeError('');
                  }}
                  placeholder="说明为何必须修改已定版项，例如：需统一雨夜外景冷暖色温档位…"
                  className="w-full p-2.5 border border-zinc-200 rounded-md focus:outline-none focus:border-zinc-400"
                />
                {unfreezeError && <div className="mt-1 text-red-600">{unfreezeError}</div>}
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setUnfreezeTarget(null)}
                  className="h-8 px-3 border border-zinc-200 rounded-md text-zinc-600 hover:bg-zinc-50"
                >
                  取消
                </button>
                <button
                  type="button"
                  onClick={handleConfirmUnfreeze}
                  className="h-8 px-3.5 bg-[#C2410C] text-white font-medium rounded-md hover:bg-orange-800"
                >
                  确认解冻并记录审计
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Formal Project-Level Cartridge Insert / Swap Modal (PRD 5.1 & 5.7) */}
      {swapModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div
            className="fixed inset-0 bg-zinc-950/40"
            onClick={() => setSwapModalOpen(false)}
            aria-hidden="true"
          />
          <div
            role="dialog"
            aria-modal="true"
            className="relative z-10 w-full max-w-lg bg-white border border-zinc-200 rounded-lg shadow-lg overflow-hidden"
          >
            <div className="px-5 py-4 border-b border-zinc-200 flex items-center justify-between">
              <h3 className="text-[14px] font-semibold text-zinc-900">
                {cartridge ? '立项级正式换带（受审计保护）' : '立项级正式插带（从收纳包）'}
              </h3>
              <button
                type="button"
                onClick={() => setSwapModalOpen(false)}
                aria-label="关闭插带弹窗"
                className="p-1 text-zinc-400 hover:text-zinc-800"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-4 text-[12px]">
              <div className="bg-amber-50 border border-amber-200 rounded-md p-3 text-amber-900 space-y-1">
                <div className="font-semibold">
                  影响范围计算：本次操作将牵连{' '}
                  {calculateImpactScope(project, 'cartridge_swap', swapTargetId).length} 个已有镜头
                </div>
                <div className="text-[11px] text-amber-800">
                  插带/换带属于立项级事件：将钉死新卡带的精确版本快照，解锁定调待重确认，已有镜头标记过期，并在审计账本永久留痕。
                </div>
              </div>

              <div>
                <label
                  htmlFor="swap-cartridge-select"
                  className="block font-medium text-zinc-800 mb-1"
                >
                  选择收纳包中已发布的卡带 *
                </label>
                <select
                  id="swap-cartridge-select"
                  value={swapTargetId}
                  onChange={(e) => setSwapTargetId(e.target.value)}
                  className="w-full h-9 px-2.5 bg-white border border-zinc-200 rounded-md"
                >
                  {publishedCartridges.map((c) => (
                    <option key={`${c.manifest.id}@${c.manifest.version}`} value={c.manifest.id}>
                      {c.manifest.name} · v{c.manifest.version}（
                      {c.manifest.source === 'official' ? '官方' : '自建'} · {c.manifest.family}）
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label htmlFor="swap-reason-input" className="block font-medium text-zinc-800 mb-1">
                  {cartridge ? '换带理由（必填）*' : '插带说明（必填）*'}
                </label>
                <textarea
                  id="swap-reason-input"
                  rows={3}
                  value={swapReason}
                  onChange={(e) => {
                    setSwapReason(e.target.value);
                    setSwapError('');
                  }}
                  placeholder="说明为何插入或更换该卡带版本，例如：改用自建新版本以启用专属结构字段与节奏预算…"
                  className="w-full p-2.5 border border-zinc-200 rounded-md focus:outline-none focus:border-zinc-400"
                />
                {swapError && <div className="mt-1 text-red-600">{swapError}</div>}
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setSwapModalOpen(false)}
                  className="h-8 px-3 border border-zinc-200 rounded-md text-zinc-600 hover:bg-zinc-50"
                >
                  取消
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const target = publishedCartridges.find(
                      (c) => c.manifest.id === swapTargetId
                    );
                    if (!target) {
                      setSwapError('请选择一套已发布的卡带。');
                      return;
                    }
                    if (!swapReason.trim()) {
                      setSwapError('立项级插带/换带必须填写明确理由。');
                      return;
                    }
                    onInsertOrSwapCartridge(target, swapReason.trim());
                    setSwapModalOpen(false);
                  }}
                  className="h-8 px-3.5 bg-zinc-900 text-white font-medium rounded-md hover:bg-zinc-800"
                >
                  确认钉死版本并留痕
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
