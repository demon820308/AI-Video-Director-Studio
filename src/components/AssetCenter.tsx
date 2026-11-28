import { useMemo, useState } from 'react';
import { Plus, Lock, Unlock, Upload, Trash2, ArrowUpRight, Sparkles, Copy, Check } from 'lucide-react';
import type {
  Asset,
  AssetStatus,
  AssetType,
  MediaConfig,
  MediaGenerationJob,
  Project,
} from '../types/studio';
import { ResilientImage } from './ResilientImage';
import { storageAdapter } from '../lib/storageAdapter';
import { DEFAULT_MEDIA_CONFIG, type MediaGenSubmitInput } from '../lib/mediaClient';
import { synthesizeAssetImagePrompt } from '../engine/promptEngine';

interface AssetCenterProps {
  project: Project;
  genBusy?: boolean;
  mediaJobs?: MediaGenerationJob[];
  mediaConfig?: MediaConfig;
  onGenerateMedia?: (req: MediaGenSubmitInput) => Promise<void>;
  onGenerateAssets?: () => void;
  onUpdateProject: (updater: (prev: Project) => Project, logSummary?: string) => void;
  onJumpToShot: (shotId: string) => void;
}

const ASSET_TYPE_LABELS: Record<AssetType, string> = {
  character: '角色',
  location: '场景',
  prop: '道具',
  wardrobe: '服装与造型',
  visual_ref: '视觉参考',
};

const ASSET_DEFAULT_FIELDS: Record<AssetType, string[]> = {
  character: ['身份年龄', '外观特征', '服装', '标志配件', '表演与姿态'],
  location: ['空间布局', '时间天气', '光线特征', '环境细节'],
  prop: ['外观材质', '尺寸规格', '标记细节', '持有与状态'],
  wardrobe: ['主套装', '变体状态', '适用场景'],
  visual_ref: ['风格参考', '摄影参考', '色彩参考'],
};

const ASSET_CODE_PREFIX: Record<AssetType, string> = {
  character: 'CHR',
  location: 'LOC',
  prop: 'PRP',
  wardrobe: 'WRD',
  visual_ref: 'VRF',
};

export function AssetCenter({
  project,
  genBusy = false,
  mediaJobs = [],
  mediaConfig = DEFAULT_MEDIA_CONFIG,
  onGenerateMedia,
  onGenerateAssets,
  onUpdateProject,
  onJumpToShot,
}: AssetCenterProps) {
  const [typeFilter, setTypeFilter] = useState<'all' | AssetType>('all');
  const [selectedId, setSelectedId] = useState<string>(project.assets[0]?.id ?? '');
  const [creating, setCreating] = useState(false);
  const [uploadingImage, setUploadingImage] = useState(false);
  const [uploadError, setUploadError] = useState('');
  const [copiedPrompt, setCopiedPrompt] = useState(false);

  // Create form state
  const [newName, setNewName] = useState('');
  const [newType, setNewType] = useState<AssetType>('character');
  const [newSummary, setNewSummary] = useState('');
  const [newTags, setNewTags] = useState('');
  const [formError, setFormError] = useState('');

  const filteredAssets = useMemo(() => {
    if (typeFilter === 'all') return project.assets;
    return project.assets.filter((a) => a.type === typeFilter);
  }, [project.assets, typeFilter]);

  const activeAsset =
    project.assets.find((a) => a.id === selectedId) ?? filteredAssets[0] ?? null;

  const references = useMemo(() => {
    if (!activeAsset) return { scenes: [], shots: [] };
    return {
      scenes: project.scenes.filter(
        (s) =>
          s.locationAssetId === activeAsset.id || s.referencedAssetIds.includes(activeAsset.id)
      ),
      shots: project.shots.filter((sh) => sh.linkedAssetIds.includes(activeAsset.id)),
    };
  }, [activeAsset, project.scenes, project.shots]);

  const handleCreateAsset = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim() || !newSummary.trim()) {
      setFormError('请填写资产名称与基础描述。');
      return;
    }
    setFormError('');
    const countOfType = project.assets.filter((a) => a.type === newType).length + 1;
    const code = `${ASSET_CODE_PREFIX[newType]}-${String(countOfType).padStart(2, '0')}`;
    const attrs: Record<string, string> = {};
    for (const field of ASSET_DEFAULT_FIELDS[newType]) {
      attrs[field] = '';
    }
    const created: Asset = {
      id: `ast-${Date.now().toString(36)}`,
      code,
      name: newName.trim(),
      type: newType,
      version: 1,
      status: '草稿',
      tags: newTags
        .split(/[,，/\s]+/)
        .map((t) => t.trim())
        .filter(Boolean),
      summary: newSummary.trim(),
      attributes: attrs,
      attachments: [],
      updatedAt: new Date().toISOString(),
    };
    onUpdateProject(
      (prev) => ({ ...prev, assets: [...prev.assets, created] }),
      `新增${ASSET_TYPE_LABELS[newType]}资产 ${created.code} · ${created.name}`
    );
    setSelectedId(created.id);
    setCreating(false);
    setNewName('');
    setNewSummary('');
    setNewTags('');
  };

  const updateAsset = (assetId: string, patch: Partial<Asset>, log?: string) => {
    onUpdateProject(
      (prev) => ({
        ...prev,
        assets: prev.assets.map((a) =>
          a.id === assetId ? { ...a, ...patch, updatedAt: new Date().toISOString() } : a
        ),
      }),
      log
    );
  };

  const updateActiveAsset = (patch: Partial<Asset>, log?: string) => {
    if (!activeAsset) return;
    updateAsset(activeAsset.id, patch, log);
  };

  const toggleAssetLock = (asset: Asset) => {
    const nextStatus: AssetStatus = asset.status === '已锁定' ? '审核中' : '已锁定';
    updateAsset(asset.id, { status: nextStatus }, `将资产 ${asset.code} 切换为「${nextStatus}」`);
  };

  const handleImageUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !activeAsset) return;

    const targetAssetId = activeAsset.id;
    const targetAssetCode = activeAsset.code;
    setUploadError('');
    setUploadingImage(true);

    try {
      const imported = await storageAdapter.importAssetFile(project.id, file);
      onUpdateProject(
        (prev) => ({
          ...prev,
          assets: prev.assets.map((a) =>
            a.id === targetAssetId
              ? {
                  ...a,
                  referenceImageUrl: imported.assetUrl,
                  referenceStorageKey: imported.storageKey,
                  attachments: [
                    ...a.attachments,
                    {
                      id: `att-${Date.now().toString(36)}`,
                      name: file.name,
                      url: imported.assetUrl,
                      storageKey: imported.storageKey,
                      kind: 'image' as const,
                      uploadedAt: new Date().toISOString(),
                    },
                  ],
                  updatedAt: new Date().toISOString(),
                }
              : a
          ),
        }),
        `为资产 ${targetAssetCode} 导入参考图 ${file.name}`
      );
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : '导入参考图失败，请重试。');
    } finally {
      setUploadingImage(false);
    }
  };

  const handleDeleteAsset = (asset: Asset) => {
    const remainingAssets = project.assets.filter((a) => a.id !== asset.id);
    const stillReferencedKeys = new Set<string>();
    for (const other of remainingAssets) {
      if (other.referenceStorageKey) stillReferencedKeys.add(other.referenceStorageKey);
      for (const att of other.attachments) {
        if (att.storageKey) stillReferencedKeys.add(att.storageKey);
      }
    }

    const orphanKeys = new Set<string>();
    if (asset.referenceStorageKey && !stillReferencedKeys.has(asset.referenceStorageKey)) {
      orphanKeys.add(asset.referenceStorageKey);
    }
    for (const att of asset.attachments) {
      if (att.storageKey && !stillReferencedKeys.has(att.storageKey)) {
        orphanKeys.add(att.storageKey);
      }
    }

    for (const key of orphanKeys) {
      void storageAdapter.deleteAssetFile(project.id, key).catch(() => {
        // Ignore orphan file cleanup failure on disk
      });
    }

    onUpdateProject(
      (prev) => ({
        ...prev,
        assets: prev.assets.filter((a) => a.id !== asset.id),
      }),
      `删除资产 ${asset.code} · ${asset.name}`
    );
    setSelectedId(remainingAssets[0]?.id ?? '');
  };

  return (
    <div className="max-w-[1280px] mx-auto px-4 sm:px-6 lg:px-8 py-7 space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[#111827]">资产管理中心</h1>
          <p className="text-sm text-[#64748B] mt-1">
            管理角色、场景、道具、服装与视觉参考的唯一事实源；所有资产独立于视频模型适配器，永不被覆盖。
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {onGenerateAssets && (
            <button
              type="button"
              disabled={genBusy}
              onClick={onGenerateAssets}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md border border-[#DCE1E8] bg-white text-[13px] font-medium text-[#111827] hover:bg-[#F8FAFC] disabled:opacity-50 whitespace-nowrap"
            >
              <Sparkles className="h-3.5 w-3.5 text-[#C2410C]" />
              <span>{genBusy ? 'AI 提取中...' : 'AI 从故事提取资产'}</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => setCreating((v) => !v)}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md bg-[#18181B] text-[13px] font-medium text-white hover:bg-[#27272A] whitespace-nowrap self-start sm:self-auto"
          >
            <Plus className="h-4 w-4" />
            <span>{creating ? '取消新增' : '新增资产'}</span>
          </button>
        </div>
      </div>

      {/* Category Filter Tabs */}
      <div className="flex items-center gap-1 p-1 bg-[#EEF1F5] rounded-lg overflow-x-auto w-fit max-w-full">
        <button
          type="button"
          onClick={() => setTypeFilter('all')}
          className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
            typeFilter === 'all' ? 'bg-white text-[#111827] shadow-xs' : 'text-[#475569] hover:text-[#111827]'
          }`}
        >
          全部资产（{project.assets.length}）
        </button>
        {(Object.keys(ASSET_TYPE_LABELS) as AssetType[]).map((type) => {
          const count = project.assets.filter((a) => a.type === type).length;
          return (
            <button
              key={type}
              type="button"
              onClick={() => setTypeFilter(type)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                typeFilter === type
                  ? 'bg-white text-[#111827] shadow-xs'
                  : 'text-[#475569] hover:text-[#111827]'
              }`}
            >
              {ASSET_TYPE_LABELS[type]}（{count}）
            </button>
          );
        })}
      </div>

      {/* Create Asset Form */}
      {creating && (
        <form
          onSubmit={handleCreateAsset}
          className="bg-white border border-[#E2E8F0] rounded-lg p-5 space-y-4"
        >
          <h2 className="text-sm font-semibold text-[#111827]">创建结构化视觉资产</h2>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div>
              <label htmlFor="new-asset-name" className="block text-xs font-medium text-[#475569] mb-1">
                资产名称
              </label>
              <input
                id="new-asset-name"
                type="text"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="例如：旧港口防波堤灯塔"
                className="w-full rounded-md border border-[#DCE1E8] px-3 py-2 text-[13px] focus:border-[#18181B] focus:outline-none"
              />
            </div>
            <div>
              <label htmlFor="new-asset-type" className="block text-xs font-medium text-[#475569] mb-1">
                资产分类
              </label>
              <select
                id="new-asset-type"
                value={newType}
                onChange={(e) => setNewType(e.target.value as AssetType)}
                className="w-full rounded-md border border-[#DCE1E8] bg-white px-3 py-2 text-[13px] focus:border-[#18181B] focus:outline-none"
              >
                {(Object.keys(ASSET_TYPE_LABELS) as AssetType[]).map((t) => (
                  <option key={t} value={t}>
                    {ASSET_TYPE_LABELS[t]}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="new-asset-tags" className="block text-xs font-medium text-[#475569] mb-1">
                标签（逗号分隔）
              </label>
              <input
                id="new-asset-tags"
                type="text"
                value={newTags}
                onChange={(e) => setNewTags(e.target.value)}
                placeholder="例如：外景, 雨夜, 远景"
                className="w-full rounded-md border border-[#DCE1E8] px-3 py-2 text-[13px] focus:border-[#18181B] focus:outline-none"
              />
            </div>
            <div className="md:col-span-3">
              <label htmlFor="new-asset-summary" className="block text-xs font-medium text-[#475569] mb-1">
                核心视觉与设定摘要
              </label>
              <input
                id="new-asset-summary"
                type="text"
                value={newSummary}
                onChange={(e) => setNewSummary(e.target.value)}
                placeholder="描述最核心的外观锚点、材质或空间特征"
                className="w-full rounded-md border border-[#DCE1E8] px-3 py-2 text-[13px] focus:border-[#18181B] focus:outline-none"
              />
            </div>
          </div>
          {formError && <p className="text-xs text-[#DC2626]">{formError}</p>}
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setCreating(false)}
              className="px-3.5 py-1.5 rounded-md border border-[#DCE1E8] text-xs font-medium text-[#475569] hover:bg-[#F8FAFC]"
            >
              取消
            </button>
            <button
              type="submit"
              className="px-4 py-1.5 rounded-md bg-[#18181B] text-xs font-medium text-white hover:bg-[#27272A]"
            >
              保存资产
            </button>
          </div>
        </form>
      )}

      {/* Asset Master-Detail Layout */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <div className="lg:col-span-5 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-1 gap-3">
          {filteredAssets.length === 0 ? (
            <div className="bg-white border border-[#E2E8F0] rounded-lg p-8 text-center text-sm text-[#64748B]">
              该分类下暂无资产，点击右上角「新增资产」开始建档。
            </div>
          ) : (
            filteredAssets.map((asset) => {
              const isSelected = activeAsset?.id === asset.id;
              const shotRefCount = project.shots.filter((sh) =>
                sh.linkedAssetIds.includes(asset.id)
              ).length;
              return (
                <div
                  key={asset.id}
                  role="button"
                  tabIndex={0}
                  onClick={() => setSelectedId(asset.id)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      setSelectedId(asset.id);
                    }
                  }}
                  className={`w-full text-left flex gap-3.5 p-3.5 rounded-lg border transition-colors cursor-pointer ${
                    isSelected
                      ? 'bg-white border-[#18181B] shadow-xs'
                      : 'bg-white border-[#E2E8F0] hover:border-[#CBD5E1]'
                  }`}
                >
                  <div className="w-20 h-20 shrink-0 rounded-md overflow-hidden border border-[#ECEEF2]">
                    <ResilientImage
                      src={asset.referenceImageUrl}
                      alt={asset.name}
                      title={asset.code}
                      aspectClass="w-full h-full"
                    />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-bold text-[#111827] truncate">
                        {asset.name}
                      </span>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <span className="font-mono text-[11px] text-[#64748B]">
                          {asset.code}
                        </span>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            toggleAssetLock(asset);
                          }}
                          title={asset.status === '已锁定' ? '点击解除锁定' : '点击锁定资产'}
                          aria-label={
                            asset.status === '已锁定'
                              ? `解除锁定 ${asset.name}`
                              : `锁定资产 ${asset.name}`
                          }
                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded border text-[11px] font-medium transition-colors ${
                            asset.status === '已锁定'
                              ? 'border-[#BBF7D0] bg-[#F0FDF4] text-[#15803D] hover:bg-[#DCFCE7]'
                              : 'border-[#DCE1E8] bg-white text-[#475569] hover:border-[#18181B] hover:text-[#111827]'
                          }`}
                        >
                          {asset.status === '已锁定' ? (
                            <>
                              <Unlock className="h-3 w-3" />
                              <span>解锁</span>
                            </>
                          ) : (
                            <>
                              <Lock className="h-3 w-3 text-[#16A34A]" />
                              <span>锁定</span>
                            </>
                          )}
                        </button>
                      </div>
                    </div>
                    <div className="mt-0.5 text-xs text-[#64748B] tabular-nums">
                      <span>{ASSET_TYPE_LABELS[asset.type]}</span>
                      <span aria-hidden="true"> · </span>
                      <span className="font-mono">v{asset.version}</span>
                      <span aria-hidden="true"> · </span>
                      <span
                        className={
                          asset.status === '已锁定'
                            ? 'text-[#16A34A] font-medium'
                            : asset.status === '审核中'
                            ? 'text-[#B45309] font-medium'
                            : 'text-[#64748B]'
                        }
                      >
                        {asset.status}
                      </span>
                    </div>
                    <p className="text-xs text-[#475569] mt-1.5 line-clamp-2 leading-relaxed">
                      {asset.summary}
                    </p>
                    <div className="mt-1.5 text-[11px] text-[#94A3B8] tabular-nums">
                      被 {shotRefCount} 个镜头引用
                      {asset.tags.length > 0 ? ` · ${asset.tags.join(' / ')}` : ''}
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* Asset Detail Inspector */}
        <div className="lg:col-span-7 bg-white border border-[#E2E8F0] rounded-lg overflow-hidden">
          {!activeAsset ? (
            <div className="p-10 text-center text-sm text-[#64748B]">请选择左侧任意资产查看或编辑规格。</div>
          ) : (
            <div className="p-6 space-y-6">
              <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4 pb-5 border-b border-[#ECEEF2]">
                <div>
                  <div className="text-xs text-[#64748B] font-mono tabular-nums">
                    {activeAsset.code} · {ASSET_TYPE_LABELS[activeAsset.type]} · v{activeAsset.version}
                  </div>
                  <h2 className="text-xl font-bold text-[#111827] mt-1">{activeAsset.name}</h2>
                  <p className="text-xs text-[#64748B] mt-1">
                    标签：{activeAsset.tags.join(' / ') || '未添加标签'}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => toggleAssetLock(activeAsset)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[#DCE1E8] bg-white text-xs font-medium text-[#111827] hover:bg-[#F8FAFC]"
                  >
                    {activeAsset.status === '已锁定' ? (
                      <>
                        <Unlock className="h-3.5 w-3.5 text-[#64748B]" />
                        <span>解除锁定</span>
                      </>
                    ) : (
                      <>
                        <Lock className="h-3.5 w-3.5 text-[#16A34A]" />
                        <span>锁定资产</span>
                      </>
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={() =>
                      updateActiveAsset(
                        { version: activeAsset.version + 1 },
                        `将资产 ${activeAsset.code} 升级至 v${activeAsset.version + 1}`
                      )
                    }
                    className="px-3 py-1.5 rounded-md border border-[#DCE1E8] bg-white text-xs font-medium text-[#111827] hover:bg-[#F8FAFC] whitespace-nowrap"
                  >
                    发布新版本 (v{activeAsset.version + 1})
                  </button>

                  <button
                    type="button"
                    onClick={() => handleDeleteAsset(activeAsset)}
                    aria-label={`删除资产 ${activeAsset.name}`}
                    className="p-1.5 rounded-md border border-[#DCE1E8] text-[#64748B] hover:text-[#DC2626] hover:border-[#FCA5A5]"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>

              {/* Visual Reference Frame + Upload */}
              <div className="grid grid-cols-1 md:grid-cols-5 gap-5 items-start">
                <div className="md:col-span-2 space-y-2.5">
                  <div className="rounded-md overflow-hidden border border-[#E2E8F0]">
                    <ResilientImage
                      src={activeAsset.referenceImageUrl}
                      alt={`${activeAsset.name} 视觉参考`}
                      title={activeAsset.name}
                      subtitle={activeAsset.code}
                      aspectClass={activeAsset.type === 'character' ? 'aspect-video' : 'aspect-[4/3]'}
                    />
                  </div>
                  <label className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-md border border-[#DCE1E8] bg-[#FAFBFD] text-xs font-medium text-[#334155] hover:bg-[#F1F5F9] cursor-pointer">
                    <Upload className="h-3.5 w-3.5" />
                    <span>{uploadingImage ? '正在导入...' : '替换或上传参考图'}</span>
                    <input
                      type="file"
                      accept="image/*"
                      disabled={uploadingImage}
                      className="sr-only"
                      onChange={handleImageUpload}
                    />
                  </label>
                  {uploadError && <p className="text-xs text-[#DC2626]">{uploadError}</p>}
                </div>

                <div className="md:col-span-3 space-y-3.5">
                  <div>
                    <label htmlFor="asset-summary-edit" className="block text-xs font-medium text-[#475569] mb-1">
                      资产核心说明
                    </label>
                    <textarea
                      id="asset-summary-edit"
                      rows={2}
                      value={activeAsset.summary}
                      onChange={(e) => updateActiveAsset({ summary: e.target.value })}
                      className="w-full rounded-md border border-[#DCE1E8] bg-[#FAFBFD] px-3 py-2 text-[13px] text-[#111827] focus:border-[#18181B] focus:bg-white focus:outline-none"
                    />
                  </div>

                  <div className="rounded-md border border-[#E2E8F0] bg-[#FAFBFD] p-3 space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <label htmlFor="asset-image-prompt" className="text-xs font-medium text-[#334155]">
                        资产生图 Prompt（先生成参考图，再生成视频）
                      </label>
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() =>
                            updateActiveAsset(
                              { imagePrompt: synthesizeAssetImagePrompt(project, activeAsset) },
                              `重新合成资产 ${activeAsset.code} 生图提示词`
                            )
                          }
                          title="按最新资产规范与当前属性重新生成生图 Prompt"
                          className="inline-flex items-center gap-1 whitespace-nowrap shrink-0 px-2.5 py-1 rounded-md border border-[#FDBA74] bg-[#FFF7ED] text-[11px] font-medium text-[#C2410C] hover:bg-[#FFEDD5]"
                        >
                          <Sparkles className="h-3 w-3 shrink-0" />
                          <span>重新合成提示词</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            const text =
                              activeAsset.imagePrompt ||
                              synthesizeAssetImagePrompt(project, activeAsset);
                            void navigator.clipboard.writeText(text).then(() => {
                              setCopiedPrompt(true);
                              setTimeout(() => setCopiedPrompt(false), 1800);
                            });
                          }}
                          className="inline-flex items-center gap-1 text-[11px] font-medium text-[#C2410C] hover:underline"
                        >
                          {copiedPrompt ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                          <span>{copiedPrompt ? '已复制' : '复制生图 Prompt'}</span>
                        </button>
                        {onGenerateMedia && (() => {
                          const activeJob = mediaJobs.find(
                            (j) =>
                              j.targetType === 'asset' &&
                              j.targetId === activeAsset.id &&
                              (j.status === 'queued' || j.status === 'claimed' || j.status === 'running')
                          );
                          return (
                            <button
                              type="button"
                              disabled={Boolean(activeJob)}
                              onClick={() => {
                                const prompt =
                                  activeAsset.imagePrompt?.trim() ||
                                  synthesizeAssetImagePrompt(project, activeAsset);
                                void onGenerateMedia({
                                  projectId: project.id,
                                  targetType: 'asset',
                                  targetId: activeAsset.id,
                                  kind: 'image',
                                  engine: mediaConfig.defaultImageEngine,
                                  prompt,
                                  ratio: '16:9',
                                  refStorageKeys: activeAsset.referenceStorageKey
                                    ? [activeAsset.referenceStorageKey]
                                    : [],
                                  refTitles: activeAsset.referenceStorageKey ? [activeAsset.name] : [],
                                });
                              }}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-[#18181B] text-white text-[11px] font-medium hover:bg-[#27272A] disabled:opacity-50"
                            >
                              <Sparkles className="h-3 w-3" />
                              <span>{activeJob ? '生图中...' : `AI 生成参考图 (${mediaConfig.defaultImageEngine})`}</span>
                            </button>
                          );
                        })()}
                      </div>
                    </div>
                    <textarea
                      id="asset-image-prompt"
                      rows={3}
                      value={
                        activeAsset.imagePrompt ??
                        synthesizeAssetImagePrompt(project, activeAsset)
                      }
                      onChange={(e) => updateActiveAsset({ imagePrompt: e.target.value })}
                      className="w-full rounded border border-[#DCE1E8] bg-white px-2.5 py-1.5 text-xs text-[#111827] leading-relaxed focus:border-[#18181B] focus:outline-none"
                    />
                  </div>

                  {Object.entries(activeAsset.attributes).map(([key, val]) => (
                    <div key={key}>
                      <label
                        htmlFor={`asset-attr-${key}`}
                        className="block text-xs font-medium text-[#475569] mb-1"
                      >
                        {key}
                      </label>
                      <input
                        id={`asset-attr-${key}`}
                        type="text"
                        value={val}
                        onChange={(e) =>
                          updateActiveAsset({
                            attributes: {
                              ...activeAsset.attributes,
                              [key]: e.target.value,
                            },
                          })
                        }
                        className="w-full rounded-md border border-[#DCE1E8] bg-[#FAFBFD] px-3 py-1.5 text-[13px] text-[#111827] focus:border-[#18181B] focus:bg-white focus:outline-none"
                      />
                    </div>
                  ))}
                </div>
              </div>

              {/* Cross-references */}
              <div className="pt-5 border-t border-[#ECEEF2] space-y-3">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-semibold text-[#111827]">资产引用关系追踪</h3>
                  <span className="text-xs text-[#64748B] tabular-nums">
                    {references.scenes.length} 个场景 · {references.shots.length} 个镜头
                  </span>
                </div>

                {references.shots.length === 0 && references.scenes.length === 0 ? (
                  <p className="text-xs text-[#64748B]">该资产尚未在场景或分镜中被引用。</p>
                ) : (
                  <div className="flex flex-wrap gap-2">
                    {references.scenes.map((sc) => (
                      <span
                        key={sc.id}
                        className="text-xs text-[#475569] font-mono bg-[#F8FAFC] border border-[#E2E8F0] px-2.5 py-1 rounded"
                      >
                        {sc.id} {sc.title}
                      </span>
                    ))}
                    {references.shots.map((sh) => (
                      <button
                        key={sh.id}
                        type="button"
                        onClick={() => onJumpToShot(sh.id)}
                        className="inline-flex items-center gap-1 text-xs font-mono text-[#111827] bg-[#FAFBFD] border border-[#DCE1E8] hover:border-[#18181B] px-2.5 py-1 rounded transition-colors"
                      >
                        <span>
                          {sh.code} {sh.title}
                        </span>
                        <ArrowUpRight className="h-3 w-3 text-[#64748B]" />
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
