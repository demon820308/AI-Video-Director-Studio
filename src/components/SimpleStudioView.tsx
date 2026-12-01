import React, { useEffect, useRef, useState } from 'react';
import {
  Sparkles,
  Copy,
  Check,
  Upload,
  Download,
  SlidersHorizontal,
  Film,
  FileText,
  Image as ImageIcon,
  Plus,
  Layers,
  Clapperboard,
  Zap,
  Loader2,
  RefreshCw,
  Disc3,
} from 'lucide-react';
import type {
  Asset,
  AssetType,
  Episode,
  Project,
  Shot,
  SkillCartridge,
} from '../types/studio';
import {
  VIDEO_PROVIDER_ADAPTERS,
  getActivePromptVersion,
  getProviderAdapter,
  hasUntranslatedH3Chinese,
  synthesizeAssetImagePrompt,
} from '../machine/compileEngine';
import { storageAdapter } from '../lib/storageAdapter';
import {
  areAllAssetsGenerated,
  getActiveShotVideoTake,
  getShotVideoTakes,
  isEpisodeStoryboardComplete,
  readUploadedScriptFile,
  summarizeScriptSynopsis,
} from '../lib/simpleModeHelpers';
import { ResilientImage } from './ResilientImage';
import { CanvasCandidateStrip } from './CanvasCandidateStrip';
import { applyAssetImageReplacement } from '../machine/assetVisionEngine';
import type { CanvasCandidate } from '../lib/yoyoCanvasClient';

export interface SimpleOneClickInput {
  title: string;
  synopsis: string;
  scriptDraft?: string;
  cartridgeId: string | null;
  targetDurationSec: number;
  aspectRatio: Project['aspectRatio'];
  createNewProject: boolean;
}

interface SimpleStudioViewProps {
  project: Project;
  episode: Episode | undefined;
  activeCartridge: SkillCartridge | null;
  publishedCartridges: SkillCartridge[];
  pipelineBusy: boolean;
  pipelineProgress: string;
  canvasBusy?: boolean;
  generatingAssetIds?: Set<string>;
  generatingShotIds?: Set<string>;
  canvasCandidates?: Record<string, CanvasCandidate[]>;
  onSwitchEpisode: (episodeId: string) => void;
  onInsertOrSwapCartridge: (cartridge: SkillCartridge, reason: string) => void;
  onRunOneClick: (input: SimpleOneClickInput) => void;
  onRegenerateScenes: () => void;
  onRunPrepAssets: () => void;
  onGenerateShotsPipeline: (regenerateAll?: boolean) => void;
  onUpdateProject: (updater: (prev: Project) => Project, runQA?: boolean) => void;
  onSyncToCanvas?: () => void;
  onGenerateAssetInCanvas?: (asset: Asset) => void;
  onAdoptAssetCandidate?: (assetId: string, candidate: CanvasCandidate) => void;
  onBatchGenerateAssetsInCanvas?: () => void;
  onGenerateShotInCanvas?: (shot: Shot, providerId: string) => void;
  onBatchGenerateShotsInCanvas?: (providerId: string) => void;
  onSelectShotTake?: (shotId: string, nodeId: string) => void;
  onMergeFinalVideo?: (orderedNodeIds: string[], title: string) => void;
  onOpenSettings: () => void;
  onSwitchToPro: () => void;
  onExportMarkdown: (providerId: string) => void;
  translatingH3?: boolean;
  onTranslateH3Prompts?: (shotIds?: string[], force?: boolean, silent?: boolean) => void;
  onNotify: (msg: string) => void;
}

const ASSET_TYPE_LABELS: Record<AssetType, string> = {
  character: '角色',
  location: '场景',
  prop: '道具',
  wardrobe: '服装',
  visual_ref: '视觉参考',
};

const IDEA_PRESETS = [
  {
    label: '科幻悬疑短片',
    title: '深海信标',
    targetDurationSec: 60,
    aspectRatio: '2.39:1' as const,
    synopsis:
      '一名深海潜水员在海底沉船废墟中，发现一座仍在规律闪烁的旧时代琥珀色信标，靠近后竟听见自己失踪多年的搭档在无线电里呼救。',
  },
  {
    label: '国风产品宣传',
    title: '青瓷茶韵',
    targetDurationSec: 30,
    aspectRatio: '16:9' as const,
    synopsis:
      '清晨薄雾的江南茶室里，制茶师将沸水注入手工青瓷壶，茶烟袅袅升起，镜头从茶叶舒展微距缓缓拉远到窗外竹林。',
  },
  {
    label: '竖屏高能短剧',
    title: '凌晨三点的来电',
    targetDurationSec: 45,
    aspectRatio: '9:16' as const,
    synopsis:
      '加班到凌晨三点的年轻设计师接到一通陌生来电，对方准确说出她下一秒要推开的电梯门里站着谁，反转在三十秒内连续爆发。',
  },
];

export function SimpleStudioView({
  project,
  episode,
  activeCartridge,
  publishedCartridges,
  pipelineBusy,
  pipelineProgress,
  canvasBusy = false,
  generatingAssetIds = new Set(),
  generatingShotIds = new Set(),
  canvasCandidates = {},
  onSwitchEpisode,
  onInsertOrSwapCartridge,
  onRunOneClick,
  onRegenerateScenes,
  onRunPrepAssets,
  onGenerateShotsPipeline,
  onUpdateProject,
  onSyncToCanvas,
  onGenerateAssetInCanvas,
  onAdoptAssetCandidate,
  onBatchGenerateAssetsInCanvas,
  onGenerateShotInCanvas,
  onBatchGenerateShotsInCanvas,
  onSelectShotTake,
  onMergeFinalVideo,
  onOpenSettings,
  onSwitchToPro,
  onExportMarkdown,
  translatingH3 = false,
  onTranslateH3Prompts,
  onNotify,
}: SimpleStudioViewProps) {
  const scenes = episode?.scenes ?? [];
  const shots = episode?.shots ?? [];
  const isEmptyProject = shots.length === 0 && scenes.length === 0 && project.assets.length === 0;

  const [composerOpen, setComposerOpen] = useState(isEmptyProject);
  const [storyExpanded, setStoryExpanded] = useState(true);
  const [scriptPreviewExpanded, setScriptPreviewExpanded] = useState(false);
  const [assetsExpanded, setAssetsExpanded] = useState(true);
  const [confirmBatchVideoOpen, setConfirmBatchVideoOpen] = useState(false);
  const [createNewMode, setCreateNewMode] = useState(false);

  const [titleInput, setTitleInput] = useState(project.title);
  const [synopsisInput, setSynopsisInput] = useState(project.synopsis);
  const [scriptDraftInput, setScriptDraftInput] = useState(episode?.inputScript ?? '');
  const [scriptFileName, setScriptFileName] = useState('');
  const scriptFileRef = useRef<HTMLInputElement | null>(null);
  const [cartridgeIdInput, setCartridgeIdInput] = useState<string>(
    project.cartridgeId ?? publishedCartridges[0]?.manifest.id ?? ''
  );
  const [durationInput, setDurationInput] = useState<number>(project.targetDurationSec || 60);
  const [aspectInput, setAspectInput] = useState<Project['aspectRatio']>(project.aspectRatio);

  // Sync composer inputs when switching project so each project displays its own synopsis and script.
  useEffect(() => {
    setCreateNewMode(false);
    setComposerOpen(isEmptyProject);
    setScriptPreviewExpanded(false);
    setScriptFileName('');
    setTitleInput(project.title);
    setSynopsisInput(project.synopsis);
    setScriptDraftInput(episode?.inputScript ?? '');
    setCartridgeIdInput(project.cartridgeId ?? publishedCartridges[0]?.manifest.id ?? '');
    setDurationInput(project.targetDurationSec || 60);
    setAspectInput(project.aspectRatio);
  }, [project.id]);

  // Sync episode script input when switching episodes within the same project.
  useEffect(() => {
    if (createNewMode) return;
    setScriptFileName('');
    setSynopsisInput(project.synopsis);
    setScriptDraftInput(episode?.inputScript ?? '');
  }, [episode?.id]);

  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [uploadingAssetId, setUploadingAssetId] = useState<string | null>(null);
  const [previewImage, setPreviewImage] = useState<{ src: string; title: string } | null>(null);

  const providerId = project.preferredProviderId || VIDEO_PROVIDER_ADAPTERS[0].config.id;
  const providerAdapter = getProviderAdapter(providerId);
  const autoTranslatedH3KeysRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    if (providerId !== 'minimax_h3' || !onTranslateH3Prompts || pipelineBusy || translatingH3) return;
    const pendingIds: string[] = [];
    for (const sh of shots) {
      const pv = getActivePromptVersion(sh);
      if (!pv) continue;
      const key = `${sh.id}:${pv.sourceHash}`;
      if (autoTranslatedH3KeysRef.current.has(key)) continue;
      const ap = providerAdapter.adaptPrompt({
        project,
        shot: sh,
        promptVersion: pv,
        cartridge: activeCartridge,
      }).adaptedPrompt;
      if (hasUntranslatedH3Chinese(ap)) {
        autoTranslatedH3KeysRef.current.add(key);
        pendingIds.push(sh.id);
      }
    }
    if (pendingIds.length > 0) {
      onTranslateH3Prompts(pendingIds, false, true);
    }
  }, [providerId, shots, pipelineBusy, translatingH3, project.id, episode?.id]);
  const allAssetsGenerated = areAllAssetsGenerated(project);
  const isStoryboardComplete = isEpisodeStoryboardComplete(episode);

  const readyVideoShots = episode
    ? shots
        .map((sh) => ({ shot: sh, take: getActiveShotVideoTake(episode, sh) }))
        .filter((item) => Boolean(item.take?.videoUrl))
    : [];
  const pendingVideoShotCount = shots.length - readyVideoShots.length;

  const copyText = async (key: string, text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 1800);
      onNotify(`已复制${label}`);
    } catch {
      onNotify('复制失败，请手动全选复制。');
    }
  };

  const handleUploadScriptFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const parsed = await readUploadedScriptFile(file);
      const prevScript = scriptDraftInput.trim();
      const prevSynopsis = synopsisInput.trim();
      setScriptDraftInput(parsed.content);
      setScriptFileName(file.name);
      if (!titleInput.trim() && parsed.title) {
        setTitleInput(parsed.title);
      }
      if (!prevSynopsis || prevSynopsis === prevScript) {
        setSynopsisInput(summarizeScriptSynopsis(parsed.content));
      }
      onNotify(`已导入剧本《${file.name}》（${parsed.content.length} 字），将忠实按原剧本拆场。`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '读取剧本文件失败');
    }
  };

  const handleUploadAssetImage = async (asset: Asset, file: File) => {
    setUploadingAssetId(asset.id);
    try {
      if (storageAdapter.isDesktop()) {
        const imported = await storageAdapter.importAssetFile(project.id, file);
        onUpdateProject(
          (prev) => ({
            ...prev,
            assets: prev.assets.map((a) =>
              a.id === asset.id
                ? {
                    ...applyAssetImageReplacement(a, imported.assetUrl, imported.storageKey),
                    referenceAuthority: a.referenceAuthority || `${a.code} 上传参考图（${file.name}）`,
                  }
                : a
            ),
          }),
          true
        );
      } else {
        const dataUrl = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result || ''));
          reader.onerror = () => reject(new Error('读取图片失败'));
          reader.readAsDataURL(file);
        });
        onUpdateProject(
          (prev) => ({
            ...prev,
            assets: prev.assets.map((a) =>
              a.id === asset.id
                ? {
                    ...applyAssetImageReplacement(a, dataUrl),
                    referenceAuthority: a.referenceAuthority || `${a.code} 上传参考图（${file.name}）`,
                  }
                : a
            ),
          }),
          true
        );
      }
      onNotify(`已为「${asset.name}」上传参考图`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '上传参考图失败');
    } finally {
      setUploadingAssetId(null);
    }
  };

  const handleStartNewIdea = () => {
    setCreateNewMode(true);
    setComposerOpen(true);
    setTitleInput('');
    setSynopsisInput('');
    setScriptDraftInput('');
    setScriptFileName('');
  };

  const handleSubmitPipeline = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanScript = scriptDraftInput.trim();
    const effectiveSynopsis =
      synopsisInput.trim() || (cleanScript ? summarizeScriptSynopsis(cleanScript) : '');
    if (!effectiveSynopsis && !cleanScript) {
      onNotify('请上传自有剧本，或输入几句话创意梗概。');
      return;
    }
    setComposerOpen(false);
    onRunOneClick({
      title: titleInput.trim() || effectiveSynopsis.slice(0, 14),
      synopsis: effectiveSynopsis,
      scriptDraft: cleanScript || undefined,
      cartridgeId: cartridgeIdInput || null,
      targetDurationSec: Math.min(3600, Math.max(10, Number(durationInput) || 60)),
      aspectRatio: aspectInput,
      createNewProject: createNewMode,
    });
  };

  const handleMergeClick = () => {
    if (!onMergeFinalVideo || !episode) return;
    const orderedNodeIds = readyVideoShots
      .map((item) => item.take?.nodeId)
      .filter((id): id is string => Boolean(id));
    if (orderedNodeIds.length < 2) {
      onNotify('至少需要 2 个已关联画布节点的出片镜头才能合成成片。');
      return;
    }
    onMergeFinalVideo(orderedNodeIds, `${project.title} · ${episode.title} 成片`);
  };

  const renderStoryboardActionBar = () => (
    <div className="rounded-lg border border-zinc-200 bg-zinc-50 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
      <div className="space-y-1">
        <p className="text-xs font-semibold text-zinc-900">
          确认剧本与资产后，一键生成分镜并自动编译视频 Prompt
        </p>
        <p className="text-xs text-zinc-500">
          {pipelineBusy
            ? pipelineProgress
            : '默认只补全当前分集尚未生成分镜的场次；写入后自动执行确定性编译。'}
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-2 shrink-0">
        {!isStoryboardComplete && (
          <button
            type="button"
            disabled={pipelineBusy || scenes.length === 0}
            onClick={() => onGenerateShotsPipeline(false)}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-zinc-900 text-white text-xs font-medium hover:bg-zinc-800 disabled:opacity-50"
          >
            <Film className="h-3.5 w-3.5" />
            <span>
              {pipelineBusy
                ? '生成中...'
                : shots.length > 0
                  ? '补全缺失分镜 Prompt'
                  : '第 3 步：生成分镜与视频 Prompt'}
            </span>
          </button>
        )}
        {shots.length > 0 && (
          <button
            type="button"
            disabled={pipelineBusy}
            onClick={() => onGenerateShotsPipeline(true)}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-zinc-200 bg-white text-xs font-medium text-zinc-700 hover:bg-zinc-50 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${pipelineBusy ? 'animate-spin' : ''}`} />
            <span>重新生成全部分镜</span>
          </button>
        )}
      </div>
    </div>
  );

  return (
    <div className="max-w-[1100px] mx-auto px-4 sm:px-6 lg:px-8 py-6 space-y-6">
      {/* Top Action Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-zinc-900 truncate">
              {project.title}
            </h1>
            <span className="px-2 py-0.5 rounded bg-zinc-200/70 text-[11px] font-medium text-zinc-700">
              {project.aspectRatio}
            </span>
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-orange-50 border border-orange-200 text-[11px] font-medium text-[#C2410C]">
              <Disc3 className="h-3 w-3" />
              {activeCartridge ? activeCartridge.manifest.name : '未选卡带（裸机）'}
            </span>
            {project.episodes.length > 1 && episode && (
              <select
                aria-label="切换分集"
                value={episode.id}
                onChange={(e) => onSwitchEpisode(e.target.value)}
                className="rounded-md border border-zinc-200 bg-white px-2 py-0.5 text-xs font-medium text-zinc-800"
              >
                {project.episodes.map((ep) => (
                  <option key={ep.id} value={ep.id}>
                    {ep.id} · {ep.title}
                  </option>
                ))}
              </select>
            )}
          </div>
          <p className="text-xs sm:text-sm text-zinc-500 mt-1 line-clamp-2">{project.synopsis}</p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={handleStartNewIdea}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-zinc-200 bg-white text-xs font-medium text-zinc-900 hover:bg-zinc-50"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>写个新创意</span>
          </button>
          {!composerOpen && (
            <button
              type="button"
              onClick={() => {
                setCreateNewMode(false);
                setTitleInput(project.title);
                setSynopsisInput(project.synopsis);
                setScriptDraftInput(episode?.inputScript ?? '');
                setCartridgeIdInput(project.cartridgeId ?? '');
                setDurationInput(project.targetDurationSec || 60);
                setAspectInput(project.aspectRatio);
                setComposerOpen(true);
              }}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-zinc-200 bg-white text-xs font-medium text-zinc-700 hover:bg-zinc-50"
            >
              <Upload className="h-3.5 w-3.5" />
              <span>修改剧情 / 换卡带</span>
            </button>
          )}
          {onSyncToCanvas && !isEmptyProject && (
            <button
              type="button"
              disabled={canvasBusy}
              onClick={onSyncToCanvas}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-zinc-200 bg-white text-xs font-medium text-zinc-900 hover:bg-zinc-50 disabled:opacity-50"
            >
              <Layers className="h-3.5 w-3.5 text-[#C2410C]" />
              <span>{project.canvasBinding?.canvasProjectId ? '增量同步画布' : '同步到画布'}</span>
            </button>
          )}
          {shots.length > 0 && (
            <button
              type="button"
              onClick={() => onExportMarkdown(providerId)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-zinc-200 bg-white text-xs font-medium text-zinc-900 hover:bg-zinc-50"
            >
              <Download className="h-3.5 w-3.5" />
              <span>导出全部 Prompt</span>
            </button>
          )}
          <button
            type="button"
            onClick={onOpenSettings}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-zinc-200 bg-white text-xs font-medium text-zinc-700 hover:bg-zinc-50"
          >
            <SlidersHorizontal className="h-3.5 w-3.5 text-zinc-500" />
            <span>模型设置</span>
          </button>
          <button
            type="button"
            onClick={onSwitchToPro}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-zinc-200 bg-zinc-50 text-xs font-medium text-zinc-600 hover:text-zinc-900"
          >
            <span>切换专业模式</span>
          </button>
        </div>
      </div>

      {/* Idea / Script Composer */}
      {(composerOpen || isEmptyProject) && (
        <section className="rounded-xl border border-zinc-200 bg-white p-5 sm:p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-bold text-zinc-900">
                {createNewMode ? '新建创意 / 导入剧本' : '输入创意或上传剧本，一键拆场建档'}
              </h2>
              <p className="text-xs text-zinc-500 mt-0.5">
                手动选择技能卡带并填写故事或上传纯文本剧本，AI 自动完成筹备建档与物理拆场。
              </p>
            </div>
            {!isEmptyProject && (
              <button
                type="button"
                onClick={() => {
                  setComposerOpen(false);
                  setCreateNewMode(false);
                }}
                className="text-xs text-zinc-500 hover:text-zinc-900"
              >
                收起
              </button>
            )}
          </div>

          {/* Presets */}
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[11px] font-medium text-zinc-500">快速试玩：</span>
            {IDEA_PRESETS.map((preset) => (
              <button
                key={preset.label}
                type="button"
                onClick={() => {
                  setTitleInput(preset.title);
                  setSynopsisInput(preset.synopsis);
                  setScriptDraftInput('');
                  setScriptFileName('');
                  setDurationInput(preset.targetDurationSec);
                  setAspectInput(preset.aspectRatio);
                }}
                className="px-2.5 py-1 rounded-full border border-zinc-200 bg-zinc-50 text-xs text-zinc-700 hover:border-zinc-400 hover:text-zinc-900 transition-colors"
              >
                {preset.label}
              </button>
            ))}
          </div>

          <form onSubmit={handleSubmitPipeline} className="space-y-4">
            {/* Cartridge Manual Selection + Basic Params */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <div>
                <label htmlFor="simple-cartridge" className="block text-xs font-medium text-zinc-600 mb-1">
                  技能卡带（手动选择）
                </label>
                <select
                  id="simple-cartridge"
                  value={cartridgeIdInput}
                  onChange={(e) => {
                    const nextId = e.target.value;
                    setCartridgeIdInput(nextId);
                    if (!createNewMode && nextId && nextId !== project.cartridgeId) {
                      const picked = publishedCartridges.find((c) => c.manifest.id === nextId);
                      if (picked) {
                        onInsertOrSwapCartridge(picked, '极简模式手动切换卡带');
                      }
                    }
                  }}
                  className="w-full rounded-md border border-zinc-200 bg-white px-2.5 py-1.5 text-xs text-zinc-900"
                >
                  <option value="">暂不插带（裸机）</option>
                  {publishedCartridges.map((c) => (
                    <option key={c.manifest.id} value={c.manifest.id}>
                      {c.manifest.name} (v{c.manifest.version})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="simple-title" className="block text-xs font-medium text-zinc-600 mb-1">
                  片名
                </label>
                <input
                  id="simple-title"
                  type="text"
                  value={titleInput}
                  onChange={(e) => setTitleInput(e.target.value)}
                  placeholder="留空自动提取"
                  className="w-full rounded-md border border-zinc-200 bg-white px-2.5 py-1.5 text-xs text-zinc-900"
                />
              </div>
              <div>
                <label htmlFor="simple-aspect" className="block text-xs font-medium text-zinc-600 mb-1">
                  画幅比例
                </label>
                <select
                  id="simple-aspect"
                  value={aspectInput}
                  onChange={(e) => setAspectInput(e.target.value as Project['aspectRatio'])}
                  className="w-full rounded-md border border-zinc-200 bg-white px-2.5 py-1.5 text-xs text-zinc-900"
                >
                  <option value="16:9">16:9 横屏</option>
                  <option value="2.39:1">2.39:1 电影宽银幕</option>
                  <option value="9:16">9:16 竖屏短剧</option>
                  <option value="4:3">4:3 复古</option>
                </select>
              </div>
              <div>
                <label htmlFor="simple-duration" className="block text-xs font-medium text-zinc-600 mb-1">
                  目标时长 (秒)
                </label>
                <input
                  id="simple-duration"
                  type="number"
                  min={10}
                  max={3600}
                  value={durationInput}
                  onChange={(e) => setDurationInput(Number(e.target.value) || 60)}
                  className="w-full rounded-md border border-zinc-200 bg-white px-2.5 py-1.5 text-xs font-mono text-zinc-900"
                />
              </div>
            </div>

            {/* Synopsis + Script Upload */}
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label htmlFor="simple-synopsis" className="text-xs font-medium text-zinc-700">
                  剧情梗概 / 故事创意
                </label>
                <div className="flex items-center gap-2">
                  {scriptDraftInput.trim() &&
                    synopsisInput.trim() !== summarizeScriptSynopsis(scriptDraftInput) && (
                      <button
                        type="button"
                        onClick={() => setSynopsisInput(summarizeScriptSynopsis(scriptDraftInput))}
                        className="px-2 py-1 rounded-md border border-zinc-200 bg-white text-[11px] font-medium text-zinc-700 hover:bg-zinc-50 transition-colors"
                      >
                        从原文提炼梗概
                      </button>
                    )}
                  <input
                    ref={scriptFileRef}
                    type="file"
                    accept=".txt,.md,.fountain,.srt,text/plain,text/markdown"
                    className="hidden"
                    onChange={handleUploadScriptFile}
                  />
                  <button
                    type="button"
                    onClick={() => scriptFileRef.current?.click()}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-orange-200 bg-orange-50 text-xs font-medium text-[#C2410C] hover:bg-orange-100 transition-colors"
                  >
                    <Upload className="h-3.5 w-3.5" />
                    <span>{scriptFileName ? `已上传：${scriptFileName}` : '上传剧情 / 剧本文件 (.txt/.md)'}</span>
                  </button>
                </div>
              </div>
              <textarea
                id="simple-synopsis"
                rows={3}
                value={synopsisInput}
                onChange={(e) => setSynopsisInput(e.target.value)}
                placeholder="用几句话描述你的故事、人物与核心冲突..."
                className="w-full rounded-lg border border-zinc-200 bg-white px-3 py-2 text-xs text-zinc-900 leading-relaxed focus:border-zinc-900 focus:outline-none"
              />
            </div>

            {/* Optional Full Script Textarea (shown when uploaded or user wants to paste full script) */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <label htmlFor="simple-script" className="text-xs font-medium text-zinc-600">
                  完整剧情 / 剧本原文（可选，上传后自动填入，拆场时忠实遵循原文）
                </label>
                {scriptDraftInput && (
                  <button
                    type="button"
                    onClick={() => {
                      setScriptDraftInput('');
                      setScriptFileName('');
                    }}
                    className="text-[11px] text-zinc-400 hover:text-zinc-700"
                  >
                    清空原文
                  </button>
                )}
              </div>
              <textarea
                id="simple-script"
                rows={scriptDraftInput ? 6 : 2}
                value={scriptDraftInput}
                onChange={(e) => setScriptDraftInput(e.target.value)}
                placeholder="可直接粘贴完整剧本或点击上方「上传剧情 / 剧本文件」导入..."
                className="w-full rounded-lg border border-zinc-200 bg-zinc-50/60 px-3 py-2 text-xs text-zinc-800 leading-relaxed focus:bg-white focus:border-zinc-900 focus:outline-none"
              />
            </div>

            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-1">
              <div className="text-xs text-zinc-500">
                {pipelineBusy
                  ? pipelineProgress
                  : '将依次运行 AI 筹备解析（角色与资产建档）与本集物理拆场，全部结果与专业模式实时同步。'}
              </div>
              <button
                type="submit"
                disabled={pipelineBusy}
                className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-lg bg-zinc-900 text-sm font-medium text-white hover:bg-zinc-800 disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                {pipelineBusy ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Sparkles className="h-4 w-4 text-[#FDBA74]" />
                )}
                <span>{pipelineBusy ? '正在执行 AI 拆场...' : '第 1 步：生成总纲、资产与拆场'}</span>
              </button>
            </div>
          </form>
        </section>
      )}

      {/* Step 1: Script & Scene Review */}
      {scenes.length > 0 && episode && (
        <section className="rounded-xl border border-zinc-200 bg-white p-5 sm:p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-bold text-zinc-900 flex items-center gap-2">
                <FileText className="h-4 w-4 text-[#C2410C]" />
                <span>第 1 步：剧本与拆场审核（共 {scenes.length} 场）</span>
                {project.assets.length > 0 && (
                  <span className="px-2 py-0.5 rounded bg-emerald-50 border border-emerald-200 text-[11px] font-medium text-emerald-700">
                    已提取 {project.assets.length} 项资产
                  </span>
                )}
              </h2>
              <p className="text-xs text-zinc-500 mt-0.5">
                可直接原地修改各场标题、戏剧目标与剧本段落；所有修改会同步到专业模式。
              </p>
            </div>
            <button
              type="button"
              onClick={() => setStoryExpanded((v) => !v)}
              className="text-xs font-medium text-zinc-600 hover:text-zinc-900"
            >
              {storyExpanded ? '收起场次详情' : '展开查看/修改'}
            </button>
          </div>

          {episode.inputScript.trim() && (
            <div className="rounded-lg border border-zinc-200 bg-zinc-50/70 px-3.5 py-2.5 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-zinc-700">
                  {episode.id} 本集剧本原文（{episode.inputScript.trim().length} 字）
                </span>
                <button
                  type="button"
                  onClick={() => setScriptPreviewExpanded((v) => !v)}
                  className="text-[11px] font-medium text-zinc-600 hover:text-zinc-900"
                >
                  {scriptPreviewExpanded ? '收起原文' : '查看原文'}
                </button>
              </div>
              {scriptPreviewExpanded && (
                <pre className="whitespace-pre-wrap font-sans text-xs text-zinc-700 leading-relaxed max-h-60 overflow-y-auto border-t border-zinc-200 pt-2">
                  {episode.inputScript}
                </pre>
              )}
            </div>
          )}

          {storyExpanded && (
            <div className="space-y-3">
              {scenes.map((sc) => (
                <div
                  key={sc.id}
                  className="rounded-lg border border-zinc-200 bg-zinc-50/70 p-3.5 space-y-2"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-xs font-semibold text-[#C2410C]">{sc.id}</span>
                      <input
                        type="text"
                        value={sc.title}
                        onChange={(e) => {
                          const val = e.target.value;
                          onUpdateProject((prev) => ({
                            ...prev,
                            episodes: prev.episodes.map((ep) =>
                              ep.id === episode.id
                                ? {
                                    ...ep,
                                    scenes: ep.scenes.map((item) =>
                                      item.id === sc.id ? { ...item, title: val } : item
                                    ),
                                  }
                                : ep
                            ),
                          }));
                        }}
                        className="rounded border border-transparent hover:border-zinc-300 focus:border-zinc-900 bg-transparent focus:bg-white px-1.5 py-0.5 text-xs font-semibold text-zinc-900 focus:outline-none"
                      />
                    </div>
                    <span className="text-[11px] text-zinc-500">
                      {sc.intExt} · {sc.timeOfDay} · {sc.weather}
                    </span>
                  </div>
                  <input
                    type="text"
                    value={sc.dramaticGoal}
                    onChange={(e) => {
                      const val = e.target.value;
                      onUpdateProject((prev) => ({
                        ...prev,
                        episodes: prev.episodes.map((ep) =>
                          ep.id === episode.id
                            ? {
                                ...ep,
                                scenes: ep.scenes.map((item) =>
                                  item.id === sc.id ? { ...item, dramaticGoal: val } : item
                                ),
                              }
                            : ep
                        ),
                      }));
                    }}
                    placeholder="本场戏剧目标..."
                    className="w-full rounded border border-zinc-200 bg-white px-2.5 py-1 text-xs text-zinc-700 focus:border-zinc-900 focus:outline-none"
                  />
                  <textarea
                    rows={3}
                    value={sc.scriptSegment}
                    onChange={(e) => {
                      const val = e.target.value;
                      onUpdateProject((prev) => ({
                        ...prev,
                        episodes: prev.episodes.map((ep) =>
                          ep.id === episode.id
                            ? {
                                ...ep,
                                scenes: ep.scenes.map((item) =>
                                  item.id === sc.id ? { ...item, scriptSegment: val } : item
                                ),
                              }
                            : ep
                        ),
                      }));
                    }}
                    className="w-full rounded border border-zinc-200 bg-white px-2.5 py-1.5 text-xs text-zinc-900 leading-relaxed focus:border-zinc-900 focus:outline-none"
                  />
                </div>
              ))}
            </div>
          )}

          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-2 border-t border-zinc-100">
            <span className="text-xs text-zinc-500">
              {pipelineBusy ? pipelineProgress : '确认场次无误后，可补充提取资产或直接进入分镜生成。'}
            </span>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                disabled={pipelineBusy}
                onClick={onRegenerateScenes}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-zinc-200 bg-white text-xs font-medium text-zinc-700 hover:bg-zinc-50 disabled:opacity-50"
              >
                <RefreshCw className="h-3.5 w-3.5 text-[#C2410C]" />
                <span>重新拆场</span>
              </button>
              <button
                type="button"
                disabled={pipelineBusy}
                onClick={onRunPrepAssets}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md bg-zinc-900 text-white text-xs font-medium hover:bg-zinc-800 disabled:opacity-50"
              >
                <Sparkles className="h-3.5 w-3.5 text-[#FDBA74]" />
                <span>{project.assets.length > 0 ? '补充提取角色与资产' : '第 2 步：提取角色与场景资产'}</span>
              </button>
            </div>
          </div>
        </section>
      )}

      {/* Step 2: Assets & Reference Images */}
      {project.assets.length > 0 && (
        <section className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-bold text-zinc-900 flex items-center gap-2">
                <ImageIcon className="h-4 w-4 text-[#C2410C]" />
                <span>第 2 步：角色、场景与道具参考图（{project.assets.length} 项）</span>
                {allAssetsGenerated && (
                  <span className="px-2 py-0.5 rounded bg-emerald-50 border border-emerald-200 text-[11px] font-medium text-emerald-700">
                    全部已配图
                  </span>
                )}
              </h2>
              <p className="text-xs text-zinc-500 mt-0.5">
                可上传本地参考图、复制生图 Prompt，或在桌面端直接通过 YoYo 画布一键生图。
              </p>
            </div>
            <div className="flex items-center gap-2">
              {onBatchGenerateAssetsInCanvas && (
                <button
                  type="button"
                  disabled={canvasBusy}
                  onClick={onBatchGenerateAssetsInCanvas}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-zinc-900 text-white text-xs font-medium hover:bg-zinc-800 disabled:opacity-50"
                >
                  <Zap className="h-3.5 w-3.5 text-[#FBBF24]" />
                  <span>批量画布生图</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => setAssetsExpanded((v) => !v)}
                className="text-xs font-medium text-zinc-600 hover:text-zinc-900"
              >
                {assetsExpanded ? '收起资产卡片' : '展开资产卡片'}
              </button>
            </div>
          </div>

          {assetsExpanded && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {project.assets.map((asset) => {
                const imgSrc = asset.referenceImageUrl;
                const imgPrompt =
                  asset.imagePrompt || synthesizeAssetImagePrompt(project, asset);
                const isCopied = copiedKey === `ast-${asset.id}`;
                const isGenerating = generatingAssetIds.has(asset.id);
                const isUploading = uploadingAssetId === asset.id;

                return (
                  <div
                    key={asset.id}
                    className="rounded-xl border border-zinc-200 bg-white p-4 space-y-3 flex flex-col"
                  >
                    <div className="flex items-start gap-3">
                      <div
                        className={`w-28 shrink-0 rounded-lg overflow-hidden border border-zinc-200 ${
                          imgSrc ? 'cursor-zoom-in' : ''
                        }`}
                        onClick={() => {
                          if (imgSrc) setPreviewImage({ src: imgSrc, title: `${asset.code} · ${asset.name}` });
                        }}
                      >
                        <ResilientImage
                          src={imgSrc}
                          alt={asset.name}
                          title={asset.name}
                          subtitle={ASSET_TYPE_LABELS[asset.type]}
                          aspectClass="aspect-square"
                        />
                      </div>

                      <div className="min-w-0 flex-1 space-y-1.5">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="font-mono text-[11px] font-bold text-[#C2410C]">
                            {asset.code}
                          </span>
                          <span className="text-sm font-semibold text-zinc-900 truncate">
                            {asset.name}
                          </span>
                          <span className="px-1.5 py-0.5 rounded bg-zinc-100 text-[10px] text-zinc-600">
                            {ASSET_TYPE_LABELS[asset.type]}
                          </span>
                        </div>
                        <p className="text-xs text-zinc-500 line-clamp-2">{asset.summary}</p>
                        <div className="flex flex-wrap items-center gap-1.5 pt-1">
                          <label className="inline-flex items-center gap-1 px-2 py-1 rounded border border-zinc-200 bg-white text-[11px] font-medium text-zinc-700 hover:bg-zinc-50 cursor-pointer">
                            <Upload className="h-3 w-3" />
                            <span>{isUploading ? '上传中...' : '上传参考图'}</span>
                            <input
                              type="file"
                              accept="image/*"
                              className="hidden"
                              disabled={isUploading}
                              onChange={(e) => {
                                const file = e.target.files?.[0];
                                e.target.value = '';
                                if (file) void handleUploadAssetImage(asset, file);
                              }}
                            />
                          </label>
                          {onGenerateAssetInCanvas && (
                            <button
                              type="button"
                              disabled={canvasBusy || isGenerating}
                              onClick={() => onGenerateAssetInCanvas(asset)}
                              className="inline-flex items-center gap-1 px-2 py-1 rounded bg-[#C2410C] text-white text-[11px] font-medium hover:bg-[#9A3412] disabled:opacity-60"
                            >
                              {isGenerating ? (
                                <>
                                  <Loader2 className="h-3 w-3 animate-spin" />
                                  <span>生图中</span>
                                </>
                              ) : (
                                <>
                                  <Sparkles className="h-3 w-3" />
                                  <span>{imgSrc ? '重新生图' : '画布生图'}</span>
                                </>
                              )}
                            </button>
                          )}
                        </div>
                      </div>
                    </div>

                    {onAdoptAssetCandidate && (
                      <CanvasCandidateStrip
                        candidates={canvasCandidates[asset.id] ?? []}
                        primaryNodeId={project.canvasBinding?.assetNodeMap[asset.id]}
                        disabled={canvasBusy}
                        onSelect={(cand) => onAdoptAssetCandidate(asset.id, cand)}
                      />
                    )}

                    <div className="rounded-md bg-zinc-50 border border-zinc-200/80 p-2.5 space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11px] font-medium text-zinc-500">生图 Prompt</span>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              const fresh = synthesizeAssetImagePrompt(project, asset);
                              onUpdateProject((prev) => ({
                                ...prev,
                                assets: prev.assets.map((a) =>
                                  a.id === asset.id ? { ...a, imagePrompt: fresh } : a
                                ),
                              }));
                              onNotify(`已重新合成「${asset.name}」生图 Prompt`);
                            }}
                            className="inline-flex items-center gap-1 text-[11px] font-medium text-zinc-600 hover:text-zinc-900"
                          >
                            <RefreshCw className="h-3 w-3" />
                            <span>重合成</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => copyText(`ast-${asset.id}`, imgPrompt, `${asset.name} 生图 Prompt`)}
                            className="inline-flex items-center gap-1 text-[11px] font-medium text-[#C2410C] hover:underline"
                          >
                            {isCopied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                            <span>{isCopied ? '已复制' : '复制'}</span>
                          </button>
                        </div>
                      </div>
                      <textarea
                        rows={3}
                        value={imgPrompt}
                        onChange={(e) => {
                          const val = e.target.value;
                          onUpdateProject((prev) => ({
                            ...prev,
                            assets: prev.assets.map((a) =>
                              a.id === asset.id ? { ...a, imagePrompt: val } : a
                            ),
                          }));
                        }}
                        className="w-full bg-transparent text-xs text-zinc-800 leading-relaxed focus:outline-none resize-none"
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {renderStoryboardActionBar()}
        </section>
      )}

      {/* If scenes exist but no assets yet, still offer storyboard bar */}
      {scenes.length > 0 && project.assets.length === 0 && renderStoryboardActionBar()}

      {/* Step 3: Shots & Video Prompts */}
      {shots.length > 0 && episode && (
        <section className="space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-bold text-zinc-900 flex items-center gap-2">
                <Film className="h-4 w-4 text-[#C2410C]" />
                <span>第 3 步：逐镜头视频 Prompt 清单（{shots.length} 镜）</span>
              </h2>
              <p className="text-xs text-zinc-500 mt-0.5">
                切换目标视频模型平台即可复制适配后的提示词，或在桌面端直接通过画布出片。
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {onBatchGenerateShotsInCanvas && (
                <button
                  type="button"
                  disabled={canvasBusy}
                  onClick={() => setConfirmBatchVideoOpen(true)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-zinc-900 text-white text-xs font-medium hover:bg-zinc-800 disabled:opacity-50"
                >
                  <Zap className="h-3.5 w-3.5 text-[#FBBF24]" />
                  <span>批量画布拍未出片镜头</span>
                </button>
              )}
              <label htmlFor="simple-provider-select" className="text-xs text-zinc-500">
                目标平台：
              </label>
              <select
                id="simple-provider-select"
                value={providerId}
                onChange={(e) => {
                  const nextId = e.target.value;
                  onUpdateProject((prev) => ({ ...prev, preferredProviderId: nextId }), false);
                }}
                className="rounded-md border border-zinc-200 bg-white px-2.5 py-1.5 text-xs font-medium text-zinc-900"
              >
                {VIDEO_PROVIDER_ADAPTERS.map((ad) => (
                  <option key={ad.config.id} value={ad.config.id}>
                    {ad.config.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="space-y-3">
            {shots.map((shot, idx) => {
              const scene = scenes.find((s) => s.id === shot.sceneId);
              const startSec = shots
                .slice(0, idx)
                .reduce((sum, s) => sum + (s.durationSec || 0), 0);
              const endSec = startSec + (shot.durationSec || 0);
              const activeVer = getActivePromptVersion(shot);
              const adaptation = activeVer
                ? providerAdapter.adaptPrompt({
                    project,
                    shot,
                    promptVersion: activeVer,
                    cartridge: activeCartridge,
                  })
                : null;
              const adaptedPrompt = adaptation?.adaptedPrompt ?? '';
              const chinesePrompt = adaptation?.chinesePrompt;
              const hasUntranslatedZh =
                providerId === 'minimax_h3' &&
                Boolean(adaptedPrompt) &&
                hasUntranslatedH3Chinese(adaptedPrompt);
              const isCopied = copiedKey === `shot-${shot.id}`;
              const linkedAssets = shot.linkedAssetIds
                .map((id) => project.assets.find((a) => a.id === id))
                .filter((a): a is Asset => Boolean(a));
              const videoTakes = getShotVideoTakes(episode, shot.id);
              const activeTake = getActiveShotVideoTake(episode, shot);
              const isGenerating = generatingShotIds.has(shot.id);

              return (
                <div
                  key={shot.id}
                  className="rounded-xl border border-zinc-200 bg-white p-4 space-y-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-mono text-xs font-bold text-[#C2410C]">{shot.code}</span>
                      <span className="text-sm font-semibold text-zinc-900">{shot.title}</span>
                      {scene && <span className="text-xs text-zinc-500">· {scene.title}</span>}
                    </div>
                    <div className="flex items-center gap-2 text-xs text-zinc-500 font-mono">
                      <span>{shot.shotScale}</span>
                      <span>·</span>
                      <span>{shot.cameraMovement}</span>
                      <span>·</span>
                      <span>
                        {startSec}-{endSec}s（{shot.durationSec}s）
                      </span>
                    </div>
                  </div>

                  <p className="text-xs text-zinc-700 leading-relaxed">{shot.action}</p>

                  {shot.dialogue?.trim() && (
                    <p className="text-xs text-zinc-800 bg-amber-50/70 border border-amber-200/70 rounded px-2.5 py-1.5 leading-relaxed">
                      <span className="font-semibold text-amber-900 mr-1">对白：</span>
                      「{shot.dialogue.trim()}」
                    </p>
                  )}

                  {linkedAssets.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-[11px] text-zinc-500">参考资产：</span>
                      {linkedAssets.map((la) => (
                        <span
                          key={la.id}
                          className="px-2 py-0.5 rounded bg-zinc-100 text-[11px] text-zinc-700"
                        >
                          {la.name}
                        </span>
                      ))}
                    </div>
                  )}

                  <div className="rounded-md bg-zinc-50 border border-zinc-200/80 p-3 space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-[11px] font-medium text-zinc-500">
                        {providerAdapter.config.name} 视频 Prompt
                      </span>
                      <div className="flex flex-wrap items-center gap-1.5">
                        {onGenerateShotInCanvas && (
                          <button
                            type="button"
                            disabled={canvasBusy || isGenerating}
                            onClick={() => onGenerateShotInCanvas(shot, providerId)}
                            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded text-[11px] font-medium transition-colors disabled:opacity-60 ${
                              isGenerating
                                ? 'bg-amber-600 text-white cursor-wait'
                                : activeTake?.videoUrl
                                  ? 'border border-teal-700 bg-teal-50 text-teal-800 hover:bg-teal-100'
                                  : 'bg-[#C2410C] text-white hover:bg-[#9A3412]'
                            }`}
                          >
                            {isGenerating ? (
                              <>
                                <Loader2 className="h-3 w-3 animate-spin" />
                                <span>视频生成中</span>
                              </>
                            ) : (
                              <>
                                <Clapperboard className="h-3 w-3" />
                                <span>{activeTake?.videoUrl ? '重拍一版' : '画布拍视频'}</span>
                              </>
                            )}
                          </button>
                        )}
                        {hasUntranslatedZh && onTranslateH3Prompts && (
                          <button
                            type="button"
                            disabled={translatingH3}
                            onClick={() => onTranslateH3Prompts([shot.id], true, false)}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded text-[11px] font-medium border border-amber-300 bg-amber-50 text-amber-800 hover:bg-amber-100 disabled:opacity-60"
                          >
                            {translatingH3 ? (
                              <Loader2 className="h-3 w-3 animate-spin" />
                            ) : (
                              <RefreshCw className="h-3 w-3" />
                            )}
                            <span>{translatingH3 ? '编译中' : '译为纯英文'}</span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() =>
                            copyText(`shot-${shot.id}`, adaptedPrompt, `${shot.code} 视频 Prompt`)
                          }
                          className="inline-flex items-center gap-1 px-2 py-1 rounded text-[11px] font-medium text-[#C2410C] hover:underline"
                        >
                          {isCopied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                          <span>{isCopied ? '已复制' : '复制 Prompt'}</span>
                        </button>
                      </div>
                    </div>
                    {chinesePrompt && adaptedPrompt ? (
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                        <div className="rounded border border-zinc-200 bg-white p-3 space-y-1.5">
                          <div className="text-[11px] font-semibold text-zinc-700">
                            英文交付 Prompt（复制 / 画布出片实际使用）
                          </div>
                          {hasUntranslatedZh && (
                            <div className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded px-2 py-1">
                              {translatingH3
                                ? '正在自动编译纯英文 H3 Prompt…'
                                : '当前为中文兜底预览（未命中纯英文缓存，可点上方「译为纯英文」重试）'}
                            </div>
                          )}
                          <p className="text-xs text-zinc-800 whitespace-pre-wrap leading-relaxed font-mono">
                            {adaptedPrompt}
                          </p>
                        </div>
                        <div className="rounded border border-zinc-200/80 bg-zinc-100/60 p-3 space-y-1.5">
                          <div className="text-[11px] font-semibold text-zinc-600">
                            中文对照 Prompt（方便核对镜头内容）
                          </div>
                          <p className="text-xs text-zinc-700 whitespace-pre-wrap leading-relaxed">
                            {chinesePrompt}
                          </p>
                        </div>
                      </div>
                    ) : (
                      <p className="text-xs text-zinc-800 whitespace-pre-wrap leading-relaxed font-mono">
                        {adaptedPrompt || '（尚未编译 Prompt，请点击上方补全或切回专业模式编译）'}
                      </p>
                    )}
                  </div>

                  {videoTakes.length > 0 && (
                    <div className="space-y-2 pt-1">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-[11px] font-medium text-zinc-500">
                          已出片预览（共 {videoTakes.length} 版）
                        </span>
                        {videoTakes.length > 1 && onSelectShotTake && (
                          <div className="flex flex-wrap items-center gap-1">
                            {videoTakes.map((tk, tIdx) => {
                              const selected = activeTake?.id === tk.id;
                              return (
                                <button
                                  key={tk.id}
                                  type="button"
                                  onClick={() => tk.nodeId && onSelectShotTake(shot.id, tk.nodeId)}
                                  className={`px-2 py-0.5 rounded text-[11px] font-medium border ${
                                    selected
                                      ? 'border-zinc-900 bg-zinc-900 text-white'
                                      : 'border-zinc-200 bg-white text-zinc-600 hover:text-zinc-900'
                                  }`}
                                >
                                  Take {tIdx + 1}
                                </button>
                              );
                            })}
                          </div>
                        )}
                      </div>
                      {activeTake?.videoUrl && (
                        <video
                          key={activeTake.storageKey || activeTake.videoUrl}
                          src={activeTake.videoUrl}
                          controls
                          preload="metadata"
                          className="w-full max-h-[260px] rounded bg-black object-contain"
                        />
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* Step 4: Final Video Merge (Desktop) */}
      {shots.length >= 2 && onMergeFinalVideo && (
        <section className="rounded-xl border border-zinc-200 bg-white p-5 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-bold text-zinc-900 flex items-center gap-2">
                <Clapperboard className="h-4 w-4 text-[#C2410C]" />
                <span>第 4 步：最终成片合成</span>
              </h2>
              <p className="text-xs text-zinc-500 mt-0.5">
                按分镜顺序将各镜头已选 Take 拼接为完整成片并落库。
              </p>
            </div>
            <button
              type="button"
              disabled={canvasBusy || readyVideoShots.length < 2}
              onClick={handleMergeClick}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-zinc-900 text-xs font-medium text-white hover:bg-zinc-800 disabled:opacity-40 shrink-0"
            >
              <Clapperboard className="h-3.5 w-3.5" />
              <span>
                {canvasBusy
                  ? '正在合成成片...'
                  : `一键合成全片 (${readyVideoShots.length}/${shots.length} 镜就绪)`}
              </span>
            </button>
          </div>

          <div className="flex flex-wrap gap-1.5">
            {shots.map((sh) => {
              const ready = readyVideoShots.some((item) => item.shot.id === sh.id);
              return (
                <span
                  key={sh.id}
                  className={`px-2 py-1 rounded text-[11px] font-mono border ${
                    ready
                      ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                      : 'border-zinc-200 bg-zinc-50 text-zinc-400'
                  }`}
                >
                  {sh.code} {ready ? '✓' : '待拍'}
                </span>
              );
            })}
          </div>

          {(project.deliverables?.length ?? 0) > 0 && (
            <div className="space-y-3 pt-2 border-t border-zinc-100">
              {project.deliverables!.slice(0, 3).map((deliv) => (
                <div
                  key={deliv.id}
                  className="rounded-lg border border-zinc-200 bg-zinc-50 p-3 space-y-2"
                >
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="font-semibold text-zinc-900">{deliv.title}</span>
                    {deliv.genSize && (
                      <span className="font-mono text-[11px] text-zinc-500">{deliv.genSize}</span>
                    )}
                  </div>
                  {deliv.videoUrl && (
                    <video
                      src={deliv.videoUrl}
                      controls
                      preload="metadata"
                      className="w-full max-h-[340px] rounded bg-black object-contain"
                    />
                  )}
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {/* Batch Video Confirmation Modal */}
      {confirmBatchVideoOpen && onBatchGenerateShotsInCanvas && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-zinc-900/45 p-4"
          role="dialog"
          aria-modal="true"
          onClick={() => setConfirmBatchVideoOpen(false)}
        >
          <div
            className="w-full max-w-sm rounded-xl border border-zinc-200 bg-white p-5 shadow-xl space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="space-y-1.5">
              <h3 className="text-sm font-bold text-zinc-900">是否批量生成未出片视频？</h3>
              <p className="text-xs text-zinc-500 leading-relaxed">
                {pendingVideoShotCount > 0
                  ? `确认后将向画布提交 ${pendingVideoShotCount} 个未出片镜头的视频生成任务（共 ${shots.length} 镜）。`
                  : `当前全部 ${shots.length} 个镜头均已有出片视频。`}
              </p>
            </div>
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmBatchVideoOpen(false)}
                className="px-3 py-1.5 rounded-md border border-zinc-200 bg-white text-xs font-medium text-zinc-600 hover:bg-zinc-50"
              >
                取消
              </button>
              <button
                type="button"
                disabled={canvasBusy || pendingVideoShotCount === 0}
                onClick={() => {
                  setConfirmBatchVideoOpen(false);
                  onBatchGenerateShotsInCanvas(providerId);
                }}
                className="px-3.5 py-1.5 rounded-md bg-zinc-900 text-xs font-medium text-white hover:bg-zinc-800 disabled:opacity-50"
              >
                确认生成
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Image Preview Lightbox */}
      {previewImage && (
        <div
          className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4"
          onClick={() => setPreviewImage(null)}
        >
          <div
            className="max-w-4xl w-full bg-white rounded-xl overflow-hidden shadow-2xl border border-zinc-200"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between px-4 py-2.5 border-b border-zinc-200">
              <span className="text-sm font-medium text-zinc-900">{previewImage.title}</span>
              <button
                type="button"
                onClick={() => setPreviewImage(null)}
                className="text-xs text-zinc-500 hover:text-zinc-900 px-2 py-1 rounded"
              >
                关闭
              </button>
            </div>
            <div className="bg-zinc-900 flex items-center justify-center p-3">
              <img
                src={previewImage.src}
                alt={previewImage.title}
                className="max-h-[75vh] w-auto object-contain rounded"
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
