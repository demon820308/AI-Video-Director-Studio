import { useState } from 'react';
import { CheckCircle2, Clock, Plus, Cpu, Sparkles, ChevronDown } from 'lucide-react';
import {
  PRODUCTION_STAGES,
  type KeyDecision,
  type ProductionStage,
  type Project,
  type ProjectStatus,
  type SkillDefinition,
  type SkillId,
  type WorkspaceView,
} from '../types/studio';
import { NextStepGuide } from './NextStepGuide';

interface ProjectOverviewProps {
  project: Project;
  skills: SkillDefinition[];
  skillBusyId: SkillId | null;
  genBusy?: boolean;
  aiConfigured: boolean;
  onUpdateProject: (updater: (prev: Project) => Project, logSummary?: string) => void;
  onRunSkill: (skillId: SkillId, useGemini: boolean) => void;
  onNavigate: (view: WorkspaceView) => void;
  onGenerateBible: () => void;
}

export function ProjectOverview({
  project,
  skills,
  skillBusyId,
  genBusy = false,
  aiConfigured,
  onUpdateProject,
  onRunSkill,
  onNavigate,
  onGenerateBible,
}: ProjectOverviewProps) {
  const [newTopic, setNewTopic] = useState('');
  const [newDecision, setNewDecision] = useState('');
  const [newRationale, setNewRationale] = useState('');
  const [decisionError, setDecisionError] = useState('');

  const activeStageIndex =
    PRODUCTION_STAGES.find((s) => s.id === project.stage)?.index ?? 1;

  const handleAddDecision = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTopic.trim() || !newDecision.trim()) {
      setDecisionError('请填写决策主题与具体方案。');
      return;
    }
    setDecisionError('');
    const created: KeyDecision = {
      id: `dec-${Date.now().toString(36)}`,
      topic: newTopic.trim(),
      decision: newDecision.trim(),
      rationale: newRationale.trim() || '导演创作确认',
      status: '待决策',
      owner: '创作者',
      updatedAt: new Date().toISOString(),
    };
    onUpdateProject(
      (prev) => ({
        ...prev,
        bible: {
          ...prev.bible,
          keyDecisions: [created, ...prev.bible.keyDecisions],
        },
      }),
      `新增 Project Bible 关键决策：${created.topic}`
    );
    setNewTopic('');
    setNewDecision('');
    setNewRationale('');
  };

  const handleToggleDecisionStatus = (id: string) => {
    onUpdateProject(
      (prev) => ({
        ...prev,
        bible: {
          ...prev.bible,
          keyDecisions: prev.bible.keyDecisions.map((d) =>
            d.id === id
              ? {
                  ...d,
                  status: d.status === '已锁定' ? '待决策' : '已锁定',
                  updatedAt: new Date().toISOString(),
                }
              : d
          ),
        },
      }),
      '更新 Project Bible 关键决策锁定状态'
    );
  };

  return (
    <div className="max-w-[1280px] mx-auto px-4 sm:px-6 lg:px-8 py-7 space-y-7">
      {/* Header & Stage Selector */}
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
        <div>
          <div className="text-xs text-[#64748B] tabular-nums">
            {project.genre} · 画幅 {project.aspectRatio} · 目标时长 {project.targetDurationSec} 秒
          </div>
          <h1 className="text-2xl font-bold tracking-tight text-[#111827] mt-1">
            {project.title}
            {project.englishTitle && (
              <span className="ml-2.5 text-base font-medium text-[#64748B]">
                {project.englishTitle}
              </span>
            )}
          </h1>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-2">
            <label htmlFor="project-status-select" className="text-xs text-[#64748B] whitespace-nowrap">
              项目状态
            </label>
            <select
              id="project-status-select"
              value={project.status}
              onChange={(e) =>
                onUpdateProject(
                  (prev) => ({ ...prev, status: e.target.value as ProjectStatus }),
                  `将项目状态变更为「${e.target.value}」`
                )
              }
              className="rounded-md border border-[#DCE1E8] bg-white px-2.5 py-1.5 text-xs font-medium text-[#111827]"
            >
              <option value="构思中">构思中</option>
              <option value="制作中">制作中</option>
              <option value="QA 审查中">QA 审查中</option>
              <option value="已定稿">已定稿</option>
            </select>
          </div>
        </div>
      </div>

      {/* Dynamic Next-Step Guide */}
      <NextStepGuide
        project={project}
        aiConfigured={aiConfigured}
        busy={genBusy}
        onNavigate={onNavigate}
        onTriggerGenerate={() => onGenerateBible()}
      />

      {/* 12-stage Core Production Pipeline (PRD 4.1) */}
      <section className="bg-white border border-[#E2E8F0] rounded-lg p-5">
        <div className="flex items-center justify-between gap-4 mb-4">
          <h2 className="text-sm font-semibold text-[#111827]">
            制作里程碑（12 阶段 · 当前第 {activeStageIndex} 阶段）
          </h2>
          <span className="text-xs text-[#64748B]">点击任意阶段可切换当前制作里程碑</span>
        </div>

        <div className="grid grid-cols-3 sm:grid-cols-4 lg:grid-cols-6 xl:grid-cols-12 gap-1.5">
          {PRODUCTION_STAGES.map((stage) => {
            const isCurrent = stage.id === project.stage;
            const isCompleted = stage.index < activeStageIndex;
            return (
              <button
                key={stage.id}
                type="button"
                onClick={() =>
                  onUpdateProject(
                    (prev) => ({ ...prev, stage: stage.id as ProductionStage }),
                    `推进制作阶段至 ${stage.index}. ${stage.label}`
                  )
                }
                className={`px-2 py-2 rounded-md text-left border transition-colors ${
                  isCurrent
                    ? 'bg-[#18181B] border-[#18181B] text-white'
                    : isCompleted
                    ? 'bg-[#F8FAFC] border-[#DCE1E8] text-[#111827]'
                    : 'bg-white border-[#ECEEF2] text-[#64748B] hover:border-[#CBD5E1]'
                }`}
              >
                <div
                  className={`font-mono text-[10px] tabular-nums ${
                    isCurrent ? 'text-[#FDBA74]' : isCompleted ? 'text-[#16A34A]' : 'text-[#94A3B8]'
                  }`}
                >
                  {String(stage.index).padStart(2, '0')}
                </div>
                <div className="text-xs font-medium mt-0.5 truncate">{stage.shortLabel}</div>
              </button>
            );
          })}
        </div>
      </section>

      {/* Collapsible Advanced Skills Bar */}
      <details className="bg-white border border-[#E2E8F0] rounded-lg group">
        <summary className="px-5 py-4 cursor-pointer list-none flex items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-[#111827]">
              高级：五大专业 Skill 独立审校（点击展开）
            </h2>
            <p className="text-xs text-[#64748B] mt-0.5">
              用于深度精修阶段的导演、资产、调度、镜头与摄影专业审查，提案经确认后写入项目。
            </p>
          </div>
          <div className="flex items-center gap-3 shrink-0">
            <span className="text-xs text-[#64748B]">
              {aiConfigured ? 'AI 推理已就绪' : '未配置模型'}
            </span>
            <ChevronDown className="h-4 w-4 text-[#64748B] transition-transform group-open:rotate-180" />
          </div>
        </summary>

        <div className="px-5 pb-5 pt-1 grid grid-cols-1 md:grid-cols-2 xl:grid-cols-5 gap-3">
          {skills.map((skill) => {
            const busy = skillBusyId === skill.id;
            return (
              <div
                key={skill.id}
                className="flex flex-col justify-between p-3.5 rounded-md border border-[#E2E8F0] bg-[#FAFBFD]"
              >
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[13px] font-semibold text-[#111827]">{skill.name}</span>
                    <span className="font-mono text-[11px] text-[#64748B]">v{skill.version}</span>
                  </div>
                  <p className="text-xs text-[#64748B] mt-1.5 leading-relaxed">
                    {skill.stageScope}
                  </p>
                </div>

                <div className="mt-3.5 pt-3 border-t border-[#ECEEF2]">
                  <button
                    type="button"
                    disabled={!skill.enabled || Boolean(skillBusyId)}
                    onClick={() => onRunSkill(skill.id, true)}
                    className="w-full inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-md bg-[#18181B] text-xs font-medium text-white hover:bg-[#27272A] disabled:opacity-50 whitespace-nowrap"
                  >
                    <Cpu className="h-3 w-3" />
                    <span>{busy ? 'AI 审查中...' : 'AI 专业审查'}</span>
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </details>

      {/* Project Specs + Project Bible Split */}
      <div className="grid grid-cols-1 xl:grid-cols-3 gap-6 items-start">
        <section className="xl:col-span-2 bg-white border border-[#E2E8F0] rounded-lg p-6 space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold text-[#111827]">Project Bible 统一创作规范</h2>
              <p className="text-xs text-[#64748B] mt-0.5">
                作为全片唯一事实源，指导拆场、资产建档、分镜摄影与 Prompt 合成。
              </p>
            </div>
            <button
              type="button"
              disabled={genBusy}
              onClick={onGenerateBible}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[#DCE1E8] bg-white text-xs font-medium text-[#111827] hover:bg-[#F8FAFC] disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <Sparkles className="h-3.5 w-3.5 text-[#C2410C]" />
              <span>{genBusy ? 'AI 生成中...' : 'AI 一键生成总纲'}</span>
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="md:col-span-2">
              <label htmlFor="overview-synopsis" className="block text-xs font-medium text-[#475569] mb-1">
                项目简介与故事核
              </label>
              <textarea
                id="overview-synopsis"
                rows={2}
                value={project.synopsis}
                onChange={(e) =>
                  onUpdateProject((prev) => ({ ...prev, synopsis: e.target.value }))
                }
                className="w-full rounded-md border border-[#DCE1E8] bg-[#FAFBFD] px-3 py-2 text-[13px] text-[#111827] focus:border-[#18181B] focus:bg-white focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="bible-theme" className="block text-xs font-medium text-[#475569] mb-1">
                核心主题
              </label>
              <textarea
                id="bible-theme"
                rows={2}
                value={project.bible.coreTheme}
                onChange={(e) =>
                  onUpdateProject((prev) => ({
                    ...prev,
                    bible: { ...prev.bible, coreTheme: e.target.value },
                  }))
                }
                className="w-full rounded-md border border-[#DCE1E8] bg-[#FAFBFD] px-3 py-2 text-[13px] text-[#111827] focus:border-[#18181B] focus:bg-white focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="bible-tone" className="block text-xs font-medium text-[#475569] mb-1">
                影调与叙事节奏
              </label>
              <textarea
                id="bible-tone"
                rows={2}
                value={project.bible.toneAndPacing}
                onChange={(e) =>
                  onUpdateProject((prev) => ({
                    ...prev,
                    bible: { ...prev.bible, toneAndPacing: e.target.value },
                  }))
                }
                className="w-full rounded-md border border-[#DCE1E8] bg-[#FAFBFD] px-3 py-2 text-[13px] text-[#111827] focus:border-[#18181B] focus:bg-white focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="bible-color" className="block text-xs font-medium text-[#475569] mb-1">
                色彩脚本（Color Script）
              </label>
              <textarea
                id="bible-color"
                rows={2}
                value={project.bible.colorScript}
                onChange={(e) =>
                  onUpdateProject((prev) => ({
                    ...prev,
                    bible: { ...prev.bible, colorScript: e.target.value },
                  }))
                }
                className="w-full rounded-md border border-[#DCE1E8] bg-[#FAFBFD] px-3 py-2 text-[13px] text-[#111827] focus:border-[#18181B] focus:bg-white focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="bible-lighting" className="block text-xs font-medium text-[#475569] mb-1">
                光线与摄影规则
              </label>
              <textarea
                id="bible-lighting"
                rows={2}
                value={project.bible.lightingRules}
                onChange={(e) =>
                  onUpdateProject((prev) => ({
                    ...prev,
                    bible: { ...prev.bible, lightingRules: e.target.value },
                  }))
                }
                className="w-full rounded-md border border-[#DCE1E8] bg-[#FAFBFD] px-3 py-2 text-[13px] text-[#111827] focus:border-[#18181B] focus:bg-white focus:outline-none"
              />
            </div>

            <div className="md:col-span-2">
              <label htmlFor="bible-continuity" className="block text-xs font-medium text-[#475569] mb-1">
                全片连续性硬约束（服装 / 道具 / 空间）
              </label>
              <textarea
                id="bible-continuity"
                rows={2}
                value={project.bible.continuityRules}
                onChange={(e) =>
                  onUpdateProject((prev) => ({
                    ...prev,
                    bible: { ...prev.bible, continuityRules: e.target.value },
                  }))
                }
                className="w-full rounded-md border border-[#DCE1E8] bg-[#FAFBFD] px-3 py-2 text-[13px] text-[#111827] focus:border-[#18181B] focus:bg-white focus:outline-none"
              />
            </div>
          </div>
        </section>

        {/* Key Decisions Panel */}
        <section className="bg-white border border-[#E2E8F0] rounded-lg p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-[#111827]">关键创作决策</h2>
            <span className="text-xs text-[#64748B] tabular-nums">
              已锁 {project.bible.keyDecisions.filter((d) => d.status === '已锁定').length} /{' '}
              {project.bible.keyDecisions.length}
            </span>
          </div>

          <div className="divide-y divide-[#ECEEF2]">
            {project.bible.keyDecisions.map((d) => (
              <div key={d.id} className="py-3 first:pt-0">
                <div className="flex items-start justify-between gap-2">
                  <span className="text-[13px] font-semibold text-[#111827]">{d.topic}</span>
                  <button
                    type="button"
                    onClick={() => handleToggleDecisionStatus(d.id)}
                    className={`inline-flex items-center gap-1 text-xs font-medium shrink-0 hover:underline ${
                      d.status === '已锁定' ? 'text-[#16A34A]' : 'text-[#C2410C]'
                    }`}
                  >
                    {d.status === '已锁定' ? (
                      <CheckCircle2 className="h-3.5 w-3.5" />
                    ) : (
                      <Clock className="h-3.5 w-3.5" />
                    )}
                    <span>{d.status}</span>
                  </button>
                </div>
                <p className="text-xs text-[#475569] mt-1 leading-relaxed">{d.decision}</p>
                <p className="text-[11px] text-[#94A3B8] mt-1">依据：{d.rationale}</p>
              </div>
            ))}
          </div>

          <form onSubmit={handleAddDecision} className="pt-4 border-t border-[#ECEEF2] space-y-2.5">
            <div className="text-xs font-semibold text-[#334155]">记录新创作决策</div>
            <div>
              <label htmlFor="decision-topic" className="sr-only">
                决策主题
              </label>
              <input
                id="decision-topic"
                type="text"
                value={newTopic}
                onChange={(e) => setNewTopic(e.target.value)}
                placeholder="决策主题（如：雨声与配乐比例）"
                className="w-full rounded-md border border-[#DCE1E8] bg-[#FAFBFD] px-3 py-1.5 text-xs text-[#111827] focus:border-[#18181B] focus:bg-white focus:outline-none"
              />
            </div>
            <div>
              <label htmlFor="decision-detail" className="sr-only">
                决策方案
              </label>
              <input
                id="decision-detail"
                type="text"
                value={newDecision}
                onChange={(e) => setNewDecision(e.target.value)}
                placeholder="具体方案内容"
                className="w-full rounded-md border border-[#DCE1E8] bg-[#FAFBFD] px-3 py-1.5 text-xs text-[#111827] focus:border-[#18181B] focus:bg-white focus:outline-none"
              />
            </div>
            <div>
              <label htmlFor="decision-rationale" className="sr-only">
                决策依据
              </label>
              <input
                id="decision-rationale"
                type="text"
                value={newRationale}
                onChange={(e) => setNewRationale(e.target.value)}
                placeholder="决策依据（可选）"
                className="w-full rounded-md border border-[#DCE1E8] bg-[#FAFBFD] px-3 py-1.5 text-xs text-[#111827] focus:border-[#18181B] focus:bg-white focus:outline-none"
              />
            </div>
            {decisionError && <p className="text-xs text-[#DC2626]">{decisionError}</p>}
            <button
              type="submit"
              className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-md border border-[#DCE1E8] bg-white text-xs font-medium text-[#111827] hover:bg-[#F8FAFC]"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>添加到 Project Bible</span>
            </button>
          </form>
        </section>
      </div>
    </div>
  );
}
