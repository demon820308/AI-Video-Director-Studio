import { Menu, Download, Plus } from 'lucide-react';
import type { Project, WorkspaceView } from '../types/studio';

interface TopBarProps {
  activeProject: Project;
  activeView: WorkspaceView;
  onOpenMobileNav: () => void;
  onOpenNewProject: () => void;
  onQuickExportMarkdown: () => void;
}

const VIEW_LABELS: Record<WorkspaceView, string> = {
  projects: '项目工作台',
  overview: '项目总览与 Bible',
  assets: '资产管理中心',
  story: '故事与场景工作台',
  storyboard: '分镜与镜头工作台',
  prompts: 'Prompt 工作台',
  qa: '制作 QA 中心',
  settings: '设置与扩展',
};

export function TopBar({
  activeProject,
  activeView,
  onOpenMobileNav,
  onOpenNewProject,
  onQuickExportMarkdown,
}: TopBarProps) {
  return (
    <header className="sticky top-0 z-30 flex items-center justify-between gap-4 bg-[#FFFFFF]/95 backdrop-blur-sm border-b border-[#E2E8F0] px-4 sm:px-6 lg:px-8 h-14">
      <div className="flex items-center gap-3 min-w-0">
        <button
          type="button"
          onClick={onOpenMobileNav}
          aria-label="打开导航菜单"
          className="lg:hidden p-2 -ml-1 text-[#475569] hover:text-[#111827] rounded-md"
        >
          <Menu className="h-5 w-5" />
        </button>

        <nav aria-label="当前位置" className="flex items-center gap-2 text-[13px] min-w-0">
          <span className="text-[#64748B] truncate max-w-[140px] sm:max-w-[220px]">
            {activeView === 'projects' ? '工作站' : activeProject.title}
          </span>
          <span className="text-[#CBD5E1]" aria-hidden="true">/</span>
          <span className="font-semibold text-[#111827] whitespace-nowrap truncate">
            {VIEW_LABELS[activeView]}
          </span>
        </nav>
      </div>

      <div className="flex items-center gap-2.5 shrink-0">
        {activeView !== 'projects' && (
          <button
            type="button"
            onClick={onQuickExportMarkdown}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[#DCE1E8] bg-white text-[13px] font-medium text-[#334155] hover:bg-[#F8FAFC] hover:text-[#111827] transition-colors whitespace-nowrap shrink-0"
          >
            <Download className="h-3.5 w-3.5" />
            <span>导出制作包</span>
          </button>
        )}
        <button
          type="button"
          onClick={onOpenNewProject}
          className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md bg-[#18181B] text-[13px] font-medium text-white hover:bg-[#27272A] transition-colors whitespace-nowrap shrink-0"
        >
          <Plus className="h-3.5 w-3.5" />
          <span>新建项目</span>
        </button>
      </div>
    </header>
  );
}
