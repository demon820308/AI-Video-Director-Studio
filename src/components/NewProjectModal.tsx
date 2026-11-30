import React, { useMemo, useState } from 'react';
import { X } from 'lucide-react';
import type { Project, SkillCartridge, StylePlaybook } from '../types/studio';
import {
  computeIntakeBudgetEstimate,
  draftStylePlaybookFromVisualStyle,
  loadStylePlaybooks,
} from '../machine/stylePlaybooks';

interface NewProjectModalProps {
  open: boolean;
  publishedCartridges: SkillCartridge[];
  onClose: () => void;
  onCreate: (input: {
    title: string;
    englishTitle: string;
    synopsis: string;
    /** null = Bare Machine Mode (PRD 6.1 Step 1) */
    cartridgeId: string | null;
    aspectRatio: Project['aspectRatio'];
    targetDurationSec: number;
    stylePlaybook?: StylePlaybook;
  }) => void;
}

export function NewProjectModal({
  open,
  publishedCartridges,
  onClose,
  onCreate,
}: NewProjectModalProps) {
  const [title, setTitle] = useState('');
  const [englishTitle, setEnglishTitle] = useState('');
  const [synopsis, setSynopsis] = useState('');
  const [cartridgeId, setCartridgeId] = useState<string | null>(
    publishedCartridges[0]?.manifest.id ?? null
  );
  const [aspectRatio, setAspectRatio] = useState<Project['aspectRatio']>('2.39:1');
  const [targetDurationSec, setTargetDurationSec] = useState(150);
  const [playbooks] = useState<StylePlaybook[]>(() => loadStylePlaybooks());
  const [selectedPlaybookId, setSelectedPlaybookId] = useState<string>('');
  const [draftedPlaybook, setDraftedPlaybook] = useState<StylePlaybook | null>(null);
  const [error, setError] = useState('');

  const selectedCartridge = cartridgeId
    ? publishedCartridges.find((c) => c.manifest.id === cartridgeId) ?? null
    : null;
  const intakeEstimate = useMemo(
    () => computeIntakeBudgetEstimate(targetDurationSec, selectedCartridge),
    [targetDurationSec, selectedCartridge]
  );

  if (!open) return null;

  const handleSelectCartridge = (nextId: string | null) => {
    setCartridgeId(nextId);
    if (!nextId) {
      setAspectRatio('16:9');
      setTargetDurationSec(120);
      return;
    }
    const next = publishedCartridges.find((c) => c.manifest.id === nextId);
    if (!next) return;
    setTargetDurationSec(Math.min(next.budget.calibratedMaxDurationSec, 150));
    if (next.manifest.supportsMultiEpisode && next.budget.calibratedMaxDurationSec <= 90) {
      setAspectRatio('9:16');
    } else if (next.budget.calibratedMaxDurationSec <= 60) {
      setAspectRatio('16:9');
    } else {
      setAspectRatio('2.39:1');
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) {
      setError('请填写项目名称。');
      return;
    }
    if (!synopsis.trim()) {
      setError('请喂入原始剧情或内容梗概（机器不无中生有编造内容）。');
      return;
    }
    const chosenPlaybook =
      draftedPlaybook && selectedPlaybookId === draftedPlaybook.id
        ? draftedPlaybook
        : playbooks.find((pb) => pb.id === selectedPlaybookId);
    onCreate({
      title: title.trim(),
      englishTitle: englishTitle.trim(),
      synopsis: synopsis.trim(),
      cartridgeId,
      aspectRatio,
      targetDurationSec: Math.max(15, Number(targetDurationSec) || 60),
      ...(chosenPlaybook ? { stylePlaybook: chosenPlaybook } : {}),
    });
    setTitle('');
    setEnglishTitle('');
    setSynopsis('');
    setSelectedPlaybookId('');
    setDraftedPlaybook(null);
    setError('');
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="fixed inset-0 bg-zinc-950/40" onClick={onClose} aria-hidden="true" />
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="new-project-modal-title"
        className="relative z-10 w-full max-w-2xl bg-white border border-zinc-200 rounded-lg shadow-lg overflow-hidden"
      >
        <div className="flex items-center justify-between px-5 py-4 border-b border-zinc-200">
          <div>
            <h2 id="new-project-modal-title" className="text-[15px] font-semibold text-zinc-900">
              新建影片项目（第 1 步：收纳包插带或裸机立项）
            </h2>
            <p className="text-[11px] text-zinc-500 mt-0.5">
              插入已发布卡带将钉死精确版本快照；亦可暂不插带以裸机立项，后续在筹备期补插卡带。
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭弹窗"
            className="p-1.5 text-zinc-400 hover:text-zinc-800 rounded-md"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-5 space-y-4 max-h-[82vh] overflow-y-auto">
          {/* Cartridge Selector from Pouch + Bare Machine Option */}
          <div>
            <label className="block text-[12px] font-medium text-zinc-700 mb-2">
              从收纳包选择已发布卡带（或暂不插带裸机立项）
            </label>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              {publishedCartridges.map((c) => {
                const active = c.manifest.id === cartridgeId;
                return (
                  <button
                    key={`${c.manifest.id}@${c.manifest.version}`}
                    type="button"
                    onClick={() => handleSelectCartridge(c.manifest.id)}
                    className={`text-left p-3 rounded-md border transition-colors ${
                      active
                        ? 'border-zinc-900 bg-zinc-900 text-white'
                        : 'border-zinc-200 bg-white text-zinc-800 hover:border-zinc-300'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[13px] font-semibold truncate">{c.manifest.name}</span>
                      <span
                        className={`text-[10px] font-mono shrink-0 ${
                          active ? 'text-zinc-300' : 'text-zinc-500'
                        }`}
                      >
                        {c.manifest.source === 'official' ? '官方' : '自建'} · v{c.manifest.version}
                      </span>
                    </div>
                    <div
                      className={`mt-1 text-[11px] ${
                        active ? 'text-zinc-300' : 'text-zinc-500'
                      }`}
                    >
                      {c.manifest.family} · ≤{c.budget.calibratedMaxDurationSec}s · {c.experts.length} 专家
                    </div>
                  </button>
                );
              })}

              {/* Bare Machine Option (PRD 6.1 Step 1) */}
              <button
                type="button"
                onClick={() => handleSelectCartridge(null)}
                className={`text-left p-3 rounded-md border border-dashed transition-colors ${
                  cartridgeId === null
                    ? 'border-zinc-900 bg-zinc-900 text-white'
                    : 'border-zinc-300 bg-zinc-50/70 text-zinc-800 hover:border-zinc-400'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[13px] font-semibold">暂不插带 · 裸机立项</span>
                  <span
                    className={`text-[10px] font-mono ${
                      cartridgeId === null ? 'text-zinc-300' : 'text-zinc-500'
                    }`}
                  >
                    Bare Machine
                  </span>
                </div>
                <div
                  className={`mt-1 text-[11px] ${
                    cartridgeId === null ? 'text-zinc-300' : 'text-zinc-500'
                  }`}
                >
                  仅提供通用机器能力；待补插卡带后再启用路由定调与专属 QA
                </div>
              </button>
            </div>

            <div className="mt-2 text-[11px] text-zinc-500 bg-zinc-50 border border-zinc-200/80 rounded-md px-3 py-2">
              {selectedCartridge
                ? `版本钉死说明：立项后将锁定「${selectedCartridge.manifest.name} v${selectedCartridge.manifest.version}」快照（${selectedCartridge.manifest.recommendedSpec}）。后续工坊修改或发布新版本不会影响本在产项目。`
                : '裸机模式说明：当前不装载类型卡带，可先整理剧本梗概与基础资产；进入四维路由与开机总门前须从收纳包正式补插一套已发布卡带。'}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor="new-proj-title" className="block text-[12px] font-medium text-zinc-700 mb-1">
                项目名称 *
              </label>
              <input
                id="new-proj-title"
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="例如：深海声纳站 / 科普动画第一季"
                className="w-full h-9 px-3 text-[13px] border border-zinc-200 rounded-md focus:outline-none focus:border-zinc-400"
              />
            </div>
            <div>
              <label htmlFor="new-proj-en" className="block text-[12px] font-medium text-zinc-700 mb-1">
                英文片名（选填）
              </label>
              <input
                id="new-proj-en"
                type="text"
                value={englishTitle}
                onChange={(e) => setEnglishTitle(e.target.value)}
                placeholder="Deep Sonar Station"
                className="w-full h-9 px-3 text-[13px] border border-zinc-200 rounded-md focus:outline-none focus:border-zinc-400"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label htmlFor="new-proj-ratio" className="block text-[12px] font-medium text-zinc-700 mb-1">
                目标画幅
              </label>
              <select
                id="new-proj-ratio"
                value={aspectRatio}
                onChange={(e) => setAspectRatio(e.target.value as Project['aspectRatio'])}
                className="w-full h-9 px-2.5 text-[13px] bg-white border border-zinc-200 rounded-md"
              >
                <option value="2.39:1">2.39:1 变形宽银幕</option>
                <option value="16:9">16:9 标准横屏</option>
                <option value="9:16">9:16 竖屏原生</option>
                <option value="4:3">4:3 复古画幅</option>
              </select>
            </div>
            <div>
              <label htmlFor="new-proj-dur" className="block text-[12px] font-medium text-zinc-700 mb-1">
                单集 / 成片目标时长（秒）
              </label>
              <input
                id="new-proj-dur"
                type="number"
                min={15}
                max={600}
                value={targetDurationSec}
                onChange={(e) => setTargetDurationSec(Number(e.target.value))}
                className="w-full h-9 px-3 text-[13px] font-mono border border-zinc-200 rounded-md"
              />
            </div>
          </div>

          <div>
            <div className="flex flex-wrap items-center justify-between gap-2 mb-1">
              <label htmlFor="new-proj-synopsis" className="block text-[12px] font-medium text-zinc-700">
                喂入原始内容（剧情梗概 / 品牌 Brief）*
              </label>
              <span className="text-[11px] font-mono text-zinc-500">
                预估体量：{intakeEstimate.sceneRange} · {intakeEstimate.shotRange} · 约 {intakeEstimate.llmCallRounds} 轮调用
              </span>
            </div>
            <textarea
              id="new-proj-synopsis"
              rows={4}
              value={synopsis}
              onChange={(e) => setSynopsis(e.target.value)}
              placeholder="输入用户原始剧情或内容诉求，后续筹备与拆场严格以此为事实源…"
              className="w-full p-3 text-[13px] border border-zinc-200 rounded-md focus:outline-none focus:border-zinc-400"
            />
          </div>

          <div>
            <label htmlFor="new-proj-playbook" className="block text-[12px] font-medium text-zinc-700 mb-1">
              风格 Playbook 锚点（可选，用于色彩脚本冲突检查）
            </label>
            <div className="flex flex-wrap items-center gap-2">
              <select
                id="new-proj-playbook"
                value={selectedPlaybookId}
                onChange={(e) => setSelectedPlaybookId(e.target.value)}
                className="h-9 flex-1 min-w-[200px] px-2.5 text-[12px] bg-white border border-zinc-200 rounded-md"
              >
                <option value="">不指定（沿用卡带默认路由色彩）</option>
                {playbooks.map((pb) => (
                  <option key={pb.id} value={pb.id}>
                    {pb.name}（{pb.consistencyAnchors.slice(0, 3).join('/')}）
                  </option>
                ))}
                {draftedPlaybook && (
                  <option value={draftedPlaybook.id}>
                    {draftedPlaybook.name}（{draftedPlaybook.consistencyAnchors.join('/')}）
                  </option>
                )}
              </select>
              <button
                type="button"
                onClick={() => {
                  const drafted = draftStylePlaybookFromVisualStyle(synopsis);
                  setDraftedPlaybook(drafted);
                  setSelectedPlaybookId(drafted.id);
                }}
                className="h-9 px-3 text-[12px] font-medium text-zinc-700 bg-zinc-50 border border-zinc-200 rounded-md hover:bg-zinc-100"
              >
                从梗概起草 Playbook
              </button>
            </div>
          </div>

          {error && (
            <div className="text-[12px] text-red-700 bg-red-50 border border-red-200 rounded-md px-3 py-2">
              {error}
            </div>
          )}

          <div className="pt-3 pb-2 border-t border-zinc-100 flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              className="h-9 px-3.5 text-[13px] font-medium text-zinc-600 border border-zinc-200 rounded-md hover:bg-zinc-50"
            >
              取消
            </button>
            <button
              type="submit"
              className="h-9 px-4 text-[13px] font-medium text-white bg-zinc-900 rounded-md hover:bg-zinc-800"
            >
              {cartridgeId ? '插带立项并进入筹备期' : '以裸机立项并进入筹备期'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
