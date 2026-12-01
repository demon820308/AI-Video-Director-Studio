import React, { useState } from 'react';
import {
  Plus,
  Lock,
  Unlock,
  Upload,
  Trash2,
  X,
  Sparkles,
  CheckCircle2,
  AlertTriangle,
  Eye,
  RefreshCw,
} from 'lucide-react';
import type {
  Asset,
  AssetSpecAuditCheck,
  AssetStateVariant,
  AssetSubPart,
  AssetType,
  AssetVisualFactSheet,
  Project,
  SkillCartridge,
  UnfreezeRecord,
} from '../types/studio';
import { calculateImpactScope } from '../machine/greenlightGate';
import {
  buildManualAuditAndFacts,
  evaluateAssetImageLockGate,
  getAuditDimensionsForAssetType,
  syncAssetSpecsFromVisualFacts,
} from '../machine/assetVisionEngine';
import {
  isCharacterTurnaroundAssetType,
  synthesizeAssetImagePrompt,
} from '../machine/compileEngine';
import { ResilientImage } from './ResilientImage';
import { CanvasCandidateStrip } from './CanvasCandidateStrip';
import type { CanvasCandidate } from '../lib/yoyoCanvasClient';

interface AssetCenterProps {
  project: Project;
  cartridge?: SkillCartridge | null;
  onCreateAsset: (asset: Asset) => void;
  onUpdateAsset: (assetId: string, patch: Partial<Asset>) => void;
  onLockAsset: (assetId: string) => void;
  onUnfreezeAsset: (params: {
    targetType: Exclude<UnfreezeRecord['targetType'], 'cartridge_swap'>;
    targetId: string;
    targetLabel: string;
    reason: string;
  }) => void;
  onDeleteAsset: (assetId: string) => void;
  onInspectAssetImage?: (asset: Asset) => void;
  inspectingAssetIds?: Set<string>;
  onGenerateAssetImage?: (asset: Asset) => void;
  generatingAssetIds?: Set<string>;
  canvasCandidates?: Record<string, CanvasCandidate[]>;
  onAdoptAssetCandidate?: (assetId: string, candidate: CanvasCandidate) => void;
}

const ASSET_TYPE_LABELS: Record<AssetType, string> = {
  character: '角色主体',
  location: '取景场景',
  prop: '核心道具',
  wardrobe: '服装规范',
  visual_ref: '视觉参考',
};

export function AssetCenter({
  project,
  cartridge = null,
  onCreateAsset,
  onUpdateAsset,
  onLockAsset,
  onUnfreezeAsset,
  onDeleteAsset,
  onInspectAssetImage,
  inspectingAssetIds,
  onGenerateAssetImage,
  generatingAssetIds,
  canvasCandidates = {},
  onAdoptAssetCandidate,
}: AssetCenterProps) {
  const [selectedId, setSelectedId] = useState<string>(project.assets[0]?.id ?? '');
  const [typeFilter, setTypeFilter] = useState<'all' | AssetType>('all');
  const [newAttrKey, setNewAttrKey] = useState('');
  const [newAttrVal, setNewAttrVal] = useState('');
  const [lockError, setLockError] = useState('');
  const [manualAuditOpen, setManualAuditOpen] = useState(false);
  const [manualChecksDraft, setManualChecksDraft] = useState<AssetSpecAuditCheck[]>([]);
  const [newStateName, setNewStateName] = useState('');
  const [newStateFacts, setNewStateFacts] = useState('');
  const [newStateTrigger, setNewStateTrigger] = useState('');
  const [newSubName, setNewSubName] = useState('');
  const [newSubRole, setNewSubRole] = useState('');
  const [newSubSpec, setNewSubSpec] = useState('');

  const [unfreezeModalOpen, setUnfreezeModalOpen] = useState(false);
  const [unfreezeReason, setUnfreezeReason] = useState('');

  const filtered = project.assets.filter(
    (a) => typeFilter === 'all' || a.type === typeFilter
  );
  const selected =
    project.assets.find((a) => a.id === selectedId) ?? filtered[0] ?? project.assets[0];

  const isLocked = selected?.status === '已定版';
  const lockGate = selected ? evaluateAssetImageLockGate(selected) : null;

  const handleAddAsset = () => {
    const idx = project.assets.length + 1;
    const type: AssetType = typeFilter === 'all' ? 'prop' : typeFilter;
    const prefix =
      type === 'character'
        ? 'CHR'
        : type === 'location'
        ? 'LOC'
        : type === 'wardrobe'
        ? 'WRD'
        : type === 'visual_ref'
        ? 'REF'
        : 'PRP';
    const isTurnaround = isCharacterTurnaroundAssetType(type);
    const name = `新建${ASSET_TYPE_LABELS[type]} ${idx}`;
    const summary = '填写该资产的外观锚点与物理材质描述';
    const attributes = { 核心特征: '' };
    const created: Asset = {
      id: `asset-${Date.now().toString(36)}`,
      code: `${prefix}-${String(idx).padStart(2, '0')}`,
      name,
      type,
      version: 1,
      status: '草稿',
      referenceAuthority: isTurnaround ? 'character_sheet_ignore_studio_bg' : '',
      humanConfirmed: false,
      tags: [],
      summary,
      imagePrompt: synthesizeAssetImagePrompt(project, {
        name,
        type,
        summary,
        attributes,
      }),
      attributes,
      attachments: [],
      updatedAt: new Date().toISOString(),
    };
    onCreateAsset(created);
    setSelectedId(created.id);
    setLockError('');
    setManualAuditOpen(false);
  };

  const handleUploadImage = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (!selected || isLocked) return;
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        onUpdateAsset(selected.id, {
          referenceImageUrl: reader.result,
          referenceAuthority:
            selected.referenceAuthority || `${selected.code} 上传主参考图（${file.name}）`,
        });
        setLockError('');
        setManualAuditOpen(false);
      }
    };
    reader.readAsDataURL(file);
  };

  const handleTryLock = () => {
    if (!selected) return;
    const gate = evaluateAssetImageLockGate(selected);
    if (!gate.passed) {
      setLockError(`图定版门拦截：${gate.blockers.join('；')}`);
      return;
    }
    setLockError('');
    onLockAsset(selected.id);
  };

  const openManualAudit = (asset: Asset) => {
    const dims = getAuditDimensionsForAssetType(asset.type);
    const existing = asset.imageAudit?.checks ?? [];
    const next = dims.map((dim) => {
      const prev = existing.find((c) => c.dimension === dim);
      return (
        prev ?? {
          dimension: dim,
          expectedSpec: asset.summary || Object.values(asset.attributes).join('；') || '见资产规格',
          observedInImage: '',
          matched: true,
        }
      );
    });
    setManualChecksDraft(next);
    setManualAuditOpen((v) => !v);
  };

  const updateFactField = (
    asset: Asset,
    section: 'characterFacts' | 'locationFacts' | 'propFacts',
    field: string,
    value: string
  ) => {
    const baseFacts: AssetVisualFactSheet = asset.visualFacts ?? {
      factSheetVersion: 1,
      extractedAt: new Date().toISOString(),
      sourceRef: `${asset.code} v${asset.version} 人工实测`,
      sourceImageHash: 'MANUAL',
      factSource: 'manual_measured',
      verifiedDescriptors: [],
    };
    const nextSection = {
      ...((baseFacts[section] as Record<string, string> | undefined) ?? {}),
      [field]: value,
    };
    const nextFacts: AssetVisualFactSheet = {
      ...baseFacts,
      [section]: nextSection,
    };
    onUpdateAsset(asset.id, { visualFacts: nextFacts });
  };

  const handleConfirmUnfreeze = () => {
    if (!selected || !unfreezeReason.trim()) return;
    onUnfreezeAsset({
      targetType: 'asset',
      targetId: selected.id,
      targetLabel: `${selected.code} ${selected.name}`,
      reason: unfreezeReason.trim(),
    });
    setUnfreezeModalOpen(false);
    setUnfreezeReason('');
  };

  const impactList = selected
    ? calculateImpactScope(project, 'asset', selected.id)
    : [];

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
      {/* Left Asset Registry List */}
      <div className="lg:col-span-4 bg-white border border-zinc-200 rounded-lg overflow-hidden flex flex-col">
        <div className="p-3.5 border-b border-zinc-200 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[13px] font-semibold text-zinc-900">
              资产档案库（{project.assets.length}）
            </span>
            <button
              type="button"
              onClick={handleAddAsset}
              className="inline-flex items-center gap-1 h-7 px-2.5 text-[11px] font-medium bg-zinc-900 text-white rounded-md hover:bg-zinc-800"
            >
              <Plus className="w-3.5 h-3.5" />
              新建资产
            </button>
          </div>
          <select
            aria-label="筛选资产类型"
            value={typeFilter}
            onChange={(e) => setTypeFilter(e.target.value as 'all' | AssetType)}
            className="w-full h-8 px-2 text-[12px] bg-zinc-50 border border-zinc-200 rounded-md"
          >
            <option value="all">全部类型</option>
            {(Object.keys(ASSET_TYPE_LABELS) as AssetType[]).map((t) => (
              <option key={t} value={t}>
                {ASSET_TYPE_LABELS[t]}
              </option>
            ))}
          </select>
        </div>

        <div className="divide-y divide-zinc-100 max-h-[68vh] overflow-y-auto">
          {filtered.map((asset) => {
            const active = selected?.id === asset.id;
            return (
              <button
                key={asset.id}
                type="button"
                onClick={() => {
                  setSelectedId(asset.id);
                  setLockError('');
                  setManualAuditOpen(false);
                }}
                className={`w-full text-left p-3 flex items-center gap-3 transition-colors ${
                  active ? 'bg-zinc-100' : 'hover:bg-zinc-50'
                }`}
              >
                <div className="w-12 h-12 rounded border border-zinc-200 overflow-hidden bg-zinc-100 shrink-0">
                  <ResilientImage
                    src={asset.referenceImageUrl}
                    alt={asset.name}
                    title={asset.code}
                    aspectClass="aspect-square"
                    className="w-full h-full"
                  />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-mono text-zinc-500">
                      {asset.code} · {ASSET_TYPE_LABELS[asset.type]}
                    </span>
                    <span
                      className={`text-[11px] font-medium ${
                        asset.status === '已定版'
                          ? 'text-emerald-700'
                          : 'text-[#C2410C]'
                      }`}
                    >
                      {asset.status}
                    </span>
                  </div>
                  <div className="text-[13px] font-medium text-zinc-900 truncate mt-0.5">
                    {asset.name}
                  </div>
                  <div className="text-[11px] text-zinc-500 truncate">
                    {asset.referenceAuthority || '未指定参考权威'}
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Right Asset Detail & Lock/Unfreeze Panel */}
      <div className="lg:col-span-8 bg-white border border-zinc-200 rounded-lg p-5">
        {!selected ? (
          <div className="py-12 text-center text-[13px] text-zinc-500">
            选择左侧资产查看详情或新建资产。
          </div>
        ) : (
          <div className="space-y-5">
            <div className="flex flex-wrap items-start justify-between gap-3 pb-4 border-b border-zinc-200">
              <div>
                <div className="text-[11px] font-mono text-zinc-500">
                  {selected.code} · v{selected.version} · {ASSET_TYPE_LABELS[selected.type]}
                </div>
                <h2 className="text-[16px] font-semibold text-zinc-900 mt-0.5">
                  {selected.name}
                </h2>
                {selected.staleReason && (
                  <div className="mt-1 text-[11px] text-amber-800">{selected.staleReason}</div>
                )}
              </div>

              <div className="flex items-center gap-2">
                {isLocked ? (
                  <button
                    type="button"
                    onClick={() => setUnfreezeModalOpen(true)}
                    className="inline-flex items-center gap-1.5 h-8 px-3 text-[12px] font-medium border border-amber-300 bg-amber-50 text-amber-900 rounded-md hover:bg-amber-100"
                  >
                    <Unlock className="w-3.5 h-3.5" />
                    申请正式解冻
                  </button>
                ) : (
                  <>
                    <button
                      type="button"
                      onClick={handleTryLock}
                      className="inline-flex items-center gap-1.5 h-8 px-3.5 text-[12px] font-medium bg-zinc-900 text-white rounded-md hover:bg-zinc-800"
                    >
                      <Lock className="w-3.5 h-3.5" />
                      人工定版并锁定
                    </button>
                    <button
                      type="button"
                      onClick={() => onDeleteAsset(selected.id)}
                      aria-label="删除未定版资产"
                      className="p-2 text-zinc-400 hover:text-red-600 rounded-md hover:bg-red-50"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </>
                )}
              </div>
            </div>

            {lockError && (
              <div className="text-[12px] text-red-700 bg-red-50 border border-red-200 rounded-md px-3 py-2">
                {lockError}
              </div>
            )}

            <div className="grid grid-cols-1 md:grid-cols-12 gap-5">
              {/* Reference Authority Visual */}
              <div className="md:col-span-5 space-y-3">
                <div className="aspect-[4/3] rounded-md border border-zinc-200 overflow-hidden bg-zinc-100">
                  <ResilientImage
                    src={selected.referenceImageUrl}
                    alt={selected.name}
                    title={`${selected.code} 参考权威`}
                    aspectClass="aspect-[4/3]"
                    className="w-full h-full"
                  />
                </div>
                {!isLocked && (
                  <div className="space-y-1.5">
                    <label className="flex items-center justify-center gap-1.5 h-8 px-3 text-[12px] font-medium border border-zinc-200 rounded-md text-zinc-700 hover:bg-zinc-50 cursor-pointer">
                      <Upload className="w-3.5 h-3.5" />
                      上传本地参考图
                      <input
                        type="file"
                        accept="image/*"
                        onChange={handleUploadImage}
                        className="hidden"
                      />
                    </label>
                    {onGenerateAssetImage && (
                      <button
                        type="button"
                        disabled={generatingAssetIds?.has(selected.id)}
                        onClick={() => onGenerateAssetImage(selected)}
                        className="w-full flex items-center justify-center gap-1.5 h-8 px-3 text-[12px] font-medium rounded-md bg-zinc-900 text-white hover:bg-zinc-800 disabled:opacity-50"
                      >
                        <Sparkles className="w-3.5 h-3.5 text-amber-300" />
                        {generatingAssetIds?.has(selected.id) ? '正在生成参考图…' : 'AI 生成参考图 (ComfyUI/本地)'}
                      </button>
                    )}
                    {onInspectAssetImage && selected.referenceImageUrl && (
                      <button
                        type="button"
                        disabled={inspectingAssetIds?.has(selected.id)}
                        onClick={() => onInspectAssetImage(selected)}
                        className="w-full flex items-center justify-center gap-1.5 h-8 px-3 text-[12px] font-medium rounded-md bg-[#C2410C] text-white hover:bg-[#9A3412] disabled:opacity-50"
                      >
                        <Eye className="w-3.5 h-3.5" />
                        {inspectingAssetIds?.has(selected.id) ? '正在看图对账…' : 'AI 看图对账并提取视觉事实表 (A1/A2)'}
                      </button>
                    )}
                    {selected.referenceImageUrl && (
                      <button
                        type="button"
                        onClick={() => openManualAudit(selected)}
                        className="w-full flex items-center justify-center gap-1.5 h-8 px-3 text-[12px] font-medium rounded-md border border-zinc-200 text-zinc-700 hover:bg-zinc-50"
                      >
                        {manualAuditOpen ? '收起人工逐项对账' : '人工看图逐项对账与实测建表'}
                      </button>
                    )}
                  </div>
                )}
                {!isLocked && onAdoptAssetCandidate && (
                  <CanvasCandidateStrip
                    candidates={canvasCandidates[selected.id] ?? []}
                    primaryNodeId={project.canvasBinding?.assetNodeMap[selected.id]}
                    onSelect={(cand) => onAdoptAssetCandidate(selected.id, cand)}
                  />
                )}
                {/* A1 Image Gate Status */}
                {lockGate && (
                  <div
                    className={`rounded-md border p-2.5 text-[11px] space-y-1.5 ${
                      lockGate.passed
                        ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                        : selected.imageAudit?.status === 'rejected'
                        ? 'border-red-200 bg-red-50 text-red-900'
                        : 'border-amber-200 bg-amber-50 text-amber-900'
                    }`}
                  >
                    <div className="flex items-center gap-1.5 font-semibold">
                      {lockGate.passed ? (
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-700" />
                      ) : (
                        <AlertTriangle className="w-3.5 h-3.5" />
                      )}
                      <span>
                        {lockGate.passed
                          ? 'A1 图定版门已通过（图实一致 · 已备事实表）'
                          : selected.imageAudit?.status === 'rejected'
                          ? 'A1 图定版门拦截（参考图偏离规格）'
                          : 'A1 图定版门待通过'}
                      </span>
                    </div>
                    {!lockGate.passed && (
                      <ul className="list-disc pl-4 space-y-0.5">
                        {lockGate.blockers.map((b, i) => (
                          <li key={i}>{b}</li>
                        ))}
                      </ul>
                    )}
                    {!isLocked && !lockGate.passed && selected.visualFacts && (
                      <button
                        type="button"
                        onClick={() => {
                          const synced = syncAssetSpecsFromVisualFacts(selected);
                          onUpdateAsset(selected.id, synced);
                          setLockError('');
                        }}
                        className="inline-flex items-center gap-1 mt-1 px-2 py-1 rounded bg-white border border-zinc-300 text-[11px] font-medium text-zinc-800 hover:bg-zinc-50"
                      >
                        <RefreshCw className="w-3 h-3" />
                        按图实测同步文字规格（修规格使图实一致）
                      </button>
                    )}
                  </div>
                )}

                {manualAuditOpen && !isLocked && (
                  <div className="rounded-md border border-zinc-200 bg-zinc-50 p-2.5 space-y-2 text-[11px]">
                    <div className="font-semibold text-zinc-800">人工逐项图实对账</div>
                    {manualChecksDraft.map((chk, i) => (
                      <div key={chk.dimension} className="bg-white border border-zinc-200 rounded p-2 space-y-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-medium text-zinc-800">{chk.dimension}</span>
                          <label className="inline-flex items-center gap-1 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={chk.matched}
                              onChange={(e) => {
                                const next = [...manualChecksDraft];
                                next[i] = { ...chk, matched: e.target.checked };
                                setManualChecksDraft(next);
                              }}
                            />
                            <span>{chk.matched ? '图实一致' : '偏离规格'}</span>
                          </label>
                        </div>
                        <input
                          type="text"
                          value={chk.observedInImage}
                          placeholder={`填写图中实测的${chk.dimension}...`}
                          onChange={(e) => {
                            const next = [...manualChecksDraft];
                            next[i] = { ...chk, observedInImage: e.target.value };
                            setManualChecksDraft(next);
                          }}
                          className="w-full h-7 px-2 border border-zinc-200 rounded"
                        />
                      </div>
                    ))}
                    <button
                      type="button"
                      onClick={() => {
                        const res = buildManualAuditAndFacts({
                          asset: selected,
                          checks: manualChecksDraft,
                          visualFacts: {
                            factSource: 'manual_measured',
                            characterFacts: selected.visualFacts?.characterFacts,
                            locationFacts: selected.visualFacts?.locationFacts,
                            propFacts: selected.visualFacts?.propFacts,
                          },
                        });
                        onUpdateAsset(selected.id, {
                          imageAudit: res.imageAudit,
                          visualFacts: res.visualFacts,
                        });
                        setManualAuditOpen(false);
                      }}
                      className="w-full h-7 rounded bg-zinc-900 text-white font-medium"
                    >
                      保存逐项对账结果
                    </button>
                  </div>
                )}

                <div className="text-[11px] text-zinc-500">
                  被下游引用范围：{impactList.length} 处（定版后以定版图与视觉事实表为唯一事实源）
                </div>
              </div>

              {/* Fields */}
              <div className="md:col-span-7 space-y-3">
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[11px] font-medium text-zinc-600 mb-1">
                      资产名称
                    </label>
                    <input
                      type="text"
                      disabled={isLocked}
                      value={selected.name}
                      onChange={(e) => onUpdateAsset(selected.id, { name: e.target.value })}
                      className="w-full h-9 px-3 text-[13px] border border-zinc-200 rounded-md disabled:bg-zinc-50 disabled:text-zinc-600"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-zinc-600 mb-1">
                      资产类型
                    </label>
                    <select
                      disabled={isLocked}
                      value={selected.type}
                      onChange={(e) => {
                        const nextType = e.target.value as AssetType;
                        const nextTurnaround = isCharacterTurnaroundAssetType(nextType);
                        onUpdateAsset(selected.id, {
                          type: nextType,
                          ...(nextTurnaround && !selected.referenceAuthority.trim()
                            ? { referenceAuthority: 'character_sheet_ignore_studio_bg' }
                            : {}),
                          ...(nextTurnaround
                            ? {
                                imagePrompt: synthesizeAssetImagePrompt(project, {
                                  name: selected.name,
                                  type: nextType,
                                  summary: selected.summary,
                                  attributes: selected.attributes,
                                }),
                              }
                            : {}),
                        });
                      }}
                      className="w-full h-9 px-2.5 text-[13px] bg-white border border-zinc-200 rounded-md disabled:bg-zinc-50 disabled:text-zinc-600"
                    >
                      {(Object.keys(ASSET_TYPE_LABELS) as AssetType[]).map((t) => (
                        <option key={t} value={t}>
                          {ASSET_TYPE_LABELS[t]}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div>
                  <label className="block text-[11px] font-medium text-zinc-600 mb-1">
                    参考权威说明（开机总门必填）*
                  </label>
                  <input
                    type="text"
                    disabled={isLocked}
                    value={selected.referenceAuthority}
                    onChange={(e) =>
                      onUpdateAsset(selected.id, { referenceAuthority: e.target.value })
                    }
                    placeholder="例如：CHR-01-V2 定妆正面与侧面主参考图"
                    className="w-full h-9 px-3 text-[12px] border border-zinc-200 rounded-md disabled:bg-zinc-50 disabled:text-zinc-600"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-medium text-zinc-600 mb-1">
                    资产简介与连续性锚点
                  </label>
                  <textarea
                    rows={2}
                    disabled={isLocked}
                    value={selected.summary}
                    onChange={(e) => onUpdateAsset(selected.id, { summary: e.target.value })}
                    className="w-full p-2.5 text-[12px] border border-zinc-200 rounded-md disabled:bg-zinc-50 disabled:text-zinc-600"
                  />
                </div>

                {/* Structured Attributes (demoted to index once locked) */}
                <div className="pt-2 border-t border-zinc-100 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-semibold text-zinc-700">
                      {isLocked
                        ? '文字规格索引（已定版：以下文字已降为索引，定版图与事实表为唯一事实源）'
                        : '文字规格与材质属性（生图前规格 · 过门后降为索引）'}
                    </span>
                  </div>
                  {Object.entries(selected.attributes).map(([k, v]) => (
                    <div key={k} className="grid grid-cols-12 gap-2 items-center">
                      <span className="col-span-3 text-[11px] font-medium text-zinc-600 truncate">
                        {k}
                      </span>
                      <input
                        type="text"
                        disabled={isLocked}
                        value={v}
                        onChange={(e) =>
                          onUpdateAsset(selected.id, {
                            attributes: { ...selected.attributes, [k]: e.target.value },
                          })
                        }
                        className="col-span-9 h-8 px-2.5 text-[12px] border border-zinc-200 rounded-md disabled:bg-zinc-50 disabled:text-zinc-600"
                      />
                    </div>
                  ))}
                  {!isLocked && (
                    <div className="flex gap-2 pt-1">
                      <input
                        type="text"
                        value={newAttrKey}
                        onChange={(e) => setNewAttrKey(e.target.value)}
                        placeholder="新属性名（如：服装）"
                        className="w-32 h-8 px-2 text-[12px] border border-zinc-200 rounded-md"
                      />
                      <input
                        type="text"
                        value={newAttrVal}
                        onChange={(e) => setNewAttrVal(e.target.value)}
                        placeholder="具体物理材质或颜色锚点"
                        className="flex-1 h-8 px-2 text-[12px] border border-zinc-200 rounded-md"
                      />
                      <button
                        type="button"
                        onClick={() => {
                          if (!newAttrKey.trim()) return;
                          onUpdateAsset(selected.id, {
                            attributes: {
                              ...selected.attributes,
                              [newAttrKey.trim()]: newAttrVal.trim(),
                            },
                          });
                          setNewAttrKey('');
                          setNewAttrVal('');
                        }}
                        className="h-8 px-3 text-[12px] font-medium border border-zinc-200 rounded-md hover:bg-zinc-50"
                      >
                        添加
                      </button>
                    </div>
                  )}
                </div>

                {/* A2 + A5 Visual Fact Sheet */}
                <div className="pt-3 border-t border-zinc-200 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-semibold text-zinc-900">
                      {selected.type === 'location'
                        ? 'A2 视觉事实表 & A5 场景平面一次定版（拆场直接继承）'
                        : 'A2 结构化视觉事实表（下游拆场/拆镜/成词唯一事实源）'}
                    </span>
                    <span className="text-[10px] font-mono text-zinc-500">
                      {selected.visualFacts?.sourceRef || '待提取事实表'}
                    </span>
                  </div>

                  {(selected.type === 'character' || selected.type === 'wardrobe') && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-[11px]">
                      {(
                        [
                          ['faceAndFeatures', '实际脸型五官'],
                          ['hairStyleAndColor', '发型与发色'],
                          ['bodyProportion', '体态比例'],
                          ['outfitCutAndColor', '服装真实颜色与版型'],
                        ] as const
                      ).map(([field, label]) => (
                        <div key={field}>
                          <label className="block text-[10px] text-zinc-500 mb-0.5">{label}</label>
                          <input
                            type="text"
                            disabled={isLocked}
                            value={selected.visualFacts?.characterFacts?.[field] ?? ''}
                            onChange={(e) =>
                              updateFactField(selected, 'characterFacts', field, e.target.value)
                            }
                            className="w-full h-8 px-2 border border-zinc-200 rounded disabled:bg-zinc-50"
                          />
                        </div>
                      ))}
                    </div>
                  )}

                  {selected.type === 'location' && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-[11px]">
                      {(
                        [
                          ['leftRightAnchors', '左右参照（A5 一次定版）*'],
                          ['doorWindowPositions', '门窗方位（A5）*'],
                          ['furnitureOrientation', '家具朝向'],
                          ['lightSources', '光源位置（A5）*'],
                          ['depthLayout', '纵深走向'],
                          ['axisBaseline', '180°轴线基准（A5）*'],
                        ] as const
                      ).map(([field, label]) => (
                        <div key={field}>
                          <label className="block text-[10px] text-zinc-500 mb-0.5">{label}</label>
                          <input
                            type="text"
                            disabled={isLocked}
                            value={selected.visualFacts?.locationFacts?.[field] ?? ''}
                            onChange={(e) =>
                              updateFactField(selected, 'locationFacts', field, e.target.value)
                            }
                            className="w-full h-8 px-2 border border-zinc-200 rounded disabled:bg-zinc-50"
                          />
                        </div>
                      ))}
                    </div>
                  )}

                  {(selected.type === 'prop' || selected.type === 'visual_ref') && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-[11px]">
                      {(
                        [
                          ['actualSizeRatio', '实际尺寸比例'],
                          ['actualColorFinish', '颜色与表面材质'],
                          ['wearAndDamageLocations', '磨损位置'],
                          ['surfaceText', '表面文字内容'],
                        ] as const
                      ).map(([field, label]) => (
                        <div key={field}>
                          <label className="block text-[10px] text-zinc-500 mb-0.5">{label}</label>
                          <input
                            type="text"
                            disabled={isLocked}
                            value={selected.visualFacts?.propFacts?.[field] ?? ''}
                            onChange={(e) =>
                              updateFactField(selected, 'propFacts', field, e.target.value)
                            }
                            className="w-full h-8 px-2 border border-zinc-200 rounded disabled:bg-zinc-50"
                          />
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* A4 State Variant Registry */}
                <div className="pt-3 border-t border-zinc-200 space-y-2">
                  <div className="text-[11px] font-semibold text-zinc-900">
                    A4 资产状态变体表（下游拆镜仅可引用此处登记状态，表外状态归零）
                  </div>
                  {(selected.stateVariants ?? []).length === 0 ? (
                    <div className="text-[11px] text-zinc-400">
                      暂无额外状态变体（仅使用基线常态）；若关键道具/人物会换装、损坏或启停，请在此预先登记。
                    </div>
                  ) : (
                    <div className="space-y-1.5">
                      {(selected.stateVariants ?? []).map((sv) => (
                        <div
                          key={sv.id}
                          className="flex items-start justify-between gap-2 p-2 rounded border border-zinc-200 bg-zinc-50 text-[11px]"
                        >
                          <div className="min-w-0">
                            <span className="font-semibold text-zinc-900">{sv.stateName}</span>
                            {sv.triggerCondition && (
                              <span className="ml-2 text-zinc-500">[{sv.triggerCondition}]</span>
                            )}
                            <div className="text-zinc-600 mt-0.5">{sv.visualFacts}</div>
                          </div>
                          {!isLocked && (
                            <button
                              type="button"
                              onClick={() =>
                                onUpdateAsset(selected.id, {
                                  stateVariants: (selected.stateVariants ?? []).filter(
                                    (item) => item.id !== sv.id
                                  ),
                                })
                              }
                              className="p-1 text-zinc-400 hover:text-red-600 shrink-0"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                  {!isLocked && (
                    <div className="grid grid-cols-1 sm:grid-cols-12 gap-1.5 pt-1">
                      <input
                        type="text"
                        value={newStateName}
                        onChange={(e) => setNewStateName(e.target.value)}
                        placeholder="状态名（如：转动中）"
                        className="sm:col-span-3 h-8 px-2 text-[11px] border border-zinc-200 rounded"
                      />
                      <input
                        type="text"
                        value={newStateFacts}
                        onChange={(e) => setNewStateFacts(e.target.value)}
                        placeholder="该状态下的实测视觉事实"
                        className="sm:col-span-5 h-8 px-2 text-[11px] border border-zinc-200 rounded"
                      />
                      <input
                        type="text"
                        value={newStateTrigger}
                        onChange={(e) => setNewStateTrigger(e.target.value)}
                        placeholder="触发时机（选填）"
                        className="sm:col-span-2 h-8 px-2 text-[11px] border border-zinc-200 rounded"
                      />
                      <button
                        type="button"
                        onClick={() => {
                          if (!newStateName.trim() || !newStateFacts.trim()) return;
                          const item: AssetStateVariant = {
                            id: `sv-${Date.now().toString(36)}`,
                            stateName: newStateName.trim(),
                            visualFacts: newStateFacts.trim(),
                            ...(newStateTrigger.trim()
                              ? { triggerCondition: newStateTrigger.trim() }
                              : {}),
                            sourceRef: `${selected.code} / 资产层状态表`,
                          };
                          onUpdateAsset(selected.id, {
                            stateVariants: [...(selected.stateVariants ?? []), item],
                          });
                          setNewStateName('');
                          setNewStateFacts('');
                          setNewStateTrigger('');
                        }}
                        className="sm:col-span-2 h-8 px-2 text-[11px] font-medium border border-zinc-200 rounded hover:bg-zinc-50"
                      >
                        登记状态
                      </button>
                    </div>
                  )}
                </div>

                {/* A6 Granularity Basis & Sub-Parts */}
                <div className="pt-3 border-t border-zinc-200 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[11px] font-semibold text-zinc-900">
                      A6 粒度判据与子部件（subParts）
                    </span>
                    <select
                      disabled={isLocked}
                      value={selected.granularityBasis ?? ''}
                      onChange={(e) =>
                        onUpdateAsset(selected.id, {
                          granularityBasis: (e.target.value || undefined) as Asset['granularityBasis'],
                        })
                      }
                      className="h-7 px-2 text-[11px] border border-zinc-200 rounded bg-white disabled:bg-zinc-50"
                    >
                      <option value="">未声明独立成档依据</option>
                      <option value="independent_state">可独立发生状态变化</option>
                      <option value="independent_binding">可被镜头独立绑定</option>
                    </select>
                  </div>
                  {cartridge?.assetGranularity?.standaloneRule && (
                    <div className="text-[10px] text-zinc-500 bg-zinc-50 px-2 py-1.5 rounded border border-zinc-200">
                      {cartridge.assetGranularity.standaloneRule}
                    </div>
                  )}
                  {(selected.subParts ?? []).map((sp) => (
                    <div
                      key={sp.id}
                      className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded border border-zinc-200 text-[11px]"
                    >
                      <span className="truncate">
                        <span className="font-medium text-zinc-900">{sp.name}</span>
                        <span className="text-zinc-500 mx-1.5">[{sp.role}]</span>
                        <span className="text-zinc-600">{sp.visualSpec}</span>
                      </span>
                      {!isLocked && (
                        <button
                          type="button"
                          onClick={() =>
                            onUpdateAsset(selected.id, {
                              subParts: (selected.subParts ?? []).filter((x) => x.id !== sp.id),
                            })
                          }
                          className="p-1 text-zinc-400 hover:text-red-600 shrink-0"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      )}
                    </div>
                  ))}
                  {!isLocked && (
                    <div className="grid grid-cols-1 sm:grid-cols-12 gap-1.5">
                      <input
                        type="text"
                        value={newSubName}
                        onChange={(e) => setNewSubName(e.target.value)}
                        placeholder="子部件名（如：监听耳机）"
                        className="sm:col-span-3 h-8 px-2 text-[11px] border border-zinc-200 rounded"
                      />
                      <input
                        type="text"
                        value={newSubRole}
                        onChange={(e) => setNewSubRole(e.target.value)}
                        placeholder="归属角色（如：随身配件）"
                        className="sm:col-span-3 h-8 px-2 text-[11px] border border-zinc-200 rounded"
                      />
                      <input
                        type="text"
                        value={newSubSpec}
                        onChange={(e) => setNewSubSpec(e.target.value)}
                        placeholder="材质与外观实测"
                        className="sm:col-span-4 h-8 px-2 text-[11px] border border-zinc-200 rounded"
                      />
                      <button
                        type="button"
                        onClick={() => {
                          if (!newSubName.trim() || !newSubSpec.trim()) return;
                          const item: AssetSubPart = {
                            id: `sp-${Date.now().toString(36)}`,
                            name: newSubName.trim(),
                            role: newSubRole.trim() || '母资产子部件',
                            visualSpec: newSubSpec.trim(),
                          };
                          onUpdateAsset(selected.id, {
                            subParts: [...(selected.subParts ?? []), item],
                          });
                          setNewSubName('');
                          setNewSubRole('');
                          setNewSubSpec('');
                        }}
                        className="sm:col-span-2 h-8 px-2 text-[11px] font-medium border border-zinc-200 rounded hover:bg-zinc-50"
                      >
                        折入子件
                      </button>
                    </div>
                  )}
                </div>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Formal Unfreeze Asset Modal */}
      {unfreezeModalOpen && selected && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div
            className="fixed inset-0 bg-zinc-950/40"
            onClick={() => setUnfreezeModalOpen(false)}
            aria-hidden="true"
          />
          <div
            role="dialog"
            aria-modal="true"
            className="relative z-10 w-full max-w-md bg-white border border-zinc-200 rounded-lg shadow-lg p-5 space-y-4 text-[12px]"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-[14px] font-semibold text-zinc-900">
                解冻已定版资产：{selected.code} {selected.name}
              </h3>
              <button
                type="button"
                onClick={() => setUnfreezeModalOpen(false)}
                aria-label="关闭"
                className="p-1 text-zinc-400 hover:text-zinc-800"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="bg-amber-50 border border-amber-200 rounded-md p-3 text-amber-900">
              本次解冻将影响 {impactList.length} 处下游场次/镜头并标记其过期，同时暂停开机总门放行状态直到重新定版。
              {impactList.length > 0 && (
                <div className="mt-1 font-mono text-[11px]">{impactList.join(' · ')}</div>
              )}
            </div>
            <div>
              <label className="block font-medium text-zinc-800 mb-1">解冻理由（必填）*</label>
              <textarea
                rows={3}
                value={unfreezeReason}
                onChange={(e) => setUnfreezeReason(e.target.value)}
                placeholder="填写必须修改定版资产的具体原因…"
                className="w-full p-2.5 border border-zinc-200 rounded-md"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setUnfreezeModalOpen(false)}
                className="h-8 px-3 border border-zinc-200 rounded-md text-zinc-600"
              >
                取消
              </button>
              <button
                type="button"
                disabled={!unfreezeReason.trim()}
                onClick={handleConfirmUnfreeze}
                className="h-8 px-3.5 bg-[#C2410C] text-white font-medium rounded-md disabled:opacity-40"
              >
                确认解冻并记入账本
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
