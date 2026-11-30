import React, { useState } from 'react';
import { Plus, Lock, Unlock, Upload, Trash2, X, Sparkles } from 'lucide-react';
import type { Asset, AssetType, Project, UnfreezeRecord } from '../types/studio';
import { calculateImpactScope } from '../machine/greenlightGate';
import {
  isCharacterTurnaroundAssetType,
  synthesizeAssetImagePrompt,
} from '../machine/compileEngine';
import { ResilientImage } from './ResilientImage';
import { CanvasCandidateStrip } from './CanvasCandidateStrip';
import type { CanvasCandidate } from '../lib/yoyoCanvasClient';

interface AssetCenterProps {
  project: Project;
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
  onCreateAsset,
  onUpdateAsset,
  onLockAsset,
  onUnfreezeAsset,
  onDeleteAsset,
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

  const [unfreezeModalOpen, setUnfreezeModalOpen] = useState(false);
  const [unfreezeReason, setUnfreezeReason] = useState('');

  const filtered = project.assets.filter(
    (a) => typeFilter === 'all' || a.type === typeFilter
  );
  const selected =
    project.assets.find((a) => a.id === selectedId) ?? filtered[0] ?? project.assets[0];

  const isLocked = selected?.status === '已定版';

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
      }
    };
    reader.readAsDataURL(file);
  };

  const handleTryLock = () => {
    if (!selected) return;
    if (!selected.referenceAuthority.trim()) {
      setLockError('必须填写「参考权威说明」（如定妆主图编号或参考图名称）才允许人工定版。');
      return;
    }
    setLockError('');
    onLockAsset(selected.id);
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
                  </div>
                )}
                {!isLocked && onAdoptAssetCandidate && (
                  <CanvasCandidateStrip
                    candidates={canvasCandidates[selected.id] ?? []}
                    primaryNodeId={project.canvasBinding?.assetNodeMap[selected.id]}
                    onSelect={(cand) => onAdoptAssetCandidate(selected.id, cand)}
                  />
                )}
                <div className="text-[11px] text-zinc-500">
                  被下游引用范围：{impactList.length} 处（定版后下游分镜与编译器将锁定引用此权威）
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

                {/* Structured Attributes */}
                <div className="pt-2 border-t border-zinc-100 space-y-2">
                  <div className="text-[11px] font-semibold text-zinc-700">
                    结构化外观与材质属性（自动注入确定性编译器）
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
