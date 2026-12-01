import React, { useState } from 'react';
import {
  ShieldAlert,
  AlertTriangle,
  CheckCircle2,
  ArrowUpRight,
  Wrench,
  RefreshCw,
  Sparkles,
} from 'lucide-react';
import type { Episode, Project, QAIssue, QASeverity, SkillCartridge } from '../types/studio';
import { validateStageArtifact } from '../machine/governanceEngine';

interface QACenterProps {
  project: Project;
  episode: Episode | undefined;
  cartridge: SkillCartridge | null;
  onRunQA: () => void;
  onRunAIQA: () => void;
  isAIQARunning: boolean;
  aiQAError: string | null;
  onApplyFix: (issueId: string) => void;
  onAcknowledgeIssue: (issueId: string) => void;
  onJumpToTarget: (issue: QAIssue) => void;
}

export function QACenter({
  project,
  episode,
  cartridge,
  onRunQA,
  onRunAIQA,
  isAIQARunning,
  aiQAError,
  onApplyFix,
  onAcknowledgeIssue,
  onJumpToTarget,
}: QACenterProps) {
  const [severityFilter, setSeverityFilter] = useState<'all' | QASeverity>('all');

  const artifactErrors = [
    ...validateStageArtifact(project, 'project_setup'),
    ...validateStageArtifact(project, 'routing'),
    ...validateStageArtifact(project, 'tone_direction'),
    ...validateStageArtifact(project, 'visual_constitution'),
    ...(episode ? validateStageArtifact(project, 'episode_intake_breakdown', episode) : []),
    ...(episode ? validateStageArtifact(project, 'director_storyboard', episode) : []),
    ...(episode ? validateStageArtifact(project, 'prompt_compile_adapt', episode) : []),
  ];

  const openIssues = project.qaIssues.filter((i) => i.status === 'open');
  const criticalCount = openIssues.filter((i) => i.severity === 'critical').length;
  const warningCount = openIssues.filter((i) => i.severity === 'warning').length;

  const filteredIssues = project.qaIssues.filter(
    (i) => severityFilter === 'all' || i.severity === severityFilter
  );

  return (
    <div className="space-y-6">
      {/* Top KPI Summary */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-zinc-200 rounded-lg p-4">
          <div className="text-[11px] text-zinc-500">第一道防线 · 工件结构缺项</div>
          <div className="mt-1 text-2xl font-semibold font-mono tabular-nums text-zinc-900">
            {artifactErrors.length}
          </div>
          <div className="mt-1 text-[11px] text-zinc-500">精确字段路径校验（零静默补全）</div>
        </div>
        <div className="bg-white border border-zinc-200 rounded-lg p-4">
          <div className="text-[11px] text-zinc-500">高危阻断（Critical）</div>
          <div
            className={`mt-1 text-2xl font-semibold font-mono tabular-nums ${
              criticalCount > 0 ? 'text-red-700' : 'text-emerald-700'
            }`}
          >
            {criticalCount}
          </div>
          <div className="mt-1 text-[11px] text-zinc-500">缺修复建议的条目已自动降级</div>
        </div>
        <div className="bg-white border border-zinc-200 rounded-lg p-4">
          <div className="text-[11px] text-zinc-500">警告与漂移提醒</div>
          <div className="mt-1 text-2xl font-semibold font-mono tabular-nums text-zinc-900">
            {warningCount}
          </div>
          <div className="mt-1 text-[11px] text-zinc-500">含未声明变奏、记忆积压与预算偏离</div>
        </div>
        <div className="bg-white border border-zinc-200 rounded-lg p-4 flex flex-col justify-between">
          <div>
            <div className="text-[11px] text-zinc-500">已加载卡带 QA 规则集</div>
            <div className="mt-1 text-[14px] font-semibold text-zinc-900">
              {cartridge
                ? `${cartridge.manifest.name} · ${cartridge.qaRules.length} 条规则`
                : '裸机模式 · 通用机器防线'}
            </div>
          </div>
          <div className="mt-2 flex flex-col gap-1.5">
            <button
              type="button"
              onClick={onRunQA}
              className="inline-flex items-center justify-center gap-1.5 h-8 px-3 text-[12px] font-medium bg-zinc-900 text-white rounded-md hover:bg-zinc-800"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              重新执行全量治理检查
            </button>
            <button
              type="button"
              disabled={isAIQARunning}
              onClick={onRunAIQA}
              className="inline-flex items-center justify-center gap-1.5 h-8 px-3 text-[12px] font-medium border border-zinc-300 bg-white text-zinc-800 rounded-md hover:bg-zinc-50 disabled:opacity-50"
            >
              <Sparkles className="w-3.5 h-3.5 text-[#C2410C]" />
              {isAIQARunning ? 'AI 深度审查中…' : '运行 AI 深度连续性审查'}
            </button>
          </div>
        </div>
      </div>

      {aiQAError && (
        <div className="bg-red-50 border border-red-200 rounded-lg px-4 py-3 text-[12px] text-red-800 flex items-start gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-red-600" />
          <span>{aiQAError}</span>
        </div>
      )}

      {/* Defense Line 1: Field-path Artifact Validation */}
      {artifactErrors.length > 0 && (
        <section className="bg-white border border-amber-200 rounded-lg p-5 space-y-3">
          <div className="text-[13px] font-semibold text-amber-900 flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-[#C2410C]" />
            第一道防线：阶段工件字段路径校验未通过（{artifactErrors.length} 项）
          </div>
          <div className="divide-y divide-amber-100 border border-amber-200/70 rounded-md">
            {artifactErrors.map((err, idx) => (
              <div
                key={idx}
                className="px-3.5 py-2 text-[12px] flex flex-wrap items-center justify-between gap-2 bg-amber-50/40"
              >
                <span className="text-zinc-800">{err.message}</span>
                <span className="font-mono text-[11px] text-amber-900">{err.fieldPath}</span>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Defense Line 2 & 3: Cartridge QA Rules + Memory Audit + Dailies */}
      <section className="bg-white border border-zinc-200 rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-[14px] font-semibold text-zinc-900">
            第二/三道防线：卡带规则、记忆审计与审片检查结果（{filteredIssues.length}）
          </h2>
          <div className="flex items-center gap-1.5 text-[12px]">
            {(
              [
                ['all', '全部'],
                ['critical', '高危阻断'],
                ['warning', '警告'],
                ['suggestion', '建议'],
              ] as const
            ).map(([k, label]) => (
              <button
                key={k}
                type="button"
                onClick={() => setSeverityFilter(k)}
                className={`h-7 px-2.5 rounded-md font-medium ${
                  severityFilter === k
                    ? 'bg-zinc-900 text-white'
                    : 'bg-zinc-100 text-zinc-600 hover:bg-zinc-200'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {filteredIssues.length === 0 ? (
          <div className="py-10 text-center text-[13px] text-emerald-700 flex flex-col items-center gap-2">
            <CheckCircle2 className="w-6 h-6" />
            当前筛选条件下无未解决的 QA 告警。
          </div>
        ) : (
          <div className="space-y-3">
            {filteredIssues.map((issue) => (
              <div
                key={issue.id}
                className={`border rounded-md p-4 space-y-2 ${
                  issue.status === 'acknowledged'
                    ? 'border-zinc-200 bg-zinc-50/70 opacity-75'
                    : issue.severity === 'critical'
                    ? 'border-red-200 bg-red-50/20'
                    : 'border-zinc-200 bg-white'
                }`}
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono">
                      <span
                        className={
                          issue.severity === 'critical'
                            ? 'text-red-700 font-semibold'
                            : issue.severity === 'warning'
                            ? 'text-[#C2410C] font-semibold'
                            : 'text-zinc-500'
                        }
                      >
                        {issue.severity.toUpperCase()}
                      </span>
                      <span className="text-zinc-400">·</span>
                      <span className="text-zinc-600">{issue.category}</span>
                      <span className="text-zinc-400">·</span>
                      <span className="text-zinc-500">{issue.fieldPath}</span>
                      {issue.downgradedFromCritical && (
                        <span className="text-amber-700">（缺具体修复方案，已自动降级）</span>
                      )}
                    </div>
                    <div className="text-[13px] font-semibold text-zinc-900 flex items-center gap-1.5">
                      {issue.severity === 'critical' && (
                        <ShieldAlert className="w-4 h-4 text-red-600 shrink-0" />
                      )}
                      {issue.title}
                    </div>
                  </div>
                  <span className="text-[11px] font-mono text-zinc-500">{issue.targetLabel}</span>
                </div>

                <div className="text-[12px] text-zinc-700">
                  <span className="text-zinc-400">依据：</span>
                  {issue.evidence}
                </div>
                <div className="text-[12px] text-zinc-700">
                  <span className="text-zinc-400">建议修复：</span>
                  {issue.suggestedFix}
                </div>

                <div className="pt-2 border-t border-zinc-100 flex flex-wrap items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => onJumpToTarget(issue)}
                    className="inline-flex items-center gap-1 text-[12px] font-medium text-zinc-700 hover:text-zinc-900"
                  >
                    定位目标位置
                    <ArrowUpRight className="w-3.5 h-3.5" />
                  </button>

                  <div className="flex items-center gap-2">
                    {issue.status === 'open' && (
                      <button
                        type="button"
                        onClick={() => onAcknowledgeIssue(issue.id)}
                        className="h-7 px-2.5 text-[11px] font-medium border border-zinc-200 rounded text-zinc-600 hover:bg-zinc-50"
                      >
                        标记已知晓
                      </button>
                    )}
                    {issue.fixPayload && issue.status === 'open' && (
                      <button
                        type="button"
                        onClick={() => onApplyFix(issue.id)}
                        className="inline-flex items-center gap-1 h-7 px-3 text-[11px] font-medium bg-zinc-900 text-white rounded hover:bg-zinc-800"
                      >
                        <Wrench className="w-3 h-3" />
                        人工确认应用：{issue.fixPayload.patchSummary}
                      </button>
                    )}
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
