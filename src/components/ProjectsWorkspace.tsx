import React, { useState } from 'react';
import { ArrowRight, Trash2, Search, X } from 'lucide-react';
import type { Project, ProjectStatus, SkillCartridge } from '../types/studio';
import { resolveProjectCartridge } from '../packages/cartridgeRegistry';
import { evaluateGreenlightGate } from '../machine/greenlightGate';
import { getStageDefinition } from '../machine/pipelineManifest';

interface ProjectsWorkspaceProps {
  projects: Project[];
  pouchCartridges: SkillCartridge[];
  activeProjectId: string;
  onSelectProject: (projectId: string) => void;
  onOpenProjectPrep: (projectId: string) => void;
  onDeleteProject: (projectId: string, fullDelete?: boolean) => void;
}

const STATUS_OPTIONS: ('全部' | ProjectStatus)[] = [
  '全部',
  '筹备中',
  '待过开机门',
  '拍摄制作中',
  '审查中',
  '已交片',
];

export function ProjectsWorkspace({
  projects,
  pouchCartridges,
  activeProjectId,
  onSelectProject,
  onOpenProjectPrep,
  onDeleteProject,
}: ProjectsWorkspaceProps) {
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'全部' | ProjectStatus>('全部');
  const [cartridgeFilter, setCartridgeFilter] = useState<string>('全部');
  const [pendingDeleteProject, setPendingDeleteProject] = useState<Project | null>(null);
  const [deleteConfirmInput, setDeleteConfirmInput] = useState('');
  const [fullDelete, setFullDelete] = useState(false);

  const closeDeleteModal = () => {
    setPendingDeleteProject(null);
    setDeleteConfirmInput('');
    setFullDelete(false);
  };

  const canConfirmDelete = deleteConfirmInput.trim().toLowerCase() === 'yes';

  const filtered = projects.filter((p) => {
    const matchQuery =
      !query.trim() ||
      p.title.toLowerCase().includes(query.toLowerCase()) ||
      p.englishTitle.toLowerCase().includes(query.toLowerCase()) ||
      p.synopsis.toLowerCase().includes(query.toLowerCase());
    const matchStatus = statusFilter === '全部' || p.status === statusFilter;
    const matchCartridge =
      cartridgeFilter === '全部' ||
      (cartridgeFilter === '__bare__' ? p.cartridgeId === null : p.cartridgeId === cartridgeFilter);
    return matchQuery && matchStatus && matchCartridge;
  });

  const totalShots = projects.reduce(
    (sum, p) => sum + p.episodes.reduce((eSum, ep) => eSum + ep.shots.length, 0),
    0
  );
  const greenlitCount = projects.filter((p) => evaluateGreenlightGate(p).passed).length;

  return (
    <div className="space-y-6">
      {/* Studio KPI Summary Bar */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-zinc-200 rounded-lg p-4">
          <div className="text-[11px] text-zinc-500">项目总数</div>
          <div className="mt-1 text-2xl font-semibold font-mono tabular-nums text-zinc-900">
            {projects.length}
          </div>
          <div className="mt-1 text-[11px] text-zinc-500">
            收纳包共 {pouchCartridges.length} 套卡带（官方 + 自建）
          </div>
        </div>
        <div className="bg-white border border-zinc-200 rounded-lg p-4">
          <div className="text-[11px] text-zinc-500">开机总门已放行</div>
          <div className="mt-1 text-2xl font-semibold font-mono tabular-nums text-zinc-900">
            {greenlitCount} / {projects.length}
          </div>
          <div className="mt-1 text-[11px] text-zinc-500">筹备四门全绿后进入拍摄期</div>
        </div>
        <div className="bg-white border border-zinc-200 rounded-lg p-4">
          <div className="text-[11px] text-zinc-500">累计分镜契约</div>
          <div className="mt-1 text-2xl font-semibold font-mono tabular-nums text-zinc-900">
            {totalShots}
          </div>
          <div className="mt-1 text-[11px] text-zinc-500">全部经确定性编译器哈希校验</div>
        </div>
        <div className="bg-white border border-zinc-200 rounded-lg p-4">
          <div className="text-[11px] text-zinc-500">当前活跃工作区</div>
          <div className="mt-1 text-[15px] font-semibold text-zinc-900 truncate">
            {projects.find((p) => p.id === activeProjectId)?.title ?? '—'}
          </div>
          <div className="mt-1.5 text-[11px] text-zinc-500">
            本地持久化 · 检查点随时续跑
          </div>
        </div>
      </div>

      {/* Filter Toolbar */}
      <div className="bg-white border border-zinc-200 rounded-lg p-3 flex flex-col sm:flex-row sm:items-center gap-3">
        <div className="relative flex-1">
          <Search className="w-4 h-4 text-zinc-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索项目名称、英文名或梗概…"
            className="w-full h-9 pl-9 pr-3 text-[13px] bg-zinc-50 border border-zinc-200 rounded-md focus:outline-none focus:bg-white focus:border-zinc-400"
          />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="按状态筛选"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as '全部' | ProjectStatus)}
            className="h-9 px-2.5 text-[12px] bg-white border border-zinc-200 rounded-md text-zinc-700"
          >
            {STATUS_OPTIONS.map((st) => (
              <option key={st} value={st}>
                状态：{st}
              </option>
            ))}
          </select>
          <select
            aria-label="按卡带类型筛选"
            value={cartridgeFilter}
            onChange={(e) => setCartridgeFilter(e.target.value)}
            className="h-9 px-2.5 text-[12px] bg-white border border-zinc-200 rounded-md text-zinc-700"
          >
            <option value="全部">卡带：全部类型</option>
            <option value="__bare__">裸机模式（未插带）</option>
            {pouchCartridges.map((c) => (
              <option key={c.manifest.id} value={c.manifest.id}>
                {c.manifest.source === 'official' ? '官方' : '自建'}：{c.manifest.name}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Project Cards */}
      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
        {filtered.map((project) => {
          const cartridge = resolveProjectCartridge(project, pouchCartridges);
          const gate = evaluateGreenlightGate(project);
          const stageDef = getStageDefinition(project.currentStage);
          const isActive = project.id === activeProjectId;
          const totalEpShots = project.episodes.reduce((sum, ep) => sum + ep.shots.length, 0);
          const openIssues = project.qaIssues.filter((i) => i.status === 'open').length;

          return (
            <div
              key={project.id}
              className={`bg-white border rounded-lg p-5 flex flex-col justify-between transition-colors ${
                isActive ? 'border-zinc-900' : 'border-zinc-200 hover:border-zinc-300'
              }`}
            >
              <div>
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-[11px] font-mono text-zinc-500">
                      {cartridge
                        ? `${cartridge.manifest.name} v${project.cartridgeVersion ?? cartridge.manifest.version}`
                        : '裸机模式（未插带）'}{' '}
                      · {project.aspectRatio} · {project.targetDurationSec}s
                    </div>
                    <h2 className="mt-1 text-[16px] font-semibold text-zinc-900 truncate">
                      {project.title}
                    </h2>
                    {project.englishTitle && (
                      <div className="text-[12px] text-zinc-400 truncate">
                        {project.englishTitle}
                      </div>
                    )}
                  </div>
                  <span
                    className={`text-[11px] font-medium shrink-0 ${
                      gate.passed ? 'text-emerald-700' : 'text-[#C2410C]'
                    }`}
                  >
                    {project.status}
                  </span>
                </div>

                <p className="mt-3 text-[12px] leading-relaxed text-zinc-600 line-clamp-3">
                  {project.synopsis}
                </p>

                {/* Metadata hairline grid */}
                <div className="mt-4 pt-3 border-t border-zinc-100 grid grid-cols-3 gap-2 text-[11px]">
                  <div>
                    <div className="text-zinc-400">当前检查点</div>
                    <div className="mt-0.5 font-medium text-zinc-800 truncate">
                      {stageDef.index}. {stageDef.shortLabel}
                    </div>
                  </div>
                  <div>
                    <div className="text-zinc-400">分集 / 镜头</div>
                    <div className="mt-0.5 font-mono tabular-nums text-zinc-800">
                      {project.episodes.length} 集 / {totalEpShots} 镜
                    </div>
                  </div>
                  <div>
                    <div className="text-zinc-400">待办 QA</div>
                    <div
                      className={`mt-0.5 font-mono tabular-nums ${
                        openIssues > 0 ? 'text-[#C2410C] font-semibold' : 'text-emerald-700'
                      }`}
                    >
                      {openIssues} 项
                    </div>
                  </div>
                </div>
              </div>

              <div className="mt-4 pt-3 border-t border-zinc-100 flex items-center justify-between gap-2">
                <div className="flex items-center gap-1">
                  {projects.length > 1 && (
                    <button
                      type="button"
                      onClick={() => {
                        setPendingDeleteProject(project);
                        setDeleteConfirmInput('');
                        setFullDelete(false);
                      }}
                      title="删除项目"
                      className="p-1.5 text-zinc-400 hover:text-red-600 rounded-md hover:bg-red-50"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>

                <div className="flex items-center gap-2">
                  {!isActive && (
                    <button
                      type="button"
                      onClick={() => onSelectProject(project.id)}
                      className="h-8 px-2.5 text-[12px] font-medium text-zinc-600 hover:text-zinc-900 border border-zinc-200 rounded-md hover:bg-zinc-50"
                    >
                      设为当前
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => onOpenProjectPrep(project.id)}
                    className="inline-flex items-center gap-1 h-8 px-3 text-[12px] font-medium text-zinc-900 bg-zinc-100 hover:bg-zinc-200 rounded-md transition-colors"
                  >
                    进入筹备与制作
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {filtered.length === 0 && (
        <div className="bg-white border border-zinc-200 rounded-lg p-10 text-center text-[13px] text-zinc-500">
          没有匹配筛选条件的项目。
        </div>
      )}

      {pendingDeleteProject && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div
            className="fixed inset-0 bg-zinc-950/40"
            onClick={closeDeleteModal}
            aria-hidden="true"
          />
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="delete-project-modal-title"
            className="relative z-10 w-full max-w-md bg-white border border-zinc-200 rounded-lg shadow-lg overflow-hidden"
          >
            <div className="flex items-center justify-between px-5 py-4 border-b border-zinc-200">
              <h2
                id="delete-project-modal-title"
                className="text-[15px] font-semibold text-zinc-900"
              >
                确认删除项目
              </h2>
              <button
                type="button"
                onClick={closeDeleteModal}
                aria-label="关闭弹窗"
                className="p-1.5 text-zinc-400 hover:text-zinc-800 rounded-md"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (!canConfirmDelete) return;
                onDeleteProject(pendingDeleteProject.id, fullDelete);
                closeDeleteModal();
              }}
              className="p-5 space-y-4"
            >
              <p className="text-[13px] leading-relaxed text-zinc-600">
                即将永久删除项目
                <span className="font-semibold text-zinc-900">
                  《{pendingDeleteProject.title}》
                </span>
                ，此操作不可撤销。
              </p>

              <div>
                <label
                  htmlFor="delete-project-confirm-input"
                  className="block text-[12px] font-medium text-zinc-700 mb-1.5"
                >
                  请输入 <span className="font-mono text-red-600">yes</span> 以确认删除
                </label>
                <input
                  id="delete-project-confirm-input"
                  type="text"
                  autoFocus
                  value={deleteConfirmInput}
                  onChange={(e) => setDeleteConfirmInput(e.target.value)}
                  placeholder="yes"
                  className="w-full h-9 px-3 text-[13px] bg-white border border-zinc-200 rounded-md focus:outline-none focus:border-red-500"
                />
              </div>

              <label className="flex items-start gap-2.5 text-[12px] text-zinc-600 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={fullDelete}
                  onChange={(e) => setFullDelete(e.target.checked)}
                  className="mt-0.5 rounded border-zinc-300 text-red-600 focus:ring-red-500"
                />
                <span>
                  同时全量删除本地工作区文件及关联的 YoYo 画布数据（默认仅从项目列表中移除）
                </span>
              </label>

              <div className="pt-2 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={closeDeleteModal}
                  className="h-9 px-3.5 text-[13px] font-medium text-zinc-600 border border-zinc-200 rounded-md hover:bg-zinc-50"
                >
                  取消
                </button>
                <button
                  type="submit"
                  disabled={!canConfirmDelete}
                  className="h-9 px-4 text-[13px] font-medium text-white bg-red-600 rounded-md hover:bg-red-700 disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  确认删除
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
