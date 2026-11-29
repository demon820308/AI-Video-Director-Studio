import type {
  Asset,
  Episode,
  MockGenerationJob,
  Project,
  PromptVersion,
  ProviderAdapterConfig,
  Shot,
  SkillCartridge,
} from '../types/studio';

export interface CompiledPromptOutput {
  masterPrompt: string;
  negativeConstraints: string;
  negativeItems: string[];
  continuityConstraints: string;
  sourceHash: string;
}

export interface ClipDeliveryGroup {
  groupId: string;
  sceneId: string;
  shotIds: string[];
  shotCodes: string[];
  totalDurationSec: number;
  reason: string;
}

export interface ProviderPromptAdaptation {
  providerId: string;
  providerName: string;
  adaptedPrompt: string;
  adaptedNegative: string;
  parameters: Record<string, string | number | boolean>;
  warnings: string[];
}

export interface VideoProviderAdapter {
  config: ProviderAdapterConfig;
  adaptPrompt: (input: {
    project: Project;
    shot: Shot;
    promptVersion: PromptVersion;
  }) => ProviderPromptAdaptation;
}

/**
 * Deterministic FNV-1a 32-bit hash for prompt staleness detection (PRD 3.5).
 */
export function computeDeterministicHash(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return `H${(hash >>> 0).toString(16).padStart(8, '0').toUpperCase()}`;
}

export function getActivePromptVersion(shot: Shot): PromptVersion | undefined {
  return (
    shot.promptVersions.find((v) => v.version === shot.activePromptVersion) ??
    shot.promptVersions[shot.promptVersions.length - 1]
  );
}

export function getLinkedAssets(project: Project, shot: Shot): Asset[] {
  return shot.linkedAssetIds
    .map((id) => project.assets.find((a) => a.id === id))
    .filter((a): a is Asset => Boolean(a));
}

/**
 * Single Source of Truth Deterministic Negative Constraint Derivation (PRD 3.5).
 * Strictly derived from structured shot fields + visual constitution + routing vetoes.
 * Bounded by cartridge negativeConstraintMaxCount; NEVER silently discards manualNegativeAdditions!
 */
export function deriveNegativeConstraints(
  project: Project,
  shot: Shot,
  cartridge: SkillCartridge | null
): { items: string[]; joined: string; truncatedCount: number } {
  const derived: string[] = [];

  if (shot.linkedAssetIds.length > 0) {
    derived.push('禁止已定版主体面部特征、轮廓比例与服装配色发生漂移');
  }
  if (shot.cameraMovement === '固定机位') {
    derived.push('禁止画面出现非预期镜头晃动或漂移');
  } else {
    derived.push('禁止超出单一运镜指令的突变跳帧或景别畸变');
  }
  if (/夜|雨|暗|低键/.test(`${shot.lighting} ${project.visualConstitution.colorScript}`)) {
    derived.push('禁止过曝日景强光与塑料磨皮质感');
  } else {
    derived.push('禁止过度锐化与人工塑料皮肤质感');
  }
  for (const veto of project.routingSheet.activeVetoes) {
    derived.push(`严格执行否决约束：${veto}`);
  }
  derived.push('禁止出现畸形肢体、错乱文字水印或闪烁伪影');

  const maxAllowed = cartridge?.budget.negativeConstraintMaxCount ?? 6;
  const boundedDerived = derived.slice(0, maxAllowed);
  const truncatedCount = Math.max(0, derived.length - boundedDerived.length);

  // Never silently discard user manual negative additions!
  const manualParts = (shot.manualNegativeAdditions || '')
    .split(/[；;。\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);

  const allItems = [...boundedDerived, ...manualParts];
  return {
    items: allItems,
    joined: allItems.join('；'),
    truncatedCount,
  };
}

/**
 * Deterministic Master Prompt Compiler (PRD 3.5).
 * Identical shot fields + linked assets + visual constitution => identical Master Prompt & sourceHash.
 */
export function compileShotPrompt(
  project: Project,
  episode: Episode,
  shot: Shot,
  cartridge: SkillCartridge | null
): CompiledPromptOutput {
  const scene = episode.scenes.find((s) => s.id === shot.sceneId);
  const assets = getLinkedAssets(project, shot);

  const assetLines = assets.map((asset) => {
    const keyAttrs = Object.entries(asset.attributes)
      .filter(([, val]) => Boolean(val?.trim()))
      .slice(0, 3)
      .map(([k, v]) => `${k}：${v}`)
      .join('，');
    return `${asset.name}（${asset.code}，${keyAttrs || asset.summary}）`;
  });

  const parts = [
    `【景别与机位】${shot.shotScale}，${shot.cameraPosition}，${shot.cameraAngle}，运镜：${shot.cameraMovement}。`,
    `【场景与空间】${scene ? `${scene.title}（${scene.intExt} · ${scene.timeOfDay} · ${scene.weather}）` : '待绑定场景'}；空间关系：${shot.spatialRelation}；构图与主体位置：${shot.composition}，${shot.subjectPlacement}。`,
    `【主体动作与表演】${shot.action}；表演细节：${shot.performance}；情绪基调：${shot.emotion}；视线方向：${shot.eyelineDirection}。`,
    assetLines.length > 0 ? `【锁定视觉资产】${assetLines.join('；')}。` : '',
    `【光影与摄影规范】光线：${shot.lighting}；色彩：${shot.colorPalette}；光学档位：光比 ${project.visualConstitution.lightingRatio} / 色温 ${project.visualConstitution.colorTempSpec} / 焦段 ${project.visualConstitution.focalLengthSpec}；画幅：${project.aspectRatio}。`,
  ].filter(Boolean);

  const masterPrompt = parts.join('\n');
  const negativeDerived = deriveNegativeConstraints(project, shot, cartridge);

  const continuityConstraints = [
    `轴线约束：${shot.axisSide}，视线保持${shot.eyelineDirection}`,
    shot.continuityNotes ? `衔接事实：${shot.continuityNotes}` : '',
    project.visualConstitution.continuityRules
      ? `视觉宪法连续性：${project.visualConstitution.continuityRules}`
      : '',
  ]
    .filter(Boolean)
    .join('；');

  // Include ALL compiled inputs in sourceHash so any upstream mutation marks prompt stale
  const hashBasis = JSON.stringify({
    aspectRatio: project.aspectRatio,
    vc: {
      lightingRatio: project.visualConstitution.lightingRatio,
      colorTempSpec: project.visualConstitution.colorTempSpec,
      focalLengthSpec: project.visualConstitution.focalLengthSpec,
      continuityRules: project.visualConstitution.continuityRules,
    },
    scene: scene
      ? {
          title: scene.title,
          intExt: scene.intExt,
          timeOfDay: scene.timeOfDay,
          weather: scene.weather,
        }
      : null,
    shot: {
      shotScale: shot.shotScale,
      cameraPosition: shot.cameraPosition,
      cameraAngle: shot.cameraAngle,
      cameraMovement: shot.cameraMovement,
      composition: shot.composition,
      subjectPlacement: shot.subjectPlacement,
      action: shot.action,
      performance: shot.performance,
      emotion: shot.emotion,
      spatialRelation: shot.spatialRelation,
      axisSide: shot.axisSide,
      eyelineDirection: shot.eyelineDirection,
      lighting: shot.lighting,
      colorPalette: shot.colorPalette,
      continuityNotes: shot.continuityNotes,
      linkedAssetIds: shot.linkedAssetIds,
      manualNegativeAdditions: shot.manualNegativeAdditions ?? '',
    },
    assets: assets.map((a) => ({ id: a.id, version: a.version, attributes: a.attributes })),
  });

  return {
    masterPrompt,
    negativeConstraints: negativeDerived.joined,
    negativeItems: negativeDerived.items,
    continuityConstraints,
    sourceHash: computeDeterministicHash(hashBasis),
  };
}

export function isPromptStale(
  project: Project,
  episode: Episode,
  shot: Shot,
  cartridge: SkillCartridge | null
): { stale: boolean; currentHash: string; promptHash: string } {
  const compiled = compileShotPrompt(project, episode, shot, cartridge);
  const active = getActivePromptVersion(shot);
  const promptHash = active?.sourceHash || 'MISSING';
  return {
    stale: !active || promptHash !== compiled.sourceHash,
    currentHash: compiled.sourceHash,
    promptHash,
  };
}

/**
 * Deterministic CLIP Delivery Grouping Algorithm (PRD 3.5 Dual-Track Grouping).
 * Orthogonal to narrativeGroupId: packs consecutive shots in the same scene & axis
 * without exceeding cartridge/provider maxClipSec.
 */
export function computeClipDeliveryGroups(
  shots: Shot[],
  maxClipSec: number
): ClipDeliveryGroup[] {
  const sorted = [...shots].sort((a, b) => {
    if (a.sceneId !== b.sceneId) return a.sceneId.localeCompare(b.sceneId);
    return a.order - b.order;
  });

  const groups: ClipDeliveryGroup[] = [];
  let current: ClipDeliveryGroup | null = null;
  let lastAxis = '';

  for (const shot of sorted) {
    const canMerge =
      current &&
      current.sceneId === shot.sceneId &&
      lastAxis === shot.axisSide &&
      current.totalDurationSec + shot.durationSec <= maxClipSec;

    if (canMerge && current) {
      current.shotIds.push(shot.id);
      current.shotCodes.push(shot.code);
      current.totalDurationSec += shot.durationSec;
    } else {
      current = {
        groupId: `CLIP-${String(groups.length + 1).padStart(2, '0')}`,
        sceneId: shot.sceneId,
        shotIds: [shot.id],
        shotCodes: [shot.code],
        totalDurationSec: shot.durationSec,
        reason: `同场景 ${shot.sceneId} · ${shot.axisSide} · 时长 ≤ ${maxClipSec}s 连续交付块`,
      };
      groups.push(current);
      lastAxis = shot.axisSide;
    }
  }

  return groups;
}

export interface PromptDiffLine {
  type: 'same' | 'added' | 'removed';
  text: string;
}

export function computePromptDiff(oldText: string, newText: string): PromptDiffLine[] {
  const oldLines = oldText.split('\n');
  const newLines = newText.split('\n');
  const result: PromptDiffLine[] = [];
  const maxLen = Math.max(oldLines.length, newLines.length);
  for (let i = 0; i < maxLen; i += 1) {
    const a = oldLines[i];
    const b = newLines[i];
    if (a === b && a !== undefined) {
      result.push({ type: 'same', text: a });
    } else {
      if (a !== undefined) result.push({ type: 'removed', text: a });
      if (b !== undefined) result.push({ type: 'added', text: b });
    }
  }
  return result;
}

// ---------- Strict Non-Silent Provider Adapter Registry (PRD 3.5) ----------

export const VIDEO_PROVIDER_ADAPTERS: VideoProviderAdapter[] = [
  {
    config: {
      id: 'universal',
      name: 'Universal 标准模型无关规范',
      vendor: 'Open Production Spec v1.1',
      status: 'standard',
      supportedAspectRatios: ['16:9', '2.39:1', '9:16', '4:3'],
      maxDurationSec: 30,
      promptFormatNote: '无损标准格式，保留全部主提示词、负面约束与连续性锁定，适合作为归档事实源。',
      supportsNegativePrompt: true,
      supportsChineseNative: true,
      supportsReferenceImages: true,
    },
    adaptPrompt({ project, shot, promptVersion }) {
      const warnings: string[] = [];
      if (promptVersion.isManualOverride) {
        warnings.push('本版本包含人工改稿，已优先于自动编译结果交付。');
      }
      if (!promptVersion.masterPrompt.trim()) {
        warnings.push('主提示词为空，无法交付外部生成通道。');
      }
      return {
        providerId: 'universal',
        providerName: 'Universal 标准模型无关规范',
        adaptedPrompt: `${promptVersion.masterPrompt}\n\n[连续性锚点] ${promptVersion.continuityConstraints || '保持资产与轴线连贯'}`,
        adaptedNegative: promptVersion.negativeConstraints,
        parameters: {
          aspectRatio: project.aspectRatio,
          durationSec: shot.durationSec,
          shotScale: shot.shotScale,
          cameraMovement: shot.cameraMovement,
        },
        warnings,
      };
    },
  },
  {
    config: {
      id: 'mock_cinema_gen_v1',
      name: 'CinemaGen Adapter（Mock 通道）',
      vendor: 'Provider Adapter Interface v1.1',
      status: 'ready_mock',
      supportedAspectRatios: ['16:9', '2.39:1', '9:16'],
      maxDurationSec: 10,
      promptFormatNote: '转换为 [CAMERA]/[FRAME]/[CONTINUITY] 分段格式；不支持 4:3 画幅且要求单段 ≤10s，任何舍弃均显式进入 warnings。',
      supportsNegativePrompt: true,
      supportsChineseNative: false,
      supportsReferenceImages: true,
    },
    adaptPrompt({ project, shot, promptVersion }) {
      const warnings: string[] = [];
      if (promptVersion.isManualOverride) {
        warnings.push('人工改稿版本已生效，适配层直接透传人工定稿内容。');
      }
      if (!this.config.supportsChineseNative && /[\u4e00-\u9fa5]/.test(promptVersion.masterPrompt)) {
        warnings.push('中文提示词尚未翻译为英文，目标模型原生对英文遵循度更高（未静默改写原文）。');
      }
      if (shot.durationSec > 10) {
        warnings.push(`镜头时长 ${shot.durationSec}s 超出 CinemaGen 单段上限（10s），已截断参数为 10s。`);
      }
      if (!this.config.supportedAspectRatios.includes(project.aspectRatio)) {
        warnings.push(`不支持 ${project.aspectRatio} 画幅，参数已回退为 16:9（请在后期遮幅）。`);
      }

      const adaptedPrompt = [
        `[CAMERA] ${shot.shotScale} | ${shot.cameraAngle} | ${shot.cameraMovement}`,
        `[FRAME] ${promptVersion.masterPrompt}`,
        `[CONTINUITY] ${promptVersion.continuityConstraints}`,
        `[OPTICS] Aspect ${project.aspectRatio === '4:3' ? '16:9' : project.aspectRatio}, ${Math.min(shot.durationSec, 10)}s`,
      ].join('\n');

      return {
        providerId: this.config.id,
        providerName: this.config.name,
        adaptedPrompt,
        adaptedNegative: promptVersion.negativeConstraints,
        parameters: {
          aspect_ratio: project.aspectRatio === '4:3' ? '16:9' : project.aspectRatio,
          duration: Math.min(shot.durationSec, 10),
          motion_level: shot.cameraMovement === '固定机位' ? 'low' : 'medium',
          reference_lock: true,
        },
        warnings,
      };
    },
  },
  {
    config: {
      id: 'mock_motion_flow_v2',
      name: 'MotionFlow Adapter（Mock 通道）',
      vendor: 'Provider Adapter Interface v1.1',
      status: 'ready_mock',
      supportedAspectRatios: ['16:9', '9:16', '4:3'],
      maxDurationSec: 8,
      promptFormatNote: '无独立 negative_prompt 参数栏，单段上限 8s 且不支持 2.39:1，所有降级与未交付项均逐条记入 warnings。',
      supportsNegativePrompt: false,
      supportsChineseNative: true,
      supportsReferenceImages: true,
    },
    adaptPrompt({ project, shot, promptVersion }) {
      const warnings: string[] = [];
      if (promptVersion.isManualOverride) {
        warnings.push('采用人工改稿生效版本。');
      }
      if (promptVersion.negativeConstraints.trim()) {
        warnings.push('目标通道不支持独立负面参数字段，负面约束未单独交付（已附注至提示词末尾，效果弱于独立字段）。');
      }
      if (shot.durationSec > 8) {
        warnings.push(`镜头时长 ${shot.durationSec}s 超出 MotionFlow 8s 上限，已截断为 8s。`);
      }
      if (project.aspectRatio === '2.39:1') {
        warnings.push('不支持 2.39:1 变形宽银幕，已回退为 16:9 输出。');
      }

      const adaptedPrompt = [
        `Sequence (${shot.inPoint} → ${shot.outPoint}): ${promptVersion.masterPrompt}`,
        `Continuity: ${promptVersion.continuityConstraints}`,
        promptVersion.negativeConstraints ? `Avoid: ${promptVersion.negativeConstraints}` : '',
      ]
        .filter(Boolean)
        .join('\n');

      return {
        providerId: this.config.id,
        providerName: this.config.name,
        adaptedPrompt,
        adaptedNegative: '（未单独交付：已降级内联至主词末尾，详见 warnings）',
        parameters: {
          frame_ratio: project.aspectRatio === '2.39:1' ? '16:9' : project.aspectRatio,
          clip_seconds: Math.min(shot.durationSec, 8),
          camera_track: shot.cameraMovement,
        },
        warnings,
      };
    },
  },
];

export function getProviderAdapter(providerId: string): VideoProviderAdapter {
  return (
    VIDEO_PROVIDER_ADAPTERS.find((a) => a.config.id === providerId) ??
    VIDEO_PROVIDER_ADAPTERS[0]
  );
}

export function createMockGenerationJob(
  project: Project,
  episodeId: string,
  shot: Shot,
  providerId: string,
  adaptation: ProviderPromptAdaptation
): MockGenerationJob {
  return {
    id: `JOB-${Date.now().toString(36).toUpperCase()}`,
    projectId: project.id,
    episodeId,
    shotId: shot.id,
    shotCode: shot.code,
    providerId,
    providerName: adaptation.providerName,
    promptVersion: shot.activePromptVersion,
    adaptedPrompt: adaptation.adaptedPrompt,
    warnings: adaptation.warnings,
    status: 'validated_mock',
    createdAt: new Date().toISOString(),
  };
}
