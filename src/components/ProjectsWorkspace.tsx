import { useMemo, useState } from 'react';
import { ArrowRight, Search, Clock, Trash2, Layers, PlusCircle } from 'lucide-react';
import { PRODUCTION_STAGES, type Project, type ProjectStatus, type WorkspaceView } from '../types/studio';
import type { CanvasProjectSummary } from '../lib/yoyoCanvasClient';

interface ProjectsWorkspaceProps {
  projects: Project[];
  activeProjectId: string;
  canvasProjects?: CanvasProjectSummary[];
  onAdoptCanvasProject?: (cp: CanvasProjectSummary) => void;
  onOpenProject: (projectId: string, targetView?: WorkspaceView) => void;
  onDeleteProject: (projectId: string, deleteCanvasToo?: boolean) => void;
  onOpenNewProject: () => void;
}

const STATUS_FILTERS: ('全部' | ProjectStatus)[] = ['全部', '构思中', '制作中', 'QA 审查中', '已定稿'];

function formatShortTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return `${date.getMonth() + 1}/${date.getDate()} ${String(date.getHours()).padStart(2, '0')}:${String(
    date.getMinutes()
  ).padStart(2, '0')}`;
}

export function ProjectsWorkspace({
  projects,
  activeProjectId,
  canvasProjects = [],
  onAdoptCanvasProject,
  onOpenProject,
  onDeleteProject,
  onOpenNewProject,
}: ProjectsWorkspaceProps) {
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'全部' | ProjectStatus>('全部');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const boundCanvasIds = useMemo(
    () => new Set(projects.map((p) => p.canvasBinding?.canvasProjectId).filter(Boolean)),
    [projects]
  );
  const unboundCanvasProjects = useMemo(
    () => canvasProjects.filter((cp) => !boundCanvasIds.has(cp.id)),
    [canvasProjects, boundCanvasIds]
  );

  const filteredProjects = useMemo(() => {
    return projects.filter((p) => {
      if (statusFilter !== '全部' && p.status !== statusFilter) return false;
      if (search.trim()) {
        const q = search.trim().toLowerCase();
        return (
          p.title.toLowerCase().includes(q) ||
          p.englishTitle.toLowerCase().includes(q) ||
          p.genre.toLowerCase().includes(q) ||
          p.synopsis.toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [projects, search, statusFilter]);

  const totals = useMemo(() => {
    const scenes = projects.reduce((sum, p) => sum + p.scenes.length, 0);
    const shots = projects.reduce((sum, p) => sum + p.shots.length, 0);
    const openQA = projects.reduce(
      (sum, p) => sum + p.qaIssues.filter((i) => i.status === 'open').length,
      0
    );
    return { scenes, shots, openQA };
  }, [projects]);

  const recentActivities = useMemo(() => {
    return projects
      .flatMap((p) =>
        p.activityLog.map((entry) => ({
          ...entry,
          projectTitle: p.title,
          projectId: p.id,
        }))
      )
      .sort((a, b) => b.timestamp.localeCompare(a.timestamp))
      .slice(0, 8);
  }, [projects]);

  return (
    <div className="max-w-[1280px] mx-auto px-4 sm:px-6 lg:px-8 py-7 space-y-7">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-[#111827]">项目工作台</h1>
        <p className="text-sm text-[#64748B] mt-1">
          管理全部模型无关视频创作项目，追踪场景、分镜、Prompt 版本与待确认 QA 问题。
        </p>
      </div>

      {/* Summary metrics strip — clean single-elevation flat surface with vertical dividers */}
      <div className="grid grid-cols-2 lg:grid-cols-4 bg-white border border-[#E2E8F0] rounded-lg divide-y lg:divide-y-0 lg:divide-x divide-[#ECEEF2]">
        <div className="p-5">
          <div className="text-xs text-[#64748B]">在制项目总数</div>
          <div className="text-2xl font-bold text-[#111827] mt-1 font-mono tabular-nums">
            {projects.length}
          </div>
        </div>
        <div className="p-5">
          <div className="text-xs text-[#64748B]">累计结构化场景</div>
          <div className="text-2xl font-bold text-[#111827] mt-1 font-mono tabular-nums">
            {totals.scenes}
          </div>
        </div>
        <div className="p-5">
          <div className="text-xs text-[#64748B]">累计分镜与镜头</div>
          <div className="text-2xl font-bold text-[#111827] mt-1 font-mono tabular-nums">
            {totals.shots}
          </div>
        </div>
        <div className="p-5">
          <div className="text-xs text-[#64748B]">待处理 QA 问题</div>
          <div
            className={`text-2xl font-bold mt-1 font-mono tabular-nums ${
              totals.openQA > 0 ? 'text-[#C2410C]' : 'text-[#16A34A]'
            }`}
          >
            {totals.openQA}
          </div>
        </div>
      </div>

      {/* Filter & Search Bar */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div className="flex items-center gap-1 p-1 bg-[#EEF1F5] rounded-lg overflow-x-auto">
          {STATUS_FILTERS.map((st) => (
            <button
              key={st}
              type="button"
              onClick={() => setStatusFilter(st)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                statusFilter === st
                  ? 'bg-white text-[#111827] shadow-xs'
                  : 'text-[#475569] hover:text-[#111827]'
              }`}
            >
              {st}
            </button>
          ))}
        </div>

        <div className="relative w-full md:w-72">
          <Search className="h-4 w-4 text-[#94A3B8] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <label htmlFor="project-search" className="sr-only">
            搜索项目
          </label>
          <input
            id="project-search"
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="搜索项目名称、类型或梗概..."
            className="w-full rounded-md border border-[#DCE1E8] bg-white pl-9 pr-3 py-2 text-[13px] text-[#111827] placeholder:text-[#94A3B8] focus:border-[#18181B] focus:outline-none"
          />
        </div>
      </div>

      {/* Main Split: Project List + Activity Feed */}
      <div className="grid grid-cols-1 xl:grid-cols-3 gap-6 items-start">
        <div className="xl:col-span-2 bg-white border border-[#E2E8F0] rounded-lg overflow-hidden">
          <div className="px-5 py-3.5 border-b border-[#ECEEF2] flex items-center justify-between">
            <h2 className="text-sm font-semibold text-[#111827]">项目目录</h2>
            <span className="text-xs text-[#64748B] tabular-nums">
              显示 {filteredProjects.length} / {projects.length} 项
            </span>
          </div>

          {filteredProjects.length === 0 ? (
            <div className="p-10 text-center">
              <p className="text-sm text-[#475569]">未找到符合条件的视频项目。</p>
              <button
                type="button"
                onClick={() => {
                  setSearch('');
                  setStatusFilter('全部');
                }}
                className="mt-3 text-xs font-medium text-[#C2410C] hover:underline"
              >
                重置筛选条件
              </button>
            </div>
          ) : (
            <div className="divide-y divide-[#ECEEF2]">
              {filteredProjects.map((project) => {
                const openQA = project.qaIssues.filter((i) => i.status === 'open').length;
                const stageMeta = PRODUCTION_STAGES.find((s) => s.id === project.stage);
                const isSelected = project.id === activeProjectId;

                return (
                  <div
                    key={project.id}
                    className={`p-5 transition-colors hover:bg-[#FAFBFD] ${
                      isSelected ? 'bg-[#FAFBFD]' : 'bg-white'
                    }`}
                  >
                    <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="flex items-baseline gap-2.5 flex-wrap">
                          <h3 className="text-base font-bold text-[#111827]">{project.title}</h3>
                          {(project.id === 'proj-midnight-broadcast' || project.id === 'proj-obsidian-tea') && (
                            <span className="px-1.5 py-0.5 rounded bg-[#EEF1F5] text-[11px] font-medium text-[#475569]">
                              示例
                            </span>
                          )}
                          {project.englishTitle && (
                            <span className="text-xs text-[#64748B] font-medium">
                              {project.englishTitle}
                            </span>
                          )}
                          <span
                            className={`text-xs font-medium ${
                              project.status === '已定稿'
                                ? 'text-[#16A34A]'
                                : project.status === 'QA 审查中'
                                ? 'text-[#C2410C]'
                                : 'text-[#475569]'
                            }`}
                          >
                            · {project.status}
                          </span>
                        </div>

                        <p className="text-[13px] text-[#475569] mt-1.5 leading-relaxed line-clamp-2">
                          {project.synopsis}
                        </p>

                        <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[#64748B] tabular-nums">
                          <span>{project.genre}</span>
                          <span aria-hidden="true">·</span>
                          <span>画幅 {project.aspectRatio}</span>
                          <span aria-hidden="true">·</span>
                          <span>目标 {project.targetDurationSec}s</span>
                          <span aria-hidden="true">·</span>
                          <span>阶段 {stageMeta ? `${stageMeta.index}/12 ${stageMeta.label}` : project.stage}</span>
                        </div>
                      </div>

                      <div className="flex sm:flex-col items-center sm:items-end justify-between gap-2 shrink-0">
                        <div className="flex items-center gap-2">
                          {confirmDeleteId === project.id ? (
                            <>
                              <button
                                type="button"
                                onClick={() => {
                                  setConfirmDeleteId(null);
                                  onDeleteProject(project.id, false);
                                }}
                                className="px-2.5 py-1.5 rounded-md bg-[#DC2626] text-white text-xs font-medium hover:bg-[#B91C1C] transition-colors whitespace-nowrap"
                              >
                                {project.canvasBinding?.canvasProjectId ? '仅删导演台' : '确认删除'}
                              </button>
                              {project.canvasBinding?.canvasProjectId && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setConfirmDeleteId(null);
                                    onDeleteProject(project.id, true);
                                  }}
                                  className="px-2.5 py-1.5 rounded-md bg-[#7F1D1D] text-white text-xs font-medium hover:bg-[#991B1B] transition-colors whitespace-nowrap"
                                >
                                  双端删除
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteId(null)}
                                className="px-2.5 py-1.5 rounded-md border border-[#DCE1E8] bg-white text-xs font-medium text-[#475569] hover:text-[#111827] transition-colors whitespace-nowrap"
                              >
                                取消
                              </button>
                            </>
                          ) : (
                            <>
                              <button
                                type="button"
                                onClick={() => onOpenProject(project.id, 'overview')}
                                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-md border border-[#DCE1E8] bg-white text-xs font-medium text-[#111827] hover:bg-[#18181B] hover:text-white hover:border-[#18181B] transition-colors whitespace-nowrap"
                              >
                                <span>进入工作台</span>
                                <ArrowRight className="h-3.5 w-3.5" />
                              </button>
                              <button
                                type="button"
                                disabled={projects.length <= 1}
                                onClick={() => setConfirmDeleteId(project.id)}
                                aria-label={`删除项目 ${project.title}`}
                                title={projects.length <= 1 ? '至少保留一个项目' : `删除项目 ${project.title}`}
                                className="p-1.5 rounded-md border border-[#DCE1E8] bg-white text-[#64748B] hover:text-[#DC2626] hover:border-[#FCA5A5] disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:text-[#64748B] disabled:hover:border-[#DCE1E8] transition-colors"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </>
                          )}
                        </div>
                        <span className="text-[11px] text-[#94A3B8] font-mono tabular-nums">
                          更新 {formatShortTime(project.updatedAt)}
                        </span>
                      </div>
                    </div>

                    <div className="mt-4 pt-3 border-t border-[#F1F5F9] flex flex-wrap items-center justify-between gap-3 text-xs">
                      <div className="flex items-center gap-4 text-[#475569] tabular-nums">
                        <button
                          type="button"
                          onClick={() => onOpenProject(project.id, 'assets')}
                          className="hover:text-[#111827] hover:underline"
                        >
                          资产 {project.assets.length}
                        </button>
                        <button
                          type="button"
                          onClick={() => onOpenProject(project.id, 'story')}
                          className="hover:text-[#111827] hover:underline"
                        >
                          场景 {project.scenes.length}
                        </button>
                        <button
                          type="button"
                          onClick={() => onOpenProject(project.id, 'storyboard')}
                          className="hover:text-[#111827] hover:underline"
                        >
                          镜头 {project.shots.length}
                        </button>
                        <button
                          type="button"
                          onClick={() => onOpenProject(project.id, 'prompts')}
                          className="hover:text-[#111827] hover:underline"
                        >
                          Prompt 工作台
                        </button>
                      </div>

                      <button
                        type="button"
                        onClick={() => onOpenProject(project.id, 'qa')}
                        className={`font-medium tabular-nums hover:underline ${
                          openQA > 0 ? 'text-[#C2410C]' : 'text-[#16A34A]'
                        }`}
                      >
                        {openQA > 0 ? `待处理 QA：${openQA} 项` : 'QA 全部通过'}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Traceability Activity Log & Optional Unbound Canvas Projects */}
        <div className="space-y-6">
          {unboundCanvasProjects.length > 0 && onAdoptCanvasProject && (
            <div className="bg-white border border-[#E2E8F0] rounded-lg overflow-hidden">
              <div className="px-5 py-3.5 border-b border-[#ECEEF2] flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Layers className="h-4 w-4 text-[#C2410C]" />
                  <h2 className="text-sm font-semibold text-[#111827]">画布历史项目（按需纳入）</h2>
                </div>
                <span className="text-xs text-[#64748B]">{unboundCanvasProjects.length} 个</span>
              </div>
              <div className="divide-y divide-[#ECEEF2] max-h-64 overflow-y-auto">
                {unboundCanvasProjects.map((cp) => (
                  <div key={cp.id} className="px-5 py-3 flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-[#111827] truncate">{cp.name}</div>
                      <div className="text-[11px] text-[#64748B]">{cp.nodeCount} 个节点</div>
                    </div>
                    <button
                      type="button"
                      onClick={() => onAdoptCanvasProject(cp)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-[#DCE1E8] bg-white text-[11px] font-medium text-[#111827] hover:bg-[#18181B] hover:text-white shrink-0"
                    >
                      <PlusCircle className="h-3 w-3" />
                      <span>纳入导演台</span>
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="bg-white border border-[#E2E8F0] rounded-lg overflow-hidden">
          <div className="px-5 py-3.5 border-b border-[#ECEEF2] flex items-center justify-between">
            <h2 className="text-sm font-semibold text-[#111827]">最近创作与可追溯活动</h2>
            <Clock className="h-4 w-4 text-[#94A3B8]" />
          </div>
          <div className="divide-y divide-[#ECEEF2]">
            {recentActivities.map((item) => (
              <div key={item.id} className="px-5 py-3.5">
                <div className="flex items-center justify-between gap-2 text-[11px] text-[#64748B]">
                  <span className="font-medium text-[#334155] truncate">
                    {item.projectTitle} · {item.actor}
                  </span>
                  <span className="font-mono tabular-nums shrink-0">
                    {formatShortTime(item.timestamp)}
                  </span>
                </div>
                <p className="text-xs text-[#475569] mt-1 leading-relaxed">{item.summary}</p>
              </div>
            ))}
          </div>
        </div>
        </div>
      </div>
    </div>
  );
}
