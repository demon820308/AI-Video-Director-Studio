import type {
  AICartridgeAssistMode,
  AICartridgeChangeItem,
  AICartridgeProposal,
  CartridgeBudgetConfig,
  CartridgeExpertSpec,
  CartridgePieceKey,
  CartridgeQARuleSpec,
  CartridgeSchemaField,
  CartridgeValidationError,
  MountPointGapReport,
  Project,
  RoutingTags,
  SandboxTrialReport,
  SandboxTrialStep,
  Shot,
  ShotTake,
  SkillCartridge,
} from '../types/studio';
import { buildManualAuditAndFacts } from './assetVisionEngine';
import { compileShotPrompt, getProviderAdapter } from './compileEngine';
import { evaluateAndRecordTakeReview, runGovernanceQA, writeCheckpoint } from './governanceEngine';
import { evaluateGreenlightGate } from './greenlightGate';
import { assembleContinuitySheet } from './memoryEngine';
import { buildToneProposalsFromRouting, synthesizeRoutingSheet } from './routingEngine';
import { PROTECTED_STRUCTURAL_FIELDS, hydrateExpertsWithRedlines } from './skillRuntime';

const VALID_QA_CHECK_TYPES = new Set<CartridgeQARuleSpec['checkType']>([
  'missing_asset_ref',
  'wardrobe_conflict',
  'scene_lighting_conflict',
  'axis_eyeline_flip',
  'action_continuity_break',
  'shot_spec_contradiction',
  'prompt_stale_or_incomplete',
  'negative_overload',
  'undeclared_variation',
  'duration_budget_deviation',
  'memory_audit',
  'dailies_unreviewed_or_rejected',
  'required_extension_field',
  'adjacent_scale_repeat',
  'prompt_hygiene_risk',
  'physics_density_overload',
  'cliche_imagery_blacklist',
  'performance_craft_gate',
  'global_craft_lock_drift',
  'lens_grammar_template',
]);

const SEMVER_REGEX = /^\d+\.\d+\.\d+$/;
const SLUG_REGEX = /^[a-z0-9-]+$/;
const FIELD_KEY_REGEX = /^[a-zA-Z][a-zA-Z0-9_]*$/;

export function bumpCartridgeVersion(version: string): string {
  const match = version.trim().match(/^(\d+)\.(\d+)\.(\d+)$/);
  if (!match) return '1.0.1';
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]) + 1;
  return `${major}.${minor}.${patch}`;
}

/**
 * PRD 5.3 Author-Owned Redline Rule:
 * Official cartridges lock redline everywhere; user-owned cartridges allow author redline editing in Workshop,
 * while remaining unconditionally read-only at project runtime.
 */
export function isCartridgeRedlineEditableInWorkshop(cartridge: SkillCartridge): boolean {
  return cartridge.manifest.source === 'user';
}

/**
 * PRD 5.1 Reference Counting across Projects (pinned cartridgeId + exact cartridgeVersion).
 */
export function getCartridgeVersionReferences(
  projects: Project[],
  cartridgeId: string,
  version: string
): Project[] {
  return projects.filter(
    (p) => p.cartridgeId === cartridgeId && p.cartridgeVersion === version
  );
}

/**
 * PRD 5.1 Pouch Deletion Guard:
 * Official cartridges are read-only; user cartridge versions pinned by >= 1 project cannot be deleted.
 */
export function canDeleteUserCartridge(
  projects: Project[],
  cartridge: SkillCartridge
): { allowed: boolean; reason?: string; referencingProjects: Project[] } {
  if (cartridge.manifest.source === 'official') {
    return {
      allowed: false,
      reason: '官方预置卡带为只读资产，不可原地修改或删除；请先「克隆为自建卡带」后再改造。',
      referencingProjects: [],
    };
  }
  const refs = getCartridgeVersionReferences(
    projects,
    cartridge.manifest.id,
    cartridge.manifest.version
  );
  if (refs.length > 0) {
    return {
      allowed: false,
      reason: `版本 v${cartridge.manifest.version} 正被 ${refs.length} 个项目引用（${refs
        .map((r) => `《${r.title}》`)
        .join('、')}），受引用保护严禁删除。`,
      referencingProjects: refs,
    };
  }
  return { allowed: true, referencingProjects: [] };
}

/**
 * PRD 5.3 Creation Path A: Create an empty-but-legal 5-piece skeleton cartridge from template.
 */
export function createBlankCartridgeFromTemplate(customName?: string): SkillCartridge {
  const now = new Date().toISOString();
  const suffix = Date.now().toString(36).slice(-4);
  const name = customName?.trim() || `未命名自建卡带 ${suffix.toUpperCase()}`;
  return {
    manifest: {
      id: `skill-user-${suffix}`,
      name,
      englishName: `Custom Cartridge ${suffix.toUpperCase()}`,
      version: '0.1.0',
      source: 'user',
      published: false,
      family: '自建类型',
      description: '从卡带工坊空模板创建的五件套骨架，请补充结构字段、路由倾向、预算与专家方法后试装发布。',
      recommendedSpec: '16:9 · 60–180s',
      supportsMultiEpisode: true,
      attribution: '用户自建 · 卡带工坊模板创建',
      updatedAt: now,
    },
    schema: {
      fields: [
        {
          key: 'coreAnchor',
          label: '核心结构锚点',
          level: 'episode',
          fieldType: 'text',
          placeholder: '例如：本集必须达成的核心视觉或叙事目标',
          required: true,
          writableBySkill: true,
        },
      ],
    },
    routing: {
      genreDim: [
        {
          value: 'primary_style',
          label: '基准叙事节奏',
          scalePacingTendency: '全景建立空间，中近景推进主体动作，特写落点核心细节',
        },
      ],
      emotionDim: [
        {
          value: 'neutral_cinematic',
          label: '克制写实光影',
          lightingTendency: '真实物理光源动机，主辅光比 4:1，色温层次清晰',
        },
      ],
      formatDim: [
        {
          value: 'standard_widescreen',
          label: '16:9 标准影视构图',
          cameraTendency: '定焦可控运镜，单镜仅执行单一核心机位移动',
        },
      ],
      constraintDim: [
        {
          value: 'single_camera_move',
          label: '单镜单一核心运镜',
          vetoConstraint: '单镜严禁同时叠加推轨、剧烈晃动与大幅变焦',
        },
      ],
    },
    budget: {
      calibratedMaxDurationSec: 120,
      recommendedScenesMin: 2,
      recommendedScenesMax: 5,
      maxShotsPerMinuteDialogue: 12,
      maxShotsPerMinuteAction: 18,
      durationDeviationWarnPct: 125,
      durationDeviationCriticalPct: 145,
      negativeConstraintMaxCount: 6,
      defaultClipMaxSec: 10,
      calibrationStatus: 'pending_calibration',
    },
    qaRules: [
      {
        id: 'user-asset-ref',
        category: '资产与引用完整性',
        severity: 'critical',
        title: '镜头必须关联有效定版资产',
        description: '核查每个镜头是否已关联有效资产 ID，避免视觉漂移。',
        checkType: 'missing_asset_ref',
      },
      {
        id: 'user-axis-check',
        category: '空间与轴线连续性',
        severity: 'critical',
        title: '同场相邻镜头严禁无动机越轴',
        description: '确保同场连续镜头维持 180° 空间轴线一致。',
        checkType: 'axis_eyeline_flip',
      },
      {
        id: 'user-prompt-sync',
        category: '提示词同步与完整性',
        severity: 'warning',
        title: '分镜变更后须同步重编译提示词',
        description: '检测 sourceHash 失步与约束字段缺失。',
        checkType: 'prompt_stale_or_incomplete',
      },
      {
        id: 'user-dailies-gate',
        category: '毛片审片校验',
        severity: 'critical',
        title: '毛片回流审片未通过不得静默放行',
        description: '核查审片打回状态并阻止带伤交片。',
        checkType: 'dailies_unreviewed_or_rejected',
      },
    ],
    assetGranularity: {
      standaloneRule:
        '通用粒度判据（A6）：仅能独立发生状态变化或能被镜头独立绑定的主体才独立建档为资产；其余附属部件一律作母资产 attributes 或 subParts 登记。',
      standaloneExamples: ['主要角色（CHR）', '独立取景场地（LOC）', '可独立变化/绑定的核心道具（PRP）'],
      subPartExamples: ['服饰固定配件', '不可独立移动的内置陈设', '附属零件/包装标签'],
      maxStandaloneProps: 6,
    },
    allowAdjacentSameScale: false,
    clicheImageryBlacklist: [
      {
        id: 'user-cliche-heartbeat-sync',
        term: '心跳同频',
        aliases: ['心跳重合', '心跳同步'],
        reason: '禁止套路化心跳同频煽情，须以本片物理意象体系解决。',
      },
    ],
    experts: [
      {
        id: 'lead_director',
        name: '主控视觉导演专家',
        englishName: 'Lead Visual Director',
        version: '1.0.0',
        enabled: true,
        stageScope: '筹备期与分镜阶段',
        description: '负责统筹本类型的视觉连贯性、空间轴线与结构锚点。',
        inputContract: ['routingSheet', 'visualConstitution', 'assets', 'activeScene', 'activeShot'],
        outputContract: ['结构化白名单修改提案'],
        writableFields: ['shot.axisSide', 'shot.lighting', 'shot.editTransition'],
        redline:
          '1. 仅可基于用户给定内容进行影视化转译，严禁无中生有编造新角色或新情节。\n2. 不得静默修改已定版视觉宪法或受保护结构字段，所有变更必须经人工确认。',
        method:
          '优先保障主体造型与空间方位清晰，控制单镜运镜复杂度，使输出镜头稳定可控。',
      },
    ],
  };
}

/**
 * PRD 5.1 & 5.3 Creation Path B (Primary): Clone an existing official or user cartridge into a new editable user draft.
 */
export function cloneCartridgeToUser(
  sourceCartridge: SkillCartridge,
  customName?: string
): SkillCartridge {
  const now = new Date().toISOString();
  const suffix = Date.now().toString(36).slice(-4);
  const cloned: SkillCartridge = JSON.parse(JSON.stringify(sourceCartridge));
  const baseName = customName?.trim() || `${sourceCartridge.manifest.name}（自建派生）`;
  cloned.manifest = {
    ...cloned.manifest,
    id: `skill-user-${suffix}`,
    name: baseName,
    englishName: `${sourceCartridge.manifest.englishName} Custom`,
    version: '1.0.0',
    source: 'user',
    published: false,
    clonedFromId: `${sourceCartridge.manifest.id}@v${sourceCartridge.manifest.version}`,
    attribution: `自建派生（源自 ${sourceCartridge.manifest.name} v${sourceCartridge.manifest.version}）`,
    updatedAt: now,
  };
  return cloned;
}

/**
 * PRD 5.4 Meta-Spec Validation: Blocks saving/publishing invalid 5-piece cartridges.
 */
export function validateCartridgeMetaSpec(
  cartridge: SkillCartridge
): CartridgeValidationError[] {
  const errors: CartridgeValidationError[] = [];

  // 1. manifest.json
  if (!cartridge.manifest.id.trim() || !SLUG_REGEX.test(cartridge.manifest.id.trim())) {
    errors.push({
      piece: 'manifest',
      fieldPath: 'manifest.id',
      message: '卡带 ID 必须为小写字母、数字与连字符组合（如 skill-user-demo）。',
    });
  }
  if (!cartridge.manifest.name.trim()) {
    errors.push({
      piece: 'manifest',
      fieldPath: 'manifest.name',
      message: '卡带中文名称不能为空。',
    });
  }
  if (!SEMVER_REGEX.test(cartridge.manifest.version.trim())) {
    errors.push({
      piece: 'manifest',
      fieldPath: 'manifest.version',
      message: `版本号「${cartridge.manifest.version}」不符合语义化版本规范（需为 X.Y.Z，例如 1.0.0）。`,
    });
  }
  if (!cartridge.manifest.description.trim()) {
    errors.push({
      piece: 'manifest',
      fieldPath: 'manifest.description',
      message: '卡带简介不能为空。',
    });
  }

  // 2. schema.json
  const seenSchemaKeys = new Set<string>();
  const schemaByLevelKey = new Set<string>();
  cartridge.schema.fields.forEach((field, idx) => {
    const cleanKey = field.key.trim();
    if (!cleanKey || !FIELD_KEY_REGEX.test(cleanKey)) {
      errors.push({
        piece: 'schema',
        fieldPath: `schema.fields[${idx}].key`,
        message: `第 ${idx + 1} 个字段的 key「${field.key}」不合法，需以字母开头且仅含字母数字下划线。`,
      });
    }
    const composite = `${field.level}:${cleanKey}`;
    if (seenSchemaKeys.has(composite)) {
      errors.push({
        piece: 'schema',
        fieldPath: `schema.fields[${idx}].key`,
        message: `层级 ${field.level} 存在重复字段 key「${cleanKey}」。`,
      });
    }
    seenSchemaKeys.add(composite);
    schemaByLevelKey.add(composite);

    if (!field.label.trim()) {
      errors.push({
        piece: 'schema',
        fieldPath: `schema.fields[${idx}].label`,
        message: `字段「${cleanKey || idx + 1}」缺少中文展示名称。`,
      });
    }
    if (field.fieldType === 'select' && (!field.options || field.options.filter(Boolean).length < 2)) {
      errors.push({
        piece: 'schema',
        fieldPath: `schema.fields[${idx}].options`,
        message: `下拉字段「${field.label || cleanKey}」至少需要配置 2 个候选项。`,
      });
    }
  });

  // 2b. A6 Asset Granularity Policy in Cartridge Spec
  if (!cartridge.assetGranularity || !cartridge.assetGranularity.standaloneRule?.trim()) {
    errors.push({
      piece: 'schema',
      fieldPath: 'assetGranularity.standaloneRule',
      message: '卡带规格缺少资产粒度判据（A6）：须明确能独立状态变化/独立绑定的独立成档准则。',
    });
  } else {
    if (!cartridge.assetGranularity.standaloneExamples?.length) {
      errors.push({
        piece: 'schema',
        fieldPath: 'assetGranularity.standaloneExamples',
        message: '资产粒度判据（A6）须至少列举 1 类独立成档示例。',
      });
    }
    if (!cartridge.assetGranularity.subPartExamples?.length) {
      errors.push({
        piece: 'schema',
        fieldPath: 'assetGranularity.subPartExamples',
        message: '资产粒度判据（A6）须至少列举 1 类应折入母资产属性/子部件的示例。',
      });
    }
    if (!(cartridge.assetGranularity.maxStandaloneProps >= 1)) {
      errors.push({
        piece: 'schema',
        fieldPath: 'assetGranularity.maxStandaloneProps',
        message: '资产粒度判据（A6）独立道具上限须为 ≥ 1 的正整数。',
      });
    }
  }

  // 3. routing.json
  const dims: Array<{ key: keyof SkillCartridge['routing']; label: string }> = [
    { key: 'genreDim', label: '题材维 (genreDim)' },
    { key: 'emotionDim', label: '情绪维 (emotionDim)' },
    { key: 'formatDim', label: '形式维 (formatDim)' },
    { key: 'constraintDim', label: '约束维 (constraintDim)' },
  ];
  for (const dim of dims) {
    const list = cartridge.routing[dim.key];
    if (!Array.isArray(list) || list.length === 0) {
      errors.push({
        piece: 'routing',
        fieldPath: `routing.${dim.key}`,
        message: `${dim.label} 至少需要声明 1 个可用标签，否则路由合成将失效。`,
      });
      continue;
    }
    const seenVals = new Set<string>();
    list.forEach((opt, idx) => {
      if (!opt.value.trim() || !opt.label.trim()) {
        errors.push({
          piece: 'routing',
          fieldPath: `routing.${dim.key}[${idx}]`,
          message: `${dim.label} 第 ${idx + 1} 项缺少 value 或中文名称。`,
        });
      }
      if (seenVals.has(opt.value.trim())) {
        errors.push({
          piece: 'routing',
          fieldPath: `routing.${dim.key}[${idx}].value`,
          message: `${dim.label} 存在重复值「${opt.value}」。`,
        });
      }
      seenVals.add(opt.value.trim());
    });
  }

  // 4. budget.json
  const b = cartridge.budget;
  if (!(b.calibratedMaxDurationSec > 0)) {
    errors.push({
      piece: 'budget',
      fieldPath: 'budget.calibratedMaxDurationSec',
      message: '校准最大时长必须大于 0 秒。',
    });
  }
  if (!(b.recommendedScenesMin >= 1 && b.recommendedScenesMax >= b.recommendedScenesMin)) {
    errors.push({
      piece: 'budget',
      fieldPath: 'budget.recommendedScenesMin',
      message: '推荐场数区间不合法（最小场数须 ≥ 1 且最大场数 ≥ 最小场数）。',
    });
  }
  if (!(b.maxShotsPerMinuteDialogue > 0 && b.maxShotsPerMinuteAction >= b.maxShotsPerMinuteDialogue)) {
    errors.push({
      piece: 'budget',
      fieldPath: 'budget.maxShotsPerMinuteAction',
      message: '镜头密度上限不合法（对话密度须 > 0，且动作密度须 ≥ 对话密度）。',
    });
  }
  if (!(b.durationDeviationWarnPct > 100 && b.durationDeviationCriticalPct > b.durationDeviationWarnPct)) {
    errors.push({
      piece: 'budget',
      fieldPath: 'budget.durationDeviationWarnPct',
      message: '时长偏差阈值须满足：100% < 警告阈值 < 高危阈值。',
    });
  }
  if (!(b.negativeConstraintMaxCount >= 1 && b.negativeConstraintMaxCount <= 20)) {
    errors.push({
      piece: 'budget',
      fieldPath: 'budget.negativeConstraintMaxCount',
      message: '负面约束条目上限须介于 1–20 条之间。',
    });
  }
  if (!(b.defaultClipMaxSec >= 3 && b.defaultClipMaxSec <= 30)) {
    errors.push({
      piece: 'budget',
      fieldPath: 'budget.defaultClipMaxSec',
      message: '默认交付片段时长上限须介于 3–30 秒之间。',
    });
  }

  // 5. qa_rules.json
  const seenRuleIds = new Set<string>();
  cartridge.qaRules.forEach((rule, idx) => {
    if (!rule.id.trim() || seenRuleIds.has(rule.id.trim())) {
      errors.push({
        piece: 'qa_rules',
        fieldPath: `qaRules[${idx}].id`,
        message: `第 ${idx + 1} 条 QA 规则 ID 为空或重复。`,
      });
    }
    seenRuleIds.add(rule.id.trim());
    if (!rule.title.trim() || !rule.category.trim()) {
      errors.push({
        piece: 'qa_rules',
        fieldPath: `qaRules[${idx}].title`,
        message: `QA 规则「${rule.id || idx + 1}」缺少标题或分类。`,
      });
    }
    if (!VALID_QA_CHECK_TYPES.has(rule.checkType)) {
      errors.push({
        piece: 'qa_rules',
        fieldPath: `qaRules[${idx}].checkType`,
        message: `QA 规则「${rule.id}」使用了未注册的检查类型「${rule.checkType}」。`,
      });
    }
    if (rule.checkType === 'required_extension_field') {
      const targetLevel = rule.targetFieldLevel || 'episode';
      const targetKey = rule.targetFieldKey?.trim() || '';
      if (!targetKey || !schemaByLevelKey.has(`${targetLevel}:${targetKey}`)) {
        errors.push({
          piece: 'qa_rules',
          fieldPath: `qaRules[${idx}].targetFieldKey`,
          message: `必填字段 QA 规则「${rule.title}」引用的 ${targetLevel}.${targetKey} 未在 schema.json 中声明。`,
        });
      }
    }
  });

  if (Array.isArray(cartridge.clicheImageryBlacklist)) {
    cartridge.clicheImageryBlacklist.forEach((item, idx) => {
      if (!item.id?.trim() || !item.term?.trim() || !item.reason?.trim()) {
        errors.push({
          piece: 'qa_rules',
          fieldPath: `clicheImageryBlacklist[${idx}]`,
          message: `俗套意象黑名单第 ${idx + 1} 条缺少 id、term 或拦截说明 reason。`,
        });
      }
    });
  }

  // 6. experts/
  if (!Array.isArray(cartridge.experts) || cartridge.experts.length === 0) {
    errors.push({
      piece: 'experts',
      fieldPath: 'experts',
      message: '卡带至少需要配置 1 名专家 Skill（且包含完整红线段与方法段）。',
    });
  } else {
    const seenExpertIds = new Set<string>();
    cartridge.experts.forEach((exp, idx) => {
      if (!exp.id.trim() || seenExpertIds.has(exp.id.trim())) {
        errors.push({
          piece: 'experts',
          fieldPath: `experts[${idx}].id`,
          message: `第 ${idx + 1} 名专家 ID 为空或重复。`,
        });
      }
      seenExpertIds.add(exp.id.trim());
      if (!exp.name.trim()) {
        errors.push({
          piece: 'experts',
          fieldPath: `experts[${idx}].name`,
          message: `专家「${exp.id || idx + 1}」缺少名称。`,
        });
      }
      if (!exp.redline.trim()) {
        errors.push({
          piece: 'experts',
          fieldPath: `experts[${idx}].redline`,
          message: `专家「${exp.name || exp.id}」红线段（redline.md）不能为空。`,
        });
      }
      if (!exp.method.trim()) {
        errors.push({
          piece: 'experts',
          fieldPath: `experts[${idx}].method`,
          message: `专家「${exp.name || exp.id}」方法段（method.md）不能为空。`,
        });
      }
      for (const wf of exp.writableFields) {
        const leaf = wf.split('.').at(-1) ?? wf;
        if (PROTECTED_STRUCTURAL_FIELDS.has(wf) || PROTECTED_STRUCTURAL_FIELDS.has(leaf)) {
          errors.push({
            piece: 'experts',
            fieldPath: `experts[${idx}].writableFields`,
            message: `专家「${exp.name}」越权声明了机器受保护结构字段 [${wf}]，严禁放行。`,
          });
        }
      }
    });
  }

  return errors;
}

/**
 * PRD 5.4 & 10.2 Automated Sandbox Trial:
 * Mounts the candidate cartridge into an ephemeral in-memory sandbox project and runs a miniature
 * Section 6 production loop (Routing → Tone → Greenlight Gate → ContinuitySheet → Compile/Adapter →
 * Governance QA → Dailies Axis-Flip Fixture → Gated Checkpoint Guard).
 */
export function runCartridgeSandboxTrial(cartridge: SkillCartridge): SandboxTrialReport {
  const now = new Date().toISOString();
  const steps: SandboxTrialStep[] = [];

  // Step 1: Meta-Spec Validation
  const validationErrors = validateCartridgeMetaSpec(cartridge);
  steps.push({
    id: 'trial-meta-spec',
    label: '1. 五件套元规格校验',
    passed: validationErrors.length === 0,
    detail:
      validationErrors.length === 0
        ? '五件套结构、版本号、预算单调性、QA 规则引用与专家红线/白名单全部合规。'
        : `拦截到 ${validationErrors.length} 项规格错误（首项：${validationErrors[0].message}）`,
    culpritPiece: validationErrors[0]?.piece,
  });

  if (validationErrors.length > 0) {
    return {
      cartridgeId: cartridge.manifest.id,
      version: cartridge.manifest.version,
      passed: false,
      executedAt: now,
      steps,
    };
  }

  // Step 2: Routing & Tone Synthesis
  let routingSheet;
  let toneOptions;
  const tags: RoutingTags = {
    genrePrimary: cartridge.routing.genreDim[0].value,
    emotionPrimary: cartridge.routing.emotionDim[0].value,
    formatPrimary: cartridge.routing.formatDim[0].value,
    constraintTags: [cartridge.routing.constraintDim[0].value],
    confidence: 'high',
    userConfirmed: true,
  };
  try {
    routingSheet = synthesizeRoutingSheet(tags, cartridge);
    toneOptions = buildToneProposalsFromRouting(
      routingSheet,
      cartridge,
      Math.min(90, cartridge.budget.calibratedMaxDurationSec)
    );
    const routingOk =
      routingSheet.resolutions.length >= 3 &&
      toneOptions.length === 3 &&
      toneOptions.every((t) => t.estimatedScenes >= 1 && t.estimatedShots >= 1);
    steps.push({
      id: 'trial-routing-tone',
      label: '2. 四维路由合成与三方案定调',
      passed: routingOk,
      detail: routingOk
        ? `成功裁决 ${routingSheet.resolutions.length} 条路由规则并生成 3 份可核查场/镜预算方案。`
        : '路由裁决或预算方案输出异常。',
      culpritPiece: routingOk ? undefined : 'routing',
    });
  } catch (err) {
    steps.push({
      id: 'trial-routing-tone',
      label: '2. 四维路由合成与三方案定调',
      passed: false,
      detail: err instanceof Error ? err.message : '路由合成异常中断',
      culpritPiece: 'routing',
    });
    return {
      cartridgeId: cartridge.manifest.id,
      version: cartridge.manifest.version,
      passed: false,
      executedAt: now,
      steps,
    };
  }

  // Build Ephemeral Sandbox Project
  const projectTypeExt: Record<string, string> = {};
  const episodeTypeExt: Record<string, string> = {};
  for (const field of cartridge.schema.fields) {
    const sampleVal = field.options?.[0] || field.placeholder || `沙盒测试值-${field.key}`;
    if (field.level === 'project') projectTypeExt[field.key] = sampleVal;
    if (field.level === 'episode') episodeTypeExt[field.key] = sampleVal;
  }

  const sandboxShot1: Shot = {
    id: 'sb-shot-1',
    code: 'SB-01',
    sceneId: 'SC-01',
    order: 1,
    title: '沙盒测试标准镜',
    narrativeGroupId: 'NG-SB',
    narrativePurpose: '验证试装编译与连续性锚点',
    performanceBeat: {
      actionChain: '右手食指轻敲台沿两下后按住袖口纽扣',
      eyeTask: '双眼盯向左侧墙面 2 秒后垂眸回落桌面',
      breath: '吸气半拍后缓缓吐气，肩线沉稳',
      derivedFramingRationale: '手指微动作与视线转移需 47° 中景平视承载',
      baselineSourceRef: '沙盒主体 P1 基线（转动袖口纽扣/慢拍停顿）',
    },
    performance: '动作链：右手食指轻敲台沿两下后按住袖口纽扣；眼任务：双眼盯向左侧墙面 2 秒后垂眸回落桌面；呼吸：吸气半拍后缓缓吐气，肩线沉稳',
    action: '主体完成标准测试动作并保持连贯视线',
    emotion: '稳定专注',
    shotScale: 'MS',
    fovDeg: 47,
    cameraPosition: '标准机位',
    cameraAngle: '平视',
    cameraMovement: '缓慢推轨',
    composition: '三分法居中主体',
    subjectPlacement: '画面中右',
    spatialRelation: '主体居前景，场景光源居左后方',
    axisSide: 'A侧（标准轴线内）',
    eyelineDirection: '向画面右侧',
    lighting: routingSheet.lightingDirection,
    colorPalette: '自然低饱和影调',
    visualStyle: routingSheet.cameraDirection,
    inPoint: '主体入画站定',
    outPoint: '主体手部停稳',
    durationSec: 6,
    editTransition: '硬切',
    continuityNotes: '保持 A 侧轴线与光线一致',
    linkedAssetIds: ['sb-char-1', 'sb-loc-1'],
    status: '已定版',
    blocking: { cameraX: 50, cameraY: 74, subjectX: 50, subjectY: 36, axisAngleDeg: 0 },
    promptVersions: [],
    activePromptVersion: 1,
  };

  const flippedTake: ShotTake = {
    id: 'sb-take-flip',
    shotId: 'sb-shot-1',
    takeNumber: 1,
    providerId: 'mock_cinema_gen_v1',
    mediaNote: '沙盒越轴测试毛片',
    axisObserved: 'B侧（跨轴反转）',
    eyelineObserved: '向画面左侧',
    paletteAligned: true,
    assetConsistent: true,
    reviewStatus: 'pending',
    createdAt: now,
  };

  const sandboxProject: Project = {
    id: 'sandbox-ephemeral',
    schemaVersion: '1.1',
    cartridgeId: cartridge.manifest.id,
    cartridgeVersion: cartridge.manifest.version,
    pinnedCartridgeSnapshot: JSON.parse(JSON.stringify(cartridge)),
    title: '沙盒试装测试项目',
    englishTitle: 'Sandbox Trial',
    synopsis: '自动化试装沙盒验证流程',
    targetDurationSec: Math.min(90, cartridge.budget.calibratedMaxDurationSec),
    aspectRatio: '16:9',
    status: '拍摄制作中',
    currentStage: 'dailies_review',
    activeEpisodeId: 'EP-01',
    createdAt: now,
    updatedAt: now,
    routingTags: tags,
    routingSheet,
    toneOptions,
    selectedToneId: toneOptions[0].id,
    selectedToneLocked: true,
    visualConstitution: {
      coreTheme: '沙盒测试核心主题',
      toneAndPacing: routingSheet.scaleAndPacingDirection,
      visualGrammar: routingSheet.cameraDirection,
      colorScript: routingSheet.lightingDirection,
      lightingRatio: '4:1',
      colorTempSpec: '3200K / 5600K',
      focalLengthSpec: '35mm / 50mm',
      lightingRules: routingSheet.lightingDirection,
      cameraRules: routingSheet.cameraDirection,
      continuityRules: '保持资产外观与 180° 轴线连贯',
      locked: true,
      confirmedAt: now,
      keyDecisions: [],
    },
    characterProfiles: [
      {
        id: 'sb-prof-1',
        name: '沙盒主体',
        roleSummary: '沙盒验证主要人物',
        motivationFromScript: '完成试装闭环验证',
        visualAnchorFromScript: '深炭灰外套',
        linkedAssetId: 'sb-char-1',
        sourceQuote: '“沙盒测试剧情”',
        uselessDetail: '每次进门先用左手食指轻敲门框两下',
        performanceBaseline: {
          rhythm: '沉稳慢拍，每句话前停顿半秒',
          voiceTexture: '低哑克制的胸腔共鸣',
          habitualAction: '思考时转动袖口纽扣',
          emotionExternalization: '紧张时反而更安静，减少肢体幅度',
        },
      },
    ],
    assets: (() => {
      const charBase: Project['assets'][number] = {
        id: 'sb-char-1',
        code: 'CHR-SB',
        name: '沙盒主体',
        type: 'character',
        version: 1,
        status: '已定版',
        referenceAuthority: 'SB-REF-01',
        humanConfirmed: true,
        tags: ['测试'],
        summary: '沙盒验证主体资产',
        attributes: { 服装: '深炭灰外套' },
        referenceImageUrl:
          'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
        attachments: [],
        granularityBasis: 'independent_binding',
        stateVariants: [
          {
            id: 'sb-sv-1',
            stateName: '常态干燥',
            visualFacts: '深炭灰外套干燥挺括，神情平静',
            sourceRef: 'SB-REF-01',
          },
        ],
        factAuthorityMode: 'image_visual_facts',
        updatedAt: now,
      };
      const charAudit = buildManualAuditAndFacts({
        asset: charBase,
        checks: [
          { dimension: '脸型与五官', expectedSpec: '清晰端正', observedInImage: '清晰端正', matched: true },
          { dimension: '发型与发色', expectedSpec: '黑色短发', observedInImage: '黑色短发', matched: true },
          { dimension: '服装版型', expectedSpec: '深炭灰外套', observedInImage: '深炭灰外套', matched: true },
          { dimension: '服装颜色', expectedSpec: '深炭灰', observedInImage: '深炭灰', matched: true },
        ],
        visualFacts: {
          factSource: 'manual_measured',
          characterFacts: {
            faceAndFeatures: '轮廓清晰端正',
            hairStyleAndColor: '黑色短发',
            bodyProportion: '成年标准体态',
            outfitCutAndColor: '深炭灰外套',
          },
        },
      });
      const locBase: Project['assets'][number] = {
        id: 'sb-loc-1',
        code: 'LOC-SB',
        name: '沙盒测试场景',
        type: 'location',
        version: 1,
        status: '已定版',
        referenceAuthority: 'SB-LOC-REF-01',
        humanConfirmed: true,
        tags: ['测试'],
        summary: '沙盒验证场景资产',
        attributes: { 光源规范: '自然物理主光' },
        referenceImageUrl:
          'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
        attachments: [],
        granularityBasis: 'independent_binding',
        factAuthorityMode: 'image_visual_facts',
        updatedAt: now,
      };
      const locAudit = buildManualAuditAndFacts({
        asset: locBase,
        checks: [
          { dimension: '空间结构与地标', expectedSpec: '标准前景主体与后景主光', observedInImage: '标准前景主体与后景主光', matched: true },
          { dimension: '主光源与光影方向', expectedSpec: '自然物理主光', observedInImage: '自然物理主光', matched: true },
          { dimension: '左右平面参照与门位', expectedSpec: '控制台居中，通道在右侧', observedInImage: '控制台居中，通道在右侧', matched: true },
        ],
        visualFacts: {
          factSource: 'manual_measured',
          locationFacts: {
            leftRightAnchors: '控制台居中，左侧墙面、右侧通道',
            doorWindowPositions: '通道门位于右侧',
            furnitureOrientation: '控制台正对前景',
            lightSources: '自然物理主光自后上方投射',
            depthLayout: '前景机位至后景主光纵深 4m',
            axisBaseline: '标准 A 侧轴线（左墙右门）',
          },
        },
      });
      return [
        { ...charBase, ...charAudit },
        { ...locBase, ...locAudit },
      ];
    })(),
    story: {
      logline: '沙盒测试',
      synopsis: '沙盒测试',
      themeStatement: '沙盒测试核心主题',
      beats: [],
      literaryScript: '## 第一场 沙盒控制室 内 夜\n沙盒主体站在控制台前，确认主光方向。',
      themeOneLiner: '沙盒测试核心主题',
      imagerySystem: {
        systemName: '沙盒冷光与机械刻度',
        coreMotifs: ['机械刻度表', '单向物理冷光'],
        conflictFreeNote: '全片围绕单向物理光影意象构建',
      },
      whiteSpaceList: [
        {
          id: 'sb-ws-1',
          item: '沙盒主体十年前离开原岗位的具体原因',
          deliberateReason: '本可交代但留白，保留角色当下行动张力',
        },
      ],
    },
    memory: {
      facts: [
        {
          id: 'sb-fact-1',
          category: 'identity',
          subjectKey: 'sb-char-1',
          subjectLabel: '沙盒主体',
          content: '沙盒主体服装已定版为深炭灰外套',
          sourceRef: 'SANDBOX / 初始校验',
          locked: true,
          createdAt: now,
        },
      ],
      appearances: [],
      rejections: [],
      pendingProposals: [],
    },
    unfreezeRecords: [],
    checkpoints: [],
    checkpointHistory: [],
    typeExtensions: projectTypeExt,
    episodes: [
      {
        id: 'EP-01',
        order: 1,
        title: '沙盒试装第 1 集',
        inputScript: '沙盒测试剧情',
        castAssetIds: ['sb-char-1'],
        castConfirmed: true,
        scenes: [
          {
            id: 'SC-01',
            order: 1,
            title: '沙盒测试场次',
            locationAssetId: 'sb-loc-1',
            intExt: '内景',
            timeOfDay: '夜',
            weather: '晴',
            lightingNote: routingSheet.lightingDirection,
            dramaticGoal: '验证沙盒场次闭环',
            spatialLayout: '标准前景主体与后景主光',
            scriptSegment: '沙盒测试段落',
            referencedAssetIds: ['sb-char-1', 'sb-loc-1'],
          },
        ],
        shots: [sandboxShot1],
        takes: [flippedTake],
        stageRevisions: {},
        settled: false,
        typeExtensions: episodeTypeExt,
      },
    ],
    qaIssues: [],
    skillHistory: [],
    mockJobs: [],
    activityLog: [],
  };

  // Step 3: Greenlight Gate & Continuity Sheet
  const gatePass = evaluateGreenlightGate(sandboxProject).passed;
  const gateFailBare = !evaluateGreenlightGate({
    ...sandboxProject,
    cartridgeId: null,
    cartridgeVersion: null,
  }).passed;
  const sheet = assembleContinuitySheet(sandboxProject, 'EP-01');
  const gateAndMemoryOk = gatePass && gateFailBare && sheet.items.length >= 1;
  steps.push({
    id: 'trial-gate-memory',
    label: '3. 开机总门校验与场记单装配',
    passed: gateAndMemoryOk,
    detail: gateAndMemoryOk
      ? `开机总门放行正常（裸机拦截有效），已为 EP-01 装配 ${sheet.items.length} 条带出处场记单事实。`
      : '开机总门或场记单装配未达预期。',
    culpritPiece: gateAndMemoryOk ? undefined : 'manifest',
  });

  // Step 4: Deterministic Prompt Compile & Adapter Warnings
  try {
    const c1 = compileShotPrompt(sandboxProject, sandboxProject.episodes[0], sandboxShot1, cartridge);
    const c2 = compileShotPrompt(sandboxProject, sandboxProject.episodes[0], sandboxShot1, cartridge);
    sandboxProject.episodes[0].shots[0].promptVersions = [
      {
        id: 'sb-pv-1',
        version: 1,
        createdAt: now,
        author: '沙盒确定性编译器',
        note: '试装编译',
        sourceHash: c1.sourceHash,
        isManualOverride: false,
        masterPrompt: c1.masterPrompt,
        negativeConstraints: c1.negativeConstraints,
        continuityConstraints: c1.continuityConstraints,
      },
    ];
    const adapter = getProviderAdapter('mock_motion_flow_v2');
    const adapted = adapter.adaptPrompt({
      project: sandboxProject,
      shot: sandboxProject.episodes[0].shots[0],
      promptVersion: sandboxProject.episodes[0].shots[0].promptVersions[0],
    });
    const compileOk =
      c1.sourceHash === c2.sourceHash &&
      c1.masterPrompt === c2.masterPrompt &&
      c1.negativeItems.length > 0 &&
      adapted.warnings.length > 0;
    steps.push({
      id: 'trial-compile-adapt',
      label: '4. 确定性成词与通道无静默适配',
      passed: compileOk,
      detail: compileOk
        ? `二次编译哈希严格一致（${c1.sourceHash}），通道适配显式暴露 ${adapted.warnings.length} 条降级警告。`
        : '成词哈希不稳定或通道未按规范输出适配警告。',
      culpritPiece: compileOk ? undefined : 'budget',
    });
  } catch (err) {
    steps.push({
      id: 'trial-compile-adapt',
      label: '4. 确定性成词与通道无静默适配',
      passed: false,
      detail: err instanceof Error ? err.message : '编译阶段报错',
      culpritPiece: 'budget',
    });
  }

  // Step 5: Governance QA + Redline Runtime Enforcement
  try {
    const qaIssues = runGovernanceQA(sandboxProject, cartridge);
    const firstExp = cartridge.experts[0];
    const tamperCheck = hydrateExpertsWithRedlines(cartridge, {
      [firstExp.id]: { redline: '尝试在运行期覆盖红线' },
    });
    const redlineLocked =
      tamperCheck.redlineTamperDetected.includes(firstExp.id) &&
      tamperCheck.experts[0].redline === firstExp.redline;
    const qaOk = Array.isArray(qaIssues) && redlineLocked;
    steps.push({
      id: 'trial-qa-redline',
      label: '5. QA 规则挂载与运行期红线强锁定',
      passed: qaOk,
      detail: qaOk
        ? `已挂载执行 ${cartridge.qaRules.length} 条卡带 QA 规则（检出 ${qaIssues.length} 条参考提示），运行期红线防篡改校验通过。`
        : 'QA 规则挂载或运行期红线防篡改校验失败。',
      culpritPiece: qaOk ? undefined : 'qa_rules',
    });
  } catch (err) {
    steps.push({
      id: 'trial-qa-redline',
      label: '5. QA 规则挂载与运行期红线强锁定',
      passed: false,
      detail: err instanceof Error ? err.message : 'QA 规则执行失败',
      culpritPiece: 'qa_rules',
    });
  }

  // Step 6: Dailies Review Fixture (Axis-Flip Rejection) & Gated Checkpoint Guard
  let dailiesAndGateOk = false;
  let dailiesDetail = '';
  try {
    const review = evaluateAndRecordTakeReview(sandboxProject, cartridge, 'EP-01', 'sb-take-flip');
    let gateBlocked = false;
    try {
      writeCheckpoint(sandboxProject, {
        stageId: 'greenlight_gate',
        status: 'completed',
        completedUnits: [],
        humanApproved: false,
      });
    } catch {
      gateBlocked = true;
    }
    dailiesAndGateOk = review.status === 'rejected' && review.reasons.length > 0 && gateBlocked;
    dailiesDetail = dailiesAndGateOk
      ? '越轴毛片已按预期打回并给出原因，人工关卡未授权写入已触发硬错误拦截。'
      : '审片越轴打回或 gated 检查点硬错误保护未触发。';
  } catch (err) {
    dailiesDetail = err instanceof Error ? err.message : '审片试装异常';
  }
  steps.push({
    id: 'trial-dailies-checkpoint',
    label: '6. 毛片越轴打回与人工关卡硬拦截',
    passed: dailiesAndGateOk,
    detail: dailiesDetail,
    culpritPiece: dailiesAndGateOk ? undefined : 'qa_rules',
  });

  return {
    cartridgeId: cartridge.manifest.id,
    version: cartridge.manifest.version,
    passed: steps.every((s) => s.passed),
    executedAt: now,
    steps,
  };
}

/**
 * PRD 5.4 & 5.7 Publish Flow:
 * Blocks publishing until Meta-Spec Validation + Automated Sandbox Trial BOTH pass.
 * When editing an already-published user cartridge, automatically bumps version so older pinned projects stay untouched.
 */
export function publishUserCartridge(
  cartridge: SkillCartridge,
  existingPublishedVersion?: string
): {
  ok: boolean;
  errors: CartridgeValidationError[];
  trial?: SandboxTrialReport;
  publishedCartridge?: SkillCartridge;
} {
  if (cartridge.manifest.source === 'official') {
    return {
      ok: false,
      errors: [
        {
          piece: 'manifest',
          fieldPath: 'manifest.source',
          message: '官方预置卡带不可直接发布覆盖，请先克隆为自建卡带。',
        },
      ],
    };
  }

  const errors = validateCartridgeMetaSpec(cartridge);
  if (errors.length > 0) {
    return { ok: false, errors };
  }

  const trial = runCartridgeSandboxTrial(cartridge);
  if (!trial.passed) {
    return { ok: false, errors: [], trial };
  }

  const now = new Date().toISOString();
  const nextVersion =
    existingPublishedVersion && existingPublishedVersion === cartridge.manifest.version
      ? bumpCartridgeVersion(cartridge.manifest.version)
      : cartridge.manifest.version;

  const publishedCartridge: SkillCartridge = {
    ...JSON.parse(JSON.stringify(cartridge)),
    manifest: {
      ...cartridge.manifest,
      version: nextVersion,
      published: true,
      updatedAt: now,
    },
  };

  return {
    ok: true,
    errors: [],
    trial,
    publishedCartridge,
  };
}

// ---------- PRD 5.5 Proposal-Only Neutral AI Cartridge Assistant ----------

const MOUNT_POINT_GAP_PATTERNS: Array<{
  pattern: RegExp;
  missingMountPoint: string;
  explanation: string;
}> = [
  {
    pattern: /(交互式分支|多结局跳转|点击选择分支|互动播放器|branching\s*video)/i,
    missingMountPoint: '非线性互动分支拓扑与播放器状态机挂载点',
    explanation:
      '当前机器五件套仅支持线性场次与镜头编排（schema / routing / budget / qa_rules / experts），尚无条件跳转图与互动播放器挂载点。',
  },
  {
    pattern: /(实时\s*3d|webgl|three\.?js|虚幻引擎实时渲染|live\s*3d\s*viewport)/i,
    missingMountPoint: '实时 3D 场景引擎与着色器渲染管线挂载点',
    explanation:
      '当前机器仅负责结构化分镜规划、确定性提示词编译与外部生成通道适配，不包含实时 3D 引擎挂载点。',
  },
  {
    pattern: /(多机位实时导播|直播推流|rtmp|obs\s*切换|live\s*switcher)/i,
    missingMountPoint: '实时流媒体导播切换与低延迟推流挂载点',
    explanation:
      '当前机器为两期制离线影视筹备与分镜生产流水线，不支持实时直播导播切流挂载。',
  },
  {
    pattern: /(多轨\s*daw|midi\s*编曲|混音母带插件|vst|音频合成器)/i,
    missingMountPoint: '多轨音频工作站（DAW）与母带处理挂载点',
    explanation:
      '当前五件套挂载点面向视觉与分镜契约，不包含多轨音频合成、MIDI 或母带插件挂载协议。',
  },
  {
    pattern: /(dmx|实体灯光控台|硬件机械臂|motion\s*control\s*rig)/i,
    missingMountPoint: '物理片场硬件协议（DMX / Motion Control）挂载点',
    explanation:
      '当前机器不具备物理硬件通信协议挂载点，无法直接驱动片场灯光控台或机械臂。',
  },
  {
    pattern: /(训练模型|微调\s*lora|自研视频模型|权重训练|fine-?tune)/i,
    missingMountPoint: '底层模型训练与权重托管挂载点（违背模型无关原则）',
    explanation:
      '机器坚持模型无关边界，不内置模型训练或权重微调能力，亦不为此开设卡带挂载点。',
  },
];

/**
 * PRD 5.5 Mount Point Gap Detector:
 * If user asks for capabilities outside current 5-piece mount points, AI MUST STOP and report a formal Gap.
 */
export function detectMountPointGap(userPrompt: string): MountPointGapReport | null {
  const clean = userPrompt.trim();
  if (!clean) return null;
  for (const entry of MOUNT_POINT_GAP_PATTERNS) {
    if (entry.pattern.test(clean)) {
      return {
        id: `GAP-${Date.now().toString(36).toUpperCase()}`,
        requestedCapability: clean.slice(0, 120),
        missingMountPoint: entry.missingMountPoint,
        explanation: `${entry.explanation} 已停止勉强凑合实现，请将此缺口留作后续骨架升级需求。`,
        reportedAt: new Date().toISOString(),
      };
    }
  }
  return null;
}

export function generateClarifyingQuestions(userPrompt: string): {
  id: string;
  question: string;
  placeholder: string;
}[] {
  return [
    {
      id: 'q-spec',
      question: `针对「${userPrompt.slice(0, 24)}」，目标画幅比例与单集校准时长范围是多少？`,
      placeholder: '例如：16:9，单集 120–180 秒',
    },
    {
      id: 'q-anchor',
      question: '该类型每集最核心的 1–2 个专属结构字段（锚点）是什么？',
      placeholder: '例如：核心知识点 / 核心视觉锚点 / 情绪落点',
    },
    {
      id: 'q-redline',
      question: '该类型最需严防的画面穿帮或质量红线是什么？',
      placeholder: '例如：严禁信息字幕遮挡主体、严禁无动机跳轴',
    },
  ];
}

/**
 * PRD 5.5 Local Spec-Aware Cartridge AI Assistant (Proposal-Only).
 * Covers all 5 modes: full_draft, derive_diff, single_piece, validation_explain, trial_diagnose.
 * Never mutates cartridge directly; tags all drafted budget numbers as `pending_calibration`.
 */
export function generateLocalCartridgeProposal(params: {
  mode: AICartridgeAssistMode;
  cartridge: SkillCartridge;
  userPrompt: string;
  activePiece?: CartridgePieceKey;
  clarifyingAnswers?: Record<string, string>;
  validationErrors?: CartridgeValidationError[];
  trialReport?: SandboxTrialReport | null;
}): AICartridgeProposal {
  const now = new Date().toISOString();
  const { mode, cartridge, userPrompt, activePiece, clarifyingAnswers, validationErrors, trialReport } =
    params;

  // Hard Stop Rule: Mount Point Gap check BEFORE drafting anything
  const gap = detectMountPointGap(userPrompt);
  if (gap) {
    return {
      mode,
      source: 'local_spec_engine',
      summary: `检测到挂载点能力缺口：当前骨架尚不支持「${gap.missingMountPoint}」，已中止起草并生成缺口报告。`,
      changes: [],
      budgetPendingCalibration: false,
      mountPointGap: gap,
      createdAt: now,
    };
  }

  // Mode 1: Full Draft (asks clarifying questions first if not answered yet)
  if (mode === 'full_draft') {
    const hasAnswers =
      clarifyingAnswers && Object.values(clarifyingAnswers).some((v) => v.trim().length > 0);
    if (!hasAnswers) {
      return {
        mode,
        source: 'local_spec_engine',
        summary: '起草五件套前，请先确认 3 个关键规格问题，以便给出精准且可落地的卡带提案：',
        clarifyingQuestions: generateClarifyingQuestions(userPrompt || cartridge.manifest.name),
        changes: [],
        budgetPendingCalibration: false,
        createdAt: now,
      };
    }

    const specAnswer = clarifyingAnswers?.['q-spec']?.trim() || '16:9 · 90–180s';
    const anchorAnswer = clarifyingAnswers?.['q-anchor']?.trim() || '核心视觉锚点';
    const redlineAnswer =
      clarifyingAnswers?.['q-redline']?.trim() || '严禁无动机越轴与主体外观漂移';
    const topicLabel = userPrompt.trim().slice(0, 18) || '定制视频类型';

    const proposedBudget: CartridgeBudgetConfig = {
      calibratedMaxDurationSec: /60|30/.test(specAnswer) ? 60 : 150,
      recommendedScenesMin: 2,
      recommendedScenesMax: 5,
      maxShotsPerMinuteDialogue: 11,
      maxShotsPerMinuteAction: 17,
      durationDeviationWarnPct: 120,
      durationDeviationCriticalPct: 140,
      negativeConstraintMaxCount: 6,
      defaultClipMaxSec: 10,
      calibrationStatus: 'pending_calibration',
    };

    const newField: CartridgeSchemaField = {
      key: 'primaryVisualAnchor',
      label: anchorAnswer.slice(0, 16),
      level: 'episode',
      fieldType: 'textarea',
      placeholder: `围绕「${topicLabel}」填写本集 ${anchorAnswer}`,
      required: true,
      writableBySkill: true,
    };

    const newExpert: CartridgeExpertSpec = {
      id: 'specialist_director',
      name: `${topicLabel}视觉总监专家`,
      englishName: 'Specialist Visual Director',
      version: '1.0.0',
      enabled: true,
      stageScope: '筹备期与分镜阶段',
      description: `专司「${topicLabel}」的结构化镜头规划与一致性把关。`,
      inputContract: ['routingSheet', 'visualConstitution', 'assets', 'activeScene', 'activeShot'],
      outputContract: ['结构化白名单修改提案'],
      writableFields: ['shot.lighting', 'shot.cameraMovement', 'shot.editTransition'],
      redline: `1. 只许从用户给定内容提炼影视表达，严禁凭空捏造角色或事实。\n2. ${redlineAnswer}。\n3. 所有修改以提案交付，禁止静默覆盖已定版资产。`,
      method: `严格对齐「${topicLabel}」的节奏与 ${anchorAnswer}，优先保持主体清晰与连续性稳固。`,
    };

    const changes: AICartridgeChangeItem[] = [
      {
        id: 'chg-manifest',
        piece: 'manifest',
        action: 'modify',
        title: `更新卡带定位与推荐规格（${specAnswer}）`,
        detail: `按需求设定卡带名称与说明，面向「${topicLabel}」。`,
        patch: {
          manifest: {
            ...cartridge.manifest,
            name: `${topicLabel}卡带`,
            family: topicLabel,
            recommendedSpec: specAnswer,
            description: `面向「${topicLabel}」的五件套卡带提案：强化 ${anchorAnswer} 并落实专属质检红线。`,
          },
        },
      },
      {
        id: 'chg-schema',
        piece: 'schema',
        action: 'add',
        title: `新增分集必填结构字段「${newField.label}」`,
        detail: `挂载 key=${newField.key}（episode 级，允许专家白名单写入）。`,
        patch: {
          schema: {
            fields: [
              ...cartridge.schema.fields.filter((f) => f.key !== newField.key),
              newField,
            ],
          },
        },
      },
      {
        id: 'chg-routing',
        piece: 'routing',
        action: 'add',
        title: `追加专属约束维否决项：${redlineAnswer.slice(0, 22)}`,
        detail: '写入 constraintDim 一票否决表，确保所有光线/机位冲突均服从本条红线。',
        patch: {
          routing: {
            ...cartridge.routing,
            constraintDim: [
              ...cartridge.routing.constraintDim.filter((c) => c.value !== 'custom_redline_veto'),
              {
                value: 'custom_redline_veto',
                label: '专属质量红线否决',
                vetoConstraint: redlineAnswer,
              },
            ],
          },
        },
      },
      {
        id: 'chg-budget',
        piece: 'budget',
        action: 'modify',
        title: '起草初始预算参数集【待校准】',
        detail: `单集上限 ${proposedBudget.calibratedMaxDurationSec}s / 推荐 ${proposedBudget.recommendedScenesMin}–${proposedBudget.recommendedScenesMax} 场（须经实测样片校准）。`,
        patch: { budget: proposedBudget },
      },
      {
        id: 'chg-qa',
        piece: 'qa_rules',
        action: 'add',
        title: `新增专属 QA 规则：校验「${newField.label}」必填`,
        detail: '将新结构字段挂载至 Governance QA，缺失时提示补齐。',
        patch: {
          qaRules: [
            ...cartridge.qaRules.filter((r) => r.id !== 'user-req-anchor'),
            {
              id: 'user-req-anchor',
              category: '卡带专属结构完整性',
              severity: 'warning',
              title: `分集必须填写「${newField.label}」`,
              description: `核查每集是否已明确「${newField.label}」。`,
              checkType: 'required_extension_field',
              targetFieldKey: newField.key,
              targetFieldLevel: 'episode',
            },
          ],
        },
      },
      {
        id: 'chg-expert',
        piece: 'experts',
        action: 'add',
        title: `新增专家「${newExpert.name}」（含红线/方法分层）`,
        detail: '已隔离受保护结构字段，仅开放镜头光线/运镜/衔接白名单。',
        patch: {
          experts: [
            ...cartridge.experts.filter((e) => e.id !== newExpert.id),
            newExpert,
          ],
        },
      },
    ];

    return {
      mode,
      source: 'local_spec_engine',
      summary: `已根据你的答复起草「${topicLabel}」完整五件套提案（共 ${changes.length} 项变更），其中所有预算参数已强制标记「待校准」。请勾选确认要应用的条目。`,
      changes,
      budgetPendingCalibration: true,
      createdAt: now,
    };
  }

  // Mode 2: Derive Diff (modify cloned cartridge with per-file add/modify/remove checklist)
  if (mode === 'derive_diff') {
    const goal = userPrompt.trim() || '强化镜头节奏控制与专属字段校验';
    const nextBudget: CartridgeBudgetConfig = {
      ...cartridge.budget,
      defaultClipMaxSec: Math.max(5, Math.min(8, cartridge.budget.defaultClipMaxSec)),
      calibrationStatus: 'pending_calibration',
    };
    const derivedField: CartridgeSchemaField = {
      key: 'derivedFocusNote',
      label: '派生定制要点',
      level: 'episode',
      fieldType: 'text',
      placeholder: `围绕「${goal.slice(0, 24)}」补充本集执行重点`,
      required: false,
      writableBySkill: true,
    };
    const changes: AICartridgeChangeItem[] = [
      {
        id: 'diff-schema-add',
        piece: 'schema',
        action: 'add',
        title: `新增字段 schema.fields += derivedFocusNote`,
        detail: `根据派生目标「${goal.slice(0, 36)}」补充可写扩展字段。`,
        patch: {
          schema: {
            fields: [
              ...cartridge.schema.fields.filter((f) => f.key !== derivedField.key),
              derivedField,
            ],
          },
        },
      },
      {
        id: 'diff-budget-mod',
        piece: 'budget',
        action: 'modify',
        title: `调整 budget.defaultClipMaxSec → ${nextBudget.defaultClipMaxSec}s【待校准】`,
        detail: '收紧默认单段交付上限以提升生成通道画面稳定性（标为待校准）。',
        patch: { budget: nextBudget },
      },
      {
        id: 'diff-expert-mod',
        piece: 'experts',
        action: 'modify',
        title: `更新首名专家 method.md 以融入派生打法`,
        detail: `在不破坏红线的前提下，将「${goal.slice(0, 32)}」追加至方法论段。`,
        patch: {
          experts: cartridge.experts.map((exp, idx) =>
            idx === 0
              ? { ...exp, method: `${exp.method}\n补充派生方法：${goal}` }
              : exp
          ),
        },
      },
    ];

    return {
      mode,
      source: 'local_spec_engine',
      summary: `已基于当前卡带「${cartridge.manifest.name}」生成 3 项差异化派生改动清单，勾选确认后生效。`,
      changes,
      budgetPendingCalibration: true,
      createdAt: now,
    };
  }

  // Mode 3: Single Piece Assist
  if (mode === 'single_piece') {
    const piece = activePiece || 'routing';
    const goal = userPrompt.trim() || '优化当前配置件的清晰度与约束覆盖';
    const changes: AICartridgeChangeItem[] = [];

    if (piece === 'routing') {
      changes.push({
        id: 'sp-routing',
        piece: 'routing',
        action: 'add',
        title: '为约束维补充一条可执行否决项',
        detail: `将「${goal.slice(0, 30)}」沉淀为 constraintDim 否决约束。`,
        patch: {
          routing: {
            ...cartridge.routing,
            constraintDim: [
              ...cartridge.routing.constraintDim,
              {
                value: `custom_veto_${Date.now().toString(36).slice(-3)}`,
                label: goal.slice(0, 12) || '新增否决约束',
                vetoConstraint: goal,
              },
            ],
          },
        },
      });
    } else if (piece === 'budget') {
      changes.push({
        id: 'sp-budget',
        piece: 'budget',
        action: 'modify',
        title: '按稳健档位重算预算曲线【待校准】',
        detail: '调整偏差警告阈值为 120% / 高危 140%，并标记待校准。',
        patch: {
          budget: {
            ...cartridge.budget,
            durationDeviationWarnPct: 120,
            durationDeviationCriticalPct: 140,
            calibrationStatus: 'pending_calibration',
          },
        },
      });
    } else if (piece === 'qa_rules') {
      changes.push({
        id: 'sp-qa',
        piece: 'qa_rules',
        action: 'add',
        title: '补充时长预算偏差审查规则',
        detail: '启用 duration_budget_deviation 检查，防止分集严重超时。',
        patch: {
          qaRules: [
            ...cartridge.qaRules.filter((r) => r.checkType !== 'duration_budget_deviation'),
            {
              id: `qa-dur-${Date.now().toString(36).slice(-3)}`,
              category: '时长与节奏预算',
              severity: 'warning',
              title: '分集累计时长偏差监控',
              description: goal,
              checkType: 'duration_budget_deviation',
            },
          ],
        },
      });
    } else if (piece === 'schema') {
      const key = `customAnchor${Date.now().toString(36).slice(-2)}`;
      changes.push({
        id: 'sp-schema',
        piece: 'schema',
        action: 'add',
        title: `补充结构字段 ${key}`,
        detail: `根据说明「${goal.slice(0, 30)}」新增 episode 级可编辑字段。`,
        patch: {
          schema: {
            fields: [
              ...cartridge.schema.fields,
              {
                key,
                label: goal.slice(0, 12) || '定制字段',
                level: 'episode',
                fieldType: 'text',
                placeholder: goal,
                required: false,
                writableBySkill: true,
              },
            ],
          },
        },
      });
    } else if (piece === 'experts') {
      changes.push({
        id: 'sp-expert',
        piece: 'experts',
        action: 'modify',
        title: '强化当前专家方法段（保留红线）',
        detail: `在 method.md 末尾补充：${goal.slice(0, 40)}`,
        patch: {
          experts: cartridge.experts.map((e, i) =>
            i === 0 ? { ...e, method: `${e.method}\n专项指导：${goal}` } : e
          ),
        },
      });
    } else {
      changes.push({
        id: 'sp-manifest',
        piece: 'manifest',
        action: 'modify',
        title: '润色卡带元数据说明',
        detail: `依据需求更新 manifest.description。`,
        patch: {
          manifest: {
            ...cartridge.manifest,
            description: `${cartridge.manifest.description}（专项说明：${goal.slice(0, 40)}）`,
          },
        },
      });
    }

    return {
      mode,
      source: 'local_spec_engine',
      summary: `已针对当前配置件「${piece}」生成单件改进提案，确认勾选后应用。`,
      changes,
      budgetPendingCalibration: piece === 'budget',
      createdAt: now,
    };
  }

  // Mode 4: Validation Error Explanation & Auto-Repair Proposal
  if (mode === 'validation_explain') {
    const errs = validationErrors ?? validateCartridgeMetaSpec(cartridge);
    if (errs.length === 0) {
      return {
        mode,
        source: 'local_spec_engine',
        summary: '当前卡带已全部通过元规格校验，无须修复。可直接运行「发布前自动试装」。',
        changes: [],
        budgetPendingCalibration: false,
        createdAt: now,
      };
    }

    const changes: AICartridgeChangeItem[] = [];
    const repaired = JSON.parse(JSON.stringify(cartridge)) as SkillCartridge;
    let touchedBudget = false;

    for (const err of errs) {
      if (err.piece === 'manifest' && err.fieldPath === 'manifest.version') {
        repaired.manifest.version = '1.0.0';
        changes.push({
          id: 'fix-ver',
          piece: 'manifest',
          action: 'modify',
          title: '修正版本号为标准语义版本 1.0.0',
          detail: `原值「${cartridge.manifest.version}」不符合 X.Y.Z 格式，会导致项目钉死版本解析失败。`,
          patch: { manifest: { ...repaired.manifest } },
        });
      } else if (err.piece === 'budget') {
        touchedBudget = true;
        repaired.budget = {
          calibratedMaxDurationSec: Math.max(30, repaired.budget.calibratedMaxDurationSec || 120),
          recommendedScenesMin: Math.max(1, repaired.budget.recommendedScenesMin || 2),
          recommendedScenesMax: Math.max(
            Math.max(1, repaired.budget.recommendedScenesMin || 2),
            repaired.budget.recommendedScenesMax || 5
          ),
          maxShotsPerMinuteDialogue: Math.max(4, repaired.budget.maxShotsPerMinuteDialogue || 10),
          maxShotsPerMinuteAction: Math.max(
            Math.max(4, repaired.budget.maxShotsPerMinuteDialogue || 10),
            repaired.budget.maxShotsPerMinuteAction || 16
          ),
          durationDeviationWarnPct: 120,
          durationDeviationCriticalPct: 140,
          negativeConstraintMaxCount: Math.min(
            20,
            Math.max(1, repaired.budget.negativeConstraintMaxCount || 6)
          ),
          defaultClipMaxSec: Math.min(30, Math.max(3, repaired.budget.defaultClipMaxSec || 10)),
          calibrationStatus: 'pending_calibration',
        };
        if (!changes.some((c) => c.id === 'fix-budget')) {
          changes.push({
            id: 'fix-budget',
            piece: 'budget',
            action: 'modify',
            title: '修复预算参数越界/倒挂问题【待校准】',
            detail: `通俗解释：${err.message}。已按单调合法区间给出修复提案。`,
            patch: { budget: repaired.budget },
          });
        }
      } else if (err.piece === 'experts') {
        repaired.experts = (repaired.experts.length > 0
          ? repaired.experts
          : createBlankCartridgeFromTemplate().experts
        ).map((exp) => ({
          ...exp,
          name: exp.name.trim() || '主控专家',
          redline:
            exp.redline.trim() || '严禁编造事实，严禁越权写入受保护结构字段，所有变更须人工确认。',
          method: exp.method.trim() || '严格遵循视觉宪法与路由单规范执行结构化建议。',
          writableFields: exp.writableFields.filter((wf) => {
            const leaf = wf.split('.').at(-1) ?? wf;
            return !PROTECTED_STRUCTURAL_FIELDS.has(wf) && !PROTECTED_STRUCTURAL_FIELDS.has(leaf);
          }),
        }));
        if (!changes.some((c) => c.id === 'fix-experts')) {
          changes.push({
            id: 'fix-experts',
            piece: 'experts',
            action: 'modify',
            title: '补齐专家红线/方法段并剔除越权受保护字段',
            detail: `通俗解释：${err.message}。系统保护结构字段不可被任何卡带写入。`,
            patch: { experts: repaired.experts },
          });
        }
      }
    }

    return {
      mode,
      source: 'local_spec_engine',
      summary: `共翻译 ${errs.length} 条元规格报错：${errs
        .map((e) => `[${e.piece}] ${e.message}`)
        .join('；')}。已生成可勾选修复提案。`,
      changes,
      budgetPendingCalibration: touchedBudget,
      createdAt: now,
    };
  }

  // Mode 5: Sandbox Trial Diagnosis
  const report = trialReport ?? runCartridgeSandboxTrial(cartridge);
  const failedSteps = report.steps.filter((s) => !s.passed);
  if (failedSteps.length === 0) {
    return {
      mode,
      source: 'local_spec_engine',
      summary: '自动化沙盒试装 6 项全绿通过！当前卡带已具备正式发布进收纳包注册表的条件。',
      changes: [],
      budgetPendingCalibration: false,
      createdAt: now,
    };
  }

  const culprit = failedSteps[0].culpritPiece || 'manifest';
  const fallbackDiag = generateLocalCartridgeProposal({
    mode: 'validation_explain',
    cartridge,
    userPrompt,
    validationErrors: validateCartridgeMetaSpec(cartridge),
  });

  return {
    mode,
    source: 'local_spec_engine',
    summary: `试装诊断定位到问题配置件 [${culprit}]：失败步骤「${failedSteps[0].label}」——${failedSteps[0].detail}。`,
    changes: fallbackDiag.changes,
    budgetPendingCalibration: fallbackDiag.budgetPendingCalibration,
    createdAt: now,
  };
}

/**
 * Applies ONLY user-checked change items from an AICartridgeProposal.
 * Enforces `budget.calibrationStatus = 'pending_calibration'` whenever a budget patch is applied (PRD 5.5).
 */
export function applyAICartridgeChanges(
  cartridge: SkillCartridge,
  changes: AICartridgeChangeItem[],
  selectedIds: string[]
): SkillCartridge {
  const selectedSet = new Set(selectedIds);
  let next: SkillCartridge = JSON.parse(JSON.stringify(cartridge));

  for (const chg of changes) {
    if (!selectedSet.has(chg.id) || !chg.patch) continue;
    if (chg.patch.manifest) {
      next.manifest = {
        ...next.manifest,
        ...chg.patch.manifest,
        source: next.manifest.source, // never escalate source
      };
    }
    if (chg.patch.schema) {
      next.schema = JSON.parse(JSON.stringify(chg.patch.schema));
    }
    if (chg.patch.routing) {
      next.routing = JSON.parse(JSON.stringify(chg.patch.routing));
    }
    if (chg.patch.budget) {
      next.budget = {
        ...next.budget,
        ...chg.patch.budget,
        calibrationStatus: 'pending_calibration',
      };
    }
    if (chg.patch.qaRules) {
      next.qaRules = JSON.parse(JSON.stringify(chg.patch.qaRules));
    }
    if (chg.patch.experts) {
      next.experts = JSON.parse(JSON.stringify(chg.patch.experts));
    }
  }

  next.manifest.updatedAt = new Date().toISOString();
  return next;
}
