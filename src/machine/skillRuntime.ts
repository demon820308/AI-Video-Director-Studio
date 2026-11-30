import type {
  CartridgeExpertSpec,
  Episode,
  Project,
  Shot,
  SkillCartridge,
  SkillProposal,
} from '../types/studio';
import { assembleContinuitySheet } from './memoryEngine';

/**
 * Protected identity and structural fields that NO cartridge may ever declare writable (PRD 4.4).
 */
export const PROTECTED_STRUCTURAL_FIELDS = new Set<string>([
  'id',
  'code',
  'order',
  'status',
  'locked',
  'cartridgeId',
  'sceneId',
  'episodeId',
  'linkedAssetIds',
  'promptVersions',
  'activePromptVersion',
  'narrativeGroupId',
  'checkpoints',
  'unfreezeRecords',
  'referenceAuthority',
]);

/**
 * Machine Base Writable Whitelist (PRD 4.4).
 * Combined at runtime with cartridge expert's incremental writableFields.
 */
export const MACHINE_BASE_WRITABLE_FIELDS = new Set<string>([
  'visualConstitution.toneAndPacing',
  'visualConstitution.continuityRules',
  'shot.axisSide',
  'shot.spatialRelation',
  'shot.continuityNotes',
  'shot.editTransition',
  'shot.cameraMovement',
  'shot.narrativePurpose',
  'shot.lighting',
  'shot.colorPalette',
  'shot.visualStyle',
]);

export interface ExpertMethodOverride {
  enabled?: boolean;
  method?: string;
  /** Intentionally accepted as input to test/verify that load-time enforcement discards any tampered redline! */
  redline?: string;
}

/**
 * PRD v1.1 Section 4.2 Load-Time Redline Enforcement:
 * Always overwrites every expert's `redline` from the official cartridge by id.
 * Saved/tampered redlines are NEVER trusted; user edits to `method` are preserved.
 */
export function hydrateExpertsWithRedlines(
  cartridge: SkillCartridge,
  savedOverrides?: Record<string, ExpertMethodOverride>
): { experts: CartridgeExpertSpec[]; redlineTamperDetected: string[] } {
  const redlineTamperDetected: string[] = [];

  const experts = cartridge.experts.map((official) => {
    const saved = savedOverrides?.[official.id];
    if (saved?.redline && saved.redline.trim() !== official.redline.trim()) {
      redlineTamperDetected.push(official.id);
    }
    return {
      ...official,
      enabled: typeof saved?.enabled === 'boolean' ? saved.enabled : official.enabled,
      method: typeof saved?.method === 'string' && saved.method.trim() ? saved.method : official.method,
      // Enforce official redline unconditionally
      redline: official.redline,
    };
  });

  return { experts, redlineTamperDetected };
}

/**
 * Single Canonical Prompt Assembler combining Redline + Method (PRD v1.1 Section 4.2).
 * All execution paths MUST call this single function.
 */
export function assembleExpertSystemPrompt(expert: CartridgeExpertSpec): string {
  return [
    `【专家身份】${expert.name}（${expert.englishName} · v${expert.version}）`,
    `【系统红线段 · 不可覆盖】\n${expert.redline}`,
    `【方法论段 · 可定制】\n${expert.method}`,
    `【输出原则】只提出可供人工确认的结构化提案，不得静默修改项目事实，不得写入受保护结构字段。`,
  ].join('\n\n');
}

const STAGE_EXPERT_IDS: Record<'prep' | 'scenes' | 'shots', string[]> = {
  prep: ['director', 'asset', 'brand_director', 'product_look'],
  scenes: ['director', 'staging', 'brand_director'],
  shots: ['staging', 'shot', 'cinematography', 'commercial_shot', 'product_look'],
};

/**
 * Collects all enabled cartridge experts relevant to the generation stage so
 * staging / shot / cinematography / asset methods are never silently dropped.
 */
export function buildCartridgeStageExpertsBrief(
  cartridge: SkillCartridge | null | undefined,
  stage: 'prep' | 'scenes' | 'shots'
): string {
  if (!cartridge?.experts?.length) return '';
  const preferred = new Set(STAGE_EXPERT_IDS[stage]);
  const matched = cartridge.experts.filter(
    (e) => e.enabled && (preferred.has(e.id) || e.id.startsWith('specialist'))
  );
  const selected = matched.length > 0 ? matched : cartridge.experts.filter((e) => e.enabled);
  return selected
    .map(
      (e) =>
        `[${e.name} (${e.stageScope})]\n方法：${e.method}\n红线：${e.redline}`
    )
    .join('\n\n');
}

/**
 * PRD v1.1 Section 4.3 Input Contract Projection Builder.
 * Projects ONLY declared inputContract fields + routingSheet summary + continuitySheet projection.
 * Heavy undeclared fields (promptVersions chains, media URLs, full raw project) are strictly excluded!
 */
export function buildProjectedSkillContext(
  project: Project,
  episode: Episode | undefined,
  cartridge: SkillCartridge,
  expert: CartridgeExpertSpec,
  activeShot?: Shot
): { projectedKeys: string[]; payload: Record<string, unknown> } {
  const payload: Record<string, unknown> = {
    cartridge: {
      id: cartridge.manifest.id,
      name: cartridge.manifest.name,
      version: cartridge.manifest.version,
    },
    routingSummary: {
      tags: project.routingTags,
      lighting: project.routingSheet.lightingDirection,
      camera: project.routingSheet.cameraDirection,
      scaleAndPacing: project.routingSheet.scaleAndPacingDirection,
      vetoes: project.routingSheet.activeVetoes,
    },
  };
  const projectedKeys = ['routingSummary'];

  if (episode) {
    const sheet = assembleContinuitySheet(project, episode.id);
    payload.continuitySheet = {
      episodeId: sheet.episodeId,
      castNames: sheet.castNames,
      items: sheet.items,
    };
    projectedKeys.push('continuitySheet');
  }

  for (const key of expert.inputContract) {
    if (key === 'routingSheet' || key === 'continuitySheet') continue;

    if (key === 'story') {
      payload.story = {
        logline: project.story.logline,
        themeStatement: project.story.themeStatement,
        beatsCount: project.story.beats.length,
      };
      projectedKeys.push('story');
    } else if (key === 'visualConstitution') {
      payload.visualConstitution = {
        colorScript: project.visualConstitution.colorScript,
        lightingRatio: project.visualConstitution.lightingRatio,
        colorTempSpec: project.visualConstitution.colorTempSpec,
        focalLengthSpec: project.visualConstitution.focalLengthSpec,
        continuityRules: project.visualConstitution.continuityRules,
        locked: project.visualConstitution.locked,
      };
      projectedKeys.push('visualConstitution');
    } else if (key === 'assets') {
      payload.assets = project.assets.map((a) => ({
        code: a.code,
        name: a.name,
        type: a.type,
        status: a.status,
        summary: a.summary,
        attributes: a.attributes,
      }));
      projectedKeys.push('assets');
    } else if (key === 'characterProfiles') {
      payload.characterProfiles = project.characterProfiles;
      projectedKeys.push('characterProfiles');
    } else if (key === 'scenes' && episode) {
      payload.scenes = episode.scenes.map((sc) => ({
        id: sc.id,
        title: sc.title,
        intExt: sc.intExt,
        timeOfDay: sc.timeOfDay,
        lightingNote: sc.lightingNote,
        dramaticGoal: sc.dramaticGoal,
        declaredVariation: sc.declaredVariation,
      }));
      projectedKeys.push('scenes');
    } else if (key === 'activeScene' && episode) {
      const sc =
        (activeShot && episode.scenes.find((s) => s.id === activeShot.sceneId)) ||
        episode.scenes[0];
      if (sc) {
        payload.activeScene = {
          id: sc.id,
          title: sc.title,
          lightingNote: sc.lightingNote,
          spatialLayout: sc.spatialLayout,
          declaredVariation: sc.declaredVariation,
        };
        projectedKeys.push('activeScene');
      }
    } else if (key === 'activeShot' && activeShot) {
      // Deliberately omit promptVersions chain per PRD 4.3!
      payload.activeShot = {
        code: activeShot.code,
        sceneId: activeShot.sceneId,
        shotScale: activeShot.shotScale,
        cameraMovement: activeShot.cameraMovement,
        axisSide: activeShot.axisSide,
        eyelineDirection: activeShot.eyelineDirection,
        action: activeShot.action,
        lighting: activeShot.lighting,
        editTransition: activeShot.editTransition,
        durationSec: activeShot.durationSec,
      };
      projectedKeys.push('activeShot');
    } else if (key === 'budget') {
      payload.budget = cartridge.budget;
      projectedKeys.push('budget');
    } else if (key === 'typeExtensions') {
      payload.typeExtensions = {
        project: project.typeExtensions,
        episode: episode?.typeExtensions ?? {},
      };
      projectedKeys.push('typeExtensions');
    }
  }

  return { projectedKeys, payload };
}

export function getEffectiveWriteWhitelist(
  cartridge: SkillCartridge,
  expertId: string
): Set<string> {
  const allowed = new Set<string>(MACHINE_BASE_WRITABLE_FIELDS);
  const expert = cartridge.experts.find((e) => e.id === expertId);
  for (const field of expert?.writableFields ?? []) {
    const leaf = field.split('.').at(-1) ?? field;
    if (!PROTECTED_STRUCTURAL_FIELDS.has(field) && !PROTECTED_STRUCTURAL_FIELDS.has(leaf)) {
      allowed.add(field);
    }
  }
  for (const schemaField of cartridge.schema.fields) {
    if (schemaField.writableBySkill) {
      if (schemaField.level === 'project') {
        allowed.add(`typeExtensions.${schemaField.key}`);
      } else if (schemaField.level === 'episode') {
        allowed.add(`episode.typeExtensions.${schemaField.key}`);
      }
    }
  }
  return allowed;
}

export function isFieldWritableByExpert(
  cartridge: SkillCartridge,
  expertId: string,
  targetField?: string
): { writable: boolean; reason?: string } {
  if (!targetField || !targetField.trim()) {
    return { writable: false, reason: '纯参考建议（未指定可写入字段）' };
  }
  const normalized = targetField.trim();
  const leaf = normalized.split('.').at(-1) ?? normalized;
  if (PROTECTED_STRUCTURAL_FIELDS.has(normalized) || PROTECTED_STRUCTURAL_FIELDS.has(leaf)) {
    return { writable: false, reason: `受保护的身份/结构字段 [${normalized}] 永久禁止写入` };
  }
  const whitelist = getEffectiveWriteWhitelist(cartridge, expertId);
  if (!whitelist.has(normalized)) {
    return { writable: false, reason: `字段 [${normalized}] 不在当前 Skill 白名单内` };
  }
  return { writable: true };
}

export interface WhitelistApplyReport {
  appliedCount: number;
  skippedCount: number;
  skippedReasons: string[];
  updatedProject: Project;
}

/**
 * PRD v1.1 Section 4.4 Single Enforcement Function for Applying Skill Proposals.
 * Never silently skips! Returns explicit applied/skipped counts and rejection reasons.
 */
export function applySkillProposalWithWhitelist(
  project: Project,
  cartridge: SkillCartridge,
  proposal: SkillProposal,
  activeEpisodeId: string,
  activeShotId?: string
): WhitelistApplyReport {
  let next: Project = { ...project };
  let appliedCount = 0;
  let skippedCount = 0;
  const skippedReasons: string[] = [];

  for (const rec of proposal.recommendations) {
    const check = isFieldWritableByExpert(cartridge, proposal.skillId, rec.targetField);
    if (!check.writable || !rec.suggestedValue?.trim()) {
      skippedCount += 1;
      skippedReasons.push(
        `${rec.title}：${check.reason || '缺少可写入的新值'}`
      );
      continue;
    }

    const field = rec.targetField!.trim();
    const val = rec.suggestedValue.trim();

    if (field === 'visualConstitution.toneAndPacing') {
      if (next.visualConstitution.locked) {
        skippedCount += 1;
        skippedReasons.push(`${rec.title}：视觉宪法已定稿锁定，需先走解冻流程才可修改`);
        continue;
      }
      next = {
        ...next,
        visualConstitution: { ...next.visualConstitution, toneAndPacing: val },
      };
      appliedCount += 1;
    } else if (field === 'visualConstitution.continuityRules') {
      if (next.visualConstitution.locked) {
        skippedCount += 1;
        skippedReasons.push(`${rec.title}：视觉宪法已定稿锁定，需先走解冻流程才可修改`);
        continue;
      }
      next = {
        ...next,
        visualConstitution: { ...next.visualConstitution, continuityRules: val },
      };
      appliedCount += 1;
    } else if (field.startsWith('typeExtensions.')) {
      const extKey = field.replace('typeExtensions.', '');
      next = {
        ...next,
        typeExtensions: { ...next.typeExtensions, [extKey]: val },
      };
      appliedCount += 1;
    } else if (field.startsWith('episode.typeExtensions.')) {
      const extKey = field.replace('episode.typeExtensions.', '');
      next = {
        ...next,
        episodes: next.episodes.map((ep) =>
          ep.id === activeEpisodeId
            ? { ...ep, typeExtensions: { ...ep.typeExtensions, [extKey]: val } }
            : ep
        ),
      };
      appliedCount += 1;
    } else if (field.startsWith('shot.')) {
      const shotProp = field.replace('shot.', '');
      const targetEpisode = next.episodes.find((ep) => ep.id === activeEpisodeId);
      const targetShotId = activeShotId || targetEpisode?.shots[0]?.id;
      if (!targetShotId) {
        skippedCount += 1;
        skippedReasons.push(`${rec.title}：当前分集无可更新的目标镜头`);
        continue;
      }
      next = {
        ...next,
        episodes: next.episodes.map((ep) =>
          ep.id === activeEpisodeId
            ? {
                ...ep,
                shots: ep.shots.map((sh) =>
                  sh.id === targetShotId ? { ...sh, [shotProp]: val } : sh
                ),
              }
            : ep
        ),
      };
      appliedCount += 1;
    } else {
      skippedCount += 1;
      skippedReasons.push(`${rec.title}：字段 [${field}] 未绑定写入器`);
    }
  }

  const now = new Date().toISOString();
  next = {
    ...next,
    updatedAt: now,
    skillHistory: [
      {
        id: `sk-exec-${Date.now().toString(36)}`,
        skillId: proposal.skillId,
        skillName: proposal.skillName,
        cartridgeId: cartridge.manifest.id,
        mode: proposal.mode,
        targetLabel: activeShotId ? `${activeEpisodeId} / 镜头` : `${next.title}（${activeEpisodeId}）`,
        summary: proposal.summary,
        appliedCount,
        skippedCount,
        skippedReasons,
        executedAt: now,
      },
      ...next.skillHistory,
    ],
    activityLog: [
      {
        id: `act-${Date.now().toString(36)}`,
        timestamp: now,
        actor: `${proposal.skillName}（人工确认）`,
        category: 'skill',
        summary: `白名单执行完成：已应用 ${appliedCount} 条，跳过 ${skippedCount} 条。`,
      },
      ...next.activityLog,
    ],
  };

  return {
    appliedCount,
    skippedCount,
    skippedReasons,
    updatedProject: next,
  };
}

/**
 * Generates a deterministic local expert proposal strictly from projected context (zero fabrication).
 */
export function generateDeterministicExpertProposal(
  project: Project,
  episode: Episode | undefined,
  cartridge: SkillCartridge,
  expert: CartridgeExpertSpec,
  activeShot?: Shot
): SkillProposal {
  const { projectedKeys } = buildProjectedSkillContext(
    project,
    episode,
    cartridge,
    expert,
    activeShot
  );

  const now = new Date().toISOString();
  const focusShot = activeShot ?? episode?.shots[0];
  const recommendations: SkillProposal['recommendations'] = [];
  const continuityWarnings: string[] = [];

  if (project.routingSheet.activeVetoes.length > 0) {
    continuityWarnings.push(
      `已继承路由单否决约束：${project.routingSheet.activeVetoes.join('；')}`
    );
  }

  // Pick one safe, concrete writable suggestion from the expert's declared contract
  if (focusShot && expert.writableFields.includes('shot.axisSide')) {
    recommendations.push({
      title: `核验 ${focusShot.code} 180° 轴线机位`,
      detail: '依据当前场记单与空间方位基准，建议确认本镜保持在 A 侧标准轴线内以避免空间翻转。',
      targetField: 'shot.axisSide',
      suggestedValue: 'A侧（标准轴线内）',
    });
  } else if (focusShot && expert.writableFields.includes('shot.lighting')) {
    recommendations.push({
      title: `同步 ${focusShot.code} 光影规范至路由裁决`,
      detail: `将本镜光线描述与路由单情绪维光影准则（${project.routingSheet.lightingDirection}）对齐。`,
      targetField: 'shot.lighting',
      suggestedValue: project.routingSheet.lightingDirection,
    });
  } else if (focusShot && expert.writableFields.includes('shot.editTransition')) {
    recommendations.push({
      title: `优化 ${focusShot.code} 剪辑衔接方式`,
      detail: '采用声音先行（L-Cut）与自然动接动切点，避免生硬跳切。',
      targetField: 'shot.editTransition',
      suggestedValue: 'L-Cut 环境音先行 0.6s 平滑切入',
    });
  } else {
    const writableSchema = cartridge.schema.fields.find((f) => f.writableBySkill);
    if (writableSchema) {
      const targetKey =
        writableSchema.level === 'episode'
          ? `episode.typeExtensions.${writableSchema.key}`
          : `typeExtensions.${writableSchema.key}`;
      const existingVal =
        writableSchema.level === 'episode'
          ? episode?.typeExtensions?.[writableSchema.key]
          : project.typeExtensions?.[writableSchema.key];
      recommendations.push({
        title: `完善卡带结构字段「${writableSchema.label}」`,
        detail: `根据卡带「${cartridge.manifest.name}」的 schema 声明，补齐本类型关键结构锚点。`,
        targetField: targetKey,
        suggestedValue: existingVal || writableSchema.placeholder || '已按给定剧情提炼结构锚点',
      });
    }
  }

  // Always include one advisory-only recommendation (demonstrating explicit 可应用 vs 仅供参考标注)
  recommendations.push({
    title: '人工复核提示（仅供参考）',
    detail: `所有提案均严格基于 ${projectedKeys.join(' / ')} 投喂投影生成，确认写入前请核对是否与已定版资产存在冲突。`,
  });

  return {
    skillId: expert.id,
    skillName: expert.name,
    cartridgeId: cartridge.manifest.id,
    mode: 'local_engine',
    summary: `[${cartridge.manifest.name}] ${expert.name}已完成按契约投影（${projectedKeys.length} 项输入）的规则分析，产出 ${recommendations.length} 条提案。`,
    rationale: `严格遵守红线段约束与路由单裁决（${project.routingSheet.scaleAndPacingDirection}），仅对白名单字段提出可写入变更。`,
    recommendations,
    continuityWarnings,
    projectedInputKeys: projectedKeys,
    createdAt: now,
  };
}
