import { X, Check, AlertTriangle } from 'lucide-react';
import type { SkillProposal } from '../types/studio';

interface SkillProposalModalProps {
  proposal: SkillProposal | null;
  onClose: () => void;
  onApply: (proposal: SkillProposal) => void;
}

export function SkillProposalModal({ proposal, onClose, onApply }: SkillProposalModalProps) {
  if (!proposal) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#111827]/45 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="skill-proposal-title"
    >
      <div className="w-full max-w-2xl rounded-lg border border-[#E2E8F0] bg-white shadow-xl overflow-hidden flex flex-col max-h-[86vh]">
        <div className="flex items-start justify-between gap-4 px-6 py-4 border-b border-[#ECEEF2]">
          <div>
            <div className="text-xs text-[#64748B]">
              {proposal.skillName} · {proposal.mode === 'gemini' ? 'Gemini AI 深度推演' : '本地专业规则引擎'}
            </div>
            <h2 id="skill-proposal-title" className="text-base font-bold text-[#111827] mt-0.5">
              Skill 专业提案审查（需人工确认后写入）
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭提案窗口"
            className="p-1.5 text-[#64748B] hover:text-[#111827] rounded-md"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-6 py-5 space-y-5">
          <div>
            <h3 className="text-xs font-semibold text-[#64748B] mb-1.5">核心结论</h3>
            <p className="text-sm text-[#111827] leading-relaxed font-medium">{proposal.summary}</p>
            <p className="text-[13px] text-[#475569] leading-relaxed mt-2">{proposal.rationale}</p>
          </div>

          {proposal.recommendations.length > 0 && (
            <div className="border-t border-[#ECEEF2] pt-4">
              <h3 className="text-xs font-semibold text-[#64748B] mb-3">
                结构化改进建议（{proposal.recommendations.length} 项）
              </h3>
              <div className="divide-y divide-[#ECEEF2] border border-[#E2E8F0] rounded-md">
                {proposal.recommendations.map((rec, index) => (
                  <div key={`${rec.title}-${index}`} className="p-3.5 bg-[#FAFBFD]">
                    <div className="text-[13px] font-semibold text-[#111827]">{rec.title}</div>
                    <p className="text-[13px] text-[#475569] mt-1 leading-relaxed">{rec.detail}</p>
                    {rec.suggestedValue && (
                      <div className="mt-2 pt-2 border-t border-[#E2E8F0] text-xs text-[#334155]">
                        <span className="font-mono text-[#64748B]">写入字段 {rec.targetField}：</span>
                        <span className="ml-1">{rec.suggestedValue}</span>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          {proposal.continuityWarnings.length > 0 && (
            <div className="border-t border-[#ECEEF2] pt-4">
              <h3 className="text-xs font-semibold text-[#B45309] flex items-center gap-1.5 mb-2">
                <AlertTriangle className="h-3.5 w-3.5" />
                <span>连续性与边界提醒</span>
              </h3>
              <ul className="space-y-1.5 text-[13px] text-[#475569]">
                {proposal.continuityWarnings.map((warn, i) => (
                  <li key={i}>· {warn}</li>
                ))}
              </ul>
            </div>
          )}
        </div>

        <div className="flex items-center justify-between gap-3 px-6 py-4 border-t border-[#ECEEF2] bg-[#FAFBFD]">
          <span className="text-xs text-[#64748B]">
            系统遵循可追溯原则：仅在点击确认后应用结构化变更并记入执行历史。
          </span>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-2 rounded-md border border-[#DCE1E8] bg-white text-[13px] font-medium text-[#334155] hover:bg-[#F8FAFC] whitespace-nowrap"
            >
              仅查阅不修改
            </button>
            <button
              type="button"
              onClick={() => onApply(proposal)}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md bg-[#18181B] text-[13px] font-medium text-white hover:bg-[#27272A] whitespace-nowrap"
            >
              <Check className="h-3.5 w-3.5" />
              <span>确认写入项目</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
