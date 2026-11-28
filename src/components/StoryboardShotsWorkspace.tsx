import { useMemo, useState } from 'react';
import {
  Plus,
  LayoutGrid,
  Table2,
  Compass,
  Video,
  Sparkles,
  TerminalSquare,
  Trash2,
} from 'lucide-react';
import type {
  AxisSide,
  CameraMovement,
  EyelineDirection,
  MediaConfig,
  MediaGenerationJob,
  Project,
  Scene,
  Shot,
  ShotScale,
  ShotStatus,
  SkillId,
} from '../types/studio';
import { ResilientImage } from './ResilientImage';
import { DEFAULT_MEDIA_CONFIG, type MediaGenSubmitInput } from '../lib/mediaClient';
import { synthesizeMasterPrompt } from '../engine/promptEngine';

interface StoryboardShotsWorkspaceProps {
  project: Project;
  initialSceneFilter?: string;
  initialShotId?: string;
  genBusy?: boolean;
  mediaJobs?: MediaGenerationJob[];
  mediaConfig?: MediaConfig;
  onGenerateMedia?: (req: MediaGenSubmitInput) => Promise<void>;
  onGenerateShots?: (scene?: Scene) => void;
  onUpdateProject: (updater: (prev: Project) => Project, logSummary?: string) => void;
  onRunSkill: (skillId: SkillId, useGemini: boolean, shot?: Shot) => void;
  onOpenPromptStudio: (shotId: string) => void;
}

const SHOT_SCALES: ShotScale[] = ['EWS', 'WS', 'MS', 'MCU', 'CU', 'ECU'];
const CAMERA_MOVEMENTS: CameraMovement[] = [
  '固定机位',
  '缓慢推轨',
  '缓慢拉轨',
  '横摇',
  '纵摇',
  '手持跟拍',
  '侧移跟拍',
  '升降俯拍',
];
const AXIS_OPTIONS: AxisSide[] = ['A侧（标准轴线内）', 'B侧（跨轴反转）', '中性轴线'];
const EYELINE_OPTIONS: EyelineDirection[] = [
  '向画面右侧',
  '向画面左侧',
  '双人对视',
  '直视镜头',
  '向下凝视',
  '向上仰望',
  '无人物',
];

function OverheadBlockingSVG({ shot }: { shot: Shot }) {
  const { cameraX, cameraY, subjectX, subjectY } = shot.blocking;
  const isFlipped = shot.axisSide === 'B侧（跨轴反转）';

  return (
    <div className="border border-[#E2E8F0] rounded-md bg-[#FAFBFD] p-3">
      <div className="flex items-center justify-between text-[11px] text-[#64748B] mb-2">
        <span className="font-medium text-[#334155]">俯视机位与 180° 轴线示意图</span>
        <span className={isFlipped ? 'text-[#DC2626] font-semibold' : 'text-[#16A34A] font-medium'}>
          {shot.axisSide}
        </span>
      </div>
      <svg
        viewBox="0 0 240 130"
        className="w-full h-[132px] bg-white border border-[#ECEEF2] rounded"
        role="img"
        aria-label={`${shot.code} 机位与180度轴线俯视示意图`}
      >
        {/* Subtle studio grid */}
        <line x1="0" y1="65" x2="240" y2="65" stroke="#CBD5E1" strokeDasharray="4 4" strokeWidth="1" />
        <line x1="120" y1="0" x2="120" y2="130" stroke="#F1F5F9" strokeWidth="1" />

        {/* 180-degree Axis Label */}
        <text x="8" y="61" fontSize="8" fill="#94A3B8" fontFamily="IBM Plex Mono, monospace">
          180° AXIS
        </text>
        <text x="192" y="16" fontSize="8" fill="#94A3B8">
          B侧区
        </text>
        <text x="192" y="122" fontSize="8" fill="#94A3B8">
          A侧安全区
        </text>

        {/* Camera frustum cone */}
        <line
          x1={cameraX * 2.4}
          y1={cameraY * 1.3}
          x2={subjectX * 2.4}
          y2={subjectY * 1.3}
          stroke={isFlipped ? '#DC2626' : '#18181B'}
          strokeWidth="1.5"
          strokeDasharray="3 2"
        />

        {/* Subject marker */}
        <circle
          cx={subjectX * 2.4}
          cy={subjectY * 1.3}
          r="9"
          fill="#F1F5F9"
          stroke="#111827"
          strokeWidth="1.5"
        />
        <text
          x={subjectX * 2.4}
          y={subjectY * 1.3 + 3}
          textAnchor="middle"
          fontSize="8"
          fontWeight="600"
          fill="#111827"
        >
          主体
        </text>

        {/* Camera marker */}
        <rect
          x={cameraX * 2.4 - 11}
          y={cameraY * 1.3 - 8}
          width="22"
          height="16"
          rx="3"
          fill={isFlipped ? '#DC2626' : '#C2410C'}
        />
        <text
          x={cameraX * 2.4}
          y={cameraY * 1.3 + 3}
          textAnchor="middle"
          fontSize="8"
          fontWeight="600"
          fill="#FFFFFF"
          fontFamily="IBM Plex Mono, monospace"
        >
          CAM
        </text>
      </svg>
      <div className="mt-2 flex items-center justify-between text-[11px] text-[#64748B]">
        <span>视线：{shot.eyelineDirection}</span>
        <span>运镜：{shot.cameraMovement}</span>
      </div>
    </div>
  );
}

export function StoryboardShotsWorkspace({
  project,
  initialSceneFilter = 'all',
  initialShotId,
  genBusy = false,
  mediaJobs = [],
  mediaConfig = DEFAULT_MEDIA_CONFIG,
  onGenerateMedia,
  onGenerateShots,
  onUpdateProject,
  onRunSkill,
  onOpenPromptStudio,
}: StoryboardShotsWorkspaceProps) {
  const [sceneFilter, setSceneFilter] = useState<string>(initialSceneFilter);
  const [viewMode, setViewMode] = useState<'board' | 'table'>('board');
  const [selectedShotId, setSelectedShotId] = useState<string>(
    initialShotId || project.shots[0]?.id || ''
  );

  const filteredShots = useMemo(() => {
    const list =
      sceneFilter === 'all'
        ? project.shots
        : project.shots.filter((sh) => sh.sceneId === sceneFilter);
    return [...list].sort((a, b) => {
      if (a.sceneId !== b.sceneId) return a.sceneId.localeCompare(b.sceneId);
      return a.order - b.order;
    });
  }, [project.shots, sceneFilter]);

  const activeShot =
    project.shots.find((s) => s.id === selectedShotId) ?? filteredShots[0] ?? null;

  const getShotPreviewImage = (shot: Shot): string | undefined => {
    if (shot.previewImageUrl) return shot.previewImageUrl;
    for (const id of shot.linkedAssetIds) {
      const asset = project.assets.find((a) => a.id === id);
      if (asset?.referenceImageUrl) return asset.referenceImageUrl;
    }
    return undefined;
  };

  const getShotQACount = (shotId: string) =>
    project.qaIssues.filter((i) => i.status === 'open' && i.targetId === shotId).length;

  const updateActiveShot = (patch: Partial<Shot>, log?: string) => {
    if (!activeShot) return;
    onUpdateProject(
      (prev) => ({
        ...prev,
        shots: prev.shots.map((s) => (s.id === activeShot.id ? { ...s, ...patch } : s)),
      }),
      log
    );
  };

  const toggleAssetLink = (assetId: string) => {
    if (!activeShot) return;
    const exists = activeShot.linkedAssetIds.includes(assetId);
    const next = exists
      ? activeShot.linkedAssetIds.filter((id) => id !== assetId)
      : [...activeShot.linkedAssetIds, assetId];
    updateActiveShot({ linkedAssetIds: next }, `更新镜头 ${activeShot.code} 关联资产`);
  };

  const handleAddShot = () => {
    const targetSceneId =
      sceneFilter !== 'all' ? sceneFilter : project.scenes[0]?.id ?? 'SC-01';
    const scene = project.scenes.find((s) => s.id === targetSceneId);
    const sceneShots = project.shots.filter((s) => s.sceneId === targetSceneId);
    const nextOrder = sceneShots.length + 1;
    const sceneNum = targetSceneId.replace(/\D/g, '') || '01';
    const code = `S${sceneNum.padStart(2, '0')}-SH${String(nextOrder).padStart(2, '0')}`;
    const lastOutSec = project.shots.reduce((sum, s) => sum + s.durationSec, 0);
    const fmt = (sec: number) =>
      `${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`;

    const baseShot: Shot = {
      id: `sh-${Date.now().toString(36)}`,
      code,
      sceneId: targetSceneId,
      order: nextOrder,
      title: `新分镜镜头 ${nextOrder}`,
      narrativePurpose: '补充场景叙事信息与情绪过渡。',
      shotScale: 'MS',
      cameraPosition: '标准平视中景机位',
      cameraAngle: '平视',
      cameraMovement: '缓慢推轨',
      composition: '三分法平衡构图，保留前景纵深',
      subjectPlacement: '主体位于画面中右',
      action: '人物停步倾听环境异响并缓慢抬头。',
      performance: '克制专注',
      emotion: '悬疑、警觉',
      spatialRelation: scene?.spatialLayout || '承接上一镜头空间方位',
      axisSide: 'A侧（标准轴线内）',
      eyelineDirection: '向画面左侧',
      lighting: scene?.lightingNote || project.bible.lightingRules,
      colorPalette: project.bible.colorScript,
      visualStyle: project.visualStyle,
      inPoint: fmt(lastOutSec),
      outPoint: fmt(lastOutSec + 6),
      durationSec: 6,
      editTransition: '硬切衔接下一镜',
      continuityNotes: '保持服装与光线方向与同场一致',
      linkedAssetIds: scene?.locationAssetId ? [scene.locationAssetId] : [],
      status: '规划中',
      blocking: { cameraX: 60, cameraY: 80, subjectX: 48, subjectY: 46, axisAngleDeg: 15 },
      activePromptVersion: 1,
      promptVersions: [],
    };

    const compiled = synthesizeMasterPrompt(project, baseShot);
    baseShot.promptVersions = [
      {
        id: `pv-${baseShot.id}-v1`,
        version: 1,
        createdAt: new Date().toISOString(),
        author: '创作者',
        note: '自动根据镜头规格合成初版',
        ...compiled,
      },
    ];

    onUpdateProject(
      (prev) => ({ ...prev, shots: [...prev.shots, baseShot] }),
      `新增分镜镜头 ${baseShot.code}（所属场景 ${baseShot.sceneId}）`
    );
    setSelectedShotId(baseShot.id);
  };

  const handleDeleteShot = (shot: Shot) => {
    onUpdateProject(
      (prev) => ({ ...prev, shots: prev.shots.filter((s) => s.id !== shot.id) }),
      `删除分镜镜头 ${shot.code}`
    );
    setSelectedShotId(project.shots.find((s) => s.id !== shot.id)?.id ?? '');
  };

  return (
    <div className="max-w-[1360px] mx-auto px-4 sm:px-6 lg:px-8 py-7 space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[#111827]">分镜与镜头工作台</h1>
          <p className="text-sm text-[#64748B] mt-1">
            结构化规划每镜景别、机位、运镜、构图表演、180° 轴线、剪辑入出点与关联资产。
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <div className="flex items-center p-0.5 bg-[#EEF1F5] rounded-md">
            <button
              type="button"
              onClick={() => setViewMode('board')}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded text-xs font-medium whitespace-nowrap ${
                viewMode === 'board' ? 'bg-white text-[#111827] shadow-xs' : 'text-[#475569]'
              }`}
            >
              <LayoutGrid className="h-3.5 w-3.5" />
              <span>分镜板</span>
            </button>
            <button
              type="button"
              onClick={() => setViewMode('table')}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded text-xs font-medium whitespace-nowrap ${
                viewMode === 'table' ? 'bg-white text-[#111827] shadow-xs' : 'text-[#475569]'
              }`}
            >
              <Table2 className="h-3.5 w-3.5" />
              <span>镜头表</span>
            </button>
          </div>

          {onGenerateShots && (
            <button
              type="button"
              disabled={genBusy}
              onClick={() => {
                const target =
                  sceneFilter !== 'all'
                    ? project.scenes.find((s) => s.id === sceneFilter)
                    : project.scenes[0];
                onGenerateShots(target);
              }}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md border border-[#DCE1E8] bg-white text-[13px] font-medium text-[#111827] hover:bg-[#F8FAFC] disabled:opacity-50 whitespace-nowrap"
            >
              <Sparkles className="h-3.5 w-3.5 text-[#C2410C]" />
              <span>{genBusy ? 'AI 生成中...' : 'AI 生成当前场次分镜'}</span>
            </button>
          )}

          <button
            type="button"
            onClick={handleAddShot}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md bg-[#18181B] text-[13px] font-medium text-white hover:bg-[#27272A] whitespace-nowrap"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>新增镜头</span>
          </button>
        </div>
      </div>

      {/* Scene Filter Bar */}
      <div className="flex items-center gap-1 p-1 bg-[#EEF1F5] rounded-lg overflow-x-auto w-fit max-w-full">
        <button
          type="button"
          onClick={() => setSceneFilter('all')}
          className={`px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap ${
            sceneFilter === 'all' ? 'bg-white text-[#111827] shadow-xs' : 'text-[#475569]'
          }`}
        >
          全部场景（{project.shots.length} 镜）
        </button>
        {project.scenes.map((sc) => {
          const count = project.shots.filter((sh) => sh.sceneId === sc.id).length;
          return (
            <button
              key={sc.id}
              type="button"
              onClick={() => setSceneFilter(sc.id)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap ${
                sceneFilter === sc.id ? 'bg-white text-[#111827] shadow-xs' : 'text-[#475569]'
              }`}
            >
              {sc.id} · {sc.title}（{count}）
            </button>
          );
        })}
      </div>

      {/* Main Split: Shot List / Storyboard + Detailed Shot Inspector */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        <div className="xl:col-span-6 space-y-3">
          {viewMode === 'board' ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              {filteredShots.map((shot) => {
                const isSelected = activeShot?.id === shot.id;
                const qaCount = getShotQACount(shot.id);
                return (
                  <button
                    key={shot.id}
                    type="button"
                    onClick={() => setSelectedShotId(shot.id)}
                    className={`text-left rounded-lg border bg-white overflow-hidden transition-colors ${
                      isSelected ? 'border-[#18181B] shadow-xs' : 'border-[#E2E8F0] hover:border-[#CBD5E1]'
                    }`}
                  >
                    <ResilientImage
                      src={getShotPreviewImage(shot)}
                      alt={shot.title}
                      title={shot.code}
                      subtitle={`${shot.shotScale} · ${shot.cameraMovement}`}
                      aspectClass="aspect-video"
                    />
                    <div className="p-3.5">
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="font-mono font-semibold text-[#111827]">{shot.code}</span>
                        <span className="font-mono text-[#64748B] tabular-nums">
                          {shot.shotScale} · {shot.durationSec}s
                        </span>
                      </div>
                      <div className="text-[13px] font-semibold text-[#111827] mt-1 truncate">
                        {shot.title}
                      </div>
                      <p className="text-xs text-[#64748B] mt-1 line-clamp-2 leading-relaxed">
                        {shot.action}
                      </p>
                      <div className="mt-2.5 pt-2 border-t border-[#F1F5F9] flex items-center justify-between text-[11px] tabular-nums">
                        <span className="text-[#64748B]">
                          {shot.sceneId} · {shot.cameraMovement}
                        </span>
                        <span
                          className={
                            qaCount > 0
                              ? 'text-[#DC2626] font-semibold'
                              : shot.status === '已锁定'
                              ? 'text-[#16A34A] font-medium'
                              : 'text-[#64748B]'
                          }
                        >
                          {qaCount > 0 ? `QA ${qaCount} 项待修` : shot.status}
                        </span>
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          ) : (
            <div className="bg-white border border-[#E2E8F0] rounded-lg overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-[#ECEEF2] text-[#64748B] bg-[#FAFBFD]">
                    <th className="py-2.5 px-3 font-medium">编号</th>
                    <th className="py-2.5 px-3 font-medium">场景 / 标题</th>
                    <th className="py-2.5 px-3 font-medium">景别 / 运镜</th>
                    <th className="py-2.5 px-3 font-medium text-right">时长</th>
                    <th className="py-2.5 px-3 font-medium">状态</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#ECEEF2]">
                  {filteredShots.map((shot) => {
                    const isSelected = activeShot?.id === shot.id;
                    const qaCount = getShotQACount(shot.id);
                    return (
                      <tr
                        key={shot.id}
                        className={`cursor-pointer transition-colors ${
                          isSelected ? 'bg-[#F1F4F8]' : 'hover:bg-[#FAFBFD]'
                        }`}
                      >
                        <td className="py-2.5 px-3 font-mono font-semibold text-[#111827] whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() => setSelectedShotId(shot.id)}
                            className="hover:underline text-left"
                          >
                            {shot.code}
                          </button>
                        </td>
                        <td className="py-2.5 px-3">
                          <div className="font-medium text-[#111827]">{shot.title}</div>
                          <div className="text-[11px] text-[#64748B] font-mono">
                            {shot.sceneId} · {shot.inPoint}–{shot.outPoint}
                          </div>
                        </td>
                        <td className="py-2.5 px-3 text-[#475569] whitespace-nowrap">
                          <span className="font-mono">{shot.shotScale}</span> · {shot.cameraMovement}
                        </td>
                        <td className="py-2.5 px-3 font-mono text-right tabular-nums text-[#334155]">
                          {shot.durationSec}s
                        </td>
                        <td className="py-2.5 px-3 whitespace-nowrap">
                          <span
                            className={
                              qaCount > 0
                                ? 'text-[#DC2626] font-semibold'
                                : shot.status === '已锁定'
                                ? 'text-[#16A34A] font-medium'
                                : 'text-[#64748B]'
                            }
                          >
                            {qaCount > 0 ? `QA ${qaCount}` : shot.status}
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* Comprehensive Shot Specification Inspector */}
        <div className="xl:col-span-6 bg-white border border-[#E2E8F0] rounded-lg p-6">
          {!activeShot ? (
            <div className="py-12 text-center text-sm text-[#64748B]">请选择左侧镜头查看完整镜头规格。</div>
          ) : (
            <div className="space-y-5">
              <div className="flex flex-wrap items-start justify-between gap-3 pb-4 border-b border-[#ECEEF2]">
                <div>
                  <div className="text-xs text-[#64748B] font-mono tabular-nums">
                    {activeShot.code} · 场景 {activeShot.sceneId} · {activeShot.inPoint}–{activeShot.outPoint}（
                    {activeShot.durationSec}s）
                  </div>
                  <h2 className="text-lg font-bold text-[#111827] mt-0.5">{activeShot.title}</h2>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <select
                    aria-label="镜头锁定状态"
                    value={activeShot.status}
                    onChange={(e) =>
                      updateActiveShot(
                        { status: e.target.value as ShotStatus },
                        `更新镜头 ${activeShot.code} 状态为「${e.target.value}」`
                      )
                    }
                    className="rounded-md border border-[#DCE1E8] bg-white px-2.5 py-1.5 text-xs font-medium text-[#111827]"
                  >
                    <option value="规划中">规划中</option>
                    <option value="待审">待审</option>
                    <option value="已锁定">已锁定</option>
                  </select>
                  <button
                    type="button"
                    onClick={() => onOpenPromptStudio(activeShot.id)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#18181B] text-xs font-medium text-white hover:bg-[#27272A] whitespace-nowrap"
                  >
                    <TerminalSquare className="h-3.5 w-3.5" />
                    <span>进入 Prompt 工作台</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDeleteShot(activeShot)}
                    aria-label={`删除镜头 ${activeShot.code}`}
                    className="p-1.5 rounded-md border border-[#DCE1E8] text-[#64748B] hover:text-[#DC2626]"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>

              {/* Contextual Skill Actions for Staging / Shot / Cinematography */}
              <div className="flex flex-wrap items-center gap-2">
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
                  const linkedRefs = activeShot.linkedAssetIds
                    .map((id) => project.assets.find((a) => a.id === id))
                    .filter((a): a is NonNullable<typeof a> => Boolean(a?.referenceStorageKey));
                  const shotPrompt =
                    activeShot.promptVersions.find((v) => v.version === activeShot.activePromptVersion)
                      ?.masterPrompt || synthesizeMasterPrompt(project, activeShot).masterPrompt;
                  return (
                    <>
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
                            prompt: shotPrompt,
                            ratio: project.aspectRatio,
                            refStorageKeys: linkedRefs.map((a) => a.referenceStorageKey!),
                            refTitles: linkedRefs.map((a) => a.name),
                          })
                        }
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#C2410C] text-xs font-medium text-white hover:bg-[#9A3412] disabled:opacity-50"
                      >
                        <Sparkles className="h-3.5 w-3.5" />
                        <span>{activeImgJob ? '生成分镜图中...' : '生成分镜图'}</span>
                      </button>
                      <button
                        type="button"
                        disabled={Boolean(activeVidJob)}
                        onClick={() => {
                          const vidKeys = [
                            ...(activeShot.previewImageStorageKey ? [activeShot.previewImageStorageKey] : []),
                            ...linkedRefs.map((a) => a.referenceStorageKey!),
                          ];
                          const vidTitles = [
                            ...(activeShot.previewImageStorageKey ? [`${activeShot.code} 分镜首帧`] : []),
                            ...linkedRefs.map((a) => a.name),
                          ];
                          void onGenerateMedia({
                            projectId: project.id,
                            targetType: 'shot',
                            targetId: activeShot.id,
                            kind: 'video',
                            engine: 'muse',
                            prompt: shotPrompt,
                            ratio: project.aspectRatio,
                            durationSec: activeShot.durationSec,
                            refStorageKeys: vidKeys,
                            refTitles: vidTitles,
                          });
                        }}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#18181B] text-xs font-medium text-white hover:bg-[#27272A] disabled:opacity-50"
                      >
                        <Video className="h-3.5 w-3.5" />
                        <span>{activeVidJob ? '生成视频中...' : '生成镜头视频 (Muse)'}</span>
                      </button>
                    </>
                  );
                })()}
                <button
                  type="button"
                  onClick={() => onRunSkill('staging', true, activeShot)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[#DCE1E8] bg-[#FAFBFD] text-xs font-medium text-[#334155] hover:bg-[#F1F5F9]"
                >
                  <Compass className="h-3.5 w-3.5 text-[#C2410C]" />
                  <span>AI 空间调度核查</span>
                </button>
                <button
                  type="button"
                  onClick={() => onRunSkill('shot', true, activeShot)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[#DCE1E8] bg-[#FAFBFD] text-xs font-medium text-[#334155] hover:bg-[#F1F5F9]"
                >
                  <Video className="h-3.5 w-3.5 text-[#C2410C]" />
                  <span>AI 镜头语言建议</span>
                </button>
                <button
                  type="button"
                  onClick={() => onRunSkill('cinematography', true, activeShot)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[#DCE1E8] bg-[#FAFBFD] text-xs font-medium text-[#334155] hover:bg-[#F1F5F9]"
                >
                  <Sparkles className="h-3.5 w-3.5 text-[#C2410C]" />
                  <span>AI 电影摄影润色</span>
                </button>
              </div>

              {(activeShot.previewImageUrl || activeShot.generatedVideoUrl) && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {activeShot.previewImageUrl && (
                    <div className="rounded-md overflow-hidden border border-[#E2E8F0]">
                      <div className="px-2.5 py-1 bg-[#F8FAFC] border-b border-[#E2E8F0] text-[11px] font-medium text-[#475569]">
                        分镜参考图
                      </div>
                      <img
                        src={activeShot.previewImageUrl}
                        alt={`${activeShot.code} 分镜图`}
                        className="w-full aspect-video object-cover"
                      />
                    </div>
                  )}
                  {activeShot.generatedVideoUrl && (
                    <div className="rounded-md overflow-hidden border border-[#E2E8F0]">
                      <div className="px-2.5 py-1 bg-[#F8FAFC] border-b border-[#E2E8F0] text-[11px] font-medium text-[#475569]">
                        生成成片视频
                      </div>
                      <video
                        src={activeShot.generatedVideoUrl}
                        controls
                        className="w-full aspect-video bg-black"
                      />
                    </div>
                  )}
                </div>
              )}

              {/* Overhead Blocking Diagram */}
              <OverheadBlockingSVG shot={activeShot} />

              {/* Core Camera & Scale Specs */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label htmlFor="shot-scale" className="block text-xs font-medium text-[#475569] mb-1">
                    景别
                  </label>
                  <select
                    id="shot-scale"
                    value={activeShot.shotScale}
                    onChange={(e) => updateActiveShot({ shotScale: e.target.value as ShotScale })}
                    className="w-full rounded-md border border-[#DCE1E8] bg-[#FAFBFD] px-2.5 py-1.5 text-xs font-mono"
                  >
                    {SHOT_SCALES.map((sc) => (
                      <option key={sc} value={sc}>
                        {sc}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label htmlFor="shot-movement" className="block text-xs font-medium text-[#475569] mb-1">
                    镜头运动
                  </label>
                  <select
                    id="shot-movement"
                    value={activeShot.cameraMovement}
                    onChange={(e) =>
                      updateActiveShot({ cameraMovement: e.target.value as CameraMovement })
                    }
                    className="w-full rounded-md border border-[#DCE1E8] bg-[#FAFBFD] px-2.5 py-1.5 text-xs"
                  >
                    {CAMERA_MOVEMENTS.map((mv) => (
                      <option key={mv} value={mv}>
                        {mv}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label htmlFor="shot-axis" className="block text-xs font-medium text-[#475569] mb-1">
                    180° 轴线关系
                  </label>
                  <select
                    id="shot-axis"
                    value={activeShot.axisSide}
                    onChange={(e) => updateActiveShot({ axisSide: e.target.value as AxisSide })}
                    className="w-full rounded-md border border-[#DCE1E8] bg-[#FAFBFD] px-2.5 py-1.5 text-xs"
                  >
                    {AXIS_OPTIONS.map((ax) => (
                      <option key={ax} value={ax}>
                        {ax}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label htmlFor="shot-eyeline" className="block text-xs font-medium text-[#475569] mb-1">
                    视线方向
                  </label>
                  <select
                    id="shot-eyeline"
                    value={activeShot.eyelineDirection}
                    onChange={(e) =>
                      updateActiveShot({ eyelineDirection: e.target.value as EyelineDirection })
                    }
                    className="w-full rounded-md border border-[#DCE1E8] bg-[#FAFBFD] px-2.5 py-1.5 text-xs"
                  >
                    {EYELINE_OPTIONS.map((ey) => (
                      <option key={ey} value={ey}>
                        {ey}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label htmlFor="shot-purpose" className="block text-xs font-medium text-[#475569] mb-1">
                    镜头目的与叙事信息
                  </label>
                  <input
                    id="shot-purpose"
                    type="text"
                    value={activeShot.narrativePurpose}
                    onChange={(e) => updateActiveShot({ narrativePurpose: e.target.value })}
                    className="w-full rounded-md border border-[#DCE1E8] bg-[#FAFBFD] px-3 py-1.5 text-xs text-[#111827]"
                  />
                </div>
                <div>
                  <label htmlFor="shot-position" className="block text-xs font-medium text-[#475569] mb-1">
                    机位与角度
                  </label>
                  <input
                    id="shot-position"
                    type="text"
                    value={activeShot.cameraPosition}
                    onChange={(e) => updateActiveShot({ cameraPosition: e.target.value })}
                    className="w-full rounded-md border border-[#DCE1E8] bg-[#FAFBFD] px-3 py-1.5 text-xs text-[#111827]"
                  />
                </div>

                <div className="sm:col-span-2">
                  <label htmlFor="shot-action" className="block text-xs font-medium text-[#475569] mb-1">
                    人物动作、表演与情绪
                  </label>
                  <textarea
                    id="shot-action"
                    rows={2}
                    value={activeShot.action}
                    onChange={(e) => updateActiveShot({ action: e.target.value })}
                    className="w-full rounded-md border border-[#DCE1E8] bg-[#FAFBFD] px-3 py-2 text-xs text-[#111827]"
                  />
                </div>

                <div>
                  <label htmlFor="shot-composition" className="block text-xs font-medium text-[#475569] mb-1">
                    画面构图与主体位置
                  </label>
                  <input
                    id="shot-composition"
                    type="text"
                    value={activeShot.composition}
                    onChange={(e) => updateActiveShot({ composition: e.target.value })}
                    className="w-full rounded-md border border-[#DCE1E8] bg-[#FAFBFD] px-3 py-1.5 text-xs text-[#111827]"
                  />
                </div>

                <div>
                  <label htmlFor="shot-lighting" className="block text-xs font-medium text-[#475569] mb-1">
                    光线与色彩
                  </label>
                  <input
                    id="shot-lighting"
                    type="text"
                    value={activeShot.lighting}
                    onChange={(e) => updateActiveShot({ lighting: e.target.value })}
                    className="w-full rounded-md border border-[#DCE1E8] bg-[#FAFBFD] px-3 py-1.5 text-xs text-[#111827]"
                  />
                </div>

                <div>
                  <label htmlFor="shot-transition" className="block text-xs font-medium text-[#475569] mb-1">
                    剪辑衔接关系（入点 {activeShot.inPoint} → 出点 {activeShot.outPoint}）
                  </label>
                  <input
                    id="shot-transition"
                    type="text"
                    value={activeShot.editTransition}
                    onChange={(e) => updateActiveShot({ editTransition: e.target.value })}
                    className="w-full rounded-md border border-[#DCE1E8] bg-[#FAFBFD] px-3 py-1.5 text-xs text-[#111827]"
                  />
                </div>

                <div>
                  <label htmlFor="shot-continuity" className="block text-xs font-medium text-[#475569] mb-1">
                    连续性备忘
                  </label>
                  <input
                    id="shot-continuity"
                    type="text"
                    value={activeShot.continuityNotes}
                    onChange={(e) => updateActiveShot({ continuityNotes: e.target.value })}
                    className="w-full rounded-md border border-[#DCE1E8] bg-[#FAFBFD] px-3 py-1.5 text-xs text-[#111827]"
                  />
                </div>
              </div>

              {/* Linked Assets Selector */}
              <div className="pt-4 border-t border-[#ECEEF2]">
                <div className="text-xs font-semibold text-[#334155] mb-2">
                  关联资产（勾选后将自动纳入 Prompt 参考资产清单与 QA 一致性核查）
                </div>
                <div className="flex flex-wrap gap-2">
                  {project.assets.map((asset) => {
                    const checked = activeShot.linkedAssetIds.includes(asset.id);
                    return (
                      <button
                        key={asset.id}
                        type="button"
                        onClick={() => toggleAssetLink(asset.id)}
                        className={`px-2.5 py-1 rounded text-xs border transition-colors whitespace-nowrap ${
                          checked
                            ? 'bg-[#18181B] border-[#18181B] text-white'
                            : 'bg-[#FAFBFD] border-[#DCE1E8] text-[#475569] hover:border-[#94A3B8]'
                        }`}
                      >
                        <span className="font-mono mr-1">{asset.code}</span>
                        {asset.name}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
