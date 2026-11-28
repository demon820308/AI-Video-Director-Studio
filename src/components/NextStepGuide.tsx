import { ArrowRight, Sparkles, SlidersHorizontal, CheckCircle2 } from 'lucide-react';
import type { Project, WorkspaceView } from '../types/studio';
import type { StudioGenerationKind } from '../engine/studioGeneration';

export interface NextStepAction {
  stepBadge: string;
  title: string;
  description: string;
  buttonLabel: string;
  targetView?: WorkspaceView;
  generateKind?: StudioGenerationKind;
  isSettings?: boolean;
  isComplete?: boolean;
}

export function getNextStepAction(project: Project, aiConfigured: boolean): NextStepAction {
  if (!aiConfigured) {
    return {
      stepBadge: '准备 · 0/5',
      title: '先配置 AI 推理模型',
      description: '配置 Antigravity CLI、Gemini API 或 OpenAI 兼容模型后，即可一键生成创作总纲、拆场、资产与分镜。',
      buttonLabel: '去配置模型',
      targetView: 'settings',
      isSettings: true,
    };
  }

  const isBiblePlaceholder =
    project.bible.coreTheme.includes('待与导演') ||
    project.bible.colorScript.includes('待在视觉参考');

  if (isBiblePlaceholder) {
    return {
      stepBadge: '第 1 步 · 立项与总纲',
      title: '生成 Project Bible 创作总纲',
      description: '根据你的故事梗概与视觉风格，让 AI 先定下全片主题、色彩脚本、光线与连续性规则。',
      buttonLabel: 'AI 一键生成总纲',
      generateKind: 'bible',
    };
  }

  const isScenePlaceholder =
    project.scenes.length <= 1 &&
    project.scenes[0]?.id === 'SC-01' &&
    project.scenes[0]?.title === '开场主场景';

  if (isScenePlaceholder) {
    return {
      stepBadge: '第 2 步 · 故事与拆场',
      title: '拆解三幕节拍与实体场次',
      description: '当前只有初始占位场次 SC-01，前往「故事与拆场」让 AI 拆出完整场次表与剧本片段。',
      buttonLabel: '前往故事与拆场',
      targetView: 'story',
    };
  }

  if (project.assets.length === 0) {
    return {
      stepBadge: '第 3 步 · 角色与资产',
      title: '从场次中提取角色、场景与道具资产',
      description: '场次已就绪，现在前往「角色与资产」提取并锁定人物服装与道具锚点，防止跨镜漂移。',
      buttonLabel: '前往角色与资产',
      targetView: 'assets',
    };
  }

  if (project.shots.length === 0) {
    return {
      stepBadge: '第 4 步 · 分镜与调度',
      title: '为场次生成分镜镜头与初版 Prompt',
      description: '资产已建档，前往「分镜与调度」为每个场次拆解镜头语言并自动合成主提示词。',
      buttonLabel: '前往分镜与调度',
      targetView: 'storyboard',
    };
  }

  const highQA = project.qaIssues.filter((i) => i.status === 'open' && i.severity === 'high').length;
  if (highQA > 0) {
    return {
      stepBadge: '收尾 · 质检 QA',
      title: `处理 ${highQA} 项高危连续性冲突`,
      description: '镜头已具备初版 Prompt，建议先解决高危 QA 问题后再导出制作包。',
      buttonLabel: '前往质检 QA',
      targetView: 'qa',
    };
  }

  return {
    stepBadge: '第 5 步 · 交付就绪',
    title: '微调 Prompt 并导出制作包',
    description: '各环节核心数据已齐备，可在「Prompt 导出」按目标视频平台适配后一键导出。',
    buttonLabel: '前往 Prompt 导出',
    targetView: 'prompts',
    isComplete: true,
  };
}

interface NextStepGuideProps {
  project: Project;
  aiConfigured: boolean;
  busy?: boolean;
  onNavigate: (view: WorkspaceView) => void;
  onTriggerGenerate: (kind: StudioGenerationKind) => void;
}

export function NextStepGuide({
  project,
  aiConfigured,
  busy = false,
  onNavigate,
  onTriggerGenerate,
}: NextStepGuideProps) {
  const action = getNextStepAction(project, aiConfigured);

  return (
    <section className="rounded-lg border border-[#E2E8F0] bg-white p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
      <div className="space-y-1 min-w-0">
        <div className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-[#C2410C]">
          {action.isComplete ? (
            <CheckCircle2 className="h-3.5 w-3.5 text-[#16A34A]" />
          ) : (
            <Sparkles className="h-3.5 w-3.5" />
          )}
          <span className={action.isComplete ? 'text-[#16A34A]' : ''}>{action.stepBadge}</span>
        </div>
        <h2 className="text-base font-bold text-[#111827]">{action.title}</h2>
        <p className="text-xs text-[#64748B] leading-relaxed">{action.description}</p>
      </div>

      <button
        type="button"
        disabled={busy}
        onClick={() => {
          if (action.generateKind) {
            onTriggerGenerate(action.generateKind);
          } else if (action.targetView) {
            onNavigate(action.targetView);
          }
        }}
        className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-md bg-[#18181B] text-[13px] font-medium text-white hover:bg-[#27272A] disabled:opacity-50 whitespace-nowrap shrink-0"
      >
        {action.isSettings ? (
          <SlidersHorizontal className="h-3.5 w-3.5" />
        ) : action.generateKind ? (
          <Sparkles className="h-3.5 w-3.5" />
        ) : null}
        <span>{busy ? 'AI 生成中...' : action.buttonLabel}</span>
        {!action.generateKind && <ArrowRight className="h-3.5 w-3.5" />}
      </button>
    </section>
  );
}
