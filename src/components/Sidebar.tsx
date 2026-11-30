import React from 'react';
import {
  FolderKanban,
  ShieldCheck,
  Boxes,
  BookMarked,
  Clapperboard,
  Film,
  TerminalSquare,
  CheckCircle2,
  Package,
  BookOpen,
  Cpu,
  X,
} from 'lucide-react';
import type { Project, SkillCartridge, WorkspaceView } from '../types/studio';
import { evaluateGreenlightGate } from '../machine/greenlightGate';
import { resolveCartridgeSoul } from '../packages/baseSouls';

interface SidebarProps {
  activeView: WorkspaceView;
  onSelectView: (view: WorkspaceView) => void;
  activeProject: Project;
  activeCartridge: SkillCartridge | null;
  onSwitchEpisode: (episodeId: string) => void;
  openQACount: number;
  pendingMemoryCount: number;
  mobileOpen: boolean;
  onCloseMobile: () => void;
}

interface NavGroup {
  heading: string;
  items: {
    id: WorkspaceView;
    label: string;
    icon: React.FC<{ className?: string }>;
    count?: number;
    alert?: boolean;
  }[];
}

export function Sidebar({
  activeView,
  onSelectView,
  activeProject,
  activeCartridge,
  onSwitchEpisode,
  openQACount,
  pendingMemoryCount,
  mobileOpen,
  onCloseMobile,
}: SidebarProps) {
  const gate = evaluateGreenlightGate(activeProject);
  const soul = resolveCartridgeSoul(activeCartridge);
  const { enablePrepGate, enableMemoryLedger, enableMultiEpisode } = soul.workflowModules;

  const prepItems: NavGroup['items'] = [
    { id: 'projects', label: '项目工作台', icon: FolderKanban },
    {
      id: 'prep',
      label: enablePrepGate ? '筹备期与开机门' : '立项与定调',
      icon: ShieldCheck,
      alert: enablePrepGate && !gate.passed,
    },
    {
      id: 'assets',
      label: '资产库与定版',
      icon: Boxes,
      count: activeProject.assets.length,
    },
  ];
  if (enableMemoryLedger || pendingMemoryCount > 0) {
    prepItems.push({
      id: 'memory',
      label: '记忆与场记单',
      icon: BookMarked,
      count: pendingMemoryCount > 0 ? pendingMemoryCount : undefined,
      alert: pendingMemoryCount > 0,
    });
  }

  const navGroups: NavGroup[] = [
    {
      heading: '全局与筹备期',
      items: prepItems,
    },
    {
      heading: '拍摄期（按集循环）',
      items: [
        { id: 'episodes', label: '分集统筹与拆场', icon: Clapperboard },
        { id: 'storyboard', label: '导演分镜与审片', icon: Film },
        { id: 'prompts', label: '打板成词与交付', icon: TerminalSquare },
      ],
    },
    {
      heading: '治理与机器内核',
      items: [
        {
          id: 'qa',
          label: '治理与 QA 中心',
          icon: CheckCircle2,
          count: openQACount > 0 ? openQACount : undefined,
          alert: openQACount > 0,
        },
        { id: 'workshop', label: '收纳包与卡带工坊', icon: Package },
        { id: 'guide', label: '使用说明与指南', icon: BookOpen },
        { id: 'settings', label: '专家与机器设置', icon: Cpu },
      ],
    },
  ];

  const sidebarInner = (
    <div className="flex h-full flex-col bg-white border-r border-zinc-200">
      {/* Brand mark */}
      <div className="flex items-center justify-between px-4 h-14 border-b border-zinc-200 shrink-0">
        <div className="min-w-0">
          <div className="text-[13px] font-semibold tracking-tight text-zinc-900 truncate">
            AI Video Director Studio
          </div>
          <div className="text-[11px] font-mono text-zinc-500">
            机器骨架 v1.3 · 卡带架构
          </div>
        </div>
        <button
          type="button"
          onClick={onCloseMobile}
          aria-label="关闭侧边栏"
          className="lg:hidden p-1.5 text-zinc-500 hover:text-zinc-900 rounded-md"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Active Project + Cartridge + Episode Context */}
      <div className="px-4 py-3 border-b border-zinc-200 bg-zinc-50/60 space-y-2 shrink-0">
        <div>
          <div className="text-[10px] font-medium uppercase tracking-wider text-zinc-400">
            当前挂载项目与卡带
          </div>
          <div className="mt-0.5 text-[13px] font-semibold text-zinc-900 truncate">
            {activeProject.title}
          </div>
          <div className="mt-0.5 text-[11px] text-zinc-600 flex items-center justify-between gap-2">
            <span className="truncate">
              {activeCartridge
                ? `${activeCartridge.manifest.name} v${activeProject.cartridgeVersion ?? activeCartridge.manifest.version}`
                : '裸机模式（未插带）'}
            </span>
            <span className="font-mono text-zinc-500 shrink-0">{activeProject.aspectRatio}</span>
          </div>
        </div>

        {/* Episode Switcher (only when cartridge enables multi-episode or project already has >1 episode) */}
        {(enableMultiEpisode || activeProject.episodes.length > 1) && (
          <div className="pt-1 border-t border-zinc-200/80">
            <label
              htmlFor="sidebar-episode-select"
              className="block text-[10px] font-medium uppercase tracking-wider text-zinc-400 mb-1"
            >
              当前拍摄分集 ({activeProject.episodes.length})
            </label>
            <select
              id="sidebar-episode-select"
              value={activeProject.activeEpisodeId}
              onChange={(e) => onSwitchEpisode(e.target.value)}
              className="w-full h-8 px-2 text-[12px] bg-white border border-zinc-200 rounded-md text-zinc-800 focus:outline-none focus:border-zinc-400"
            >
              {activeProject.episodes.map((ep) => (
                <option key={ep.id} value={ep.id}>
                  {ep.id} · {ep.title} {ep.settled ? '（已杀青）' : ''}
                </option>
              ))}
            </select>
          </div>
        )}

        {/* Gate status single quiet text line */}
        <div className="text-[11px] flex items-center justify-between pt-0.5">
          <span className="text-zinc-500">{enablePrepGate ? '开机总门' : '拍摄模式'}</span>
          <span
            className={
              !enablePrepGate || gate.passed
                ? 'font-medium text-emerald-700'
                : 'font-medium text-amber-700'
            }
          >
            {!enablePrepGate
              ? '轻量直拍'
              : gate.passed
              ? '已放行'
              : `待补 ${gate.blockers.length} 项`}
          </span>
        </div>
      </div>

      {/* Navigation */}
      <nav className="flex-1 overflow-y-auto px-3 py-3 space-y-4">
        {navGroups.map((group) => (
          <div key={group.heading}>
            <div className="px-2 mb-1 text-[10px] font-medium uppercase tracking-wider text-zinc-400">
              {group.heading}
            </div>
            <div className="space-y-0.5">
              {group.items.map((item) => {
                const Icon = item.icon;
                const active = activeView === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      onSelectView(item.id);
                      onCloseMobile();
                    }}
                    className={`w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-md text-[13px] transition-colors ${
                      active
                        ? 'bg-zinc-900 text-white font-medium'
                        : 'text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900'
                    }`}
                  >
                    <span className="flex items-center gap-2.5 min-w-0">
                      <Icon
                        className={`w-4 h-4 shrink-0 ${
                          active ? 'text-white' : 'text-zinc-400'
                        }`}
                      />
                      <span className="truncate">{item.label}</span>
                    </span>
                    {item.count !== undefined ? (
                      <span
                        className={`text-[11px] font-mono tabular-nums ${
                          active
                            ? 'text-zinc-200'
                            : item.alert
                            ? 'text-[#C2410C] font-semibold'
                            : 'text-zinc-400'
                        }`}
                      >
                        {item.count}
                      </span>
                    ) : item.alert && !active ? (
                      <span className="text-[11px] font-medium text-[#C2410C]">待门</span>
                    ) : null}
                  </button>
                );
              })}
            </div>
          </div>
        ))}
      </nav>
    </div>
  );

  return (
    <>
      <aside className="hidden lg:block w-60 shrink-0 h-screen sticky top-0">
        {sidebarInner}
      </aside>

      {mobileOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-zinc-950/35"
            onClick={onCloseMobile}
            aria-hidden="true"
          />
          <div className="relative z-10 w-64 max-w-[82vw] h-full">{sidebarInner}</div>
        </div>
      )}
    </>
  );
}
