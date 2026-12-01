import React, { useState } from 'react';
import {
  Plus,
  Trash2,
  CheckCircle2,
  AlertTriangle,
  XCircle,
  Film,
  LayoutGrid,
  Table as TableIcon,
  Sparkles,
  X,
} from 'lucide-react';
import type {
  AIShotStoryboardProposal,
  AxisSide,
  CameraMovement,
  DiscreteFovDeg,
  Episode,
  EyelineDirection,
  Project,
  Shot,
  ShotScale,
  ShotStatus,
  ShotTake,
  SkillCartridge,
} from '../types/studio';
import {
  DISCRETE_FOV_DEGREES,
  computeClipDeliveryGroups,
  formatPerformanceFromBeat,
  resolveShotFovDeg,
} from '../machine/compileEngine';
import { getStageDefinition } from '../machine/pipelineManifest';
import {
  reconcileEpisodeStructureDuration,
  resolveDefaultShotLedgerRefs,
} from '../machine/structureEngine';

interface StoryboardShotsWorkspaceProps {
  project: Project;
  episode: Episode;
  cartridge: SkillCartridge | null;
  selectedShotId: string;
  onSelectShot: (shotId: string) => void;
  onAddShot: (episodeId: string, shot: Shot) => void;
  onUpdateShot: (episodeId: string, shotId: string, patch: Partial<Shot>) => void;
  onDeleteShot: (episodeId: string, shotId: string) => void;
  onRegisterTake: (episodeId: string, take: ShotTake) => void;
  onReviewTake: (
    episodeId: string,
    takeId: string
  ) => { status: 'approved' | 'rejected'; reasons: string[]; escalateToHuman: boolean };
  onRunAIShots: (
    episodeId: string,
    sceneId: string,
    targetShotCount: number,
    directive?: string
  ) => Promise<AIShotStoryboardProposal | null>;
  isAIShotsRunning: boolean;
  aiShotsError: string | null;
  onApplyAIShots: (
    episodeId: string,
    sceneId: string,
    proposal: AIShotStoryboardProposal,
    selectedIndices: number[]
  ) => void;
  onGenerateShotMedia?: (shot: Shot, kind: 'image' | 'video') => void;
  generatingShotIds?: Set<string>;
}

const SCALES: ShotScale[] = ['EWS', 'WS', 'MS', 'MCU', 'CU', 'ECU'];
const MOVEMENTS: CameraMovement[] = [
  '固定机位',
  '缓慢推轨',
  '缓慢拉轨',
  '横摇',
  '纵摇',
  '手持跟拍',
  '侧移跟拍',
  '升降俯拍',
];
const AXIS_OPTIONS: AxisSide[] = [
  'A侧（标准轴线内）',
  'B侧（跨轴反转）',
  '中性轴线',
];
const EYELINE_OPTIONS: EyelineDirection[] = [
  '向画面右侧',
  '向画面左侧',
  '直视镜头',
  '向下凝视',
  '向上仰望',
];
const STATUS_OPTIONS: ShotStatus[] = ['规划中', '待审', '已定版'];

export function StoryboardShotsWorkspace({
  project,
  episode,
  cartridge,
  selectedShotId,
  onSelectShot,
  onAddShot,
  onUpdateShot,
  onDeleteShot,
  onRegisterTake,
  onReviewTake,
  onRunAIShots,
  isAIShotsRunning,
  aiShotsError,
  onApplyAIShots,
  onGenerateShotMedia,
  generatingShotIds,
}: StoryboardShotsWorkspaceProps) {
  const [viewMode, setViewMode] = useState<'board' | 'table'>('board');
  const [sceneFilter, setSceneFilter] = useState<string>('all');
  const [aiShotCount, setAiShotCount] = useState<number>(4);
  const [aiDirective, setAiDirective] = useState('');
  const [aiProposal, setAiProposal] = useState<AIShotStoryboardProposal | null>(null);
  const [selectedProposalIndices, setSelectedProposalIndices] = useState<number[]>([]);

  // New Take registration state
  const [takeAxis, setTakeAxis] = useState<AxisSide>('A侧（标准轴线内）');
  const [takeEyeline, setTakeEyeline] = useState<EyelineDirection>('向画面左侧');
  const [takePaletteOk, setTakePaletteOk] = useState(true);
  const [takeAssetOk, setTakeAssetOk] = useState(true);
  const [takeNote, setTakeNote] = useState('');
  const [reviewBanner, setReviewBanner] = useState<{
    status: 'approved' | 'rejected';
    text: string;
  } | null>(null);

  const aiTargetScene =
    sceneFilter !== 'all'
      ? episode.scenes.find((s) => s.id === sceneFilter) ?? episode.scenes[0]
      : episode.scenes[0];

  const handleRunAI = async () => {
    if (!aiTargetScene) return;
    const res = await onRunAIShots(episode.id, aiTargetScene.id, aiShotCount, aiDirective);
    if (res) {
      setAiProposal(res);
      setSelectedProposalIndices(res.shots.map((_, i) => i));
    }
  };

  const toggleProposalIndex = (idx: number) => {
    setSelectedProposalIndices((prev) =>
      prev.includes(idx) ? prev.filter((i) => i !== idx) : [...prev, idx].sort((a, b) => a - b)
    );
  };

  const sortedShots = [...episode.shots]
    .filter((s) => sceneFilter === 'all' || s.sceneId === sceneFilter)
    .sort((a, b) => a.order - b.order);

  const activeShot =
    episode.shots.find((s) => s.id === selectedShotId) ?? sortedShots[0] ?? episode.shots[0];

  const clipGroups = computeClipDeliveryGroups(
    episode.shots,
    cartridge?.budget.defaultClipMaxSec ?? 10
  );
  const shotClipMap = new Map<string, string>();
  for (const grp of clipGroups) {
    for (const id of grp.shotIds) shotClipMap.set(id, grp.groupId);
  }

  const shotSchemaFields = (cartridge?.schema.fields ?? []).filter((f) => f.level === 'shot');
  const maxDailiesRevisions = getStageDefinition('dailies_review').maxRevisions;
  const currentDailiesRevisions = episode.stageRevisions.dailies_review ?? 0;

  const handleCreateShot = () => {
    const targetSceneId =
      sceneFilter !== 'all' ? sceneFilter : episode.scenes[0]?.id ?? 'SC-01';
    const nextOrder = episode.shots.length + 1;
    const scNum = targetSceneId.replace(/\D/g, '') || '01';
    const scene = episode.scenes.find((s) => s.id === targetSceneId);
    const defaultBeat = {
      actionChain: '右手食指轻按台沿后握稳手中道具',
      eyeTask: '双眼平视画面左侧参照物 2 秒后垂眸回落',
      breath: '浅吸半拍后缓缓吐气，肩线沉稳下放',
      derivedFramingRationale: '表现半身调度与手部物件关系，匹配 47° 中景定机',
      baselineSourceRef: '待关联角色 P1 表演基线',
    };
    const created: Shot = {
      id: `sh-${Date.now().toString(36)}`,
      code: `S${scNum.padStart(2, '0')}-SH${String(nextOrder).padStart(2, '0')}`,
      sceneId: targetSceneId,
      order: nextOrder,
      title: `新镜头 ${nextOrder}`,
      narrativeGroupId: `NG-${targetSceneId}`,
      narrativePurpose: '推进本场核心动作与叙事信息',
      performanceBeat: defaultBeat,
      performance: formatPerformanceFromBeat(defaultBeat),
      action: '主体完成首轮手部与视线调度动作',
      emotion: '物理调度先定拍',
      shotScale: 'MS',
      fovDeg: 47,
      cameraPosition: '标准平视 A 侧机位',
      cameraAngle: '平视',
      cameraMovement: '固定机位',
      composition: '三分法稳定构图',
      subjectPlacement: '主体居中偏右',
      spatialRelation: scene?.spatialLayout || '遵循本场主轴线参照物',
      axisSide: 'A侧（标准轴线内）',
      eyelineDirection: '向画面左侧',
      lighting: scene?.lightingNote || project.routingSheet.lightingDirection,
      colorPalette: project.visualConstitution.colorScript,
      visualStyle: project.visualConstitution.visualGrammar,
      inPoint: '首帧起拍可见手部压台预备姿态',
      outPoint: '末帧动作落稳后视线定格可见姿态',
      durationSec: 4,
      editTransition: '自然动接动切入',
      continuityNotes: '保持已定版服装与道具状态连贯',
      linkedAssetIds: scene?.locationAssetId ? [scene.locationAssetId] : [],
      ...(episode.stateLedger?.length
        ? {
            stateLedgerRefs: resolveDefaultShotLedgerRefs(
              episode,
              targetSceneId,
              scene?.locationAssetId ? [scene.locationAssetId] : []
            ),
          }
        : {}),
      status: '规划中',
      blocking: { cameraX: 50, cameraY: 76, subjectX: 50, subjectY: 40, axisAngleDeg: 0 },
      promptVersions: [],
      activePromptVersion: 1,
    };
    onAddShot(episode.id, created);
    onSelectShot(created.id);
  };

  const activeTakes = activeShot
    ? episode.takes
        .filter((t) => t.shotId === activeShot.id)
        .sort((a, b) => b.takeNumber - a.takeNumber)
    : [];

  const handleRegisterTake = () => {
    if (!activeShot) return;
    const nextNum = (activeTakes[0]?.takeNumber ?? 0) + 1;
    const newTake: ShotTake = {
      id: `take-${activeShot.id}-${nextNum}-${Date.now().toString(36)}`,
      shotId: activeShot.id,
      takeNumber: nextNum,
      providerId: 'mock_cinema_gen_v1',
      mediaNote: takeNote.trim() || `Take #${nextNum} 回流样片`,
      axisObserved: takeAxis,
      eyelineObserved: takeEyeline,
      paletteAligned: takePaletteOk,
      assetConsistent: takeAssetOk,
      reviewStatus: 'pending',
      createdAt: new Date().toISOString(),
    };
    onRegisterTake(episode.id, newTake);
    setTakeNote('');
    setReviewBanner(null);
  };

  const handleRunTakeReview = (takeId: string) => {
    const res = onReviewTake(episode.id, takeId);
    if (res.status === 'approved') {
      setReviewBanner({
        status: 'approved',
        text: '审片通过：毛片轴线、视线、定版资产与视觉宪法全部对齐。',
      });
    } else {
      setReviewBanner({
        status: 'rejected',
        text: `审片打回重拍：${res.reasons.join('；')}${
          res.escalateToHuman ? ' 【已达 3 次上限，请人工介入调整分镜契约】' : ''
        }`,
      });
    }
  };

  const toggleAssetLink = (assetId: string) => {
    if (!activeShot) return;
    const exists = activeShot.linkedAssetIds.includes(assetId);
    const next = exists
      ? activeShot.linkedAssetIds.filter((id) => id !== assetId)
      : [...activeShot.linkedAssetIds, assetId];
    onUpdateShot(episode.id, activeShot.id, { linkedAssetIds: next });
  };

  return (
    <div className="space-y-5">
      {/* Toolbar */}
      <div className="bg-white border border-zinc-200 rounded-lg p-3.5 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="按场次筛选分镜"
            value={sceneFilter}
            onChange={(e) => setSceneFilter(e.target.value)}
            className="h-8 px-2.5 text-[12px] bg-zinc-50 border border-zinc-200 rounded-md"
          >
            <option value="all">
              {episode.id} 全部场次（{episode.shots.length} 镜）
            </option>
            {episode.scenes.map((sc) => (
              <option key={sc.id} value={sc.id}>
                {sc.id} · {sc.title}
              </option>
            ))}
          </select>

          <div className="inline-flex border border-zinc-200 rounded-md overflow-hidden">
            <button
              type="button"
              onClick={() => setViewMode('board')}
              className={`h-8 px-2.5 text-[12px] flex items-center gap-1 ${
                viewMode === 'board' ? 'bg-zinc-900 text-white' : 'bg-white text-zinc-600'
              }`}
            >
              <LayoutGrid className="w-3.5 h-3.5" />
              卡片板
            </button>
            <button
              type="button"
              onClick={() => setViewMode('table')}
              className={`h-8 px-2.5 text-[12px] flex items-center gap-1 ${
                viewMode === 'table' ? 'bg-zinc-900 text-white' : 'bg-white text-zinc-600'
              }`}
            >
              <TableIcon className="w-3.5 h-3.5" />
              制作表
            </button>
          </div>
        </div>

        <div className="flex items-center gap-3 text-[12px]">
          {(() => {
            const recon = reconcileEpisodeStructureDuration(project, episode, cartridge);
            const totalSec = recon.totalActualSec;
            const targetSec = recon.totalTargetSec;
            return (
              <span
                className={`font-mono tabular-nums ${
                  recon.hasLock && episode.shots.length > 0 && !recon.withinTolerance
                    ? 'text-red-700 font-semibold'
                    : recon.hasLock && episode.shots.length > 0
                    ? 'text-emerald-700'
                    : 'text-zinc-500'
                }`}
              >
                总时长 {totalSec}s / 目标 {targetSec}s
                {recon.hasLock && episode.shots.length > 0
                  ? ` (${recon.signedDeviationPct >= 0 ? '+' : ''}${recon.signedDeviationPct}%${
                      recon.withinTolerance ? ' · S3合规' : ' · 超±5%待修订'
                    })`
                  : ''}
                {' · '}
                {clipGroups.length} 个 CLIP 交付组
              </span>
            );
          })()}
          <button
            type="button"
            onClick={handleCreateShot}
            className="inline-flex items-center gap-1 h-8 px-3 text-[12px] font-medium bg-zinc-900 text-white rounded-md hover:bg-zinc-800"
          >
            <Plus className="w-3.5 h-3.5" />
            新增镜头
          </button>
        </div>

        {/* AI Scene-to-Shot Generation Row */}
        <div className="w-full pt-3 mt-1 border-t border-zinc-100 flex flex-col lg:flex-row lg:items-center gap-2.5">
          <div className="flex flex-wrap items-center gap-2 text-[12px] text-zinc-600 shrink-0">
            <span className="font-medium text-zinc-800">AI 按场批量拆镜</span>
            <span className="font-mono text-[11px] text-zinc-500">
              目标：{aiTargetScene ? `${aiTargetScene.id} · ${aiTargetScene.title}` : '暂无物理场次'}
            </span>
            <select
              aria-label="目标生成镜数"
              value={aiShotCount}
              onChange={(e) => setAiShotCount(Number(e.target.value))}
              className="h-8 px-2 text-[12px] bg-zinc-50 border border-zinc-200 rounded-md"
            >
              <option value={3}>生成 3 镜</option>
              <option value={4}>生成 4 镜</option>
              <option value={5}>生成 5 镜</option>
              <option value={6}>生成 6 镜</option>
            </select>
          </div>
          <div className="flex-1 flex flex-col sm:flex-row gap-2">
            <input
              type="text"
              value={aiDirective}
              onChange={(e) => setAiDirective(e.target.value)}
              placeholder="可选拆镜调度指令（例如：全程锁定 A 侧、末镜切道具特写并衔接下场）"
              className="flex-1 h-8 px-2.5 text-[12px] border border-zinc-200 rounded-md bg-zinc-50/50 focus:bg-white"
            />
            <button
              type="button"
              disabled={isAIShotsRunning || !aiTargetScene}
              onClick={handleRunAI}
              className="inline-flex items-center justify-center gap-1.5 h-8 px-3 text-[12px] font-medium bg-[#C2410C] text-white rounded-md hover:bg-[#9A3412] disabled:opacity-40 shrink-0"
            >
              <Sparkles className="w-3.5 h-3.5" />
              {isAIShotsRunning ? 'AI 生成分镜中…' : 'AI 按场生成分镜表'}
            </button>
          </div>
        </div>

        {aiShotsError && (
          <div className="w-full p-2.5 rounded-md border border-red-200 bg-red-50 text-[12px] text-red-800 flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-red-600" />
            <span>{aiShotsError}</span>
          </div>
        )}
      </div>

      {/* AI Shot Storyboard Proposal Confirmation Panel */}
      {aiProposal && aiProposal.episodeId === episode.id && (
        <section className="bg-white border border-zinc-300 rounded-lg p-4 space-y-3">
          <div className="flex items-start justify-between gap-3">
            <div>
              <div className="text-[13px] font-semibold text-zinc-900">
                AI 分镜表提案 · {aiProposal.sceneId}（共 {aiProposal.shots.length} 镜 · 待人工确认写入）
              </div>
              <div className="text-[11px] text-zinc-500 mt-0.5 flex flex-wrap items-center gap-2">
                <span>模型：{aiProposal.model} · {aiProposal.summary}</span>
                <span className="px-1.5 py-0.5 rounded bg-zinc-100 text-zinc-700 font-medium">
                  {aiProposal.groundingMode === 'multimodal'
                    ? 'A3 视觉原图直喂 + A2 事实表'
                    : aiProposal.groundingMode === 'fact_sheet_fallback'
                    ? 'A3 回退至 A2 事实表主路线'
                    : 'A2 视觉事实表主路线'}
                </span>
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() =>
                  setSelectedProposalIndices(
                    selectedProposalIndices.length === aiProposal.shots.length
                      ? []
                      : aiProposal.shots.map((_, i) => i)
                  )
                }
                className="text-[11px] text-zinc-600 hover:text-zinc-900"
              >
                {selectedProposalIndices.length === aiProposal.shots.length ? '全不选' : '全选'}
              </button>
              <button
                type="button"
                onClick={() => setAiProposal(null)}
                aria-label="关闭分镜提案"
                className="p-1 text-zinc-400 hover:text-zinc-700 rounded"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          <div className="overflow-x-auto border border-zinc-200 rounded-md">
            <table className="w-full text-left text-[12px]">
              <thead className="bg-zinc-50 border-b border-zinc-200 text-[11px] text-zinc-500">
                <tr>
                  <th className="py-2 px-2.5 w-10">选用</th>
                  <th className="py-2 px-2.5">标题与核心动作</th>
                  <th className="py-2 px-2.5 w-36">景别 / 运镜 / 时长</th>
                  <th className="py-2 px-2.5 w-40">180° 轴线 / 视线</th>
                  <th className="py-2 px-2.5 w-44">出入点与衔接</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-100">
                {aiProposal.shots.map((sh, idx) => {
                  const checked = selectedProposalIndices.includes(idx);
                  return (
                    <tr key={idx} className={checked ? 'bg-white' : 'bg-zinc-50/50 opacity-60'}>
                      <td className="py-2 px-2.5 align-top">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleProposalIndex(idx)}
                        />
                      </td>
                      <td className="py-2 px-2.5 align-top">
                        <div className="font-medium text-zinc-900">
                          #{idx + 1} · {sh.title}
                        </div>
                        <div className="text-[11px] text-zinc-600 mt-0.5">{sh.action}</div>
                        <div className="text-[11px] text-zinc-400 mt-0.5">
                          叙事目的：{sh.narrativePurpose}
                        </div>
                      </td>
                      <td className="py-2 px-2.5 align-top font-mono text-[11px] text-zinc-700">
                        <div>
                          {sh.shotScale} · {sh.durationSec}s
                        </div>
                        <div className="font-sans text-zinc-500 mt-0.5">{sh.cameraMovement}</div>
                      </td>
                      <td className="py-2 px-2.5 align-top text-[11px]">
                        <div
                          className={
                            sh.axisSide.includes('B侧')
                              ? 'text-[#C2410C] font-medium'
                              : 'text-zinc-700'
                          }
                        >
                          {sh.axisSide}
                        </div>
                        <div className="text-zinc-500 mt-0.5">{sh.eyelineDirection}</div>
                      </td>
                      <td className="py-2 px-2.5 align-top text-[11px] text-zinc-600">
                        <div>入：{sh.inPoint}</div>
                        <div>出：{sh.outPoint}</div>
                        <div className="text-zinc-400">{sh.editTransition}</div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <span className="text-[11px] text-zinc-500">
              已勾选 {selectedProposalIndices.length} / {aiProposal.shots.length}{' '}
              镜；确认写入后将立即为每镜生成初始确定性提示词版本（可在「打板成词与交付」查看）。
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setAiProposal(null)}
                className="h-8 px-3 text-[12px] rounded-md border border-zinc-200 bg-white text-zinc-700 hover:bg-zinc-50"
              >
                暂不写入
              </button>
              <button
                type="button"
                disabled={selectedProposalIndices.length === 0}
                onClick={() => {
                  onApplyAIShots(
                    episode.id,
                    aiProposal.sceneId,
                    aiProposal,
                    selectedProposalIndices
                  );
                  setAiProposal(null);
                }}
                className="h-8 px-3.5 text-[12px] font-medium rounded-md bg-zinc-900 text-white hover:bg-zinc-800 disabled:opacity-40"
              >
                人工确认写入所选镜头（并自动编译提示词）
              </button>
            </div>
          </div>
        </section>
      )}

      {/* Main Split: Left Storyboard List/Table + Right Inspector & Dailies Review */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
        {/* Left List */}
        <div className="xl:col-span-5 space-y-3">
          {viewMode === 'board' ? (
            <div className="space-y-2.5 max-h-[75vh] overflow-y-auto pr-1">
              {sortedShots.map((shot) => {
                const selected = activeShot?.id === shot.id;
                const latestTake = episode.takes
                  .filter((t) => t.shotId === shot.id)
                  .sort((a, b) => b.takeNumber - a.takeNumber)[0];
                return (
                  <button
                    key={shot.id}
                    type="button"
                    onClick={() => {
                      onSelectShot(shot.id);
                      setReviewBanner(null);
                    }}
                    className={`w-full text-left bg-white border rounded-lg p-3.5 transition-colors ${
                      selected
                        ? 'border-zinc-900 ring-1 ring-zinc-900/10'
                        : 'border-zinc-200 hover:border-zinc-300'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 text-[11px] font-mono">
                      <span className="font-semibold text-zinc-900">
                        {shot.code} · {shot.shotScale} · {shot.durationSec}s
                      </span>
                      <span className="text-zinc-500">
                        {shot.narrativeGroupId} / {shotClipMap.get(shot.id) ?? 'CLIP'}
                      </span>
                    </div>
                    <div className="text-[13px] font-medium text-zinc-900 mt-1">{shot.title}</div>
                    <p className="text-[12px] text-zinc-600 line-clamp-2 mt-1">{shot.action}</p>
                    <div className="mt-2 pt-2 border-t border-zinc-100 flex items-center justify-between text-[11px]">
                      <span
                        className={
                          shot.axisSide.includes('B侧')
                            ? 'text-[#C2410C] font-medium'
                            : 'text-zinc-500'
                        }
                      >
                        {shot.axisSide} · {shot.cameraMovement}
                      </span>
                      <span
                        className={
                          !latestTake
                            ? 'text-zinc-400'
                            : latestTake.reviewStatus === 'approved'
                            ? 'text-emerald-700 font-medium'
                            : latestTake.reviewStatus === 'rejected'
                            ? 'text-red-700 font-medium'
                            : 'text-amber-700 font-medium'
                        }
                      >
                        {!latestTake
                          ? '未审片'
                          : latestTake.reviewStatus === 'approved'
                          ? `审片通过 #${latestTake.takeNumber}`
                          : latestTake.reviewStatus === 'rejected'
                          ? `打回重拍 #${latestTake.takeNumber}`
                          : `待审毛片 #${latestTake.takeNumber}`}
                      </span>
                    </div>
                    {shot.staleReason && (
                      <div className="mt-1.5 text-[11px] text-amber-800 bg-amber-50 px-2 py-1 rounded">
                        ⚠ {shot.staleReason}
                      </div>
                    )}
                  </button>
                );
              })}
            </div>
          ) : (
            <div className="bg-white border border-zinc-200 rounded-lg overflow-x-auto">
              <table className="w-full text-left text-[12px]">
                <thead className="bg-zinc-50 border-b border-zinc-200 text-[11px] text-zinc-500">
                  <tr>
                    <th className="py-2.5 px-3 font-medium">编号</th>
                    <th className="py-2.5 px-3 font-medium">景别/时长</th>
                    <th className="py-2.5 px-3 font-medium">轴线</th>
                    <th className="py-2.5 px-3 font-medium">CLIP</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-100">
                  {sortedShots.map((shot) => (
                    <tr
                      key={shot.id}
                      onClick={() => onSelectShot(shot.id)}
                      className={`cursor-pointer ${
                        activeShot?.id === shot.id ? 'bg-zinc-100' : 'hover:bg-zinc-50'
                      }`}
                    >
                      <td className="py-2.5 px-3 font-mono font-medium text-zinc-900">
                        {shot.code}
                      </td>
                      <td className="py-2.5 px-3 font-mono text-zinc-600">
                        {shot.shotScale} · {shot.durationSec}s
                      </td>
                      <td className="py-2.5 px-3 text-zinc-600">{shot.axisSide.slice(0, 2)}</td>
                      <td className="py-2.5 px-3 font-mono text-zinc-500">
                        {shotClipMap.get(shot.id)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* Right Detailed Shot Contract + 180° Overhead + Dailies Review */}
        <div className="xl:col-span-7 bg-white border border-zinc-200 rounded-lg p-5">
          {!activeShot ? (
            <div className="py-12 text-center text-[13px] text-zinc-500">
              当前集暂无镜头，请点击右上角新增镜头。
            </div>
          ) : (
            <div className="space-y-5">
              {/* Header */}
              <div className="flex items-start justify-between gap-3 pb-3 border-b border-zinc-200">
                <div>
                  <div className="text-[11px] font-mono text-zinc-500">
                    {episode.id} · {activeShot.sceneId} · {activeShot.code} · 交付组{' '}
                    {shotClipMap.get(activeShot.id)}
                  </div>
                  <h2 className="text-[16px] font-semibold text-zinc-900 mt-0.5">
                    {activeShot.title}
                  </h2>
                </div>
                <div className="flex items-center gap-1.5">
                  {onGenerateShotMedia && (
                    <>
                      <button
                        type="button"
                        disabled={generatingShotIds?.has(activeShot.id)}
                        onClick={() => onGenerateShotMedia(activeShot, 'image')}
                        className="inline-flex items-center gap-1 h-8 px-2.5 rounded-md border border-zinc-200 bg-white text-zinc-700 text-[11px] font-medium hover:bg-zinc-50 disabled:opacity-50"
                      >
                        <Sparkles className="w-3 h-3 text-[#C2410C]" />
                        {generatingShotIds?.has(activeShot.id) ? '生成中…' : '生成首帧'}
                      </button>
                      <button
                        type="button"
                        disabled={generatingShotIds?.has(activeShot.id)}
                        onClick={() => onGenerateShotMedia(activeShot, 'video')}
                        className="inline-flex items-center gap-1 h-8 px-2.5 rounded-md bg-zinc-900 text-white text-[11px] font-medium hover:bg-zinc-800 disabled:opacity-50"
                      >
                        <Film className="w-3 h-3" />
                        生成视频
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    onClick={() => onDeleteShot(episode.id, activeShot.id)}
                    aria-label="删除镜头"
                    className="p-2 text-zinc-400 hover:text-red-600 rounded-md"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>

              {/* P2 Performance-First Beat Section (before framing/scale/movement) */}
              <div className="border border-zinc-200 rounded-md p-3.5 bg-zinc-50/70 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[12px] font-semibold text-zinc-900">
                    P2 表演节拍先行（动作链 + 眼任务 + 呼吸 → 再推导景别与运镜）
                  </span>
                  <span className="text-[11px] font-mono text-zinc-500">
                    禁止纯形容词 · 溯源 P1 基线
                  </span>
                </div>
                {(() => {
                  const beat = activeShot.performanceBeat ?? {
                    actionChain: '',
                    eyeTask: '',
                    breath: '',
                    derivedFramingRationale: '',
                    baselineSourceRef: '',
                  };
                  const updateBeat = (patch: Partial<typeof beat>) => {
                    const nextBeat = { ...beat, ...patch };
                    onUpdateShot(episode.id, activeShot.id, {
                      performanceBeat: nextBeat,
                      performance: formatPerformanceFromBeat(nextBeat),
                    });
                  };
                  return (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <div>
                        <label className="block text-[11px] font-medium text-zinc-600 mb-1">
                          身体/肌肉动作链（Action Chain）
                        </label>
                        <input
                          type="text"
                          value={beat.actionChain}
                          onChange={(e) => updateBeat({ actionChain: e.target.value })}
                          placeholder="例如：右手食指扣紧话筒底座，肩线沉稳"
                          className="w-full h-8 px-2.5 text-[12px] bg-white border border-zinc-200 rounded-md"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-medium text-zinc-600 mb-1">
                          眼任务与视线落点（Eye Task）
                        </label>
                        <input
                          type="text"
                          value={beat.eyeTask}
                          onChange={(e) => updateBeat({ eyeTask: e.target.value })}
                          placeholder="例如：双眼盯向雨窗 2 秒后垂眸回落电平表"
                          className="w-full h-8 px-2.5 text-[12px] bg-white border border-zinc-200 rounded-md"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-medium text-zinc-600 mb-1">
                          呼吸节律（Breath）
                        </label>
                        <input
                          type="text"
                          value={beat.breath}
                          onChange={(e) => updateBeat({ breath: e.target.value })}
                          placeholder="例如：鼻腔浅吸半拍，屏息 1 秒后缓慢吐气"
                          className="w-full h-8 px-2.5 text-[12px] bg-white border border-zinc-200 rounded-md"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-medium text-zinc-600 mb-1">
                          P1 表演基线溯源与景别推导依据
                        </label>
                        <input
                          type="text"
                          value={beat.baselineSourceRef || beat.derivedFramingRationale || ''}
                          onChange={(e) =>
                            updateBeat({
                              baselineSourceRef: e.target.value,
                              derivedFramingRationale: e.target.value,
                            })
                          }
                          placeholder="引用 P1 角色基线及为何推导当前景别/FOV"
                          className="w-full h-8 px-2.5 text-[12px] bg-white border border-zinc-200 rounded-md"
                        />
                      </div>
                    </div>
                  );
                })()}
              </div>

              {/* 2-Column Clean Spec Grid (Framing derived from beat) */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-medium text-zinc-600 mb-1">镜头标题</label>
                  <input
                    type="text"
                    value={activeShot.title}
                    onChange={(e) =>
                      onUpdateShot(episode.id, activeShot.id, { title: e.target.value })
                    }
                    className="w-full h-9 px-3 text-[12px] border border-zinc-200 rounded-md"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-zinc-600 mb-1">
                    叙事分组（Narrative Group）
                  </label>
                  <input
                    type="text"
                    value={activeShot.narrativeGroupId}
                    onChange={(e) =>
                      onUpdateShot(episode.id, activeShot.id, { narrativeGroupId: e.target.value })
                    }
                    className="w-full h-9 px-3 text-[12px] font-mono border border-zinc-200 rounded-md"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-zinc-600 mb-1">
                    景别与离散 FOV（由表演节拍推导）
                  </label>
                  <div className="grid grid-cols-2 gap-2">
                    <select
                      value={activeShot.shotScale}
                      onChange={(e) => {
                        const nextScale = e.target.value as ShotScale;
                        onUpdateShot(episode.id, activeShot.id, {
                          shotScale: nextScale,
                          fovDeg: resolveShotFovDeg({ shotScale: nextScale }),
                        });
                      }}
                      className="w-full h-9 px-2.5 text-[12px] bg-white border border-zinc-200 rounded-md"
                    >
                      {SCALES.map((sc) => (
                        <option key={sc} value={sc}>
                          {sc}
                        </option>
                      ))}
                    </select>
                    <select
                      value={resolveShotFovDeg(activeShot)}
                      onChange={(e) =>
                        onUpdateShot(episode.id, activeShot.id, {
                          fovDeg: Number(e.target.value) as DiscreteFovDeg,
                        })
                      }
                      className="w-full h-9 px-2.5 text-[12px] font-mono bg-white border border-zinc-200 rounded-md"
                    >
                      {DISCRETE_FOV_DEGREES.map((deg) => (
                        <option key={deg} value={deg}>
                          {deg}° FOV
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-zinc-600 mb-1">
                    单镜单运镜（D4 禁止复合运镜）
                  </label>
                  <select
                    value={activeShot.cameraMovement}
                    onChange={(e) =>
                      onUpdateShot(episode.id, activeShot.id, {
                        cameraMovement: e.target.value as CameraMovement,
                      })
                    }
                    className="w-full h-9 px-2.5 text-[12px] bg-white border border-zinc-200 rounded-md"
                  >
                    {MOVEMENTS.map((mv) => (
                      <option key={mv} value={mv}>
                        {mv}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-zinc-600 mb-1">
                    180° 轴线侧别
                  </label>
                  <select
                    value={activeShot.axisSide}
                    onChange={(e) =>
                      onUpdateShot(episode.id, activeShot.id, {
                        axisSide: e.target.value as AxisSide,
                      })
                    }
                    className="w-full h-9 px-2.5 text-[12px] bg-white border border-zinc-200 rounded-md"
                  >
                    {AXIS_OPTIONS.map((ax) => (
                      <option key={ax} value={ax}>
                        {ax}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-zinc-600 mb-1">视线方向</label>
                  <select
                    value={activeShot.eyelineDirection}
                    onChange={(e) =>
                      onUpdateShot(episode.id, activeShot.id, {
                        eyelineDirection: e.target.value as EyelineDirection,
                      })
                    }
                    className="w-full h-9 px-2.5 text-[12px] bg-white border border-zinc-200 rounded-md"
                  >
                    {EYELINE_OPTIONS.map((ey) => (
                      <option key={ey} value={ey}>
                        {ey}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-zinc-600 mb-1">
                    单镜时长（秒）
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={30}
                    value={activeShot.durationSec}
                    onChange={(e) =>
                      onUpdateShot(episode.id, activeShot.id, {
                        durationSec: Math.max(1, Number(e.target.value) || 1),
                      })
                    }
                    className="w-full h-9 px-3 text-[12px] font-mono border border-zinc-200 rounded-md"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-zinc-600 mb-1">镜头状态</label>
                  <select
                    value={activeShot.status}
                    onChange={(e) =>
                      onUpdateShot(episode.id, activeShot.id, {
                        status: e.target.value as ShotStatus,
                      })
                    }
                    className="w-full h-9 px-2.5 text-[12px] bg-white border border-zinc-200 rounded-md"
                  >
                    {STATUS_OPTIONS.map((st) => (
                      <option key={st} value={st}>
                        {st}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Action, Lighting, Continuity */}
              <div className="space-y-3">
                <div>
                  <label className="block text-[11px] font-medium text-zinc-600 mb-1">
                    核心动作与画面描述
                  </label>
                  <textarea
                    rows={2}
                    value={activeShot.action}
                    onChange={(e) =>
                      onUpdateShot(episode.id, activeShot.id, { action: e.target.value })
                    }
                    className="w-full p-2.5 text-[12px] border border-zinc-200 rounded-md"
                  />
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[11px] font-medium text-zinc-600 mb-1">
                      光影与色温执行
                    </label>
                    <input
                      type="text"
                      value={activeShot.lighting}
                      onChange={(e) =>
                        onUpdateShot(episode.id, activeShot.id, { lighting: e.target.value })
                      }
                      className="w-full h-8 px-2.5 text-[12px] border border-zinc-200 rounded-md"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-zinc-600 mb-1">
                      剪辑衔接（L-Cut / 动接动）
                    </label>
                    <input
                      type="text"
                      value={activeShot.editTransition}
                      onChange={(e) =>
                        onUpdateShot(episode.id, activeShot.id, { editTransition: e.target.value })
                      }
                      className="w-full h-8 px-2.5 text-[12px] border border-zinc-200 rounded-md"
                    />
                  </div>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[11px] font-medium text-zinc-600 mb-1">
                      对白 / 口型（选填）
                    </label>
                    <input
                      type="text"
                      placeholder="例如：林深低声说“这卷带子不是今天的”"
                      value={activeShot.dialogue ?? ''}
                      onChange={(e) =>
                        onUpdateShot(episode.id, activeShot.id, { dialogue: e.target.value })
                      }
                      className="w-full h-8 px-2.5 text-[12px] border border-zinc-200 rounded-md"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-zinc-600 mb-1">
                      声音 / 音效设计（选填）
                    </label>
                    <input
                      type="text"
                      placeholder="例如：雨滴敲打玻璃 + 磁带咔哒卡扣声"
                      value={activeShot.audioNotes ?? ''}
                      onChange={(e) =>
                        onUpdateShot(episode.id, activeShot.id, { audioNotes: e.target.value })
                      }
                      className="w-full h-8 px-2.5 text-[12px] border border-zinc-200 rounded-md"
                    />
                  </div>
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-zinc-600 mb-1">
                    连续性锚点备注
                  </label>
                  <input
                    type="text"
                    value={activeShot.continuityNotes}
                    onChange={(e) =>
                      onUpdateShot(episode.id, activeShot.id, { continuityNotes: e.target.value })
                    }
                    className="w-full h-8 px-2.5 text-[12px] border border-zinc-200 rounded-md"
                  />
                </div>

                {shotSchemaFields.map((f) => (
                  <div key={f.key}>
                    <label className="block text-[11px] font-medium text-zinc-600 mb-1">
                      {f.label}（卡带镜级字段）
                    </label>
                    <input
                      type="text"
                      value={activeShot.typeExtensions?.[f.key] ?? ''}
                      onChange={(e) =>
                        onUpdateShot(episode.id, activeShot.id, {
                          typeExtensions: {
                            ...(activeShot.typeExtensions ?? {}),
                            [f.key]: e.target.value,
                          },
                        })
                      }
                      placeholder={f.placeholder}
                      className="w-full h-8 px-2.5 text-[12px] border border-zinc-200 rounded-md"
                    />
                  </div>
                ))}
              </div>

              {/* Overhead 180° Axis SVG + Linked Assets */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-3 border-t border-zinc-200">
                <div className="border border-zinc-200 rounded-md p-3 bg-zinc-50/70">
                  <div className="flex items-center justify-between text-[11px] mb-2">
                    <span className="font-semibold text-zinc-800">180° 轴线俯视调度示意</span>
                    <span
                      className={
                        activeShot.axisSide.includes('B侧')
                          ? 'text-[#C2410C] font-medium'
                          : 'text-emerald-700 font-medium'
                      }
                    >
                      {activeShot.axisSide}
                    </span>
                  </div>
                  <svg
                    viewBox="0 0 220 110"
                    className="w-full h-28 bg-white border border-zinc-200 rounded"
                  >
                    {/* 180° Axis Line */}
                    <line
                      x1="15"
                      y1="52"
                      x2="205"
                      y2="52"
                      stroke="#D4D4D8"
                      strokeWidth="1.5"
                      strokeDasharray="4 4"
                    />
                    <text x="18" y="47" fontSize="8" fill="#71717A">
                      B侧（跨轴区）
                    </text>
                    <text x="18" y="64" fontSize="8" fill="#71717A">
                      A侧（标准机位区）
                    </text>
                    {/* Subject */}
                    <circle
                      cx={activeShot.blocking.subjectX * 2}
                      cy={Math.min(90, Math.max(20, activeShot.blocking.subjectY))}
                      r="7"
                      fill="#18181B"
                    />
                    <text
                      x={activeShot.blocking.subjectX * 2 + 10}
                      y={Math.min(90, Math.max(20, activeShot.blocking.subjectY)) + 3}
                      fontSize="9"
                      fill="#18181B"
                    >
                      主体
                    </text>
                    {/* Camera */}
                    <rect
                      x={activeShot.blocking.cameraX * 2 - 7}
                      y={activeShot.axisSide.includes('B侧') ? 18 : 78}
                      width="14"
                      height="10"
                      rx="2"
                      fill={activeShot.axisSide.includes('B侧') ? '#C2410C' : '#059669'}
                    />
                    <text
                      x={activeShot.blocking.cameraX * 2 + 10}
                      y={activeShot.axisSide.includes('B侧') ? 26 : 86}
                      fontSize="9"
                      fill={activeShot.axisSide.includes('B侧') ? '#C2410C' : '#059669'}
                    >
                      机位 ({activeShot.shotScale})
                    </text>
                  </svg>
                </div>

                <div className="border border-zinc-200 rounded-md p-3 space-y-2">
                  <div className="text-[11px] font-semibold text-zinc-800">
                    绑定视觉资产与合法状态变体（A2 事实表 + A4 状态表）
                  </div>
                  <div className="space-y-1.5 max-h-44 overflow-y-auto">
                    {project.assets.map((asset) => {
                      const isLinked = activeShot.linkedAssetIds.includes(asset.id);
                      const currentState =
                        activeShot.assetStates?.[asset.id] ?? activeShot.assetStates?.[asset.name] ?? '';
                      const registeredVariants = asset.stateVariants ?? [];
                      const isUnregisteredState =
                        Boolean(currentState) &&
                        !registeredVariants.some((sv) => sv.stateName.trim() === currentState.trim());
                      return (
                        <div key={asset.id} className="space-y-1">
                          <label className="flex items-center justify-between text-[12px] text-zinc-700 cursor-pointer">
                            <span className="flex items-center gap-2 truncate">
                              <input
                                type="checkbox"
                                checked={isLinked}
                                onChange={() => toggleAssetLink(asset.id)}
                              />
                              <span className="font-mono text-[11px] text-zinc-500">{asset.code}</span>
                              <span className="truncate">{asset.name}</span>
                            </span>
                            <span className="text-[10px] text-zinc-400 shrink-0">
                              {asset.visualFacts ? '已建事实表 · ' : ''}{asset.status}
                            </span>
                          </label>
                          {isLinked && (registeredVariants.length > 0 || currentState) && (
                            <div className="pl-5 flex items-center gap-1.5">
                              <span className="text-[10px] text-zinc-500 shrink-0">本镜状态:</span>
                              <select
                                aria-label={`${asset.name}状态`}
                                value={currentState}
                                onChange={(e) => {
                                  const nextVal = e.target.value;
                                  const nextStates = { ...(activeShot.assetStates ?? {}) };
                                  delete nextStates[asset.name];
                                  if (!nextVal) {
                                    delete nextStates[asset.id];
                                  } else {
                                    nextStates[asset.id] = nextVal;
                                  }
                                  onUpdateShot(episode.id, activeShot.id, {
                                    assetStates: Object.keys(nextStates).length > 0 ? nextStates : undefined,
                                  });
                                }}
                                className={`flex-1 h-7 px-2 text-[11px] border rounded bg-white ${
                                  isUnregisteredState
                                    ? 'border-red-300 text-red-700'
                                    : 'border-zinc-200 text-zinc-700'
                                }`}
                              >
                                <option value="">默认基线常态</option>
                                {registeredVariants.map((sv) => (
                                  <option key={sv.id} value={sv.stateName}>
                                    {sv.stateName}（{sv.visualFacts.slice(0, 22)}）
                                  </option>
                                ))}
                                {isUnregisteredState && (
                                  <option value={currentState}>
                                    [表外非法] {currentState}
                                  </option>
                                )}
                              </select>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>

                {(episode.stateLedger?.length ?? 0) > 0 && (
                  <div className="border border-zinc-200 rounded-md p-3 space-y-1.5">
                    <div className="text-[11px] font-semibold text-zinc-800">
                      S2 逐镜引用状态线台账（{(activeShot.stateLedgerRefs ?? []).length} 条已挂）
                    </div>
                    <div className="space-y-1 max-h-32 overflow-y-auto">
                      {(episode.stateLedger ?? []).map((entry) => {
                        const checked = (activeShot.stateLedgerRefs ?? []).includes(entry.id);
                        return (
                          <label
                            key={entry.id}
                            className="flex items-center justify-between gap-2 text-[11px] text-zinc-700 cursor-pointer"
                          >
                            <span className="flex items-center gap-1.5 truncate">
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={() => {
                                  const curr = activeShot.stateLedgerRefs ?? [];
                                  const next = checked
                                    ? curr.filter((id) => id !== entry.id)
                                    : [...curr, entry.id];
                                  onUpdateShot(episode.id, activeShot.id, {
                                    stateLedgerRefs: next.length > 0 ? next : undefined,
                                  });
                                }}
                              />
                              <span className="font-mono text-zinc-500">{entry.id}</span>
                              <span className="truncate">{entry.subjectLabel}</span>
                            </span>
                            <span className="text-[10px] text-zinc-400 shrink-0">
                              {entry.currentState}
                            </span>
                          </label>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>

              {/* Dailies / Take Review Panel (PRD v1.1 Section 3.6 & 5.2) */}
              <div className="pt-4 border-t border-zinc-200 space-y-3">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <Film className="w-4 h-4 text-zinc-700" />
                    <h3 className="text-[13px] font-semibold text-zinc-900">
                      毛片回传与审片通道（Dailies Review）
                    </h3>
                  </div>
                  <span className="text-[11px] font-mono text-zinc-500">
                    本集审片返工计数：{currentDailiesRevisions} / {maxDailiesRevisions}
                  </span>
                </div>

                {reviewBanner && (
                  <div
                    className={`p-3 rounded-md border text-[12px] flex items-start gap-2 ${
                      reviewBanner.status === 'approved'
                        ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                        : 'bg-red-50 border-red-200 text-red-900'
                    }`}
                  >
                    {reviewBanner.status === 'approved' ? (
                      <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                    ) : (
                      <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                    )}
                    <span>{reviewBanner.text}</span>
                  </div>
                )}

                {activeTakes.length === 0 ? (
                  <div className="border border-dashed border-zinc-200 rounded-md p-3.5 text-[12px] text-zinc-500">
                    状态：<span className="font-medium text-zinc-800">未审片（无回流毛片）</span>
                    —— 导出物将如实标明未审片，绝不默认通过。可在下方登记外部生成回流的毛片 Take。
                  </div>
                ) : (
                  <div className="space-y-2">
                    {activeTakes.map((tk) => (
                      <div
                        key={tk.id}
                        className="border border-zinc-200 rounded-md p-3 text-[12px] space-y-1.5"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold text-zinc-900">
                            Take #{tk.takeNumber} · 实测 {tk.axisObserved} · {tk.eyelineObserved}
                          </span>
                          <span
                            className={`text-[11px] font-medium ${
                              tk.reviewStatus === 'approved'
                                ? 'text-emerald-700'
                                : tk.reviewStatus === 'rejected'
                                ? 'text-red-700'
                                : 'text-amber-700'
                            }`}
                          >
                            {tk.reviewStatus === 'approved'
                              ? '审片通过'
                              : tk.reviewStatus === 'rejected'
                              ? '已打回重拍'
                              : '待执行审片'}
                          </span>
                        </div>
                        <div className="text-zinc-600">
                          {tk.mediaNote}（资产一致：{tk.assetConsistent ? '是' : '否'} · 色板一致：
                          {tk.paletteAligned ? '是' : '否'}）
                        </div>
                        {tk.rejectionReason && (
                          <div className="text-[11px] text-red-700 flex items-start gap-1">
                            <XCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                            <span>打回原因：{tk.rejectionReason}</span>
                          </div>
                        )}
                        {tk.reviewStatus === 'pending' && (
                          <div className="pt-1 flex justify-end">
                            <button
                              type="button"
                              onClick={() => handleRunTakeReview(tk.id)}
                              className="h-7 px-3 text-[11px] font-medium bg-zinc-900 text-white rounded hover:bg-zinc-800"
                            >
                              执行审片校验（对照分镜契约）
                            </button>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}

                {/* Register new returned Take */}
                <div className="border border-zinc-200 rounded-md p-3 bg-zinc-50/60 space-y-2.5 text-[12px]">
                  <div className="font-medium text-zinc-800">登记新回流毛片 Take</div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <select
                      aria-label="毛片实测轴线"
                      value={takeAxis}
                      onChange={(e) => setTakeAxis(e.target.value as AxisSide)}
                      className="h-8 px-2 bg-white border border-zinc-200 rounded"
                    >
                      {AXIS_OPTIONS.map((ax) => (
                        <option key={ax} value={ax}>
                          实测轴线：{ax}
                        </option>
                      ))}
                    </select>
                    <select
                      aria-label="毛片实测视线"
                      value={takeEyeline}
                      onChange={(e) => setTakeEyeline(e.target.value as EyelineDirection)}
                      className="h-8 px-2 bg-white border border-zinc-200 rounded"
                    >
                      {EYELINE_OPTIONS.map((ey) => (
                        <option key={ey} value={ey}>
                          实测视线：{ey}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="flex flex-wrap items-center gap-4 text-[11px] text-zinc-700">
                    <label className="flex items-center gap-1.5 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={takeAssetOk}
                        onChange={(e) => setTakeAssetOk(e.target.checked)}
                      />
                      服装与道具资产一致
                    </label>
                    <label className="flex items-center gap-1.5 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={takePaletteOk}
                        onChange={(e) => setTakePaletteOk(e.target.checked)}
                      />
                      色板与光比符合视觉宪法
                    </label>
                  </div>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={takeNote}
                      onChange={(e) => setTakeNote(e.target.value)}
                      placeholder="毛片观察备注（例如：人物转身连贯，雨滴反光自然）"
                      className="flex-1 h-8 px-2.5 bg-white border border-zinc-200 rounded"
                    />
                    <button
                      type="button"
                      onClick={handleRegisterTake}
                      className="h-8 px-3 font-medium border border-zinc-300 bg-white text-zinc-900 rounded hover:bg-zinc-100"
                    >
                      登记 Take
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
