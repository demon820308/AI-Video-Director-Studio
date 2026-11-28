import { Menu, Plus, Cpu, Sparkles, Layers, ChevronUp, Clapperboard } from 'lucide-react';
import { motion } from 'motion/react';
import type { Project, WorkspaceView } from '../types/studio';
import type { LlmConfigStore } from '../lib/llmClient';
import type { CanvasQueueStats } from '../lib/yoyoCanvasClient';

interface TopBarProps {
  projects?: Project[];
  activeProject: Project;
  activeView: WorkspaceView;
  studioMode?: 'simple' | 'pro';
  canvasOpen?: boolean;
  canvasConnected?: boolean;
  canvasQueueStats?: CanvasQueueStats;
  llmStore?: LlmConfigStore;
  showLlmSwitcher?: boolean;
  onSelectProject?: (projectId: string) => void;
  onSelectLlmProfile?: (profileId: string) => void;
  onToggleCanvas?: () => void;
  onToggleStudioMode?: () => void;
  onOpenSettings?: () => void;
  onOpenMobileNav: () => void;
  onOpenNewProject: () => void;
  onQuickExportMarkdown: () => void;
}

const VIEW_LABELS: Record<WorkspaceView, string> = {
  projects: '项目库',
  overview: '① 立项与总纲',
  story: '② 故事与拆场',
  assets: '③ 角色与资产',
  storyboard: '④ 分镜与调度',
  prompts: '⑤ Prompt 导出',
  qa: '质检 QA',
  settings: '模型与设置',
};

export function TopBar({
  projects = [],
  activeProject,
  activeView,
  studioMode = 'pro',
  canvasOpen = false,
  canvasConnected = false,
  canvasQueueStats,
  llmStore,
  showLlmSwitcher = false,
  onSelectProject,
  onSelectLlmProfile,
  onToggleCanvas,
  onToggleStudioMode,
  onOpenSettings,
  onOpenMobileNav,
  onOpenNewProject,
  onQuickExportMarkdown,
}: TopBarProps) {
  const activeJobsCount = (canvasQueueStats?.queued ?? 0) + (canvasQueueStats?.working ?? 0);
  return (
    <header className="sticky top-0 z-30 flex items-center justify-between gap-4 bg-[#FFFFFF]/95 backdrop-blur-sm border-b border-[#E2E8F0] px-4 sm:px-6 lg:px-8 h-14">
      <div className="flex items-center gap-3 min-w-0">
        {studioMode === 'pro' && (
          <button
            type="button"
            onClick={onOpenMobileNav}
            aria-label="打开导航菜单"
            className="lg:hidden p-2 -ml-1 text-[#475569] hover:text-[#111827] rounded-md"
          >
            <Menu className="h-5 w-5" />
          </button>
        )}

        <div className="flex items-center gap-2.5 min-w-0">
          {studioMode === 'simple' && (
            <span className="text-[15px] font-bold tracking-tight text-[#111827] whitespace-nowrap">
              Director Studio
            </span>
          )}
          {projects.length > 0 && onSelectProject && (
            <select
              aria-label="切换项目"
              value={activeProject.id}
              onChange={(e) => onSelectProject(e.target.value)}
              className="rounded-md border border-[#DCE1E8] bg-[#F8FAFC] px-2.5 py-1 text-xs font-medium text-[#111827] max-w-[180px] truncate"
            >
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.title}
                </option>
              ))}
            </select>
          )}
          <button
            type="button"
            onClick={onOpenNewProject}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-[#18181B] text-xs font-medium text-white hover:bg-[#27272A] transition-colors whitespace-nowrap shrink-0"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>新建项目</span>
          </button>
          {studioMode === 'pro' && (
            <nav aria-label="当前位置" className="hidden sm:flex items-center gap-2 text-[13px] min-w-0 pl-1">
              <span className="text-[#CBD5E1]" aria-hidden="true">/</span>
              <span className="font-semibold text-[#111827] whitespace-nowrap truncate">
                {VIEW_LABELS[activeView]}
              </span>
            </nav>
          )}
        </div>
      </div>

      <div className="flex items-center gap-2 shrink-0">
        {showLlmSwitcher && llmStore && llmStore.profiles.length > 0 && onSelectLlmProfile && (
          <div className="hidden md:flex items-center gap-1.5 rounded-md border border-[#DCE1E8] bg-[#FAFBFD] px-2.5 py-1">
            <Cpu className="h-3.5 w-3.5 text-[#64748B] shrink-0" />
            <label htmlFor="topbar-llm-select" className="sr-only">
              当前推理模型
            </label>
            <select
              id="topbar-llm-select"
              value={llmStore.activeProfileId}
              onChange={(e) => onSelectLlmProfile(e.target.value)}
              className="bg-transparent text-xs font-medium text-[#111827] focus:outline-none max-w-[180px] truncate"
            >
              {llmStore.profiles.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.vendor} · {p.model || p.name}
                </option>
              ))}
            </select>
          </div>
        )}
        {onToggleCanvas && (
          <button
            type="button"
            onClick={onToggleCanvas}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
              canvasOpen
                ? 'border-[#18181B] bg-[#18181B] text-white hover:bg-[#27272A]'
                : 'border-[#DCE1E8] bg-white text-[#111827] hover:bg-[#F8FAFC]'
            }`}
            title={canvasOpen ? '收起无限画布，返回导演工作站' : '自上而下拉开 YoYo 无限画布'}
          >
            {canvasOpen ? (
              <ChevronUp className="h-3.5 w-3.5" />
            ) : (
              <Layers className="h-3.5 w-3.5 text-[#C2410C]" />
            )}
            <span>{canvasOpen ? '导演工作站' : '无限画布'}</span>
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                canvasConnected ? 'bg-[#16A34A]' : 'bg-[#94A3B8]'
              }`}
              title={canvasConnected ? 'YoYo画布 3737 已连接' : 'YoYo画布未启动'}
            />
            {activeJobsCount > 0 && (
              <span className="px-1.5 py-0.2 rounded-full bg-[#C2410C] text-[10px] text-white tabular-nums">
                {activeJobsCount}
              </span>
            )}
          </button>
        )}
        {onToggleStudioMode && (
          <div
            role="group"
            aria-label="工作模式切换"
            className="relative inline-flex items-center rounded-full border border-[#DCE1E8] bg-[#F1F5F9] p-0.5 shadow-inner shrink-0"
          >
            {(['simple', 'pro'] as const).map((mode) => {
              const active = studioMode === mode;
              return (
                <button
                  key={mode}
                  type="button"
                  onClick={() => {
                    if (!active) onToggleStudioMode();
                  }}
                  aria-pressed={active}
                  className={`relative z-10 inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-semibold transition-colors whitespace-nowrap ${
                    active ? 'text-white' : 'text-[#475569] hover:text-[#111827]'
                  }`}
                >
                  {active && (
                    <motion.span
                      layoutId="topbar-mode-active-pill"
                      transition={{ type: 'spring', stiffness: 460, damping: 32 }}
                      className="absolute inset-0 -z-10 rounded-full bg-gradient-to-r from-[#18181B] to-[#3F3F46] shadow-[0_2px_10px_rgba(194,65,12,0.35)] ring-1 ring-[#C2410C]/40"
                    />
                  )}
                  {mode === 'simple' ? (
                    <Sparkles className={`h-3 w-3 ${active ? 'text-[#FDBA74]' : 'text-[#64748B]'}`} />
                  ) : (
                    <Clapperboard className={`h-3 w-3 ${active ? 'text-[#FDBA74]' : 'text-[#64748B]'}`} />
                  )}
                  <span>{mode === 'simple' ? '极简' : '专业'}</span>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </header>
  );
}
