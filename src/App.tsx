import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import type {
  AIModelConfig,
  AIPrepProposal,
  AISceneBreakdownProposal,
  AIShotStoryboardProposal,
  Asset,
  CharacterProfile,
  Episode,
  MediaConfig,
  MediaGenerationJob,
  MemoryProposal,
  MountPointGapReport,
  Project,
  QAIssue,
  RoutingTags,
  Scene,
  Shot,
  ShotTake,
  SkillCartridge,
  SkillProposal,
  StoryData,
  UnfreezeRecord,
  VisualConstitution,
  WorkspaceView,
} from './types/studio';
import { INITIAL_SEED_PROJECTS } from './data/seedProjects';
import {
  OFFICIAL_CARTRIDGES,
  getCartridgeById,
  resolveProjectCartridge,
} from './packages/cartridgeRegistry';
import { buildToneProposalsFromRouting, synthesizeRoutingSheet } from './machine/routingEngine';
import {
  evaluateGreenlightGate,
  evaluateWritersRoomGate,
  insertOrSwapProjectCartridge,
  unfreezeLockedItem,
} from './machine/greenlightGate';
import {
  assembleContinuitySheet,
  commitMemoryProposal,
  extractEpisodeSettleProposals,
  rejectMemoryProposal,
} from './machine/memoryEngine';
import {
  applySkillProposalWithWhitelist,
  assembleExpertSystemPrompt,
  buildProjectedSkillContext,
  generateDeterministicExpertProposal,
  hydrateExpertsWithRedlines,
  type ExpertMethodOverride,
} from './machine/skillRuntime';
import {
  compileMinimaxH3Prompt,
  compileShotPrompt,
  createMockGenerationJob,
  deriveNegativeConstraints,
  extractKelvinTokens,
  getProviderAdapter,
  hasUntranslatedH3Chinese,
  isPromptStale,
} from './machine/compileEngine';
import {
  applyConfirmedQAFix,
  evaluateAndRecordTakeReview,
  runGovernanceQA,
  writeCheckpoint,
} from './machine/governanceEngine';
import {
  exportProductionPackageMarkdown,
  exportProjectCompletePackageMarkdown,
  exportProjectJSON,
  parseAndMigrateProjectJSON,
} from './machine/exportEngine';
import {
  applyWritersRoomPrepToProject,
  DEFAULT_AI_MODEL_CONFIG,
  inspectAssetImageWithAI,
  materializeAssetsFromPrepDraft,
  requestAIContinuityQA,
  requestAIPrepProposal,
  requestAISceneBreakdown,
  requestAIShotStoryboard,
  runEpisodeStoryboardBatch,
  executeSkillWithAI,
  translateShotsToMinimaxH3En,
} from './machine/aiGeneratorClient';
import {
  applyAssetImageReplacement,
  lockAssetWithGate,
} from './machine/assetVisionEngine';
import {
  finalizeEpisodeStructureAndLedger,
  markStateLineAsDesignWhiteSpace,
  resolveDefaultShotLedgerRefs,
  syncEpisodeStateLedger,
} from './machine/structureEngine';
import {
  DEFAULT_LLM_STORE,
  getLlmStore,
  probeAgyStatus,
  saveLlmStore,
  type AgyStatus,
  type LlmConfigStore,
} from './lib/llmClient';
import { DEFAULT_MEDIA_CONFIG, mediaClient } from './lib/mediaClient';
import { resolveAssetUrl, storageAdapter } from './lib/storageAdapter';
import {
  pickRegeneratedAssetCandidate,
  yoyoCanvasClient,
  type CanvasCandidate,
  type CanvasStatus,
} from './lib/yoyoCanvasClient';

import { Sidebar } from './components/Sidebar';
import { TopBar } from './components/TopBar';
import { ProjectsWorkspace } from './components/ProjectsWorkspace';
import { PrepGateWorkspace } from './components/PrepGateWorkspace';
import { AssetCenter } from './components/AssetCenter';
import { MemoryLedgerWorkspace } from './components/MemoryLedgerWorkspace';
import { EpisodeScenesWorkspace } from './components/EpisodeScenesWorkspace';
import { StoryboardShotsWorkspace } from './components/StoryboardShotsWorkspace';
import { PromptWorkspace } from './components/PromptWorkspace';
import { QACenter } from './components/QACenter';
import { CartridgeWorkshopWorkspace } from './components/CartridgeWorkshopWorkspace';
import { UserGuideWorkspace } from './components/UserGuideWorkspace';
import { SettingsExtensions } from './components/SettingsExtensions';
import { NewProjectModal } from './components/NewProjectModal';
import { SkillProposalModal } from './components/SkillProposalModal';
import { SimpleStudioView, type SimpleOneClickInput } from './components/SimpleStudioView';
import {
  composePrepInput,
  getActiveShotVideoTake,
  loadStudioMode,
  resolveSimpleStoryInputs,
  saveStudioMode,
  type StudioMode,
} from './lib/simpleModeHelpers';

const STORAGE_KEY_PROJECTS = 'ai_video_director_studio_v1_1_projects';
const STORAGE_KEY_EXPERT_OVERRIDES = 'ai_video_director_studio_v1_1_expert_overrides';
const STORAGE_KEY_USER_POUCH = 'ai_video_director_studio_v1_3_user_pouch';
const STORAGE_KEY_MOUNT_GAPS = 'ai_video_director_studio_v1_3_mount_gaps';
const STORAGE_KEY_AI_MODEL = 'ai_video_director_studio_v1_3_ai_model';

function loadAIModelConfig(): AIModelConfig {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_AI_MODEL);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<AIModelConfig>;
      if (
        (parsed.provider === 'agy' ||
          parsed.provider === 'openai' ||
          parsed.provider === 'anthropic') &&
        typeof parsed.model === 'string'
      ) {
        const baseUrl =
          parsed.provider !== 'agy' && typeof parsed.baseUrl === 'string' && parsed.baseUrl.trim()
            ? parsed.baseUrl.trim()
            : undefined;
        return baseUrl
          ? { provider: parsed.provider, model: parsed.model, baseUrl }
          : { provider: parsed.provider, model: parsed.model };
      }
    }
  } catch {
    // Fallback to default
  }
  return DEFAULT_AI_MODEL_CONFIG;
}

type ExpertOverridesByCartridge = Record<string, Record<string, ExpertMethodOverride>>;

function loadInitialProjects(): Project[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_PROJECTS);
    if (raw) {
      const parsed = JSON.parse(raw) as Project[];
      if (Array.isArray(parsed) && parsed.length > 0 && parsed[0].schemaVersion === '1.1') {
        return parsed.map((proj) => {
          if (proj.cartridgeId === null) {
            return { ...proj, cartridgeVersion: null };
          }
          if (!proj.cartridgeVersion || !proj.pinnedCartridgeSnapshot) {
            const fallback = getCartridgeById(proj.cartridgeId);
            return {
              ...proj,
              cartridgeVersion: proj.cartridgeVersion ?? fallback.manifest.version,
              pinnedCartridgeSnapshot:
                proj.pinnedCartridgeSnapshot ?? JSON.parse(JSON.stringify(fallback)),
            };
          }
          return proj;
        });
      }
    }
  } catch {
    // Fallback to clean seeds
  }
  return INITIAL_SEED_PROJECTS;
}

function loadUserPouch(): SkillCartridge[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_USER_POUCH);
    if (raw) {
      const parsed = JSON.parse(raw) as SkillCartridge[];
      if (Array.isArray(parsed)) return parsed;
    }
  } catch {
    // Fallback
  }
  return [];
}

function loadMountPointGaps(): MountPointGapReport[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_MOUNT_GAPS);
    if (raw) {
      const parsed = JSON.parse(raw) as MountPointGapReport[];
      if (Array.isArray(parsed)) return parsed;
    }
  } catch {
    // Fallback
  }
  return [];
}

function loadExpertOverrides(): ExpertOverridesByCartridge {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_EXPERT_OVERRIDES);
    if (raw) {
      const parsed = JSON.parse(raw) as ExpertOverridesByCartridge;
      if (parsed && typeof parsed === 'object') return parsed;
    }
  } catch {
    // Fallback
  }
  return {};
}

function triggerFileDownload(filename: string, content: string, mimeType: string) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export default function App() {
  const [projects, setProjects] = useState<Project[]>(() => loadInitialProjects());
  const [activeProjectId, setActiveProjectId] = useState<string>(
    () => loadInitialProjects()[0]?.id ?? INITIAL_SEED_PROJECTS[0].id
  );
  const activeProject = useMemo(
    () => projects.find((p) => p.id === activeProjectId) ?? projects[0],
    [projects, activeProjectId]
  );
  const [studioMode, setStudioMode] = useState<StudioMode>(() => loadStudioMode());
  const [activeView, setActiveView] = useState<WorkspaceView>('prep');
  const [simplePipelineBusy, setSimplePipelineBusy] = useState(false);
  const [simplePipelineProgress, setSimplePipelineProgress] = useState('');
  const [translatingH3, setTranslatingH3] = useState(false);
  const h3TranslationPromiseRef = useRef<Promise<Project | null> | null>(null);
  const [selectedShotId, setSelectedShotId] = useState<string>('');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [newProjectOpen, setNewProjectOpen] = useState(false);

  const [userPouchCartridges, setUserPouchCartridges] = useState<SkillCartridge[]>(() =>
    loadUserPouch()
  );
  const [mountPointGaps, setMountPointGaps] = useState<MountPointGapReport[]>(() =>
    loadMountPointGaps()
  );
  const [expertOverrides, setExpertOverrides] = useState<ExpertOverridesByCartridge>(() =>
    loadExpertOverrides()
  );
  const [activeProposal, setActiveProposal] = useState<SkillProposal | null>(null);
  const [isSkillRunning, setIsSkillRunning] = useState(false);
  const [isAIPrepRunning, setIsAIPrepRunning] = useState(false);
  const [aiPrepError, setAiPrepError] = useState<string | null>(null);
  const [isAIScenesRunning, setIsAIScenesRunning] = useState(false);
  const [aiScenesError, setAiScenesError] = useState<string | null>(null);
  const [isAIShotsRunning, setIsAIShotsRunning] = useState(false);
  const [aiShotsError, setAiShotsError] = useState<string | null>(null);
  const [isAIQARunning, setIsAIQARunning] = useState(false);
  const [aiQAError, setAiQAError] = useState<string | null>(null);
  const [aiModelConfig, setAiModelConfig] = useState<AIModelConfig>(() => loadAIModelConfig());
  const [workspaceDir, setWorkspaceDir] = useState<string | null>(null);
  const [llmStore, setLlmStore] = useState<LlmConfigStore>(DEFAULT_LLM_STORE);
  const [agyStatus, setAgyStatus] = useState<AgyStatus | null>(null);
  const [mediaConfig, setMediaConfig] = useState<MediaConfig>(DEFAULT_MEDIA_CONFIG);
  const [mediaJobs, setMediaJobs] = useState<MediaGenerationJob[]>([]);
  const handledMediaJobsRef = useRef<Set<string>>(new Set());
  const [canvasOpen, setCanvasOpen] = useState(false);
  const [canvasStatus, setCanvasStatus] = useState<CanvasStatus | null>(null);
  const [canvasBusy, setCanvasBusy] = useState(false);
  const [canvasGeneratingAssetIds, setCanvasGeneratingAssetIds] = useState<Set<string>>(() => new Set());
  const [canvasGeneratingShotIds, setCanvasGeneratingShotIds] = useState<Set<string>>(() => new Set());
  const [canvasCandidates, setCanvasCandidates] = useState<Record<string, CanvasCandidate[]>>({});
  const canvasCandidatesRef = useRef<Record<string, CanvasCandidate[]>>({});
  const pendingReplaceAssetsRef = useRef<Map<string, Set<string>>>(new Map());
  const inFlightAssetTriggerRef = useRef<Set<string>>(new Set());
  const canvasIframeRef = useRef<HTMLIFrameElement | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  useEffect(() => {
    saveStudioMode(studioMode);
  }, [studioMode]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY_PROJECTS, JSON.stringify(projects));
    } catch {
      // Ignore quota errors
    }
  }, [projects]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY_USER_POUCH, JSON.stringify(userPouchCartridges));
    } catch {
      // Ignore quota errors
    }
  }, [userPouchCartridges]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY_MOUNT_GAPS, JSON.stringify(mountPointGaps));
    } catch {
      // Ignore quota errors
    }
  }, [mountPointGaps]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY_EXPERT_OVERRIDES, JSON.stringify(expertOverrides));
    } catch {
      // Ignore quota errors
    }
  }, [expertOverrides]);

  useEffect(() => {
    try {
      const persisted: Pick<AIModelConfig, 'provider' | 'model' | 'baseUrl'> = {
        provider: aiModelConfig.provider,
        model: aiModelConfig.model,
        ...(aiModelConfig.provider !== 'agy' && aiModelConfig.provider !== 'gemini' && aiModelConfig.baseUrl?.trim()
          ? { baseUrl: aiModelConfig.baseUrl.trim() }
          : {}),
      };
      localStorage.setItem(STORAGE_KEY_AI_MODEL, JSON.stringify(persisted));
    } catch {
      // Ignore quota errors
    }
  }, [aiModelConfig.provider, aiModelConfig.model, aiModelConfig.baseUrl]);

  const showToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => {
      setToast((prev) => (prev === msg ? null : prev));
    }, 3400);
  };

  useEffect(() => {
    if (!storageAdapter.isDesktop()) return;
    let cancelled = false;
    void (async () => {
      try {
        const [dir, store, agy, mCfg, cStatus] = await Promise.all([
          storageAdapter.getWorkspaceDir().catch(() => null),
          getLlmStore().catch(() => DEFAULT_LLM_STORE),
          probeAgyStatus().catch(() => null),
          mediaClient.getConfig().catch(() => DEFAULT_MEDIA_CONFIG),
          yoyoCanvasClient.getStatus().catch(() => null),
        ]);
        if (cancelled) return;
        if (dir) setWorkspaceDir(dir);
        setLlmStore(store);
        setAgyStatus(agy);
        setMediaConfig(mCfg);
        if (cStatus) setCanvasStatus(cStatus);
      } catch {
        // ignore desktop startup errors
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const hasPendingMediaJobs = useMemo(
    () => mediaJobs.some((j) => j.status === 'queued' || j.status === 'claimed' || j.status === 'running'),
    [mediaJobs]
  );

  const generatingAssetIds = useMemo(
    () =>
      new Set([
        ...canvasGeneratingAssetIds,
        ...mediaJobs
          .filter(
            (j) =>
              j.targetType === 'asset' &&
              (j.status === 'queued' || j.status === 'claimed' || j.status === 'running')
          )
          .map((j) => j.targetId),
      ]),
    [mediaJobs, canvasGeneratingAssetIds]
  );

  const generatingShotIds = useMemo(
    () =>
      new Set([
        ...canvasGeneratingShotIds,
        ...mediaJobs
          .filter(
            (j) =>
              j.targetType === 'shot' &&
              (j.status === 'queued' || j.status === 'claimed' || j.status === 'running')
          )
          .map((j) => j.targetId),
      ]),
    [mediaJobs, canvasGeneratingShotIds]
  );

  const pullAndSyncCanvas = async (targetProject: Project) => {
    const res = await yoyoCanvasClient.pullCanvasResults(targetProject, workspaceDir);
    canvasCandidatesRef.current = res.assetCandidates;
    setCanvasCandidates(res.assetCandidates);
    setCanvasGeneratingAssetIds(new Set(res.generatingAssetIds));
    setCanvasGeneratingShotIds(new Set(res.generatingShotIds));

    let nextProj = res.project;
    let adoptedCount = 0;
    const stillGenerating = new Set(res.generatingAssetIds);

    for (const [assetId, knownBefore] of Array.from(pendingReplaceAssetsRef.current.entries())) {
      if (!nextProj.assets.some((a) => a.id === assetId)) continue;
      if (inFlightAssetTriggerRef.current.has(assetId) || stillGenerating.has(assetId)) continue;
      pendingReplaceAssetsRef.current.delete(assetId);
      const freshCandidate = pickRegeneratedAssetCandidate(
        res.assetCandidates[assetId] ?? [],
        knownBefore
      );
      if (freshCandidate) {
        try {
          nextProj = await yoyoCanvasClient.adoptAssetCandidate(
            nextProj,
            assetId,
            freshCandidate,
            workspaceDir,
            true,
            { preserveStatus: true }
          );
          adoptedCount += 1;
        } catch {
          // Keep existing reference image if import fails
        }
      }
    }

    if (res.importedAssetsCount > 0 || res.importedShotsCount > 0 || adoptedCount > 0) {
      const updatedAssetsById = new Map(nextProj.assets.map((a) => [a.id, a]));
      const updatedEpisodesById = new Map(nextProj.episodes.map((ep) => [ep.id, ep]));
      setProjects((prev) =>
        prev.map((p) => {
          if (p.id !== nextProj.id) return p;
          return {
            ...p,
            canvasBinding: nextProj.canvasBinding ?? p.canvasBinding,
            assets: p.assets.map((a) => {
              const pulled = updatedAssetsById.get(a.id);
              if (!pulled) return a;
              const pulledChanged =
                pulled.referenceStorageKey !== targetProject.assets.find((x) => x.id === a.id)?.referenceStorageKey ||
                pulled.referenceImageUrl !== targetProject.assets.find((x) => x.id === a.id)?.referenceImageUrl ||
                pulled.version !== targetProject.assets.find((x) => x.id === a.id)?.version;
              return pulledChanged ? { ...a, ...pulled } : a;
            }),
            episodes: p.episodes.map((ep) => {
              const pulledEp = updatedEpisodesById.get(ep.id);
              if (!pulledEp || res.importedShotsCount === 0) return ep;
              const pulledShotMap = new Map(pulledEp.shots.map((sh) => [sh.id, sh]));
              return {
                ...ep,
                takes: pulledEp.takes,
                shots: ep.shots.map((sh) => {
                  const pulledSh = pulledShotMap.get(sh.id);
                  return pulledSh?.selectedTakeNodeId && pulledSh.selectedTakeNodeId !== sh.selectedTakeNodeId
                    ? { ...sh, selectedTakeNodeId: pulledSh.selectedTakeNodeId }
                    : sh;
                }),
              };
            }),
          };
        })
      );
      if (adoptedCount > 0) {
        showToast(
          adoptedCount === 1
            ? '已自动更新重生成参考图（可在画布抽卡区切回历史版本）。'
            : `已自动更新 ${adoptedCount} 项重生成参考图（可在画布抽卡区切回历史版本）。`
        );
      }
    }
    return { res, project: nextProj, adoptedCount };
  };

  useEffect(() => {
    if (!storageAdapter.isDesktop() || !canvasStatus?.running) return;
    if (!activeProject?.canvasBinding?.canvasProjectId) {
      canvasCandidatesRef.current = {};
      setCanvasCandidates({});
      return;
    }
    let cancelled = false;
    void pullAndSyncCanvas(activeProject).catch(() => {
      if (!cancelled) {
        // ignore initial pull errors
      }
    });
    return () => {
      cancelled = true;
    };
  }, [activeProject?.id, activeProject?.canvasBinding?.canvasProjectId, canvasStatus?.running, workspaceDir]);

  useEffect(() => {
    const hasCanvasActive =
      canvasGeneratingAssetIds.size > 0 ||
      canvasGeneratingShotIds.size > 0 ||
      pendingReplaceAssetsRef.current.size > 0 ||
      canvasOpen;
    if (!storageAdapter.isDesktop() || !canvasStatus?.running || !hasCanvasActive) return;
    if (!activeProject.canvasBinding?.canvasProjectId) return;
    const timer = window.setInterval(async () => {
      try {
        await pullAndSyncCanvas(activeProject);
      } catch {
        // ignore transient poll error
      }
    }, 3000);
    return () => window.clearInterval(timer);
  }, [
    canvasOpen,
    canvasStatus?.running,
    canvasGeneratingAssetIds.size,
    canvasGeneratingShotIds.size,
    activeProject,
    workspaceDir,
  ]);

  useEffect(() => {
    if (!storageAdapter.isDesktop() || !hasPendingMediaJobs) return;
    const timer = window.setInterval(async () => {
      try {
        const latest = await mediaClient.listJobs();
        setMediaJobs(latest);
        for (const job of latest) {
          if (handledMediaJobsRef.current.has(job.jobId)) continue;
          if (job.status === 'succeeded' && job.outputStorageKey) {
            handledMediaJobsRef.current.add(job.jobId);
            const resolvedUrl = resolveAssetUrl(job.outputStorageKey, workspaceDir ?? '');
            const nowIso = new Date().toISOString();
            setProjects((prev) =>
              prev.map((proj) => {
                if (proj.id !== job.projectId) return proj;
                if (job.targetType === 'asset') {
                  return {
                    ...proj,
                    updatedAt: nowIso,
                    assets: proj.assets.map((a) =>
                      a.id === job.targetId
                        ? {
                            ...applyAssetImageReplacement(
                              a,
                              resolvedUrl,
                              job.outputStorageKey ?? undefined,
                              nowIso
                            ),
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
                          }
                        : a
                    ),
                  };
                }
                return {
                  ...proj,
                  updatedAt: nowIso,
                  episodes: proj.episodes.map((ep) => {
                    const hasShot = ep.shots.some((sh) => sh.id === job.targetId);
                    if (!hasShot) return ep;
                    const targetShot = ep.shots.find((sh) => sh.id === job.targetId)!;
                    const nextShots =
                      job.kind === 'image'
                        ? ep.shots.map((sh) =>
                            sh.id === job.targetId
                              ? {
                                  ...sh,
                                  keyframeUrl: resolvedUrl,
                                  keyframeStorageKey: job.outputStorageKey ?? undefined,
                                }
                              : sh
                          )
                        : ep.shots;
                    const nextTakes =
                      job.kind === 'video'
                        ? [
                            ...ep.takes,
                            {
                              id: `take-${job.jobId}`,
                              shotId: job.targetId,
                              takeNumber:
                                ep.takes.filter((t) => t.shotId === job.targetId).length + 1,
                              providerId: job.engine,
                              videoUrl: resolvedUrl,
                              storageKey: job.outputStorageKey ?? undefined,
                              kind: 'video' as const,
                              mediaNote: `${job.engine} 生成视频 ${job.outputFileName ?? ''}`.trim(),
                              axisObserved: targetShot.axisSide,
                              eyelineObserved: targetShot.eyelineDirection,
                              paletteAligned: true,
                              assetConsistent: true,
                              reviewStatus: 'pending' as const,
                              createdAt: nowIso,
                            },
                          ]
                        : ep.takes;
                    return { ...ep, shots: nextShots, takes: nextTakes };
                  }),
                };
              })
            );
            showToast(`${job.kind === 'video' ? '视频' : '图片'}生成完成并已自动回填！`);
          } else if (job.status === 'failed') {
            handledMediaJobsRef.current.add(job.jobId);
            showToast(job.error || '媒体生成任务失败');
          }
        }
      } catch {
        // ignore transient poll error
      }
    }, 2500);
    return () => window.clearInterval(timer);
  }, [hasPendingMediaJobs, workspaceDir]);

  const allPouchCartridges = useMemo(
    () => [...OFFICIAL_CARTRIDGES, ...userPouchCartridges],
    [userPouchCartridges]
  );

  const publishedCartridges = useMemo(
    () => allPouchCartridges.filter((c) => c.manifest.published),
    [allPouchCartridges]
  );

  const activeCartridge = useMemo(
    () => resolveProjectCartridge(activeProject, allPouchCartridges),
    [activeProject, allPouchCartridges]
  );

  // PRD 4.2 & 5.3 Load-time Redline Enforcement: always overwrite redlines from pinned cartridge at runtime
  const { experts: hydratedExperts, redlineTamperDetected } = useMemo(() => {
    if (!activeCartridge) {
      return { experts: [], redlineTamperDetected: [] as string[] };
    }
    return hydrateExpertsWithRedlines(
      activeCartridge,
      expertOverrides[activeCartridge.manifest.id]
    );
  }, [activeCartridge, expertOverrides]);

  const activeEpisode: Episode = useMemo(
    () =>
      activeProject.episodes.find((ep) => ep.id === activeProject.activeEpisodeId) ??
      activeProject.episodes[0],
    [activeProject]
  );

  const activeShot: Shot | undefined = useMemo(
    () =>
      activeEpisode?.shots.find((s) => s.id === selectedShotId) ??
      activeEpisode?.shots[0],
    [activeEpisode, selectedShotId]
  );

  useEffect(() => {
    setAiPrepError(null);
    setAiScenesError(null);
    setAiShotsError(null);
    setAiQAError(null);
  }, [activeProject.id, activeProject.activeEpisodeId]);

  const mutateActiveProject = (updater: (proj: Project) => Project, runQAAfter = false) => {
    setProjects((prev) =>
      prev.map((p) => {
        if (p.id !== activeProject.id) return p;
        const next = updater(p);
        if (runQAAfter) {
          const cart = resolveProjectCartridge(next, allPouchCartridges);
          return { ...next, qaIssues: runGovernanceQA(next, cart) };
        }
        return next;
      })
    );
  };

  // ---------- Project CRUD (with Pinned Snapshot & Bare Machine Mode PRD 5.1 & 6.1) ----------
  const handleCreateProject = (input: {
    title: string;
    englishTitle: string;
    synopsis: string;
    cartridgeId: string | null;
    aspectRatio: Project['aspectRatio'];
    targetDurationSec: number;
    stylePlaybook?: import('./types/studio').StylePlaybook;
  }) => {
    const cartridge = input.cartridgeId
      ? publishedCartridges.find((c) => c.manifest.id === input.cartridgeId) ??
        getCartridgeById(input.cartridgeId, userPouchCartridges)
      : null;
    const now = new Date().toISOString();

    const routingTags: RoutingTags = cartridge
      ? {
          genrePrimary: cartridge.routing.genreDim[0].value,
          emotionPrimary: cartridge.routing.emotionDim[0].value,
          formatPrimary: cartridge.routing.formatDim[0].value,
          constraintTags: cartridge.routing.constraintDim[0]
            ? [cartridge.routing.constraintDim[0].value]
            : [],
          confidence: 'high',
          userConfirmed: true,
        }
      : {
          genrePrimary: '',
          emotionPrimary: '',
          formatPrimary: '',
          constraintTags: [],
          confidence: 'low',
          userConfirmed: false,
        };

    const routingSheet = cartridge
      ? synthesizeRoutingSheet(routingTags, cartridge)
      : {
          generatedAt: now,
          tagsSnapshot: routingTags,
          lightingDirection: '（裸机未插带：待插带后路由裁决）',
          cameraDirection: '（裸机未插带：待插带后路由裁决）',
          scaleAndPacingDirection: '（裸机未插带：待插带后路由裁决）',
          activeVetoes: [],
          resolutions: [],
        };

    const toneOptions = cartridge
      ? buildToneProposalsFromRouting(routingSheet, cartridge, input.targetDurationSec)
      : [];

    const created: Project = {
      id: `proj-${Date.now().toString(36)}`,
      schemaVersion: '1.1',
      cartridgeId: cartridge ? cartridge.manifest.id : null,
      cartridgeVersion: cartridge ? cartridge.manifest.version : null,
      pinnedCartridgeSnapshot: cartridge ? JSON.parse(JSON.stringify(cartridge)) : undefined,
      title: input.title,
      englishTitle: input.englishTitle,
      synopsis: input.synopsis,
      targetDurationSec: input.targetDurationSec,
      aspectRatio: input.aspectRatio,
      status: '筹备中',
      currentStage: cartridge ? 'routing' : 'cartridge_insert',
      activeEpisodeId: 'EP-01',
      createdAt: now,
      updatedAt: now,
      routingTags,
      routingSheet,
      toneOptions,
      selectedToneId: toneOptions[0]?.id ?? '',
      selectedToneLocked: false,
      visualConstitution: {
        coreTheme: input.synopsis.slice(0, 60),
        toneAndPacing: cartridge ? routingSheet.scaleAndPacingDirection : '',
        visualGrammar: cartridge ? routingSheet.cameraDirection : '',
        colorScript: cartridge ? routingSheet.lightingDirection : '',
        lightingRatio: '4:1',
        colorTempSpec: '3200K / 5600K',
        focalLengthSpec: '35mm / 50mm',
        lightingRules: cartridge ? routingSheet.lightingDirection : '',
        cameraRules: cartridge ? routingSheet.cameraDirection : '',
        continuityRules: '严格保持已定版主体外观、道具与轴线连贯',
        globalLocks: {
          musicPolicy: 'none_na',
          musicDefaultCue: 'N/A',
          lightingBaseline: cartridge ? routingSheet.lightingDirection : '物理实景光源与主光方向锁定',
          colorTempQuota: extractKelvinTokens('3200K / 5600K'),
        },
        locked: false,
        keyDecisions: [],
      },
      characterProfiles: [],
      assets: [],
      story: {
        logline: input.synopsis,
        synopsis: input.synopsis,
        themeStatement: '',
        beats: [],
      },
      memory: {
        facts: [],
        appearances: [],
        rejections: [],
        pendingProposals: [],
      },
      unfreezeRecords: [],
      checkpoints: [],
      checkpointHistory: [],
      typeExtensions: {},
      episodes: [
        {
          id: 'EP-01',
          order: 1,
          title: '第 1 集',
          inputScript: '',
          castAssetIds: [],
          castConfirmed: false,
          scenes: [],
          shots: [],
          takes: [],
          stageRevisions: {},
          settled: false,
          typeExtensions: {},
        },
      ],
      qaIssues: [],
      skillHistory: [],
      mockJobs: [],
      ...(input.stylePlaybook ? { stylePlaybook: input.stylePlaybook } : {}),
      activityLog: [
        {
          id: `act-${Date.now().toString(36)}`,
          timestamp: now,
          actor: '创作者',
          category: 'project',
          summary: cartridge
            ? `立项《${input.title}》，从收纳包插入并钉死「${cartridge.manifest.name} v${cartridge.manifest.version}」。`
            : `立项《${input.title}》（裸机立项模式：暂未插带，待筹备期从收纳包补插卡带）。`,
        },
      ],
    };
    created.qaIssues = runGovernanceQA(created, cartridge);
    setProjects((prev) => [created, ...prev]);
    setActiveProjectId(created.id);
    setActiveView('prep');
    showToast(
      cartridge
        ? `已创建项目《${created.title}》并钉死「${cartridge.manifest.name} v${cartridge.manifest.version}」。`
        : `已以裸机模式创建项目《${created.title}》，请在筹备期从收纳包补插卡带。`
    );
    return created;
  };

  const handleDeleteProject = (projectId: string, fullDelete = false) => {
    if (projects.length <= 1) return;
    const target = projects.find((p) => p.id === projectId);
    const remaining = projects.filter((p) => p.id !== projectId);
    setProjects(remaining);
    if (activeProjectId === projectId) {
      setActiveProjectId(remaining[0].id);
    }
    if (!fullDelete) {
      showToast('已删除该项目。');
      return;
    }
    void (async () => {
      const errors: string[] = [];
      try {
        await storageAdapter.deleteProject(projectId);
      } catch (err) {
        errors.push(err instanceof Error ? err.message : '本地目录清理失败');
      }
      const canvasProjectId = target?.canvasBinding?.canvasProjectId;
      if (storageAdapter.isDesktop() && canvasProjectId) {
        try {
          const status = await yoyoCanvasClient.getStatus();
          if (status.running) {
            await yoyoCanvasClient.action('deleteProject', { id: canvasProjectId });
          }
        } catch (err) {
          errors.push(err instanceof Error ? err.message : '画布数据清理失败');
        }
      }
      if (errors.length > 0) {
        showToast(`项目已移除，但部分全量清理未完成：${errors.join('；')}`);
      } else {
        showToast('已全量删除该项目及其本地与画布数据。');
      }
    })();
  };

  // ---------- Prep, Routing, Visual Constitution, Greenlight Gate & Unfreeze ----------
  const handleUpdateRoutingTags = (tags: RoutingTags) => {
    if (!activeCartridge) return;
    mutateActiveProject((p) => {
      const sheet = synthesizeRoutingSheet(tags, activeCartridge);
      const toneOptions = buildToneProposalsFromRouting(
        sheet,
        activeCartridge,
        p.targetDurationSec
      );
      return {
        ...p,
        routingTags: tags,
        routingSheet: sheet,
        toneOptions,
        updatedAt: new Date().toISOString(),
      };
    }, true);
  };

  const handleLockTone = () => {
    mutateActiveProject((p) => {
      const next = writeCheckpoint(
        { ...p, selectedToneLocked: true },
        {
          stageId: 'tone_direction',
          status: 'completed',
          completedUnits: [p.selectedToneId],
          humanApproved: true,
          notes: '人工拍板锁定项目定调方向',
        }
      );
      return next;
    }, true);
    showToast('已由人工锁定项目定调方向并写入检查点。');
  };

  const handleLockVisualConstitution = () => {
    const now = new Date().toISOString();
    const candidate: Project = {
      ...activeProject,
      visualConstitution: {
        ...activeProject.visualConstitution,
        locked: true,
        confirmedAt: now,
      },
    };
    const writersGate = evaluateWritersRoomGate(candidate);
    if (!writersGate.passed) {
      showToast(`编剧定版门未通过，已退回：${writersGate.blockers[0]}`);
      return;
    }
    mutateActiveProject((p) => {
      const lockedProj: Project = {
        ...p,
        visualConstitution: {
          ...p.visualConstitution,
          locked: true,
          confirmedAt: now,
        },
      };
      return writeCheckpoint(lockedProj, {
        stageId: 'visual_constitution',
        status: 'completed',
        completedUnits: ['literaryScript', 'themeOneLiner', 'imagerySystem', 'whiteSpaceList', 'colorScript', 'lightingRatio'],
        humanApproved: true,
        notes: '编剧定版三件套与视觉宪法经人工定稿锁定',
      });
    }, true);
    showToast('编剧定版与视觉宪法已定稿锁定（进入只读状态）。');
  };

  const handleApproveGreenlightGate = () => {
    const gate = evaluateGreenlightGate(activeProject);
    if (!gate.passed) {
      showToast(`开机总门未通过：尚缺 ${gate.blockers.length} 项定版。`);
      return;
    }
    mutateActiveProject((p) => {
      const next = writeCheckpoint(
        { ...p, status: '拍摄制作中' },
        {
          stageId: 'greenlight_gate',
          status: 'completed',
          completedUnits: gate.checks.map((c) => c.key),
          humanApproved: true,
          notes: '四项筹备门全绿，正式开机放行拍摄期。',
        }
      );
      return next;
    }, true);
    showToast('开机总门已通过并写入检查点，项目正式进入拍摄期！');
  };

  const handleUnfreezeItem = (params: {
    targetType: Exclude<UnfreezeRecord['targetType'], 'cartridge_swap'>;
    targetId: string;
    targetLabel: string;
    reason: string;
  }) => {
    mutateActiveProject((p) => unfreezeLockedItem(p, params), true);
    showToast(`已正式解冻「${params.targetLabel}」，受影响下游分镜已标过期并记入解冻账本。`);
  };

  const handleInsertOrSwapCartridge = (nextCartridge: SkillCartridge, reason: string) => {
    try {
      mutateActiveProject((p) => insertOrSwapProjectCartridge(p, nextCartridge, reason), true);
      showToast(
        `已完成立项级插带/换带：钉死「${nextCartridge.manifest.name} v${nextCartridge.manifest.version}」并写入审计账本。`
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : '插带/换带失败');
    }
  };

  // ---------- Assets ----------
  const [inspectingAssetIds, setInspectingAssetIds] = useState<Set<string>>(new Set());

  const handleLockAsset = (assetId: string) => {
    let lockError = '';
    mutateActiveProject((p) => {
      const res = lockAssetWithGate(p, assetId);
      if (!res.ok) {
        lockError = res.error || '未通过图定版门校验，禁止定版';
        return p;
      }
      return res.updatedProject;
    }, true);
    if (lockError) {
      showToast(lockError);
    } else {
      showToast('资产已通过图定版门校验并锁定（定版图与视觉事实表已设为唯一事实源）。');
    }
  };

  const handleInspectAssetImage = async (asset: Asset) => {
    setInspectingAssetIds((prev) => new Set([...prev, asset.id]));
    try {
      const result = await inspectAssetImageWithAI({
        project: activeProject,
        asset,
        aiConfig: aiModelConfig,
      });
      const now = new Date().toISOString();
      mutateActiveProject((p) => ({
        ...p,
        updatedAt: now,
        assets: p.assets.map((a) => {
          if (a.id !== asset.id) return a;
          const existingNames = new Set(
            (a.stateVariants ?? []).map((sv) => sv.stateName.trim().toLowerCase())
          );
          const mergedVariants = [
            ...(a.stateVariants ?? []),
            ...result.suggestedStateVariants.filter(
              (sv) => !existingNames.has(sv.stateName.trim().toLowerCase())
            ),
          ];
          return {
            ...a,
            status: result.imageAudit.status === 'passed' ? a.status : '审核中',
            humanConfirmed: result.imageAudit.status === 'passed' ? a.humanConfirmed : false,
            imageAudit: result.imageAudit,
            visualFacts: result.visualFacts,
            ...(mergedVariants.length > 0 ? { stateVariants: mergedVariants } : {}),
            updatedAt: now,
          };
        }),
      }), true);
      showToast(
        result.imageAudit.status === 'passed'
          ? `${asset.code} 图实对账通过，已写入 A2 视觉事实表。`
          : `${asset.code} 图定版门拦截：${result.imageAudit.discrepancies[0] || result.imageAudit.summary}`
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : '资产看图对账失败');
    } finally {
      setInspectingAssetIds((prev) => {
        const next = new Set(prev);
        next.delete(asset.id);
        return next;
      });
    }
  };

  // ---------- Memory & Continuity Sheet ----------
  const handleCommitMemoryProposal = (
    proposalId: string,
    forceReplace = false
  ): string | null => {
    let errorMsg: string | null = null;
    mutateActiveProject((p) => {
      const res = commitMemoryProposal(p, proposalId, { forceReplaceConflict: forceReplace });
      if (!res.ok) {
        errorMsg = res.error || '入账校验未通过';
      }
      const updated = res.updatedProject;
      return {
        ...updated,
        episodes: updated.episodes.map((ep) => ({
          ...ep,
          continuitySheet: assembleContinuitySheet(updated, ep.id),
        })),
      };
    }, true);
    return errorMsg;
  };

  const handleRejectMemoryProposal = (proposalId: string, reason: string) => {
    mutateActiveProject((p) => rejectMemoryProposal(p, proposalId, reason), true);
    showToast('已否决该记忆提案并记入否决账本。');
  };

  const handleAddMemoryProposal = (
    proposal: Omit<MemoryProposal, 'id' | 'status' | 'createdAt'>
  ) => {
    const now = new Date().toISOString();
    mutateActiveProject(
      (p) => ({
        ...p,
        memory: {
          ...p.memory,
          pendingProposals: [
            {
              ...proposal,
              id: `mprop-${Date.now().toString(36)}`,
              status: 'pending',
              createdAt: now,
            },
            ...p.memory.pendingProposals,
          ],
        },
      }),
      true
    );
  };

  // ---------- Episodes & Scenes ----------
  const handleCreateEpisode = (title: string) => {
    const nextOrder = activeProject.episodes.length + 1;
    const newId = `EP-${String(nextOrder).padStart(2, '0')}`;
    mutateActiveProject((p) => {
      const newEp: Episode = {
        id: newId,
        order: nextOrder,
        title,
        inputScript: '',
        castAssetIds: p.assets
          .filter((a) => a.type === 'character')
          .map((a) => a.id),
        castConfirmed: false,
        scenes: [],
        shots: [],
        takes: [],
        stageRevisions: {},
        settled: false,
        typeExtensions: {},
      };
      const withEp = {
        ...p,
        activeEpisodeId: newId,
        episodes: [...p.episodes, newEp],
      };
      newEp.continuitySheet = assembleContinuitySheet(withEp, newId);
      return withEp;
    }, true);
    showToast(`已创建新分集 ${newId}，并自动注入跨集《场记单》。`);
  };

  const handleSettleEpisode = (episodeId: string) => {
    const ep = activeProject.episodes.find((e) => e.id === episodeId);
    if (!ep) return;
    const extracted = extractEpisodeSettleProposals(activeProject, ep);
    const now = new Date().toISOString();
    mutateActiveProject((p) => {
      const settledProj: Project = {
        ...p,
        episodes: p.episodes.map((e) =>
          e.id === episodeId ? { ...e, settled: true, settledAt: now } : e
        ),
        memory: {
          ...p.memory,
          pendingProposals: [...extracted, ...p.memory.pendingProposals],
        },
      };
      return writeCheckpoint(settledProj, {
        stageId: 'episode_settle_deliver',
        episodeId,
        status: 'completed',
        completedUnits: ep.scenes.map((s) => s.id),
        humanApproved: true,
        notes: `${episodeId} 杀青落盘，已抽取 ${extracted.length} 条记忆提案待人工入账。`,
      });
    }, true);
    showToast(`${episodeId} 已杀青落盘，并抽取 ${extracted.length} 条状态提案推送至「记忆与场记单」待确认。`);
  };

  // ---------- Shots, Takes & Dailies Review ----------
  const handleAddShot = (episodeId: string, shot: Shot) => {
    mutateActiveProject((p) => {
      const targetEp = p.episodes.find((e) => e.id === episodeId);
      if (!targetEp) return p;
      const compiled = compileShotPrompt(p, targetEp, shot, activeCartridge);
      const defaultLedgerRefs =
        !shot.stateLedgerRefs?.length && targetEp.stateLedger?.length
          ? resolveDefaultShotLedgerRefs(targetEp, shot.sceneId, shot.linkedAssetIds)
          : shot.stateLedgerRefs;
      const hydratedShot: Shot = {
        ...shot,
        ...(defaultLedgerRefs?.length ? { stateLedgerRefs: defaultLedgerRefs } : {}),
        activePromptVersion: 1,
        promptVersions: [
          {
            id: `pv-${shot.id}-v1`,
            version: 1,
            createdAt: new Date().toISOString(),
            author: '确定性编译器',
            note: '新增镜头自动初始编译',
            sourceHash: compiled.sourceHash,
            isManualOverride: false,
            masterPrompt: compiled.masterPrompt,
            negativeConstraints: compiled.negativeConstraints,
            continuityConstraints: compiled.continuityConstraints,
          },
        ],
      };
      return {
        ...p,
        episodes: p.episodes.map((e) =>
          e.id === episodeId ? { ...e, shots: [...e.shots, hydratedShot] } : e
        ),
      };
    }, true);
  };

  const handleReviewTake = (episodeId: string, takeId: string) => {
    const result = evaluateAndRecordTakeReview(activeProject, activeCartridge, episodeId, takeId);
    mutateActiveProject(() => result.updatedProject, false);
    return {
      status: result.status,
      reasons: result.reasons,
      escalateToHuman: result.escalateToHuman,
    };
  };

  // ---------- Prompts & Mock Provider Jobs ----------
  const handleCompileShot = (episodeId: string, shotId: string) => {
    mutateActiveProject((p) => {
      const now = new Date().toISOString();
      return {
        ...p,
        episodes: p.episodes.map((ep) => {
          if (ep.id !== episodeId) return ep;
          return {
            ...ep,
            shots: ep.shots.map((sh) => {
              if (sh.id !== shotId) return sh;
              const compiled = compileShotPrompt(p, ep, sh, activeCartridge);
              const prevPv =
                sh.promptVersions.find((v) => v.version === sh.activePromptVersion) ??
                sh.promptVersions[sh.promptVersions.length - 1];
              const existingH3 =
                prevPv?.sourceHash === compiled.sourceHash
                  ? prevPv?.providerPromptsEn?.minimax_h3?.prompt
                  : undefined;
              const nextH3 = existingH3
                ? compileMinimaxH3Prompt({
                    project: p,
                    episode: ep,
                    shot: sh,
                    cartridge: activeCartridge,
                    rawLlmH3Prompt: existingH3,
                  })
                : undefined;
              const nextVer = sh.promptVersions.reduce((m, v) => Math.max(m, v.version), 0) + 1;
              return {
                ...sh,
                staleReason: undefined,
                activePromptVersion: nextVer,
                promptVersions: [
                  ...sh.promptVersions,
                  {
                    id: `pv-${sh.id}-v${nextVer}`,
                    version: nextVer,
                    createdAt: now,
                    author: '确定性编译器',
                    note: '根据当前分镜契约与锁定资产重编译（保留人工附加负面项）',
                    sourceHash: compiled.sourceHash,
                    isManualOverride: false,
                    masterPrompt: compiled.masterPrompt,
                    negativeConstraints: compiled.negativeConstraints,
                    continuityConstraints: compiled.continuityConstraints,
                    ...(nextH3
                      ? {
                          providerPromptsEn: {
                            ...(prevPv?.providerPromptsEn ?? {}),
                            minimax_h3: {
                              prompt: nextH3,
                              sourceHash: compiled.sourceHash,
                            },
                          },
                        }
                      : {}),
                  },
                ],
              };
            }),
          };
        }),
      };
    }, true);
    showToast('已完成确定性重编译，哈希已同步。');
  };

  const handleCompileAllStale = (episodeId: string) => {
    let compiledCount = 0;
    mutateActiveProject((p) => {
      const now = new Date().toISOString();
      return {
        ...p,
        episodes: p.episodes.map((ep) => {
          if (ep.id !== episodeId) return ep;
          return {
            ...ep,
            shots: ep.shots.map((sh) => {
              if (!isPromptStale(p, ep, sh, activeCartridge).stale) return sh;
              compiledCount += 1;
              const compiled = compileShotPrompt(p, ep, sh, activeCartridge);
              const prevPv =
                sh.promptVersions.find((v) => v.version === sh.activePromptVersion) ??
                sh.promptVersions[sh.promptVersions.length - 1];
              const existingH3 =
                prevPv?.sourceHash === compiled.sourceHash
                  ? prevPv?.providerPromptsEn?.minimax_h3?.prompt
                  : undefined;
              const nextH3 = existingH3
                ? compileMinimaxH3Prompt({
                    project: p,
                    episode: ep,
                    shot: sh,
                    cartridge: activeCartridge,
                    rawLlmH3Prompt: existingH3,
                  })
                : undefined;
              const nextVer = sh.promptVersions.reduce((m, v) => Math.max(m, v.version), 0) + 1;
              return {
                ...sh,
                staleReason: undefined,
                activePromptVersion: nextVer,
                promptVersions: [
                  ...sh.promptVersions,
                  {
                    id: `pv-${sh.id}-v${nextVer}`,
                    version: nextVer,
                    createdAt: now,
                    author: '确定性批量编译器',
                    note: '批量同步过期镜头',
                    sourceHash: compiled.sourceHash,
                    isManualOverride: false,
                    masterPrompt: compiled.masterPrompt,
                    negativeConstraints: compiled.negativeConstraints,
                    continuityConstraints: compiled.continuityConstraints,
                    ...(nextH3
                      ? {
                          providerPromptsEn: {
                            ...(prevPv?.providerPromptsEn ?? {}),
                            minimax_h3: {
                              prompt: nextH3,
                              sourceHash: compiled.sourceHash,
                            },
                          },
                        }
                      : {}),
                  },
                ],
              };
            }),
          };
        }),
      };
    }, true);
    showToast(`已完成 ${compiledCount} 个过期镜头的确定性批量重编译。`);
  };

  const handleSaveManualPrompt = (
    episodeId: string,
    shotId: string,
    masterPrompt: string,
    continuityConstraints: string,
    note: string
  ) => {
    mutateActiveProject((p) => {
      const now = new Date().toISOString();
      return {
        ...p,
        episodes: p.episodes.map((ep) => {
          if (ep.id !== episodeId) return ep;
          return {
            ...ep,
            shots: ep.shots.map((sh) => {
              if (sh.id !== shotId) return sh;
              const compiled = compileShotPrompt(p, ep, sh, activeCartridge);
              const derived = deriveNegativeConstraints(p, sh, activeCartridge);
              const nextVer = sh.promptVersions.reduce((m, v) => Math.max(m, v.version), 0) + 1;
              return {
                ...sh,
                activePromptVersion: nextVer,
                promptVersions: [
                  ...sh.promptVersions,
                  {
                    id: `pv-${sh.id}-v${nextVer}`,
                    version: nextVer,
                    createdAt: now,
                    author: '创作者（人工定稿）',
                    note,
                    sourceHash: compiled.sourceHash,
                    isManualOverride: true,
                    masterPrompt,
                    negativeConstraints: derived.joined,
                    continuityConstraints,
                  },
                ],
              };
            }),
          };
        }),
      };
    }, true);
    showToast('已保存人工改稿新版本（交付时优先于自动编译结果）。');
  };

  const handleRunMockJob = (episodeId: string, shotId: string, providerId: string) => {
    const ep = activeProject.episodes.find((e) => e.id === episodeId);
    const shot = ep?.shots.find((s) => s.id === shotId);
    const pv = shot?.promptVersions.find((v) => v.version === shot.activePromptVersion);
    if (!shot || !pv) return;
    const adapter = getProviderAdapter(providerId);
    const adaptation = adapter.adaptPrompt({ project: activeProject, shot, promptVersion: pv });
    const job = createMockGenerationJob(activeProject, episodeId, shot, providerId, adaptation);
    mutateActiveProject((p) => ({
      ...p,
      mockJobs: [job, ...p.mockJobs],
    }));
    showToast(
      `已提交 Mock 校验任务 ${job.id}（${adaptation.warnings.length} 条适配警告已记录）。`
    );
  };

  // ---------- Expert Skill Execution (Single Entry + Input Contract Projection) ----------
  const handleRunExpert = async (expertId: string) => {
    if (!activeCartridge) {
      showToast('裸机模式尚未插带，请先在筹备期从收纳包插入卡带后再调用专家。');
      return;
    }
    const expert = hydratedExperts.find((e) => e.id === expertId) ?? hydratedExperts[0];
    if (!expert) return;
    setIsSkillRunning(true);

    const systemInstruction = assembleExpertSystemPrompt(expert);
    const { projectedKeys, payload } = buildProjectedSkillContext(
      activeProject,
      activeEpisode,
      activeCartridge,
      expert,
      activeShot
    );

    try {
      const data = await executeSkillWithAI({
        skillId: expert.id,
        skillName: `${activeCartridge.manifest.name} · ${expert.name}`,
        systemInstruction,
        contextPayload: payload,
        userDirective: `请基于投影字段 (${projectedKeys.join(', ')}) 输出可执行的结构化中文提案，目标字段仅限白名单：${expert.writableFields.join(', ')}。`,
        aiConfig: aiModelConfig,
      });
      if (data?.result) {
        const r = data.result;
        setActiveProposal({
          skillId: expert.id,
          skillName: expert.name,
          cartridgeId: activeCartridge.manifest.id,
          mode: 'gemini',
          summary: String(r.summary || '专家分析已完成'),
          rationale: String(r.rationale || ''),
          recommendations: Array.isArray(r.recommendations) ? r.recommendations : [],
          continuityWarnings: Array.isArray(r.continuityWarnings) ? r.continuityWarnings : [],
          projectedInputKeys: projectedKeys,
          createdAt: new Date().toISOString(),
        });
        setIsSkillRunning(false);
        return;
      }
    } catch {
      // Fall through cleanly to local deterministic expert engine
    }

    const fallbackProposal = generateDeterministicExpertProposal(
      activeProject,
      activeEpisode,
      activeCartridge,
      expert,
      activeShot
    );
    setActiveProposal(fallbackProposal);
    setIsSkillRunning(false);
  };

  const handleApplyProposal = (proposal: SkillProposal) => {
    if (!activeCartridge) return;
    const report = applySkillProposalWithWhitelist(
      activeProject,
      activeCartridge,
      proposal,
      activeEpisode.id,
      activeShot?.id
    );
    mutateActiveProject(() => report.updatedProject, true);
    setActiveProposal(null);
    showToast(
      `白名单应用完成：写入 ${report.appliedCount} 条，跳过 ${report.skippedCount} 条（详见审计记录）。`
    );
  };

  // ---------- AI-Driven Structured Generation (Prep / Scenes / Shots / Cloud QA) ----------
  const handleUpdateSynopsis = (synopsis: string) => {
    mutateActiveProject((p) => ({
      ...p,
      synopsis,
      story: { ...p.story, synopsis, logline: synopsis },
      updatedAt: new Date().toISOString(),
    }));
  };

  const handleRunAIPrep = async (directive?: string): Promise<AIPrepProposal | null> => {
    setIsAIPrepRunning(true);
    setAiPrepError(null);
    try {
      const proposal = await requestAIPrepProposal({
        project: activeProject,
        cartridge: activeCartridge,
        synopsisOverride: composePrepInput(activeProject.synopsis, activeEpisode?.inputScript),
        userDirective: directive,
        aiConfig: aiModelConfig,
      });
      showToast(
        `AI 筹备解析完成（${proposal.characterProfiles.length} 个人物档案，${proposal.assetsDraft.length} 项草案资产），请核对勾选后应用。`
      );
      return proposal;
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'AI 筹备解析失败';
      setAiPrepError(msg);
      return null;
    } finally {
      setIsAIPrepRunning(false);
    }
  };

  const handleApplyAIPrep = (
    proposal: AIPrepProposal,
    options: {
      applyRouting: boolean;
      applyConstitution: boolean;
      applyProfiles: boolean;
      applyAssets: boolean;
    }
  ) => {
    const now = new Date().toISOString();
    let appliedParts: string[] = [];

    mutateActiveProject((p) => {
      let next = { ...p, updatedAt: now };

      if (
        options.applyRouting &&
        proposal.routingRecommendation &&
        activeCartridge &&
        !p.selectedToneLocked
      ) {
        const rec = proposal.routingRecommendation;
        const genreValid = activeCartridge.routing.genreDim.some((d) => d.value === rec.genrePrimary);
        const emoValid = activeCartridge.routing.emotionDim.some(
          (d) => d.value === rec.emotionPrimary
        );
        const fmtValid = activeCartridge.routing.formatDim.some((d) => d.value === rec.formatPrimary);
        const validConstraints = new Set(activeCartridge.routing.constraintDim.map((d) => d.value));

        const nextTags: RoutingTags = {
          genrePrimary: genreValid ? rec.genrePrimary : p.routingTags.genrePrimary,
          emotionPrimary: emoValid ? rec.emotionPrimary : p.routingTags.emotionPrimary,
          formatPrimary: fmtValid ? rec.formatPrimary : p.routingTags.formatPrimary,
          constraintTags: rec.constraintTags.filter((c) => validConstraints.has(c)),
          confidence: 'high',
          userConfirmed: true,
        };
        const nextSheet = synthesizeRoutingSheet(nextTags, activeCartridge);
        const nextToneOptions = buildToneProposalsFromRouting(
          nextSheet,
          activeCartridge,
          p.targetDurationSec
        );
        next = {
          ...next,
          routingTags: nextTags,
          routingSheet: nextSheet,
          toneOptions: nextToneOptions,
          selectedToneId: nextToneOptions[0]?.id ?? p.selectedToneId,
        };
        appliedParts.push('四维路由推荐');
      }

      if (options.applyConstitution || options.applyProfiles) {
        next = applyWritersRoomPrepToProject(next, proposal, {
          applyConstitution: options.applyConstitution,
          applyProfiles: options.applyProfiles,
          now,
        });
        if (options.applyConstitution) {
          appliedParts.push('编剧定版稿与视觉宪法');
        }
        if (options.applyProfiles && proposal.characterProfiles.length > 0) {
          appliedParts.push(`${proposal.characterProfiles.length} 个人物小传`);
        }
      }

      if (options.applyAssets && proposal.assetsDraft.length > 0) {
        const addedAssets = materializeAssetsFromPrepDraft(
          next,
          proposal.assetsDraft,
          now,
          proposal.characterProfiles,
          activeCartridge
        );
        next = { ...next, assets: [...next.assets, ...addedAssets] };
        appliedParts.push(`${addedAssets.length} 项草案资产`);
      }

      next.activityLog = [
        {
          id: `act-${Date.now().toString(36)}`,
          timestamp: now,
          actor: '创作者',
          category: 'project',
          summary: `人工确认并应用 AI 筹备解析提案（${appliedParts.join('、') || '无变更'}）。`,
        },
        ...next.activityLog,
      ];
      return next;
    }, true);

    showToast(
      `已人工确认并写入筹备提案（${appliedParts.join('、') || '已完成核对'}），草案资产可前往资产库定版。`
    );
  };

  const handleRunAIScenes = async (
    episodeId: string,
    directive?: string
  ): Promise<AISceneBreakdownProposal | null> => {
    const ep = activeProject.episodes.find((e) => e.id === episodeId);
    if (!ep) return null;
    setIsAIScenesRunning(true);
    setAiScenesError(null);
    try {
      const proposal = await requestAISceneBreakdown({
        project: activeProject,
        episode: ep,
        cartridge: activeCartridge,
        userDirective: directive,
        aiConfig: aiModelConfig,
      });
      showToast(`AI 已从 ${episodeId} 原文拆解出 ${proposal.scenes.length} 个物理场次，请人工确认后写入。`);
      return proposal;
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'AI 智能拆场失败';
      setAiScenesError(msg);
      return null;
    } finally {
      setIsAIScenesRunning(false);
    }
  };

  const handleApplyAIScenes = (
    episodeId: string,
    proposal: AISceneBreakdownProposal,
    mode: 'append' | 'replace',
    applyCast: boolean,
    applyExtensions: boolean
  ) => {
    const now = new Date().toISOString();
    mutateActiveProject((p) => {
      return {
        ...p,
        updatedAt: now,
        episodes: p.episodes.map((ep) => {
          if (ep.id !== episodeId) return ep;
          const baseOrder = mode === 'append' ? ep.scenes.length : 0;
          const usedIds = new Set(mode === 'append' ? ep.scenes.map((s) => s.id) : []);
          const builtScenes: Scene[] = proposal.scenes.map((draft, idx) => {
            const order = baseOrder + idx + 1;
            let sceneId = `SC-${String(order).padStart(2, '0')}`;
            let bump = order;
            while (usedIds.has(sceneId)) {
              bump += 1;
              sceneId = `SC-${String(bump).padStart(2, '0')}`;
            }
            usedIds.add(sceneId);
            return {
              id: sceneId,
              order,
              title: draft.title,
              locationAssetId: draft.locationAssetId,
              intExt: draft.intExt,
              timeOfDay: draft.timeOfDay,
              weather: draft.weather,
              lightingNote: draft.lightingNote,
              dramaticGoal: draft.dramaticGoal,
              spatialLayout: draft.spatialLayout,
              scriptSegment: draft.scriptSegment,
              referencedAssetIds: draft.referencedAssetIds,
            };
          });

          const nextExt = { ...ep.typeExtensions };
          if (applyExtensions) {
            for (const kv of proposal.episodeExtensionsDraft ?? []) {
              nextExt[kv.key] = kv.value;
            }
          }

          const nextCast =
            applyCast && proposal.recommendedCastAssetIds.length > 0
              ? mode === 'append'
                ? Array.from(new Set([...ep.castAssetIds, ...proposal.recommendedCastAssetIds]))
                : [...proposal.recommendedCastAssetIds]
              : ep.castAssetIds;

          const updatedEp: Episode = {
            ...ep,
            scenes: mode === 'append' ? [...ep.scenes, ...builtScenes] : builtScenes,
            ...(mode === 'replace' ? { shots: [] } : {}),
            castAssetIds: nextCast,
            castConfirmed: applyCast ? false : ep.castConfirmed,
            typeExtensions: nextExt,
            ...(proposal.expositionVetoes?.length
              ? {
                  expositionVetoes:
                    mode === 'append'
                      ? [...(ep.expositionVetoes ?? []), ...proposal.expositionVetoes]
                      : [...proposal.expositionVetoes],
                }
              : mode === 'replace'
              ? { expositionVetoes: undefined }
              : {}),
          };
          return finalizeEpisodeStructureAndLedger(p, updatedEp, activeCartridge, now);
        }),
        activityLog: [
          {
            id: `act-${Date.now().toString(36)}`,
            timestamp: now,
            actor: '创作者',
            category: 'project',
            summary: `人工确认并${mode === 'append' ? '追加' : '替换'}了 ${episodeId} 的 ${proposal.scenes.length} 个 AI 拆场提案。`,
          },
          ...p.activityLog,
        ],
      };
    }, true);
    showToast(`已人工确认并写入 ${proposal.scenes.length} 个物理场次到 ${episodeId}。`);
  };

  const handleRunAIShots = async (
    episodeId: string,
    sceneId: string,
    targetShotCount: number,
    directive?: string
  ): Promise<AIShotStoryboardProposal | null> => {
    const ep = activeProject.episodes.find((e) => e.id === episodeId);
    const sc = ep?.scenes.find((s) => s.id === sceneId);
    if (!ep || !sc) return null;
    setIsAIShotsRunning(true);
    setAiShotsError(null);
    try {
      const proposal = await requestAIShotStoryboard({
        project: activeProject,
        episode: ep,
        scene: sc,
        cartridge: activeCartridge,
        targetShotCount,
        userDirective: directive,
        aiConfig: aiModelConfig,
      });
      showToast(`AI 已为 ${sceneId} 生成 ${proposal.shots.length} 镜分镜提案，请勾选后确认写入。`);
      return proposal;
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'AI 批量拆镜失败';
      setAiShotsError(msg);
      return null;
    } finally {
      setIsAIShotsRunning(false);
    }
  };

  const handleApplyAIShots = (
    episodeId: string,
    sceneId: string,
    proposal: AIShotStoryboardProposal,
    selectedIndices: number[]
  ) => {
    const selectedSet = new Set(selectedIndices);
    const picked = proposal.shots.filter((_, idx) => selectedSet.has(idx));
    if (picked.length === 0) return;

    const now = new Date().toISOString();
    const scNum = sceneId.replace(/\D/g, '') || '01';
    let firstNewShotId = '';

    mutateActiveProject((p) => {
      const targetEp = p.episodes.find((e) => e.id === episodeId);
      if (!targetEp) return p;

      const baseOrder = targetEp.shots.length;
      const newShots: Shot[] = picked.map((draft, idx) => {
        const order = baseOrder + idx + 1;
        const shotId = `sh-${Date.now().toString(36)}-${idx}`;
        if (idx === 0) firstNewShotId = shotId;
        const baseShot: Shot = {
          id: shotId,
          code: `S${scNum.padStart(2, '0')}-SH${String(order).padStart(2, '0')}`,
          sceneId,
          order,
          title: draft.title,
          narrativeGroupId: draft.narrativeGroupId,
          ...(draft.narrativeGroupType ? { narrativeGroupType: draft.narrativeGroupType } : {}),
          narrativePurpose: draft.narrativePurpose,
          ...(draft.performanceBeat ? { performanceBeat: draft.performanceBeat } : {}),
          performance: draft.performance,
          action: draft.action,
          emotion: draft.emotion,
          shotScale: draft.shotScale,
          ...(draft.fovDeg ? { fovDeg: draft.fovDeg } : {}),
          ...(draft.lensDistanceNote ? { lensDistanceNote: draft.lensDistanceNote } : {}),
          cameraPosition: draft.cameraPosition,
          cameraAngle: draft.cameraAngle,
          cameraMovement: draft.cameraMovement,
          composition: draft.composition,
          subjectPlacement: draft.subjectPlacement,
          spatialRelation: draft.spatialRelation,
          axisSide: draft.axisSide,
          eyelineDirection: draft.eyelineDirection,
          lighting: draft.lighting,
          colorPalette: draft.colorPalette,
          visualStyle: draft.visualStyle,
          inPoint: draft.inPoint,
          outPoint: draft.outPoint,
          durationSec: draft.durationSec,
          editTransition: draft.editTransition,
          continuityNotes: draft.continuityNotes,
          dialogue: draft.dialogue,
          audioNotes: draft.audioNotes,
          linkedAssetIds: draft.linkedAssetIds,
          ...(draft.assetStates ? { assetStates: draft.assetStates } : {}),
          ...(draft.stateLedgerRefs ? { stateLedgerRefs: draft.stateLedgerRefs } : {}),
          status: '规划中',
          blocking: draft.blocking ?? {
            cameraX: 50,
            cameraY: draft.axisSide.includes('B侧') ? 22 : 76,
            subjectX: 50,
            subjectY: 44,
            axisAngleDeg: 0,
          },
          promptVersions: [],
          activePromptVersion: 1,
        };
        const compiled = compileShotPrompt(p, targetEp, baseShot, activeCartridge);
        const compiledH3Candidate = draft.minimaxH3PromptEn
          ? compileMinimaxH3Prompt({
              project: p,
              episode: targetEp,
              shot: baseShot,
              cartridge: activeCartridge,
              rawLlmH3Prompt: draft.minimaxH3PromptEn,
              shotOrderOverride: order,
            })
          : undefined;
        const compiledH3Prompt =
          compiledH3Candidate && !hasUntranslatedH3Chinese(compiledH3Candidate)
            ? compiledH3Candidate
            : undefined;
        return {
          ...baseShot,
          promptVersions: [
            {
              id: `pv-${shotId}-v1`,
              version: 1,
              createdAt: now,
              author: '确定性编译器',
              note: 'AI 拆镜提案经人工确认写入后自动初始编译',
              sourceHash: compiled.sourceHash,
              isManualOverride: false,
              masterPrompt: compiled.masterPrompt,
              negativeConstraints: compiled.negativeConstraints,
              continuityConstraints: compiled.continuityConstraints,
              ...(compiledH3Prompt
                ? {
                    providerPromptsEn: {
                      minimax_h3: {
                        prompt: compiledH3Prompt,
                        sourceHash: compiled.sourceHash,
                      },
                    },
                  }
                : {}),
            },
          ],
        };
      });

      return {
        ...p,
        updatedAt: now,
        episodes: p.episodes.map((e) => {
          if (e.id !== episodeId) return e;
          const sceneOrderMap = new Map(e.scenes.map((sc, sIdx) => [sc.id, sc.order ?? sIdx + 1]));
          const combined = [...e.shots, ...newShots].sort((a, b) => {
            const sa = sceneOrderMap.get(a.sceneId) ?? 9999;
            const sb = sceneOrderMap.get(b.sceneId) ?? 9999;
            if (sa !== sb) return sa - sb;
            return a.order - b.order;
          });
          const reindexed = combined.map((sh, idx) => ({
            ...sh,
            order: idx + 1,
            code: `SH-${String(idx + 1).padStart(2, '0')}`,
          }));
          return { ...e, shots: reindexed };
        }),
        activityLog: [
          {
            id: `act-${Date.now().toString(36)}`,
            timestamp: now,
            actor: '创作者',
            category: 'shot',
            summary: `人工确认写入 ${episodeId} / ${sceneId} 的 ${newShots.length} 个 AI 分镜并自动完成初始成词编译。`,
          },
          ...p.activityLog,
        ],
      };
    }, true);

    if (firstNewShotId) {
      setSelectedShotId(firstNewShotId);
    }
    showToast(`已写入 ${picked.length} 个新镜头至 ${sceneId}，并自动编译了初始提示词版本。`);
  };

  const handleRunAIQA = async () => {
    setIsAIQARunning(true);
    setAiQAError(null);
    try {
      const { issues, model } = await requestAIContinuityQA({
        project: activeProject,
        episode: activeEpisode,
        aiConfig: aiModelConfig,
      });
      mutateActiveProject((p) => {
        const deterministicIssues = p.qaIssues.filter((i) => i.ruleId !== 'ai-continuity-audit');
        return {
          ...p,
          qaIssues: [...issues, ...deterministicIssues],
          updatedAt: new Date().toISOString(),
        };
      }, false);
      showToast(
        issues.length > 0
          ? `云端 AI（${model}）深度审查完成，共检出 ${issues.length} 条连续性与镜头建议。`
          : `云端 AI（${model}）深度审查完成，当前未发现明显跨镜连续性冲突。`
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'AI 深度连续性审查失败';
      setAiQAError(msg);
    } finally {
      setIsAIQARunning(false);
    }
  };

  // ---------- Cartridge Pouch CRUD & Exports ----------
  const handleSaveUserCartridge = (cartridge: SkillCartridge) => {
    setUserPouchCartridges((prev) => {
      const exists = prev.some((c) => c.manifest.id === cartridge.manifest.id);
      if (exists) {
        return prev.map((c) => (c.manifest.id === cartridge.manifest.id ? cartridge : c));
      }
      return [cartridge, ...prev];
    });
  };

  const handleDeleteUserCartridge = (cartridgeId: string) => {
    setUserPouchCartridges((prev) => prev.filter((c) => c.manifest.id !== cartridgeId));
  };

  const handleRecordMountPointGap = (gap: MountPointGapReport) => {
    setMountPointGaps((prev) => [gap, ...prev]);
  };

  const handleExportMarkdown = (providerId = 'universal') => {
    const md = exportProductionPackageMarkdown(
      activeProject,
      activeCartridge,
      providerId,
      activeEpisode?.id
    );
    triggerFileDownload(
      `${activeProject.title}-${activeEpisode?.id || 'ALL'}-交付包.md`,
      md,
      'text/markdown;charset=utf-8'
    );
    showToast('已导出洁净下游分集制作交付包（不含内部策划用语）。');
  };

  const handleExportFullProject = () => {
    const md = exportProjectCompletePackageMarkdown(
      activeProject,
      activeCartridge,
      'universal'
    );
    triggerFileDownload(
      `${activeProject.title}-全片总交付包.md`,
      md,
      'text/markdown;charset=utf-8'
    );
    showToast('已导出项目级全片总交付包（定版物 + 全部分集 + 记忆汇总）。');
  };

  const handleExportJSON = () => {
    const json = exportProjectJSON(activeProject);
    triggerFileDownload(
      `${activeProject.title}-v1.1.json`,
      json,
      'application/json;charset=utf-8'
    );
    showToast('已导出标准 v1.1 项目 JSON。');
  };

  const handleImportJSON = (rawText: string) => {
    try {
      const { project: imported, migratedFromLegacy } = parseAndMigrateProjectJSON(rawText);
      const dedupedId = projects.some((p) => p.id === imported.id)
        ? `${imported.id}-${Date.now().toString(36)}`
        : imported.id;
      const finalProj = { ...imported, id: dedupedId };
      setProjects((prev) => [finalProj, ...prev]);
      setActiveProjectId(finalProj.id);
      setActiveView('prep');
      return {
        ok: true,
        message: migratedFromLegacy
          ? `已成功导入旧版 v1.0 项目《${finalProj.title}》并无损升级至 v1.1 架构。`
          : `已成功导入 v1.1 项目《${finalProj.title}》。`,
      };
    } catch (err) {
      return {
        ok: false,
        message: err instanceof Error ? err.message : '导入失败',
      };
    }
  };

  const handleJumpToQATarget = (issue: QAIssue) => {
    if (issue.episodeId && issue.episodeId !== activeProject.activeEpisodeId) {
      mutateActiveProject((p) => ({ ...p, activeEpisodeId: issue.episodeId! }));
    }
    if (issue.targetType === 'shot' || issue.targetType === 'take') {
      setSelectedShotId(issue.targetId);
      setActiveView('storyboard');
    } else if (issue.targetType === 'prompt') {
      setSelectedShotId(issue.targetId);
      setActiveView('prompts');
    } else if (issue.targetType === 'scene' || issue.targetType === 'episode') {
      setActiveView('episodes');
    } else if (issue.targetType === 'memory') {
      setActiveView('memory');
    } else if (issue.targetType === 'asset') {
      setActiveView('assets');
    } else {
      setActiveView('prep');
    }
  };

  const openQACount = activeProject.qaIssues.filter((i) => i.status === 'open').length;
  const pendingMemoryCount = activeProject.memory.pendingProposals.filter(
    (p) => p.status === 'pending'
  ).length;

  const quickExpertForView = (): string | undefined => {
    if (activeView === 'prep' || activeView === 'episodes') return hydratedExperts[0]?.id;
    if (activeView === 'assets') return hydratedExperts.find((e) => e.id === 'asset' || e.id === 'product_look')?.id ?? hydratedExperts[0]?.id;
    if (activeView === 'storyboard') return hydratedExperts.find((e) => e.id === 'staging' || e.id === 'commercial_shot')?.id ?? hydratedExperts[0]?.id;
    if (activeView === 'prompts') return hydratedExperts.find((e) => e.id === 'cinematography' || e.id === 'commercial_shot')?.id ?? hydratedExperts[0]?.id;
    return undefined;
  };

  const viewExpertId = quickExpertForView();

  // ---------- Simple Mode Pipelines & Shared Canvas Actions ----------
  const handleSimpleSyncToCanvas = async () => {
    if (!storageAdapter.isDesktop()) return;
    setCanvasBusy(true);
    try {
      const st = canvasStatus?.running ? canvasStatus : await yoyoCanvasClient.ensureRunning();
      setCanvasStatus(st);
      const report = await yoyoCanvasClient.syncProjectToCanvas(activeProject, workspaceDir, {
        cartridge: activeCartridge,
        providerId: activeProject.preferredProviderId,
      });
      setProjects((prev) =>
        prev.map((p) =>
          p.id === report.project.id ? { ...p, canvasBinding: report.project.canvasBinding } : p
        )
      );
      showToast('已将当前项目同步至 YoYo 画布。');
    } catch (err) {
      showToast(err instanceof Error ? err.message : '同步画布失败');
    } finally {
      setCanvasBusy(false);
    }
  };

  const handleSimpleGenerateAssetInCanvas = async (asset: Asset) => {
    if (!storageAdapter.isDesktop()) return;
    const hadRef = Boolean(asset.referenceImageUrl || asset.referenceStorageKey);
    if (
      asset.status === '已定版' &&
      hadRef &&
      !window.confirm(`资产《${asset.name}》当前为「已定版」状态，重新生图将覆盖当前参考图，是否继续？`)
    ) {
      return;
    }
    inFlightAssetTriggerRef.current.add(asset.id);
    try {
      const st = canvasStatus?.running ? canvasStatus : await yoyoCanvasClient.ensureRunning();
      setCanvasStatus(st);
      const report = await yoyoCanvasClient.syncProjectToCanvas(activeProject, workspaceDir, {
        cartridge: activeCartridge,
      });
      setProjects((prev) =>
        prev.map((p) =>
          p.id === report.project.id ? { ...p, canvasBinding: report.project.canvasBinding } : p
        )
      );
      const nodeId = report.project.canvasBinding?.assetNodeMap[asset.id];
      const canvasProjectId = report.project.canvasBinding?.canvasProjectId;
      if (!nodeId || !canvasProjectId) throw new Error('未能定位该资产在画布中的节点');

      const prePull = await yoyoCanvasClient.pullCanvasResults(report.project, workspaceDir);
      canvasCandidatesRef.current = prePull.assetCandidates;
      setCanvasCandidates(prePull.assetCandidates);
      const knownFileNodeIds = new Set(
        (prePull.assetCandidates[asset.id] ?? [])
          .filter((c) => Boolean(c.filePath))
          .map((c) => c.nodeId)
      );
      pendingReplaceAssetsRef.current.set(asset.id, knownFileNodeIds);

      setCanvasGeneratingAssetIds((prev) => new Set([...prev, asset.id]));
      const res = await yoyoCanvasClient.triggerNodeGeneration(canvasProjectId, nodeId, 'image');
      inFlightAssetTriggerRef.current.delete(asset.id);
      if (res.status === 'failed') {
        pendingReplaceAssetsRef.current.delete(asset.id);
        setCanvasGeneratingAssetIds((prev) => {
          const next = new Set(prev);
          next.delete(asset.id);
          return next;
        });
        showToast(res.error || '画布生图启动失败');
      } else if (res.status === 'done') {
        await pullAndSyncCanvas(report.project);
      } else {
        showToast(`已提交 ${asset.code} 到 YoYo 画布生图，完成后将自动更新参考图。`);
      }
    } catch (err) {
      pendingReplaceAssetsRef.current.delete(asset.id);
      setCanvasGeneratingAssetIds((prev) => {
        if (!prev.has(asset.id)) return prev;
        const next = new Set(prev);
        next.delete(asset.id);
        return next;
      });
      showToast(err instanceof Error ? err.message : '提交生图失败');
    } finally {
      inFlightAssetTriggerRef.current.delete(asset.id);
    }
  };

  const handleAdoptAssetCandidate = async (assetId: string, candidate: CanvasCandidate) => {
    if (!storageAdapter.isDesktop()) return;
    setCanvasBusy(true);
    try {
      const updated = await yoyoCanvasClient.adoptAssetCandidate(
        activeProject,
        assetId,
        candidate,
        workspaceDir,
        true,
        { preserveStatus: true }
      );
      setProjects((prev) => prev.map((p) => (p.id === updated.id ? updated : p)));
      const target = updated.assets.find((a) => a.id === assetId);
      showToast(`已切换 ${target?.code ?? ''} 参考图并同步下游分镜连线。`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : '切换参考图失败');
    } finally {
      setCanvasBusy(false);
    }
  };

  const handleSimpleBatchGenerateAssetsInCanvas = async () => {
    if (!storageAdapter.isDesktop()) return;
    const pending = activeProject.assets.filter(
      (a) => !a.referenceImageUrl && !a.referenceStorageKey
    );
    if (pending.length === 0) {
      showToast('全部资产均已有参考图。');
      return;
    }
    setCanvasBusy(true);
    try {
      const st = canvasStatus?.running ? canvasStatus : await yoyoCanvasClient.ensureRunning();
      setCanvasStatus(st);
      const report = await yoyoCanvasClient.syncProjectToCanvas(activeProject, workspaceDir, {
        cartridge: activeCartridge,
      });
      setProjects((prev) =>
        prev.map((p) =>
          p.id === report.project.id ? { ...p, canvasBinding: report.project.canvasBinding } : p
        )
      );
      const canvasProjectId = report.project.canvasBinding?.canvasProjectId;
      if (!canvasProjectId) throw new Error('未能定位画布项目');
      let submitted = 0;
      let completedSync = 0;
      for (const asset of pending) {
        const nodeId = report.project.canvasBinding?.assetNodeMap[asset.id];
        if (!nodeId) continue;
        setCanvasGeneratingAssetIds((prev) => new Set([...prev, asset.id]));
        const res = await yoyoCanvasClient.triggerNodeGeneration(canvasProjectId, nodeId, 'image');
        if (res.status !== 'failed') submitted += 1;
        if (res.status === 'done') completedSync += 1;
      }
      if (submitted > 0) {
        await pullAndSyncCanvas(report.project);
      }
      showToast(
        completedSync > 0 && completedSync === submitted
          ? `已完成 ${completedSync} 项资产的画布生图并同步回主控台。`
          : `已向画布批量提交 ${submitted} 项资产的生图任务。`
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : '批量提交生图失败');
    } finally {
      setCanvasBusy(false);
    }
  };

  const handleSimpleGenerateShotInCanvas = async (shot: Shot, providerId: string) => {
    if (!storageAdapter.isDesktop()) return;
    try {
      let projectForSync = activeProject;
      if (providerId === 'minimax_h3') {
        const updated = await handleTranslateH3Prompts([shot.id], false);
        if (updated) projectForSync = updated;
      }
      const st = canvasStatus?.running ? canvasStatus : await yoyoCanvasClient.ensureRunning();
      setCanvasStatus(st);
      const report = await yoyoCanvasClient.syncProjectToCanvas(
        { ...projectForSync, preferredProviderId: providerId },
        workspaceDir,
        { providerId, cartridge: activeCartridge, overwriteModifiedPrompts: true }
      );
      setProjects((prev) =>
        prev.map((p) =>
          p.id === report.project.id
            ? { ...p, preferredProviderId: providerId, canvasBinding: report.project.canvasBinding }
            : p
        )
      );
      const nodeId = report.project.canvasBinding?.shotNodeMap[shot.id];
      const canvasProjectId = report.project.canvasBinding?.canvasProjectId;
      if (!nodeId || !canvasProjectId) throw new Error('未能定位该分镜在画布中的节点');
      setCanvasGeneratingShotIds((prev) => new Set([...prev, shot.id]));
      const res = await yoyoCanvasClient.triggerNodeGeneration(
        canvasProjectId,
        nodeId,
        'video',
        shot.durationSec
      );
      if (res.status === 'failed') {
        setCanvasGeneratingShotIds((prev) => {
          const next = new Set(prev);
          next.delete(shot.id);
          return next;
        });
        showToast(res.error || '画布视频生成启动失败');
      } else {
        showToast(`已提交 ${shot.code} 视频生成任务到 YoYo 画布。`);
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : '提交视频生成失败');
    }
  };

  const handleSimpleBatchGenerateShotsInCanvas = async (providerId: string) => {
    if (!storageAdapter.isDesktop() || !activeEpisode) return;
    const pending = activeEpisode.shots.filter(
      (sh) => !getActiveShotVideoTake(activeEpisode, sh)?.videoUrl
    );
    if (pending.length === 0) {
      showToast('当前分集全部镜头均已有出片视频。');
      return;
    }
    setCanvasBusy(true);
    try {
      let projectForSync = activeProject;
      if (providerId === 'minimax_h3') {
        const updated = await handleTranslateH3Prompts(pending.map((sh) => sh.id), false);
        if (updated) projectForSync = updated;
      }
      const st = canvasStatus?.running ? canvasStatus : await yoyoCanvasClient.ensureRunning();
      setCanvasStatus(st);
      const report = await yoyoCanvasClient.syncProjectToCanvas(
        { ...projectForSync, preferredProviderId: providerId },
        workspaceDir,
        { providerId, cartridge: activeCartridge, overwriteModifiedPrompts: true }
      );
      setProjects((prev) =>
        prev.map((p) =>
          p.id === report.project.id
            ? { ...p, preferredProviderId: providerId, canvasBinding: report.project.canvasBinding }
            : p
        )
      );
      const canvasProjectId = report.project.canvasBinding?.canvasProjectId;
      if (!canvasProjectId) throw new Error('未能定位画布项目');
      let submitted = 0;
      for (const shot of pending) {
        const nodeId = report.project.canvasBinding?.shotNodeMap[shot.id];
        if (!nodeId) continue;
        setCanvasGeneratingShotIds((prev) => new Set([...prev, shot.id]));
        const res = await yoyoCanvasClient.triggerNodeGeneration(
          canvasProjectId,
          nodeId,
          'video',
          shot.durationSec
        );
        if (res.status !== 'failed') submitted += 1;
      }
      showToast(`已向画布批量提交 ${submitted} 个镜头的视频生成任务。`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : '批量提交视频生成失败');
    } finally {
      setCanvasBusy(false);
    }
  };

  const handleTranslateH3Prompts = async (
    shotIds?: string[],
    force = false,
    silent = true
  ): Promise<Project | null> => {
    if (!activeEpisode) return null;
    if (h3TranslationPromiseRef.current) {
      return h3TranslationPromiseRef.current;
    }
    const candidates = activeEpisode.shots.filter((sh) => {
      if (shotIds && shotIds.length > 0 && !shotIds.includes(sh.id)) return false;
      const pv =
        sh.promptVersions.find((v) => v.version === sh.activePromptVersion) ??
        sh.promptVersions[sh.promptVersions.length - 1];
      if (!pv) return false;
      if (force) return true;
      const cached = pv.providerPromptsEn?.minimax_h3;
      return (
        !cached?.prompt?.trim() ||
        cached.sourceHash !== pv.sourceHash ||
        hasUntranslatedH3Chinese(cached.prompt)
      );
    });
    if (candidates.length === 0) {
      return null;
    }
    const task = (async (): Promise<Project | null> => {
      setTranslatingH3(true);
      try {
        const { model, translations } = await translateShotsToMinimaxH3En({
          project: activeProject,
          episode: activeEpisode,
          shots: candidates,
          cartridge: activeCartridge,
          aiConfig: aiModelConfig,
        });
        const count = Object.keys(translations).length;
        if (count === 0) {
          if (!silent) showToast('未获取到有效英文编译结果，请检查模型配置后重试。');
          return null;
        }
        const applyTranslations = (p: Project): Project => ({
          ...p,
          episodes: p.episodes.map((ep) =>
            ep.id === activeEpisode.id
              ? {
                  ...ep,
                  shots: ep.shots.map((sh) => {
                    const tr = translations[sh.id];
                    if (!tr) return sh;
                    return {
                      ...sh,
                      promptVersions: sh.promptVersions.map((pv) =>
                        pv.version === sh.activePromptVersion
                          ? {
                              ...pv,
                              providerPromptsEn: {
                                ...(pv.providerPromptsEn ?? {}),
                                minimax_h3: tr,
                              },
                            }
                          : pv
                      ),
                    };
                  }),
                }
              : ep
          ),
        });
        const nextProject = applyTranslations(activeProject);
        mutateActiveProject(applyTranslations, false);
        if (!silent) showToast(`已通过 ${model} 将 ${count} 个镜头编译为纯英文 MiniMax H3 Prompt。`);
        return nextProject;
      } catch (err) {
        if (!silent) showToast(err instanceof Error ? err.message : 'MiniMax H3 纯英文编译失败');
        return null;
      } finally {
        setTranslatingH3(false);
        h3TranslationPromiseRef.current = null;
      }
    })();
    h3TranslationPromiseRef.current = task;
    return task;
  };

  const handleSimpleMergeFinalVideo = async (orderedNodeIds: string[], title: string) => {
    if (!storageAdapter.isDesktop()) return;
    setCanvasBusy(true);
    try {
      const st = canvasStatus?.running ? canvasStatus : await yoyoCanvasClient.ensureRunning();
      setCanvasStatus(st);
      const { project: updatedProj, deliverable } = await yoyoCanvasClient.mergeFinalVideo(
        activeProject,
        workspaceDir,
        orderedNodeIds,
        title
      );
      setProjects((prev) => prev.map((p) => (p.id === updatedProj.id ? updatedProj : p)));
      showToast(`已合成成片：${deliverable.title}`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : '合成成片失败');
    } finally {
      setCanvasBusy(false);
    }
  };

  const handleSimpleOneClick = async (input: SimpleOneClickInput) => {
    setSimplePipelineBusy(true);
    setSimplePipelineProgress('正在初始化项目与卡带…');
    try {
      const resolved = resolveSimpleStoryInputs(input.synopsis, input.scriptDraft);
      let workingProj: Project;
      let workingCartridge: SkillCartridge | null;

      if (input.createNewProject) {
        const created = handleCreateProject({
          title: input.title,
          englishTitle: '',
          synopsis: resolved.synopsis,
          cartridgeId: input.cartridgeId,
          aspectRatio: input.aspectRatio,
          targetDurationSec: input.targetDurationSec,
        });
        workingProj = {
          ...created,
          episodes: created.episodes.map((ep, idx) =>
            idx === 0 ? { ...ep, inputScript: resolved.scriptDraft } : ep
          ),
        };
        setProjects((prev) => prev.map((p) => (p.id === workingProj.id ? workingProj : p)));
        workingCartridge = resolveProjectCartridge(workingProj, allPouchCartridges);
      } else {
        let base = {
          ...activeProject,
          title: input.title || activeProject.title,
          synopsis: resolved.synopsis,
          targetDurationSec: input.targetDurationSec,
          aspectRatio: input.aspectRatio,
          story: { ...activeProject.story, logline: resolved.synopsis, synopsis: resolved.synopsis },
          episodes: activeProject.episodes.map((ep) =>
            ep.id === (activeEpisode?.id ?? activeProject.activeEpisodeId)
              ? { ...ep, inputScript: resolved.scriptDraft }
              : ep
          ),
          updatedAt: new Date().toISOString(),
        };
        if (input.cartridgeId && input.cartridgeId !== base.cartridgeId) {
          const picked =
            publishedCartridges.find((c) => c.manifest.id === input.cartridgeId) ??
            getCartridgeById(input.cartridgeId, userPouchCartridges);
          if (picked) {
            base = insertOrSwapProjectCartridge(base, picked, '极简模式一键立项选带');
          }
        }
        workingProj = base;
        workingCartridge = resolveProjectCartridge(workingProj, allPouchCartridges);
        setProjects((prev) => prev.map((p) => (p.id === workingProj.id ? workingProj : p)));
      }

      const targetEpId = workingProj.activeEpisodeId || workingProj.episodes[0]?.id || 'EP-01';
      const workingEp = workingProj.episodes.find((e) => e.id === targetEpId) ?? workingProj.episodes[0];

      // Step A: AI Prep (extract constitution, character profiles, draft assets)
      setSimplePipelineProgress('第 1/2 步：AI 正在解析剧情、提取角色与场景资产…');
      const prepProposal = await requestAIPrepProposal({
        project: workingProj,
        cartridge: workingCartridge,
        synopsisOverride: composePrepInput(resolved.synopsis, resolved.scriptDraft),
        aiConfig: aiModelConfig,
      });

      const now = new Date().toISOString();
      if (prepProposal.routingRecommendation && workingCartridge && !workingProj.selectedToneLocked) {
        const rec = prepProposal.routingRecommendation;
        const genreValid = workingCartridge.routing.genreDim.some((d) => d.value === rec.genrePrimary);
        const emoValid = workingCartridge.routing.emotionDim.some((d) => d.value === rec.emotionPrimary);
        const fmtValid = workingCartridge.routing.formatDim.some((d) => d.value === rec.formatPrimary);
        const validConstraints = new Set(workingCartridge.routing.constraintDim.map((d) => d.value));
        const nextTags: RoutingTags = {
          genrePrimary: genreValid ? rec.genrePrimary : workingProj.routingTags.genrePrimary,
          emotionPrimary: emoValid ? rec.emotionPrimary : workingProj.routingTags.emotionPrimary,
          formatPrimary: fmtValid ? rec.formatPrimary : workingProj.routingTags.formatPrimary,
          constraintTags: rec.constraintTags.filter((c) => validConstraints.has(c)),
          confidence: 'high',
          userConfirmed: true,
        };
        const nextSheet = synthesizeRoutingSheet(nextTags, workingCartridge);
        const nextToneOptions = buildToneProposalsFromRouting(
          nextSheet,
          workingCartridge,
          workingProj.targetDurationSec
        );
        workingProj = {
          ...workingProj,
          routingTags: nextTags,
          routingSheet: nextSheet,
          toneOptions: nextToneOptions,
          selectedToneId: nextToneOptions[0]?.id ?? workingProj.selectedToneId,
        };
      }
      workingProj = applyWritersRoomPrepToProject(workingProj, prepProposal, {
        applyConstitution: true,
        applyProfiles: true,
        now,
      });
      if (resolved.scriptDraft.trim()) {
        workingProj = {
          ...workingProj,
          story: {
            ...workingProj.story,
            literaryScript: resolved.scriptDraft.trim(),
          },
        };
      }
      const addedAssets = materializeAssetsFromPrepDraft(
        workingProj,
        prepProposal.assetsDraft,
        now,
        prepProposal.characterProfiles,
        workingCartridge
      );
      workingProj = {
        ...workingProj,
        assets: [...workingProj.assets, ...addedAssets],
        updatedAt: now,
      };
      setProjects((prev) =>
        prev.map((p) =>
          p.id === workingProj.id
            ? { ...workingProj, canvasBinding: workingProj.canvasBinding ?? p.canvasBinding }
            : p
        )
      );

      // Step B: AI Scene Breakdown
      if (workingEp) {
        setSimplePipelineProgress('第 2/2 步：AI 正在按剧情拆解物理场次…');
        const sceneProposal = await requestAISceneBreakdown({
          project: workingProj,
          episode: workingEp,
          cartridge: workingCartridge,
          aiConfig: aiModelConfig,
        });
        const builtScenes: Scene[] = sceneProposal.scenes.map((draft, idx) => ({
          id: `SC-${String(idx + 1).padStart(2, '0')}`,
          order: idx + 1,
          title: draft.title,
          locationAssetId: draft.locationAssetId,
          intExt: draft.intExt,
          timeOfDay: draft.timeOfDay,
          weather: draft.weather,
          lightingNote: draft.lightingNote,
          dramaticGoal: draft.dramaticGoal,
          spatialLayout: draft.spatialLayout,
          scriptSegment: draft.scriptSegment,
          referencedAssetIds: draft.referencedAssetIds,
        }));
        workingProj = {
          ...workingProj,
          episodes: workingProj.episodes.map((ep) => {
            if (ep.id !== workingEp.id) return ep;
            const epWithScenes: Episode = {
              ...ep,
              scenes: builtScenes,
              shots: [],
              castAssetIds: Array.from(
                new Set([...ep.castAssetIds, ...sceneProposal.recommendedCastAssetIds])
              ),
              ...(sceneProposal.expositionVetoes?.length
                ? { expositionVetoes: sceneProposal.expositionVetoes }
                : { expositionVetoes: undefined }),
            };
            return finalizeEpisodeStructureAndLedger(workingProj, epWithScenes, workingCartridge);
          }),
          updatedAt: new Date().toISOString(),
        };
        workingProj.qaIssues = runGovernanceQA(workingProj, workingCartridge);
        setProjects((prev) =>
          prev.map((p) => {
            if (p.id !== workingProj.id) return p;
            const prevAssetsById = new Map(p.assets.map((a) => [a.id, a]));
            return {
              ...workingProj,
              canvasBinding: p.canvasBinding ?? workingProj.canvasBinding,
              assets: workingProj.assets.map((a) => {
                const live = prevAssetsById.get(a.id);
                return live && (live.referenceStorageKey || live.referenceImageUrl)
                  ? {
                      ...a,
                      referenceImageUrl: live.referenceImageUrl,
                      referenceStorageKey: live.referenceStorageKey,
                      attachments: live.attachments,
                      version: live.version,
                      status: live.status,
                    }
                  : a;
              }),
            };
          })
        );
        showToast(
          `已完成极简立项：提取 ${addedAssets.length} 项资产、拆出 ${builtScenes.length} 个场次。`
        );
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : '一键立项与拆场失败，请检查模型配置。');
    } finally {
      setSimplePipelineBusy(false);
      setSimplePipelineProgress('');
    }
  };

  const handleSimpleRegenerateScenes = async () => {
    if (!activeEpisode) return;
    setSimplePipelineBusy(true);
    setSimplePipelineProgress('AI 正在重新拆解本集场次…');
    try {
      const proposal = await requestAISceneBreakdown({
        project: activeProject,
        episode: activeEpisode,
        cartridge: activeCartridge,
        aiConfig: aiModelConfig,
      });
      handleApplyAIScenes(activeEpisode.id, proposal, 'replace', true, true);
    } catch (err) {
      showToast(err instanceof Error ? err.message : '重新拆场失败');
    } finally {
      setSimplePipelineBusy(false);
      setSimplePipelineProgress('');
    }
  };

  const handleSimpleRunPrepAssets = async () => {
    setSimplePipelineBusy(true);
    setSimplePipelineProgress('AI 正在解析并补充角色与场景资产…');
    try {
      const proposal = await requestAIPrepProposal({
        project: activeProject,
        cartridge: activeCartridge,
        synopsisOverride: composePrepInput(activeProject.synopsis, activeEpisode?.inputScript),
        aiConfig: aiModelConfig,
      });
      handleApplyAIPrep(proposal, {
        applyRouting: !activeProject.selectedToneLocked,
        applyConstitution: !activeProject.visualConstitution.locked,
        applyProfiles: true,
        applyAssets: true,
      });
    } catch (err) {
      showToast(err instanceof Error ? err.message : '提取角色与资产失败');
    } finally {
      setSimplePipelineBusy(false);
      setSimplePipelineProgress('');
    }
  };

  const handleSimpleGenerateShots = async (regenerateAll = false) => {
    if (!activeEpisode || activeEpisode.scenes.length === 0) {
      showToast('请先完成第 1 步拆场，再生成分镜。');
      return;
    }
    const targetScenes = regenerateAll
      ? activeEpisode.scenes
      : activeEpisode.scenes.filter(
          (sc) => !activeEpisode.shots.some((sh) => sh.sceneId === sc.id)
        );

    if (targetScenes.length === 0) {
      showToast('当前分集全部场次均已有分镜。');
      return;
    }

    setSimplePipelineBusy(true);
    try {
      const budgetSceneCap = activeCartridge?.budget.recommendedScenesMax ?? 0;
      const { summary } = await runEpisodeStoryboardBatch({
        project: activeProject,
        episodeId: activeEpisode.id,
        cartridge: activeCartridge,
        aiConfig: aiModelConfig,
        maxScenes: Math.max(activeEpisode.scenes.length, budgetSceneCap),
        targetShotCount: 4,
        regenerateAll,
        onProgress: (index, total, sc) => {
          setSimplePipelineProgress(
            `正在并行生成分镜并编译 Prompt（第 ${index}/${total} 场「${sc.title}」等）…`
          );
        },
        onSceneSettled: (updated) => {
          setProjects((prev) =>
            prev.map((p) => {
              if (p.id !== updated.id) return p;
              const merged: Project = {
                ...p,
                episodes: updated.episodes,
                checkpoints: updated.checkpoints,
                activityLog: updated.activityLog,
                updatedAt: updated.updatedAt,
              };
              return {
                ...merged,
                qaIssues: runGovernanceQA(merged, activeCartridge),
              };
            })
          );
        },
      });
      const totalShots = summary.succeededScenes.reduce((sum, s) => sum + s.shotCount, 0);
      if (summary.failedScenes.length > 0) {
        showToast(
          `完成 ${summary.succeededScenes.length} 场（${totalShots} 镜），${summary.failedScenes.length} 场失败已保留断点，可直接续跑。`
        );
      } else if (summary.reconciliationRejected) {
        showToast(
          `已生成 ${totalShots} 镜，但 S3 结构对账打回：${summary.reconciliationDetail}`
        );
      } else {
        showToast(`已生成并编译 ${totalShots} 个分镜 Prompt。`);
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : '生成分镜失败（已完成场次已保留）');
    } finally {
      setSimplePipelineBusy(false);
      setSimplePipelineProgress('');
    }
  };

  return (
    <div className="min-h-screen bg-[#F7F8FA] text-zinc-900 flex">
      {studioMode === 'pro' && (
        <Sidebar
          activeView={activeView}
          onSelectView={setActiveView}
          activeProject={activeProject}
          activeCartridge={activeCartridge}
          onSwitchEpisode={(epId) => {
            mutateActiveProject((p) => ({ ...p, activeEpisodeId: epId }));
            setSelectedShotId('');
          }}
          openQACount={openQACount}
          pendingMemoryCount={pendingMemoryCount}
          mobileOpen={mobileMenuOpen}
          onCloseMobile={() => setMobileMenuOpen(false)}
        />
      )}

      <div className="flex-1 min-w-0 flex flex-col">
        <TopBar
          activeView={activeView}
          projects={projects}
          activeProject={activeProject}
          activeEpisode={activeEpisode}
          activeCartridge={activeCartridge}
          studioMode={studioMode}
          onSelectProject={(id) => {
            setActiveProjectId(id);
            setSelectedShotId('');
          }}
          onToggleStudioMode={() => {
            setCanvasOpen(false);
            setStudioMode((m) => {
              const next = m === 'simple' ? 'pro' : 'simple';
              if (next === 'simple' && activeView === 'settings') {
                setActiveView('prep');
              }
              return next;
            });
          }}
          onOpenMobileMenu={() => setMobileMenuOpen(true)}
          onOpenNewProject={() => setNewProjectOpen(true)}
          onRunQA={() => {
            mutateActiveProject((p) => p, true);
            setActiveView('qa');
            showToast('已完成全量三道防线 QA 扫描。');
          }}
          onExportPack={() => handleExportMarkdown('universal')}
          onExportFullProject={handleExportFullProject}
          onRunQuickSkill={viewExpertId ? () => handleRunExpert(viewExpertId) : undefined}
          isSkillRunning={isSkillRunning}
          onOpenCanvas={
            storageAdapter.isDesktop()
              ? async () => {
                  if (canvasOpen) {
                    setCanvasOpen(false);
                    if (activeProject.canvasBinding?.canvasProjectId && canvasStatus?.running) {
                      try {
                        await pullAndSyncCanvas(activeProject);
                      } catch {
                        // ignore
                      }
                    }
                    return;
                  }
                  setCanvasBusy(true);
                  try {
                    const st = canvasStatus?.running
                      ? canvasStatus
                      : await yoyoCanvasClient.ensureRunning();
                    setCanvasStatus(st);
                    if (!activeProject.canvasBinding?.canvasProjectId) {
                      const report = await yoyoCanvasClient.syncProjectToCanvas(
                        activeProject,
                        workspaceDir,
                        { cartridge: activeCartridge }
                      );
                      setProjects((prev) =>
                        prev.map((p) =>
                          p.id === report.project.id
                            ? { ...p, canvasBinding: report.project.canvasBinding }
                            : p
                        )
                      );
                    }
                    setCanvasOpen(true);
                  } catch (err) {
                    showToast(
                      typeof err === 'string'
                        ? err
                        : err instanceof Error
                          ? err.message
                          : '无法启动 YoYo 画布'
                    );
                  } finally {
                    setCanvasBusy(false);
                  }
                }
              : undefined
          }
          canvasRunning={Boolean(canvasStatus?.running)}
          canvasOpen={canvasOpen}
          canvasBusy={canvasBusy}
        />

        {toast && (
          <div className="fixed bottom-5 right-5 z-50 max-w-md bg-zinc-900 text-white text-[12px] px-4 py-2.5 rounded-md shadow-lg">
            {toast}
          </div>
        )}

        <main className="flex-1 p-4 sm:p-6 max-w-[1440px] w-full mx-auto">
          {studioMode === 'simple' && activeView !== 'settings' && (
            <SimpleStudioView
              key={`${activeProject.id}-${activeEpisode?.id ?? ''}`}
              project={activeProject}
              episode={activeEpisode}
              activeCartridge={activeCartridge}
              publishedCartridges={publishedCartridges}
              pipelineBusy={simplePipelineBusy}
              pipelineProgress={simplePipelineProgress}
              canvasBusy={canvasBusy}
              generatingAssetIds={generatingAssetIds}
              generatingShotIds={generatingShotIds}
              canvasCandidates={canvasCandidates}
              onAdoptAssetCandidate={(assetId, cand) => void handleAdoptAssetCandidate(assetId, cand)}
              onSwitchEpisode={(epId) => {
                mutateActiveProject((p) => ({ ...p, activeEpisodeId: epId }));
                setSelectedShotId('');
              }}
              onInsertOrSwapCartridge={handleInsertOrSwapCartridge}
              onRunOneClick={(input) => void handleSimpleOneClick(input)}
              onRegenerateScenes={() => void handleSimpleRegenerateScenes()}
              onRunPrepAssets={() => void handleSimpleRunPrepAssets()}
              onGenerateShotsPipeline={(regen) => void handleSimpleGenerateShots(regen)}
              onUpdateProject={(updater, runQA) => mutateActiveProject(updater, runQA)}
              onSyncToCanvas={
                storageAdapter.isDesktop() ? () => void handleSimpleSyncToCanvas() : undefined
              }
              onGenerateAssetInCanvas={
                storageAdapter.isDesktop()
                  ? (asset) => void handleSimpleGenerateAssetInCanvas(asset)
                  : undefined
              }
              onBatchGenerateAssetsInCanvas={
                storageAdapter.isDesktop()
                  ? () => void handleSimpleBatchGenerateAssetsInCanvas()
                  : undefined
              }
              onGenerateShotInCanvas={
                storageAdapter.isDesktop()
                  ? (shot, providerId) => void handleSimpleGenerateShotInCanvas(shot, providerId)
                  : undefined
              }
              onBatchGenerateShotsInCanvas={
                storageAdapter.isDesktop()
                  ? (providerId) => void handleSimpleBatchGenerateShotsInCanvas(providerId)
                  : undefined
              }
              onSelectShotTake={(shotId, nodeId) => {
                if (!activeEpisode) return;
                mutateActiveProject((p) => ({
                  ...p,
                  episodes: p.episodes.map((ep) =>
                    ep.id === activeEpisode.id
                      ? {
                          ...ep,
                          shots: ep.shots.map((sh) =>
                            sh.id === shotId ? { ...sh, selectedTakeNodeId: nodeId } : sh
                          ),
                        }
                      : ep
                  ),
                }));
              }}
              onMergeFinalVideo={
                storageAdapter.isDesktop()
                  ? (orderedNodeIds, title) =>
                      void handleSimpleMergeFinalVideo(orderedNodeIds, title)
                  : undefined
              }
              onOpenSettings={() => setActiveView('settings')}
              onSwitchToPro={() => {
                setStudioMode('pro');
                setActiveView('prep');
              }}
              onExportMarkdown={handleExportMarkdown}
              translatingH3={translatingH3}
              onTranslateH3Prompts={(shotIds, force, silent = false) =>
                void handleTranslateH3Prompts(shotIds, force, silent)
              }
              onNotify={showToast}
            />
          )}

          {studioMode === 'simple' && activeView === 'settings' && (
            <div className="mb-4">
              <button
                type="button"
                onClick={() => setActiveView('prep')}
                className="text-xs font-medium text-[#C2410C] hover:underline"
              >
                ← 返回极简创作工作台
              </button>
            </div>
          )}

          {studioMode === 'pro' && activeView === 'projects' && (
            <ProjectsWorkspace
              projects={projects}
              pouchCartridges={allPouchCartridges}
              activeProjectId={activeProject.id}
              onSelectProject={(id) => {
                setActiveProjectId(id);
                setSelectedShotId('');
              }}
              onOpenProjectPrep={(id) => {
                setActiveProjectId(id);
                setSelectedShotId('');
                setActiveView('prep');
              }}
              onDeleteProject={handleDeleteProject}
            />
          )}

          {studioMode === 'pro' && activeView === 'prep' && (
            <PrepGateWorkspace
              project={activeProject}
              cartridge={activeCartridge}
              publishedCartridges={publishedCartridges}
              onInsertOrSwapCartridge={handleInsertOrSwapCartridge}
              onUpdateSynopsis={handleUpdateSynopsis}
              onRunAIPrep={handleRunAIPrep}
              isAIPrepRunning={isAIPrepRunning}
              aiPrepError={aiPrepError}
              onApplyAIPrep={handleApplyAIPrep}
              onUpdateRoutingTags={handleUpdateRoutingTags}
              onSelectTone={(toneId) =>
                mutateActiveProject((p) => ({ ...p, selectedToneId: toneId }))
              }
              onLockTone={handleLockTone}
              onUpdateVisualConstitution={(patch: Partial<VisualConstitution>) =>
                mutateActiveProject((p) => ({
                  ...p,
                  visualConstitution: { ...p.visualConstitution, ...patch },
                }))
              }
              onUpdateStory={(patch: Partial<StoryData>) =>
                mutateActiveProject((p) => ({
                  ...p,
                  story: { ...p.story, ...patch },
                }))
              }
              onUpdateCharacterProfile={(profileId: string, patch: Partial<CharacterProfile>) =>
                mutateActiveProject((p) => ({
                  ...p,
                  characterProfiles: p.characterProfiles.map((cp) =>
                    cp.id === profileId ? { ...cp, ...patch } : cp
                  ),
                }))
              }
              onLockVisualConstitution={handleLockVisualConstitution}
              onToggleKeyDecision={(decisionId) =>
                mutateActiveProject(
                  (p) => ({
                    ...p,
                    visualConstitution: {
                      ...p.visualConstitution,
                      keyDecisions: p.visualConstitution.keyDecisions.map((d) =>
                        d.id === decisionId
                          ? {
                              ...d,
                              status: d.status === '已锁定' ? '待决策' : '已锁定',
                              updatedAt: new Date().toISOString(),
                            }
                          : d
                      ),
                    },
                  }),
                  true
                )
              }
              onAddKeyDecision={(topic, decision, rationale) =>
                mutateActiveProject(
                  (p) => ({
                    ...p,
                    visualConstitution: {
                      ...p.visualConstitution,
                      keyDecisions: [
                        ...p.visualConstitution.keyDecisions,
                        {
                          id: `dec-${Date.now().toString(36)}`,
                          topic,
                          decision,
                          rationale: rationale || '导演审定',
                          status: '待决策',
                          owner: '导演',
                          updatedAt: new Date().toISOString(),
                        },
                      ],
                    },
                  }),
                  true
                )
              }
              onUpdateProjectExtension={(key, value) =>
                mutateActiveProject(
                  (p) => ({
                    ...p,
                    typeExtensions: { ...p.typeExtensions, [key]: value },
                  }),
                  true
                )
              }
              onApproveGreenlightGate={handleApproveGreenlightGate}
              onUnfreezeItem={handleUnfreezeItem}
              onNavigate={setActiveView}
            />
          )}

          {studioMode === 'pro' && activeView === 'assets' && (
            <AssetCenter
              project={activeProject}
              cartridge={activeCartridge}
              onCreateAsset={(asset: Asset) =>
                mutateActiveProject((p) => ({ ...p, assets: [...p.assets, asset] }), true)
              }
              onUpdateAsset={(assetId, patch) =>
                mutateActiveProject(
                  (p) => ({
                    ...p,
                    assets: p.assets.map((a) => {
                      if (a.id !== assetId) return a;
                      const merged = patch.referenceImageUrl !== undefined
                        ? applyAssetImageReplacement(
                            { ...a, ...patch },
                            patch.referenceImageUrl,
                            patch.referenceStorageKey
                          )
                        : { ...a, ...patch, updatedAt: new Date().toISOString() };
                      return merged;
                    }),
                  }),
                  true
                )
              }
              onLockAsset={handleLockAsset}
              onUnfreezeAsset={handleUnfreezeItem}
              onInspectAssetImage={(asset) => void handleInspectAssetImage(asset)}
              inspectingAssetIds={inspectingAssetIds}
              onGenerateAssetImage={
                storageAdapter.isDesktop()
                  ? (asset) => void handleSimpleGenerateAssetInCanvas(asset)
                  : undefined
              }
              generatingAssetIds={generatingAssetIds}
              canvasCandidates={canvasCandidates}
              onAdoptAssetCandidate={(assetId, cand) => void handleAdoptAssetCandidate(assetId, cand)}
              onDeleteAsset={(assetId) =>
                mutateActiveProject(
                  (p) => ({ ...p, assets: p.assets.filter((a) => a.id !== assetId) }),
                  true
                )
              }
            />
          )}

          {studioMode === 'pro' && activeView === 'memory' && (
            <MemoryLedgerWorkspace
              project={activeProject}
              onCommitProposal={handleCommitMemoryProposal}
              onRejectProposal={handleRejectMemoryProposal}
              onAddProposal={handleAddMemoryProposal}
            />
          )}

          {studioMode === 'pro' && activeView === 'episodes' && activeEpisode && (
            <EpisodeScenesWorkspace
              project={activeProject}
              episode={activeEpisode}
              cartridge={activeCartridge}
              onSwitchEpisode={(epId) => {
                mutateActiveProject((p) => ({ ...p, activeEpisodeId: epId }));
                setSelectedShotId('');
              }}
              onCreateEpisode={handleCreateEpisode}
              onUpdateEpisode={(epId, patch) =>
                mutateActiveProject(
                  (p) => ({
                    ...p,
                    episodes: p.episodes.map((e) => (e.id === epId ? { ...e, ...patch } : e)),
                  }),
                  true
                )
              }
              onUpdateEpisodeExtension={(epId, key, value) =>
                mutateActiveProject(
                  (p) => ({
                    ...p,
                    episodes: p.episodes.map((e) =>
                      e.id === epId
                        ? { ...e, typeExtensions: { ...e.typeExtensions, [key]: value } }
                        : e
                    ),
                  }),
                  true
                )
              }
              onSettleEpisode={handleSettleEpisode}
              onAddScene={(epId, scene: Scene) =>
                mutateActiveProject(
                  (p) => ({
                    ...p,
                    episodes: p.episodes.map((e) => {
                      if (e.id !== epId) return e;
                      const nextEp = { ...e, scenes: [...e.scenes, scene] };
                      return { ...nextEp, stateLedger: syncEpisodeStateLedger(p, nextEp) };
                    }),
                  }),
                  true
                )
              }
              onUpdateScene={(epId, sceneId, patch) =>
                mutateActiveProject(
                  (p) => ({
                    ...p,
                    episodes: p.episodes.map((e) => {
                      if (e.id !== epId) return e;
                      const nextEp = {
                        ...e,
                        scenes: e.scenes.map((sc) =>
                          sc.id === sceneId ? { ...sc, ...patch } : sc
                        ),
                      };
                      return { ...nextEp, stateLedger: syncEpisodeStateLedger(p, nextEp) };
                    }),
                  }),
                  true
                )
              }
              onDeleteScene={(epId, sceneId) =>
                mutateActiveProject(
                  (p) => ({
                    ...p,
                    episodes: p.episodes.map((e) => {
                      if (e.id !== epId) return e;
                      const nextEp = {
                        ...e,
                        scenes: e.scenes.filter((sc) => sc.id !== sceneId),
                        shots: e.shots.filter((sh) => sh.sceneId !== sceneId),
                      };
                      return { ...nextEp, stateLedger: syncEpisodeStateLedger(p, nextEp) };
                    }),
                  }),
                  true
                )
              }
              onLockStructurePlan={(epId) => {
                mutateActiveProject(
                  (p) => ({
                    ...p,
                    episodes: p.episodes.map((e) =>
                      e.id === epId
                        ? finalizeEpisodeStructureAndLedger(p, e, activeCartridge)
                        : e
                    ),
                  }),
                  true
                );
                showToast(`已按卡带预算算定并锁定 ${epId} 的总时长、场配比、反转落点与状态线台账（S2/S3）。`);
              }}
              onSyncStateLedger={(epId) => {
                mutateActiveProject(
                  (p) => ({
                    ...p,
                    episodes: p.episodes.map((e) =>
                      e.id === epId ? { ...e, stateLedger: syncEpisodeStateLedger(p, e) } : e
                    ),
                  }),
                  true
                );
                showToast(`已刷新 ${epId} 状态线台账（S2）。`);
              }}
              onMarkStateWhiteSpace={(epId, entryId, reason) => {
                mutateActiveProject(
                  (p) => ({
                    ...p,
                    episodes: p.episodes.map((e) =>
                      e.id === epId
                        ? {
                            ...e,
                            stateLedger: markStateLineAsDesignWhiteSpace(
                              e.stateLedger ?? [],
                              entryId,
                              reason
                            ),
                          }
                        : e
                    ),
                  }),
                  true
                );
                showToast('已将该未闭环状态线显式登记为 S4「设计留白」，QA 将不再误判。');
              }}
              onResolveStateLine={(epId, entryId, resolvedInSceneId) => {
                mutateActiveProject(
                  (p) => ({
                    ...p,
                    episodes: p.episodes.map((e) =>
                      e.id === epId
                        ? {
                            ...e,
                            stateLedger: (e.stateLedger ?? []).map((entry) =>
                              entry.id === entryId
                                ? {
                                    ...entry,
                                    resolvedInSceneId,
                                    designWhiteSpace: false,
                                    designWhiteSpaceReason: undefined,
                                  }
                                : entry
                            ),
                          }
                        : e
                    ),
                  }),
                  true
                );
                showToast(`已将台账条目 ${entryId} 标记为在 ${resolvedInSceneId} 闭环。`);
              }}
              onRunAIScenes={handleRunAIScenes}
              isAIScenesRunning={isAIScenesRunning}
              aiScenesError={aiScenesError}
              onApplyAIScenes={handleApplyAIScenes}
              onNavigate={setActiveView}
            />
          )}

          {studioMode === 'pro' && activeView === 'storyboard' && activeEpisode && (
            <StoryboardShotsWorkspace
              project={activeProject}
              episode={activeEpisode}
              cartridge={activeCartridge}
              selectedShotId={activeShot?.id ?? ''}
              onSelectShot={setSelectedShotId}
              onAddShot={handleAddShot}
              onUpdateShot={(epId, shotId, patch) =>
                mutateActiveProject(
                  (p) => ({
                    ...p,
                    episodes: p.episodes.map((e) =>
                      e.id === epId
                        ? {
                            ...e,
                            shots: e.shots.map((sh) =>
                              sh.id === shotId ? { ...sh, ...patch } : sh
                            ),
                          }
                        : e
                    ),
                  }),
                  true
                )
              }
              onDeleteShot={(epId, shotId) =>
                mutateActiveProject(
                  (p) => ({
                    ...p,
                    episodes: p.episodes.map((e) =>
                      e.id === epId
                        ? { ...e, shots: e.shots.filter((sh) => sh.id !== shotId) }
                        : e
                    ),
                  }),
                  true
                )
              }
              onRegisterTake={(epId, take: ShotTake) =>
                mutateActiveProject(
                  (p) => ({
                    ...p,
                    episodes: p.episodes.map((e) =>
                      e.id === epId ? { ...e, takes: [...e.takes, take] } : e
                    ),
                  }),
                  true
                )
              }
              onReviewTake={handleReviewTake}
              onRunAIShots={handleRunAIShots}
              isAIShotsRunning={isAIShotsRunning}
              aiShotsError={aiShotsError}
              onApplyAIShots={handleApplyAIShots}
              onGenerateShotMedia={
                storageAdapter.isDesktop()
                  ? async (shot, kind) => {
                      try {
                        const st = canvasStatus?.running
                          ? canvasStatus
                          : await yoyoCanvasClient.ensureRunning();
                        setCanvasStatus(st);
                        const report = await yoyoCanvasClient.syncProjectToCanvas(
                          activeProject,
                          workspaceDir,
                          { cartridge: activeCartridge }
                        );
                        setProjects((prev) =>
                          prev.map((p) =>
                            p.id === report.project.id
                              ? { ...p, canvasBinding: report.project.canvasBinding }
                              : p
                          )
                        );
                        const nodeId = report.project.canvasBinding?.shotNodeMap[shot.id];
                        const canvasProjectId = report.project.canvasBinding?.canvasProjectId;
                        if (!nodeId || !canvasProjectId) {
                          throw new Error('未能定位该分镜在画布中的节点');
                        }
                        setCanvasGeneratingShotIds((prev) => new Set([...prev, shot.id]));
                        const res = await yoyoCanvasClient.triggerNodeGeneration(
                          canvasProjectId,
                          nodeId,
                          kind,
                          kind === 'video' ? shot.durationSec : undefined
                        );
                        if (res.status === 'failed') {
                          setCanvasGeneratingShotIds((prev) => {
                            const next = new Set(prev);
                            next.delete(shot.id);
                            return next;
                          });
                          showToast(res.error || '画布生成启动失败');
                        } else {
                          showToast(
                            `已提交 ${shot.code} ${kind === 'video' ? '视频' : '首帧'}到 YoYo 画布生成（将自动同步回主控台）`
                          );
                        }
                      } catch (err) {
                        showToast(err instanceof Error ? err.message : '提交生成任务失败');
                      }
                    }
                  : undefined
              }
              generatingShotIds={generatingShotIds}
            />
          )}

          {studioMode === 'pro' && activeView === 'prompts' && activeEpisode && (
            <PromptWorkspace
              project={activeProject}
              episode={activeEpisode}
              cartridge={activeCartridge}
              selectedShotId={activeShot?.id ?? ''}
              onSelectShot={setSelectedShotId}
              onCompileShot={handleCompileShot}
              onCompileAllStale={handleCompileAllStale}
              onSaveManualPrompt={handleSaveManualPrompt}
              onUpdateManualNegatives={(epId, shotId, manualNegatives) =>
                mutateActiveProject(
                  (p) => ({
                    ...p,
                    episodes: p.episodes.map((e) =>
                      e.id === epId
                        ? {
                            ...e,
                            shots: e.shots.map((sh) =>
                              sh.id === shotId
                                ? { ...sh, manualNegativeAdditions: manualNegatives }
                                : sh
                            ),
                          }
                        : e
                    ),
                  }),
                  true
                )
              }
              onSwitchPromptVersion={(epId, shotId, version) =>
                mutateActiveProject(
                  (p) => ({
                    ...p,
                    episodes: p.episodes.map((e) =>
                      e.id === epId
                        ? {
                            ...e,
                            shots: e.shots.map((sh) =>
                              sh.id === shotId ? { ...sh, activePromptVersion: version } : sh
                            ),
                          }
                        : e
                    ),
                  }),
                  true
                )
              }
              onRunMockJob={handleRunMockJob}
              onExportMarkdown={handleExportMarkdown}
              translatingH3={translatingH3}
              onTranslateH3Prompts={(shotIds, force, silent = false) =>
                void handleTranslateH3Prompts(shotIds, force, silent)
              }
              onChangeProviderId={(nextProviderId) =>
                mutateActiveProject((p) => ({ ...p, preferredProviderId: nextProviderId }), false)
              }
              onGenerateShotMedia={
                storageAdapter.isDesktop()
                  ? async (shot, kind, providerId) => {
                      try {
                        const st = canvasStatus?.running
                          ? canvasStatus
                          : await yoyoCanvasClient.ensureRunning();
                        setCanvasStatus(st);
                        const report = await yoyoCanvasClient.syncProjectToCanvas(
                          { ...activeProject, preferredProviderId: providerId },
                          workspaceDir,
                          {
                            providerId,
                            cartridge: activeCartridge,
                            overwriteModifiedPrompts: true,
                          }
                        );
                        setProjects((prev) =>
                          prev.map((p) =>
                            p.id === report.project.id
                              ? {
                                  ...p,
                                  preferredProviderId: providerId,
                                  canvasBinding: report.project.canvasBinding,
                                }
                              : p
                          )
                        );
                        const nodeId = report.project.canvasBinding?.shotNodeMap[shot.id];
                        const canvasProjectId = report.project.canvasBinding?.canvasProjectId;
                        if (!nodeId || !canvasProjectId) {
                          throw new Error('未能定位该分镜在画布中的节点');
                        }
                        setCanvasGeneratingShotIds((prev) => new Set([...prev, shot.id]));
                        const res = await yoyoCanvasClient.triggerNodeGeneration(
                          canvasProjectId,
                          nodeId,
                          kind,
                          kind === 'video' ? shot.durationSec : undefined
                        );
                        if (res.status === 'failed') {
                          setCanvasGeneratingShotIds((prev) => {
                            const next = new Set(prev);
                            next.delete(shot.id);
                            return next;
                          });
                          showToast(res.error || '画布生成启动失败');
                        } else {
                          showToast(
                            `已用「${providerId}」适配词提交 ${shot.code} ${kind === 'video' ? '视频' : '首帧'}生成`
                          );
                        }
                      } catch (err) {
                        showToast(err instanceof Error ? err.message : '提交生成任务失败');
                      }
                    }
                  : undefined
              }
              generatingShotIds={generatingShotIds}
              onMergeFinalVideo={
                storageAdapter.isDesktop()
                  ? async (orderedNodeIds, title) => {
                      setCanvasBusy(true);
                      try {
                        const st = canvasStatus?.running
                          ? canvasStatus
                          : await yoyoCanvasClient.ensureRunning();
                        setCanvasStatus(st);
                        const { project: updatedProj, deliverable } =
                          await yoyoCanvasClient.mergeFinalVideo(
                            activeProject,
                            workspaceDir,
                            orderedNodeIds,
                            title
                          );
                        setProjects((prev) =>
                          prev.map((p) => (p.id === updatedProj.id ? updatedProj : p))
                        );
                        showToast(`已合成粗剪成片：${deliverable.title}`);
                      } catch (err) {
                        showToast(err instanceof Error ? err.message : '合成全片失败');
                      } finally {
                        setCanvasBusy(false);
                      }
                    }
                  : undefined
              }
              isMergingVideo={canvasBusy}
            />
          )}

          {studioMode === 'pro' && activeView === 'qa' && (
            <QACenter
              project={activeProject}
              episode={activeEpisode}
              cartridge={activeCartridge}
              onRunQA={() => {
                mutateActiveProject((p) => p, true);
                showToast('全量三道防线 QA 校验已刷新。');
              }}
              onRunAIQA={handleRunAIQA}
              isAIQARunning={isAIQARunning}
              aiQAError={aiQAError}
              onApplyFix={(issueId) => {
                mutateActiveProject((p) => applyConfirmedQAFix(p, activeCartridge, issueId));
                showToast('已人工确认并应用该项 QA 修复。');
              }}
              onAcknowledgeIssue={(issueId) =>
                mutateActiveProject((p) => ({
                  ...p,
                  qaIssues: p.qaIssues.map((i) =>
                    i.id === issueId ? { ...i, status: 'acknowledged' } : i
                  ),
                }))
              }
              onJumpToTarget={handleJumpToQATarget}
            />
          )}

          {studioMode === 'pro' && activeView === 'workshop' && (
            <CartridgeWorkshopWorkspace
              officialCartridges={OFFICIAL_CARTRIDGES}
              userCartridges={userPouchCartridges}
              projects={projects}
              mountPointGaps={mountPointGaps}
              onSaveUserCartridge={handleSaveUserCartridge}
              onDeleteUserCartridge={handleDeleteUserCartridge}
              onRecordMountPointGap={handleRecordMountPointGap}
              onNotify={showToast}
              aiModelConfig={aiModelConfig}
            />
          )}

          {studioMode === 'pro' && activeView === 'guide' && (
            <UserGuideWorkspace
              onNavigate={setActiveView}
              onOpenNewProject={() => setNewProjectOpen(true)}
            />
          )}

          {activeView === 'settings' && (
            <SettingsExtensions
              project={activeProject}
              activeCartridge={activeCartridge}
              pouchCartridges={allPouchCartridges}
              hydratedExperts={hydratedExperts}
              redlineTamperNotices={redlineTamperDetected}
              aiModelConfig={aiModelConfig}
              onChangeAIModelConfig={setAiModelConfig}
              workspaceDir={workspaceDir}
              llmStore={llmStore}
              agyStatus={agyStatus}
              onChangeWorkspaceDir={async (dir, migrate) => {
                const nextDir = await storageAdapter.setWorkspaceDir(dir, migrate);
                setWorkspaceDir(nextDir);
                showToast(`本地工作区已切换至：${nextDir}`);
              }}
              onSaveLlmStore={async (nextStore) => {
                const saved = await saveLlmStore(nextStore);
                setLlmStore(saved);
              }}
              onRefreshAgyStatus={async () => {
                const st = await probeAgyStatus();
                setAgyStatus(st);
              }}
              onNavigate={setActiveView}
              onUpdateExpertMethod={(expertId, method, enabled) => {
                if (!activeCartridge) return;
                const cartId = activeCartridge.manifest.id;
                setExpertOverrides((prev) => ({
                  ...prev,
                  [cartId]: {
                    ...(prev[cartId] ?? {}),
                    [expertId]: { method, enabled },
                  },
                }));
              }}
              onResetExpertMethod={(expertId) => {
                if (!activeCartridge) return;
                const cartId = activeCartridge.manifest.id;
                setExpertOverrides((prev) => {
                  const nextCart = { ...(prev[cartId] ?? {}) };
                  delete nextCart[expertId];
                  return { ...prev, [cartId]: nextCart };
                });
                showToast('已恢复该专家的卡带默认方法段。');
              }}
              onTestRunExpert={handleRunExpert}
              isSkillRunning={isSkillRunning}
              onExportJSON={handleExportJSON}
              onImportJSON={handleImportJSON}
              onResetWorkspace={() => {
                localStorage.removeItem(STORAGE_KEY_PROJECTS);
                localStorage.removeItem(STORAGE_KEY_EXPERT_OVERRIDES);
                setProjects(INITIAL_SEED_PROJECTS);
                setActiveProjectId(INITIAL_SEED_PROJECTS[0].id);
                setExpertOverrides({});
                setActiveView('prep');
                showToast('已重置为全部 3 套官方示例项目（收纳包自建卡带已保留）。');
              }}
            />
          )}
        </main>
      </div>

      <NewProjectModal
        open={newProjectOpen}
        publishedCartridges={publishedCartridges}
        onClose={() => setNewProjectOpen(false)}
        onCreate={handleCreateProject}
      />

      {activeCartridge && (
        <SkillProposalModal
          proposal={activeProposal}
          cartridge={activeCartridge}
          onClose={() => setActiveProposal(null)}
          onApply={handleApplyProposal}
        />
      )}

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
              }`}
              className="w-full h-full border-0"
            />
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
