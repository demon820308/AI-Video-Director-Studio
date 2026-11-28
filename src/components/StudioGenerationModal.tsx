import { Check, Sparkles, X } from 'lucide-react';
import type { StudioGenerationPreview } from '../engine/studioGeneration';

interface StudioGenerationModalProps {
  preview: StudioGenerationPreview | null;
  onClose: () => void;
  onConfirm: (preview: StudioGenerationPreview) => void;
}

const TITLE_MAP: Record<StudioGenerationPreview['kind'], string> = {
  bible: '① AI 生成创作总纲（Project Bible）预览',
  story_scenes: '② AI 拆解故事节拍与场次预览',
  assets: '③ AI 提取角色、场景与道具资产预览',
  storyboard_shots: '④ AI 生成分镜镜头与初版 Prompt 预览',
};

export function StudioGenerationModal({
  preview,
  onClose,
  onConfirm,
}: StudioGenerationModalProps) {
  if (!preview) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#111827]/45 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="studio-gen-modal-title"
    >
      <div className="w-full max-w-3xl rounded-lg border border-[#E2E8F0] bg-white shadow-xl overflow-hidden flex flex-col max-h-[88vh]">
        <div className="flex items-start justify-between gap-4 px-6 py-4 border-b border-[#ECEEF2]">
          <div>
            <div className="inline-flex items-center gap-1.5 text-xs text-[#C2410C] font-medium">
              <Sparkles className="h-3.5 w-3.5" />
              <span>AI 结构化生成提案（确认后写入项目）</span>
            </div>
            <h2 id="studio-gen-modal-title" className="text-base font-bold text-[#111827] mt-0.5">
              {TITLE_MAP[preview.kind]}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭生成预览"
            className="p-1.5 text-[#64748B] hover:text-[#111827] rounded-md"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-6 py-5 space-y-4 text-[13px]">
          {preview.kind === 'bible' && (
            <div className="space-y-3">
              {[
                ['核心主题', preview.data.coreTheme],
                ['基调与节奏', preview.data.toneAndPacing],
                ['视觉语法', preview.data.visualGrammar],
                ['色彩脚本', preview.data.colorScript],
                ['光线规则', preview.data.lightingRules],
                ['摄影约束', preview.data.cameraRules],
                ['连续性铁律', preview.data.continuityRules],
              ].map(([label, val]) => (
                <div key={label} className="p-3 rounded-md border border-[#E2E8F0] bg-[#FAFBFD]">
                  <div className="text-xs font-semibold text-[#64748B]">{label}</div>
                  <div className="text-[#111827] mt-1 leading-relaxed">{val}</div>
                </div>
              ))}
              {preview.data.keyDecisions.length > 0 && (
                <div className="pt-2">
                  <div className="text-xs font-semibold text-[#64748B] mb-2">
                    建议追加关键决策（{preview.data.keyDecisions.length} 项）
                  </div>
                  <div className="space-y-2">
                    {preview.data.keyDecisions.map((kd, i) => (
                      <div key={i} className="p-3 rounded-md border border-[#E2E8F0] bg-white">
                        <div className="font-semibold text-[#111827]">{kd.topic}</div>
                        <div className="text-[#334155] mt-1">{kd.decision}</div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {preview.kind === 'story_scenes' && (
            <div className="space-y-4">
              <div className="p-3 rounded-md border border-[#E2E8F0] bg-[#FAFBFD]">
                <div className="text-xs font-semibold text-[#64748B]">一句话梗概</div>
                <div className="text-[#111827] mt-1">{preview.data.logline}</div>
                <div className="text-xs font-semibold text-[#64748B] mt-3">主题陈述</div>
                <div className="text-[#334155] mt-1">{preview.data.themeStatement}</div>
              </div>

              <div>
                <div className="text-xs font-semibold text-[#64748B] mb-2">
                  三幕节拍（{preview.data.beats.length} 个）
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                  {preview.data.beats.map((b, i) => (
                    <div key={i} className="p-3 rounded-md border border-[#E2E8F0] bg-white">
                      <span className="text-[11px] font-medium text-[#C2410C]">{b.act}</span>
                      <div className="font-semibold text-[#111827] mt-0.5">{b.title}</div>
                      <div className="text-xs text-[#475569] mt-1">{b.summary}</div>
                    </div>
                  ))}
                </div>
              </div>

              <div>
                <div className="text-xs font-semibold text-[#64748B] mb-2">
                  拆解场次表（{preview.data.scenes.length} 场）
                </div>
                <div className="space-y-2">
                  {preview.data.scenes.map((sc, i) => (
                    <div key={i} className="p-3.5 rounded-md border border-[#E2E8F0] bg-[#FAFBFD]">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-[#111827]">
                          SC-{String(i + 1).padStart(2, '0')} · {sc.title}
                        </span>
                        <span className="text-xs text-[#64748B]">
                          {sc.intExt} · {sc.timeOfDay} · {sc.weather}
                        </span>
                      </div>
                      <div className="text-xs text-[#334155] mt-1.5">目标：{sc.dramaticGoal}</div>
                      <div className="text-xs text-[#475569] mt-1 line-clamp-2">{sc.scriptSegment}</div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}

          {preview.kind === 'assets' && (
            <div className="space-y-2.5">
              <div className="text-xs font-semibold text-[#64748B]">
                将新增以下 {preview.data.assets.length} 项资产（已存在同名资产会自动跳过）
              </div>
              {preview.data.assets.map((a, i) => (
                <div key={i} className="p-3.5 rounded-md border border-[#E2E8F0] bg-[#FAFBFD]">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-[#111827]">{a.name}</span>
                    <span className="px-2 py-0.5 rounded bg-white border border-[#E2E8F0] text-[11px] text-[#475569]">
                      {a.type}
                    </span>
                  </div>
                  <div className="text-xs text-[#334155] mt-1.5 leading-relaxed">{a.summary}</div>
                </div>
              ))}
            </div>
          )}

          {preview.kind === 'storyboard_shots' && (
            <div className="space-y-2.5">
              <div className="text-xs font-semibold text-[#64748B]">
                目标场次：{preview.sceneId} · {preview.sceneTitle}（将追加 {preview.data.shots.length} 个镜头并自动合成初版 Prompt）
              </div>
              {preview.data.shots.map((sh, i) => (
                <div key={i} className="p-3.5 rounded-md border border-[#E2E8F0] bg-[#FAFBFD]">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-[#111827]">
                      镜头 {i + 1} · {sh.title}
                    </span>
                    <span className="text-xs text-[#64748B] font-mono">
                      {sh.shotScale} · {sh.cameraMovement} · {sh.durationSec}s
                    </span>
                  </div>
                  <div className="text-xs text-[#334155] mt-1.5">{sh.action}</div>
                  <div className="text-[11px] text-[#64748B] mt-1">
                    轴线：{sh.axisSide} · 视线：{sh.eyelineDirection}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="flex items-center justify-between gap-3 px-6 py-4 border-t border-[#ECEEF2] bg-[#FAFBFD]">
          <span className="text-xs text-[#64748B]">
            确认写入后可在工作区随时微调；已有锁定资产和镜头不会被覆盖。
          </span>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-2 rounded-md border border-[#DCE1E8] bg-white text-[13px] font-medium text-[#334155] hover:bg-[#F8FAFC] whitespace-nowrap"
            >
              取消
            </button>
            <button
              type="button"
              onClick={() => onConfirm(preview)}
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
