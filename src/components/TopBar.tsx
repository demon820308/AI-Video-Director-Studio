import React from 'react';
import {
  Menu,
  Plus,
  ShieldCheck,
  Sparkles,
  Download,
  LayoutGrid,
  Clapperboard,
} from 'lucide-react';
import { motion } from 'motion/react';
import type { Episode, Project, SkillCartridge, WorkspaceView } from '../types/studio';

interface TopBarProps {
  activeView: WorkspaceView;
  projects?: Project[];
  activeProject: Project;
  activeEpisode: Episode | undefined;
  activeCartridge: SkillCartridge | null;
  studioMode?: 'simple' | 'pro';
  onSelectProject?: (projectId: string) => void;
  onToggleStudioMode?: () => void;
  onOpenMobileMenu: () => void;
  onOpenNewProject: () => void;
  onRunQA: () => void;
  onExportPack: () => void;
  onExportFullProject?: () => void;
  onRunQuickSkill?: () => void;
  isSkillRunning?: boolean;
  onOpenCanvas?: () => void;
  canvasRunning?: boolean;
  canvasOpen?: boolean;
  canvasBusy?: boolean;
}

const VIEW_TITLES: Record<WorkspaceView, { title: string; subtitle: string }> = {
  projects: {
    title: '项目工作台',
    subtitle: '管理全量影片项目、挂载卡带与检查点续跑进度',
  },
  prep: {
    title: '筹备期与开机门',
    subtitle: '两期流程、四维标签路由、定调拍板、视觉宪法与四项定版硬门',
  },
  assets: {
    title: '资产库与定版',
    subtitle: '角色、场景与道具参考权威建档，定版后严格遵循只读与正式解冻协议',
  },
  memory: {
    title: '记忆与场记单',
    subtitle: '身份/空间/状态/决策四类账本、出处拦截与本集《场记单》裁剪投影',
  },
  episodes: {
    title: '分集统筹与拆场',
    subtitle: '按集喂入剧情、确认出场表、注入场记单并拆解物理场次',
  },
  storyboard: {
    title: '导演分镜与审片',
    subtitle: '结构化分镜契约、180° 轴线机位图与毛片回传审片通道',
  },
  prompts: {
    title: '打板成词与交付',
    subtitle: '确定性编译（sourceHash 防过期）、CLIP 分组、非静默适配与洁净导出',
  },
  qa: {
    title: '治理与 QA 中心',
    subtitle: '阶段工件校验、卡带注册规则检查、记忆审计与人工确认修复',
  },
  workshop: {
    title: '收纳包与卡带工坊',
    subtitle: '独立收纳包管理、五件套可视化编排、自动化沙盒试装与提案制 AI 制带',
  },
  guide: {
    title: '使用说明与指南',
    subtitle: '两期 12 步流程详解、收纳包与卡带工坊操作手册、审片交片规范与高频 FAQ',
  },
  settings: {
    title: '专家与机器设置',
    subtitle: '当前项目卡带版本状态、专家红线/方法段隔离、通道注册表与数据导入导出',
  },
};

export function TopBar({
  activeView,
  projects = [],
  activeProject,
  activeEpisode,
  activeCartridge,
  studioMode = 'pro',
  onSelectProject,
  onToggleStudioMode,
  onOpenMobileMenu,
  onOpenNewProject,
  onRunQA,
  onExportPack,
  onExportFullProject,
  onRunQuickSkill,
  isSkillRunning,
  onOpenCanvas,
  canvasRunning,
  canvasOpen,
  canvasBusy,
}: TopBarProps) {
  const meta = VIEW_TITLES[activeView];

  return (
    <header className="sticky top-0 z-30 bg-white/95 backdrop-blur-sm border-b border-zinc-200 px-4 sm:px-6 h-14 flex items-center justify-between gap-4">
      <div className="flex items-center gap-3 min-w-0">
        {studioMode === 'pro' && (
          <button
            type="button"
            onClick={onOpenMobileMenu}
            aria-label="打开导航菜单"
            className="lg:hidden p-1.5 -ml-1.5 text-zinc-600 hover:text-zinc-900 rounded-md"
          >
            <Menu className="w-5 h-5" />
          </button>
        )}

        {studioMode === 'simple' ? (
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="text-[15px] font-bold tracking-tight text-zinc-900 whitespace-nowrap">
              Director Studio
            </span>
            {projects.length > 0 && onSelectProject && (
              <select
                aria-label="切换项目"
                value={activeProject.id}
                onChange={(e) => onSelectProject(e.target.value)}
                className="rounded-md border border-zinc-200 bg-zinc-50 px-2.5 py-1 text-xs font-medium text-zinc-900 max-w-[180px] truncate"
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
              className="inline-flex items-center gap-1 h-7 px-2.5 rounded-md bg-zinc-900 text-white text-xs font-medium hover:bg-zinc-800 transition-colors whitespace-nowrap shrink-0"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>新建项目</span>
            </button>
          </div>
        ) : (
          <div className="min-w-0">
            <div className="flex items-center gap-2 min-w-0">
              <h1 className="text-[15px] font-semibold text-zinc-900 truncate">
                {meta.title}
              </h1>
              <span className="hidden md:inline text-zinc-300">/</span>
              <span className="hidden md:inline text-[12px] text-zinc-500 truncate">
                {activeProject.title} ·{' '}
                {activeCartridge
                  ? `${activeCartridge.manifest.name} v${activeProject.cartridgeVersion ?? activeCartridge.manifest.version}`
                  : '裸机（未插带）'}
                {activeEpisode ? ` · ${activeEpisode.id}` : ''}
              </span>
            </div>
            <p className="hidden sm:block text-[11px] text-zinc-500 truncate">
              {meta.subtitle}
            </p>
          </div>
        )}
      </div>

      <div className="flex items-center gap-2 shrink-0">
        {studioMode === 'pro' &&
          (activeView === 'projects' ? (
            <button
              type="button"
              onClick={onOpenNewProject}
              className="inline-flex items-center gap-1.5 h-8 px-3 rounded-md bg-zinc-900 text-white text-[12px] font-medium hover:bg-zinc-800 transition-colors"
            >
              <Plus className="w-3.5 h-3.5" />
              新建项目
            </button>
          ) : (
            <>
              {onRunQuickSkill && (
                <button
                  type="button"
                  onClick={onRunQuickSkill}
                  disabled={isSkillRunning}
                  className="hidden sm:inline-flex items-center gap-1.5 h-8 px-3 rounded-md border border-zinc-200 bg-white text-zinc-700 text-[12px] font-medium hover:bg-zinc-50 disabled:opacity-50 transition-colors"
                >
                  <Sparkles className="w-3.5 h-3.5 text-[#C2410C]" />
                  {isSkillRunning ? '专家分析中…' : '调用本环节专家'}
                </button>
              )}
              <button
                type="button"
                onClick={onRunQA}
                className="inline-flex items-center gap-1.5 h-8 px-2.5 rounded-md border border-zinc-200 bg-white text-zinc-700 text-[12px] font-medium hover:bg-zinc-50 transition-colors"
              >
                <ShieldCheck className="w-3.5 h-3.5 text-zinc-500" />
                <span className="hidden sm:inline">运行 QA</span>
              </button>
              {onExportFullProject && (
                <button
                  type="button"
                  onClick={onExportFullProject}
                  className="hidden xl:inline-flex items-center gap-1.5 h-8 px-2.5 rounded-md border border-zinc-200 bg-white text-zinc-700 text-[12px] font-medium hover:bg-zinc-50 transition-colors"
                  title="导出项目级全片总交付包（定版物 + 全部分集 + 记忆汇总）"
                >
                  <Download className="w-3.5 h-3.5 text-zinc-500" />
                  全片交片
                </button>
              )}
              <button
                type="button"
                onClick={onExportPack}
                className="inline-flex items-center gap-1.5 h-8 px-3 rounded-md bg-zinc-900 text-white text-[12px] font-medium hover:bg-zinc-800 transition-colors"
              >
                <Download className="w-3.5 h-3.5" />
                导出本集交付
              </button>
            </>
          ))}

        {onOpenCanvas && (
          <div className="hidden lg:inline-flex items-center gap-1 pl-1 border-l border-zinc-200">
            <button
              type="button"
              onClick={onOpenCanvas}
              disabled={canvasBusy}
              className={`inline-flex items-center gap-1.5 h-8 px-2.5 rounded-md border text-[12px] font-medium disabled:opacity-50 transition-colors ${
                canvasOpen
                  ? 'border-zinc-900 bg-zinc-900 text-white hover:bg-zinc-800'
                  : 'border-zinc-200 bg-white text-zinc-700 hover:bg-zinc-50'
              }`}
              title={canvasOpen ? '收起 YoYo 画布' : '展开 YoYo 画布'}
            >
              <LayoutGrid className={`w-3.5 h-3.5 ${canvasOpen ? 'text-amber-300' : 'text-[#C2410C]'}`} />
              {canvasOpen ? '收起画布' : canvasRunning ? '打开画布' : '启动画布'}
            </button>
          </div>
        )}

        {onToggleStudioMode && (
          <div
            role="group"
            aria-label="工作模式切换"
            className="relative inline-flex items-center rounded-full border border-zinc-200 bg-zinc-100 p-0.5 shadow-inner shrink-0"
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
                    active ? 'text-white' : 'text-zinc-600 hover:text-zinc-900'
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
                    <Sparkles className={`h-3 w-3 ${active ? 'text-[#FDBA74]' : 'text-zinc-500'}`} />
                  ) : (
                    <Clapperboard className={`h-3 w-3 ${active ? 'text-[#FDBA74]' : 'text-zinc-500'}`} />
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
