import React, { useMemo, useState } from 'react';
import {
  Package,
  Plus,
  Copy,
  Trash2,
  ShieldCheck,
  FlaskConical,
  UploadCloud,
  Lock,
  Sparkles,
  AlertTriangle,
  CheckCircle2,
  XCircle,
  Wrench,
  FileCode2,
} from 'lucide-react';
import type {
  AICartridgeAssistMode,
  AICartridgeProposal,
  AIModelConfig,
  CartridgeExpertSpec,
  CartridgePieceKey,
  CartridgeQARuleSpec,
  CartridgeSchemaField,
  CartridgeValidationError,
  MountPointGapReport,
  Project,
  SandboxTrialReport,
  SkillCartridge,
} from '../types/studio';
import {
  applyAICartridgeChanges,
  bumpCartridgeVersion,
  canDeleteUserCartridge,
  cloneCartridgeToUser,
  createBlankCartridgeFromTemplate,
  detectMountPointGap,
  generateLocalCartridgeProposal,
  getCartridgeVersionReferences,
  isCartridgeRedlineEditableInWorkshop,
  publishUserCartridge,
  runCartridgeSandboxTrial,
  validateCartridgeMetaSpec,
} from '../machine/cartridgeWorkshopEngine';
import { assistCartridgeWithAI } from '../machine/aiGeneratorClient';

interface CartridgeWorkshopWorkspaceProps {
  officialCartridges: SkillCartridge[];
  userCartridges: SkillCartridge[];
  projects: Project[];
  mountPointGaps: MountPointGapReport[];
  onSaveUserCartridge: (cartridge: SkillCartridge) => void;
  onDeleteUserCartridge: (cartridgeId: string) => void;
  onRecordMountPointGap: (gap: MountPointGapReport) => void;
  onNotify: (message: string) => void;
  aiModelConfig?: AIModelConfig;
}

const PIECE_TABS: { key: CartridgePieceKey; label: string; filename: string }[] = [
  { key: 'manifest', label: '元数据', filename: 'manifest.json' },
  { key: 'schema', label: '结构字段', filename: 'schema.json' },
  { key: 'routing', label: '四维路由', filename: 'routing.json' },
  { key: 'budget', label: '预算参数', filename: 'budget.json' },
  { key: 'qa_rules', label: 'QA 规则', filename: 'qa_rules.json' },
  { key: 'experts', label: '专家组', filename: 'experts/' },
];

const AI_MODES: { id: AICartridgeAssistMode; label: string; hint: string }[] = [
  { id: 'full_draft', label: '整包起草', hint: '先反问关键规格，再起草五件套提案（预算标待校准）' },
  { id: 'derive_diff', label: '派生改造', hint: '基于现有克隆卡带输出按件增删改清单' },
  { id: 'single_piece', label: '单件协助', hint: '围绕当前打开的配置件给出定向补充提案' },
  { id: 'validation_explain', label: '校验翻译', hint: '将元规格报错译为通俗人话并附修复提案' },
  { id: 'trial_diagnose', label: '试装诊断', hint: '定位沙盒试装失败的配置件并给出排错建议' },
];

const QA_CHECK_TYPE_OPTIONS: { value: CartridgeQARuleSpec['checkType']; label: string }[] = [
  { value: 'missing_asset_ref', label: '资产引用完整性 (missing_asset_ref)' },
  { value: 'wardrobe_conflict', label: '服装外观冲突 (wardrobe_conflict)' },
  { value: 'scene_lighting_conflict', label: '场次光线冲突 (scene_lighting_conflict)' },
  { value: 'axis_eyeline_flip', label: '180° 越轴/视线反转 (axis_eyeline_flip)' },
  { value: 'action_continuity_break', label: '动作穿戴断裂 (action_continuity_break)' },
  { value: 'shot_spec_contradiction', label: '机位与动作矛盾 (shot_spec_contradiction)' },
  { value: 'prompt_stale_or_incomplete', label: 'Prompt 过期/缺约束 (prompt_stale_or_incomplete)' },
  { value: 'negative_overload', label: '负面约束过载 (negative_overload)' },
  { value: 'undeclared_variation', label: '未声明场景变奏 (undeclared_variation)' },
  { value: 'duration_budget_deviation', label: '时长预算偏差 (duration_budget_deviation)' },
  { value: 'memory_audit', label: '记忆账本待入账审计 (memory_audit)' },
  { value: 'dailies_unreviewed_or_rejected', label: '毛片审片打回拦截 (dailies_unreviewed_or_rejected)' },
  { value: 'required_extension_field', label: '卡带专属必填字段 (required_extension_field)' },
  { value: 'adjacent_scale_repeat', label: '相邻镜景别递进律 (adjacent_scale_repeat)' },
  { value: 'prompt_hygiene_risk', label: 'SD2.5 字面执行卫生检查 (prompt_hygiene_risk)' },
  { value: 'physics_density_overload', label: '物理自洽与密度预算 (physics_density_overload)' },
  { value: 'cliche_imagery_blacklist', label: 'D3 俗套意象黑名单 (cliche_imagery_blacklist)' },
  { value: 'performance_craft_gate', label: 'P2/P3 表演节拍与三件套 (performance_craft_gate)' },
  { value: 'global_craft_lock_drift', label: 'D2 全局音乐/光位/色温锁定 (global_craft_lock_drift)' },
  { value: 'lens_grammar_template', label: 'D4 离散FOV与单运镜语法 (lens_grammar_template)' },
];

export function CartridgeWorkshopWorkspace({
  officialCartridges,
  userCartridges,
  projects,
  mountPointGaps,
  onSaveUserCartridge,
  onDeleteUserCartridge,
  onRecordMountPointGap,
  onNotify,
  aiModelConfig,
}: CartridgeWorkshopWorkspaceProps) {
  const allCartridges = useMemo(
    () => [...officialCartridges, ...userCartridges],
    [officialCartridges, userCartridges]
  );

  const [selectedId, setSelectedId] = useState<string>(
    userCartridges[0]?.manifest.id ?? officialCartridges[0]?.manifest.id ?? ''
  );
  const [activePiece, setActivePiece] = useState<CartridgePieceKey>('manifest');
  const [selectedExpertIdx, setSelectedExpertIdx] = useState<number>(0);

  // Validation & Sandbox Trial feedback
  const [validationErrors, setValidationErrors] = useState<CartridgeValidationError[] | null>(null);
  const [trialReport, setTrialReport] = useState<SandboxTrialReport | null>(null);
  const [deleteError, setDeleteError] = useState<string>('');

  // AI Cartridge Drafting state (Proposal-only)
  const [aiMode, setAiMode] = useState<AICartridgeAssistMode>('full_draft');
  const [aiPrompt, setAiPrompt] = useState('');
  const [aiRunning, setAiRunning] = useState(false);
  const [aiProposal, setAiProposal] = useState<AICartridgeProposal | null>(null);
  const [clarifyAnswers, setClarifyAnswers] = useState<Record<string, string>>({});
  const [selectedChangeIds, setSelectedChangeIds] = useState<string[]>([]);

  const selectedCartridge =
    allCartridges.find((c) => c.manifest.id === selectedId) ?? allCartridges[0];
  const isOfficial = selectedCartridge?.manifest.source === 'official';
  const redlineEditable = selectedCartridge
    ? isCartridgeRedlineEditableInWorkshop(selectedCartridge)
    : false;

  const updateSelectedUserCartridge = (updater: (c: SkillCartridge) => SkillCartridge) => {
    if (!selectedCartridge || selectedCartridge.manifest.source === 'official') return;
    const next = updater(JSON.parse(JSON.stringify(selectedCartridge)));
    next.manifest.updatedAt = new Date().toISOString();
    onSaveUserCartridge(next);
    setValidationErrors(null);
    setTrialReport(null);
  };

  const handleCreateFromTemplate = () => {
    const created = createBlankCartridgeFromTemplate();
    onSaveUserCartridge(created);
    setSelectedId(created.manifest.id);
    setActivePiece('manifest');
    setValidationErrors(null);
    setTrialReport(null);
    setAiProposal(null);
    onNotify(`已从空模板创建自建卡带草稿「${created.manifest.name}」（v${created.manifest.version}）。`);
  };

  const handleCloneCartridge = (source: SkillCartridge) => {
    const cloned = cloneCartridgeToUser(source);
    onSaveUserCartridge(cloned);
    setSelectedId(cloned.manifest.id);
    setActivePiece('manifest');
    setValidationErrors(null);
    setTrialReport(null);
    setAiProposal(null);
    onNotify(`已克隆「${source.manifest.name}」为自建卡带草稿「${cloned.manifest.name}」。`);
  };

  const handleDeleteAttempt = (cart: SkillCartridge) => {
    const check = canDeleteUserCartridge(projects, cart);
    if (!check.allowed) {
      setDeleteError(check.reason || '当前卡带受保护，无法删除。');
      return;
    }
    setDeleteError('');
    onDeleteUserCartridge(cart.manifest.id);
    if (selectedId === cart.manifest.id) {
      setSelectedId(officialCartridges[0]?.manifest.id ?? '');
    }
    onNotify(`已从收纳包移除未被引用的自建卡带「${cart.manifest.name}」。`);
  };

  const handleRunValidation = () => {
    if (!selectedCartridge) return;
    const errs = validateCartridgeMetaSpec(selectedCartridge);
    setValidationErrors(errs);
    if (errs.length === 0) {
      onNotify('元规格校验全部通过！可继续运行发布前自动沙盒试装。');
    } else {
      onNotify(`元规格校验发现 ${errs.length} 项错误，已阻断发布。`);
    }
  };

  const handleRunSandboxTrial = () => {
    if (!selectedCartridge) return;
    const errs = validateCartridgeMetaSpec(selectedCartridge);
    setValidationErrors(errs);
    const report = runCartridgeSandboxTrial(selectedCartridge);
    setTrialReport(report);
    if (report.passed) {
      onNotify('自动化沙盒试装 6 项全绿通过！可正式发布进收纳包供项目挂载。');
    } else {
      onNotify('沙盒试装未通过，请查看失败环节或调用「试装诊断」排查。');
    }
  };

  const handlePublish = () => {
    if (!selectedCartridge || isOfficial) return;
    const prevVersion = selectedCartridge.manifest.published
      ? selectedCartridge.manifest.version
      : undefined;
    const res = publishUserCartridge(selectedCartridge, prevVersion);
    setValidationErrors(res.errors);
    if (res.trial) setTrialReport(res.trial);

    if (!res.ok || !res.publishedCartridge) {
      onNotify('发布被阻断：必须先同时通过「元规格校验」与「自动化沙盒试装」。');
      return;
    }

    onSaveUserCartridge(res.publishedCartridge);
    onNotify(
      prevVersion
        ? `已发布新版本「${res.publishedCartridge.manifest.name} v${res.publishedCartridge.manifest.version}」进收纳包（已有在产项目仍钉死旧版不受影响）。`
        : `已正式发布「${res.publishedCartridge.manifest.name} v${res.publishedCartridge.manifest.version}」进收纳包，新建或换带时即可选用！`
    );
  };

  // ---------- AI 制带 (Proposal-Only) ----------
  const handleRunAIAssist = async (withClarifyAnswers?: Record<string, string>) => {
    if (!selectedCartridge) return;
    setAiRunning(true);

    // Local mount point gap pre-check ensures strict immediate reporting even offline
    const preGap = detectMountPointGap(aiPrompt);
    if (preGap) {
      const gapProp = generateLocalCartridgeProposal({
        mode: aiMode,
        cartridge: selectedCartridge,
        userPrompt: aiPrompt,
        activePiece,
        clarifyingAnswers: withClarifyAnswers,
        validationErrors: validationErrors ?? undefined,
        trialReport,
      });
      setAiProposal(gapProp);
      setSelectedChangeIds([]);
      if (gapProp.mountPointGap) {
        onRecordMountPointGap(gapProp.mountPointGap);
      }
      setAiRunning(false);
      return;
    }

    try {
      const data = await assistCartridgeWithAI({
        mode: aiMode,
        cartridge: selectedCartridge,
        userPrompt: aiPrompt,
        activePiece,
        clarifyingAnswers: withClarifyAnswers,
        validationErrors: validationErrors ?? validateCartridgeMetaSpec(selectedCartridge),
        trialReport,
        aiConfig: aiModelConfig,
      });

      if (data?.result) {
        const r = data.result as Record<string, any>;
        if (r.mountPointGap && r.mountPointGap.missingMountPoint) {
          const gap: MountPointGapReport = {
            id: `GAP-${Date.now().toString(36).toUpperCase()}`,
            requestedCapability: String(r.mountPointGap.requestedCapability || aiPrompt),
            missingMountPoint: String(r.mountPointGap.missingMountPoint),
            explanation: String(r.mountPointGap.explanation || '当前五件套挂载点无法表达该能力。'),
            reportedAt: new Date().toISOString(),
          };
          onRecordMountPointGap(gap);
          setAiProposal({
            mode: aiMode,
            source: 'gemini',
            summary: String(r.summary || '检测到挂载点能力缺口，已停止起草。'),
            changes: [],
            budgetPendingCalibration: false,
            mountPointGap: gap,
            createdAt: new Date().toISOString(),
          });
          setSelectedChangeIds([]);
          setAiRunning(false);
          return;
        }
      }
    } catch {
      // Clean fallback to deterministic spec-aware engine below
    }

    // Use local spec-aware engine so structured patches are always 100% schema-safe & selectable
    const localProposal = generateLocalCartridgeProposal({
      mode: aiMode,
      cartridge: selectedCartridge,
      userPrompt: aiPrompt,
      activePiece,
      clarifyingAnswers: withClarifyAnswers,
      validationErrors: validationErrors ?? undefined,
      trialReport,
    });
    setAiProposal(localProposal);
    setSelectedChangeIds(localProposal.changes.map((c) => c.id));
    if (localProposal.mountPointGap) {
      onRecordMountPointGap(localProposal.mountPointGap);
    }
    setAiRunning(false);
  };

  const handleApplySelectedAIChanges = () => {
    if (!selectedCartridge || !aiProposal || isOfficial) return;
    if (selectedChangeIds.length === 0) {
      onNotify('请至少勾选 1 条变更提案再应用。');
      return;
    }
    const updated = applyAICartridgeChanges(
      selectedCartridge,
      aiProposal.changes,
      selectedChangeIds
    );
    onSaveUserCartridge(updated);
    setAiProposal(null);
    setClarifyAnswers({});
    setValidationErrors(null);
    setTrialReport(null);
    onNotify(
      `已按人工勾选应用 ${selectedChangeIds.length} 项提案（所有涉及预算参数均已标记「待校准」）。`
    );
  };

  if (!selectedCartridge) return null;

  const activeExpert: CartridgeExpertSpec | undefined =
    selectedCartridge.experts[selectedExpertIdx] ?? selectedCartridge.experts[0];

  return (
    <div className="space-y-6">
      {/* Top Architecture Explanation Bar */}
      <section className="bg-white border border-zinc-200 rounded-lg p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <h2 className="text-[15px] font-semibold text-zinc-900">
            收纳包与卡带工坊（Cartridge Pouch &amp; Workshop · PRD v1.3）
          </h2>
          <p className="text-[12px] text-zinc-500 mt-1">
            收纳包独立于项目层保存官方只读卡带与用户自建卡带；工坊全程只在五件套数据契约内作业，通过「元规格校验 + 沙盒试装」后方可发布进收纳包。
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={handleCreateFromTemplate}
            className="inline-flex items-center gap-1.5 h-8 px-3 rounded-md border border-zinc-200 bg-white text-zinc-800 text-[12px] font-medium hover:bg-zinc-50"
          >
            <Plus className="w-3.5 h-3.5" />
            从空模板新建卡带
          </button>
          <button
            type="button"
            onClick={() => handleCloneCartridge(selectedCartridge)}
            className="inline-flex items-center gap-1.5 h-8 px-3 rounded-md bg-zinc-900 text-white text-[12px] font-medium hover:bg-zinc-800"
          >
            <Copy className="w-3.5 h-3.5" />
            克隆当前卡带为自建
          </button>
        </div>
      </section>

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
        {/* LEFT: Cartridge Pouch (收纳包) */}
        <aside className="xl:col-span-4 bg-white border border-zinc-200 rounded-lg p-4 space-y-4">
          <div className="flex items-center justify-between border-b border-zinc-100 pb-3">
            <div className="flex items-center gap-2">
              <Package className="w-4 h-4 text-zinc-700" />
              <h3 className="text-[13px] font-semibold text-zinc-900">
                收纳包（共 {allCartridges.length} 套）
              </h3>
            </div>
            <span className="text-[11px] font-mono text-zinc-500">
              官方 {officialCartridges.length} · 自建 {userCartridges.length}
            </span>
          </div>

          {deleteError && (
            <div className="bg-amber-50 border border-amber-300 rounded-md p-3 text-[11px] text-amber-900 flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 text-[#C2410C] mt-0.5" />
              <span>{deleteError}</span>
            </div>
          )}

          {/* Official Cartridges */}
          <div className="space-y-2">
            <div className="text-[11px] font-semibold text-zinc-500">
              官方预置卡带（只读 · 克隆后改造）
            </div>
            {officialCartridges.map((c) => {
              const selected = c.manifest.id === selectedCartridge.manifest.id;
              const refs = getCartridgeVersionReferences(
                projects,
                c.manifest.id,
                c.manifest.version
              );
              return (
                <div
                  key={c.manifest.id}
                  onClick={() => {
                    setSelectedId(c.manifest.id);
                    setSelectedExpertIdx(0);
                    setValidationErrors(null);
                    setTrialReport(null);
                    setDeleteError('');
                  }}
                  className={`p-3 rounded-md border cursor-pointer transition-colors ${
                    selected
                      ? 'border-zinc-900 bg-zinc-50'
                      : 'border-zinc-200 bg-white hover:border-zinc-300'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[13px] font-semibold text-zinc-900 truncate">
                      {c.manifest.name}
                    </span>
                    <span className="text-[10px] font-mono text-zinc-500 shrink-0">
                      官方 · v{c.manifest.version}
                    </span>
                  </div>
                  <div className="mt-1 text-[11px] text-zinc-500 flex items-center justify-between">
                    <span>{c.manifest.family}</span>
                    <span className="font-mono tabular-nums">
                      引用 {refs.length} 项目
                    </span>
                  </div>
                  <div className="mt-2 pt-2 border-t border-zinc-100 flex items-center justify-between">
                    <span className="text-[10px] text-zinc-400 inline-flex items-center gap-1">
                      <Lock className="w-3 h-3" />
                      只读保护
                    </span>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleCloneCartridge(c);
                      }}
                      className="text-[11px] font-medium text-zinc-700 hover:text-zinc-900 inline-flex items-center gap-1"
                    >
                      <Copy className="w-3 h-3" />
                      克隆自建
                    </button>
                  </div>
                </div>
              );
            })}
          </div>

          {/* User Cartridges */}
          <div className="space-y-2 pt-2 border-t border-zinc-200">
            <div className="text-[11px] font-semibold text-zinc-500">
              用户自建卡带（可编辑 / 版本化发布）
            </div>
            {userCartridges.length === 0 ? (
              <div className="border border-dashed border-zinc-200 rounded-md p-4 text-center text-[12px] text-zinc-500">
                暂无自建卡带。可点击上方「克隆当前卡带」或「从空模板新建」开始制作。
              </div>
            ) : (
              userCartridges.map((c) => {
                const selected = c.manifest.id === selectedCartridge.manifest.id;
                const refs = getCartridgeVersionReferences(
                  projects,
                  c.manifest.id,
                  c.manifest.version
                );
                return (
                  <div
                    key={c.manifest.id}
                    onClick={() => {
                      setSelectedId(c.manifest.id);
                      setSelectedExpertIdx(0);
                      setValidationErrors(null);
                      setTrialReport(null);
                      setDeleteError('');
                    }}
                    className={`p-3 rounded-md border cursor-pointer transition-colors ${
                      selected
                        ? 'border-zinc-900 bg-zinc-50'
                        : 'border-zinc-200 bg-white hover:border-zinc-300'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[13px] font-semibold text-zinc-900 truncate">
                        {c.manifest.name}
                      </span>
                      <span
                        className={`text-[10px] font-mono shrink-0 ${
                          c.manifest.published ? 'text-emerald-700 font-semibold' : 'text-[#C2410C]'
                        }`}
                      >
                        {c.manifest.published ? `已发布 v${c.manifest.version}` : `草稿 v${c.manifest.version}`}
                      </span>
                    </div>
                    <div className="mt-1 text-[11px] text-zinc-500 flex items-center justify-between">
                      <span className="truncate">{c.manifest.family}</span>
                      <span className="font-mono tabular-nums shrink-0">
                        引用 {refs.length} 项目
                      </span>
                    </div>
                    {c.budget.calibrationStatus === 'pending_calibration' && (
                      <div className="mt-1 text-[10px] text-amber-800">
                        预算状态：待实测校准
                      </div>
                    )}
                    <div className="mt-2 pt-2 border-t border-zinc-100 flex items-center justify-between gap-2">
                      <span className="text-[10px] text-zinc-400 truncate">
                        {c.manifest.clonedFromId ? `派生自 ${c.manifest.clonedFromId}` : '模板自建'}
                      </span>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleDeleteAttempt(c);
                        }}
                        className="inline-flex items-center gap-1 text-[11px] text-zinc-500 hover:text-red-700 shrink-0"
                        title={
                          refs.length > 0
                            ? `被 ${refs.length} 个项目引用，受引用保护`
                            : '删除此自建卡带'
                        }
                      >
                        <Trash2 className="w-3 h-3" />
                        删除
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>

          {/* Mount Point Gap Registry (PRD 5.5) */}
          <div className="pt-3 border-t border-zinc-200 space-y-2">
            <div className="flex items-center justify-between text-[11px] font-semibold text-zinc-700">
              <span>挂载点能力缺口记录（{mountPointGaps.length}）</span>
              <span className="text-[10px] font-normal text-zinc-400">供后续骨架演进</span>
            </div>
            {mountPointGaps.length === 0 ? (
              <p className="text-[11px] text-zinc-400">
                暂无缺口上报。若在 AI 制带中提出超出五件套挂载点的能力，系统将中止凑合并记入此表。
              </p>
            ) : (
              <div className="space-y-1.5 max-h-40 overflow-y-auto">
                {mountPointGaps.map((g) => (
                  <div
                    key={g.id}
                    className="p-2 rounded border border-amber-200 bg-amber-50/50 text-[11px]"
                  >
                    <div className="font-semibold text-amber-950">{g.missingMountPoint}</div>
                    <div className="text-amber-800 mt-0.5 line-clamp-2">{g.requestedCapability}</div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </aside>

        {/* RIGHT: 5-Piece Visual Workshop Editor + Validation/Trial + AI 制带 */}
        <div className="xl:col-span-8 space-y-5">
          {/* Selected Cartridge Header & Publish Bar */}
          <section className="bg-white border border-zinc-200 rounded-lg p-5 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="text-[16px] font-semibold text-zinc-900">
                    {selectedCartridge.manifest.name}
                  </h3>
                  <span className="text-[11px] font-mono text-zinc-500">
                    {selectedCartridge.manifest.id} · v{selectedCartridge.manifest.version}
                  </span>
                  <span
                    className={`text-[11px] font-medium ${
                      isOfficial
                        ? 'text-zinc-600'
                        : selectedCartridge.manifest.published
                        ? 'text-emerald-700'
                        : 'text-[#C2410C]'
                    }`}
                  >
                    {isOfficial
                      ? '· 官方预置只读'
                      : selectedCartridge.manifest.published
                      ? '· 已发布入收纳包'
                      : '· 草稿未发布'}
                  </span>
                </div>
                <p className="text-[12px] text-zinc-500 mt-1">
                  {selectedCartridge.manifest.attribution}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={handleRunValidation}
                  className="inline-flex items-center gap-1.5 h-8 px-3 rounded-md border border-zinc-200 bg-white text-zinc-700 text-[12px] font-medium hover:bg-zinc-50"
                >
                  <ShieldCheck className="w-3.5 h-3.5" />
                  元规格校验
                </button>
                <button
                  type="button"
                  onClick={handleRunSandboxTrial}
                  className="inline-flex items-center gap-1.5 h-8 px-3 rounded-md border border-zinc-200 bg-white text-zinc-700 text-[12px] font-medium hover:bg-zinc-50"
                >
                  <FlaskConical className="w-3.5 h-3.5 text-[#C2410C]" />
                  发布前沙盒试装
                </button>
                {!isOfficial && (
                  <button
                    type="button"
                    onClick={handlePublish}
                    className="inline-flex items-center gap-1.5 h-8 px-3.5 rounded-md bg-zinc-900 text-white text-[12px] font-medium hover:bg-zinc-800"
                  >
                    <UploadCloud className="w-3.5 h-3.5" />
                    {selectedCartridge.manifest.published
                      ? `发布新版本 v${bumpCartridgeVersion(selectedCartridge.manifest.version)}`
                      : '校验试装并发布定版'}
                  </button>
                )}
              </div>
            </div>

            {isOfficial && (
              <div className="bg-zinc-50 border border-zinc-200 rounded-md p-3 flex flex-wrap items-center justify-between gap-3 text-[12px]">
                <span className="text-zinc-700">
                  当前正在检视官方预置卡带（五件套与专家红线均为只读）。如需改制，请先克隆一份到自建卡带库。
                </span>
                <button
                  type="button"
                  onClick={() => handleCloneCartridge(selectedCartridge)}
                  className="h-7 px-3 rounded bg-zinc-900 text-white text-[11px] font-medium hover:bg-zinc-800 shrink-0"
                >
                  立即克隆并进入编辑
                </button>
              </div>
            )}

            {/* Validation Errors Box */}
            {validationErrors && (
              <div
                className={`rounded-md border p-3.5 text-[12px] space-y-2 ${
                  validationErrors.length === 0
                    ? 'border-emerald-200 bg-emerald-50/50 text-emerald-900'
                    : 'border-red-200 bg-red-50/60 text-red-900'
                }`}
              >
                <div className="flex items-center justify-between gap-2 font-semibold">
                  <span className="inline-flex items-center gap-1.5">
                    {validationErrors.length === 0 ? (
                      <CheckCircle2 className="w-4 h-4 text-emerald-700" />
                    ) : (
                      <XCircle className="w-4 h-4 text-red-700" />
                    )}
                    {validationErrors.length === 0
                      ? '元规格校验通过：五件套格式、版本号、预算区间与专家白名单全部合法。'
                      : `元规格校验拦截到 ${validationErrors.length} 项错误（未修复前禁止发布）`}
                  </span>
                  {validationErrors.length > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setAiMode('validation_explain');
                        handleRunAIAssist();
                      }}
                      className="text-[11px] underline font-medium text-red-800"
                    >
                      交由 AI 校验翻译与修复提案
                    </button>
                  )}
                </div>
                {validationErrors.length > 0 && (
                  <ul className="space-y-1 text-[11px]">
                    {validationErrors.map((err, i) => (
                      <li key={i} className="font-mono">
                        [{err.piece}] {err.fieldPath} — {err.message}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}

            {/* Automated Sandbox Trial Report */}
            {trialReport && (
              <div className="border border-zinc-200 rounded-md p-3.5 bg-zinc-50/60 space-y-2.5">
                <div className="flex items-center justify-between gap-2 text-[12px]">
                  <span className="font-semibold text-zinc-900 inline-flex items-center gap-1.5">
                    <FlaskConical className="w-4 h-4 text-[#C2410C]" />
                    自动化沙盒试装报告（v{trialReport.version}）
                  </span>
                  <span
                    className={`font-semibold ${
                      trialReport.passed ? 'text-emerald-700' : 'text-red-700'
                    }`}
                  >
                    {trialReport.passed ? '6/6 全绿通过 · 可发布' : '试装失败 · 阻断发布'}
                  </span>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                  {trialReport.steps.map((st) => (
                    <div
                      key={st.id}
                      className={`p-2.5 rounded border text-[11px] bg-white ${
                        st.passed ? 'border-emerald-200' : 'border-red-300'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2 font-semibold">
                        <span className="text-zinc-900">{st.label}</span>
                        <span className={st.passed ? 'text-emerald-700' : 'text-red-700'}>
                          {st.passed ? '通过' : `失败 (${st.culpritPiece})`}
                        </span>
                      </div>
                      <p className="mt-1 text-zinc-600 leading-relaxed">{st.detail}</p>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* 6-Tab Piece Navigation */}
            <div className="flex flex-wrap gap-1 border-b border-zinc-200 pt-1">
              {PIECE_TABS.map((tab) => {
                const active = activePiece === tab.key;
                return (
                  <button
                    key={tab.key}
                    type="button"
                    onClick={() => setActivePiece(tab.key)}
                    className={`px-3 py-2 text-[12px] font-medium border-b-2 transition-colors ${
                      active
                        ? 'border-zinc-900 text-zinc-900'
                        : 'border-transparent text-zinc-500 hover:text-zinc-800'
                    }`}
                  >
                    {tab.label}
                    <span className="ml-1 font-mono text-[10px] text-zinc-400">
                      {tab.filename}
                    </span>
                  </button>
                );
              })}
            </div>

            {/* Piece 1: manifest.json */}
            {activePiece === 'manifest' && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-[12px]">
                <div>
                  <label className="block text-[11px] font-medium text-zinc-600 mb-1">
                    卡带唯一 ID（仅小写字母/数字/连字符）
                  </label>
                  <input
                    type="text"
                    disabled={isOfficial}
                    value={selectedCartridge.manifest.id}
                    onChange={(e) =>
                      updateSelectedUserCartridge((c) => ({
                        ...c,
                        manifest: { ...c.manifest, id: e.target.value },
                      }))
                    }
                    className="w-full h-9 px-3 font-mono border border-zinc-200 rounded-md disabled:bg-zinc-50"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-zinc-600 mb-1">
                    语义版本号（X.Y.Z，项目插入时钉死）
                  </label>
                  <input
                    type="text"
                    disabled={isOfficial}
                    value={selectedCartridge.manifest.version}
                    onChange={(e) =>
                      updateSelectedUserCartridge((c) => ({
                        ...c,
                        manifest: { ...c.manifest, version: e.target.value },
                      }))
                    }
                    className="w-full h-9 px-3 font-mono border border-zinc-200 rounded-md disabled:bg-zinc-50"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-zinc-600 mb-1">
                    中文名称
                  </label>
                  <input
                    type="text"
                    disabled={isOfficial}
                    value={selectedCartridge.manifest.name}
                    onChange={(e) =>
                      updateSelectedUserCartridge((c) => ({
                        ...c,
                        manifest: { ...c.manifest, name: e.target.value },
                      }))
                    }
                    className="w-full h-9 px-3 border border-zinc-200 rounded-md disabled:bg-zinc-50"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-zinc-600 mb-1">
                    类型族属（Family）
                  </label>
                  <input
                    type="text"
                    disabled={isOfficial}
                    value={selectedCartridge.manifest.family}
                    onChange={(e) =>
                      updateSelectedUserCartridge((c) => ({
                        ...c,
                        manifest: { ...c.manifest, family: e.target.value },
                      }))
                    }
                    className="w-full h-9 px-3 border border-zinc-200 rounded-md disabled:bg-zinc-50"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-zinc-600 mb-1">
                    推荐规格说明
                  </label>
                  <input
                    type="text"
                    disabled={isOfficial}
                    value={selectedCartridge.manifest.recommendedSpec}
                    onChange={(e) =>
                      updateSelectedUserCartridge((c) => ({
                        ...c,
                        manifest: { ...c.manifest, recommendedSpec: e.target.value },
                      }))
                    }
                    className="w-full h-9 px-3 border border-zinc-200 rounded-md disabled:bg-zinc-50"
                  />
                </div>
                <div className="flex items-end pb-2">
                  <label className="inline-flex items-center gap-2 text-[12px] text-zinc-700 cursor-pointer">
                    <input
                      type="checkbox"
                      disabled={isOfficial}
                      checked={selectedCartridge.manifest.supportsMultiEpisode}
                      onChange={(e) =>
                        updateSelectedUserCartridge((c) => ({
                          ...c,
                          manifest: { ...c.manifest, supportsMultiEpisode: e.target.checked },
                        }))
                      }
                    />
                    支持多集连载与跨集场记单
                  </label>
                </div>
                <div className="sm:col-span-2">
                  <label className="block text-[11px] font-medium text-zinc-600 mb-1">
                    卡带说明
                  </label>
                  <textarea
                    rows={3}
                    disabled={isOfficial}
                    value={selectedCartridge.manifest.description}
                    onChange={(e) =>
                      updateSelectedUserCartridge((c) => ({
                        ...c,
                        manifest: { ...c.manifest, description: e.target.value },
                      }))
                    }
                    className="w-full p-2.5 border border-zinc-200 rounded-md disabled:bg-zinc-50"
                  />
                </div>
              </div>
            )}

            {/* Piece 2: schema.json */}
            {activePiece === 'schema' && (
              <div className="space-y-3 text-[12px]">
                <div className="flex items-center justify-between">
                  <span className="text-zinc-600">
                    声明该类型特有结构字段，自动挂载至筹备期、分集或分镜表单。
                  </span>
                  {!isOfficial && (
                    <button
                      type="button"
                      onClick={() =>
                        updateSelectedUserCartridge((c) => ({
                          ...c,
                          schema: {
                            fields: [
                              ...c.schema.fields,
                              {
                                key: `field${c.schema.fields.length + 1}`,
                                label: `新增结构字段 ${c.schema.fields.length + 1}`,
                                level: 'episode',
                                fieldType: 'text',
                                placeholder: '填写字段提示',
                                required: false,
                                writableBySkill: true,
                              },
                            ],
                          },
                        }))
                      }
                      className="inline-flex items-center gap-1 h-7 px-2.5 bg-zinc-900 text-white rounded text-[11px]"
                    >
                      <Plus className="w-3 h-3" />
                      新增字段
                    </button>
                  )}
                </div>
                <div className="space-y-2.5">
                  {selectedCartridge.schema.fields.map((field, idx) => (
                    <div
                      key={`${field.key}-${idx}`}
                      className="border border-zinc-200 rounded-md p-3 grid grid-cols-1 sm:grid-cols-12 gap-2.5 items-end"
                    >
                      <div className="sm:col-span-3">
                        <label className="block text-[10px] text-zinc-500 mb-1">字段 Key</label>
                        <input
                          type="text"
                          disabled={isOfficial}
                          value={field.key}
                          onChange={(e) =>
                            updateSelectedUserCartridge((c) => {
                              c.schema.fields[idx].key = e.target.value;
                              return c;
                            })
                          }
                          className="w-full h-8 px-2 font-mono text-[11px] border border-zinc-200 rounded disabled:bg-zinc-50"
                        />
                      </div>
                      <div className="sm:col-span-3">
                        <label className="block text-[10px] text-zinc-500 mb-1">中文名称</label>
                        <input
                          type="text"
                          disabled={isOfficial}
                          value={field.label}
                          onChange={(e) =>
                            updateSelectedUserCartridge((c) => {
                              c.schema.fields[idx].label = e.target.value;
                              return c;
                            })
                          }
                          className="w-full h-8 px-2 text-[11px] border border-zinc-200 rounded disabled:bg-zinc-50"
                        />
                      </div>
                      <div className="sm:col-span-2">
                        <label className="block text-[10px] text-zinc-500 mb-1">层级</label>
                        <select
                          disabled={isOfficial}
                          value={field.level}
                          onChange={(e) =>
                            updateSelectedUserCartridge((c) => {
                              c.schema.fields[idx].level = e.target
                                .value as CartridgeSchemaField['level'];
                              return c;
                            })
                          }
                          className="w-full h-8 px-2 text-[11px] bg-white border border-zinc-200 rounded disabled:bg-zinc-50"
                        >
                          <option value="project">project</option>
                          <option value="episode">episode</option>
                          <option value="scene">scene</option>
                          <option value="shot">shot</option>
                        </select>
                      </div>
                      <div className="sm:col-span-2">
                        <label className="block text-[10px] text-zinc-500 mb-1">输入类型</label>
                        <select
                          disabled={isOfficial}
                          value={field.fieldType}
                          onChange={(e) =>
                            updateSelectedUserCartridge((c) => {
                              c.schema.fields[idx].fieldType = e.target
                                .value as CartridgeSchemaField['fieldType'];
                              return c;
                            })
                          }
                          className="w-full h-8 px-2 text-[11px] bg-white border border-zinc-200 rounded disabled:bg-zinc-50"
                        >
                          <option value="text">单行 text</option>
                          <option value="textarea">多行 textarea</option>
                          <option value="select">下拉 select</option>
                        </select>
                      </div>
                      <div className="sm:col-span-2 flex items-center justify-between gap-1 h-8">
                        <label className="inline-flex items-center gap-1 text-[11px] text-zinc-700">
                          <input
                            type="checkbox"
                            disabled={isOfficial}
                            checked={Boolean(field.writableBySkill)}
                            onChange={(e) =>
                              updateSelectedUserCartridge((c) => {
                                c.schema.fields[idx].writableBySkill = e.target.checked;
                                return c;
                              })
                            }
                          />
                          可写
                        </label>
                        {!isOfficial && (
                          <button
                            type="button"
                            onClick={() =>
                              updateSelectedUserCartridge((c) => {
                                c.schema.fields.splice(idx, 1);
                                return c;
                              })
                            }
                            aria-label="删除字段"
                            className="p-1 text-zinc-400 hover:text-red-600"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>

                {/* A6 Asset Granularity Criterion in Cartridge Schema */}
                <div className="mt-4 pt-4 border-t border-zinc-200 space-y-3">
                  <div className="font-semibold text-zinc-900">
                    资产粒度判据（A6 · 写入卡带规格与资产校验）
                  </div>
                  <p className="text-[11px] text-zinc-500">
                    规范何种主体必须独立成档（能独立发生状态变化或能被镜头独立绑定），何种必须折入母资产属性或子部件（subParts）。
                  </p>
                  <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
                    <div className="sm:col-span-9">
                      <label className="block text-[10px] text-zinc-500 mb-1">独立成档判据规则（standaloneRule）</label>
                      <input
                        type="text"
                        disabled={isOfficial}
                        value={selectedCartridge.assetGranularity?.standaloneRule ?? ''}
                        onChange={(e) =>
                          updateSelectedUserCartridge((c) => ({
                            ...c,
                            assetGranularity: {
                              standaloneRule: e.target.value,
                              standaloneExamples: c.assetGranularity?.standaloneExamples ?? ['主要角色（CHR）', '独立场地（LOC）'],
                              subPartExamples: c.assetGranularity?.subPartExamples ?? ['服饰固定配件', '固定陈设'],
                              maxStandaloneProps: c.assetGranularity?.maxStandaloneProps ?? 6,
                            },
                          }))
                        }
                        className="w-full h-8 px-2.5 text-[11px] border border-zinc-200 rounded disabled:bg-zinc-50"
                      />
                    </div>
                    <div className="sm:col-span-3">
                      <label className="block text-[10px] text-zinc-500 mb-1">独立道具上限（maxStandaloneProps）</label>
                      <input
                        type="number"
                        min={1}
                        max={20}
                        disabled={isOfficial}
                        value={selectedCartridge.assetGranularity?.maxStandaloneProps ?? 6}
                        onChange={(e) =>
                          updateSelectedUserCartridge((c) => ({
                            ...c,
                            assetGranularity: {
                              standaloneRule: c.assetGranularity?.standaloneRule ?? '',
                              standaloneExamples: c.assetGranularity?.standaloneExamples ?? ['主要角色（CHR）'],
                              subPartExamples: c.assetGranularity?.subPartExamples ?? ['附属配件'],
                              maxStandaloneProps: Math.max(1, Number(e.target.value) || 6),
                            },
                          }))
                        }
                        className="w-full h-8 px-2.5 text-[11px] border border-zinc-200 rounded disabled:bg-zinc-50"
                      />
                    </div>
                    <div className="sm:col-span-6">
                      <label className="block text-[10px] text-zinc-500 mb-1">独立成档示例（逗号分隔）</label>
                      <input
                        type="text"
                        disabled={isOfficial}
                        value={(selectedCartridge.assetGranularity?.standaloneExamples ?? []).join('，')}
                        onChange={(e) =>
                          updateSelectedUserCartridge((c) => ({
                            ...c,
                            assetGranularity: {
                              standaloneRule: c.assetGranularity?.standaloneRule ?? '',
                              standaloneExamples: e.target.value
                                .split(/[，,、]+/)
                                .map((s) => s.trim())
                                .filter(Boolean),
                              subPartExamples: c.assetGranularity?.subPartExamples ?? ['附属配件'],
                              maxStandaloneProps: c.assetGranularity?.maxStandaloneProps ?? 6,
                            },
                          }))
                        }
                        className="w-full h-8 px-2.5 text-[11px] border border-zinc-200 rounded disabled:bg-zinc-50"
                      />
                    </div>
                    <div className="sm:col-span-6">
                      <label className="block text-[10px] text-zinc-500 mb-1">折入母资产/子部件示例（逗号分隔）</label>
                      <input
                        type="text"
                        disabled={isOfficial}
                        value={(selectedCartridge.assetGranularity?.subPartExamples ?? []).join('，')}
                        onChange={(e) =>
                          updateSelectedUserCartridge((c) => ({
                            ...c,
                            assetGranularity: {
                              standaloneRule: c.assetGranularity?.standaloneRule ?? '',
                              standaloneExamples: c.assetGranularity?.standaloneExamples ?? ['主要角色（CHR）'],
                              subPartExamples: e.target.value
                                .split(/[，,、]+/)
                                .map((s) => s.trim())
                                .filter(Boolean),
                              maxStandaloneProps: c.assetGranularity?.maxStandaloneProps ?? 6,
                            },
                          }))
                        }
                        className="w-full h-8 px-2.5 text-[11px] border border-zinc-200 rounded disabled:bg-zinc-50"
                      />
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* Piece 3: routing.json */}
            {activePiece === 'routing' && (
              <div className="space-y-4 text-[12px]">
                <p className="text-zinc-500">
                  配置四维标签倾向表；机器保持硬编码裁决优先级（光线听情绪、拍法听形式、节奏听题材、约束维一票否决）。
                </p>
                {(
                  [
                    { key: 'genreDim', label: '题材维 (genreDim · 控景别节奏)', prop: 'scalePacingTendency' },
                    { key: 'emotionDim', label: '情绪维 (emotionDim · 控光线色温)', prop: 'lightingTendency' },
                    { key: 'formatDim', label: '形式维 (formatDim · 控机位拍法)', prop: 'cameraTendency' },
                    { key: 'constraintDim', label: '约束维 (constraintDim · 一票否决)', prop: 'vetoConstraint' },
                  ] as const
                ).map((dim) => (
                  <div key={dim.key} className="border border-zinc-200 rounded-md p-3 space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-zinc-900">{dim.label}</span>
                      {!isOfficial && (
                        <button
                          type="button"
                          onClick={() =>
                            updateSelectedUserCartridge((c) => {
                              c.routing[dim.key].push({
                                value: `opt_${c.routing[dim.key].length + 1}`,
                                label: '新增标签',
                                [dim.prop]: '填写对应倾向描述',
                              });
                              return c;
                            })
                          }
                          className="text-[11px] font-medium text-zinc-700 hover:text-zinc-900 inline-flex items-center gap-1"
                        >
                          <Plus className="w-3 h-3" />
                          添加项
                        </button>
                      )}
                    </div>
                    <div className="space-y-2">
                      {selectedCartridge.routing[dim.key].map((opt, idx) => (
                        <div
                          key={`${opt.value}-${idx}`}
                          className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-center"
                        >
                          <input
                            type="text"
                            disabled={isOfficial}
                            value={opt.value}
                            onChange={(e) =>
                              updateSelectedUserCartridge((c) => {
                                c.routing[dim.key][idx].value = e.target.value;
                                return c;
                              })
                            }
                            placeholder="value"
                            className="sm:col-span-3 h-8 px-2 font-mono text-[11px] border border-zinc-200 rounded disabled:bg-zinc-50"
                          />
                          <input
                            type="text"
                            disabled={isOfficial}
                            value={opt.label}
                            onChange={(e) =>
                              updateSelectedUserCartridge((c) => {
                                c.routing[dim.key][idx].label = e.target.value;
                                return c;
                              })
                            }
                            placeholder="中文标签"
                            className="sm:col-span-3 h-8 px-2 text-[11px] border border-zinc-200 rounded disabled:bg-zinc-50"
                          />
                          <input
                            type="text"
                            disabled={isOfficial}
                            value={opt[dim.prop] ?? ''}
                            onChange={(e) =>
                              updateSelectedUserCartridge((c) => {
                                c.routing[dim.key][idx][dim.prop] = e.target.value;
                                return c;
                              })
                            }
                            placeholder="路由倾向 / 否决规则描述"
                            className="sm:col-span-5 h-8 px-2 text-[11px] border border-zinc-200 rounded disabled:bg-zinc-50"
                          />
                          {!isOfficial && (
                            <button
                              type="button"
                              onClick={() =>
                                updateSelectedUserCartridge((c) => {
                                  c.routing[dim.key].splice(idx, 1);
                                  return c;
                                })
                              }
                              aria-label="删除路由项"
                              className="sm:col-span-1 p-1 text-zinc-400 hover:text-red-600 justify-self-end"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )}

            {/* Piece 4: budget.json */}
            {activePiece === 'budget' && (
              <div className="space-y-4 text-[12px]">
                {selectedCartridge.budget.calibrationStatus === 'pending_calibration' && (
                  <div className="bg-amber-50 border border-amber-300 rounded-md p-3 flex flex-wrap items-center justify-between gap-2 text-amber-950">
                    <div className="flex items-start gap-2">
                      <AlertTriangle className="w-4 h-4 text-[#C2410C] shrink-0 mt-0.5" />
                      <span>
                        <strong>【待校准】</strong>
                        当前预算参数为模板初始值或 AI 起草参考值，须经真实样片试拍校准后再确认为正式基准。
                      </span>
                    </div>
                    {!isOfficial && (
                      <button
                        type="button"
                        onClick={() =>
                          updateSelectedUserCartridge((c) => ({
                            ...c,
                            budget: { ...c.budget, calibrationStatus: 'calibrated' },
                          }))
                        }
                        className="h-7 px-2.5 bg-zinc-900 text-white rounded text-[11px] font-medium shrink-0"
                      >
                        标记为已实测校准
                      </button>
                    )}
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  {(
                    [
                      { key: 'calibratedMaxDurationSec', label: '单集校准最大时长（秒）' },
                      { key: 'recommendedScenesMin', label: '推荐最小场数' },
                      { key: 'recommendedScenesMax', label: '推荐最大场数' },
                      { key: 'maxShotsPerMinuteDialogue', label: '对话密度上限（镜/分）' },
                      { key: 'maxShotsPerMinuteAction', label: '动作密度上限（镜/分）' },
                      { key: 'durationDeviationWarnPct', label: '时长偏差警告阈值（%）' },
                      { key: 'durationDeviationCriticalPct', label: '时长偏差高危阈值（%）' },
                      { key: 'negativeConstraintMaxCount', label: '负面约束条目上限（1–20）' },
                      { key: 'defaultClipMaxSec', label: '交付 CLIP 默认上限（3–30s）' },
                    ] as const
                  ).map((item) => (
                    <div key={item.key}>
                      <label className="block text-[11px] font-medium text-zinc-600 mb-1">
                        {item.label}
                      </label>
                      <input
                        type="number"
                        disabled={isOfficial}
                        value={selectedCartridge.budget[item.key]}
                        onChange={(e) =>
                          updateSelectedUserCartridge((c) => ({
                            ...c,
                            budget: {
                              ...c.budget,
                              [item.key]: Number(e.target.value),
                            },
                          }))
                        }
                        className="w-full h-9 px-3 font-mono border border-zinc-200 rounded-md disabled:bg-zinc-50"
                      />
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Piece 5: qa_rules.json */}
            {activePiece === 'qa_rules' && (
              <div className="space-y-3 text-[12px]">
                <div className="flex items-center justify-between">
                  <span className="text-zinc-600">
                    注册进中立 QA 治理引擎的规则集，支持绑定当前卡带的专属必填字段。
                  </span>
                  {!isOfficial && (
                    <button
                      type="button"
                      onClick={() =>
                        updateSelectedUserCartridge((c) => ({
                          ...c,
                          qaRules: [
                            ...c.qaRules,
                            {
                              id: `rule-${c.qaRules.length + 1}`,
                              category: '卡带专属规则',
                              severity: 'warning',
                              title: '新增治理校验规则',
                              description: '说明该规则检查的依据',
                              checkType: 'duration_budget_deviation',
                            },
                          ],
                        }))
                      }
                      className="inline-flex items-center gap-1 h-7 px-2.5 bg-zinc-900 text-white rounded text-[11px]"
                    >
                      <Plus className="w-3 h-3" />
                      新增 QA 规则
                    </button>
                  )}
                </div>

                <div className="space-y-2.5">
                  {selectedCartridge.qaRules.map((rule, idx) => (
                    <div
                      key={`${rule.id}-${idx}`}
                      className="border border-zinc-200 rounded-md p-3 space-y-2"
                    >
                      <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
                        <input
                          type="text"
                          disabled={isOfficial}
                          value={rule.id}
                          onChange={(e) =>
                            updateSelectedUserCartridge((c) => {
                              c.qaRules[idx].id = e.target.value;
                              return c;
                            })
                          }
                          placeholder="规则 ID"
                          className="sm:col-span-2 h-8 px-2 font-mono text-[11px] border border-zinc-200 rounded disabled:bg-zinc-50"
                        />
                        <input
                          type="text"
                          disabled={isOfficial}
                          value={rule.title}
                          onChange={(e) =>
                            updateSelectedUserCartridge((c) => {
                              c.qaRules[idx].title = e.target.value;
                              return c;
                            })
                          }
                          placeholder="规则标题"
                          className="sm:col-span-4 h-8 px-2 text-[11px] border border-zinc-200 rounded disabled:bg-zinc-50"
                        />
                        <select
                          disabled={isOfficial}
                          value={rule.severity}
                          onChange={(e) =>
                            updateSelectedUserCartridge((c) => {
                              c.qaRules[idx].severity = e.target
                                .value as CartridgeQARuleSpec['severity'];
                              return c;
                            })
                          }
                          className="sm:col-span-2 h-8 px-2 text-[11px] bg-white border border-zinc-200 rounded disabled:bg-zinc-50"
                        >
                          <option value="critical">critical</option>
                          <option value="warning">warning</option>
                          <option value="suggestion">suggestion</option>
                        </select>
                        <select
                          disabled={isOfficial}
                          value={rule.checkType}
                          onChange={(e) =>
                            updateSelectedUserCartridge((c) => {
                              c.qaRules[idx].checkType = e.target
                                .value as CartridgeQARuleSpec['checkType'];
                              return c;
                            })
                          }
                          className="sm:col-span-3 h-8 px-2 text-[11px] bg-white border border-zinc-200 rounded disabled:bg-zinc-50"
                        >
                          {QA_CHECK_TYPE_OPTIONS.map((opt) => (
                            <option key={opt.value} value={opt.value}>
                              {opt.label}
                            </option>
                          ))}
                        </select>
                        {!isOfficial && (
                          <button
                            type="button"
                            onClick={() =>
                              updateSelectedUserCartridge((c) => {
                                c.qaRules.splice(idx, 1);
                                return c;
                              })
                            }
                            aria-label="删除 QA 规则"
                            className="sm:col-span-1 p-1 text-zinc-400 hover:text-red-600 justify-self-end"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                      {rule.checkType === 'required_extension_field' && (
                        <div className="grid grid-cols-2 gap-2">
                          <select
                            disabled={isOfficial}
                            value={rule.targetFieldLevel || 'episode'}
                            onChange={(e) =>
                              updateSelectedUserCartridge((c) => {
                                c.qaRules[idx].targetFieldLevel = e.target.value as
                                  | 'project'
                                  | 'episode';
                                return c;
                              })
                            }
                            className="h-8 px-2 text-[11px] bg-white border border-zinc-200 rounded disabled:bg-zinc-50"
                          >
                            <option value="project">project 层字段</option>
                            <option value="episode">episode 层字段</option>
                          </select>
                          <input
                            type="text"
                            disabled={isOfficial}
                            value={rule.targetFieldKey || ''}
                            onChange={(e) =>
                              updateSelectedUserCartridge((c) => {
                                c.qaRules[idx].targetFieldKey = e.target.value;
                                return c;
                              })
                            }
                            placeholder="对应 schema.json 的字段 key"
                            className="h-8 px-2 font-mono text-[11px] border border-zinc-200 rounded disabled:bg-zinc-50"
                          />
                        </div>
                      )}
                    </div>
                  ))}
                </div>

                {/* D3 Extensible Cliche Imagery Blacklist */}
                <div className="pt-4 border-t border-zinc-200 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <div className="text-[12px] font-semibold text-zinc-900">
                        D3 俗套意象黑名单（{(selectedCartridge.clicheImageryBlacklist ?? []).length} 项）
                      </div>
                      <div className="text-[11px] text-zinc-500">
                        编译/QA 命中下列意象将直接打回该镜，要求以本片已建立的 imagerySystem 内部解决。
                      </div>
                    </div>
                    {!isOfficial && (
                      <button
                        type="button"
                        onClick={() =>
                          updateSelectedUserCartridge((c) => ({
                            ...c,
                            clicheImageryBlacklist: [
                              ...(c.clicheImageryBlacklist ?? []),
                              {
                                id: `cliche-${(c.clicheImageryBlacklist ?? []).length + 1}`,
                                term: '新增俗套意象',
                                aliases: [],
                                reason: '禁止替代本片核心视觉意象收束',
                              },
                            ],
                          }))
                        }
                        className="inline-flex items-center gap-1 h-7 px-2.5 bg-zinc-900 text-white rounded text-[11px]"
                      >
                        <Plus className="w-3 h-3" />
                        新增黑名单词条
                      </button>
                    )}
                  </div>
                  <div className="space-y-2">
                    {(selectedCartridge.clicheImageryBlacklist ?? []).map((entry, idx) => (
                      <div
                        key={`${entry.id}-${idx}`}
                        className="border border-zinc-200 rounded-md p-2.5 grid grid-cols-1 sm:grid-cols-12 gap-2"
                      >
                        <input
                          type="text"
                          disabled={isOfficial}
                          value={entry.term}
                          onChange={(e) =>
                            updateSelectedUserCartridge((c) => {
                              const next = [...(c.clicheImageryBlacklist ?? [])];
                              next[idx] = { ...next[idx], term: e.target.value };
                              return { ...c, clicheImageryBlacklist: next };
                            })
                          }
                          placeholder="禁用意象词"
                          className="sm:col-span-3 h-8 px-2 text-[11px] border border-zinc-200 rounded disabled:bg-zinc-50"
                        />
                        <input
                          type="text"
                          disabled={isOfficial}
                          value={(entry.aliases ?? []).join(', ')}
                          onChange={(e) =>
                            updateSelectedUserCartridge((c) => {
                              const next = [...(c.clicheImageryBlacklist ?? [])];
                              next[idx] = {
                                ...next[idx],
                                aliases: e.target.value
                                  .split(/[，,]+/)
                                  .map((s) => s.trim())
                                  .filter(Boolean),
                              };
                              return { ...c, clicheImageryBlacklist: next };
                            })
                          }
                          placeholder="同义变体（逗号分隔）"
                          className="sm:col-span-4 h-8 px-2 text-[11px] border border-zinc-200 rounded disabled:bg-zinc-50"
                        />
                        <input
                          type="text"
                          disabled={isOfficial}
                          value={entry.reason}
                          onChange={(e) =>
                            updateSelectedUserCartridge((c) => {
                              const next = [...(c.clicheImageryBlacklist ?? [])];
                              next[idx] = { ...next[idx], reason: e.target.value };
                              return { ...c, clicheImageryBlacklist: next };
                            })
                          }
                          placeholder="打回说明"
                          className="sm:col-span-4 h-8 px-2 text-[11px] border border-zinc-200 rounded disabled:bg-zinc-50"
                        />
                        {!isOfficial && (
                          <button
                            type="button"
                            onClick={() =>
                              updateSelectedUserCartridge((c) => ({
                                ...c,
                                clicheImageryBlacklist: (c.clicheImageryBlacklist ?? []).filter(
                                  (_, i) => i !== idx
                                ),
                              }))
                            }
                            aria-label="删除黑名单词条"
                            className="sm:col-span-1 p-1 text-zinc-400 hover:text-red-600 justify-self-end"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            )}

            {/* Piece 6: experts/ (Author-Owned Redline Rule PRD 5.3) */}
            {activePiece === 'experts' && (
              <div className="grid grid-cols-1 md:grid-cols-12 gap-4 text-[12px]">
                <div className="md:col-span-4 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-zinc-800">
                      专家组（{selectedCartridge.experts.length}）
                    </span>
                    {!isOfficial && (
                      <button
                        type="button"
                        onClick={() =>
                          updateSelectedUserCartridge((c) => {
                            c.experts.push({
                              id: `expert_${c.experts.length + 1}`,
                              name: `新增专家 ${c.experts.length + 1}`,
                              englishName: `Expert ${c.experts.length + 1}`,
                              version: '1.0.0',
                              enabled: true,
                              stageScope: '分镜与成词阶段',
                              description: '自定义专家职责说明',
                              inputContract: ['routingSheet', 'visualConstitution', 'activeShot'],
                              outputContract: ['结构化白名单修改提案'],
                              writableFields: ['shot.lighting'],
                              redline:
                                '严禁编造事实，严禁静默覆盖已定版资产或写入受保护结构字段。',
                              method: '优先确保单镜清晰可控与空间连续性一致。',
                            });
                            return c;
                          })
                        }
                        className="text-[11px] font-medium text-zinc-700 hover:text-zinc-900 inline-flex items-center gap-1"
                      >
                        <Plus className="w-3 h-3" />
                        新增专家
                      </button>
                    )}
                  </div>
                  {selectedCartridge.experts.map((ex, idx) => (
                    <button
                      key={`${ex.id}-${idx}`}
                      type="button"
                      onClick={() => setSelectedExpertIdx(idx)}
                      className={`w-full text-left p-2.5 rounded border ${
                        idx === selectedExpertIdx
                          ? 'border-zinc-900 bg-zinc-100'
                          : 'border-zinc-200 bg-white hover:bg-zinc-50'
                      }`}
                    >
                      <div className="font-semibold text-zinc-900">{ex.name}</div>
                      <div className="text-[11px] font-mono text-zinc-500">{ex.id}</div>
                    </button>
                  ))}
                </div>

                {activeExpert && (
                  <div className="md:col-span-8 space-y-3">
                    <div className="grid grid-cols-2 gap-2.5">
                      <div>
                        <label className="block text-[10px] text-zinc-500 mb-1">专家名称</label>
                        <input
                          type="text"
                          disabled={isOfficial}
                          value={activeExpert.name}
                          onChange={(e) =>
                            updateSelectedUserCartridge((c) => {
                              c.experts[selectedExpertIdx].name = e.target.value;
                              return c;
                            })
                          }
                          className="w-full h-8 px-2.5 border border-zinc-200 rounded disabled:bg-zinc-50"
                        />
                      </div>
                      <div>
                        <label className="block text-[10px] text-zinc-500 mb-1">
                          写入白名单（逗号分隔，禁止受保护字段）
                        </label>
                        <input
                          type="text"
                          disabled={isOfficial}
                          value={activeExpert.writableFields.join(', ')}
                          onChange={(e) =>
                            updateSelectedUserCartridge((c) => {
                              c.experts[selectedExpertIdx].writableFields = e.target.value
                                .split(/[,，]+/)
                                .map((s) => s.trim())
                                .filter(Boolean);
                              return c;
                            })
                          }
                          className="w-full h-8 px-2.5 font-mono text-[11px] border border-zinc-200 rounded disabled:bg-zinc-50"
                        />
                      </div>
                    </div>

                    {/* Redline Segment: Author-Owned in Workshop, Always Locked at Runtime */}
                    <div className="border border-zinc-300 rounded-md p-3 bg-zinc-50 space-y-1.5">
                      <div className="flex items-center justify-between text-[11px]">
                        <span className="font-semibold text-zinc-900 inline-flex items-center gap-1.5">
                          <Lock className="w-3.5 h-3.5 text-[#C2410C]" />
                          redline.md（红线段）
                        </span>
                        <span className="text-zinc-500">
                          {redlineEditable
                            ? '自建卡带作者在工坊可编辑 · 项目运行期仍强锁只读'
                            : '官方卡带红线永久只读'}
                        </span>
                      </div>
                      <textarea
                        rows={3}
                        disabled={!redlineEditable}
                        value={activeExpert.redline}
                        onChange={(e) =>
                          updateSelectedUserCartridge((c) => {
                            c.experts[selectedExpertIdx].redline = e.target.value;
                            return c;
                          })
                        }
                        className="w-full p-2.5 text-[12px] bg-white border border-zinc-200 rounded disabled:bg-zinc-100 disabled:text-zinc-600"
                      />
                    </div>

                    {/* Method Segment */}
                    <div className="space-y-1">
                      <label className="block text-[11px] font-semibold text-zinc-800">
                        method.md（方法段 · 创作流派与执行打法）
                      </label>
                      <textarea
                        rows={3}
                        disabled={isOfficial}
                        value={activeExpert.method}
                        onChange={(e) =>
                          updateSelectedUserCartridge((c) => {
                            c.experts[selectedExpertIdx].method = e.target.value;
                            return c;
                          })
                        }
                        className="w-full p-2.5 text-[12px] border border-zinc-200 rounded disabled:bg-zinc-50"
                      />
                    </div>
                  </div>
                )}
              </div>
            )}
          </section>

          {/* AI 制带助手（提案制 · PRD 5.5） */}
          <section className="bg-white border border-zinc-200 rounded-lg p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-[14px] font-semibold text-zinc-900 flex items-center gap-1.5">
                  <Sparkles className="w-4 h-4 text-[#C2410C]" />
                  AI 制带助手（提案制 · 中立规格 · 绝不静默改带）
                </h3>
                <p className="text-[11px] text-zinc-500 mt-0.5">
                  仅理解机器五件套协议，支持 5 种协助模式；超出当前挂载点的能力将停止起草并上报缺口，所有预算建议自动标注「待校准」。
                </p>
              </div>
            </div>

            {/* 5 Mode Tabs */}
            <div className="flex flex-wrap gap-1.5">
              {AI_MODES.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => {
                    setAiMode(m.id);
                    setAiProposal(null);
                  }}
                  className={`h-8 px-3 rounded-md text-[12px] font-medium border transition-colors ${
                    aiMode === m.id
                      ? 'bg-zinc-900 text-white border-zinc-900'
                      : 'bg-white text-zinc-700 border-zinc-200 hover:bg-zinc-50'
                  }`}
                >
                  {m.label}
                </button>
              ))}
            </div>

            <div className="text-[11px] text-zinc-500">
              {AI_MODES.find((m) => m.id === aiMode)?.hint}
            </div>

            <div className="flex flex-col sm:flex-row gap-2">
              <input
                type="text"
                value={aiPrompt}
                onChange={(e) => setAiPrompt(e.target.value)}
                placeholder={
                  aiMode === 'full_draft'
                    ? '描述你要制作的新视频类型，例如：科普知识动画、纪录片人物访谈、或测试「交互式分支多结局播放器」触发缺口上报…'
                    : aiMode === 'derive_diff'
                    ? '说明想基于当前卡带做什么差异化改造…'
                    : '输入对当前配置件或报错的协助指令…'
                }
                className="flex-1 min-w-0 h-9 px-3 text-[12px] border border-zinc-200 rounded-md focus:outline-none focus:border-zinc-400"
              />
              <button
                type="button"
                disabled={aiRunning}
                onClick={() => handleRunAIAssist()}
                className="inline-flex items-center justify-center gap-1.5 h-9 px-4 rounded-md bg-zinc-900 text-white text-[12px] font-medium hover:bg-zinc-800 disabled:opacity-50 shrink-0"
              >
                <Wrench className="w-3.5 h-3.5" />
                {aiRunning ? '分析规格中…' : '生成卡带提案'}
              </button>
            </div>

            {/* AI Proposal Output */}
            {aiProposal && (
              <div className="border border-zinc-200 rounded-md p-4 bg-zinc-50/70 space-y-3 text-[12px]">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-zinc-900 inline-flex items-center gap-1.5">
                    <FileCode2 className="w-4 h-4 text-zinc-600" />
                    AI 制带提案（{aiProposal.source === 'gemini' ? 'Gemini 规格助手' : '本地中立规格引擎'}）
                  </span>
                  {aiProposal.budgetPendingCalibration && (
                    <span className="text-[11px] font-semibold text-[#C2410C]">
                      含预算参数 · 待实测校准
                    </span>
                  )}
                </div>

                <p className="text-zinc-700 leading-relaxed">{aiProposal.summary}</p>

                {/* Mount Point Gap Hard-Stop Report */}
                {aiProposal.mountPointGap && (
                  <div className="bg-amber-50 border border-amber-300 rounded-md p-3.5 space-y-1.5 text-amber-950">
                    <div className="font-semibold flex items-center gap-1.5">
                      <AlertTriangle className="w-4 h-4 text-[#C2410C]" />
                      挂载点能力缺口上报（已中止凑合起草并存档）
                    </div>
                    <div className="text-[11px]">
                      <strong>缺失挂载点：</strong>
                      {aiProposal.mountPointGap.missingMountPoint}
                    </div>
                    <div className="text-[11px] text-amber-900">
                      {aiProposal.mountPointGap.explanation}
                    </div>
                  </div>
                )}

                {/* Clarifying Questions Step (Full Draft Mode) */}
                {aiProposal.clarifyingQuestions && aiProposal.clarifyingQuestions.length > 0 && (
                  <div className="space-y-2.5 pt-1">
                    {aiProposal.clarifyingQuestions.map((q) => (
                      <div key={q.id}>
                        <label className="block text-[11px] font-medium text-zinc-800 mb-1">
                          {q.question}
                        </label>
                        <input
                          type="text"
                          value={clarifyAnswers[q.id] ?? ''}
                          onChange={(e) =>
                            setClarifyAnswers((prev) => ({ ...prev, [q.id]: e.target.value }))
                          }
                          placeholder={q.placeholder}
                          className="w-full h-8 px-2.5 text-[12px] bg-white border border-zinc-200 rounded"
                        />
                      </div>
                    ))}
                    <button
                      type="button"
                      onClick={() => handleRunAIAssist(clarifyAnswers)}
                      className="h-8 px-3.5 rounded bg-zinc-900 text-white text-[12px] font-medium hover:bg-zinc-800"
                    >
                      提交答复并起草五件套提案
                    </button>
                  </div>
                )}

                {/* Selectable Per-File Change Checklist */}
                {aiProposal.changes.length > 0 && (
                  <div className="space-y-2 pt-1">
                    <div className="text-[11px] font-semibold text-zinc-700">
                      提案变更清单（勾选要应用的条目，未勾选不写入）：
                    </div>
                    {aiProposal.changes.map((chg) => {
                      const checked = selectedChangeIds.includes(chg.id);
                      return (
                        <label
                          key={chg.id}
                          className="flex items-start gap-2.5 p-2.5 bg-white border border-zinc-200 rounded cursor-pointer"
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() =>
                              setSelectedChangeIds((prev) =>
                                prev.includes(chg.id)
                                  ? prev.filter((id) => id !== chg.id)
                                  : [...prev, chg.id]
                              )
                            }
                            className="mt-0.5"
                          />
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="font-mono text-[10px] text-zinc-500">
                                [{chg.piece} · {chg.action}]
                              </span>
                              <span className="font-medium text-zinc-900">{chg.title}</span>
                            </div>
                            <div className="text-[11px] text-zinc-600 mt-0.5">{chg.detail}</div>
                          </div>
                        </label>
                      );
                    })}
                    <div className="flex items-center justify-between pt-1 gap-2">
                      {isOfficial ? (
                        <span className="text-[11px] text-amber-800">
                          当前选中的是官方只读卡带，请先点击右上角「克隆当前卡带为自建」后再应用提案。
                        </span>
                      ) : (
                        <span className="text-[11px] text-zinc-500">
                          已勾选 {selectedChangeIds.length} / {aiProposal.changes.length} 项
                        </span>
                      )}
                      <button
                        type="button"
                        disabled={isOfficial || selectedChangeIds.length === 0}
                        onClick={handleApplySelectedAIChanges}
                        className="h-8 px-3.5 rounded bg-zinc-900 text-white text-[12px] font-medium hover:bg-zinc-800 disabled:opacity-40"
                      >
                        确认应用勾选提案
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
