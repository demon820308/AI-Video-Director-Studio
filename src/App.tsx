import React, { useEffect, useMemo, useState } from 'react';
import type {
  AIModelConfig,
  AIPrepProposal,
  AISceneBreakdownProposal,
  AIShotStoryboardProposal,
  Asset,
  CharacterProfile,
  Episode,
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
  compileShotPrompt,
  createMockGenerationJob,
  deriveNegativeConstraints,
  getProviderAdapter,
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
  DEFAULT_AI_MODEL_CONFIG,
  requestAIContinuityQA,
  requestAIPrepProposal,
  requestAISceneBreakdown,
  requestAIShotStoryboard,
} from './machine/aiGeneratorClient';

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
        (parsed.provider === 'gemini' ||
          parsed.provider === 'openai' ||
          parsed.provider === 'anthropic') &&
        typeof parsed.model === 'string'
      ) {
        const baseUrl =
          parsed.provider !== 'gemini' && typeof parsed.baseUrl === 'string' && parsed.baseUrl.trim()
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
  const [activeView, setActiveView] = useState<WorkspaceView>('prep');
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
  const [toast, setToast] = useState<string | null>(null);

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
        ...(aiModelConfig.provider !== 'gemini' && aiModelConfig.baseUrl?.trim()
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

  const allPouchCartridges = useMemo(
    () => [...OFFICIAL_CARTRIDGES, ...userPouchCartridges],
    [userPouchCartridges]
  );

  const publishedCartridges = useMemo(
    () => allPouchCartridges.filter((c) => c.manifest.published),
    [allPouchCartridges]
  );

  const activeProject = useMemo(
    () => projects.find((p) => p.id === activeProjectId) ?? projects[0],
    [projects, activeProjectId]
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
          inputScript: input.synopsis,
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
  };

  const handleDuplicateProject = (projectId: string) => {
    const src = projects.find((p) => p.id === projectId);
    if (!src) return;
    const now = new Date().toISOString();
    const copy: Project = {
      ...JSON.parse(JSON.stringify(src)),
      id: `proj-${Date.now().toString(36)}`,
      title: `${src.title}（副本）`,
      createdAt: now,
      updatedAt: now,
    };
    setProjects((prev) => [copy, ...prev]);
    showToast(`已复制项目副本《${copy.title}》。`);
  };

  const handleDeleteProject = (projectId: string) => {
    if (projects.length <= 1) return;
    const remaining = projects.filter((p) => p.id !== projectId);
    setProjects(remaining);
    if (activeProjectId === projectId) {
      setActiveProjectId(remaining[0].id);
    }
    showToast('已删除该项目。');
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
    mutateActiveProject((p) => {
      const now = new Date().toISOString();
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
        completedUnits: ['colorScript', 'lightingRatio', 'colorTempSpec', 'focalLengthSpec'],
        humanApproved: true,
        notes: '视觉宪法经人工定稿锁定',
      });
    }, true);
    showToast('视觉宪法已定稿锁定（进入只读状态）。');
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
  const handleLockAsset = (assetId: string) => {
    mutateActiveProject(
      (p) => ({
        ...p,
        updatedAt: new Date().toISOString(),
        assets: p.assets.map((a) =>
          a.id === assetId
            ? {
                ...a,
                status: '已定版',
                humanConfirmed: true,
                staleReason: undefined,
                version: a.staleReason ? a.version + 1 : a.version,
                updatedAt: new Date().toISOString(),
              }
            : a
        ),
      }),
      true
    );
    showToast('资产已由人工定版锁定。');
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
      const hydratedShot: Shot = {
        ...shot,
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
      const resp = await fetch('/api/skills/execute', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          skillId: expert.id,
          skillName: `${activeCartridge.manifest.name} · ${expert.name}`,
          systemInstruction,
          contextPayload: payload,
          userDirective: `请基于投影字段 (${projectedKeys.join(', ')}) 输出可执行的结构化中文提案，目标字段仅限白名单：${expert.writableFields.join(', ')}。`,
          aiConfig: aiModelConfig,
        }),
      });
      if (resp.ok) {
        const data = await resp.json();
        const r = data.result ?? {};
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

      if (options.applyConstitution && !p.visualConstitution.locked) {
        const draft = proposal.visualConstitutionDraft;
        if (draft) {
          next = {
            ...next,
            visualConstitution: {
              ...next.visualConstitution,
              coreTheme: draft.coreTheme || next.visualConstitution.coreTheme,
              toneAndPacing: draft.toneAndPacing || next.visualConstitution.toneAndPacing,
              visualGrammar: draft.visualGrammar || next.visualConstitution.visualGrammar,
              colorScript: draft.colorScript || next.visualConstitution.colorScript,
              lightingRatio: draft.lightingRatio || next.visualConstitution.lightingRatio,
              colorTempSpec: draft.colorTempSpec || next.visualConstitution.colorTempSpec,
              focalLengthSpec: draft.focalLengthSpec || next.visualConstitution.focalLengthSpec,
              lightingRules: draft.lightingRules || next.visualConstitution.lightingRules,
              cameraRules: draft.cameraRules || next.visualConstitution.cameraRules,
              continuityRules: draft.continuityRules || next.visualConstitution.continuityRules,
            },
          };
        }
        const projExtDrafts = proposal.projectExtensionsDraft ?? [];
        if (projExtDrafts.length > 0) {
          const nextExt = { ...next.typeExtensions };
          for (const kv of projExtDrafts) {
            nextExt[kv.key] = kv.value;
          }
          next = { ...next, typeExtensions: nextExt };
        }
        appliedParts.push('视觉宪法与项目字段');
      }

      if (options.applyProfiles && proposal.characterProfiles.length > 0) {
        const existingMap = new Map(
          next.characterProfiles.map((prof) => [prof.name.trim().toLowerCase(), prof])
        );
        const mergedProfiles: CharacterProfile[] = [...next.characterProfiles];
        proposal.characterProfiles.forEach((draft, idx) => {
          const key = draft.name.trim().toLowerCase();
          const prev = existingMap.get(key);
          if (prev) {
            const idxInArr = mergedProfiles.findIndex((item) => item.id === prev.id);
            if (idxInArr >= 0) {
              mergedProfiles[idxInArr] = {
                ...prev,
                roleSummary: draft.roleInStory || prev.roleSummary,
                motivationFromScript: draft.motivation || prev.motivationFromScript,
                visualAnchorFromScript: draft.visualAnchor || prev.visualAnchorFromScript,
                sourceQuote: draft.sourceQuote || prev.sourceQuote,
              };
            }
          } else {
            mergedProfiles.push({
              id: `prof-${Date.now().toString(36)}-${idx}`,
              name: draft.name,
              roleSummary: draft.roleInStory,
              motivationFromScript: draft.motivation,
              visualAnchorFromScript: draft.visualAnchor,
              sourceQuote: draft.sourceQuote,
            });
          }
        });
        next = { ...next, characterProfiles: mergedProfiles };
        appliedParts.push(`${proposal.characterProfiles.length} 个人物档案`);
      }

      if (options.applyAssets && proposal.assetsDraft.length > 0) {
        const existingNames = new Set(next.assets.map((a) => a.name.trim().toLowerCase()));
        const addedAssets: Asset[] = [];
        proposal.assetsDraft.forEach((draft, idx) => {
          if (existingNames.has(draft.name.trim().toLowerCase())) return;
          existingNames.add(draft.name.trim().toLowerCase());
          const attrRecord: Record<string, string> = {};
          for (const kv of draft.attributes) {
            attrRecord[kv.key] = kv.value;
          }
          addedAssets.push({
            id: `ast-${Date.now().toString(36)}-${idx}`,
            code: draft.code,
            name: draft.name,
            type: draft.type,
            status: '草稿',
            humanConfirmed: false,
            version: 1,
            summary: draft.summary,
            referenceAuthority: draft.referenceAuthority,
            tags: draft.tags,
            attributes: attrRecord,
            attachments: [],
            updatedAt: now,
          });
        });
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
              ? Array.from(new Set([...ep.castAssetIds, ...proposal.recommendedCastAssetIds]))
              : ep.castAssetIds;

          return {
            ...ep,
            scenes: mode === 'append' ? [...ep.scenes, ...builtScenes] : builtScenes,
            castAssetIds: nextCast,
            castConfirmed: applyCast ? false : ep.castConfirmed,
            typeExtensions: nextExt,
          };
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
          narrativePurpose: draft.narrativePurpose,
          shotScale: draft.shotScale,
          cameraPosition: draft.cameraPosition,
          cameraAngle: draft.cameraAngle,
          cameraMovement: draft.cameraMovement,
          composition: draft.composition,
          subjectPlacement: draft.subjectPlacement,
          action: draft.action,
          performance: draft.performance,
          emotion: draft.emotion,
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
          linkedAssetIds: draft.linkedAssetIds,
          status: '规划中',
          blocking: {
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
            },
          ],
        };
      });

      return {
        ...p,
        updatedAt: now,
        episodes: p.episodes.map((e) =>
          e.id === episodeId ? { ...e, shots: [...e.shots, ...newShots] } : e
        ),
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

  return (
    <div className="min-h-screen bg-[#F7F8FA] text-zinc-900 flex">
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

      <div className="flex-1 min-w-0 flex flex-col">
        <TopBar
          activeView={activeView}
          activeProject={activeProject}
          activeEpisode={activeEpisode}
          activeCartridge={activeCartridge}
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
        />

        {toast && (
          <div className="fixed bottom-5 right-5 z-50 max-w-md bg-zinc-900 text-white text-[12px] px-4 py-2.5 rounded-md shadow-lg">
            {toast}
          </div>
        )}

        <main className="flex-1 p-4 sm:p-6 max-w-[1440px] w-full mx-auto">
          {activeView === 'projects' && (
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
              onDuplicateProject={handleDuplicateProject}
              onDeleteProject={handleDeleteProject}
            />
          )}

          {activeView === 'prep' && (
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

          {activeView === 'assets' && (
            <AssetCenter
              project={activeProject}
              onCreateAsset={(asset: Asset) =>
                mutateActiveProject((p) => ({ ...p, assets: [...p.assets, asset] }), true)
              }
              onUpdateAsset={(assetId, patch) =>
                mutateActiveProject(
                  (p) => ({
                    ...p,
                    assets: p.assets.map((a) =>
                      a.id === assetId
                        ? { ...a, ...patch, updatedAt: new Date().toISOString() }
                        : a
                    ),
                  }),
                  true
                )
              }
              onLockAsset={handleLockAsset}
              onUnfreezeAsset={handleUnfreezeItem}
              onDeleteAsset={(assetId) =>
                mutateActiveProject(
                  (p) => ({ ...p, assets: p.assets.filter((a) => a.id !== assetId) }),
                  true
                )
              }
            />
          )}

          {activeView === 'memory' && (
            <MemoryLedgerWorkspace
              project={activeProject}
              onCommitProposal={handleCommitMemoryProposal}
              onRejectProposal={handleRejectMemoryProposal}
              onAddProposal={handleAddMemoryProposal}
            />
          )}

          {activeView === 'episodes' && activeEpisode && (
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
                    episodes: p.episodes.map((e) =>
                      e.id === epId ? { ...e, scenes: [...e.scenes, scene] } : e
                    ),
                  }),
                  true
                )
              }
              onUpdateScene={(epId, sceneId, patch) =>
                mutateActiveProject(
                  (p) => ({
                    ...p,
                    episodes: p.episodes.map((e) =>
                      e.id === epId
                        ? {
                            ...e,
                            scenes: e.scenes.map((sc) =>
                              sc.id === sceneId ? { ...sc, ...patch } : sc
                            ),
                          }
                        : e
                    ),
                  }),
                  true
                )
              }
              onDeleteScene={(epId, sceneId) =>
                mutateActiveProject(
                  (p) => ({
                    ...p,
                    episodes: p.episodes.map((e) =>
                      e.id === epId
                        ? {
                            ...e,
                            scenes: e.scenes.filter((sc) => sc.id !== sceneId),
                            shots: e.shots.filter((sh) => sh.sceneId !== sceneId),
                          }
                        : e
                    ),
                  }),
                  true
                )
              }
              onRunAIScenes={handleRunAIScenes}
              isAIScenesRunning={isAIScenesRunning}
              aiScenesError={aiScenesError}
              onApplyAIScenes={handleApplyAIScenes}
              onNavigate={setActiveView}
            />
          )}

          {activeView === 'storyboard' && activeEpisode && (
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
            />
          )}

          {activeView === 'prompts' && activeEpisode && (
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
            />
          )}

          {activeView === 'qa' && (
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

          {activeView === 'workshop' && (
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

          {activeView === 'guide' && (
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
    </div>
  );
}
