import { useState } from 'react';
import { Play, Download, Upload, RotateCcw, CheckCircle2 } from 'lucide-react';
import type { Project, SkillDefinition, SkillId } from '../types/studio';
import { VIDEO_PROVIDER_ADAPTERS } from '../providers/providerRegistry';

interface SettingsExtensionsProps {
  project: Project;
  skills: SkillDefinition[];
  onUpdateSkills: (skills: SkillDefinition[]) => void;
  onTestSkill: (skillId: SkillId) => void;
  onExportJSON: () => void;
  onExportMarkdown: () => void;
  onImportJSON: (raw: string) => void;
  onResetDemoData: () => void;
}

export function SettingsExtensions({
  project,
  skills,
  onUpdateSkills,
  onTestSkill,
  onExportJSON,
  onExportMarkdown,
  onImportJSON,
  onResetDemoData,
}: SettingsExtensionsProps) {
  const [activeTab, setActiveTab] = useState<'skills' | 'providers' | 'storage'>('skills');
  const [editingSkillId, setEditingSkillId] = useState<SkillId>('director');
  const [importError, setImportError] = useState('');

  const activeSkill = skills.find((s) => s.id === editingSkillId) ?? skills[0];

  const storageBytes = (() => {
    try {
      const raw = localStorage.getItem('ai_video_director_studio_v1') || '';
      return (new Blob([raw]).size / 1024).toFixed(1);
    } catch {
      return '0.0';
    }
  })();

  const handleToggleSkill = (id: SkillId) => {
    onUpdateSkills(
      skills.map((s) => (s.id === id ? { ...s, enabled: !s.enabled } : s))
    );
  };

  const handleUpdateSkillPrompt = (id: SkillId, systemPrompt: string) => {
    onUpdateSkills(
      skills.map((s) => (s.id === id ? { ...s, systemPrompt } : s))
    );
  };

  const handleFileImport = (file: File | undefined) => {
    if (!file) return;
    setImportError('');
    const reader = new FileReader();
    reader.onload = () => {
      const content = typeof reader.result === 'string' ? reader.result : '';
      if (!content) {
        setImportError('读取文件失败。');
        return;
      }
      onImportJSON(content);
    };
    reader.readAsText(file);
  };

  return (
    <div className="max-w-[1280px] mx-auto px-4 sm:px-6 lg:px-8 py-7 space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-[#111827]">设置与扩展中心</h1>
        <p className="text-sm text-[#64748B] mt-1">
          独立管理五大专业 Skill 模块、标准化视频生成 Provider Adapter 注册表、以及本地存储与资料包导入导出。
        </p>
      </div>

      {/* Tab Navigation */}
      <div className="flex items-center gap-1 p-1 bg-[#EEF1F5] rounded-lg w-fit">
        <button
          type="button"
          onClick={() => setActiveTab('skills')}
          className={`px-3.5 py-1.5 text-xs font-medium rounded-md whitespace-nowrap ${
            activeTab === 'skills' ? 'bg-white text-[#111827] shadow-xs' : 'text-[#475569]'
          }`}
        >
          五大专业 Skill 注册表
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('providers')}
          className={`px-3.5 py-1.5 text-xs font-medium rounded-md whitespace-nowrap ${
            activeTab === 'providers' ? 'bg-white text-[#111827] shadow-xs' : 'text-[#475569]'
          }`}
        >
          Provider Adapter 注册表与任务记录
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('storage')}
          className={`px-3.5 py-1.5 text-xs font-medium rounded-md whitespace-nowrap ${
            activeTab === 'storage' ? 'bg-white text-[#111827] shadow-xs' : 'text-[#475569]'
          }`}
        >
          导入导出与本地存储
        </button>
      </div>

      {activeTab === 'skills' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          <div className="lg:col-span-5 bg-white border border-[#E2E8F0] rounded-lg divide-y divide-[#ECEEF2] overflow-hidden">
            {skills.map((skill) => {
              const isSelected = skill.id === activeSkill.id;
              return (
                <div
                  key={skill.id}
                  className={`p-4 flex items-start justify-between gap-3 ${
                    isSelected ? 'bg-[#F1F4F8]' : 'hover:bg-[#FAFBFD]'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => setEditingSkillId(skill.id)}
                    className="text-left flex-1 min-w-0"
                  >
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-semibold text-[#111827]">{skill.name}</span>
                      <span className="font-mono text-[11px] text-[#64748B]">v{skill.version}</span>
                    </div>
                    <p className="text-xs text-[#64748B] mt-1">{skill.stageScope}</p>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleToggleSkill(skill.id)}
                    className={`px-2.5 py-1 rounded text-xs font-medium border whitespace-nowrap shrink-0 ${
                      skill.enabled
                        ? 'border-[#BBF7D0] bg-[#F0FDF4] text-[#15803D]'
                        : 'border-[#DCE1E8] bg-white text-[#64748B]'
                    }`}
                  >
                    {skill.enabled ? '已启用' : '已停用'}
                  </button>
                </div>
              );
            })}
          </div>

          <div className="lg:col-span-7 bg-white border border-[#E2E8F0] rounded-lg p-6 space-y-5">
            <div className="flex flex-wrap items-start justify-between gap-3 pb-4 border-b border-[#ECEEF2]">
              <div>
                <div className="font-mono text-xs text-[#64748B]">
                  {activeSkill.englishName} · v{activeSkill.version}
                </div>
                <h2 className="text-lg font-bold text-[#111827] mt-0.5">{activeSkill.name}</h2>
              </div>
              <button
                type="button"
                disabled={!activeSkill.enabled}
                onClick={() => onTestSkill(activeSkill.id)}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md bg-[#18181B] text-xs font-medium text-white hover:bg-[#27272A] disabled:opacity-40 whitespace-nowrap"
              >
                <Play className="h-3.5 w-3.5" />
                <span>独立运行测试</span>
              </button>
            </div>

            <p className="text-[13px] text-[#475569] leading-relaxed">{activeSkill.description}</p>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
              <div className="p-3.5 rounded-md bg-[#FAFBFD] border border-[#ECEEF2]">
                <div className="font-semibold text-[#334155] mb-1.5">输入数据契约（Input）</div>
                <div className="font-mono text-[#475569] space-y-1">
                  {activeSkill.inputContract.map((item) => (
                    <div key={item}>· {item}</div>
                  ))}
                </div>
              </div>
              <div className="p-3.5 rounded-md bg-[#FAFBFD] border border-[#ECEEF2]">
                <div className="font-semibold text-[#334155] mb-1.5">输出提案契约（Output）</div>
                <div className="font-mono text-[#475569] space-y-1">
                  {activeSkill.outputContract.map((item) => (
                    <div key={item}>· {item}</div>
                  ))}
                </div>
              </div>
            </div>

            <div>
              <label htmlFor="skill-system-prompt" className="block text-xs font-semibold text-[#334155] mb-1.5">
                独立 Skill 专业规则指令（可热修改、不硬编码进业务页面）
              </label>
              <textarea
                id="skill-system-prompt"
                rows={4}
                value={activeSkill.systemPrompt}
                onChange={(e) => handleUpdateSkillPrompt(activeSkill.id, e.target.value)}
                className="w-full rounded-md border border-[#DCE1E8] bg-[#FAFBFD] px-3 py-2 text-xs leading-relaxed text-[#111827] focus:border-[#18181B] focus:bg-white focus:outline-none"
              />
            </div>

            {/* Execution History */}
            <div className="pt-4 border-t border-[#ECEEF2]">
              <h3 className="text-xs font-semibold text-[#334155] mb-2">
                本项目 Skill 调用追溯记录（{project.skillHistory.length} 次）
              </h3>
              {project.skillHistory.length === 0 ? (
                <p className="text-xs text-[#64748B]">尚无调用记录。</p>
              ) : (
                <div className="divide-y divide-[#ECEEF2]">
                  {project.skillHistory.slice(0, 6).map((rec) => (
                    <div key={rec.id} className="py-2 text-xs flex items-start justify-between gap-3">
                      <div>
                        <span className="font-semibold text-[#111827]">{rec.skillName}</span>
                        <span className="text-[#64748B]"> · {rec.targetLabel}</span>
                        <p className="text-[#475569] mt-0.5">{rec.summary}</p>
                      </div>
                      <span className="text-[11px] text-[#16A34A] shrink-0">
                        {rec.applied ? '已确认应用' : '仅查阅'}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {activeTab === 'providers' && (
        <div className="space-y-6">
          <div className="bg-white border border-[#E2E8F0] rounded-lg overflow-hidden">
            <div className="px-5 py-3.5 border-b border-[#ECEEF2]">
              <h2 className="text-sm font-semibold text-[#111827]">
                视频生成 Provider Adapter 能力目录（第一阶段标准规范与 Mock 接口）
              </h2>
            </div>
            <div className="divide-y divide-[#ECEEF2]">
              {VIDEO_PROVIDER_ADAPTERS.map(({ config }) => (
                <div key={config.id} className="p-5 flex flex-col md:flex-row md:items-start justify-between gap-4">
                  <div className="space-y-1">
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-bold text-[#111827]">{config.name}</span>
                      <span className="font-mono text-xs text-[#64748B]">({config.id})</span>
                    </div>
                    <p className="text-xs text-[#475569] leading-relaxed">{config.promptFormatNote}</p>
                    <div className="text-xs text-[#64748B] font-mono tabular-nums pt-1">
                      支持画幅：{config.supportedAspectRatios.join(' / ')} · 单镜上限 {config.maxDurationSec}s · 负面提示词：
                      {config.supportsNegativePrompt ? '原生支持' : '内联转换'}
                    </div>
                  </div>
                  <div className="inline-flex items-center gap-1.5 text-xs font-medium text-[#16A34A] shrink-0">
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    <span>{config.status === 'standard' ? '标准基准规范' : 'Mock 适配器就绪'}</span>
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="bg-white border border-[#E2E8F0] rounded-lg overflow-hidden">
            <div className="px-5 py-3.5 border-b border-[#ECEEF2] flex items-center justify-between">
              <h3 className="text-sm font-semibold text-[#111827]">Mock 生成预检任务日志</h3>
              <span className="font-mono text-xs text-[#64748B] tabular-nums">
                {project.mockJobs.length} 条记录
              </span>
            </div>
            {project.mockJobs.length === 0 ? (
              <div className="p-8 text-center text-xs text-[#64748B]">
                暂无 Mock 任务。可在「Prompt 工作台」点击「提交 Mock Provider 预检任务」测试适配器契约。
              </div>
            ) : (
              <div className="divide-y divide-[#ECEEF2]">
                {project.mockJobs.map((job) => (
                  <div key={job.id} className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
                    <div>
                      <span className="font-mono font-semibold text-[#111827]">{job.id}</span>
                      <span className="text-[#64748B]">
                        {' '}
                        · {job.shotCode} (Prompt v{job.promptVersion}) → {job.providerName}
                      </span>
                    </div>
                    <span className="font-mono text-[#16A34A] shrink-0">VALIDATED_MOCK</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {activeTab === 'storage' && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          <div className="bg-white border border-[#E2E8F0] rounded-lg p-6 space-y-4">
            <h2 className="text-sm font-semibold text-[#111827]">制作资料包导出</h2>
            <p className="text-xs text-[#64748B] leading-relaxed">
              导出当前项目《{project.title}》的完整结构化 JSON 备份或人类可读的 Markdown 导演制作包（包含 Bible、资产、场次、分镜、Prompt 与 QA 摘要）。
            </p>
            <div className="flex flex-wrap gap-2.5 pt-1">
              <button
                type="button"
                onClick={onExportMarkdown}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md border border-[#DCE1E8] bg-white text-xs font-medium text-[#111827] hover:bg-[#F8FAFC]"
              >
                <Download className="h-3.5 w-3.5" />
                <span>导出 Markdown 制作包 (.md)</span>
              </button>
              <button
                type="button"
                onClick={onExportJSON}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md bg-[#18181B] text-xs font-medium text-white hover:bg-[#27272A]"
              >
                <Download className="h-3.5 w-3.5" />
                <span>导出项目数据备份 (.json)</span>
              </button>
            </div>
          </div>

          <div className="bg-white border border-[#E2E8F0] rounded-lg p-6 space-y-4">
            <h2 className="text-sm font-semibold text-[#111827]">导入项目与本地存储</h2>
            <p className="text-xs text-[#64748B] leading-relaxed">
              当前所有项目数据自动保存在浏览器本地存储中（已占用 <span className="font-mono text-[#111827]">{storageBytes} KB</span>），无云端账号依赖。
            </p>
            {importError && <p className="text-xs text-[#DC2626]">{importError}</p>}
            <div className="flex flex-wrap gap-2.5 pt-1">
              <label className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md border border-[#DCE1E8] bg-white text-xs font-medium text-[#111827] hover:bg-[#F8FAFC] cursor-pointer">
                <Upload className="h-3.5 w-3.5" />
                <span>导入项目 JSON</span>
                <input
                  type="file"
                  accept="application/json"
                  className="sr-only"
                  onChange={(e) => handleFileImport(e.target.files?.[0])}
                />
              </label>
              <button
                type="button"
                onClick={onResetDemoData}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md border border-[#FCA5A5] bg-white text-xs font-medium text-[#DC2626] hover:bg-[#FEF2F2]"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                <span>重置初始示例项目</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
