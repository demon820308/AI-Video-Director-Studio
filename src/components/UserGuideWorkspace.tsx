import React, { useMemo, useState } from 'react';
import {
  ArrowRight,
  BookMarked,
  BookOpen,
  Boxes,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clapperboard,
  Cpu,
  Download,
  Film,
  FolderKanban,
  HelpCircle,
  Layers,
  Lock,
  Package,
  Search,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  TerminalSquare,
} from 'lucide-react';
import { PIPELINE_STAGES } from '../machine/pipelineManifest';
import type { PipelineStageId, WorkspaceView } from '../types/studio';

interface UserGuideWorkspaceProps {
  onNavigate: (view: WorkspaceView) => void;
  onOpenNewProject: () => void;
}

type GuideSectionId =
  | 'overview'
  | 'pipeline'
  | 'prep'
  | 'assets_memory'
  | 'shooting'
  | 'pouch_workshop'
  | 'qa_export'
  | 'faq';

interface GuideSectionMeta {
  id: GuideSectionId;
  index: string;
  label: string;
  subtitle: string;
}

const GUIDE_SECTIONS: GuideSectionMeta[] = [
  {
    id: 'overview',
    index: '01',
    label: '核心理念与 5 分钟上手',
    subtitle: '机器与卡带分工、两条铁律与最短闭环路径',
  },
  {
    id: 'pipeline',
    index: '02',
    label: '两期 12 步生产管线',
    subtitle: '筹备期（01–07）与拍摄期（08–12）完整对照及裸机模式',
  },
  {
    id: 'prep',
    index: '03',
    label: '编剧定版、四维路由与开机门',
    subtitle: '编剧品味四门、四维路由优先级、表演基线与正式解冻协议',
  },
  {
    id: 'assets_memory',
    index: '04',
    label: '图定版门、视觉事实表与场记单',
    subtitle: '以图为事实源、状态变体表、空间基准继承与四类记忆账本',
  },
  {
    id: 'shooting',
    index: '05',
    label: '结构台账、表演节拍与确定性成词',
    subtitle: '忠于定版稿、±5% 时长对账、P2 表演先行、H3 注入与毛片审片',
  },
  {
    id: 'pouch_workshop',
    index: '06',
    label: '收纳包、卡带工坊与 AI 制带',
    subtitle: 'TS 卡带结构契约、元规格校验、6 步沙盒试装与缺口上报',
  },
  {
    id: 'qa_export',
    index: '07',
    label: '治理 QA、交付导出与安全基线',
    subtitle: '多道防线质检、洁净交片、JSON 迁移与本地鉴权/密钥保护',
  },
  {
    id: 'faq',
    index: '08',
    label: '高频实操问题（FAQ）',
    subtitle: '卡带版本钉死、红线编辑权限、越轴打回等常见疑问解答',
  },
];

const STAGE_VIEW_MAP: Record<PipelineStageId, { view: WorkspaceView; label: string }> = {
  cartridge_insert: { view: 'workshop', label: '收纳包与卡带工坊 / 新建项目' },
  project_setup: { view: 'projects', label: '项目工作台' },
  routing: { view: 'prep', label: '筹备期与开机门' },
  tone_direction: { view: 'prep', label: '筹备期与开机门' },
  visual_constitution: { view: 'prep', label: '筹备期与开机门' },
  asset_production: { view: 'assets', label: '资产库与定版' },
  greenlight_gate: { view: 'prep', label: '筹备期与开机门' },
  episode_intake_breakdown: { view: 'episodes', label: '分集统筹与拆场' },
  director_storyboard: { view: 'storyboard', label: '导演分镜与审片' },
  prompt_compile_adapt: { view: 'prompts', label: '打板成词与交付' },
  dailies_review: { view: 'storyboard', label: '导演分镜与审片' },
  episode_settle_deliver: { view: 'memory', label: '记忆与场记单 / 顶部交片' },
};

const CARTRIDGE_FIVE_PIECES = [
  {
    file: 'manifest（TS 对象字段）',
    name: '基础元数据与版本',
    role: '定义卡带 ID、名称、类型族、推荐画幅时长、来源（官方/自建）与语义化版本号（X.Y.Z）。官方带内置源码，用户带存本地收纳包。',
    rule: '项目插带时将钉死此精确版本号与完整快照，后续工坊升级绝不影响在产项目。',
  },
  {
    file: 'schema（含粒度判据）',
    name: '专属结构字段与粒度声明',
    role: '声明本类型独有的项目/分集/场/镜字段（如 coreImagery、openingHook3s、coreSellingPoint）及资产粒度判据（可独立变态/绑定才单独立项）。',
    rule: '可标记是否必填以及是否允许专家白名单写入；必填字段绑定到 QA 规则自动检查。',
  },
  {
    file: 'routing',
    name: '四维路由倾向表',
    role: '提供题材维、情绪维、形式维、约束维的候选标签及其对应的光线、拍法、景别节奏与否决约束。',
    rule: '四个维度均须至少声明 1 个有效选项，否则元规格校验将拦截发布。',
  },
  {
    file: 'budget',
    name: '预算与密度参数集',
    role: '定义校准最大时长、推荐场数区间、镜头密度、时长偏差阈值（±5% 对账基准）、负面约束上限与默认 CLIP 时长。',
    rule: '须满足严格单调关系（100% < 警告 < 高危）；AI 起草的数值默认标记「待校准」，需实测确认。',
  },
  {
    file: 'qaRules（含俗套黑名单）',
    name: '专属 QA 规则与黑名单',
    role: '向机器治理中心注册 Critical/Warning 检查条目、必填扩展字段检查及题材专属「俗套意象黑名单」。',
    rule: '编译与 QA 命中俗套黑名单会直接打回该镜，要求改用本片已建立的意象体系内部解决。',
  },
  {
    file: 'experts（redline + method）',
    name: '专家组与编剧口味双层隔离',
    role: '每名专家拆分「红线段（主题边界底线）」与「方法段（编剧口味与创作打法）」，并声明输入投影与写入白名单。',
    rule: '官方卡带红线处处只读；自建卡带作者仅可在卡带工坊修改红线；任何卡带进入项目运行期后红线一律强锁定。',
  },
  {
    file: 'soul（共魂底座 + 异魂覆盖）',
    name: '卡带灵魂与美学基因',
    role: '通过 extendsSoulIds 继承共魂底座（如物理实拍 / 商业工艺），再按题材覆盖流程开关（workflowModules）、AI 导演大脑（directorPrompts）、美学基因（aestheticDna）与成词配方（promptRecipe）。',
    rule: '直接接管编剧/拆场/拆镜 LLM 指令、侧边栏轻量裁剪以及 Seedance/H3 视频成词质感，不再千篇一律。',
  },
];

const FAQ_ITEMS: { id: string; q: string; a: string; targetView?: WorkspaceView; targetLabel?: string }[] = [
  {
    id: 'faq-bare',
    q: '什么时候应该选择「暂不插带 · 裸机立项」？裸机模式下哪些功能受限？',
    a: '当你还在梳理原始剧情梗概、或者打算先在卡带工坊定制一套新类型卡带时，可以选择裸机立项。裸机模式下你可以先建立项目、整理原始剧情、录入角色/场景/道具基础资产与记录记忆账本；但在从收纳包正式插入一套「已发布」卡带前，四维标签路由、定调三方案、专属 QA 规则与开机总门均不可放行。随时可在「筹备期与开机门」顶部点击「从收纳包正式插带」完成装带。',
    targetView: 'prep',
    targetLabel: '前往筹备期与开机门',
  },
  {
    id: 'faq-version-pin',
    q: '我在卡带工坊修改并发布了新版本（如 v1.0.1），正在制作的老项目会被改乱吗？',
    a: '不会。项目在插带立项或正式换带时，会自动把所选卡带的精确版本号与完整五件套快照「钉死」在项目内部。你在卡带工坊对同一卡带二次编辑并发布新版本（版本号自动递增）后，在产项目仍稳稳运行在原先钉死的旧版快照上；仅在「专家与机器设置」里会温和提示收纳包已有新版，如需升级须显式走筹备期立项级换带协议。',
    targetView: 'settings',
    targetLabel: '查看专家与机器设置',
  },
  {
    id: 'faq-delete-pouch',
    q: '为什么收纳包里的官方卡带或某些自建卡带无法删除？',
    a: '系统执行两条收纳包保护铁律：第一，官方预置卡带（剧情包、竖屏短剧包、广告包）永久只读，不可原地修改或删除，必须先点击「克隆为自建」派生后再改造；第二，用户自建卡带的某个版本只要正被至少 1 个项目引用（卡片上可见「引用 N 项目」），即触发引用保护禁止删除，避免破坏历史项目或造成在产项目失锚。',
    targetView: 'workshop',
    targetLabel: '打开收纳包与卡带工坊',
  },
  {
    id: 'faq-redline',
    q: '同样是专家「红线段」，为什么在卡带工坊能改、在项目设置里却被锁定？',
    a: '这是「作者期 vs 运行期」权限隔离机制：对于你自建的卡带，在卡带工坊里你是卡带作者，可以自由定义每名专家的红线段（经元规格校验与沙盒试装后发布生效）；而一旦卡带被插入具体项目进入生产运行期，所有专家红线一律由机器在加载时强覆盖锁定（即便本地缓存被意外篡改也会自动恢复并提示），运行期仅允许微调「方法段（method）」。',
    targetView: 'workshop',
    targetLabel: '前往卡带工坊',
  },
  {
    id: 'faq-writers-gate',
    q: '为什么视觉宪法定稿或开机总门提示「编剧定版门（品味四门）」未通过？',
    a: '筹备期已升格为编剧部定版工序：除了光比色温等视觉参数外，还须满足：① 一句话说清核心主题（≤120 字）；② 单一不打架的核心意象体系；③ 每位主要角色均有「无用细节」与四维「表演基线」；④ 至少一处「本可解释、决定不解释」的留白清单，且所有相对种子的增删须附主题理由。',
    targetView: 'prep',
    targetLabel: '前往编剧定版与开机门',
  },
  {
    id: 'faq-stale-prompt',
    q: '修改了资产或分镜动作后，为什么提示词显示「已过期」？手工写的负面约束会丢吗？',
    a: '打板成词编译器会对上游视觉宪法、关联资产属性、分镜动作、运镜与连续性事实计算确定性校验哈希（sourceHash）。一旦你修改了上游任意字段或解冻了资产，系统立即比对哈希并标红「提示词过期」，防止拿旧提示词去生成视频。点击「重编译过期镜头」即可刷新主提示词；你在镜头里单独填写的「手工追加负面约束」会永久保留并入，绝不会被重编译覆盖或静默丢弃。',
    targetView: 'prompts',
    targetLabel: '打开打板成词与交付',
  },
  {
    id: 'faq-dailies',
    q: '毛片回传审片打回 3 次后会发生什么？还没生成视频的镜头导出会怎样显示？',
    a: '当某个镜头从外部视频生成通道回传毛片（Take）并在「导演分镜与审片」执行审片时，系统会核查轴线侧是否越轴、视线方向、色彩与资产一致性。若发现跨轴反转等问题，会自动判定打回并给出具体原因；同一环节累计打回达到 3 次上限时，将明确提示「升级人工拍板」，不再无限打回死循环。对于尚未回传任何毛片的镜头，Markdown 交付文档中会显式标注「未审片（无回流毛片）」，绝不伪装成已通过。',
    targetView: 'storyboard',
    targetLabel: '打开导演分镜与审片',
  },
  {
    id: 'faq-mount-gap',
    q: '使用「AI 制带」时遇到「挂载点能力缺口」中止提示是什么意思？',
    a: 'AI 制带是严格遵循五件套协议的中立规格助手。如果你提出的需求超出了当前机器五件套能表达的边界（例如：交互式分支多结局播放器、实时 3D/WebGL 渲染引擎、多机位直播推流导播台、多轨 DAW 音频混音、片场 DMX 硬件控制或自研模型训练），AI 不会强行胡编配置，而是立即停止起草并生成一条「挂载点能力缺口报告」记录在收纳包左下方，留作未来机器骨架升级的真实需求依据。',
    targetView: 'workshop',
    targetLabel: '体验 AI 制带与缺口记录',
  },
  {
    id: 'faq-export-clean',
    q: '「导出本集交付」和「全片交片」有什么区别？导出的文档可以直接发给制作/生成团队吗？',
    a: '「导出本集交付」导出当前选中分集的完整生产文档（视觉宪法 + 资产表 + 本集场次分镜 + 逐字原样提示词 + 通道适配警告 + 毛片审片状态）；「全片交片」则面向多集或完整项目，一次性汇总筹备期定版总览、全部分集生产包以及跨集场记单长期记忆总账。两者均为面向下游执行的洁净 Markdown 文档，已过滤内部系统术语，可直接交付外部生成或团队协作。',
    targetView: 'prompts',
    targetLabel: '查看打板成词与交付',
  },
];

export function UserGuideWorkspace({
  onNavigate,
  onOpenNewProject,
}: UserGuideWorkspaceProps) {
  const [activeSection, setActiveSection] = useState<GuideSectionId>('overview');
  const [searchQuery, setSearchQuery] = useState('');
  const [openFaqIds, setOpenFaqIds] = useState<string[]>(['faq-bare', 'faq-version-pin']);

  const toggleFaq = (id: string) => {
    setOpenFaqIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const normalizedQuery = searchQuery.trim().toLowerCase();

  const matchingFaqs = useMemo(() => {
    if (!normalizedQuery) return FAQ_ITEMS;
    return FAQ_ITEMS.filter(
      (item) =>
        item.q.toLowerCase().includes(normalizedQuery) ||
        item.a.toLowerCase().includes(normalizedQuery)
    );
  }, [normalizedQuery]);

  const matchingSections = useMemo(() => {
    if (!normalizedQuery) return GUIDE_SECTIONS;
    return GUIDE_SECTIONS.filter(
      (sec) =>
        sec.label.toLowerCase().includes(normalizedQuery) ||
        sec.subtitle.toLowerCase().includes(normalizedQuery)
    );
  }, [normalizedQuery]);

  const currentMeta = GUIDE_SECTIONS.find((s) => s.id === activeSection) ?? GUIDE_SECTIONS[0];

  return (
    <div className="space-y-6">
      {/* Top Intro Banner */}
      <section className="bg-white border border-zinc-200 rounded-lg p-5">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="min-w-0">
            <div className="flex items-center gap-2 text-[11px] font-mono text-zinc-500">
              <BookOpen className="w-3.5 h-3.5 text-[#C2410C]" />
              <span>AI Video Director Studio · 完整操作手册（机器骨架 v1.3 · 卡带架构）</span>
            </div>
            <h2 className="mt-1 text-[17px] font-semibold tracking-tight text-zinc-900">
              从零上手到自建卡带：全流程导演工作站使用说明
            </h2>
            <p className="mt-1 text-[13px] text-zinc-600 max-w-3xl">
              本手册覆盖两期 12 步生产流程、收纳包与卡带工坊、裸机立项与版本钉死、四维路由裁决、场记单防漂移、确定性成词编译、毛片审片与全片洁净交片。点击任意章节即可查看细则并一键直达对应工作区。
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={onOpenNewProject}
              className="inline-flex items-center gap-1.5 h-9 px-3.5 rounded-md bg-zinc-900 text-white text-[12px] font-medium hover:bg-zinc-800 transition-colors"
            >
              <FolderKanban className="w-3.5 h-3.5" />
              立即新建项目体验
            </button>
            <button
              type="button"
              onClick={() => onNavigate('workshop')}
              className="inline-flex items-center gap-1.5 h-9 px-3.5 rounded-md border border-zinc-200 bg-white text-zinc-700 text-[12px] font-medium hover:bg-zinc-50 transition-colors"
            >
              <Package className="w-3.5 h-3.5 text-zinc-500" />
              前往收纳包与卡带工坊
            </button>
          </div>
        </div>
      </section>

      {/* Main Two-Column Documentation Layout */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left Sticky Chapter Directory */}
        <aside className="lg:col-span-3 lg:sticky lg:top-20 space-y-3">
          <div className="bg-white border border-zinc-200 rounded-lg p-3 space-y-3">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-zinc-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="检索章节或常见问题关键词…"
                className="w-full h-8 pl-8 pr-2.5 text-[12px] bg-zinc-50 border border-zinc-200 rounded-md text-zinc-800 focus:outline-none focus:bg-white focus:border-zinc-400"
              />
            </div>

            <div className="space-y-0.5">
              <div className="px-2 py-1 text-[10px] font-medium uppercase tracking-wider text-zinc-400">
                操作手册目录（8 章）
              </div>
              {GUIDE_SECTIONS.map((sec) => {
                const active = activeSection === sec.id;
                const matched =
                  !normalizedQuery || matchingSections.some((m) => m.id === sec.id);
                return (
                  <button
                    key={sec.id}
                    type="button"
                    onClick={() => setActiveSection(sec.id)}
                    className={`w-full text-left px-2.5 py-2 rounded-md transition-colors flex items-start gap-2 ${
                      active
                        ? 'bg-zinc-900 text-white'
                        : matched
                        ? 'text-zinc-700 hover:bg-zinc-100'
                        : 'text-zinc-400 hover:bg-zinc-50'
                    }`}
                  >
                    <span
                      className={`text-[11px] font-mono tabular-nums mt-0.5 shrink-0 ${
                        active ? 'text-zinc-300' : 'text-zinc-400'
                      }`}
                    >
                      {sec.index}
                    </span>
                    <span className="text-[12px] font-medium leading-snug">{sec.label}</span>
                  </button>
                );
              })}
            </div>

            {normalizedQuery && (
              <div className="pt-2 border-t border-zinc-100 px-1 text-[11px] text-zinc-500 flex items-center justify-between">
                <span>匹配到 {matchingFaqs.length} 条 FAQ</span>
                <button
                  type="button"
                  onClick={() => setActiveSection('faq')}
                  className="text-[#C2410C] font-medium hover:underline"
                >
                  查看 FAQ →
                </button>
              </div>
            )}
          </div>

          {/* Quick Jump Shortcuts Card */}
          <div className="bg-white border border-zinc-200 rounded-lg p-3.5 space-y-2">
            <div className="text-[11px] font-medium uppercase tracking-wider text-zinc-400">
              常用工作区直达
            </div>
            <div className="grid grid-cols-1 gap-1 text-[12px]">
              {[
                { view: 'prep' as WorkspaceView, label: '筹备期与开机门', icon: ShieldCheck },
                { view: 'assets' as WorkspaceView, label: '资产库与定版', icon: Boxes },
                { view: 'memory' as WorkspaceView, label: '记忆与场记单', icon: BookMarked },
                { view: 'storyboard' as WorkspaceView, label: '导演分镜与审片', icon: Film },
                { view: 'prompts' as WorkspaceView, label: '打板成词与交付', icon: TerminalSquare },
                { view: 'workshop' as WorkspaceView, label: '收纳包与卡带工坊', icon: Package },
              ].map((entry) => {
                const Icon = entry.icon;
                return (
                  <button
                    key={entry.view}
                    type="button"
                    onClick={() => onNavigate(entry.view)}
                    className="flex items-center justify-between px-2 py-1.5 rounded-md text-zinc-700 hover:bg-zinc-100 transition-colors"
                  >
                    <span className="flex items-center gap-2">
                      <Icon className="w-3.5 h-3.5 text-zinc-400" />
                      {entry.label}
                    </span>
                    <ArrowRight className="w-3 h-3 text-zinc-400" />
                  </button>
                );
              })}
            </div>
          </div>
        </aside>

        {/* Right Detailed Manual Content */}
        <div className="lg:col-span-9 space-y-6">
          {/* Active Chapter Header */}
          <div className="bg-white border border-zinc-200 rounded-lg p-6 space-y-5">
            <div className="pb-4 border-b border-zinc-100 flex flex-col sm:flex-row sm:items-end justify-between gap-2">
              <div>
                <div className="text-[11px] font-mono text-[#C2410C] font-semibold">
                  CHAPTER {currentMeta.index} / 08
                </div>
                <h3 className="mt-1 text-[18px] font-semibold text-zinc-900">
                  {currentMeta.label}
                </h3>
                <p className="mt-0.5 text-[13px] text-zinc-500">{currentMeta.subtitle}</p>
              </div>
              <div className="flex items-center gap-1.5 text-[12px]">
                {GUIDE_SECTIONS.findIndex((s) => s.id === activeSection) > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      const idx = GUIDE_SECTIONS.findIndex((s) => s.id === activeSection);
                      setActiveSection(GUIDE_SECTIONS[idx - 1].id);
                    }}
                    className="h-8 px-2.5 rounded-md border border-zinc-200 text-zinc-600 hover:bg-zinc-50"
                  >
                    上一章
                  </button>
                )}
                {GUIDE_SECTIONS.findIndex((s) => s.id === activeSection) <
                  GUIDE_SECTIONS.length - 1 && (
                  <button
                    type="button"
                    onClick={() => {
                      const idx = GUIDE_SECTIONS.findIndex((s) => s.id === activeSection);
                      setActiveSection(GUIDE_SECTIONS[idx + 1].id);
                    }}
                    className="h-8 px-2.5 rounded-md bg-zinc-900 text-white hover:bg-zinc-800"
                  >
                    下一章 →
                  </button>
                )}
              </div>
            </div>

            {/* CHAPTER 01: OVERVIEW */}
            {activeSection === 'overview' && (
              <div className="space-y-6 text-[13px] leading-relaxed text-zinc-700">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div className="border border-zinc-200 rounded-lg p-4 bg-zinc-50/50 space-y-2">
                    <div className="flex items-center gap-2 text-zinc-900 font-semibold">
                      <Cpu className="w-4 h-4 text-zinc-700" />
                      机器骨架（中立加工引擎）
                    </div>
                    <p className="text-[12px] text-zinc-600">
                      本工作站本质上是一台<strong>模型无关的 AI 视频生产机器</strong>。机器骨架只管四件事：两期流水线与检查点、记忆与连续性防漂移、确定性成词与通道适配、三道防线校验审查。它不绑定任何单一视频生成模型，也不硬编码任何题材套路。
                    </p>
                  </div>
                  <div className="border border-zinc-200 rounded-lg p-4 bg-zinc-50/50 space-y-2">
                    <div className="flex items-center gap-2 text-zinc-900 font-semibold">
                      <Package className="w-4 h-4 text-[#C2410C]" />
                      卡带（决定做什么类型的视频）
                    </div>
                    <p className="text-[12px] text-zinc-600">
                      类型的一切住在「卡带」里：专属结构字段、四维风格路由、场/镜预算曲线、专属 QA 规则和专家红线/方法。换一套卡带（如从「剧情包」换成「竖屏短剧包」「广告包」或你在工坊自建的新卡带），同一台机器就能按完全不同的专业方法产出交付物。
                    </p>
                  </div>
                </div>

                {/* Two Iron Rules */}
                <div className="border border-zinc-200 rounded-lg p-4 space-y-2.5">
                  <div className="text-[13px] font-semibold text-zinc-900">
                    开始前必读的两条工作铁律
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-[12px] text-zinc-600">
                    <div>
                      <div className="font-semibold text-zinc-900">1. 创作以主题为边界，结构只对定版稿负责</div>
                      <p className="mt-1">
                        筹备期（编剧部）允许围绕核心主题对用户种子做增删改写，但每处增删须登记指向主题的理由，且未给定人物履历不杜撰；进入拍摄期后，拆场与拆镜严格忠于「文学剧本定版稿」与「资产视觉事实表」，不得再临场加戏或编造表外状态。
                      </p>
                    </div>
                    <div>
                      <div className="font-semibold text-zinc-900">2. 机器不替你拍板，逐层质量门把关</div>
                      <p className="mt-1">
                        编剧品味四门、资产图定版门、开机总门、状态线台账与 ±5% 时长对账、表演节拍与俗套黑名单检查全部由机器硬核验；所有提案实行「展示 → 人工确认 → 落盘留痕」，绝不静默篡改已定版资产。
                      </p>
                    </div>
                  </div>
                </div>

                {/* 5-Minute Quickstart 4 Steps */}
                <div className="space-y-3">
                  <div className="text-[13px] font-semibold text-zinc-900">
                    5 分钟快速跑通一次完整闭环（4 步路径）
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    {[
                      {
                        step: 'STEP 01',
                        title: '选卡带立项（或裸机立项）',
                        desc: '在「项目工作台」点击新建项目：从收纳包选择已发布的官方/自建卡带并钉死版本号，或先以裸机立项填入一句话种子。',
                        actionLabel: '前往项目工作台',
                        view: 'projects' as WorkspaceView,
                      },
                      {
                        step: 'STEP 02',
                        title: '编剧定版、图定版门与开机总门',
                        desc: '跑通编剧定版三件套（文学剧本/视觉宪法/人物小传）并过品味四门 → 资产图定版回写视觉事实表与状态变体表 → 全绿通过开机总门。',
                        actionLabel: '前往筹备期与开机门',
                        view: 'prep' as WorkspaceView,
                      },
                      {
                        step: 'STEP 03',
                        title: '定版稿拆场、表演先行分镜与 H3 编译',
                        desc: '忠于定版稿拆场并锁定时长/反转/状态线台账 → 按表演节拍先行写分镜（禁纯形容词）→ 编译器确定性注入 H3 模板与离散 FOV。',
                        actionLabel: '前往导演分镜与审片',
                        view: 'storyboard' as WorkspaceView,
                      },
                      {
                        step: 'STEP 04',
                        title: '毛片回传审片、杀青记账与洁净交片',
                        desc: '将外部视频模型或 ComfyUI 生成的毛片登记回传审片（越轴自动打回）→ 杀青提取记忆提案人工入账 → 导出洁净 Markdown 交付包。',
                        actionLabel: '前往打板成词与交付',
                        view: 'prompts' as WorkspaceView,
                      },
                    ].map((card) => (
                      <div
                        key={card.step}
                        className="border border-zinc-200 rounded-lg p-4 flex flex-col justify-between gap-3"
                      >
                        <div>
                          <div className="text-[10px] font-mono font-semibold text-[#C2410C]">
                            {card.step}
                          </div>
                          <div className="mt-0.5 text-[13px] font-semibold text-zinc-900">
                            {card.title}
                          </div>
                          <p className="mt-1.5 text-[12px] text-zinc-600">{card.desc}</p>
                        </div>
                        <button
                          type="button"
                          onClick={() => onNavigate(card.view)}
                          className="self-start inline-flex items-center gap-1 text-[12px] font-medium text-zinc-900 hover:text-[#C2410C]"
                        >
                          {card.actionLabel}
                          <ArrowRight className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            )}

            {/* CHAPTER 02: 12-STAGE PIPELINE */}
            {activeSection === 'pipeline' && (
              <div className="space-y-5 text-[13px] text-zinc-700">
                <p className="text-zinc-600">
                  系统实行严格的<strong>两期制生产流水线</strong>：第一期「筹备期（01–07）」在项目级只运行一次，通过第 7 步「开机总门」后锁定为只读权威；第二期「拍摄期（08–12）」按分集循环推进，无论单集短片还是多集连载均遵循同一架构。
                </p>

                {/* Phase 1 Table */}
                <div className="space-y-2">
                  <div className="text-[12px] font-semibold text-zinc-900">
                    第一期 · 筹备期（项目级 · 步骤 01–07）
                  </div>
                  <div className="overflow-x-auto border border-zinc-200 rounded-lg">
                    <table className="w-full text-left border-collapse text-[12px]">
                      <thead>
                        <tr className="bg-zinc-50 border-b border-zinc-200 text-zinc-500">
                          <th className="py-2 px-3 font-medium w-14">步骤</th>
                          <th className="py-2 px-3 font-medium">阶段名称</th>
                          <th className="py-2 px-3 font-medium w-20">门禁类型</th>
                          <th className="py-2 px-3 font-medium">核心产出与验收重点</th>
                          <th className="py-2 px-3 font-medium w-36">操作入口</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-zinc-100">
                        {PIPELINE_STAGES.filter((s) => s.phase === 'prep').map((st) => {
                          const target = STAGE_VIEW_MAP[st.id];
                          return (
                            <tr key={st.id} className="hover:bg-zinc-50/70">
                              <td className="py-2.5 px-3 font-mono tabular-nums text-zinc-500">
                                {String(st.index).padStart(2, '0')}
                              </td>
                              <td className="py-2.5 px-3 font-medium text-zinc-900">{st.label}</td>
                              <td className="py-2.5 px-3">
                                <span
                                  className={
                                    st.requiresHumanGate
                                      ? 'font-medium text-[#C2410C]'
                                      : 'text-zinc-500'
                                  }
                                >
                                  {st.requiresHumanGate ? '人工门' : '自动'}
                                </span>
                              </td>
                              <td className="py-2.5 px-3 text-zinc-600">{st.successCriteria}</td>
                              <td className="py-2.5 px-3">
                                <button
                                  type="button"
                                  onClick={() => onNavigate(target.view)}
                                  className="text-zinc-900 hover:text-[#C2410C] font-medium inline-flex items-center gap-1"
                                >
                                  {target.label}
                                  <ArrowRight className="w-3 h-3" />
                                </button>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>

                {/* Phase 2 Table */}
                <div className="space-y-2">
                  <div className="text-[12px] font-semibold text-zinc-900">
                    第二期 · 拍摄期（按集循环 · 步骤 08–12）
                  </div>
                  <div className="overflow-x-auto border border-zinc-200 rounded-lg">
                    <table className="w-full text-left border-collapse text-[12px]">
                      <thead>
                        <tr className="bg-zinc-50 border-b border-zinc-200 text-zinc-500">
                          <th className="py-2 px-3 font-medium w-14">步骤</th>
                          <th className="py-2 px-3 font-medium">阶段名称</th>
                          <th className="py-2 px-3 font-medium w-20">门禁类型</th>
                          <th className="py-2 px-3 font-medium">核心产出与验收重点</th>
                          <th className="py-2 px-3 font-medium w-36">操作入口</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-zinc-100">
                        {PIPELINE_STAGES.filter((s) => s.phase === 'shooting').map((st) => {
                          const target = STAGE_VIEW_MAP[st.id];
                          return (
                            <tr key={st.id} className="hover:bg-zinc-50/70">
                              <td className="py-2.5 px-3 font-mono tabular-nums text-zinc-500">
                                {String(st.index).padStart(2, '0')}
                              </td>
                              <td className="py-2.5 px-3 font-medium text-zinc-900">{st.label}</td>
                              <td className="py-2.5 px-3">
                                <span
                                  className={
                                    st.requiresHumanGate
                                      ? 'font-medium text-[#C2410C]'
                                      : 'text-zinc-500'
                                  }
                                >
                                  {st.requiresHumanGate ? '人工门' : '自动'}
                                </span>
                              </td>
                              <td className="py-2.5 px-3 text-zinc-600">{st.successCriteria}</td>
                              <td className="py-2.5 px-3">
                                <button
                                  type="button"
                                  onClick={() => onNavigate(target.view)}
                                  className="text-zinc-900 hover:text-[#C2410C] font-medium inline-flex items-center gap-1"
                                >
                                  {target.label}
                                  <ArrowRight className="w-3 h-3" />
                                </button>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>

                {/* Bare Machine & Formal Swap Note */}
                <div className="border border-amber-200 bg-amber-50/60 rounded-lg p-4 text-[12px] text-amber-950 space-y-1.5">
                  <div className="font-semibold flex items-center gap-1.5">
                    <ShieldAlert className="w-4 h-4 text-amber-700" />
                    关于「裸机立项」与「项目中途换带」的严格纪律
                  </div>
                  <p>
                    新建项目时可选择「暂不插带 · 裸机立项」，先整理原始剧情和基础资产；但裸机状态无法过开机总门。在项目生命周期中，<strong>不存在随手一键热切换卡带的入口</strong>——所有插带与换带均须在「筹备期与开机门」走立项级正式协议：只能选择已发布卡带、必须填写明确理由、系统自动计算受影响范围、记入只增不删审计账本，并将既有下游分镜标为过期提醒重核。
                  </p>
                </div>
              </div>
            )}

            {/* CHAPTER 03: PREP & GREENLIGHT GATE */}
            {activeSection === 'prep' && (
              <div className="space-y-5 text-[13px] text-zinc-700">
                <div className="space-y-2.5">
                  <div className="font-semibold text-zinc-900">1. 四维标签路由冲突裁决铁律</div>
                  <p className="text-[12px] text-zinc-600">
                    当你同时勾选多种题材、情绪、画幅形式和全局约束时，机器按固定优先级合成《路由单》，彻底杜绝各维度指令打架：
                  </p>
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-[12px]">
                    {[
                      { rank: '规则 A', title: '光线听情绪维', desc: '光比、色温与明暗基调由「情绪维」主标签裁决。' },
                      { rank: '规则 B', title: '拍摄听形式维', desc: '画幅比例、焦段视角与机位运动由「形式维」裁决。' },
                      { rank: '规则 C', title: '景别节奏听题材维', desc: '单镜时长与切镜节奏阶梯由「题材维」裁决。' },
                      { rank: '最高优先级', title: '约束维一票否决', desc: '例如「禁赛博霓虹」「单镜单一运镜」，无条件覆盖其余维度冲突。' },
                    ].map((r) => (
                      <div key={r.title} className="border border-zinc-200 rounded-md p-3 bg-zinc-50/50">
                        <div className="text-[10px] font-mono text-[#C2410C] font-semibold">{r.rank}</div>
                        <div className="mt-0.5 font-semibold text-zinc-900">{r.title}</div>
                        <p className="mt-1 text-zinc-600">{r.desc}</p>
                      </div>
                    ))}
                  </div>
                </div>

                <div className="space-y-2">
                  <div className="font-semibold text-zinc-900">2. 编剧部定版三件套与品味四门（W1–W5 / P1）</div>
                  <ul className="list-disc pl-5 space-y-1.5 text-[12px] text-zinc-600">
                    <li>
                      <strong>编剧部定版三件套（W1/W2）</strong>：输入可以是完整剧本或一句话种子。「AI 筹备解析」按卡带编剧口味输出<strong>文学剧本定版稿</strong>、<strong>视觉宪法</strong>与<strong>人物小传</strong>；相对种子的增删改写须在 <code className="font-mono text-zinc-800">adaptationLog</code> 中登记指向主题的理由，未提及的角色履历（want/need/arc）不得杜撰。
                    </li>
                    <li>
                      <strong>品味四门（W3/W4/P1）</strong>：定稿前必须全部过绿——① 一句话主题（≤120 字）；② 单一不打架的核心意象体系；③ 每位主要人物具备一处「无用细节」与四维表演基线（节奏/声线质地/习惯动作/情绪外化方式）；④ 至少一处「本可解释、决定不解释」的留白清单。
                    </li>
                    <li>
                      <strong>定调三方案与视觉宪法</strong>：按卡带预算测算场/镜区间，并挂载项目级专属结构字段；锁定视觉宪法前自动触发编剧定版门校验。
                    </li>
                  </ul>
                </div>

                <div className="space-y-2">
                  <div className="font-semibold text-zinc-900">3. 开机总门与解冻协议</div>
                  <div className="border border-zinc-200 rounded-lg p-4 space-y-2 text-[12px] text-zinc-600">
                    <div>
                      开机总门统一核验以下硬门（裸机立项不可过门）：
                    </div>
                    <ol className="list-decimal pl-5 space-y-1 text-zinc-800 font-medium">
                      <li>编剧品味定版门全绿（定版稿、一句话主题、单一意象、留白清单、人物无用细节与表演基线、增删理由）</li>
                      <li>视觉宪法已定稿锁定（光比、色温、色彩脚本齐全）</li>
                      <li>主要人物 / 主体资产均已过图定版门并回写视觉事实表</li>
                      <li>核心复现场景资产全部定版且一次定版平面空间基准</li>
                      <li>四维路由已确认且定调基准方案已人工锁定</li>
                    </ol>
                    <p className="pt-2 border-t border-zinc-100 text-zinc-600">
                      <strong>中途修改已定版项怎么办？</strong> 点击对应卡片右上角「申请解冻」→ 查看系统自动列出的受影响范围 → 填写必须的解冻理由 → 解冻记录写入只增不删审计账本，且受影响的下游分镜自动标为过期提醒重审。
                    </p>
                  </div>
                </div>

                <div>
                  <button
                    type="button"
                    onClick={() => onNavigate('prep')}
                    className="inline-flex items-center gap-1.5 h-8 px-3 rounded-md bg-zinc-900 text-white text-[12px] font-medium hover:bg-zinc-800"
                  >
                    前往筹备期与开机门操作
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            )}

            {/* CHAPTER 04: ASSETS & MEMORY */}
            {activeSection === 'assets_memory' && (
              <div className="space-y-5 text-[13px] text-zinc-700">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div className="border border-zinc-200 rounded-lg p-4 space-y-2">
                    <div className="flex items-center gap-2 font-semibold text-zinc-900">
                      <Boxes className="w-4 h-4 text-zinc-700" />
                      图定版门、视觉事实表与状态变体表（A1–A6）
                    </div>
                    <ul className="list-disc pl-4 space-y-1.5 text-[12px] text-zinc-600">
                      <li><strong>图定版门（A1）</strong>：参考图生成后须与文字规格逐项对账（外貌/服装/空间光源/道具磨损），不符即拦截；定版后以图与视觉事实表为事实源。</li>
                      <li><strong>视觉事实表与多模态直喂（A2/A3）</strong>：定版图回写结构化实测事实表供纯文本模型读取；若配置视觉模型可在拆镜直喂原图作 grounding。</li>
                      <li><strong>状态变体与空间基准（A4/A5/A6）</strong>：关键资产预登记合法状态集（如转动/静置）；场景左右参照与轴线基准一次定版供拆场继承；按粒度判据区分独立资产与子部件。</li>
                    </ul>
                    <button
                      type="button"
                      onClick={() => onNavigate('assets')}
                      className="inline-flex items-center gap-1 text-[12px] font-medium text-zinc-900 hover:text-[#C2410C] pt-1"
                    >
                      前往资产库与定版 <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  <div className="border border-zinc-200 rounded-lg p-4 space-y-2">
                    <div className="flex items-center gap-2 font-semibold text-zinc-900">
                      <BookMarked className="w-4 h-4 text-[#C2410C]" />
                      项目长期记忆与《场记单》
                    </div>
                    <ul className="list-disc pl-4 space-y-1.5 text-[12px] text-zinc-600">
                      <li>分四类账本管理跨集连续性：<strong>身份</strong>（固定外貌服饰）、<strong>空间</strong>（轴线方位）、<strong>状态</strong>（伤痕/雨湿/损坏变化）、<strong>决策</strong>（全片视觉禁令）。</li>
                      <li><strong>无出处不入账</strong>：任何记忆提案必须标注来源（如 EP-01 / SC-02），无出处将被系统硬拦截。</li>
                      <li><strong>冲突对比拦截</strong>：若新提案与既有锁定事实冲突，系统自动并排展示新旧事实及出处，交由人工裁决是否覆盖或否决。</li>
                      <li><strong>《场记单》裁剪注入</strong>：进入拍摄期分集后，系统自动只抽取本集出场人物相关的有上限（≤16 条）连续性事实，防止信息爆炸。</li>
                    </ul>
                    <button
                      type="button"
                      onClick={() => onNavigate('memory')}
                      className="inline-flex items-center gap-1 text-[12px] font-medium text-zinc-900 hover:text-[#C2410C] pt-1"
                    >
                      前往记忆与场记单 <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* CHAPTER 05: SHOOTING, STORYBOARD, PROMPT & DAILIES */}
            {activeSection === 'shooting' && (
              <div className="space-y-5 text-[13px] text-zinc-700">
                <div className="space-y-3">
                  <div className="border border-zinc-200 rounded-lg p-4 space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-zinc-900 flex items-center gap-2">
                        <Clapperboard className="w-4 h-4 text-zinc-600" />
                        步骤 08 · 分集统筹与拆场
                      </span>
                      <button
                        type="button"
                        onClick={() => onNavigate('episodes')}
                        className="text-[12px] font-medium text-zinc-900 hover:text-[#C2410C]"
                      >
                        打开界面 →
                      </button>
                    </div>
                    <p className="text-[12px] text-zinc-600">
                      拆场严格以<strong>编剧定版稿（literaryScript）</strong>为忠实对象（S1），不得新增定版稿外实体；同步建立<strong>状态线台账</strong>（S2）与<strong>不闭环设计留白配额</strong>（S4），由结构层锁定时长配比与反转落点（S3，下游总时长偏差超 ±5% 打回），并执行<strong>解说否决</strong>剔除已被声画实证的对白复述（S5）。
                    </p>
                  </div>

                  <div className="border border-zinc-200 rounded-lg p-4 space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-zinc-900 flex items-center gap-2">
                        <Film className="w-4 h-4 text-zinc-600" />
                        步骤 09 & 11 · 表演节拍先行（P2）、批量拆镜、180° 轴线与审片
                      </span>
                      <button
                        type="button"
                        onClick={() => onNavigate('storyboard')}
                        className="text-[12px] font-medium text-zinc-900 hover:text-[#C2410C]"
                      >
                        打开界面 →
                      </button>
                    </div>
                    <ul className="list-disc pl-5 space-y-1 text-[12px] text-zinc-600">
                      <li><strong>表演节拍先行（P2）</strong>：每镜先定结构化表演节拍（动作链 + 眼任务 + 呼吸）再推导景别与运镜；禁止纯形容词充当表演字段，逐镜引用状态线台账且支持断点续跑（场数不再限制 12 场）。</li>
                      <li><strong>结构化分镜契约 + 180° 轴线机位图</strong>：配置离散 FOV 档位、单镜单运镜、轴线侧（A/B 侧）、视线方向、入/出点与俯视调度坐标，防止无动机跨轴或连续相似景别。</li>
                      <li><strong>毛片回传审片环</strong>：支持对接画布 / ComfyUI 或外部生成回流样片；核对轴线、视线、影调与资产一致性，累计打回 ≥ 3 次触发人工升级决策。</li>
                    </ul>
                  </div>

                  <div className="border border-zinc-200 rounded-lg p-4 space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-zinc-900 flex items-center gap-2">
                        <TerminalSquare className="w-4 h-4 text-[#C2410C]" />
                        步骤 10 & 12 · 确定性工艺编译（D1–D4 / P3）、CLIP 时间轴与粗剪合成
                      </span>
                      <button
                        type="button"
                        onClick={() => onNavigate('prompts')}
                        className="text-[12px] font-medium text-zinc-900 hover:text-[#C2410C]"
                      >
                        打开界面 →
                      </button>
                    </div>
                    <ul className="list-disc pl-5 space-y-1 text-[12px] text-zinc-600">
                      <li><strong>确定性注入与表演落词（D1/P3）</strong>：H3 的 <code className="font-mono">subject_definitions</code> 模板与 <code className="font-mono">[Shot N]</code> 镜号由编译器按锁定规则注入；校验抽象情绪已展开为肌肉/呼吸/视线三件套。</li>
                      <li><strong>全局锁定表与俗套黑名单（D2/D3/D4）</strong>：全片音乐策略、光位基线、色温配额只许引用锁定表；命中卡带「俗套意象黑名单」或离散 FOV/运镜违规即拦截；保留 <code className="font-mono">sourceHash</code> 过期检测与手工负面约束。</li>
                      <li><strong>CLIP 时间轴与视频生成</strong>：支持多镜合并 CLIP 时间轴提示词与纯英文 H3 批翻译；桌面端可直连画布 / ComfyUI 生图生视频并合成全片粗剪。</li>
                    </ul>
                  </div>
                </div>
              </div>
            )}

            {/* CHAPTER 06: POUCH, WORKSHOP & AI CARTRIDGE */}
            {activeSection === 'pouch_workshop' && (
              <div className="space-y-5 text-[13px] text-zinc-700">
                <div className="border border-zinc-200 rounded-lg p-4 bg-zinc-50/60 space-y-2 text-[12px] text-zinc-600">
                  <div className="font-semibold text-zinc-900 flex items-center gap-1.5">
                    <Package className="w-4 h-4 text-[#C2410C]" />
                    收纳包（Cartridge Pouch）四大规则
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                    <div>
                      <strong className="text-zinc-900">1. 独立于项目层存放</strong>：跨所有项目共享，删除项目不会丢失卡带，自建卡带持久化保存在本地收纳包。
                    </div>
                    <div>
                      <strong className="text-zinc-900">2. 官方预置只读保护</strong>：3 套官方卡带（剧情包、竖屏短剧包、广告包）只读，点击「克隆为自建」后即可任意改造。
                    </div>
                    <div>
                      <strong className="text-zinc-900">3. 引用保护禁删</strong>：列表中实时显示「引用 N 项目」；正被在产项目引用的自建卡带版本严禁删除。
                    </div>
                    <div>
                      <strong className="text-zinc-900">4. 版本号精确钉死</strong>：再次发布已发布卡带时自动递增版本号（如 v1.0.0 → v1.0.1），老项目稳跑旧快照不受打扰。
                    </div>
                  </div>
                </div>

                {/* Five Pieces Table */}
                <div className="space-y-2">
                  <div className="font-semibold text-zinc-900">卡带五件套数据契约一览</div>
                  <div className="overflow-x-auto border border-zinc-200 rounded-lg">
                    <table className="w-full text-left border-collapse text-[12px]">
                      <thead>
                        <tr className="bg-zinc-50 border-b border-zinc-200 text-zinc-500">
                          <th className="py-2 px-3 font-medium w-40">配置件</th>
                          <th className="py-2 px-3 font-medium">承担职责</th>
                          <th className="py-2 px-3 font-medium">校验与治理规则</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-zinc-100">
                        {CARTRIDGE_FIVE_PIECES.map((piece) => (
                          <tr key={piece.file}>
                            <td className="py-2.5 px-3 align-top">
                              <div className="font-mono text-[11px] text-zinc-900 font-semibold">
                                {piece.file}
                              </div>
                              <div className="text-[11px] text-zinc-500">{piece.name}</div>
                            </td>
                            <td className="py-2.5 px-3 text-zinc-600 align-top">{piece.role}</td>
                            <td className="py-2.5 px-3 text-zinc-600 align-top">{piece.rule}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>

                {/* Workshop Publish Flow & AI Assistant */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-[12px]">
                  <div className="border border-zinc-200 rounded-lg p-4 space-y-2">
                    <div className="font-semibold text-zinc-900 flex items-center gap-1.5">
                      <Lock className="w-3.5 h-3.5 text-zinc-600" />
                      发布前双关卡：元规格校验 + 6 步沙盒试装
                    </div>
                    <p className="text-zinc-600">
                      自建卡带创建后处于「草稿未发布」状态，不可被正式项目选用。点击右上角「校验试装并发布定版」时，系统自动串联执行：
                    </p>
                    <ol className="list-decimal pl-4 space-y-1 text-zinc-600">
                      <li><strong>元规格校验</strong>：检查 SemVer 版本号、字段键名、四维路由完整性、预算单调性、QA 规则引用以及专家是否越权触碰受保护结构字段。</li>
                      <li><strong>自动化沙盒试装（6 步）</strong>：自动在内存中挂载微缩项目跑完路由合成、定调预算、开机门与场记单、二次编译哈希一致性、运行期红线防篡改与毛片越轴打回测试。</li>
                      <li>两关全部绿灯通过后，正式入库收纳包并可供「新建项目」或「筹备期换带」选用。</li>
                    </ol>
                  </div>

                  <div className="border border-zinc-200 rounded-lg p-4 space-y-2">
                    <div className="font-semibold text-zinc-900 flex items-center gap-1.5">
                      <Sparkles className="w-3.5 h-3.5 text-[#C2410C]" />
                      提案制 AI 制带（5 种模式 + 缺口上报）
                    </div>
                    <p className="text-zinc-600">
                      卡带工坊底部提供中立规格助手，支持 5 种模式：<strong>从零起草</strong>（先反问规格问题再出提案）、<strong>派生改造</strong>、<strong>单件精修</strong>、<strong>报错翻译</strong>与<strong>试装诊断</strong>。
                    </p>
                    <ul className="list-disc pl-4 space-y-1 text-zinc-600">
                      <li>所有修改均以可勾选清单交付，仅应用你勾选的条目。</li>
                      <li>AI 生成的预算参数一律自动打上「待校准」标签，提醒结合实测调整后点选「标记已实测校准」。</li>
                      <li>若需求超出五件套挂载点（如互动分支播放器、实时 3D、直播导播台等），AI 立刻停止起草并登记进左侧「挂载点能力缺口记录」。</li>
                    </ul>
                  </div>
                </div>

                <div>
                  <button
                    type="button"
                    onClick={() => onNavigate('workshop')}
                    className="inline-flex items-center gap-1.5 h-8 px-3 rounded-md bg-zinc-900 text-white text-[12px] font-medium hover:bg-zinc-800"
                  >
                    打开收纳包与卡带工坊
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            )}

            {/* CHAPTER 07: QA & EXPORT */}
            {activeSection === 'qa_export' && (
              <div className="space-y-5 text-[13px] text-zinc-700">
                <div className="border border-zinc-200 rounded-lg p-4 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-zinc-900 flex items-center gap-1.5">
                      <CheckCircle2 className="w-4 h-4 text-zinc-700" />
                      治理与 QA 中心（三道防线校验）
                    </span>
                    <button
                      type="button"
                      onClick={() => onNavigate('qa')}
                      className="text-[12px] font-medium text-zinc-900 hover:text-[#C2410C]"
                    >
                      前往 QA 中心 →
                    </button>
                  </div>
                  <p className="text-[12px] text-zinc-600">
                    随时可点击顶部「运行 QA」刷新确定性多道防线检查：1）编剧品味四门与阶段工件校验；2）视觉事实表出处与状态线台账合规校验；3）总时长 ±5% 对账、表演节拍（禁纯形容词）与俗套意象黑名单检查；4）卡带专属 QA 规则与记忆账本审计。Web 端 LLM 路由默认受本地鉴权保护，桌面端 API Key 经系统 DPAPI / 主密钥加密落盘。
                  </p>
                </div>

                <div className="space-y-2">
                  <div className="font-semibold text-zinc-900 flex items-center gap-1.5">
                    <Download className="w-4 h-4 text-[#C2410C]" />
                    三种导出与数据备份方式对比
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-[12px]">
                    <div className="border border-zinc-200 rounded-lg p-3.5 space-y-1.5">
                      <div className="font-semibold text-zinc-900">1. 导出本集交付（Markdown）</div>
                      <p className="text-zinc-600">
                        位于顶部工具栏最右侧。输出当前选中分集的视觉宪法、资产表、分镜表、逐字原样提示词、通道降级警告与审片状态（无毛片标「未审片」），不含内部工程术语。
                      </p>
                    </div>
                    <div className="border border-zinc-200 rounded-lg p-3.5 space-y-1.5">
                      <div className="font-semibold text-zinc-900">2. 全片交片（Markdown）</div>
                      <p className="text-zinc-600">
                        位于顶部工具栏「全片交片」。面向项目完结归档，一次性汇总筹备期定版总览、所有分集生产包以及跨集场记单长期记忆总账与否决记录。
                      </p>
                    </div>
                    <div className="border border-zinc-200 rounded-lg p-3.5 space-y-1.5">
                      <div className="font-semibold text-zinc-900">3. 项目 JSON 导入 / 导出</div>
                      <p className="text-zinc-600">
                        位于「专家与机器设置」。导出完整项目 JSON（含钉死卡带快照与全部历史版本）用于离线备份或跨电脑迁移，同时兼容旧版 v1.0 JSON 自动升级导入。
                      </p>
                    </div>
                  </div>
                </div>

                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => onNavigate('qa')}
                    className="inline-flex items-center gap-1.5 h-8 px-3 rounded-md border border-zinc-200 bg-white text-zinc-700 text-[12px] font-medium hover:bg-zinc-50"
                  >
                    前往治理与 QA 中心
                  </button>
                  <button
                    type="button"
                    onClick={() => onNavigate('settings')}
                    className="inline-flex items-center gap-1.5 h-8 px-3 rounded-md border border-zinc-200 bg-white text-zinc-700 text-[12px] font-medium hover:bg-zinc-50"
                  >
                    前往专家与机器设置（JSON 导入/导出）
                  </button>
                </div>
              </div>
            )}

            {/* CHAPTER 08: FAQ */}
            {activeSection === 'faq' && (
              <div className="space-y-3">
                <div className="flex items-center justify-between text-[12px] text-zinc-500">
                  <span className="inline-flex items-center gap-1.5">
                    <HelpCircle className="w-3.5 h-3.5 text-zinc-400" />
                    共 {matchingFaqs.length} 条常见问题
                  </span>
                  <div className="flex items-center gap-3">
                    <button
                      type="button"
                      onClick={() => setOpenFaqIds(matchingFaqs.map((f) => f.id))}
                      className="text-zinc-700 hover:text-zinc-900"
                    >
                      全部展开
                    </button>
                    <button
                      type="button"
                      onClick={() => setOpenFaqIds([])}
                      className="text-zinc-500 hover:text-zinc-900"
                    >
                      全部收起
                    </button>
                  </div>
                </div>

                {matchingFaqs.length === 0 ? (
                  <div className="border border-zinc-200 rounded-lg p-6 text-center text-[13px] text-zinc-500">
                    未找到包含「{searchQuery}」的常见问题，可清空左侧搜索框查看全部条目。
                  </div>
                ) : (
                  <div className="divide-y divide-zinc-200 border border-zinc-200 rounded-lg overflow-hidden">
                    {matchingFaqs.map((item) => {
                      const isOpen = openFaqIds.includes(item.id);
                      return (
                        <div key={item.id} className="bg-white">
                          <button
                            type="button"
                            onClick={() => toggleFaq(item.id)}
                            className="w-full px-4 py-3.5 text-left flex items-center justify-between gap-3 hover:bg-zinc-50 transition-colors"
                          >
                            <span className="text-[13px] font-medium text-zinc-900">{item.q}</span>
                            {isOpen ? (
                              <ChevronDown className="w-4 h-4 text-zinc-400 shrink-0" />
                            ) : (
                              <ChevronRight className="w-4 h-4 text-zinc-400 shrink-0" />
                            )}
                          </button>
                          {isOpen && (
                            <div className="px-4 pb-4 pt-0.5 text-[12px] leading-relaxed text-zinc-600 space-y-2.5 bg-zinc-50/40">
                              <p>{item.a}</p>
                              {item.targetView && item.targetLabel && (
                                <button
                                  type="button"
                                  onClick={() => onNavigate(item.targetView!)}
                                  className="inline-flex items-center gap-1 text-[12px] font-medium text-[#C2410C] hover:underline"
                                >
                                  {item.targetLabel}
                                  <ArrowRight className="w-3.5 h-3.5" />
                                </button>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Bottom Summary Strip */}
          <div className="bg-white border border-zinc-200 rounded-lg px-5 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-[12px] text-zinc-600">
            <div className="flex items-center gap-2">
              <Layers className="w-4 h-4 text-zinc-400 shrink-0" />
              <span>
                所有项目数据与用户自建卡带均自动持久化在浏览器本地，支持随时通过检查点续跑或导出 JSON 离线留档。
              </span>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('workshop')}
              className="shrink-0 font-medium text-zinc-900 hover:text-[#C2410C] inline-flex items-center gap-1"
            >
              返回收纳包与卡带工坊
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
