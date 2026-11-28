import { useEffect, useMemo, useState } from 'react';
import {
  type Project,
  type QAIssue,
  type Shot,
  type SkillDefinition,
  type SkillId,
  type SkillProposal,
  type WorkspaceView,
} from './types/studio';
import { createSeedProjects } from './data/seedProjects';
import { DEFAULT_SKILLS, generateLocalSkillProposal, getSkillById } from './skills/skillRegistry';
import { applyConfirmedQAFix, runProductionQA } from './engine/qaEngine';
import {
  exportProjectToJSON,
  exportProjectToMarkdown,
  parseImportedProjectJSON,
} from './engine/exportEngine';
import { Sidebar } from './components/Sidebar';
import { TopBar } from './components/TopBar';
import { ProjectsWorkspace } from './components/ProjectsWorkspace';
import { ProjectOverview } from './components/ProjectOverview';
import { AssetCenter } from './components/AssetCenter';
import { StoryScenesWorkspace } from './components/StoryScenesWorkspace';
import { StoryboardShotsWorkspace } from './components/StoryboardShotsWorkspace';
import { PromptWorkspace } from './components/PromptWorkspace';
import { QACenter } from './components/QACenter';
import { SettingsExtensions } from './components/SettingsExtensions';
import { SkillProposalModal } from './components/SkillProposalModal';
import { NewProjectModal } from './components/NewProjectModal';

const STORAGE_KEY = 'ai_video_director_studio_v1';
const SKILLS_STORAGE_KEY = 'ai_video_director_skills_v1';

function loadInitialProjects(): Project[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) {
        return parsed;
      }
    }
  } catch {
    // fallback to seed
  }
  return createSeedProjects();
}

function loadInitialSkills(): SkillDefinition[] {
  try {
    const raw = localStorage.getItem(SKILLS_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length === DEFAULT_SKILLS.length) {
        return parsed;
      }
    }
  } catch {
    // fallback to defaults
  }
  return DEFAULT_SKILLS;
}

function triggerFileDownload(filename: string, content: string, mimeType: string) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

export default function App() {
  const [projects, setProjects] = useState<Project[]>(loadInitialProjects);
  const [skills, setSkills] = useState<SkillDefinition[]>(loadInitialSkills);
  const [activeProjectId, setActiveProjectId] = useState<string>(() => projects[0]?.id ?? '');
  const [activeView, setActiveView] = useState<WorkspaceView>('projects');
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [newProjectOpen, setNewProjectOpen] = useState(false);

  // Cross-view deep-link state
  const [storyboardSceneFilter, setStoryboardSceneFilter] = useState<string>('all');
  const [focusedShotId, setFocusedShotId] = useState<string | undefined>(undefined);

  // Skill & AI state
  const [aiConfigured, setAiConfigured] = useState(false);
  const [skillBusyId, setSkillBusyId] = useState<SkillId | null>(null);
  const [qaAiBusy, setQaAiBusy] = useState(false);
  const [activeProposal, setActiveProposal] = useState<SkillProposal | null>(null);
  const [proposalShotId, setProposalShotId] = useState<string | undefined>(undefined);
  const [bannerMessage, setBannerMessage] = useState<{
    kind: 'info' | 'error';
    text: string;
  } | null>(null);

  const activeProject = useMemo(
    () => projects.find((p) => p.id === activeProjectId) ?? projects[0],
    [projects, activeProjectId]
  );

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(projects));
    } catch {
      // ignore storage quota edge cases
    }
  }, [projects]);

  useEffect(() => {
    try {
      localStorage.setItem(SKILLS_STORAGE_KEY, JSON.stringify(skills));
    } catch {
      // ignore
    }
  }, [skills]);

  useEffect(() => {
    fetch('/api/health')
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data && typeof data.aiConfigured === 'boolean') {
          setAiConfigured(data.aiConfigured);
        }
      })
      .catch(() => {
        setAiConfigured(false);
      });
  }, []);

  const notify = (text: string, kind: 'info' | 'error' = 'info') => {
    setBannerMessage({ kind, text });
  };

  const updateActiveProject = (
    updater: (prev: Project) => Project,
    logSummary?: string,
    skipQARefresh = false
  ) => {
    const now = new Date().toISOString();
    setProjects((prevList) =>
      prevList.map((proj) => {
        if (proj.id !== activeProject.id) return proj;
        const mutated = updater(proj);
        const withLog: Project = {
          ...mutated,
          updatedAt: now,
          activityLog: logSummary
            ? [
                {
                  id: `act-${Date.now().toString(36)}`,
                  timestamp: now,
                  actor: '创作者',
                  category: 'project' as const,
                  summary: logSummary,
                },
                ...mutated.activityLog,
              ].slice(0, 40)
            : mutated.activityLog,
        };
        return skipQARefresh
          ? withLog
          : {
              ...withLog,
              qaIssues: runProductionQA(withLog),
            };
      })
    );
  };

  const handleRunSkill = async (skillId: SkillId, useGemini: boolean, shot?: Shot) => {
    const skill = getSkillById(skills, skillId);
    if (!skill.enabled) {
      notify(`Skill「${skill.name}」当前处于停用状态，请先在设置与扩展中心启用。`, 'error');
      return;
    }

    setProposalShotId(shot?.id);

    if (!useGemini) {
      const proposal = generateLocalSkillProposal(skill, activeProject, shot);
      setActiveProposal(proposal);
      return;
    }

    setSkillBusyId(skillId);
    try {
      const response = await fetch('/api/skills/execute', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          skillId: skill.id,
          skillName: skill.name,
          systemInstruction: skill.systemPrompt,
          userDirective: shot
            ? `请重点分析镜头 ${shot.code}（${shot.title}）并提出可落地的专业改进建议。`
            : `请针对项目《${activeProject.title}》提供专业审查与创作提案。`,
          contextPayload: {
            title: activeProject.title,
            synopsis: activeProject.synopsis,
            aspectRatio: activeProject.aspectRatio,
            bible: activeProject.bible,
            sceneCount: activeProject.scenes.length,
            shot: shot ?? activeProject.shots[0] ?? null,
          },
        }),
      });
      const data = await response.json();
      if (!response.ok) {
        notify(data.error || 'AI Skill 服务调用失败。', 'error');
        return;
      }
      const res = data.result ?? {};
      setActiveProposal({
        skillId: skill.id,
        skillName: skill.name,
        mode: 'gemini',
        summary: res.summary || 'AI 已完成专业分析。',
        rationale: res.rationale || '',
        recommendations: Array.isArray(res.recommendations) ? res.recommendations : [],
        continuityWarnings: Array.isArray(res.continuityWarnings) ? res.continuityWarnings : [],
        createdAt: new Date().toISOString(),
      });
    } catch {
      notify('无法连接到服务端 AI Skill 接口，请检查服务状态或使用本地规则引擎推演。', 'error');
    } finally {
      setSkillBusyId(null);
    }
  };

  const handleApplySkillProposal = (proposal: SkillProposal) => {
    const now = new Date().toISOString();
    const targetShot = proposalShotId
      ? activeProject.shots.find((s) => s.id === proposalShotId)
      : undefined;

    updateActiveProject(
      (prev) => {
        let next = { ...prev };
        for (const rec of proposal.recommendations) {
          if (!rec.targetField || !rec.suggestedValue) continue;
          if (rec.targetField === 'bible.toneAndPacing') {
            next = {
              ...next,
              bible: { ...next.bible, toneAndPacing: rec.suggestedValue },
            };
          } else if (rec.targetField === 'bible.continuityRules') {
            next = {
              ...next,
              bible: { ...next.bible, continuityRules: rec.suggestedValue },
            };
          } else if (rec.targetField.startsWith('shot:')) {
            const [, shotId, field] = rec.targetField.split(':');
            next = {
              ...next,
              shots: next.shots.map((sh) =>
                sh.id === shotId ? { ...sh, [field]: rec.suggestedValue } : sh
              ),
            };
          }
        }
        return {
          ...next,
          skillHistory: [
            {
              id: `sk-hist-${Date.now().toString(36)}`,
              skillId: proposal.skillId,
              skillName: proposal.skillName,
              mode: proposal.mode,
              targetLabel: targetShot ? `${targetShot.code} · ${targetShot.title}` : next.title,
              summary: proposal.summary,
              applied: true,
              executedAt: now,
            },
            ...next.skillHistory,
          ],
        };
      },
      `人工确认并应用 ${proposal.skillName} 提案`
    );
    setActiveProposal(null);
    notify(`已确认并写入 ${proposal.skillName} 的结构化建议。`);
  };

  const handleRunAIQA = async () => {
    setQaAiBusy(true);
    try {
      const response = await fetch('/api/qa/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          projectSnapshot: {
            title: activeProject.title,
            aspectRatio: activeProject.aspectRatio,
            bible: activeProject.bible,
            assets: activeProject.assets.map((a) => ({
              id: a.id,
              code: a.code,
              name: a.name,
              type: a.type,
              status: a.status,
              attributes: a.attributes,
            })),
            scenes: activeProject.scenes,
            shots: activeProject.shots.map((s) => ({
              id: s.id,
              code: s.code,
              sceneId: s.sceneId,
              shotScale: s.shotScale,
              cameraMovement: s.cameraMovement,
              axisSide: s.axisSide,
              eyelineDirection: s.eyelineDirection,
              action: s.action,
              lighting: s.lighting,
              linkedAssetIds: s.linkedAssetIds,
            })),
          },
        }),
      });
      const data = await response.json();
      if (!response.ok) {
        notify(data.error || 'AI 深度连续性审片调用失败。', 'error');
        return;
      }
      const aiIssues: QAIssue[] = (data.issues ?? []).map(
        (raw: Partial<QAIssue>, index: number) => ({
          id: `qa-ai-${Date.now().toString(36)}-${index}`,
          source: 'ai_review',
          category: (raw.category as QAIssue['category']) || 'action_continuity_break',
          severity: (raw.severity as QAIssue['severity']) || 'warning',
          title: raw.title || 'AI 连续性审查建议',
          targetType: (raw.targetType as QAIssue['targetType']) || 'project',
          targetId: raw.targetId || activeProject.id,
          targetLabel: raw.targetLabel || activeProject.title,
          evidence: raw.evidence || '',
          suggestedFix: raw.suggestedFix || '请导演复核对应分镜与资产设置。',
          status: 'open',
        })
      );
      updateActiveProject(
        (prev) => ({
          ...prev,
          qaIssues: [...prev.qaIssues, ...aiIssues],
        }),
        `完成 AI 深度连续性审片，新增 ${aiIssues.length} 条待确认意见`,
        true
      );
      notify(`AI 深度审片完成，已追加 ${aiIssues.length} 条待人工确认建议。`);
    } catch {
      notify('无法连接服务端 AI QA 接口，已保持确定性规则引擎巡检结果。', 'error');
    } finally {
      setQaAiBusy(false);
    }
  };

  const handleConfirmQAFix = (issueId: string) => {
    setProjects((prevList) =>
      prevList.map((proj) =>
        proj.id === activeProject.id ? applyConfirmedQAFix(proj, issueId) : proj
      )
    );
    notify('已人工确认并应用建议修复，QA 列表与追溯日志已同步更新。');
  };

  const handleAcknowledgeQAIssue = (issueId: string) => {
    updateActiveProject(
      (prev) => ({
        ...prev,
        qaIssues: prev.qaIssues.map((i) =>
          i.id === issueId ? { ...i, status: 'acknowledged' } : i
        ),
      }),
      '人工确认并标记 QA 问题为保留忽略',
      true
    );
    notify('已标记该 QA 提示为人工确认保留。');
  };

  const handleJumpFromQA = (issue: QAIssue) => {
    if (issue.targetType === 'shot') {
      setFocusedShotId(issue.targetId);
      setStoryboardSceneFilter('all');
      setActiveView('storyboard');
    } else if (issue.targetType === 'prompt') {
      setFocusedShotId(issue.targetId);
      setActiveView('prompts');
    } else if (issue.targetType === 'decision') {
      setActiveView('overview');
    } else if (issue.targetType === 'asset') {
      setActiveView('assets');
    } else if (issue.targetType === 'scene') {
      setActiveView('story');
    } else {
      setActiveView('overview');
    }
  };

  const handleExportMarkdown = (providerId = 'universal') => {
    const md = exportProjectToMarkdown(activeProject, providerId);
    const filename = `${activeProject.title.replace(/\s+/g, '_')}_production_pack.md`;
    triggerFileDownload(filename, md, 'text/markdown;charset=utf-8');
    updateActiveProject((prev) => prev, `导出 Markdown 制作包（${filename}）`, true);
    notify(`已导出制作资料包：${filename}`);
  };

  const handleExportJSON = () => {
    const json = exportProjectToJSON(activeProject);
    const filename = `${activeProject.title.replace(/\s+/g, '_')}_studio_backup.json`;
    triggerFileDownload(filename, json, 'application/json;charset=utf-8');
    updateActiveProject((prev) => prev, `导出结构化 JSON 项目备份（${filename}）`, true);
    notify(`已导出结构化 JSON：${filename}`);
  };

  const handleImportJSON = (raw: string) => {
    const result = parseImportedProjectJSON(raw);
    if (!result.ok) {
      notify(result.error, 'error');
      return;
    }
    const imported = {
      ...result.project,
      id: projects.some((p) => p.id === result.project.id)
        ? `${result.project.id}-${Date.now().toString(36)}`
        : result.project.id,
      qaIssues: runProductionQA(result.project),
    };
    setProjects((prev) => [imported, ...prev]);
    setActiveProjectId(imported.id);
    setActiveView('overview');
    notify(`已成功导入项目《${imported.title}》`);
  };

  const handleResetDemo = () => {
    const seeds = createSeedProjects();
    setProjects(seeds);
    setSkills(DEFAULT_SKILLS);
    setActiveProjectId(seeds[0].id);
    notify('已恢复初始示例项目与默认五大 Skill 注册配置。');
  };

  const openQACount = activeProject.qaIssues.filter((i) => i.status === 'open').length;

  return (
    <div className="min-h-screen flex bg-[#F7F8FA] text-[#111827]">
      <Sidebar
        projects={projects}
        activeProject={activeProject}
        activeView={activeView}
        openQACount={openQACount}
        mobileOpen={mobileNavOpen}
        onCloseMobile={() => setMobileNavOpen(false)}
        onSelectView={setActiveView}
        onSelectProject={(id) => {
          setActiveProjectId(id);
          setFocusedShotId(undefined);
          setStoryboardSceneFilter('all');
        }}
      />

      <div className="flex-1 min-w-0 flex flex-col">
        <TopBar
          activeProject={activeProject}
          activeView={activeView}
          onOpenMobileNav={() => setMobileNavOpen(true)}
          onOpenNewProject={() => setNewProjectOpen(true)}
          onQuickExportMarkdown={() => handleExportMarkdown('universal')}
        />

        {bannerMessage && (
          <div
            role={bannerMessage.kind === 'error' ? 'alert' : 'status'}
            className={`px-4 sm:px-6 lg:px-8 py-2.5 text-xs flex items-center justify-between gap-4 border-b ${
              bannerMessage.kind === 'error'
                ? 'bg-[#FEF2F2] border-[#FECACA] text-[#991B1B]'
                : 'bg-[#F0FDF4] border-[#BBF7D0] text-[#166534]'
            }`}
          >
            <span>{bannerMessage.text}</span>
            <button
              type="button"
              onClick={() => setBannerMessage(null)}
              className="font-medium underline shrink-0"
            >
              关闭提示
            </button>
          </div>
        )}

        <main className="flex-1 min-w-0 pb-12">
          {activeView === 'projects' && (
            <ProjectsWorkspace
              projects={projects}
              activeProjectId={activeProject.id}
              onOpenProject={(id, view = 'overview') => {
                setActiveProjectId(id);
                setActiveView(view);
              }}
              onOpenNewProject={() => setNewProjectOpen(true)}
            />
          )}

          {activeView === 'overview' && (
            <ProjectOverview
              project={activeProject}
              skills={skills}
              skillBusyId={skillBusyId}
              aiConfigured={aiConfigured}
              onUpdateProject={(updater, log) => updateActiveProject(updater, log)}
              onRunSkill={(skillId, useGemini) => handleRunSkill(skillId, useGemini)}
            />
          )}

          {activeView === 'assets' && (
            <AssetCenter
              project={activeProject}
              onUpdateProject={(updater, log) => updateActiveProject(updater, log)}
              onJumpToShot={(shotId) => {
                setFocusedShotId(shotId);
                setStoryboardSceneFilter('all');
                setActiveView('storyboard');
              }}
            />
          )}

          {activeView === 'story' && (
            <StoryScenesWorkspace
              project={activeProject}
              onUpdateProject={(updater, log) => updateActiveProject(updater, log)}
              onRunSkill={(skillId, useGemini) => handleRunSkill(skillId, useGemini)}
              onJumpToSceneShots={(sceneId) => {
                setStoryboardSceneFilter(sceneId);
                setActiveView('storyboard');
              }}
            />
          )}

          {activeView === 'storyboard' && (
            <StoryboardShotsWorkspace
              project={activeProject}
              initialSceneFilter={storyboardSceneFilter}
              initialShotId={focusedShotId}
              onUpdateProject={(updater, log) => updateActiveProject(updater, log)}
              onRunSkill={(skillId, useGemini, shot) => handleRunSkill(skillId, useGemini, shot)}
              onOpenPromptStudio={(shotId) => {
                setFocusedShotId(shotId);
                setActiveView('prompts');
              }}
            />
          )}

          {activeView === 'prompts' && (
            <PromptWorkspace
              project={activeProject}
              initialShotId={focusedShotId}
              onUpdateProject={(updater, log) => updateActiveProject(updater, log)}
              onExportMarkdown={(providerId) => handleExportMarkdown(providerId)}
              onExportJSON={handleExportJSON}
              onNotify={(msg) => notify(msg)}
            />
          )}

          {activeView === 'qa' && (
            <QACenter
              project={activeProject}
              aiBusy={qaAiBusy}
              onRunRuleQA={() => {
                updateActiveProject((prev) => prev, '手动触发全片 8 维度制作 QA 规则巡检');
                notify('已完成全片 8 维度制作 QA 规则巡检。');
              }}
              onRunAIQA={handleRunAIQA}
              onConfirmFix={handleConfirmQAFix}
              onAcknowledgeIssue={handleAcknowledgeQAIssue}
              onJumpToTarget={handleJumpFromQA}
            />
          )}

          {activeView === 'settings' && (
            <SettingsExtensions
              project={activeProject}
              skills={skills}
              onUpdateSkills={setSkills}
              onTestSkill={(skillId) => handleRunSkill(skillId, false)}
              onExportJSON={handleExportJSON}
              onExportMarkdown={() => handleExportMarkdown('universal')}
              onImportJSON={handleImportJSON}
              onResetDemoData={handleResetDemo}
            />
          )}
        </main>
      </div>

      <SkillProposalModal
        proposal={activeProposal}
        onClose={() => setActiveProposal(null)}
        onApply={handleApplySkillProposal}
      />

      <NewProjectModal
        open={newProjectOpen}
        onClose={() => setNewProjectOpen(false)}
        onCreate={(created) => {
          setProjects((prev) => [created, ...prev]);
          setActiveProjectId(created.id);
          setActiveView('overview');
          notify(`已创建项目《${created.title}》，现在可完善 Project Bible 并建档视觉资产。`);
        }}
      />
    </div>
  );
}
