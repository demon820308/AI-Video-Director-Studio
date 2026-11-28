import { useRef, useState } from 'react';
import { convertFileSrc, isTauri } from '@tauri-apps/api/core';
import {
  Sparkles,
  Copy,
  Check,
  Upload,
  Download,
  SlidersHorizontal,
  Film,
  FileText,
  Trash2,
  Image as ImageIcon,
  Plus,
  Layers,
  ExternalLink,
  Clapperboard,
  Zap,
  CheckCircle2,
  Loader2,
  Lock,
  RefreshCw,
} from 'lucide-react';
import type { Asset, AssetType, Project } from '../types/studio';
import type { CanvasCandidate } from '../lib/yoyoCanvasClient';
import { getActivePromptVersion, synthesizeAssetImagePrompt } from '../engine/promptEngine';
import { readUploadedScriptFile, summarizeScriptSynopsis } from '../engine/studioGeneration';
import {
  VIDEO_PROVIDER_ADAPTERS,
  getProviderAdapter,
  loadPreferredProviderId,
  savePreferredProviderId,
} from '../providers/providerRegistry';
import { storageAdapter } from '../lib/storageAdapter';
import { ResilientImage } from './ResilientImage';

interface SimpleStudioViewProps {
  project: Project;
  aiConfigured: boolean;
  pipelineBusy: boolean;
  pipelineProgress: string;
  canvasBusy?: boolean;
  canvasCandidates?: Record<string, CanvasCandidate[]>;
  generatingShotIds?: Set<string>;
  onSyncToCanvas?: () => void;
  onOpenInCanvas?: (focusNodeId?: string) => void;
  onGenerateAssetInCanvas?: (assetId: string) => void;
  onBatchGenerateAssetsInCanvas?: () => void;
  onAdoptAssetCandidate?: (assetId: string, candidate: CanvasCandidate) => void;
  onGenerateShotInCanvas?: (shotId: string) => void;
  onBatchGenerateShotsInCanvas?: () => void;
  onSelectShotTake?: (shotId: string, nodeId: string) => void;
  onMergeFinalVideo?: () => void;
  onRunOneClick: (draftInput: {
    title: string;
    synopsis: string;
    scriptDraft?: string;
    genre: string;
    targetDurationSec: number;
    aspectRatio: Project['aspectRatio'];
    visualStyle: string;
    maxClipDurationSec: number;
    createNewProject: boolean;
  }) => void;
  onRegenerateStoryPipeline?: () => void;
  onGenerateAssetsPipeline?: () => void;
  onGenerateShotsPipeline?: () => void;
  onUpdateProject: (updater: (prev: Project) => Project, logSummary?: string) => void;
  onOpenSettings: () => void;
  onSwitchToPro: () => void;
  onExportMarkdown: (providerId: string) => void;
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
    genre: '科幻悬疑短片',
    targetDurationSec: 60,
    aspectRatio: '2.39:1' as const,
    visualStyle: '35mm 电影胶片质感，深海冷蓝与琥珀暖光强对比',
    synopsis: '一名深海潜水员在海底沉船废墟中，发现一座仍在规律闪烁的旧时代琥珀色信标，靠近后竟听见自己失踪多年的搭档在无线电里呼救。',
  },
  {
    label: '国风产品宣传',
    title: '青瓷茶韵',
    genre: '国风产品宣传片',
    targetDurationSec: 30,
    aspectRatio: '16:9' as const,
    visualStyle: '东方极简美学，柔和自然窗光，高质感微距实拍',
    synopsis: '清晨薄雾的江南茶室里，制茶师将沸水注入手工青瓷壶，茶烟袅袅升起，镜头从茶叶舒展微距缓缓拉远到窗外竹林。',
  },
  {
    label: '治愈日常 Vlog',
    title: '周末面包店',
    genre: '治愈日常 Vlog',
    targetDurationSec: 45,
    aspectRatio: '9:16' as const,
    visualStyle: '日系暖调胶片感，柔和晨光，轻快生活气息',
    synopsis: '早晨六点的街角面包店，刚出炉的可颂冒着热气，年轻店主把木牌翻成营业中，第一缕阳光照在玻璃橱窗上。',
  },
];

export function SimpleStudioView({
  project,
  aiConfigured,
  pipelineBusy,
  pipelineProgress,
  canvasBusy = false,
  canvasCandidates = {},
  generatingShotIds = new Set(),
  onSyncToCanvas,
  onOpenInCanvas,
  onGenerateAssetInCanvas,
  onBatchGenerateAssetsInCanvas,
  onAdoptAssetCandidate,
  onGenerateShotInCanvas,
  onBatchGenerateShotsInCanvas,
  onSelectShotTake,
  onMergeFinalVideo,
  onRunOneClick,
  onRegenerateStoryPipeline,
  onGenerateAssetsPipeline,
  onGenerateShotsPipeline,
  onUpdateProject,
  onOpenSettings,
  onSwitchToPro,
  onExportMarkdown,
  onNotify,
}: SimpleStudioViewProps) {
  const isEmptyProject = project.shots.length === 0;
  const hasGeneratedStory =
    project.stage === 'scene_breakdown' ||
    project.assets.length > 0 ||
    project.shots.length > 0 ||
    project.scenes.length > 1 ||
    (project.scenes[0] && project.scenes[0].title !== '开场主场景');
  const [composerOpen, setComposerOpen] = useState(isEmptyProject && !hasGeneratedStory);
  const [storyReviewExpanded, setStoryReviewExpanded] = useState(true);
  const [createNewMode, setCreateNewMode] = useState(false);

  const [titleInput, setTitleInput] = useState(isEmptyProject ? project.title : '');
  const [synopsisInput, setSynopsisInput] = useState(isEmptyProject ? project.synopsis : '');
  const [scriptDraftInput, setScriptDraftInput] = useState(
    isEmptyProject ? project.story.scriptDraft : ''
  );
  const [scriptFileName, setScriptFileName] = useState('');
  const scriptFileRef = useRef<HTMLInputElement | null>(null);
  const [genreInput, setGenreInput] = useState(project.genre || '科幻悬疑短片');
  const [durationInput, setDurationInput] = useState<number>(project.targetDurationSec || 60);
  const [aspectInput, setAspectInput] = useState<Project['aspectRatio']>(project.aspectRatio);
  const [styleInput, setStyleInput] = useState(project.visualStyle);
  const [maxClipInput, setMaxClipInput] = useState<number>(project.maxClipDurationSec ?? 8);

  const [providerId, setProviderId] = useState<string>(() => loadPreferredProviderId());
  const updateProviderId = (nextId: string) => {
    setProviderId(nextId);
    savePreferredProviderId(nextId);
  };
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [uploadingAssetId, setUploadingAssetId] = useState<string | null>(null);
  const [previewImage, setPreviewImage] = useState<{ src: string; title: string } | null>(null);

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

  const handleUploadAssetImage = async (asset: Asset, file: File) => {
    setUploadingAssetId(asset.id);
    try {
      const imported = await storageAdapter.importAssetFile(project.id, file);
      onUpdateProject(
        (prev) => ({
          ...prev,
          assets: prev.assets.map((a) =>
            a.id === asset.id
              ? {
                  ...a,
                  referenceImageUrl: imported.assetUrl,
                  referenceStorageKey: imported.storageKey,
                  updatedAt: new Date().toISOString(),
                }
              : a
          ),
        }),
        `为资产 ${asset.name} 上传参考图`
      );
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

  const handleUploadScriptFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const parsed = await readUploadedScriptFile(file);
      setScriptDraftInput(parsed.content);
      setScriptFileName(file.name);
      if (!titleInput.trim() && parsed.title) {
        setTitleInput(parsed.title);
      }
      onNotify(`已导入剧本《${file.name}》（${parsed.content.length} 字），将忠实按原剧本拆场。`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '读取剧本文件失败');
    }
  };

  const handleSubmitPipeline = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanScript = scriptDraftInput.trim();
    const effectiveSynopsis =
      synopsisInput.trim() || (cleanScript ? summarizeScriptSynopsis(cleanScript) : '');
    if (!effectiveSynopsis && !cleanScript) {
      onNotify('请上传自有剧本，或写几句话创意让 AI 自由发挥。');
      return;
    }
    onRunOneClick({
      title: titleInput.trim() || effectiveSynopsis.slice(0, 12),
      synopsis: effectiveSynopsis,
      scriptDraft: cleanScript || undefined,
      genre: genreInput.trim() || 'AI 创意短片',
      targetDurationSec: Math.min(3600, Math.max(10, Number(durationInput) || 60)),
      aspectRatio: aspectInput,
      visualStyle: styleInput.trim() || '自然写实电影质感',
      maxClipDurationSec: Math.min(30, Math.max(2, Number(maxClipInput) || 8)),
      createNewProject: createNewMode,
    });
  };

  const providerAdapter = getProviderAdapter(providerId);

  return (
    <div className="max-w-[1100px] mx-auto px-4 sm:px-6 lg:px-8 py-7 space-y-7">
      {/* Top Action Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-2xl font-bold tracking-tight text-[#111827]">{project.title}</h1>
            <span className="px-2 py-0.5 rounded bg-[#EEF1F5] text-[11px] font-medium text-[#475569]">
              {project.aspectRatio}
            </span>
          </div>
          <p className="text-sm text-[#64748B] mt-1 line-clamp-2">{project.synopsis}</p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={handleStartNewIdea}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-md border border-[#DCE1E8] bg-white text-xs font-medium text-[#111827] hover:bg-[#F8FAFC]"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>写个新创意</span>
          </button>
          {onSyncToCanvas && !isEmptyProject && (
            <button
              type="button"
              disabled={canvasBusy}
              onClick={onSyncToCanvas}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-md border border-[#DCE1E8] bg-white text-xs font-medium text-[#111827] hover:bg-[#F8FAFC] disabled:opacity-50"
            >
              <Layers className="h-3.5 w-3.5 text-[#C2410C]" />
              <span>{project.canvasBinding?.canvasProjectId ? '增量同步画布' : '同步到画布'}</span>
            </button>
          )}
          {!isEmptyProject && (
            <button
              type="button"
              onClick={() => onExportMarkdown(providerId)}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-md border border-[#DCE1E8] bg-white text-xs font-medium text-[#111827] hover:bg-[#F8FAFC]"
            >
              <Download className="h-3.5 w-3.5" />
              <span>导出全部 Prompt</span>
            </button>
          )}
          <button
            type="button"
            onClick={onOpenSettings}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-md border border-[#DCE1E8] bg-white text-xs font-medium text-[#334155] hover:text-[#111827] hover:bg-[#F8FAFC]"
          >
            <SlidersHorizontal className="h-3.5 w-3.5 text-[#64748B]" />
            <span>模型设置</span>
            <span
              className={`h-1.5 w-1.5 rounded-full ${aiConfigured ? 'bg-[#16A34A]' : 'bg-[#EA580C]'}`}
              title={aiConfigured ? 'AI 模型已就绪' : 'AI 模型未配置'}
            />
          </button>
          <button
            type="button"
            onClick={onSwitchToPro}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-md border border-[#DCE1E8] bg-[#FAFBFD] text-xs font-medium text-[#475569] hover:text-[#111827]"
          >
            <SlidersHorizontal className="h-3.5 w-3.5" />
            <span>切换专业导演模式</span>
          </button>
        </div>
      </div>

      {/* One-Click Idea Composer */}
      {(composerOpen || (isEmptyProject && !hasGeneratedStory)) && (
        <section className="rounded-xl border border-[#E2E8F0] bg-white p-6 space-y-4">
          <div className="flex items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-bold text-[#111827]">
                {createNewMode ? '新建创意：一句话生成全片资产与分镜 Prompt' : '一句话想法 → 一键生成全片'}
              </h2>
              <p className="text-xs text-[#64748B] mt-0.5">
                写下你想拍的画面或故事，系统自动帮你拆出「角色/场景生图 Prompt」和「逐镜头视频 Prompt」。
              </p>
            </div>
            {!isEmptyProject && (
              <button
                type="button"
                onClick={() => {
                  setComposerOpen(false);
                  setCreateNewMode(false);
                }}
                className="text-xs text-[#64748B] hover:text-[#111827]"
              >
                收起
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs text-[#64748B]">试试灵感示例：</span>
            {IDEA_PRESETS.map((preset) => (
              <button
                key={preset.label}
                type="button"
                onClick={() => {
                  setTitleInput(preset.title);
                  setSynopsisInput(preset.synopsis);
                  setGenreInput(preset.genre);
                  setDurationInput(preset.targetDurationSec);
                  setAspectInput(preset.aspectRatio);
                  setStyleInput(preset.visualStyle);
                }}
                className="px-2.5 py-1 rounded-full bg-[#F1F5F9] hover:bg-[#E2E8F0] text-xs text-[#334155] transition-colors"
              >
                {preset.label}
              </button>
            ))}
          </div>

          <form onSubmit={handleSubmitPipeline} className="space-y-4">
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label htmlFor="simple-synopsis" className="block text-xs font-medium text-[#334155]">
                  {scriptDraftInput.trim()
                    ? '补充一句话看点（选填 · 已载入自有剧本）'
                    : '核心创意与故事梗概（未上传剧本时，AI 将据此自由发挥编写剧情）'}
                </label>
                <div className="flex items-center gap-2">
                  <input
                    ref={scriptFileRef}
                    type="file"
                    accept=".txt,.md,.markdown,.fountain,.srt,.csv,text/plain,text/markdown"
                    onChange={(e) => void handleUploadScriptFile(e)}
                    className="hidden"
                  />
                  <button
                    type="button"
                    onClick={() => scriptFileRef.current?.click()}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-[#DCE1E8] bg-[#FAFBFD] text-xs font-medium text-[#111827] hover:bg-[#F1F5F9]"
                  >
                    <Upload className="h-3.5 w-3.5 text-[#C2410C]" />
                    <span>上传剧本 (.txt / .md)</span>
                  </button>
                </div>
              </div>

              {scriptDraftInput.trim() && (
                <div className="rounded-lg border border-[#BBF7D0] bg-[#F0FDF4] p-3 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 text-xs font-medium text-[#166534]">
                      <FileText className="h-3.5 w-3.5 shrink-0" />
                      <span>
                        已载入自有剧本{scriptFileName ? `《${scriptFileName}》` : ''}（{scriptDraftInput.trim().length} 字）· 拆场将严守原剧本内容
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setScriptDraftInput('');
                        setScriptFileName('');
                      }}
                      className="inline-flex items-center gap-1 text-xs text-[#64748B] hover:text-[#DC2626]"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      <span>移除剧本</span>
                    </button>
                  </div>
                  <textarea
                    rows={4}
                    value={scriptDraftInput}
                    onChange={(e) => setScriptDraftInput(e.target.value)}
                    aria-label="自有剧本正文"
                    className="w-full rounded-md border border-[#DCE1E8] bg-white px-3 py-2 text-xs text-[#111827] leading-relaxed focus:border-[#18181B] focus:outline-none"
                  />
                </div>
              )}

              <textarea
                id="simple-synopsis"
                rows={3}
                value={synopsisInput}
                onChange={(e) => setSynopsisInput(e.target.value)}
                placeholder={
                  scriptDraftInput.trim()
                    ? '可选补充一句核心基调或看点；留空将直接按上方自有剧本拆解...'
                    : '例如：雨夜街角面馆，深夜打烊前走进一位浑身湿透却提着干爽旧皮箱的陌生客人...（不传剧本时 AI 会围绕创意自由发挥）'
                }
                className="w-full rounded-lg border border-[#DCE1E8] bg-[#FAFBFD] px-3.5 py-2.5 text-sm text-[#111827] placeholder:text-[#94A3B8] focus:border-[#18181B] focus:bg-white focus:outline-none"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              <div>
                <label htmlFor="simple-title" className="block text-xs text-[#64748B] mb-1">
                  片名（可留空自动生成）
                </label>
                <input
                  id="simple-title"
                  type="text"
                  value={titleInput}
                  onChange={(e) => setTitleInput(e.target.value)}
                  placeholder="例如：雨夜面馆"
                  className="w-full rounded-md border border-[#DCE1E8] bg-[#FAFBFD] px-3 py-1.5 text-xs text-[#111827] focus:border-[#18181B] focus:bg-white focus:outline-none"
                />
              </div>
              <div>
                <label htmlFor="simple-genre" className="block text-xs text-[#64748B] mb-1">
                  影片类型
                </label>
                <input
                  id="simple-genre"
                  type="text"
                  value={genreInput}
                  onChange={(e) => setGenreInput(e.target.value)}
                  placeholder="例如：科幻悬疑 / 商业宣传 / 竖屏短剧"
                  className="w-full rounded-md border border-[#DCE1E8] bg-[#FAFBFD] px-3 py-1.5 text-xs text-[#111827] focus:border-[#18181B] focus:bg-white focus:outline-none"
                />
              </div>
              <div>
                <label htmlFor="simple-aspect" className="block text-xs text-[#64748B] mb-1">
                  画面比例
                </label>
                <select
                  id="simple-aspect"
                  value={aspectInput}
                  onChange={(e) => setAspectInput(e.target.value as Project['aspectRatio'])}
                  className="w-full rounded-md border border-[#DCE1E8] bg-[#FAFBFD] px-3 py-1.5 text-xs text-[#111827]"
                >
                  <option value="16:9">16:9 横屏视频</option>
                  <option value="9:16">9:16 竖屏短视频</option>
                  <option value="2.39:1">2.39:1 电影宽银幕</option>
                  <option value="4:3">4:3 复古画幅</option>
                </select>
              </div>
              <div>
                <label htmlFor="simple-style" className="block text-xs text-[#64748B] mb-1">
                  画面风格
                </label>
                <input
                  id="simple-style"
                  type="text"
                  value={styleInput}
                  onChange={(e) => setStyleInput(e.target.value)}
                  className="w-full rounded-md border border-[#DCE1E8] bg-[#FAFBFD] px-3 py-1.5 text-xs text-[#111827] focus:border-[#18181B] focus:bg-white focus:outline-none"
                />
              </div>
              <div>
                <label htmlFor="simple-duration" className="block text-xs text-[#64748B] mb-1">
                  目标总长（秒）
                </label>
                <input
                  id="simple-duration"
                  type="number"
                  min={10}
                  max={3600}
                  value={durationInput}
                  onChange={(e) => setDurationInput(Number(e.target.value))}
                  className="w-full rounded-md border border-[#DCE1E8] bg-[#FAFBFD] px-3 py-1.5 text-xs font-mono text-[#111827] focus:border-[#18181B] focus:bg-white focus:outline-none"
                />
              </div>
              <div>
                <label htmlFor="simple-max-clip" className="block text-xs text-[#64748B] mb-1">
                  单镜最长（秒）
                </label>
                <input
                  id="simple-max-clip"
                  type="number"
                  min={2}
                  max={30}
                  value={maxClipInput}
                  onChange={(e) => setMaxClipInput(Number(e.target.value))}
                  className="w-full rounded-md border border-[#DCE1E8] bg-[#FAFBFD] px-3 py-1.5 text-xs font-mono text-[#111827] focus:border-[#18181B] focus:bg-white focus:outline-none"
                />
              </div>
            </div>

            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-1">
              {!aiConfigured ? (
                <div className="text-xs text-[#C2410C] flex items-center gap-2">
                  <span>当前未配置可用 AI 模型，点击按钮会先带你去配置。</span>
                  <button
                    type="button"
                    onClick={onOpenSettings}
                    className="underline font-semibold hover:text-[#9A3412]"
                  >
                    现在去配置
                  </button>
                </div>
              ) : (
                <div className="text-xs text-[#16A34A]">
                  {pipelineBusy ? pipelineProgress : 'AI 模型已就绪 · 先生成剧本给您审核，过关后再提取资产'}
                </div>
              )}

              <button
                type="submit"
                disabled={pipelineBusy}
                className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-lg bg-[#18181B] text-sm font-medium text-white hover:bg-[#27272A] disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                <Sparkles className="h-4 w-4" />
                <span>{pipelineBusy ? '正在生成剧本...' : '第 1 步：生成总纲与剧本（待审核）'}</span>
              </button>
            </div>
          </form>
        </section>
      )}

      {/* Section 0: Script & Scene Review Gate */}
      {hasGeneratedStory && project.scenes.length > 0 && (
        <section className="rounded-xl border border-[#E2E8F0] bg-white p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-bold text-[#111827] flex items-center gap-2">
                <FileText className="h-4 w-4 text-[#C2410C]" />
                <span>第 1 步：剧本与拆场审核（共 {project.scenes.length} 场）</span>
                {project.assets.length > 0 ? (
                  <span className="px-2 py-0.5 rounded bg-[#F0FDF4] border border-[#BBF7D0] text-[11px] font-medium text-[#166534]">
                    已审核过关
                  </span>
                ) : (
                  <span className="px-2 py-0.5 rounded bg-[#FFF7ED] border border-[#FED7AA] text-[11px] font-medium text-[#C2410C]">
                    待审核过关
                  </span>
                )}
              </h2>
              <p className="text-xs text-[#64748B] mt-0.5">
                可直接修改各场剧本台词与戏剧目标；不满意可点重生成，确认过关后再提取角色与场景资产。
              </p>
            </div>
            <button
              type="button"
              onClick={() => setStoryReviewExpanded((v) => !v)}
              className="text-xs font-medium text-[#475569] hover:text-[#111827]"
            >
              {storyReviewExpanded ? '收起剧本详情' : '展开查看/修改剧本'}
            </button>
          </div>

          {storyReviewExpanded && (
            <div className="space-y-4">
              <div className="rounded-lg border border-[#ECEEF2] bg-[#FAFBFD] p-3.5 space-y-2">
                <div>
                  <span className="text-[11px] font-semibold text-[#64748B]">一句话梗概（Logline）：</span>
                  <span className="text-xs text-[#111827]">{project.story.logline}</span>
                </div>
                {project.story.themeStatement && (
                  <div>
                    <span className="text-[11px] font-semibold text-[#64748B]">主题与动机：</span>
                    <span className="text-xs text-[#334155]">{project.story.themeStatement}</span>
                  </div>
                )}
                {project.story.beats.length > 0 && (
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-2 pt-1.5">
                    {project.story.beats.map((beat) => (
                      <div key={beat.id} className="rounded border border-[#E2E8F0] bg-white p-2.5">
                        <div className="text-[11px] font-semibold text-[#C2410C]">
                          {beat.act} · {beat.title}
                        </div>
                        <p className="text-[11px] text-[#475569] mt-1 leading-relaxed">{beat.summary}</p>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="space-y-3">
                {project.scenes.map((sc) => (
                  <div
                    key={sc.id}
                    className="rounded-lg border border-[#E2E8F0] bg-[#FAFBFD] p-3.5 space-y-2"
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
                              scenes: prev.scenes.map((item) =>
                                item.id === sc.id ? { ...item, title: val } : item
                              ),
                            }));
                          }}
                          className="rounded border border-transparent hover:border-[#DCE1E8] focus:border-[#18181B] bg-transparent focus:bg-white px-1.5 py-0.5 text-xs font-semibold text-[#111827] focus:outline-none"
                        />
                      </div>
                      <span className="text-[11px] text-[#64748B]">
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
                          scenes: prev.scenes.map((item) =>
                            item.id === sc.id ? { ...item, dramaticGoal: val } : item
                          ),
                        }));
                      }}
                      placeholder="本场戏剧目标..."
                      className="w-full rounded border border-[#E2E8F0] bg-white px-2.5 py-1 text-xs text-[#334155] focus:border-[#18181B] focus:outline-none"
                    />
                    <textarea
                      rows={3}
                      value={sc.scriptSegment}
                      onChange={(e) => {
                        const val = e.target.value;
                        onUpdateProject((prev) => ({
                          ...prev,
                          scenes: prev.scenes.map((item) =>
                            item.id === sc.id ? { ...item, scriptSegment: val } : item
                          ),
                        }));
                      }}
                      className="w-full rounded border border-[#DCE1E8] bg-white px-2.5 py-1.5 text-xs text-[#111827] leading-relaxed focus:border-[#18181B] focus:outline-none"
                    />
                  </div>
                ))}
              </div>
            </div>
          )}

          {(onRegenerateStoryPipeline || onGenerateAssetsPipeline) && (
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-2 border-t border-[#ECEEF2]">
              <div className="text-xs text-[#64748B]">
                {pipelineBusy
                  ? pipelineProgress
                  : project.assets.length === 0
                    ? '请确认上方剧情与台词无误后，再进入资产提取。'
                    : '如需大改剧情，可重生成剧本或修改上方场次后重新提取资产。'}
              </div>
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                {onRegenerateStoryPipeline && (
                  <button
                    type="button"
                    disabled={pipelineBusy}
                    onClick={onRegenerateStoryPipeline}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md border border-[#DCE1E8] bg-white text-xs font-medium text-[#334155] hover:bg-[#F8FAFC] disabled:opacity-50"
                  >
                    <Sparkles className="h-3.5 w-3.5 text-[#C2410C]" />
                    <span>不满意，重生成剧本</span>
                  </button>
                )}
                {onGenerateAssetsPipeline && (
                  <button
                    type="button"
                    disabled={pipelineBusy}
                    onClick={onGenerateAssetsPipeline}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#18181B] text-white text-xs font-medium hover:bg-[#27272A] disabled:opacity-50"
                  >
                    <Check className="h-3.5 w-3.5" />
                    <span>
                      {project.assets.length > 0
                        ? '按当前剧本重新提取资产'
                        : '确认剧本过关，第 2 步：提取角色与场景资产'}
                    </span>
                  </button>
                )}
              </div>
            </div>
          )}
        </section>
      )}

      {/* Section 1: Assets & Image Generation Prompts */}
      {project.assets.length > 0 && (
        <section className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-bold text-[#111827] flex items-center gap-2">
                <ImageIcon className="h-4 w-4 text-[#C2410C]" />
                <span>第 2 步：角色与场景资产（先出图，再拍片）</span>
              </h2>
              <p className="text-xs text-[#64748B] mt-0.5">
                可直接点击「画布生图」自动出图并回填，或进入无限画布多卡抽卡后选定定妆。
              </p>
            </div>
            <div className="flex items-center gap-2">
              {onBatchGenerateAssetsInCanvas && (
                <button
                  type="button"
                  disabled={canvasBusy}
                  onClick={onBatchGenerateAssetsInCanvas}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#18181B] text-white text-xs font-medium hover:bg-[#27272A] disabled:opacity-50"
                >
                  {canvasBusy ? (
                    <Loader2 className="h-3.5 w-3.5 text-[#FBBF24] animate-spin" />
                  ) : (
                    <Zap className="h-3.5 w-3.5 text-[#FBBF24]" />
                  )}
                  <span>{canvasBusy ? '同步提交中...' : '一键画布出未出图资产'}</span>
                </button>
              )}
              <span className="text-xs text-[#64748B] tabular-nums">{project.assets.length} 项资产</span>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {project.assets.map((asset) => {
              const imgPrompt = asset.imagePrompt || synthesizeAssetImagePrompt(project, asset);
              const isCopied = copiedKey === `ast-${asset.id}`;
              return (
                <div
                  key={asset.id}
                  className="rounded-lg border border-[#E2E8F0] bg-white p-4 space-y-3"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-center gap-3 min-w-0">
                      {asset.referenceImageUrl ? (
                        <button
                          type="button"
                          onClick={() =>
                            setPreviewImage({ src: asset.referenceImageUrl!, title: asset.name })
                          }
                          title="点击查看大图"
                          className="shrink-0 rounded-md overflow-hidden border border-[#E2E8F0] hover:border-[#18181B] transition-colors cursor-zoom-in"
                        >
                          <ResilientImage
                            src={asset.referenceImageUrl}
                            alt={asset.name}
                            aspectClass="aspect-video"
                            className="w-24 h-[54px] object-cover"
                          />
                        </button>
                      ) : (
                        <div className="w-24 h-[54px] rounded-md bg-[#F1F5F9] border border-[#E2E8F0] flex items-center justify-center text-[11px] font-mono text-[#64748B] shrink-0">
                          {asset.code}
                        </div>
                      )}
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-semibold text-sm text-[#111827] truncate">
                            {asset.name}
                          </span>
                          <span className="px-1.5 py-0.5 rounded bg-[#F1F5F9] text-[11px] text-[#475569] shrink-0">
                            {ASSET_TYPE_LABELS[asset.type]}
                          </span>
                          <button
                            type="button"
                            onClick={() => {
                              const nextStatus = asset.status === '已锁定' ? '审核中' : '已锁定';
                              onUpdateProject(
                                (prev) => ({
                                  ...prev,
                                  assets: prev.assets.map((a) =>
                                    a.id === asset.id
                                      ? { ...a, status: nextStatus, updatedAt: new Date().toISOString() }
                                      : a
                                  ),
                                }),
                                `将资产 ${asset.code} 切换为「${nextStatus}」`
                              );
                            }}
                            title={
                              asset.status === '已锁定'
                                ? '资产已锁定定版，点击可解除锁定'
                                : '点击锁定资产定版'
                            }
                            className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded border text-[11px] font-medium shrink-0 transition-colors ${
                              asset.status === '已锁定'
                                ? 'border-[#BBF7D0] bg-[#F0FDF4] text-[#15803D] hover:bg-[#DCFCE7]'
                                : 'border-[#E2E8F0] bg-white text-[#64748B] hover:border-[#18181B] hover:text-[#111827]'
                            }`}
                          >
                            <Lock className="h-2.5 w-2.5" />
                            <span>{asset.status === '已锁定' ? '已锁定' : '锁定'}</span>
                          </button>
                        </div>
                        <p className="text-xs text-[#64748B] mt-0.5 line-clamp-2">{asset.summary}</p>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-end gap-1.5 shrink-0">
                      {onGenerateAssetInCanvas && (
                        <button
                          type="button"
                          disabled={canvasBusy}
                          onClick={() => onGenerateAssetInCanvas(asset.id)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md bg-[#18181B] text-[11px] font-medium text-white hover:bg-[#27272A] disabled:opacity-50"
                        >
                          {canvasBusy ? (
                            <Loader2 className="h-3 w-3 text-[#FBBF24] animate-spin" />
                          ) : (
                            <Zap className="h-3 w-3 text-[#FBBF24]" />
                          )}
                          <span>{canvasBusy ? '提交中...' : '画布生图'}</span>
                        </button>
                      )}
                      {onOpenInCanvas && (
                        <button
                          type="button"
                          onClick={() => onOpenInCanvas(project.canvasBinding?.assetNodeMap[asset.id])}
                          className="inline-flex items-center gap-1 px-2 py-1.5 rounded-md border border-[#DCE1E8] bg-white text-[11px] font-medium text-[#334155] hover:bg-[#F8FAFC]"
                          title="拉开无限画布定位到此资产节点"
                        >
                          <ExternalLink className="h-3 w-3" />
                          <span>精修</span>
                        </button>
                      )}
                      <label className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-[#DCE1E8] bg-white text-[11px] font-medium text-[#334155] hover:bg-[#F8FAFC] cursor-pointer">
                        <Upload className="h-3 w-3" />
                        <span>{uploadingAssetId === asset.id ? '上传中' : '传参考图'}</span>
                        <input
                          type="file"
                          accept="image/*"
                          className="hidden"
                          onChange={(e) => {
                            const file = e.target.files?.[0];
                            e.target.value = '';
                            if (file) void handleUploadAssetImage(asset, file);
                          }}
                        />
                      </label>
                    </div>
                  </div>

                  {(canvasCandidates[asset.id]?.length ?? 0) > 1 && onAdoptAssetCandidate && (
                    <div className="flex items-center gap-2 overflow-x-auto pb-1">
                      <span className="text-[11px] text-[#64748B] shrink-0">
                        画布抽卡({canvasCandidates[asset.id].length})：
                      </span>
                      {canvasCandidates[asset.id].map((cand, cIdx) => {
                        const isPrimary = project.canvasBinding?.assetNodeMap[asset.id] === cand.nodeId;
                        const thumbSrc =
                          cand.filePath && isTauri()
                            ? convertFileSrc(cand.filePath)
                            : cand.mediaUrl || '';
                        const label = cand.seq != null ? `#${String(cand.seq).padStart(2, '0')}` : `卡 ${cIdx + 1}`;
                        return (
                          <button
                            key={cand.nodeId}
                            type="button"
                            onClick={() => onAdoptAssetCandidate(asset.id, cand)}
                            title={`设为当前参考图：${cand.title || label}`}
                            className={`inline-flex items-center gap-1.5 px-2 py-1 rounded border text-[11px] shrink-0 ${
                              isPrimary
                                ? 'border-[#16A34A] bg-[#F0FDF4] text-[#166534] font-medium'
                                : 'border-[#DCE1E8] bg-white text-[#475569] hover:border-[#18181B]'
                            }`}
                          >
                            {thumbSrc && (
                              <img
                                src={thumbSrc}
                                alt={label}
                                className="w-8 h-[18px] rounded-xs object-cover border border-[#E2E8F0]"
                              />
                            )}
                            {isPrimary && <CheckCircle2 className="h-3 w-3 shrink-0" />}
                            <span>{label}</span>
                          </button>
                        );
                      })}
                    </div>
                  )}

                  <div className="rounded-md bg-[#FAFBFD] border border-[#ECEEF2] p-2.5 space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-[11px] font-medium text-[#64748B]">资产生图 Prompt</span>
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            const nextPrompt = synthesizeAssetImagePrompt(project, asset);
                            onUpdateProject(
                              (prev) => ({
                                ...prev,
                                assets: prev.assets.map((a) =>
                                  a.id === asset.id ? { ...a, imagePrompt: nextPrompt } : a
                                ),
                              }),
                              `重新合成资产 ${asset.code} 生图提示词`
                            );
                            onNotify(`已按最新规范重新合成《${asset.name}》生图 Prompt`);
                          }}
                          title="按最新资产规范与当前属性重新生成生图 Prompt"
                          className="inline-flex items-center gap-1 whitespace-nowrap shrink-0 px-2 py-1 rounded-md border border-[#FDBA74] bg-[#FFF7ED] text-[11px] font-medium text-[#C2410C] hover:bg-[#FFEDD5]"
                        >
                          <Sparkles className="h-3 w-3 shrink-0" />
                          <span>重新合成提示词</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => copyText(`ast-${asset.id}`, imgPrompt, `${asset.name} 生图 Prompt`)}
                          className="inline-flex items-center gap-1 whitespace-nowrap shrink-0 text-[11px] font-medium text-[#C2410C] hover:underline"
                        >
                          {isCopied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                          <span>{isCopied ? '已复制' : '复制生图 Prompt'}</span>
                        </button>
                      </div>
                    </div>
                    <textarea
                      rows={4}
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
                      className="w-full bg-transparent text-xs text-[#111827] leading-relaxed focus:outline-none resize-none"
                    />
                  </div>
                </div>
              );
            })}
          </div>

          {onGenerateShotsPipeline && (
            <div className="rounded-lg border border-[#E2E8F0] bg-[#FAFBFD] p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="space-y-1">
                <p className="text-xs font-semibold text-[#111827]">
                  资产补全并确认参考图后，再生成分镜与视频 Prompt
                </p>
                <p className="text-xs text-[#64748B]">
                  {pipelineBusy
                    ? pipelineProgress
                    : `当前单镜最长限制为 ${project.maxClipDurationSec ?? 8} 秒，超出动作会自动拆分为多个短镜。`}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <label htmlFor="assets-step-max-clip" className="text-xs text-[#64748B]">
                  单镜上限(秒)：
                </label>
                <input
                  id="assets-step-max-clip"
                  type="number"
                  min={2}
                  max={30}
                  value={project.maxClipDurationSec ?? 8}
                  onChange={(e) => {
                    const sec = Math.min(30, Math.max(2, Number(e.target.value) || 8));
                    onUpdateProject((prev) => ({ ...prev, maxClipDurationSec: sec }));
                  }}
                  className="w-16 rounded-md border border-[#DCE1E8] bg-white px-2 py-1.5 text-xs font-mono text-[#111827]"
                />
                <button
                  type="button"
                  disabled={pipelineBusy}
                  onClick={onGenerateShotsPipeline}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#18181B] text-white text-xs font-medium hover:bg-[#27272A] disabled:opacity-50"
                >
                  <Film className="h-3.5 w-3.5" />
                  <span>
                    {pipelineBusy
                      ? '生成中...'
                      : project.shots.length > 0
                        ? '按当前资产重生成分镜 Prompt'
                        : '第 3 步：基于已定资产生成分镜与视频 Prompt'}
                  </span>
                </button>
              </div>
            </div>
          )}
        </section>
      )}

      {/* Section 2: Shots & Video Generation Prompts */}
      {project.shots.length > 0 && (
        <section className="space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-bold text-[#111827] flex items-center gap-2">
                <Film className="h-4 w-4 text-[#C2410C]" />
                <span>第 3 步：逐镜头视频 Prompt 清单（{project.shots.length} 镜）</span>
              </h2>
              <p className="text-xs text-[#64748B] mt-0.5">
                选择你使用的视频生成平台，直接复制对应 Prompt 去生成视频片段。
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {onBatchGenerateShotsInCanvas && (
                <button
                  type="button"
                  disabled={canvasBusy}
                  onClick={onBatchGenerateShotsInCanvas}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#18181B] text-white text-xs font-medium hover:bg-[#27272A] disabled:opacity-50"
                >
                  <Zap className="h-3.5 w-3.5 text-[#FBBF24]" />
                  <span>批量画布拍未出片镜头</span>
                </button>
              )}
              <label htmlFor="simple-provider-select" className="text-xs text-[#64748B]">
                目标平台：
              </label>
              <select
                id="simple-provider-select"
                value={providerId}
                onChange={(e) => updateProviderId(e.target.value)}
                className="rounded-md border border-[#DCE1E8] bg-white px-2.5 py-1.5 text-xs font-medium text-[#111827]"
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
            {project.shots.map((shot) => {
              const scene = project.scenes.find((s) => s.id === shot.sceneId);
              const activeVer = getActivePromptVersion(shot);
              const adapted = providerAdapter.adaptPrompt({
                project,
                shot,
                masterPrompt: activeVer?.masterPrompt ?? '',
                negativeConstraints: activeVer?.negativeConstraints ?? '',
                continuityConstraints: activeVer?.continuityConstraints ?? '',
              });
              const isCopied = copiedKey === `shot-${shot.id}`;
              const linkedAssets = shot.linkedAssetIds
                .map((id) => project.assets.find((a) => a.id === id))
                .filter((a): a is Asset => Boolean(a));

              return (
                <div
                  key={shot.id}
                  className="rounded-lg border border-[#E2E8F0] bg-white p-4 space-y-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-mono text-xs font-bold text-[#C2410C]">{shot.code}</span>
                      <span className="text-sm font-semibold text-[#111827]">{shot.title}</span>
                      {scene && (
                        <span className="text-xs text-[#64748B]">· {scene.title}</span>
                      )}
                    </div>
                    <div className="flex items-center gap-2 text-xs text-[#64748B] font-mono">
                      <span>{shot.shotScale}</span>
                      <span>·</span>
                      <span>{shot.cameraMovement}</span>
                      <span>·</span>
                      <span>{shot.durationSec}s</span>
                    </div>
                  </div>

                  <p className="text-xs text-[#334155] leading-relaxed">{shot.action}</p>

                  {linkedAssets.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-[11px] text-[#64748B]">参考资产：</span>
                      {linkedAssets.map((la) => (
                        <span
                          key={la.id}
                          className="px-2 py-0.5 rounded bg-[#F1F5F9] text-[11px] text-[#334155]"
                        >
                          {la.name}
                        </span>
                      ))}
                    </div>
                  )}

                  <div className="rounded-md bg-[#FAFBFD] border border-[#ECEEF2] p-3 space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-[11px] font-medium text-[#64748B]">
                        {providerAdapter.config.name} 视频 Prompt
                      </span>
                      <div className="flex flex-wrap items-center gap-1.5">
                        {onGenerateShotInCanvas && (() => {
                          const isGenerating = generatingShotIds.has(shot.id);
                          const hasVideo = Boolean(
                            shot.generatedVideoUrl ||
                              shot.generatedVideoStorageKey ||
                              (shot.takes && shot.takes.length > 0)
                          );
                          return (
                            <button
                              type="button"
                              disabled={canvasBusy || isGenerating}
                              onClick={() => onGenerateShotInCanvas(shot.id)}
                              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded text-[11px] font-medium transition-colors disabled:opacity-70 ${
                                isGenerating
                                  ? 'bg-[#D97706] text-white cursor-wait'
                                  : hasVideo
                                  ? 'border border-[#0F766E] bg-[#F0FDFA] text-[#0F766E] hover:bg-[#CCFBF1]'
                                  : 'bg-[#C2410C] text-white hover:bg-[#9A3412]'
                              }`}
                            >
                              {isGenerating ? (
                                <>
                                  <Loader2 className="h-3 w-3 animate-spin" />
                                  <span>视频生成中</span>
                                </>
                              ) : hasVideo ? (
                                <>
                                  <RefreshCw className="h-3 w-3" />
                                  <span>重新拍视频</span>
                                </>
                              ) : (
                                <>
                                  <Zap className="h-3 w-3" />
                                  <span>画布拍视频</span>
                                </>
                              )}
                            </button>
                          );
                        })()}
                        {onOpenInCanvas && (
                          <button
                            type="button"
                            onClick={() => onOpenInCanvas(project.canvasBinding?.shotNodeMap[shot.id])}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded border border-[#DCE1E8] bg-white text-[11px] font-medium text-[#334155] hover:bg-[#F8FAFC]"
                          >
                            <ExternalLink className="h-3 w-3" />
                            <span>画布精修</span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() =>
                            copyText(`shot-${shot.id}`, adapted.adaptedPrompt, `${shot.code} 视频 Prompt`)
                          }
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-[#18181B] text-[11px] font-medium text-white hover:bg-[#27272A]"
                        >
                          {isCopied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                          <span>{isCopied ? '已复制' : '复制视频 Prompt'}</span>
                        </button>
                      </div>
                    </div>
                    <pre className="text-xs text-[#111827] whitespace-pre-wrap font-sans leading-relaxed">
                      {adapted.adaptedPrompt}
                    </pre>
                  </div>

                  {(shot.generatedVideoUrl || (shot.takes && shot.takes.length > 0)) && (
                    <div className="rounded-md border border-[#E2E8F0] bg-[#FAFBFD] p-3 space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-[11px] font-medium text-[#166534]">
                          已出片预览{(shot.takes?.length ?? 0) > 1 ? `（共 ${shot.takes?.length} 个 Take）` : ''}
                        </span>
                        {(shot.takes?.length ?? 0) > 1 && onSelectShotTake && (
                          <div className="flex flex-wrap items-center gap-1">
                            {shot.takes!.map((tk, idx) => {
                              const active = (shot.selectedTakeNodeId || shot.takes![0]?.nodeId) === tk.nodeId;
                              return (
                                <button
                                  key={tk.nodeId}
                                  type="button"
                                  onClick={() => onSelectShotTake(shot.id, tk.nodeId)}
                                  className={`px-2 py-0.5 rounded text-[11px] border ${
                                    active
                                      ? 'border-[#16A34A] bg-[#F0FDF4] text-[#166534] font-medium'
                                      : 'border-[#DCE1E8] bg-white text-[#475569]'
                                  }`}
                                >
                                  Take {idx + 1}
                                </button>
                              );
                            })}
                          </div>
                        )}
                      </div>
                      {shot.generatedVideoUrl && (
                        <video
                          src={shot.generatedVideoUrl}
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

          {onGenerateShotsPipeline && (
            <div className="rounded-lg border border-[#E2E8F0] bg-[#FAFBFD] p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="space-y-1">
                <p className="text-xs font-semibold text-[#111827]">
                  资产补全并确认参考图后，再生成分镜与视频 Prompt
                </p>
                <p className="text-xs text-[#64748B]">
                  {pipelineBusy
                    ? pipelineProgress
                    : `当前单镜最长限制为 ${project.maxClipDurationSec ?? 8} 秒，超出动作会自动拆分为多个短镜。`}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <label htmlFor="assets-step-max-clip" className="text-xs text-[#64748B]">
                  单镜上限(秒)：
                </label>
                <input
                  id="assets-step-max-clip"
                  type="number"
                  min={2}
                  max={30}
                  value={project.maxClipDurationSec ?? 8}
                  onChange={(e) => {
                    const sec = Math.min(30, Math.max(2, Number(e.target.value) || 8));
                    onUpdateProject((prev) => ({ ...prev, maxClipDurationSec: sec }));
                  }}
                  className="w-16 rounded-md border border-[#DCE1E8] bg-white px-2 py-1.5 text-xs font-mono text-[#111827]"
                />
                <button
                  type="button"
                  disabled={pipelineBusy}
                  onClick={onGenerateShotsPipeline}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#18181B] text-white text-xs font-medium hover:bg-[#27272A] disabled:opacity-50"
                >
                  <Film className="h-3.5 w-3.5" />
                  <span>
                    {pipelineBusy
                      ? '生成中...'
                      : project.shots.length > 0
                        ? '按当前资产重生成分镜 Prompt'
                        : '第 3 步：基于已定资产生成分镜与视频 Prompt'}
                  </span>
                </button>
              </div>
            </div>
          )}
        </section>
      )}

      {/* Section 3: Final Video Deliverables & Assembly */}
      {project.shots.length >= 2 && onMergeFinalVideo && (
        <section className="rounded-xl border border-[#E2E8F0] bg-white p-5 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-bold text-[#111827] flex items-center gap-2">
                <Clapperboard className="h-4 w-4 text-[#C2410C]" />
                <span>第 3 步：最终成片合成与版本管理</span>
              </h2>
              <p className="text-xs text-[#64748B] mt-0.5">
                按分镜顺序将各镜头选定 Take 通过画布 ffmpeg 统一分辨率与音轨，一键合成完整成片并双边落库。
              </p>
            </div>
            <button
              type="button"
              disabled={canvasBusy || project.shots.filter((s) => s.generatedVideoUrl).length < 2}
              onClick={onMergeFinalVideo}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#18181B] text-xs font-medium text-white hover:bg-[#27272A] disabled:opacity-40 shrink-0"
            >
              <Clapperboard className="h-3.5 w-3.5" />
              <span>
                {canvasBusy
                  ? '正在合成成片...'
                  : `一键合成全片 (${project.shots.filter((s) => s.generatedVideoUrl).length}/${project.shots.length} 镜就绪)`}
              </span>
            </button>
          </div>

          <div className="flex flex-wrap gap-1.5">
            {project.shots.map((sh) => (
              <span
                key={sh.id}
                className={`px-2 py-1 rounded text-[11px] font-mono border ${
                  sh.generatedVideoUrl
                    ? 'border-[#BBF7D0] bg-[#F0FDF4] text-[#166534]'
                    : 'border-[#E2E8F0] bg-[#F8FAFC] text-[#94A3B8]'
                }`}
              >
                {sh.code} {sh.generatedVideoUrl ? '✓' : '待拍'}
              </span>
            ))}
          </div>

          {(project.deliverables?.length ?? 0) > 0 && (
            <div className="space-y-3 pt-2 border-t border-[#ECEEF2]">
              {project.deliverables!.slice(0, 3).map((deliv) => (
                <div key={deliv.id} className="rounded-lg border border-[#E2E8F0] bg-[#FAFBFD] p-3 space-y-2">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <div className="flex items-center gap-2">
                      <span className="font-semibold text-[#111827]">{deliv.title}</span>
                      {deliv.genSize && (
                        <span className="font-mono text-[11px] text-[#64748B]">{deliv.genSize}</span>
                      )}
                    </div>
                    {deliv.canvasNodeId && onOpenInCanvas && (
                      <button
                        type="button"
                        onClick={() => onOpenInCanvas(deliv.canvasNodeId)}
                        className="inline-flex items-center gap-1 text-[11px] text-[#C2410C] hover:underline"
                      >
                        <ExternalLink className="h-3 w-3" />
                        <span>在画布查看/配乐</span>
                      </button>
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

      {previewImage && (
        <div
          className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4"
          onClick={() => setPreviewImage(null)}
        >
          <div
            className="max-w-4xl w-full bg-white rounded-xl overflow-hidden shadow-2xl border border-[#E2E8F0]"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between px-4 py-2.5 border-b border-[#E2E8F0]">
              <span className="text-sm font-medium text-[#111827]">{previewImage.title}</span>
              <button
                type="button"
                onClick={() => setPreviewImage(null)}
                className="text-xs text-[#64748B] hover:text-[#111827] px-2 py-1 rounded"
              >
                关闭
              </button>
            </div>
            <div className="bg-[#111827] flex items-center justify-center p-3">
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
