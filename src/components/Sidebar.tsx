import {
  FolderKanban,
  BookOpen,
  Layers,
  FileText,
  Film,
  TerminalSquare,
  ShieldCheck,
  SlidersHorizontal,
  Download,
  X,
} from 'lucide-react';
import type { Project, WorkspaceView } from '../types/studio';

interface SidebarProps {
  projects: Project[];
  activeProject: Project;
  activeView: WorkspaceView;
  openQACount: number;
  aiConfigured?: boolean;
  mobileOpen: boolean;
  onCloseMobile: () => void;
  onSelectView: (view: WorkspaceView) => void;
  onSelectProject: (projectId: string) => void;
  onQuickExportMarkdown?: () => void;
}

const NAV_ITEMS: { id: WorkspaceView; label: string; icon: typeof FolderKanban }[] = [
  { id: 'projects', label: '项目库', icon: FolderKanban },
  { id: 'overview', label: '① 立项与总纲', icon: BookOpen },
  { id: 'story', label: '② 故事与拆场', icon: FileText },
  { id: 'assets', label: '③ 角色与资产', icon: Layers },
  { id: 'storyboard', label: '④ 分镜与调度', icon: Film },
  { id: 'prompts', label: '⑤ Prompt 导出', icon: TerminalSquare },
  { id: 'qa', label: '质检 QA', icon: ShieldCheck },
  { id: 'settings', label: '模型与设置', icon: SlidersHorizontal },
];

export function Sidebar({
  projects,
  activeProject,
  activeView,
  openQACount,
  aiConfigured = false,
  mobileOpen,
  onCloseMobile,
  onSelectView,
  onSelectProject,
  onQuickExportMarkdown,
}: SidebarProps) {
  const sidebarBody = (
    <div className="flex h-full flex-col bg-[#FFFFFF] border-r border-[#E2E8F0]">
      <div className="flex items-center justify-between px-5 py-4 border-b border-[#ECEEF2]">
        <button
          type="button"
          onClick={() => {
            onSelectView('projects');
            onCloseMobile();
          }}
          className="text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#C2410C] rounded"
        >
          <span className="block text-[15px] font-bold tracking-tight text-[#111827] whitespace-nowrap">
            Director Studio
          </span>
        </button>
        <button
          type="button"
          onClick={onCloseMobile}
          aria-label="关闭侧边导航"
          className="lg:hidden p-1.5 text-[#64748B] hover:text-[#111827] rounded-md"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <div className="px-4 pt-4 pb-3 border-b border-[#ECEEF2]">
        <label htmlFor="active-project-select" className="block text-[11px] font-medium text-[#64748B] mb-1.5">
          当前项目
        </label>
        <select
          id="active-project-select"
          value={activeProject.id}
          onChange={(e) => onSelectProject(e.target.value)}
          className="w-full rounded-md border border-[#DCE1E8] bg-[#F8FAFC] px-2.5 py-2 text-[13px] font-medium text-[#111827] focus:border-[#18181B] focus:bg-white focus:outline-none"
        >
          {projects.map((p) => (
            <option key={p.id} value={p.id}>
              {p.title}（{p.status}）
            </option>
          ))}
        </select>
        <div className="mt-2 flex items-center gap-1.5 text-[11px] text-[#64748B] tabular-nums">
          <span>{activeProject.aspectRatio}</span>
          <span aria-hidden="true">·</span>
          <span>{activeProject.scenes.length} 场</span>
          <span aria-hidden="true">·</span>
          <span>{activeProject.shots.length} 镜</span>
        </div>
      </div>

      <nav aria-label="工作站主导航" className="flex-1 overflow-y-auto px-3 py-3 space-y-0.5">
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const isActive = activeView === item.id;
          return (
            <div key={item.id}>
              {item.id === 'settings' && onQuickExportMarkdown && (
                <button
                  type="button"
                  onClick={() => {
                    onQuickExportMarkdown();
                    onCloseMobile();
                  }}
                  className="w-full flex items-center justify-between px-3 py-2.5 rounded-md text-[13px] text-[#475569] hover:bg-[#F8FAFC] hover:text-[#111827] font-medium transition-colors whitespace-nowrap focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#C2410C]"
                >
                  <span className="flex items-center gap-2.5 min-w-0">
                    <Download className="h-4 w-4 shrink-0 text-[#64748B]" strokeWidth={1.8} />
                    <span className="truncate">导出制作包</span>
                  </span>
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  onSelectView(item.id);
                  onCloseMobile();
                }}
                aria-current={isActive ? 'page' : undefined}
                className={`w-full flex items-center justify-between px-3 py-2.5 rounded-md text-[13px] transition-colors whitespace-nowrap focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#C2410C] ${
                  isActive
                    ? 'bg-[#F1F4F8] text-[#111827] font-semibold'
                    : 'text-[#475569] hover:bg-[#F8FAFC] hover:text-[#111827] font-medium'
                }`}
              >
                <span className="flex items-center gap-2.5 min-w-0">
                  <Icon
                    className={`h-4 w-4 shrink-0 ${isActive ? 'text-[#C2410C]' : 'text-[#64748B]'}`}
                    strokeWidth={1.8}
                  />
                  <span className="truncate">{item.label}</span>
                </span>
                {item.id === 'qa' && openQACount > 0 && (
                  <span className="font-mono text-[11px] font-semibold text-[#C2410C] tabular-nums">
                    {openQACount}
                  </span>
                )}
                {item.id === 'settings' && (
                  <span
                    title={aiConfigured ? 'AI 模型已就绪' : 'AI 模型未配置'}
                    className={`h-2 w-2 rounded-full shrink-0 ${
                      aiConfigured ? 'bg-[#16A34A]' : 'bg-[#EA580C]'
                    }`}
                  />
                )}
              </button>
            </div>
          );
        })}
      </nav>

      <div className="px-5 py-3.5 border-t border-[#ECEEF2] text-[11px] text-[#64748B] leading-relaxed">
        模型无关创作数据 · 本地存储自动保存
      </div>
    </div>
  );

  return (
    <>
      <aside className="hidden lg:block w-[252px] shrink-0 h-screen sticky top-0">
        {sidebarBody}
      </aside>

      {mobileOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-[#111827]/40"
            onClick={onCloseMobile}
            aria-hidden="true"
          />
          <aside className="relative z-10 w-[264px] max-w-[82vw] h-full shadow-xl">
            {sidebarBody}
          </aside>
        </div>
      )}
    </>
  );
}
