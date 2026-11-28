import { useMemo, useState } from 'react';
import {
  RefreshCw,
  Cpu,
  Check,
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  EyeOff,
} from 'lucide-react';
import type { Project, QACategory, QAIssue, QASeverity } from '../types/studio';
import { QA_CATEGORY_LABELS } from '../engine/qaEngine';

interface QACenterProps {
  project: Project;
  aiBusy: boolean;
  onRunRuleQA: () => void;
  onRunAIQA: () => void;
  onConfirmFix: (issueId: string) => void;
  onAcknowledgeIssue: (issueId: string) => void;
  onJumpToTarget: (issue: QAIssue) => void;
}

const SEVERITY_LABEL: Record<QASeverity, string> = {
  high: '高危冲突',
  warning: '中度警告',
  info: '优化建议',
};

export function QACenter({
  project,
  aiBusy,
  onRunRuleQA,
  onRunAIQA,
  onConfirmFix,
  onAcknowledgeIssue,
  onJumpToTarget,
}: QACenterProps) {
  const [statusFilter, setStatusFilter] = useState<'open' | 'all' | 'acknowledged'>('open');
  const [categoryFilter, setCategoryFilter] = useState<'all' | QACategory>('all');

  const counts = useMemo(() => {
    const open = project.qaIssues.filter((i) => i.status === 'open');
    return {
      openTotal: open.length,
      high: open.filter((i) => i.severity === 'high').length,
      warning: open.filter((i) => i.severity === 'warning').length,
      acknowledged: project.qaIssues.filter((i) => i.status === 'acknowledged').length,
    };
  }, [project.qaIssues]);

  const filteredIssues = useMemo(() => {
    return project.qaIssues.filter((issue) => {
      if (statusFilter === 'open' && issue.status !== 'open') return false;
      if (statusFilter === 'acknowledged' && issue.status !== 'acknowledged') return false;
      if (categoryFilter !== 'all' && issue.category !== categoryFilter) return false;
      return true;
    });
  }, [project.qaIssues, statusFilter, categoryFilter]);

  return (
    <div className="max-w-[1280px] mx-auto px-4 sm:px-6 lg:px-8 py-7 space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[#111827]">制作 QA 与连续性检查中心</h1>
          <p className="text-sm text-[#64748B] mt-1">
            覆盖资产引用、服装外观、空间光线、动作连续性、180° 轴线、镜头矛盾、Prompt 完整性与待定决策 8 大维度；所有修复均需人工确认，绝不静默篡改数据。
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={onRunRuleQA}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md border border-[#DCE1E8] bg-white text-xs font-medium text-[#111827] hover:bg-[#F8FAFC] whitespace-nowrap"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            <span>重新执行规则巡检</span>
          </button>
          <button
            type="button"
            disabled={aiBusy}
            onClick={onRunAIQA}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md bg-[#18181B] text-xs font-medium text-white hover:bg-[#27272A] disabled:opacity-50 whitespace-nowrap"
          >
            <Cpu className="h-3.5 w-3.5" />
            <span>{aiBusy ? 'AI 深度审片中...' : 'AI 深度连续性审片'}</span>
          </button>
        </div>
      </div>

      {/* Summary Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 bg-white border border-[#E2E8F0] rounded-lg divide-y lg:divide-y-0 lg:divide-x divide-[#ECEEF2]">
        <div className="p-4">
          <div className="text-xs text-[#64748B]">待确认问题总数</div>
          <div
            className={`text-2xl font-bold font-mono tabular-nums mt-1 ${
              counts.openTotal > 0 ? 'text-[#C2410C]' : 'text-[#16A34A]'
            }`}
          >
            {counts.openTotal}
          </div>
        </div>
        <div className="p-4">
          <div className="text-xs text-[#64748B]">高危冲突（阻断交付）</div>
          <div
            className={`text-2xl font-bold font-mono tabular-nums mt-1 ${
              counts.high > 0 ? 'text-[#DC2626]' : 'text-[#111827]'
            }`}
          >
            {counts.high}
          </div>
        </div>
        <div className="p-4">
          <div className="text-xs text-[#64748B]">中度警告</div>
          <div className="text-2xl font-bold font-mono tabular-nums mt-1 text-[#B45309]">
            {counts.warning}
          </div>
        </div>
        <div className="p-4">
          <div className="text-xs text-[#64748B]">已人工确认/忽略</div>
          <div className="text-2xl font-bold font-mono tabular-nums mt-1 text-[#475569]">
            {counts.acknowledged}
          </div>
        </div>
      </div>

      {/* Filters */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div className="flex items-center gap-1 p-1 bg-[#EEF1F5] rounded-lg w-fit">
          <button
            type="button"
            onClick={() => setStatusFilter('open')}
            className={`px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap ${
              statusFilter === 'open' ? 'bg-white text-[#111827] shadow-xs' : 'text-[#475569]'
            }`}
          >
            待处理（{counts.openTotal}）
          </button>
          <button
            type="button"
            onClick={() => setStatusFilter('acknowledged')}
            className={`px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap ${
              statusFilter === 'acknowledged'
                ? 'bg-white text-[#111827] shadow-xs'
                : 'text-[#475569]'
            }`}
          >
            已确认保留（{counts.acknowledged}）
          </button>
          <button
            type="button"
            onClick={() => setStatusFilter('all')}
            className={`px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap ${
              statusFilter === 'all' ? 'bg-white text-[#111827] shadow-xs' : 'text-[#475569]'
            }`}
          >
            全部记录（{project.qaIssues.length}）
          </button>
        </div>

        <div className="flex items-center gap-2">
          <label htmlFor="qa-category-select" className="text-xs text-[#64748B] whitespace-nowrap">
            按检查范围筛选
          </label>
          <select
            id="qa-category-select"
            value={categoryFilter}
            onChange={(e) => setCategoryFilter(e.target.value as 'all' | QACategory)}
            className="rounded-md border border-[#DCE1E8] bg-white px-3 py-1.5 text-xs text-[#111827]"
          >
            <option value="all">全部 8 项检查维度</option>
            {(Object.keys(QA_CATEGORY_LABELS) as QACategory[]).map((cat) => (
              <option key={cat} value={cat}>
                {QA_CATEGORY_LABELS[cat]}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Issues List */}
      <div className="bg-white border border-[#E2E8F0] rounded-lg overflow-hidden">
        {filteredIssues.length === 0 ? (
          <div className="p-12 text-center space-y-2">
            <CheckCircle2 className="h-8 w-8 text-[#16A34A] mx-auto" strokeWidth={1.6} />
            <div className="text-sm font-semibold text-[#111827]">
              当前筛选条件下无待处理制作 QA 问题
            </div>
            <p className="text-xs text-[#64748B]">
              项目资产引用、连续性约束与 Prompt 完整性均已通过规则验证，可放心导出制作包。
            </p>
          </div>
        ) : (
          <div className="divide-y divide-[#ECEEF2]">
            {filteredIssues.map((issue) => (
              <div key={issue.id} className="p-5 space-y-3 hover:bg-[#FAFBFD] transition-colors">
                <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-3">
                  <div className="space-y-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
                      <span
                        className={`inline-flex items-center gap-1 font-semibold ${
                          issue.severity === 'high'
                            ? 'text-[#DC2626]'
                            : issue.severity === 'warning'
                            ? 'text-[#B45309]'
                            : 'text-[#475569]'
                        }`}
                      >
                        <AlertTriangle className="h-3.5 w-3.5" />
                        <span>{SEVERITY_LABEL[issue.severity]}</span>
                      </span>
                      <span className="text-[#CBD5E1]" aria-hidden="true">·</span>
                      <span className="text-[#475569] font-medium">
                        {QA_CATEGORY_LABELS[issue.category]}
                      </span>
                      <span className="text-[#CBD5E1]" aria-hidden="true">·</span>
                      <span className="text-[#64748B]">
                        {issue.source === 'ai_review' ? 'AI 深度审片' : '确定性规则引擎'}
                      </span>
                      {issue.status === 'acknowledged' && (
                        <>
                          <span className="text-[#CBD5E1]" aria-hidden="true">·</span>
                          <span className="text-[#16A34A] font-medium">已人工确认保留</span>
                        </>
                      )}
                    </div>

                    <h3 className="text-[15px] font-bold text-[#111827]">{issue.title}</h3>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => onJumpToTarget(issue)}
                      className="inline-flex items-center gap-1 px-3 py-1.5 rounded-md border border-[#DCE1E8] bg-white text-xs font-medium text-[#334155] hover:bg-[#F8FAFC] whitespace-nowrap"
                    >
                      <span>定位对象：{issue.targetLabel}</span>
                      <ArrowUpRight className="h-3.5 w-3.5" />
                    </button>

                    {issue.status === 'open' && issue.fixPayload && (
                      <button
                        type="button"
                        onClick={() => onConfirmFix(issue.id)}
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-md bg-[#18181B] text-xs font-medium text-white hover:bg-[#27272A] whitespace-nowrap"
                      >
                        <Check className="h-3.5 w-3.5" />
                        <span>确认并应用修复</span>
                      </button>
                    )}

                    {issue.status === 'open' && (
                      <button
                        type="button"
                        onClick={() => onAcknowledgeIssue(issue.id)}
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-md border border-[#DCE1E8] bg-white text-xs font-medium text-[#64748B] hover:text-[#111827] whitespace-nowrap"
                      >
                        <EyeOff className="h-3.5 w-3.5" />
                        <span>确认忽略</span>
                      </button>
                    )}
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs pt-1">
                  <div className="p-3 rounded-md bg-[#F8FAFC] border border-[#ECEEF2]">
                    <div className="font-semibold text-[#475569] mb-1">检查证据</div>
                    <p className="text-[#334155] leading-relaxed">{issue.evidence}</p>
                  </div>
                  <div className="p-3 rounded-md bg-[#FAFBFD] border border-[#ECEEF2]">
                    <div className="font-semibold text-[#475569] mb-1">建议修复方式</div>
                    <p className="text-[#334155] leading-relaxed">{issue.suggestedFix}</p>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
