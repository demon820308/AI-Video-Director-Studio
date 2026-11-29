import React from 'react';
import { X, CheckCircle2, ShieldAlert, AlertTriangle } from 'lucide-react';
import type { SkillCartridge, SkillProposal } from '../types/studio';
import { isFieldWritableByExpert } from '../machine/skillRuntime';

interface SkillProposalModalProps {
  proposal: SkillProposal | null;
  cartridge: SkillCartridge;
  onClose: () => void;
  onApply: (proposal: SkillProposal) => void;
}

export function SkillProposalModal({
  proposal,
  cartridge,
  onClose,
  onApply,
}: SkillProposalModalProps) {
  if (!proposal) return null;

  const evaluatedRecs = proposal.recommendations.map((rec) => {
    const check = isFieldWritableByExpert(cartridge, proposal.skillId, rec.targetField);
    const canApply = check.writable && Boolean(rec.suggestedValue?.trim());
    return { rec, canApply, reason: check.reason || '缺少可写入新值' };
  });

  const applicableCount = evaluatedRecs.filter((r) => r.canApply).length;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="fixed inset-0 bg-zinc-950/40" onClick={onClose} aria-hidden="true" />
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="skill-proposal-title"
        className="relative z-10 w-full max-w-2xl bg-white border border-zinc-200 rounded-lg shadow-lg overflow-hidden flex flex-col max-h-[85vh]"
      >
        <div className="px-5 py-4 border-b border-zinc-200 flex items-start justify-between gap-3">
          <div>
            <div className="text-[11px] font-mono text-zinc-500">
              {cartridge.manifest.name} · {proposal.mode === 'gemini' ? 'Gemini 专家推理' : '本地规则专家引擎'}
            </div>
            <h2 id="skill-proposal-title" className="text-[15px] font-semibold text-zinc-900 mt-0.5">
              {proposal.skillName} · 提案审阅（人工确认后才写入）
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭提案弹窗"
            className="p-1.5 text-zinc-400 hover:text-zinc-800 rounded-md"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 overflow-y-auto space-y-4 text-[13px]">
          {/* Projected input contract transparency */}
          <div className="bg-zinc-50 border border-zinc-200 rounded-md px-3.5 py-2.5 text-[11px] text-zinc-600">
            <span className="font-medium text-zinc-800">输入契约裁剪投影：</span>
            {proposal.projectedInputKeys.join(' · ')}（未声明重型历史链已自动隔离）
          </div>

          <div>
            <div className="text-[12px] font-semibold text-zinc-900">提案摘要</div>
            <p className="mt-1 text-zinc-700 leading-relaxed">{proposal.summary}</p>
            <p className="mt-1 text-[12px] text-zinc-500">{proposal.rationale}</p>
          </div>

          {proposal.continuityWarnings.length > 0 && (
            <div className="bg-amber-50/70 border border-amber-200 rounded-md p-3 space-y-1">
              <div className="text-[12px] font-semibold text-amber-900 flex items-center gap-1.5">
                <AlertTriangle className="w-3.5 h-3.5" />
                连续性与约束提醒
              </div>
              {proposal.continuityWarnings.map((w, idx) => (
                <div key={idx} className="text-[12px] text-amber-800">
                  • {w}
                </div>
              ))}
            </div>
          )}

          {/* Recommendations list with explicit whitelist status */}
          <div className="space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="text-[12px] font-semibold text-zinc-900">
                逐条变更清单（白名单强校验）
              </span>
              <span className="text-[11px] font-mono text-zinc-500">
                可写入 {applicableCount} / {evaluatedRecs.length} 条
              </span>
            </div>

            {evaluatedRecs.map(({ rec, canApply, reason }, idx) => (
              <div
                key={idx}
                className="border border-zinc-200 rounded-md p-3.5 bg-white space-y-1.5"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="font-medium text-zinc-900">{rec.title}</div>
                  {canApply ? (
                    <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-700 shrink-0">
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      白名单可应用
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 text-[11px] font-medium text-zinc-500 shrink-0">
                      <ShieldAlert className="w-3.5 h-3.5 text-amber-600" />
                      仅供参考 / 不写入
                    </span>
                  )}
                </div>
                <p className="text-[12px] text-zinc-600">{rec.detail}</p>
                {rec.targetField && (
                  <div className="text-[11px] font-mono text-zinc-500 pt-1">
                    目标字段：{rec.targetField}
                    {rec.suggestedValue ? ` → ${rec.suggestedValue}` : ''}
                  </div>
                )}
                {!canApply && (
                  <div className="text-[11px] text-amber-700">原因：{reason}</div>
                )}
              </div>
            ))}
          </div>
        </div>

        <div className="px-5 py-3.5 border-t border-zinc-200 bg-zinc-50 flex items-center justify-between gap-3">
          <span className="text-[11px] text-zinc-500">
            确认后仅写入通过白名单校验的条目，其余条目将明确记入跳过记录。
          </span>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={onClose}
              className="h-8 px-3 text-[12px] font-medium text-zinc-600 border border-zinc-200 bg-white rounded-md hover:bg-zinc-50"
            >
              仅关闭不应用
            </button>
            <button
              type="button"
              onClick={() => onApply(proposal)}
              className="h-8 px-3.5 text-[12px] font-medium text-white bg-zinc-900 rounded-md hover:bg-zinc-800"
            >
              人工确认并应用（{applicableCount} 条）
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
