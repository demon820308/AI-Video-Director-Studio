import React, { useState } from 'react';
import {
  Cpu,
  Lock,
  RotateCcw,
  Play,
  Download,
  Upload,
  CheckCircle2,
  AlertTriangle,
  Package,
  ArrowRight,
} from 'lucide-react';
import type {
  CartridgeExpertSpec,
  Project,
  SkillCartridge,
  WorkspaceView,
} from '../types/studio';
import { VIDEO_PROVIDER_ADAPTERS } from '../machine/compileEngine';

interface SettingsExtensionsProps {
  project: Project;
  activeCartridge: SkillCartridge | null;
  pouchCartridges: SkillCartridge[];
  hydratedExperts: CartridgeExpertSpec[];
  redlineTamperNotices: string[];
  onNavigate: (view: WorkspaceView) => void;
  onUpdateExpertMethod: (expertId: string, method: string, enabled: boolean) => void;
  onResetExpertMethod: (expertId: string) => void;
  onTestRunExpert: (expertId: string) => void;
  isSkillRunning: boolean;
  onExportJSON: () => void;
  onImportJSON: (rawText: string) => { ok: boolean; message: string };
  onResetWorkspace: () => void;
}

export function SettingsExtensions({
  project,
  activeCartridge,
  pouchCartridges,
  hydratedExperts,
  redlineTamperNotices,
  onNavigate,
  onUpdateExpertMethod,
  onResetExpertMethod,
  onTestRunExpert,
  isSkillRunning,
  onExportJSON,
  onImportJSON,
  onResetWorkspace,
}: SettingsExtensionsProps) {
  const [selectedExpertId, setSelectedExpertId] = useState<string>(
    hydratedExperts[0]?.id ?? ''
  );
  const [importFeedback, setImportFeedback] = useState<{ ok: boolean; message: string } | null>(
    null
  );

  const activeExpert =
    hydratedExperts.find((e) => e.id === selectedExpertId) ?? hydratedExperts[0];

  const latestInPouch = activeCartridge
    ? pouchCartridges.find((c) => c.manifest.id === activeCartridge.manifest.id)
    : undefined;
  const hasNewerPouchVersion = Boolean(
    activeCartridge &&
      latestInPouch &&
      latestInPouch.manifest.version !== (project.cartridgeVersion ?? activeCartridge.manifest.version)
  );

  const handleFileImport = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        const res = onImportJSON(reader.result);
        setImportFeedback(res);
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  return (
    <div className="space-y-6">
      {redlineTamperNotices.length > 0 && (
        <div className="bg-amber-50 border border-amber-300 rounded-lg p-4 text-[12px] text-amber-900 flex items-start gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-[#C2410C]" />
          <div>
            检测到本地存储中存在被篡改的专家红线段（{redlineTamperNotices.join(', ')}
            ），加载期已按项目钉死卡带强行覆盖恢复。
          </div>
        </div>
      )}

      {/* 1. Pinned Cartridge Version Status (No Casual Swap — Formal Protocol Only per PRD 5.1 & 5.7) */}
      <section className="bg-white border border-zinc-200 rounded-lg p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h2 className="text-[14px] font-semibold text-zinc-900 flex items-center gap-2">
              <Cpu className="w-4 h-4 text-zinc-600" />
              当前项目钉死卡带状态（版本隔离保护）
            </h2>
            <p className="text-[12px] text-zinc-500 mt-0.5">
              项目立项或正式插带时将钉死卡带的不可变快照；收纳包后续升级不影响在产项目。如需换带，请前往筹备期履行立项级换带流程。
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => onNavigate('workshop')}
              className="inline-flex items-center gap-1.5 h-8 px-3 rounded-md border border-zinc-200 bg-white text-zinc-800 text-[12px] font-medium hover:bg-zinc-50"
            >
              <Package className="w-3.5 h-3.5" />
              打开收纳包与卡带工坊
            </button>
            <button
              type="button"
              onClick={() => onNavigate('prep')}
              className="inline-flex items-center gap-1.5 h-8 px-3 rounded-md bg-zinc-900 text-white text-[12px] font-medium hover:bg-zinc-800"
            >
              {activeCartridge ? '前往筹备期执行立项级换带' : '前往筹备期正式插带'}
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {activeCartridge ? (
          <div className="border border-zinc-200 rounded-md p-4 bg-zinc-50/70 space-y-2 text-[12px]">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="font-semibold text-zinc-900">
                {activeCartridge.manifest.name}{' '}
                <span className="font-mono text-zinc-500 font-normal">
                  ({activeCartridge.manifest.id} @ v
                  {project.cartridgeVersion ?? activeCartridge.manifest.version})
                </span>
              </div>
              <span className="text-[11px] font-mono text-emerald-700 font-medium">
                {activeCartridge.manifest.source === 'official' ? '官方卡带' : '用户自建'} · 快照已钉死
              </span>
            </div>
            <p className="text-zinc-600">{activeCartridge.manifest.description}</p>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-2 border-t border-zinc-200/80 text-[11px] font-mono text-zinc-600">
              <span>结构字段：{activeCartridge.schema.fields.length}</span>
              <span>QA 规则：{activeCartridge.qaRules.length} 条</span>
              <span>专家组：{activeCartridge.experts.length} 名</span>
              <span>校准时长上限：{activeCartridge.budget.calibratedMaxDurationSec}s</span>
            </div>
            {hasNewerPouchVersion && latestInPouch && (
              <div className="mt-2 bg-amber-50 border border-amber-200 rounded p-2.5 text-[11px] text-amber-900">
                收纳包中已发布新版本 <strong>v{latestInPouch.manifest.version}</strong>。为保障在产项目一致性，当前项目仍锁定在{' '}
                <strong>v{project.cartridgeVersion}</strong>；如需升级，请前往「筹备期与开机门」发起立项级换带。
              </div>
            )}
          </div>
        ) : (
          <div className="border border-dashed border-amber-300 bg-amber-50/50 rounded-md p-4 text-[12px] text-amber-900">
            当前项目《{project.title}》处于<strong>裸机立项模式（未插带）</strong>。请在筹备期从收纳包选择一套已发布卡带正式插带。
          </div>
        )}
      </section>

      {/* 2. Expert Redline (Locked at Runtime) vs Method (Editable) Isolation */}
      <section className="bg-white border border-zinc-200 rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-[14px] font-semibold text-zinc-900">
              当前项目专家组：运行期红线强锁定与方法段微调
            </h2>
            <p className="text-[11px] text-zinc-500 mt-0.5">
              无论官方带或自建带，进入项目运行期后红线段均强制只读并按钉死版本覆盖；方法段支持项目内创作打法微调。
            </p>
          </div>
          {activeExpert && (
            <button
              type="button"
              disabled={isSkillRunning}
              onClick={() => onTestRunExpert(activeExpert.id)}
              className="inline-flex items-center gap-1.5 h-8 px-3 text-[12px] font-medium bg-zinc-900 text-white rounded-md hover:bg-zinc-800 disabled:opacity-50"
            >
              <Play className="w-3.5 h-3.5" />
              {isSkillRunning ? '专家推理中…' : `试运行：${activeExpert.name}`}
            </button>
          )}
        </div>

        {hydratedExperts.length === 0 ? (
          <div className="border border-dashed border-zinc-200 rounded-md p-6 text-center text-[12px] text-zinc-500">
            当前处于裸机模式，尚未挂载卡带专家组。插入卡带后自动装配对应专家。
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
            <div className="lg:col-span-4 space-y-2">
              {hydratedExperts.map((ex) => {
                const selected = activeExpert?.id === ex.id;
                return (
                  <button
                    key={ex.id}
                    type="button"
                    onClick={() => setSelectedExpertId(ex.id)}
                    className={`w-full text-left p-3 rounded-md border transition-colors ${
                      selected
                        ? 'border-zinc-900 bg-zinc-100'
                        : 'border-zinc-200 bg-white hover:bg-zinc-50'
                    }`}
                  >
                    <div className="flex items-center justify-between text-[12px]">
                      <span className="font-semibold text-zinc-900">{ex.name}</span>
                      <span className="font-mono text-[10px] text-zinc-500">v{ex.version}</span>
                    </div>
                    <div className="text-[11px] text-zinc-500 mt-0.5">{ex.stageScope}</div>
                  </button>
                );
              })}
            </div>

            {activeExpert && (
              <div className="lg:col-span-8 space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-[11px] bg-zinc-50 border border-zinc-200 rounded-md p-3">
                  <div>
                    <span className="font-semibold text-zinc-800">输入契约（仅投喂以下字段）：</span>
                    <div className="font-mono text-zinc-600 mt-0.5">
                      {activeExpert.inputContract.join(', ')}
                    </div>
                  </div>
                  <div>
                    <span className="font-semibold text-zinc-800">写入白名单（禁止触碰受保护字段）：</span>
                    <div className="font-mono text-zinc-600 mt-0.5">
                      {activeExpert.writableFields.join(', ') || '仅建议'}
                    </div>
                  </div>
                </div>

                {/* Redline Locked Block */}
                <div className="border border-zinc-300 rounded-md p-3.5 bg-zinc-100/70 space-y-1.5">
                  <div className="flex items-center justify-between text-[12px]">
                    <span className="font-semibold text-zinc-900 flex items-center gap-1.5">
                      <Lock className="w-3.5 h-3.5 text-[#C2410C]" />
                      红线段（运行期强制只读 · 加载期强覆盖）
                    </span>
                  </div>
                  <p className="text-[12px] text-zinc-700 leading-relaxed whitespace-pre-wrap">
                    {activeExpert.redline}
                  </p>
                </div>

                {/* Editable Method Block */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <label
                      htmlFor="expert-method-editor"
                      className="text-[12px] font-semibold text-zinc-900"
                    >
                      方法段（创作者可定制流派与打法）
                    </label>
                    <button
                      type="button"
                      onClick={() => onResetExpertMethod(activeExpert.id)}
                      className="inline-flex items-center gap-1 text-[11px] text-zinc-600 hover:text-zinc-900"
                    >
                      <RotateCcw className="w-3 h-3" />
                      恢复卡带默认方法
                    </button>
                  </div>
                  <textarea
                    id="expert-method-editor"
                    rows={4}
                    value={activeExpert.method}
                    onChange={(e) =>
                      onUpdateExpertMethod(activeExpert.id, e.target.value, activeExpert.enabled)
                    }
                    className="w-full p-3 text-[12px] border border-zinc-200 rounded-md leading-relaxed focus:outline-none focus:border-zinc-400"
                  />
                </div>
              </div>
            )}
          </div>
        )}
      </section>

      {/* 3. Execution History + Provider Adapters + JSON Import/Export */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <section className="lg:col-span-6 bg-white border border-zinc-200 rounded-lg p-5 space-y-3">
          <h3 className="text-[13px] font-semibold text-zinc-900">
            视频通道适配器注册表（{VIDEO_PROVIDER_ADAPTERS.length}）与 Mock 任务（
            {project.mockJobs.length}）
          </h3>
          <div className="divide-y divide-zinc-100 border border-zinc-200 rounded-md">
            {VIDEO_PROVIDER_ADAPTERS.map((a) => (
              <div key={a.config.id} className="p-3 text-[12px]">
                <div className="flex items-center justify-between">
                  <span className="font-medium text-zinc-900">{a.config.name}</span>
                  <span className="font-mono text-[11px] text-zinc-500">
                    ≤{a.config.maxDurationSec}s · {a.config.supportedAspectRatios.join('/')}
                  </span>
                </div>
                <div className="text-[11px] text-zinc-500 mt-0.5">{a.config.promptFormatNote}</div>
              </div>
            ))}
          </div>
          {project.skillHistory.length > 0 && (
            <div className="pt-2 space-y-1.5">
              <div className="text-[11px] font-semibold text-zinc-700">最近专家白名单执行审计</div>
              {project.skillHistory.slice(0, 4).map((h) => (
                <div
                  key={h.id}
                  className="text-[11px] border border-zinc-200 rounded p-2 flex items-center justify-between gap-2"
                >
                  <span className="truncate text-zinc-700">
                    {h.skillName} · 已应用 {h.appliedCount} / 跳过 {h.skippedCount}
                  </span>
                  <span className="font-mono text-zinc-400 shrink-0">
                    {h.executedAt.slice(11, 19)}
                  </span>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="lg:col-span-6 bg-white border border-zinc-200 rounded-lg p-5 space-y-4">
          <div>
            <h3 className="text-[13px] font-semibold text-zinc-900">
              项目数据备份与旧版 v1.0 兼容导入
            </h3>
            <p className="text-[11px] text-zinc-500 mt-0.5">
              支持导出标准项目 JSON（含钉死卡带版本快照）；导入旧版 v1.0 扁平项目 JSON 时将自动无损迁移。
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={onExportJSON}
              className="inline-flex items-center gap-1.5 h-9 px-3.5 text-[12px] font-medium bg-zinc-900 text-white rounded-md hover:bg-zinc-800"
            >
              <Download className="w-3.5 h-3.5" />
              导出当前项目 JSON
            </button>
            <label className="inline-flex items-center gap-1.5 h-9 px-3.5 text-[12px] font-medium border border-zinc-200 rounded-md text-zinc-700 hover:bg-zinc-50 cursor-pointer">
              <Upload className="w-3.5 h-3.5" />
              导入项目 JSON（兼容 v1.0）
              <input
                type="file"
                accept="application/json,.json"
                onChange={handleFileImport}
                className="hidden"
              />
            </label>
          </div>

          {importFeedback && (
            <div
              className={`text-[12px] px-3 py-2 rounded-md border flex items-center gap-1.5 ${
                importFeedback.ok
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                  : 'bg-red-50 border-red-200 text-red-800'
              }`}
            >
              {importFeedback.ok ? (
                <CheckCircle2 className="w-4 h-4 shrink-0" />
              ) : (
                <AlertTriangle className="w-4 h-4 shrink-0" />
              )}
              <span>{importFeedback.message}</span>
            </div>
          )}

          <div className="pt-4 border-t border-zinc-200 flex items-center justify-between">
            <span className="text-[11px] text-zinc-500">
              重置本地缓存并恢复全部 3 套官方示例项目（收纳包自建卡带不受影响）。
            </span>
            <button
              type="button"
              onClick={onResetWorkspace}
              className="h-8 px-3 text-[12px] font-medium border border-red-200 text-red-700 rounded-md hover:bg-red-50 shrink-0"
            >
              重置示例项目
            </button>
          </div>
        </section>
      </div>
    </div>
  );
}
