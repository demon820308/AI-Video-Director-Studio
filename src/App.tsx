import { useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  type Project,
  type QAIssue,
  type Scene,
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
  applyGeneratedPreviewToProject,
  parseScenesFromScriptDraft,
  type StudioGenerationKind,
  type StudioGenerationPreview,
} from './engine/studioGeneration';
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
import { SimpleStudioView } from './components/SimpleStudioView';
import { SkillProposalModal } from './components/SkillProposalModal';
import { StudioGenerationModal } from './components/StudioGenerationModal';
import { NewProjectModal } from './components/NewProjectModal';
import {
  hydrateProjectAssetUrls,
  resolveAssetUrl,
  SKILLS_STORAGE_KEY,
  storageAdapter,
} from './lib/storageAdapter';
import {
  DEFAULT_MEDIA_CONFIG,
  mediaClient,
  type MediaGenSubmitInput,
} from './lib/mediaClient';
import {
  yoyoCanvasClient,
  type CanvasCandidate,
  type CanvasProjectSummary,
  type CanvasQueueStats,
  type CanvasStatus,
} from './lib/yoyoCanvasClient';
import type { MediaConfig, MediaGenerationJob } from './types/studio';
import {
  analyzeQaViaDesktopLlm,
  DEFAULT_LLM_STORE,
  executeSkillViaDesktopLlm,
  formatTauriError,
  generateStudioContent,
  getLlmStore,
  isLlmConfigured,
  probeAgyStatus,
  runAssetsPipeline,
  runStoryboardPipeline,
  runStoryPrepPipeline,
  saveLlmStore,
  type AgyStatus,
  type LlmConfigStore,
} from './lib/llmClient';

function loadInitialProjects(): Project[] {
  if (!storageAdapter.isDesktop()) {
    const stored = storageAdapter.loadProjectsSync();
    if (stored) return stored;
  }
  return [];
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
  const [workspaceDir, setWorkspaceDir] = useState<string | null>(null);
  const [storageReady, setStorageReady] = useState<boolean>(() => !storageAdapter.isDesktop());
  const persistedProjectsRef = useRef<Map<string, Project>>(new Map());
  const [activeProjectId, setActiveProjectId] = useState<string>(() => projects[0]?.id ?? '');
  const [activeView, setActiveView] = useState<WorkspaceView>('projects');
  const [studioMode, setStudioMode] = useState<'simple' | 'pro'>('simple');
  const [pipelineBusy, setPipelineBusy] = useState(false);
  const [pipelineProgress, setPipelineProgress] = useState('');
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [newProjectOpen, setNewProjectOpen] = useState(false);

  // Cross-view deep-link state
  const [storyboardSceneFilter, setStoryboardSceneFilter] = useState<string>('all');
  const [focusedShotId, setFocusedShotId] = useState<string | undefined>(undefined);

  // Skill & AI state
  const [serverAiConfigured, setServerAiConfigured] = useState(false);
  const [llmStore, setLlmStore] = useState<LlmConfigStore>(DEFAULT_LLM_STORE);
  const [agyStatus, setAgyStatus] = useState<AgyStatus | null>(null);
  const [mediaConfig, setMediaConfig] = useState<MediaConfig>(DEFAULT_MEDIA_CONFIG);
  const [mediaJobs, setMediaJobs] = useState<MediaGenerationJob[]>([]);
  const handledMediaJobsRef = useRef<Set<string>>(new Set());
  const aiConfigured = useMemo(
    () => isLlmConfigured(llmStore, agyStatus, serverAiConfigured),
    [llmStore, agyStatus, serverAiConfigured]
  );
  const [skillBusyId, setSkillBusyId] = useState<SkillId | null>(null);
  const [genBusyKind, setGenBusyKind] = useState<StudioGenerationKind | null>(null);
  const [genPreview, setGenPreview] = useState<StudioGenerationPreview | null>(null);
  const [qaAiBusy, setQaAiBusy] = useState(false);
  const [activeProposal, setActiveProposal] = useState<SkillProposal | null>(null);
  const [proposalShotId, setProposalShotId] = useState<string | undefined>(undefined);
  const [bannerMessage, setBannerMessage] = useState<{
    kind: 'info' | 'error';
    text: string;
  } | null>(null);

  // YoYo Canvas integration state
  const [canvasOpen, setCanvasOpen] = useState(false);
  const [canvasStatus, setCanvasStatus] = useState<CanvasStatus | null>(null);
  const [canvasBusy, setCanvasBusy] = useState(false);
  const [canvasFocusNodeId, setCanvasFocusNodeId] = useState<string | undefined>(undefined);
  const [canvasProjects, setCanvasProjects] = useState<CanvasProjectSummary[]>([]);
  const [canvasCandidates, setCanvasCandidates] = useState<Record<string, CanvasCandidate[]>>({});
  const [generatingShotIds, setGeneratingShotIds] = useState<Set<string>>(() => new Set());
  const [canvasQueueStats, setCanvasQueueStats] = useState<CanvasQueueStats>({
    queued: 0,
    working: 0,
    failed: 0,
    done: 0,
  });
  const canvasIframeRef = useRef<HTMLIFrameElement | null>(null);

  const hasPendingMediaJobs = useMemo(
    () => mediaJobs.some((j) => j.status === 'queued' || j.status === 'claimed' || j.status === 'running'),
    [mediaJobs]
  );

  useEffect(() => {
    if (!storageAdapter.isDesktop() || !hasPendingMediaJobs) return;
    const timer = window.setInterval(async () => {
      try {
        const latest = await mediaClient.listJobs();
        setMediaJobs(latest);
        for (const job of latest) {
          if (handledMediaJobsRef.current.has(job.jobId)) continue;
          if (job.status === 'succeeded' && job.outputStorageKey && workspaceDir) {
            handledMediaJobsRef.current.add(job.jobId);
            const resolvedUrl = resolveAssetUrl(job.outputStorageKey, workspaceDir);
            const nowIso = new Date().toISOString();
            setProjects((prevProjects) =>
              prevProjects.map((proj) => {
                if (proj.id !== job.projectId) return proj;
                if (job.targetType === 'asset') {
                  return {
                    ...proj,
                    updatedAt: nowIso,
                    assets: proj.assets.map((a) =>
                      a.id === job.targetId
                        ? {
                            ...a,
                            referenceImageUrl: resolvedUrl,
                            referenceStorageKey: job.outputStorageKey ?? undefined,
                            attachments: [
                              {
                                id: `att-${job.jobId}`,
                                name: job.outputFileName || `${a.code}-gen.png`,
                                url: resolvedUrl,
                                storageKey: job.outputStorageKey ?? undefined,
                                kind: 'image',
                                uploadedAt: nowIso,
                              },
                              ...a.attachments,
                            ],
                            updatedAt: nowIso,
                          }
                        : a
                    ),
                  };
                }
                return {
                  ...proj,
                  updatedAt: nowIso,
                  shots: proj.shots.map((sh) =>
                    sh.id === job.targetId
                      ? job.kind === 'video'
                        ? {
                            ...sh,
                            generatedVideoUrl: resolvedUrl,
                            generatedVideoStorageKey: job.outputStorageKey ?? undefined,
                          }
                        : {
                            ...sh,
                            previewImageUrl: resolvedUrl,
                            previewImageStorageKey: job.outputStorageKey ?? undefined,
                          }
                      : sh
                  ),
                };
              })
            );
            notify(`${job.kind === 'video' ? '视频' : '图片'}生成完成并已自动回填！`);
          } else if (job.status === 'failed') {
            handledMediaJobsRef.current.add(job.jobId);
            notify(job.error || '媒体生成任务失败', 'error');
          }
        }
      } catch {
        // ignore transient poll error
      }
    }, 2500);
    return () => window.clearInterval(timer);
  }, [hasPendingMediaJobs, workspaceDir]);

  const handleSubmitMedia = async (req: MediaGenSubmitInput) => {
    try {
      const job = await mediaClient.submitGeneration(req);
      setMediaJobs((prev) => [job, ...prev]);
      notify(
        req.engine === 'muse'
          ? `已提交至 Muse 云端桥队列（${job.kind === 'video' ? '生视频' : '生图'}），等待云端认领生成...`
          : `已启动 ${req.engine} 生图任务...`
      );
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const activeProject = useMemo(
    () => projects.find((p) => p.id === activeProjectId) ?? projects[0],
    [projects, activeProjectId]
  );

  // Probe YoYo Canvas connection and refresh unbound projects list on desktop startup
  useEffect(() => {
    if (!storageAdapter.isDesktop()) return;
    let cancelled = false;
    const refreshCanvas = async () => {
      try {
        let st = await yoyoCanvasClient.getStatus();
        if (!st.running && st.dirExists) {
          const cfg = await yoyoCanvasClient.getConfig();
          if (cfg.autoLaunch) {
            st = await yoyoCanvasClient.ensureRunning().catch(() => st);
          }
        }
        if (cancelled) return;
        setCanvasStatus(st);
        if (st.running) {
          const list = await yoyoCanvasClient.listProjects().catch(() => []);
          if (!cancelled) setCanvasProjects(list);
        }
      } catch {
        // ignore startup probe errors
      }
    };
    void refreshCanvas();
    return () => {
      cancelled = true;
    };
  }, []);

  // Hydrate canvas candidates & queue stats when Canvas is running and active project is bound
  useEffect(() => {
    if (!storageAdapter.isDesktop() || !canvasStatus?.running) return;
    const bindingId = activeProject?.canvasBinding?.canvasProjectId;
    if (!bindingId) return;
    let cancelled = false;
    void yoyoCanvasClient
      .pullCanvasResults(activeProject, workspaceDir)
      .then((res) => {
        if (cancelled) return;
        setCanvasQueueStats(res.queueStats);
        setCanvasCandidates(res.assetCandidates);
        setGeneratingShotIds(new Set(res.generatingShotIds));
        if (res.importedAssetsCount > 0 || res.importedShotsCount > 0) {
          setProjects((prev) => prev.map((p) => (p.id === res.project.id ? res.project : p)));
        }
      })
      .catch(() => {
        // ignore initial pull errors
      });
    return () => {
      cancelled = true;
    };
  }, [activeProject?.id, activeProject?.canvasBinding?.canvasProjectId, canvasStatus?.running, workspaceDir]);

  // Poll Canvas results while bound project has queued/working nodes or when Canvas is open
  useEffect(() => {
    if (!storageAdapter.isDesktop() || !canvasStatus?.running) return;
    const bindingId = activeProject?.canvasBinding?.canvasProjectId;
    if (!bindingId) return;
    const hasActiveCanvasJobs = canvasQueueStats.queued > 0 || canvasQueueStats.working > 0;
    if (!hasActiveCanvasJobs && !canvasOpen) return;

    const timer = window.setInterval(async () => {
      try {
        const res = await yoyoCanvasClient.pullCanvasResults(activeProject, workspaceDir);
        setCanvasQueueStats(res.queueStats);
        setCanvasCandidates(res.assetCandidates);
        setGeneratingShotIds(new Set(res.generatingShotIds));
        if (res.importedAssetsCount > 0 || res.importedShotsCount > 0 || res.project !== activeProject) {
          setProjects((prev) =>
            prev.map((p) => (p.id === res.project.id ? res.project : p))
          );
          if (res.importedAssetsCount > 0 || res.importedShotsCount > 0) {
            notify(
              `已从画布自动回填 ${res.importedAssetsCount} 张资产图、${res.importedShotsCount} 个分镜视频。`
            );
          }
        }
      } catch {
        // ignore transient poll error
      }
    }, 3000);
    return () => window.clearInterval(timer);
  }, [
    activeProject,
    canvasOpen,
    canvasQueueStats.queued,
    canvasQueueStats.working,
    canvasStatus?.running,
    workspaceDir,
  ]);

  useEffect(() => {
    if (!storageAdapter.isDesktop()) return;
    let cancelled = false;

    (async () => {
      try {
        const [dir, diskProjects] = await Promise.all([
          storageAdapter.getWorkspaceDir(),
          storageAdapter.listProjects(),
        ]);
        if (cancelled) return;
        setWorkspaceDir(dir);

        if (diskProjects.length > 0) {
          const hydrated = diskProjects.map((p) => hydrateProjectAssetUrls(p, dir));
          persistedProjectsRef.current = new Map(hydrated.map((p) => [p.id, p]));
          setProjects(hydrated);
          setActiveProjectId((prevId) =>
            hydrated.some((p) => p.id === prevId) ? prevId : hydrated[0].id
          );
        } else {
          persistedProjectsRef.current = new Map();
          setProjects([]);
          setActiveProjectId('');
        }
        mediaClient.getConfig().then((cfg) => {
          if (!cancelled) setMediaConfig(cfg);
        }).catch(() => {});
        mediaClient.listJobs().then((jobs) => {
          if (!cancelled) setMediaJobs(jobs);
        }).catch(() => {});
      } catch (err) {
        if (!cancelled) {
          setBannerMessage({
            kind: 'error',
            text: `本地工作区加载失败：${err instanceof Error ? err.message : String(err)}`,
          });
        }
      } finally {
        if (!cancelled) {
          setStorageReady(true);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!storageReady) return;

    if (!storageAdapter.isDesktop()) {
      storageAdapter.saveProjectsLocal(projects);
      return;
    }

    const prevMap = persistedProjectsRef.current;
    const nextIds = new Set(projects.map((p) => p.id));

    for (const oldId of Array.from(prevMap.keys())) {
      if (!nextIds.has(oldId)) {
        prevMap.delete(oldId);
        void storageAdapter.deleteProject(oldId).catch((err) => {
          setBannerMessage({
            kind: 'error',
            text: `删除本地项目失败：${err instanceof Error ? err.message : String(err)}`,
          });
        });
      }
    }

    for (const proj of projects) {
      if (prevMap.get(proj.id) !== proj) {
        prevMap.set(proj.id, proj);
        void storageAdapter.saveProject(proj).catch((err) => {
          setBannerMessage({
            kind: 'error',
            text: `保存项目《${proj.title}》到本地失败：${err instanceof Error ? err.message : String(err)}`,
          });
        });
      }
    }
  }, [projects, storageReady]);

  useEffect(() => {
    try {
      localStorage.setItem(SKILLS_STORAGE_KEY, JSON.stringify(skills));
    } catch {
      // ignore
    }
  }, [skills]);

  useEffect(() => {
    if (storageAdapter.isDesktop()) {
      getLlmStore()
        .then(setLlmStore)
        .catch(() => {});
      probeAgyStatus()
        .then(setAgyStatus)
        .catch(() => {});
      return;
    }

    fetch('/api/health')
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data && typeof data.aiConfigured === 'boolean') {
          setServerAiConfigured(data.aiConfigured);
        }
      })
      .catch(() => {
        setServerAiConfigured(false);
      });
  }, []);

  const notify = (text: string, kind: 'info' | 'error' = 'info') => {
    setBannerMessage({ kind, text });
  };

  const postCanvasSelect = (canvasProjectId?: string, focusNodeId?: string) => {
    const win = canvasIframeRef.current?.contentWindow;
    if (!win) return;
    win.postMessage({ type: 'yoyo:select', projectId: canvasProjectId, focusNodeId }, '*');
  };

  const handleSyncToCanvas = async (proj: Project = activeProject): Promise<Project | null> => {
    if (!storageAdapter.isDesktop()) {
      notify('YoYo画布协同仅在桌面端应用可用。', 'error');
      return null;
    }
    setCanvasBusy(true);
    try {
      const report = await yoyoCanvasClient.syncProjectToCanvas(proj, workspaceDir);
      setProjects((prev) => prev.map((p) => (p.id === report.project.id ? report.project : p)));
      setCanvasStatus(await yoyoCanvasClient.getStatus());
      canvasIframeRef.current?.contentWindow?.postMessage({ type: 'yoyo:refresh' }, '*');
      const conflictNote =
        report.promptConflicts.length > 0
          ? `（检测到 ${report.promptConflicts.length} 个节点在画布侧被手动改写，已保留画布版本）`
          : '';
      notify(
        `已同步至 YoYo画布：新增 ${report.createdNodes} 节点、更新 ${report.updatedNodes} 节点、连线 ${report.createdEdges} 条${conflictNote}`
      );
      return report.project;
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), 'error');
      return null;
    } finally {
      setCanvasBusy(false);
    }
  };

  const handleSelectProject = (id: string) => {
    setActiveProjectId(id);
    setFocusedShotId(undefined);
    setCanvasFocusNodeId(undefined);
    setStoryboardSceneFilter('all');
    if (canvasOpen) {
      const nextProj = projects.find((p) => p.id === id);
      if (nextProj?.canvasBinding?.canvasProjectId) {
        postCanvasSelect(nextProj.canvasBinding.canvasProjectId);
      } else if (nextProj && storageAdapter.isDesktop()) {
        void handleSyncToCanvas(nextProj).then((synced) => {
          if (synced?.canvasBinding?.canvasProjectId) {
            postCanvasSelect(synced.canvasBinding.canvasProjectId);
          }
        });
      }
    }
  };

  const handleToggleCanvas = async () => {
    if (canvasOpen) {
      setCanvasOpen(false);
      if (activeProject.canvasBinding?.canvasProjectId && canvasStatus?.running) {
        try {
          const res = await yoyoCanvasClient.pullCanvasResults(activeProject, workspaceDir);
          setCanvasQueueStats(res.queueStats);
          setCanvasCandidates(res.assetCandidates);
          setProjects((prev) => prev.map((p) => (p.id === res.project.id ? res.project : p)));
        } catch {
          // ignore
        }
      }
      return;
    }
    if (!storageAdapter.isDesktop()) {
      notify('YoYo画布协同仅在桌面端应用可用。', 'error');
      return;
    }
    try {
      const st = await yoyoCanvasClient.ensureRunning();
      setCanvasStatus(st);
      let targetProj = activeProject;
      if (!targetProj.canvasBinding?.canvasProjectId) {
        const synced = await handleSyncToCanvas(targetProj);
        if (synced) targetProj = synced;
      }
      setCanvasOpen(true);
      postCanvasSelect(targetProj.canvasBinding?.canvasProjectId, canvasFocusNodeId);
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const handleOpenInCanvas = async (focusNodeId?: string) => {
    if (!storageAdapter.isDesktop()) {
      notify('YoYo画布协同仅在桌面端应用可用。', 'error');
      return;
    }
    try {
      const st = await yoyoCanvasClient.ensureRunning();
      setCanvasStatus(st);
      let targetProj = activeProject;
      if (!targetProj.canvasBinding?.canvasProjectId) {
        const synced = await handleSyncToCanvas(targetProj);
        if (synced) targetProj = synced;
      }
      setCanvasFocusNodeId(focusNodeId);
      setCanvasOpen(true);
      postCanvasSelect(targetProj.canvasBinding?.canvasProjectId, focusNodeId);
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const handleGenerateAssetInCanvas = async (assetId: string) => {
    const targetAsset = activeProject.assets.find((a) => a.id === assetId);
    const hadRef = Boolean(targetAsset?.referenceImageUrl || targetAsset?.referenceStorageKey);
    if (
      targetAsset?.status === '已锁定' &&
      hadRef &&
      !window.confirm(
        `资产《${targetAsset.name}》当前为“已锁定”定版状态，重新画布生图将覆盖当前参考图，是否继续？`
      )
    ) {
      return;
    }
    const synced = await handleSyncToCanvas(activeProject);
    if (!synced) return;
    const proj = synced;
    const nodeId = proj.canvasBinding?.assetNodeMap[assetId];
    const cid = proj.canvasBinding?.canvasProjectId;
    if (!nodeId || !cid) return;
    // YoYo Canvas executes 16:9/9:16/1:1 direct generateImage synchronously inside /actions;
    // dispatch in background so the Studio UI does not lock up while generating.
    setCanvasQueueStats((s) => ({ ...s, working: s.working + 1 }));
    notify('已提交至 YoYo画布生图，后台生成中，完成后将自动回填参考图。');
    void yoyoCanvasClient
      .action('generateImage', { projectId: cid, nodeId })
      .then(async () => {
        const res = await yoyoCanvasClient.pullCanvasResults(proj, workspaceDir, {
          replaceAssetIds: new Set([assetId]),
        });
        setCanvasQueueStats(res.queueStats);
        setCanvasCandidates(res.assetCandidates);
        setGeneratingShotIds(new Set(res.generatingShotIds));
        setProjects((prev) => prev.map((p) => (p.id === res.project.id ? res.project : p)));
        const name = targetAsset?.name ?? '资产';
        notify(
          hadRef
            ? `已更新《${name}》参考图（可在下方候选卡切回历史版本）。`
            : `已自动回填《${name}》参考图。`
        );
      })
      .catch((err) => {
        notify(err instanceof Error ? err.message : String(err), 'error');
        setCanvasQueueStats((s) => ({ ...s, working: Math.max(0, s.working - 1) }));
      });
  };

  const handleBatchGenerateAssetsInCanvas = async () => {
    const synced = await handleSyncToCanvas(activeProject);
    if (!synced || !synced.canvasBinding) return;
    const targets = synced.assets.filter((a) => !a.referenceImageUrl && !a.referenceStorageKey);
    if (targets.length === 0) {
      notify('所有资产均已有参考图。');
      return;
    }
    const jobs = targets
      .map((a) => ({ asset: a, nodeId: synced.canvasBinding!.assetNodeMap[a.id] }))
      .filter((j): j is { asset: Project['assets'][number]; nodeId: string } => Boolean(j.nodeId));
    if (jobs.length === 0) return;
    setCanvasQueueStats((s) => ({ ...s, working: s.working + jobs.length }));
    notify(`已向 YoYo画布并行提交 ${jobs.length} 项资产生图任务，完成后将自动回填。`);
    void Promise.allSettled(
      jobs.map((j) =>
        yoyoCanvasClient
          .action('generateImage', {
            projectId: synced.canvasBinding!.canvasProjectId,
            nodeId: j.nodeId,
          })
          .then(async () => {
            const res = await yoyoCanvasClient.pullCanvasResults(synced, workspaceDir);
            setCanvasQueueStats(res.queueStats);
            setCanvasCandidates(res.assetCandidates);
            setProjects((prev) => prev.map((p) => (p.id === res.project.id ? res.project : p)));
          })
      )
    ).then((results) => {
      const failed = results.filter((r) => r.status === 'rejected').length;
      if (failed > 0) {
        notify(`批量生图中有 ${failed} 项失败，可拉开画布查看详情或重试。`, 'error');
      }
    });
  };

  const handleAdoptAssetCandidate = async (assetId: string, candidate: CanvasCandidate) => {
    setCanvasBusy(true);
    try {
      const updated = await yoyoCanvasClient.adoptAssetCandidate(
        activeProject,
        assetId,
        candidate,
        workspaceDir,
        true
      );
      setProjects((prev) => prev.map((p) => (p.id === updated.id ? updated : p)));
      notify('已选定定妆图并升级资产版本，画布下游分镜参考连线已同步更新。');
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setCanvasBusy(false);
    }
  };

  const handleGenerateShotInCanvas = async (shotId: string) => {
    let proj = activeProject;
    if (!proj.canvasBinding?.shotNodeMap[shotId]) {
      const synced = await handleSyncToCanvas(proj);
      if (!synced) return;
      proj = synced;
    }
    const nodeId = proj.canvasBinding?.shotNodeMap[shotId];
    const cid = proj.canvasBinding?.canvasProjectId;
    const shot = proj.shots.find((s) => s.id === shotId);
    if (!nodeId || !cid) return;
    setCanvasBusy(true);
    try {
      await yoyoCanvasClient.action('generateVideo', {
        projectId: cid,
        nodeId,
        duration: shot?.durationSec ? Math.max(1, Math.min(30, Math.round(shot.durationSec))) : 5,
      });
      setCanvasQueueStats((s) => ({ ...s, working: s.working + 1 }));
      setGeneratingShotIds((prev) => new Set(prev).add(shotId));
      notify(`已提交分镜 ${shot?.code ?? ''} 至 YoYo画布出视频，完成后将自动回填。`);
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setCanvasBusy(false);
    }
  };

  const handleBatchGenerateShotsInCanvas = async () => {
    const synced = await handleSyncToCanvas(activeProject);
    if (!synced || !synced.canvasBinding) return;
    const targets = synced.shots.filter((s) => !s.generatedVideoUrl);
    if (targets.length === 0) {
      notify('所有分镜均已有出片视频。');
      return;
    }
    setCanvasBusy(true);
    let started = 0;
    try {
      for (const sh of targets) {
        const nodeId = synced.canvasBinding.shotNodeMap[sh.id];
        if (!nodeId) continue;
        await yoyoCanvasClient.action('generateVideo', {
          projectId: synced.canvasBinding.canvasProjectId,
          nodeId,
          duration: Math.max(1, Math.min(30, Math.round(sh.durationSec || 5))),
        });
        started += 1;
      }
      setCanvasQueueStats((s) => ({ ...s, working: s.working + started }));
      setGeneratingShotIds((prev) => {
        const next = new Set(prev);
        for (const sh of targets) next.add(sh.id);
        return next;
      });
      notify(`已向 YoYo画布批量提交 ${started} 个分镜视频任务。`);
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setCanvasBusy(false);
    }
  };

  const handleSelectShotTake = async (shotId: string, nodeId: string) => {
    const shot = activeProject.shots.find((s) => s.id === shotId);
    const take = shot?.takes?.find((t) => t.nodeId === nodeId);
    if (!shot || !take) return;
    let url = take.videoUrl;
    let storageKey = take.storageKey;
    if (!storageKey && take.canvasFilePath && storageAdapter.isDesktop()) {
      try {
        const imp = await yoyoCanvasClient.importFileToStudio(activeProject.id, take.canvasFilePath);
        storageKey = imp.storageKey;
        if (workspaceDir) {
          const { resolveAssetUrl } = await import('./lib/storageAdapter');
          url = resolveAssetUrl(imp.storageKey, workspaceDir);
        }
      } catch {
        // fallback to canvas URL
      }
    }
    updateActiveProject(
      (prev) => ({
        ...prev,
        shots: prev.shots.map((s) =>
          s.id === shotId
            ? {
                ...s,
                selectedTakeNodeId: nodeId,
                generatedVideoUrl: url,
                generatedVideoStorageKey: storageKey,
              }
            : s
        ),
      }),
      `切换镜头 ${shot.code} 采用 Take`
    );
  };

  const handleMergeFinalVideo = async () => {
    const nodeIds = activeProject.shots
      .map((s) => s.selectedTakeNodeId || activeProject.canvasBinding?.shotNodeMap[s.id])
      .filter((id): id is string => Boolean(id));
    setCanvasBusy(true);
    try {
      const { project: nextProj, deliverable } = await yoyoCanvasClient.mergeFinalVideo(
        activeProject,
        workspaceDir,
        nodeIds,
        activeProject.title
      );
      setProjects((prev) => prev.map((p) => (p.id === nextProj.id ? nextProj : p)));
      notify(`已完成全片合成：${deliverable.title}（已同步至画布成片区与导演台）`);
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setCanvasBusy(false);
    }
  };

  const handleAdoptCanvasProject = async (cp: CanvasProjectSummary) => {
    const now = new Date().toISOString();
    const newProj: Project = {
      id: `proj-${Date.now().toString(36)}`,
      title: cp.name,
      englishTitle: '',
      synopsis: `从 YoYo无限画布纳入的项目（原画布节点数：${cp.nodeCount}）。`,
      genre: '画布协同短片',
      targetDurationSec: 60,
      aspectRatio: '16:9',
      visualStyle: '自然写实电影质感',
      status: '制作中',
      stage: 'asset_building',
      createdAt: now,
      updatedAt: now,
      bible: {
        coreTheme: '',
        toneAndPacing: '',
        visualGrammar: '',
        colorScript: '',
        lightingRules: '',
        cameraRules: '',
        continuityRules: '',
        keyDecisions: [],
      },
      story: {
        logline: '',
        synopsis: '',
        themeStatement: '',
        relations: [],
        beats: [],
        scriptDraft: '',
      },
      assets: [],
      scenes: [],
      shots: [],
      qaIssues: [],
      skillHistory: [],
      mockJobs: [],
      activityLog: [
        {
          id: `act-${Date.now().toString(36)}`,
          timestamp: now,
          actor: '创作者',
          category: 'project',
          summary: `从 YoYo画布纳入项目《${cp.name}》。`,
        },
      ],
      canvasBinding: {
        canvasProjectId: cp.id,
        canvasWorkspaceDir: cp.workspaceDir,
        assetNodeMap: {},
        shotNodeMap: {},
        lastSyncedAt: now,
      },
    };
    setProjects((prev) => [newProj, ...prev]);
    setActiveProjectId(newProj.id);
    notify(`已纳入画布项目《${cp.name}》，点击顶栏「无限画布」即可直接联动操作。`);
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

  const handleGenerateStudioContent = async (kind: StudioGenerationKind, scene?: Scene) => {
    if (!aiConfigured) {
      notify('尚未配置可用 AI 模型，已为你跳转到「模型与设置」，配置后即可一键生成。', 'error');
      setActiveView('settings');
      return;
    }
    setGenBusyKind(kind);
    try {
      const preview = await generateStudioContent(kind, activeProject, scene);
      setGenPreview(preview);
    } catch (err) {
      notify(formatTauriError(err, 'AI 结构化生成失败，请检查模型配置或稍后重试。'), 'error');
    } finally {
      setGenBusyKind(null);
    }
  };

  const handleConfirmGeneration = (preview: StudioGenerationPreview) => {
    const labelMap: Record<StudioGenerationPreview['kind'], string> = {
      bible: 'AI 生成并写入 Project Bible 创作总纲',
      story_scenes: 'AI 拆解并写入三幕节拍与场次表',
      assets: 'AI 提取并写入角色、场景与道具资产',
      storyboard_shots: 'AI 生成分镜镜头与初版 Prompt',
    };
    updateActiveProject(
      (prev) => applyGeneratedPreviewToProject(prev, preview, true),
      labelMap[preview.kind]
    );
    setGenPreview(null);
    notify(`已完成：${labelMap[preview.kind]}。`);
  };

  const handleRunOneClickPipeline = async (draftInput: {
    title: string;
    synopsis: string;
    scriptDraft?: string;
    genre: string;
    targetDurationSec: number;
    aspectRatio: Project['aspectRatio'];
    visualStyle: string;
    maxClipDurationSec: number;
    createNewProject: boolean;
  }) => {
    if (!aiConfigured) {
      notify('尚未配置可用 AI 模型，已为你跳转到「模型设置」，配置后即可一键生成。', 'error');
      setActiveView('settings');
      return;
    }

    const now = new Date().toISOString();
    const cleanScript = draftInput.scriptDraft?.trim() ?? '';
    const initialScenes = cleanScript
      ? parseScenesFromScriptDraft(cleanScript, '遵循自然光源动机')
      : [
          {
            id: 'SC-01',
            order: 1,
            title: '开场主场景',
            locationAssetId: '',
            intExt: '内景' as const,
            timeOfDay: '夜',
            weather: '晴',
            lightingNote: '',
            dramaticGoal: '',
            spatialLayout: '',
            scriptSegment: draftInput.synopsis,
            referencedAssetIds: [],
          },
        ];

    const baseProject: Project = draftInput.createNewProject
      ? {
          id: `proj-${Date.now().toString(36)}`,
          title: draftInput.title,
          englishTitle: '',
          synopsis: draftInput.synopsis,
          genre: draftInput.genre || 'AI 创意短片',
          targetDurationSec: draftInput.targetDurationSec || 60,
          maxClipDurationSec: draftInput.maxClipDurationSec,
          aspectRatio: draftInput.aspectRatio,
          visualStyle: draftInput.visualStyle,
          status: '制作中',
          stage: 'brief_clarification',
          createdAt: now,
          updatedAt: now,
          bible: {
            coreTheme: '待与导演 Skill 共同提炼核心主题。',
            toneAndPacing: '节奏清晰',
            visualGrammar: '建立清晰的景别阶梯',
            colorScript: '待在视觉参考资产中锁定',
            lightingRules: '遵循自然光源动机',
            cameraRules: '单镜单一核心运镜',
            continuityRules: '保持角色服装与道具一致',
            keyDecisions: [],
          },
          story: {
            logline: draftInput.synopsis,
            synopsis: draftInput.synopsis,
            themeStatement: '',
            relations: [],
            beats: [],
            scriptDraft: cleanScript,
          },
          assets: [],
          scenes: initialScenes,
          shots: [],
          qaIssues: [],
          skillHistory: [],
          mockJobs: [],
          activityLog: [
            {
              id: `act-${Date.now().toString(36)}`,
              timestamp: now,
              actor: '创作者',
              category: 'project',
              summary: cleanScript
                ? `通过极简模式创建项目《${draftInput.title}》并载入自有剧本。`
                : `通过极简模式创建项目《${draftInput.title}》。`,
            },
          ],
        }
      : {
          ...activeProject,
          title: draftInput.title || activeProject.title,
          synopsis: draftInput.synopsis,
          genre: draftInput.genre || activeProject.genre,
          targetDurationSec: draftInput.targetDurationSec || activeProject.targetDurationSec,
          aspectRatio: draftInput.aspectRatio,
          visualStyle: draftInput.visualStyle,
          maxClipDurationSec: draftInput.maxClipDurationSec,
          story: {
            ...activeProject.story,
            logline: draftInput.synopsis,
            synopsis: draftInput.synopsis,
            scriptDraft: cleanScript,
          },
          scenes:
            cleanScript && activeProject.shots.length === 0 ? initialScenes : activeProject.scenes,
        };

    setPipelineBusy(true);
    setPipelineProgress('正在生成总纲与剧本（生成后需您审核过关）...');
    try {
      const prepped = await runStoryPrepPipeline(baseProject, (_step, _total, msg) => {
        setPipelineProgress(msg);
      });
      if (draftInput.createNewProject) {
        setProjects((prev) => [prepped, ...prev]);
        setActiveProjectId(prepped.id);
      } else {
        setProjects((prev) => prev.map((p) => (p.id === prepped.id ? prepped : p)));
      }
      notify(`已完成《${prepped.title}》剧本拆场（共 ${prepped.scenes.length} 场），请审核修改后点击「确认剧本过关，提取资产」。`);
    } catch (err) {
      notify(formatTauriError(err, '剧本生成失败，请检查模型配置或稍后重试。'), 'error');
    } finally {
      setPipelineBusy(false);
      setPipelineProgress('');
    }
  };

  const handleRegenerateStoryPipeline = async () => {
    if (!activeProject) return;
    if (!aiConfigured) {
      notify('尚未配置可用 AI 模型，已为你跳转到「模型设置」。', 'error');
      setActiveView('settings');
      return;
    }
    setPipelineBusy(true);
    setPipelineProgress('正在重新构思并拆解剧本场次...');
    try {
      const storyPreview = await generateStudioContent('story_scenes', activeProject);
      const nextProj = applyGeneratedPreviewToProject(
        { ...activeProject, shots: [] },
        storyPreview,
        true
      );
      setProjects((prev) =>
        prev.map((p) =>
          p.id === nextProj.id
            ? {
                ...nextProj,
                updatedAt: new Date().toISOString(),
                qaIssues: runProductionQA(nextProj),
              }
            : p
        )
      );
      notify(`已重新生成剧本与拆场（共 ${nextProj.scenes.length} 场），请继续审核。`);
    } catch (err) {
      notify(formatTauriError(err, '重新生成剧本失败，请检查模型配置或稍后重试。'), 'error');
    } finally {
      setPipelineBusy(false);
      setPipelineProgress('');
    }
  };

  const handleRunAssetsPipeline = async () => {
    if (!activeProject) return;
    if (!aiConfigured) {
      notify('尚未配置可用 AI 模型，已为你跳转到「模型设置」。', 'error');
      setActiveView('settings');
      return;
    }
    if (activeProject.scenes.length === 0) {
      notify('请先生成或导入剧本场次，再提取角色与场景资产。', 'error');
      return;
    }
    setPipelineBusy(true);
    setPipelineProgress('剧本已过关，正在提取角色、场景与道具资产...');
    try {
      const withAssets = await runAssetsPipeline(activeProject, (_step, _total, msg) => {
        setPipelineProgress(msg);
      });
      setProjects((prev) => prev.map((p) => (p.id === withAssets.id ? withAssets : p)));
      notify(`已确认剧本并提取 ${withAssets.assets.length} 项资产，请补全参考图后再生成分镜。`);
    } catch (err) {
      notify(formatTauriError(err, '提取资产失败，请检查模型配置或稍后重试。'), 'error');
    } finally {
      setPipelineBusy(false);
      setPipelineProgress('');
    }
  };

  const handleRunStoryboardPipeline = async () => {
    if (!activeProject) return;
    if (!aiConfigured) {
      notify('尚未配置可用 AI 模型，已为你跳转到「模型设置」，配置后即可生成分镜。', 'error');
      setActiveView('settings');
      return;
    }
    if (activeProject.scenes.length === 0) {
      notify('请先完成第 1 步拆场与资产提取，再生成分镜与视频 Prompt。', 'error');
      return;
    }

    setPipelineBusy(true);
    setPipelineProgress('正在基于已定资产生成分镜与视频 Prompt...');
    try {
      const completed = await runStoryboardPipeline(activeProject, (_step, _total, msg) => {
        setPipelineProgress(msg);
      });
      setProjects((prev) => prev.map((p) => (p.id === completed.id ? completed : p)));
      notify(`已完成《${completed.title}》分镜与视频 Prompt（共 ${completed.shots.length} 镜，单镜 ≤ ${completed.maxClipDurationSec ?? 8}s）。`);
    } catch (err) {
      notify(formatTauriError(err, '分镜生成失败，请检查模型配置或稍后重试。'), 'error');
    } finally {
      setPipelineBusy(false);
      setPipelineProgress('');
    }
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
      if (storageAdapter.isDesktop()) {
        const proposal = await executeSkillViaDesktopLlm(skill, activeProject, shot);
        setActiveProposal(proposal);
        return;
      }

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
    } catch (err) {
      notify(
        formatTauriError(
          err,
          '无法连接到 AI Skill 接口，请检查模型配置或使用本地规则引擎推演。'
        ),
        'error'
      );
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
      let rawIssues: Partial<QAIssue>[] = [];
      if (storageAdapter.isDesktop()) {
        rawIssues = await analyzeQaViaDesktopLlm(activeProject);
      } else {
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
        rawIssues = Array.isArray(data.issues) ? data.issues : [];
      }

      const aiIssues: QAIssue[] = rawIssues.map((raw: Partial<QAIssue>, index: number) => ({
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
      }));
      updateActiveProject(
        (prev) => ({
          ...prev,
          qaIssues: [...prev.qaIssues, ...aiIssues],
        }),
        `完成 AI 深度连续性审片，新增 ${aiIssues.length} 条待确认意见`,
        true
      );
      notify(`AI 深度审片完成，已追加 ${aiIssues.length} 条待人工确认建议。`);
    } catch (err) {
      notify(
        formatTauriError(err, '无法连接 AI QA 接口，已保持确定性规则引擎巡检结果。'),
        'error'
      );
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

  const handleDeleteProject = (projectId: string, deleteCanvasToo = false) => {
    const target = projects.find((p) => p.id === projectId);
    if (!target) return;
    if (deleteCanvasToo && target.canvasBinding?.canvasProjectId && canvasStatus?.running) {
      void yoyoCanvasClient
        .action('deleteProject', { id: target.canvasBinding.canvasProjectId })
        .catch(() => {});
    }
    const remaining = projects.filter((p) => p.id !== projectId);
    setProjects(remaining);
    if (activeProjectId === projectId || !remaining.some((p) => p.id === activeProjectId)) {
      setActiveProjectId(remaining[0]?.id ?? '');
      setFocusedShotId(undefined);
      setStoryboardSceneFilter('all');
    }
    notify(`已删除项目《${target.title}》${deleteCanvasToo ? '（含画布关联项目）' : ''}`);
  };

  const handleResetDemo = () => {
    const seeds = createSeedProjects();
    setProjects(seeds);
    setSkills(DEFAULT_SKILLS);
    setActiveProjectId(seeds[0].id);
    notify('已恢复初始示例项目与默认五大 Skill 注册配置。');
  };

  const handleChangeWorkspaceDir = async (dir: string, migrate = false) => {
    try {
      const resolved = await storageAdapter.setWorkspaceDir(dir, migrate);
      if (!resolved) return;
      setWorkspaceDir(resolved);
      const diskProjects = await storageAdapter.listProjects();
      if (diskProjects.length > 0) {
        const hydrated = diskProjects.map((p) => hydrateProjectAssetUrls(p, resolved));
        persistedProjectsRef.current = new Map(hydrated.map((p) => [p.id, p]));
        setProjects(hydrated);
        setActiveProjectId(hydrated[0].id);
        notify(`已切换本地工作区至 ${resolved}，并载入 ${hydrated.length} 个项目。`);
      } else {
        persistedProjectsRef.current = new Map();
        setProjects([]);
        setActiveProjectId('');
        notify(`已切换本地工作区至 ${resolved}（当前为空工作区）。`);
      }
    } catch (err) {
      notify(
        `切换工作区目录失败：${err instanceof Error ? err.message : String(err)}`,
        'error'
      );
    }
  };

  if (!activeProject) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#F7F8FA] text-[#111827] px-4">
        {storageAdapter.isDesktop() && !storageReady ? (
          <p className="text-sm text-[#475569]">正在加载本地工作区…</p>
        ) : (
          <div className="max-w-md w-full bg-white border border-[#E2E8F0] rounded-xl p-6 shadow-sm text-center space-y-4">
            <h1 className="text-lg font-semibold">工作区暂无项目</h1>
            <p className="text-sm text-[#64748B]">
              当前项目列表与资产已清空，你可以直接新建项目开始测试。
            </p>
            <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
              <button
                type="button"
                onClick={() => setNewProjectOpen(true)}
                className="px-4 py-2 rounded-lg bg-[#111827] text-white text-sm font-medium hover:bg-[#1F2937]"
              >
                新建项目
              </button>
              <button
                type="button"
                onClick={handleResetDemo}
                className="px-4 py-2 rounded-lg border border-[#E2E8F0] text-sm font-medium text-[#475569] hover:bg-[#F8FAFC]"
              >
                载入示例项目
              </button>
            </div>
          </div>
        )}

        <NewProjectModal
          open={newProjectOpen}
          onClose={() => setNewProjectOpen(false)}
          onCreate={(created) => {
            setProjects((prev) => [created, ...prev]);
            setActiveProjectId(created.id);
            setActiveView('overview');
            notify(`已创建项目《${created.title}》，现在可完善 Project Bible 并建档视觉资产。`);
            if (storageAdapter.isDesktop() && canvasStatus?.running) {
              void handleSyncToCanvas(created);
            }
          }}
        />
      </div>
    );
  }

  const openQACount = activeProject.qaIssues.filter((i) => i.status === 'open').length;

  return (
    <div className="min-h-screen flex bg-[#F7F8FA] text-[#111827]">
      {studioMode === 'pro' && (
        <Sidebar
          projects={projects}
          activeProject={activeProject}
          activeView={activeView}
          openQACount={openQACount}
          aiConfigured={aiConfigured}
          mobileOpen={mobileNavOpen}
          onCloseMobile={() => setMobileNavOpen(false)}
          onSelectView={setActiveView}
          onSelectProject={handleSelectProject}
          onQuickExportMarkdown={() => handleExportMarkdown('universal')}
        />
      )}

      <div className="flex-1 min-w-0 flex flex-col">
        <TopBar
          projects={projects}
          activeProject={activeProject}
          activeView={activeView}
          studioMode={studioMode}
          canvasOpen={canvasOpen}
          canvasConnected={Boolean(canvasStatus?.running)}
          canvasQueueStats={canvasQueueStats}
          llmStore={llmStore}
          showLlmSwitcher={storageAdapter.isDesktop()}
          onSelectProject={handleSelectProject}
          onSelectLlmProfile={(profileId) => {
            const nextStore = { ...llmStore, activeProfileId: profileId };
            void saveLlmStore(nextStore)
              .then((saved) => {
                setLlmStore(saved);
                const picked = saved.profiles.find((p) => p.id === saved.activeProfileId);
                if (picked) {
                  notify(`已切换当前推理模型：${picked.vendor} · ${picked.model || picked.name}`);
                }
              })
              .catch((err) => notify(formatTauriError(err, '切换推理模型失败'), 'error'));
          }}
          onToggleCanvas={() => void handleToggleCanvas()}
          onToggleStudioMode={() => {
            setCanvasOpen(false);
            setStudioMode((m) => {
              const next = m === 'simple' ? 'pro' : 'simple';
              if (next === 'pro' && activeView === 'settings') {
                setActiveView('overview');
              } else if (next === 'simple') {
                setActiveView('overview');
              }
              return next;
            });
          }}
          onOpenSettings={() => setActiveView('settings')}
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
          <AnimatePresence mode="wait" initial={false}>
            <motion.div
              key={studioMode}
              initial={{ opacity: 0, y: 8, scale: 0.995 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: -6, scale: 0.995 }}
              transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
            >
          {studioMode === 'simple' && activeView !== 'settings' && (
            <SimpleStudioView
              project={activeProject}
              aiConfigured={aiConfigured}
              pipelineBusy={pipelineBusy}
              pipelineProgress={pipelineProgress}
              canvasBusy={canvasBusy}
              canvasCandidates={canvasCandidates}
              generatingShotIds={generatingShotIds}
              onSyncToCanvas={() => void handleSyncToCanvas(activeProject)}
              onOpenInCanvas={(nodeId) => void handleOpenInCanvas(nodeId)}
              onGenerateAssetInCanvas={(assetId) => void handleGenerateAssetInCanvas(assetId)}
              onBatchGenerateAssetsInCanvas={() => void handleBatchGenerateAssetsInCanvas()}
              onAdoptAssetCandidate={(assetId, cand) => void handleAdoptAssetCandidate(assetId, cand)}
              onGenerateShotInCanvas={(shotId) => void handleGenerateShotInCanvas(shotId)}
              onBatchGenerateShotsInCanvas={() => void handleBatchGenerateShotsInCanvas()}
              onSelectShotTake={(shotId, nodeId) => void handleSelectShotTake(shotId, nodeId)}
              onMergeFinalVideo={() => void handleMergeFinalVideo()}
              onRunOneClick={handleRunOneClickPipeline}
              onRegenerateStoryPipeline={() => void handleRegenerateStoryPipeline()}
              onGenerateAssetsPipeline={() => void handleRunAssetsPipeline()}
              onGenerateShotsPipeline={() => void handleRunStoryboardPipeline()}
              onUpdateProject={(updater, log) => updateActiveProject(updater, log)}
              onOpenSettings={() => setActiveView('settings')}
              onSwitchToPro={() => {
                setStudioMode('pro');
                setActiveView('overview');
              }}
              onExportMarkdown={(providerId) => handleExportMarkdown(providerId)}
              onNotify={(msg) => notify(msg)}
            />
          )}

          {studioMode === 'simple' && activeView === 'settings' && (
            <div className="max-w-[1280px] mx-auto px-4 sm:px-6 lg:px-8 pt-5">
              <button
                type="button"
                onClick={() => setActiveView('overview')}
                className="text-xs font-medium text-[#C2410C] hover:underline"
              >
                ← 返回极简创作工作台
              </button>
            </div>
          )}

          {studioMode === 'pro' && activeView === 'projects' && (
            <ProjectsWorkspace
              projects={projects}
              activeProjectId={activeProject.id}
              canvasProjects={canvasProjects}
              onAdoptCanvasProject={(cp) => void handleAdoptCanvasProject(cp)}
              onOpenProject={(id, view = 'overview') => {
                handleSelectProject(id);
                setActiveView(view);
              }}
              onDeleteProject={handleDeleteProject}
              onOpenNewProject={() => setNewProjectOpen(true)}
            />
          )}

          {studioMode === 'pro' && activeView === 'overview' && (
            <ProjectOverview
              project={activeProject}
              skills={skills}
              skillBusyId={skillBusyId}
              genBusy={genBusyKind === 'bible'}
              aiConfigured={aiConfigured}
              onUpdateProject={(updater, log) => updateActiveProject(updater, log)}
              onRunSkill={(skillId, useGemini) => handleRunSkill(skillId, useGemini)}
              onNavigate={setActiveView}
              onGenerateBible={() => handleGenerateStudioContent('bible')}
            />
          )}

          {studioMode === 'pro' && activeView === 'assets' && (
            <AssetCenter
              project={activeProject}
              genBusy={genBusyKind === 'assets'}
              mediaJobs={mediaJobs}
              mediaConfig={mediaConfig}
              onGenerateMedia={handleSubmitMedia}
              onGenerateAssets={() => handleGenerateStudioContent('assets')}
              onUpdateProject={(updater, log) => updateActiveProject(updater, log)}
              onJumpToShot={(shotId) => {
                setFocusedShotId(shotId);
                setStoryboardSceneFilter('all');
                setActiveView('storyboard');
              }}
            />
          )}

          {studioMode === 'pro' && activeView === 'story' && (
            <StoryScenesWorkspace
              project={activeProject}
              genBusy={genBusyKind === 'story_scenes'}
              onGenerateStoryScenes={() => handleGenerateStudioContent('story_scenes')}
              onUpdateProject={(updater, log) => updateActiveProject(updater, log)}
              onRunSkill={(skillId, useGemini) => handleRunSkill(skillId, useGemini)}
              onJumpToSceneShots={(sceneId) => {
                setStoryboardSceneFilter(sceneId);
                setActiveView('storyboard');
              }}
            />
          )}

          {studioMode === 'pro' && activeView === 'storyboard' && (
            <StoryboardShotsWorkspace
              project={activeProject}
              initialSceneFilter={storyboardSceneFilter}
              initialShotId={focusedShotId}
              genBusy={genBusyKind === 'storyboard_shots'}
              mediaJobs={mediaJobs}
              mediaConfig={mediaConfig}
              onGenerateMedia={handleSubmitMedia}
              onGenerateShots={(scene) => handleGenerateStudioContent('storyboard_shots', scene)}
              onUpdateProject={(updater, log) => updateActiveProject(updater, log)}
              onRunSkill={(skillId, useGemini, shot) => handleRunSkill(skillId, useGemini, shot)}
              onOpenPromptStudio={(shotId) => {
                setFocusedShotId(shotId);
                setActiveView('prompts');
              }}
            />
          )}

          {studioMode === 'pro' && activeView === 'prompts' && (
            <PromptWorkspace
              project={activeProject}
              initialShotId={focusedShotId}
              mediaJobs={mediaJobs}
              mediaConfig={mediaConfig}
              onGenerateMedia={handleSubmitMedia}
              onUpdateProject={(updater, log) => updateActiveProject(updater, log)}
              onExportMarkdown={(providerId) => handleExportMarkdown(providerId)}
              onExportJSON={handleExportJSON}
              onNotify={(msg) => notify(msg)}
            />
          )}

          {studioMode === 'pro' && activeView === 'qa' && (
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
              workspaceDir={workspaceDir}
              llmStore={llmStore}
              agyStatus={agyStatus}
              onChangeWorkspaceDir={handleChangeWorkspaceDir}
              onSaveLlmStore={async (nextStore) => {
                const saved = await saveLlmStore(nextStore);
                setLlmStore(saved);
              }}
              onRefreshAgyStatus={async () => {
                const st = await probeAgyStatus();
                setAgyStatus(st);
              }}
              onUpdateSkills={setSkills}
              onTestSkill={(skillId) => handleRunSkill(skillId, false)}
              onExportJSON={handleExportJSON}
              onExportMarkdown={() => handleExportMarkdown('universal')}
              onImportJSON={handleImportJSON}
              onResetDemoData={handleResetDemo}
            />
          )}
            </motion.div>
          </AnimatePresence>
        </main>
      </div>

      <SkillProposalModal
        proposal={activeProposal}
        onClose={() => setActiveProposal(null)}
        onApply={handleApplySkillProposal}
      />

      <StudioGenerationModal
        preview={genPreview}
        onClose={() => setGenPreview(null)}
        onConfirm={handleConfirmGeneration}
      />

      <NewProjectModal
        open={newProjectOpen}
        onClose={() => setNewProjectOpen(false)}
        onCreate={(created) => {
          setProjects((prev) => [created, ...prev]);
          setActiveProjectId(created.id);
          setActiveView('overview');
          notify(`已创建项目《${created.title}》，现在可完善 Project Bible 并建档视觉资产。`);
          if (storageAdapter.isDesktop() && canvasStatus?.running) {
            void handleSyncToCanvas(created);
          }
        }}
      />

      {/* Top-down pull-down Infinite Canvas Drawer */}
      <AnimatePresence>
        {canvasOpen && canvasStatus?.url && (
          <motion.div
            key="yoyo-canvas-drawer"
            initial={{ y: '-100%', opacity: 0.96 }}
            animate={{ y: 0, opacity: 1 }}
            exit={{ y: '-100%', opacity: 0.96 }}
            transition={{ type: 'spring', stiffness: 320, damping: 32 }}
            className="fixed top-14 inset-x-0 bottom-0 z-20 bg-white border-t border-[#E2E8F0] shadow-2xl"
          >
            <iframe
              ref={canvasIframeRef}
              title="YoYo无限画布"
              src={`${canvasStatus.url}/?embed=1${
                activeProject.canvasBinding?.canvasProjectId
                  ? `&project=${encodeURIComponent(activeProject.canvasBinding.canvasProjectId)}`
                  : ''
              }${
                canvasFocusNodeId
                  ? `&focus=${encodeURIComponent(canvasFocusNodeId)}`
                  : ''
              }`}
              className="w-full h-full border-0"
            />
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
