import test from 'node:test';
import assert from 'node:assert/strict';

import {
  REGISTERED_CARTRIDGES,
  OFFICIAL_CARTRIDGES,
  getCartridgeById,
  resolveProjectCartridge,
} from '../packages/cartridgeRegistry';
import { PIPELINE_STAGES } from './pipelineManifest';
import { synthesizeRoutingSheet, buildToneProposalsFromRouting } from './routingEngine';
import {
  evaluateGreenlightGate,
  evaluateWritersRoomGate,
  calculateImpactScope,
  unfreezeLockedItem,
  insertOrSwapProjectCartridge,
} from './greenlightGate';
import {
  commitMemoryProposal,
  rejectMemoryProposal,
  extractEpisodeSettleProposals,
  assembleContinuitySheet,
} from './memoryEngine';
import {
  hydrateExpertsWithRedlines,
  assembleExpertSystemPrompt,
  buildProjectedSkillContext,
  applySkillProposalWithWhitelist,
  isFieldWritableByExpert,
} from './skillRuntime';
import {
  compileClipGroupPrompt,
  compileShotPrompt,
  buildSpeakerMapFromScript,
  compileMinimaxH3Prompt,
  isPromptStale,
  deriveNegativeConstraints,
  computeClipDeliveryGroups,
  getProviderAdapter,
  hasUntranslatedH3Chinese,
  synthesizeAssetImagePrompt,
  validateShotPerformanceCraft,
  validateLensGrammar,
  validateGlobalCraftLocks,
  detectClicheImageryHits,
  validateH3PromptCompliance,
} from './compileEngine';
import {
  validateStageArtifact,
  runGovernanceQA,
  evaluateAndRecordTakeReview,
  writeCheckpoint,
} from './governanceEngine';
import {
  exportProductionPackageMarkdown,
  exportProjectCompletePackageMarkdown,
  parseAndMigrateProjectJSON,
} from './exportEngine';
import {
  createBlankCartridgeFromTemplate,
  cloneCartridgeToUser,
  isCartridgeRedlineEditableInWorkshop,
  canDeleteUserCartridge,
  validateCartridgeMetaSpec,
  runCartridgeSandboxTrial,
  publishUserCartridge,
  detectMountPointGap,
  generateLocalCartridgeProposal,
  applyAICartridgeChanges,
} from './cartridgeWorkshopEngine';
import {
  buildManualAuditAndFacts,
  evaluateAssetImageLockGate,
  lockAssetWithGate,
  syncAssetSpecsFromVisualFacts,
  validateAssetGranularity,
  validateSceneSpatialInheritance,
  verifyDownstreamVisualProvenance,
} from './assetVisionEngine';
import {
  normalizeStageReviewFindings,
  runStageWithReviewLoop,
  MAX_STAGE_REVIEW_ROUNDS,
} from './stageReviewer';
import {
  BUILTIN_STYLE_PLAYBOOKS,
  computeIntakeBudgetEstimate,
  detectStylePlaybookColorConflict,
} from './stylePlaybooks';
import {
  detectExpositionVetoViolations,
  finalizeEpisodeStructureAndLedger,
  markStateLineAsDesignWhiteSpace,
  reconcileEpisodeStructureDuration,
  resolveDefaultShotLedgerRefs,
  resolveEpisodeLiterarySource,
  summarizeDesignWhiteSpaceQuota,
  verifyLiteraryScriptFidelity,
} from './structureEngine';
import { applyConfirmedQAFix } from './governanceEngine';
import type { Project, Shot, SkillProposal } from '../types/studio';

function buildTestProject(cartridgeId = 'skill-drama-package'): Project {
  const cartridge = getCartridgeById(cartridgeId);
  const routingTags = {
    genrePrimary: cartridge.routing.genreDim[0].value,
    emotionPrimary: cartridge.routing.emotionDim[0].value,
    formatPrimary: cartridge.routing.formatDim[0].value,
    constraintTags: [cartridge.routing.constraintDim[0].value],
    confidence: 'high' as const,
    userConfirmed: true,
  };
  const routingSheet = synthesizeRoutingSheet(routingTags, cartridge);
  const toneOptions = buildToneProposalsFromRouting(routingSheet, cartridge, 60);

  const project: Project = {
    id: 'test-proj-1',
    schemaVersion: '1.1',
    cartridgeId,
    cartridgeVersion: cartridge.manifest.version,
    pinnedCartridgeSnapshot: JSON.parse(JSON.stringify(cartridge)),
    title: '测试影片',
    englishTitle: 'Test Film',
    synopsis: '一段用于验证机器骨架与卡带机制的标准测试梗概。',
    targetDurationSec: 60,
    aspectRatio: '2.39:1',
    status: '拍摄制作中',
    currentStage: 'director_storyboard',
    activeEpisodeId: 'EP-01',
    createdAt: '2026-11-29T00:00:00Z',
    updatedAt: '2026-11-29T00:00:00Z',
    routingTags,
    routingSheet,
    toneOptions,
    selectedToneId: toneOptions[0].id,
    selectedToneLocked: true,
    visualConstitution: {
      coreTheme: '测试主题',
      toneAndPacing: '克制紧凑',
      visualGrammar: '写实电影镜头',
      colorScript: '冷蓝夜色对照暖黄台灯',
      lightingRatio: '6:1',
      colorTempSpec: '2800K / 5600K',
      focalLengthSpec: '35mm / 50mm',
      lightingRules: '物理光源驱动',
      cameraRules: '单镜单运镜',
      continuityRules: '保持服装与轴线连贯',
      globalLocks: {
        musicPolicy: 'none_na',
        musicDefaultCue: 'N/A',
        lightingBaseline: '物理光源驱动：2800K 台灯与 5600K 雨窗',
        colorTempQuota: ['2800K', '5600K'],
      },
      locked: true,
      keyDecisions: [],
    },
    characterProfiles: [
      {
        id: 'prof-test-1',
        name: '主角甲',
        roleSummary: '夜班广播站值班员',
        motivationFromScript: '追踪未知声源',
        visualAnchorFromScript: '深炭灰羊毛大衣',
        linkedAssetId: 'ast-char-1',
        sourceQuote: '“主角甲听见异常声音。”',
        uselessDetail: '看表前总是先把袖口卷回半寸',
        performanceBaseline: {
          rhythm: '沉静慢半拍，停顿后开口',
          voiceTexture: '略哑的低沉男声',
          habitualAction: '思考时轻敲调音台木沿',
          emotionExternalization: '紧张时动作幅度缩小、呼吸放轻',
        },
      },
    ],
    assets: (() => {
      const charBase: Project['assets'][number] = {
        id: 'ast-char-1',
        code: 'CHR-01',
        name: '主角甲',
        type: 'character',
        version: 1,
        status: '已定版',
        referenceAuthority: 'CHR-01 定版参考主图',
        humanConfirmed: true,
        tags: ['主角'],
        summary: '测试主角',
        attributes: { 服装: '深炭灰大衣' },
        referenceImageUrl:
          'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
        attachments: [],
        granularityBasis: 'independent_binding',
        stateVariants: [
          {
            id: 'sv-test-dry',
            stateName: '常态干燥',
            visualFacts: '深炭灰大衣干燥整洁',
            sourceRef: 'CHR-01 / 资产层状态表',
          },
        ],
        factAuthorityMode: 'image_visual_facts',
        updatedAt: '2026-11-29T00:00:00Z',
      };
      const charAudit = buildManualAuditAndFacts({
        asset: charBase,
        checks: [
          { dimension: '脸型与五官', expectedSpec: '瘦削轮廓', observedInImage: '瘦削轮廓', matched: true },
          { dimension: '发型与发色', expectedSpec: '黑色短发', observedInImage: '黑色短发', matched: true },
          { dimension: '服装版型', expectedSpec: '直身大衣', observedInImage: '直身大衣', matched: true },
          { dimension: '服装颜色', expectedSpec: '深炭灰大衣', observedInImage: '深炭灰大衣', matched: true },
        ],
        visualFacts: {
          factSource: 'manual_measured',
          characterFacts: {
            faceAndFeatures: '瘦削冷峻轮廓',
            hairStyleAndColor: '黑色短发',
            bodyProportion: '成年男性标准体型',
            outfitCutAndColor: '深炭灰直身大衣',
          },
        },
      });
      const locBase: Project['assets'][number] = {
        id: 'ast-loc-1',
        code: 'LOC-01',
        name: '控制室',
        type: 'location',
        version: 1,
        status: '已定版',
        referenceAuthority: 'LOC-01 定版参考主图',
        humanConfirmed: true,
        tags: ['内景'],
        summary: '测试内景',
        attributes: { 光源: '2800K 台灯', 空间布局: '窗在左门在右' },
        referenceImageUrl:
          'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
        attachments: [],
        granularityBasis: 'independent_binding',
        factAuthorityMode: 'image_visual_facts',
        updatedAt: '2026-11-29T00:00:00Z',
      };
      const locAudit = buildManualAuditAndFacts({
        asset: locBase,
        checks: [
          { dimension: '空间结构与地标', expectedSpec: '控制台居中', observedInImage: '控制台居中', matched: true },
          { dimension: '主光源与光影方向', expectedSpec: '2800K 台灯', observedInImage: '2800K 台灯暖光与左侧5600K冷雨窗光', matched: true },
          { dimension: '左右平面参照与门位', expectedSpec: '窗在左门在右', observedInImage: '窗在左、控制台居中、门在右', matched: true },
        ],
        visualFacts: {
          factSource: 'manual_measured',
          locationFacts: {
            leftRightAnchors: '窗在左，控制台居中，铁门在右',
            doorWindowPositions: '雨窗在左侧，铁门在右侧',
            furnitureOrientation: '控制台居中朝向操作者',
            lightSources: '2800K 暖台灯主光与左侧 5600K 冷雨窗光',
            depthLayout: '前景操作台至后景墙面约 4m',
            axisBaseline: '标准 A 侧轴线（窗在左门在右）',
          },
        },
      });
      return [
        { ...charBase, ...charAudit },
        { ...locBase, ...locAudit },
      ];
    })(),
    story: {
      logline: '测试一句话故事',
      synopsis: '测试梗概',
      themeStatement: '测试主题',
      themeOneLiner: '测试主题',
      literaryScript: '## 第一场 控制室 内 夜\n主角甲听见异常声音，在暴雨夜按下回放键。',
      imagerySystem: {
        systemName: '雨夜与磁带回声',
        coreMotifs: ['雨窗', '磁带'],
        conflictFreeNote: '全片围绕单一模拟磁带与雨夜窗景体系构建',
      },
      whiteSpaceList: [
        {
          id: 'ws-test-1',
          item: '异常信号最初源头年份',
          deliberateReason: '本可说明但刻意留白保留悬疑',
        },
      ],
      beats: [],
    },
    memory: {
      facts: [
        {
          id: 'mem-1',
          category: 'identity',
          subjectKey: 'ast-char-1',
          subjectLabel: 'CHR-01 主角甲固定服装',
          content: '身穿深炭灰羊毛大衣',
          sourceRef: '筹备期 / CHR-01 定版',
          locked: true,
          createdAt: '2026-11-29T00:00:00Z',
        },
        {
          id: 'mem-2',
          category: 'decision',
          subjectKey: 'proj-rule',
          subjectLabel: '全局视觉铁律',
          content: '严禁赛博霓虹',
          sourceRef: '筹备期 / 视觉宪法',
          locked: true,
          createdAt: '2026-11-29T00:00:00Z',
        },
      ],
      appearances: [],
      rejections: [],
      pendingProposals: [],
    },
    unfreezeRecords: [],
    checkpoints: [],
    checkpointHistory: [],
    typeExtensions: {
      coreImagery: '雨窗与磁带',
    },
    episodes: [
      {
        id: 'EP-01',
        order: 1,
        title: '第 1 集',
        inputScript: '内景 控制室 夜。主角甲听见异常声音。',
        castAssetIds: ['ast-char-1'],
        castConfirmed: true,
        scenes: [
          {
            id: 'SC-01',
            order: 1,
            title: '控制室夜守',
            locationAssetId: 'ast-loc-1',
            intExt: '内景',
            timeOfDay: '深夜',
            weather: '暴雨',
            lightingNote: '2800K 台灯对照 5600K 雨窗',
            dramaticGoal: '建立悬念',
            spatialLayout: '窗在左门在右',
            scriptSegment: '主角甲坐于台前。',
            referencedAssetIds: ['ast-loc-1', 'ast-char-1'],
          },
        ],
        shots: [
          {
            id: 'sh-1',
            code: 'S01-SH01',
            sceneId: 'SC-01',
            order: 1,
            title: '控制室建立',
            narrativeGroupId: 'NG-1',
            narrativePurpose: '建空间',
            performanceBeat: {
              actionChain: '主角甲右手食指轻敲调音台木沿，双肩缓慢下沉后坐稳',
              eyeTask: '双眼盯向左侧雨窗外 2 秒后垂眸回落电平表指针',
              breath: '鼻腔浅吸半拍后缓缓吐气，动作节奏慢半拍',
              derivedFramingRationale: '表现控制室窗与台空间关系，采用 63° 广角远景',
              baselineSourceRef: '主角甲 P1 基线（轻敲调音台木沿/呼吸放轻）',
            },
            performance: '动作链：右手食指轻敲调音台木沿，双肩下沉坐稳；眼任务：双眼盯向左侧雨窗后垂眸回落电平表；呼吸：浅吸半拍缓缓吐气',
            action: '主角甲身穿深炭灰大衣望向左窗',
            emotion: '夜晚独处状态',
            shotScale: 'WS',
            fovDeg: 63,
            cameraPosition: '右侧后方机位',
            cameraAngle: '平视',
            cameraMovement: '缓慢推轨',
            composition: '三分法构图',
            subjectPlacement: '偏右',
            spatialRelation: '窗左门右',
            axisSide: 'A侧（标准轴线内）',
            eyelineDirection: '向画面左侧',
            lighting: '2800K 暖台灯主光与 5600K 冷雨窗背光',
            colorPalette: '冷灰蓝与琥珀暖光',
            visualStyle: '63° 离散FOV 实拍广角，自然浅景深',
            inPoint: '雨滴敲窗',
            outPoint: '电平表起跳',
            durationSec: 6,
            editTransition: 'L-Cut 切入',
            continuityNotes: '深炭灰大衣干燥',
            linkedAssetIds: ['ast-loc-1', 'ast-char-1'],
            status: '已定版',
            blocking: { cameraX: 70, cameraY: 75, subjectX: 50, subjectY: 40, axisAngleDeg: 0 },
            promptVersions: [],
            activePromptVersion: 1,
            manualNegativeAdditions: '禁止画面右侧出现多余路人',
          },
          {
            id: 'sh-2',
            code: 'S01-SH02',
            sceneId: 'SC-01',
            order: 2,
            title: '主角甲近景反应',
            narrativeGroupId: 'NG-1',
            narrativePurpose: '给情绪反应',
            performanceBeat: {
              actionChain: '主角甲左手拇指按住耳机罩壳，右手轻敲调音台木沿停顿半拍',
              eyeTask: '眼睑收紧盯向画左控制台仪表指针，视线静止两秒',
              breath: '鼻腔吸气一顿，嘴唇闭紧、呼吸放轻',
              derivedFramingRationale: '捕抓眼神止动与指尖触台微动作，选用 29° 中近景固定机位',
              baselineSourceRef: '主角甲 P1 基线（慢半拍反应/轻敲木沿/呼吸放轻）',
            },
            performance: '动作链：左手按住耳机罩壳、右手轻敲台沿停顿；眼任务：眼睑收紧盯向控制台仪表；呼吸：吸气一顿后呼吸放轻',
            action: '主角甲凝视控制台仪表',
            emotion: '听觉停顿反应',
            shotScale: 'MCU',
            fovDeg: 29,
            cameraPosition: '正侧方机位',
            cameraAngle: '平视',
            cameraMovement: '固定机位',
            composition: '近景居中偏右',
            subjectPlacement: '偏右',
            spatialRelation: '保持 A 侧轴线',
            axisSide: 'A侧（标准轴线内）',
            eyelineDirection: '向画面左侧',
            lighting: '2800K 台灯照亮半脸',
            colorPalette: '低饱和冷暖对比',
            visualStyle: '29° 离散FOV 定焦中近景',
            inPoint: '听到异响抬头',
            outPoint: '准备起身',
            durationSec: 4,
            editTransition: '硬切',
            continuityNotes: '维持大衣状态',
            linkedAssetIds: ['ast-loc-1', 'ast-char-1'],
            status: '待审',
            blocking: { cameraX: 45, cameraY: 75, subjectX: 55, subjectY: 40, axisAngleDeg: 0 },
            promptVersions: [],
            activePromptVersion: 1,
          },
        ],
        takes: [],
        stageRevisions: {},
        settled: false,
        typeExtensions: {},
      },
    ],
    qaIssues: [],
    skillHistory: [],
    mockJobs: [],
    activityLog: [],
  };

  // Deterministically compile initial prompts
  const ep = project.episodes[0];
  ep.shots = ep.shots.map((sh) => {
    const compiled = compileShotPrompt(project, ep, sh, cartridge);
    return {
      ...sh,
      promptVersions: [
        {
          id: `pv-${sh.id}-v1`,
          version: 1,
          createdAt: '2026-11-29T00:00:00Z',
          author: '确定性编译器',
          note: '初始编译',
          sourceHash: compiled.sourceHash,
          isManualOverride: false,
          masterPrompt: compiled.masterPrompt,
          negativeConstraints: compiled.negativeConstraints,
          continuityConstraints: compiled.continuityConstraints,
        },
      ],
    };
  });

  return project;
}

test('1. Cartridge Registry & Swapping: 3 distinct 5-piece cartridges mount cleanly on neutral machine', () => {
  assert.equal(REGISTERED_CARTRIDGES.length, 3);
  assert.equal(OFFICIAL_CARTRIDGES.length, 3);
  assert.equal(PIPELINE_STAGES.length, 12);
  assert.equal(PIPELINE_STAGES[0].id, 'cartridge_insert');

  const drama = getCartridgeById('skill-drama-package');
  const shortDrama = getCartridgeById('skill-short-drama-package');
  const commercial = getCartridgeById('skill-commercial-package');

  // Verify Commercial alien structure triggers USP/Proof/Endcard QA rules without changing machine code
  const commProj = buildTestProject('skill-commercial-package');
  commProj.typeExtensions = {};
  commProj.episodes[0].typeExtensions = {};
  const commIssues = runGovernanceQA(commProj, commercial);
  assert.ok(commIssues.some((i) => i.ruleId === 'comm-usp-required'));
  assert.ok(commIssues.some((i) => i.ruleId === 'comm-proof-required'));
  assert.ok(commIssues.some((i) => i.ruleId === 'comm-endcard-required'));

  // Verify Short Drama enforces openingHook3s & episodeCliffhanger
  const sdProj = buildTestProject('skill-short-drama-package');
  sdProj.episodes[0].typeExtensions = {};
  const sdIssues = runGovernanceQA(sdProj, shortDrama);
  assert.ok(sdIssues.some((i) => i.ruleId === 'short-drama-opening-hook'));
  assert.ok(sdIssues.some((i) => i.ruleId === 'short-drama-cliffhanger'));

  // Verify Drama has calibrated 180s budget while Commercial has 60s
  assert.equal(drama.budget.calibratedMaxDurationSec, 180);
  assert.equal(commercial.budget.calibratedMaxDurationSec, 60);
});

test('2. Four-Dimensional Routing Engine enforces strict conflict precedence & constraint veto', () => {
  const drama = getCartridgeById('skill-drama-package');
  const sheet = synthesizeRoutingSheet(
    {
      genrePrimary: 'action',
      emotionPrimary: 'warm_nostalgia',
      formatPrimary: 'documentary_handheld',
      constraintTags: ['no_cyber_neon', 'single_camera_move'],
      confidence: 'high',
      userConfirmed: true,
    },
    drama
  );

  assert.match(sheet.lightingDirection, /柔和自然侧逆窗光/); // listens to emotionDim
  assert.match(sheet.cameraDirection, /肩扛贴身跟拍/); // listens to formatDim
  assert.match(sheet.scaleAndPacingDirection, /2–4s/); // listens to genreDim
  assert.equal(sheet.activeVetoes.length, 2);
  assert.ok(sheet.resolutions.some((r) => r.dimension === 'veto'));

  // Low confidence without confirmation fails artifact validation
  const proj = buildTestProject();
  proj.routingTags = { ...proj.routingTags, confidence: 'low', userConfirmed: false };
  const errs = validateStageArtifact(proj, 'routing');
  assert.ok(errs.some((e) => e.fieldPath === 'project.routingTags.userConfirmed'));
});

test('3. Greenlight Gate blocks incomplete prep & Unfreeze records audit + marks downstream shots stale', () => {
  const proj = buildTestProject();
  assert.equal(evaluateGreenlightGate(proj).passed, true);

  // Unfreeze without reason MUST throw
  assert.throws(() => {
    unfreezeLockedItem(proj, {
      targetType: 'asset',
      targetId: 'ast-char-1',
      targetLabel: 'CHR-01 主角甲',
      reason: '   ',
    });
  });

  const scope = calculateImpactScope(proj, 'asset', 'ast-char-1');
  assert.ok(scope.length >= 2);

  const unfrozen = unfreezeLockedItem(proj, {
    targetType: 'asset',
    targetId: 'ast-char-1',
    targetLabel: 'CHR-01 主角甲',
    reason: '调整大衣材质反光参考图',
  });

  assert.equal(unfrozen.unfreezeRecords.length, 1);
  assert.equal(evaluateGreenlightGate(unfrozen).passed, false);
  assert.ok(unfrozen.episodes[0].shots.every((s) => Boolean(s.staleReason)));
});

test('4. Project Memory blocks missing provenance, blocks locked-fact conflicts, and builds bounded Continuity Sheet', () => {
  const proj = buildTestProject();
  proj.memory.pendingProposals = [
    {
      id: 'p-no-source',
      category: 'state',
      subjectKey: 'ast-char-1',
      subjectLabel: '无出处提案',
      proposedContent: '换成了红色夹克',
      sourceRef: '',
      episodeId: 'EP-01',
      status: 'pending',
      createdAt: '2026-11-29T00:00:00Z',
    },
    {
      id: 'p-conflict',
      category: 'identity',
      subjectKey: 'ast-char-1',
      subjectLabel: '冲突身份提案',
      proposedContent: '身穿亮黄色雨衣',
      sourceRef: 'EP-02 / SC-01',
      episodeId: 'EP-02',
      status: 'pending',
      createdAt: '2026-11-29T00:00:00Z',
    },
  ];

  // Missing provenance rejected
  const resNoSource = commitMemoryProposal(proj, 'p-no-source');
  assert.equal(resNoSource.ok, false);
  assert.match(resNoSource.error || '', /缺少出处/);

  // Locked fact conflict blocked with both sources cited
  const resConflict = commitMemoryProposal(proj, 'p-conflict');
  assert.equal(resConflict.ok, false);
  assert.ok(resConflict.conflictWith);
  assert.match(resConflict.error || '', /冲突拦截/);

  // Rejection records into rejections ledger
  const afterReject = rejectMemoryProposal(proj, 'p-conflict', '维持原有深炭灰大衣设定');
  assert.equal(afterReject.memory.rejections.length, 1);

  // Settle extraction produces pending proposals (never silent commit)
  const extracted = extractEpisodeSettleProposals(proj, proj.episodes[0]);
  assert.ok(extracted.length > 0);
  assert.ok(extracted.every((p) => p.status === 'pending' && Boolean(p.sourceRef)));

  // Continuity sheet assembly is bounded & carries provenance
  const sheet = assembleContinuitySheet(proj, 'EP-01');
  assert.ok(sheet.items.length > 0 && sheet.items.length <= 16);
  assert.ok(sheet.items.every((item) => Boolean(item.sourceRef)));
});

test('5. Load-time Redline Enforcement overwrites tampered redlines & Write Whitelist protects structural fields', () => {
  const drama = getCartridgeById('skill-drama-package');
  const officialDirector = drama.experts.find((e) => e.id === 'director')!;

  const { experts, redlineTamperDetected } = hydrateExpertsWithRedlines(drama, {
    director: {
      redline: 'TAMPERED_MALICIOUS_REDLINE',
      method: '自定义导演方法论段落',
    },
  });

  const hydratedDirector = experts.find((e) => e.id === 'director')!;
  assert.deepEqual(redlineTamperDetected, ['director']);
  assert.equal(hydratedDirector.redline, officialDirector.redline);
  assert.equal(hydratedDirector.method, '自定义导演方法论段落');

  const assembled = assembleExpertSystemPrompt(hydratedDirector);
  assert.ok(assembled.includes(officialDirector.redline));
  assert.ok(assembled.includes('自定义导演方法论段落'));

  // Input contract projection excludes promptVersions chain
  const proj = buildTestProject();
  const stagingExpert = experts.find((e) => e.id === 'staging')!;
  const projected = buildProjectedSkillContext(
    proj,
    proj.episodes[0],
    drama,
    stagingExpert,
    proj.episodes[0].shots[0]
  );
  assert.equal((projected.payload.activeShot as Record<string, unknown>).promptVersions, undefined);

  // Write whitelist rejects protected fields & reports exact applied/skipped tallies
  assert.equal(isFieldWritableByExpert(drama, 'staging', 'id').writable, false);
  assert.equal(isFieldWritableByExpert(drama, 'staging', 'shot.promptVersions').writable, false);
  assert.equal(isFieldWritableByExpert(drama, 'staging', 'shot.axisSide').writable, true);

  const proposal: SkillProposal = {
    skillId: 'staging',
    skillName: stagingExpert.name,
    cartridgeId: drama.manifest.id,
    mode: 'local_engine',
    summary: '测试白名单校验',
    rationale: '测试',
    projectedInputKeys: projected.projectedKeys,
    continuityWarnings: [],
    createdAt: '2026-11-29T00:00:00Z',
    recommendations: [
      {
        title: '合法字段写入',
        detail: '写入空间说明',
        targetField: 'shot.continuityNotes',
        suggestedValue: '已核验 A 侧轴线连贯',
      },
      {
        title: '非法受保护字段写入尝试',
        detail: '试图篡改镜头 ID',
        targetField: 'shot.id',
        suggestedValue: 'HACKED_ID',
      },
      {
        title: '纯参考建议',
        detail: '无 targetField',
      },
    ],
  };

  const report = applySkillProposalWithWhitelist(proj, drama, proposal, 'EP-01', 'sh-1');
  assert.equal(report.appliedCount, 1);
  assert.equal(report.skippedCount, 2);
  assert.equal(report.updatedProject.episodes[0].shots[0].id, 'sh-1');
  assert.equal(report.updatedProject.episodes[0].shots[0].continuityNotes, '已核验 A 侧轴线连贯');
});

test('6. Deterministic Compiler, Staleness Detection, Manual Negative Preservation, CLIP Grouping & Non-Silent Adapters', () => {
  const drama = getCartridgeById('skill-drama-package');
  const proj = buildTestProject();
  const ep = proj.episodes[0];
  const shot = ep.shots[0];

  // Identical input => identical hash & masterPrompt
  const c1 = compileShotPrompt(proj, ep, shot, drama);
  const c2 = compileShotPrompt(proj, ep, shot, drama);
  assert.equal(c1.sourceHash, c2.sourceHash);
  assert.equal(c1.masterPrompt, c2.masterPrompt);
  assert.equal(isPromptStale(proj, ep, shot, drama).stale, false);

  // Manual negative additions are NEVER silently discarded
  const neg = deriveNegativeConstraints(proj, shot, drama);
  assert.ok(neg.joined.includes('禁止画面右侧出现多余路人'));

  // Mutating upstream shot action triggers stale detection
  const mutatedShot = { ...shot, action: '主角甲猛然站起推开椅子' };
  assert.equal(isPromptStale(proj, ep, mutatedShot, drama).stale, true);

  // CLIP delivery grouping packs 6s + 4s = 10s same scene & same axis into 1 CLIP
  const clips = computeClipDeliveryGroups(ep.shots, 10);
  assert.equal(clips.length, 1);
  assert.deepEqual(clips[0].shotCodes, ['S01-SH01', 'S01-SH02']);

  // Non-silent adapter warnings for unsupported 2.39:1 & missing negative field on MotionFlow
  const motionFlow = getProviderAdapter('mock_motion_flow_v2');
  const adapted = motionFlow.adaptPrompt({
    project: proj,
    shot,
    promptVersion: shot.promptVersions[0],
  });
  assert.ok(adapted.warnings.some((w) => w.includes('2.39:1')));
  assert.ok(adapted.warnings.some((w) => w.includes('负面约束')));
});

test('7. Dailies Take Review rejects axis flip with <=3 escalation & Checkpoint enforces human gate hard error', () => {
  const drama = getCartridgeById('skill-drama-package');
  let proj = buildTestProject();

  // Add a defective take (axis flipped to B side)
  proj.episodes[0].takes.push({
    id: 'take-bad-1',
    shotId: 'sh-1',
    takeNumber: 1,
    providerId: 'mock_cinema_gen_v1',
    mediaNote: '跨轴测试样片',
    axisObserved: 'B侧（跨轴反转）',
    eyelineObserved: '向画面左侧',
    paletteAligned: true,
    assetConsistent: true,
    reviewStatus: 'pending',
    createdAt: '2026-11-29T00:00:00Z',
  });

  const rev1 = evaluateAndRecordTakeReview(proj, drama, 'EP-01', 'take-bad-1');
  assert.equal(rev1.status, 'rejected');
  assert.ok(rev1.reasons.some((r) => r.includes('越轴')));
  assert.equal(rev1.escalateToHuman, false);

  // Simulate hitting 3rd rejection => escalateToHuman === true
  proj = rev1.updatedProject;
  proj.episodes[0].stageRevisions.dailies_review = 2;
  const rev3 = evaluateAndRecordTakeReview(proj, drama, 'EP-01', 'take-bad-1');
  assert.equal(rev3.escalateToHuman, true);

  // Hard error when writing `completed` on `gated` stage without humanApproved: true
  assert.throws(() => {
    writeCheckpoint(proj, {
      stageId: 'greenlight_gate',
      status: 'completed',
      completedUnits: ['all'],
      humanApproved: false,
    });
  }, /硬错误拦截/);

  // Allowed when humanApproved: true
  const okProj = writeCheckpoint(proj, {
    stageId: 'greenlight_gate',
    status: 'completed',
    completedUnits: ['all'],
    humanApproved: true,
  });
  assert.equal(okProj.checkpoints[0].stageId, 'greenlight_gate');
});

test('8. Clean Downstream Markdown Export (verbatim prompt + warnings + 未审片) & Legacy v1.0 JSON Migration', () => {
  const drama = getCartridgeById('skill-drama-package');
  const proj = buildTestProject();

  const md = exportProductionPackageMarkdown(proj, drama, 'mock_motion_flow_v2', 'EP-01');
  // Verbatim match with active prompt
  assert.ok(md.includes(proj.episodes[0].shots[0].promptVersions[0].masterPrompt));
  // Explicit unreviewed state when no take returned
  assert.ok(md.includes('未审片（无回流毛片）'));
  // Adapter warnings carried into deliverable
  assert.ok(md.includes('不支持 2.39:1'));
  // Zero internal planning jargon
  assert.equal(/\bPRD\b|卡带|红线段/.test(md), false);

  // Legacy v1.0 flat project JSON migration
  const legacyV1 = JSON.stringify({
    id: 'legacy-01',
    title: '旧版电影项目',
    synopsis: '旧版扁平数据结构测试',
    aspectRatio: '16:9',
    targetDurationSec: 90,
    bible: { coreTheme: '旧版主题', colorPalette: '冷暖影调' },
    assets: [{ id: 'a1', code: 'CHR-01', name: '旧角色', type: 'character', status: '已定版', summary: '测试', attributes: {} }],
    scenes: [{ id: 'SC-01', order: 1, title: '旧场次', locationAssetId: '', intExt: '内景', timeOfDay: '夜', weather: '雨', lightingNote: '台灯', dramaticGoal: '推进', spatialLayout: '桌前', scriptSegment: '台词', referencedAssetIds: [] }],
    shots: [{ id: 's1', code: 'S01-SH01', sceneId: 'SC-01', order: 1, title: '旧镜头', shotScale: 'MS', cameraPosition: '平视', cameraAngle: '平视', cameraMovement: '固定机位', composition: '居中', subjectPlacement: '居中', action: '起身', performance: '平静', emotion: '冷静', spatialRelation: '桌前', axisSide: 'A侧（标准轴线内）', eyelineDirection: '向画面右侧', lighting: '暖光', colorPalette: '暖色调', visualStyle: '电影', inPoint: '坐', outPoint: '起', durationSec: 5, editTransition: '硬切', continuityNotes: '无', linkedAssetIds: ['a1'], status: '规划中', promptVersions: [], activePromptVersion: 1 }],
  });

  const { project: migrated, migratedFromLegacy } = parseAndMigrateProjectJSON(legacyV1);
  assert.equal(migratedFromLegacy, true);
  assert.equal(migrated.schemaVersion, '1.1');
  assert.equal(migrated.episodes.length, 1);
  assert.equal(migrated.episodes[0].shots.length, 1);
  assert.ok(migrated.episodes[0].shots[0].promptVersions.length === 1);
});

test('9. Cartridge Pouch Rules (PRD 5.1): Official read-only, Clone to user, and Reference protection on delete', () => {
  const official = getCartridgeById('skill-drama-package');
  assert.equal(official.manifest.source, 'official');
  assert.equal(isCartridgeRedlineEditableInWorkshop(official), false);

  // Official cartridge deletion MUST be blocked
  const delOfficial = canDeleteUserCartridge([], official);
  assert.equal(delOfficial.allowed, false);
  assert.match(delOfficial.reason || '', /官方预置卡带/);

  // Clone official cartridge into editable user draft
  const clonedDraft = cloneCartridgeToUser(official, '悬疑电影自建版');
  assert.equal(clonedDraft.manifest.source, 'user');
  assert.equal(clonedDraft.manifest.published, false);
  assert.equal(isCartridgeRedlineEditableInWorkshop(clonedDraft), true);

  // Publish user cartridge
  const pubRes = publishUserCartridge(clonedDraft);
  assert.equal(pubRes.ok, true);
  const publishedUser = pubRes.publishedCartridge!;

  // Pin published user cartridge onto a project => deletion MUST be blocked by reference protection
  const proj = buildTestProject();
  const pinnedProj = insertOrSwapProjectCartridge(
    proj,
    publishedUser,
    '切换为项目专用自建悬疑卡带'
  );
  const delPinned = canDeleteUserCartridge([pinnedProj], publishedUser);
  assert.equal(delPinned.allowed, false);
  assert.equal(delPinned.referencingProjects.length, 1);
  assert.match(delPinned.reason || '', /引用保护/);

  // Once no project references that version, deletion is allowed
  const delUnused = canDeleteUserCartridge([proj], publishedUser);
  assert.equal(delUnused.allowed, true);
});

test('10. Version Pinning Immutability & Bare Machine Mode (PRD 5.1, 5.7, 6.1)', () => {
  // Bare machine project (cartridgeId: null) MUST be blocked at Greenlight Gate
  const bareProj: Project = {
    ...buildTestProject(),
    cartridgeId: null,
    cartridgeVersion: null,
    pinnedCartridgeSnapshot: undefined,
  };
  assert.equal(resolveProjectCartridge(bareProj), null);
  const bareGate = evaluateGreenlightGate(bareProj);
  assert.equal(bareGate.passed, false);
  assert.ok(bareGate.checks.some((item) => item.key === 'cartridge_pinned' && !item.passed));

  // Formal insert rejects unpublished draft cartridges & empty reasons
  const draft = createBlankCartridgeFromTemplate('未发布草稿');
  assert.throws(() => {
    insertOrSwapProjectCartridge(bareProj, draft, '测试插带');
  }, /草稿卡带不可插入正式项目/);

  const official = getCartridgeById('skill-drama-package');
  assert.throws(() => {
    insertOrSwapProjectCartridge(bareProj, official, '   ');
  }, /必须填写明确理由/);

  // Publish user v1.0.0, pin to project, then republish v1.0.1 with modified name & budget
  const userV1Draft = cloneCartridgeToUser(official, '版本钉死测试卡带');
  const pub1 = publishUserCartridge(userV1Draft);
  assert.equal(pub1.ok, true);
  const userV1 = pub1.publishedCartridge!;
  assert.equal(userV1.manifest.version, '1.0.0');

  const inserted = insertOrSwapProjectCartridge(
    bareProj,
    userV1,
    '筹备期正式插带定版'
  );
  assert.equal(inserted.cartridgeId, userV1.manifest.id);
  assert.equal(inserted.cartridgeVersion, '1.0.0');
  assert.equal(inserted.unfreezeRecords.length, 1);
  assert.equal(inserted.unfreezeRecords[0].targetType, 'cartridge_swap');
  assert.ok(inserted.episodes[0].shots.every((s) => Boolean(s.staleReason)));

  // Author edits and republishes cartridge => version auto-bumps to 1.0.1
  const editedV2Draft = {
    ...JSON.parse(JSON.stringify(userV1)),
    manifest: { ...userV1.manifest, name: '版本钉死测试卡带 v1.0.1 新版' },
    budget: { ...userV1.budget, calibratedMaxDurationSec: 240 },
  };
  const pub2 = publishUserCartridge(editedV2Draft, userV1.manifest.version);
  assert.equal(pub2.ok, true);
  const userV2 = pub2.publishedCartridge!;
  assert.equal(userV2.manifest.version, '1.0.1');

  // Even when Pouch now holds v1.0.1, the in-production project pinned to v1.0.0 MUST stay strictly on v1.0.0
  const resolved = resolveProjectCartridge(inserted, [userV2]);
  assert.ok(resolved);
  assert.equal(resolved!.manifest.version, '1.0.0');
  assert.equal(resolved!.manifest.name, '版本钉死测试卡带');
  assert.equal(resolved!.budget.calibratedMaxDurationSec, userV1.budget.calibratedMaxDurationSec);
});

test('11. Workshop Meta-Spec Validation, Automated Sandbox Trial & Publish Guard (PRD 5.4)', () => {
  const broken = createBlankCartridgeFromTemplate('破损测试卡带');
  broken.manifest.version = 'v1-bad'; // invalid semver
  broken.budget.durationDeviationWarnPct = 150;
  broken.budget.durationDeviationCriticalPct = 120; // broken monotonicity
  broken.experts[0].writableFields = ['shot.id', 'locked']; // protected structural fields

  const errs = validateCartridgeMetaSpec(broken);
  assert.ok(errs.some((e) => e.fieldPath === 'manifest.version'));
  assert.ok(errs.some((e) => e.piece === 'budget'));
  assert.ok(errs.some((e) => e.piece === 'experts' && e.message.includes('受保护结构字段')));

  // Sandbox trial fails and pins culpritPiece
  const badTrial = runCartridgeSandboxTrial(broken);
  assert.equal(badTrial.passed, false);
  assert.ok(badTrial.steps[0].culpritPiece);

  // Publishing invalid cartridge MUST fail
  const blockedPub = publishUserCartridge(broken);
  assert.equal(blockedPub.ok, false);

  // Valid blank template passes all 6 automated sandbox trial steps & publishes cleanly
  const valid = createBlankCartridgeFromTemplate('合规新建卡带');
  assert.equal(validateCartridgeMetaSpec(valid).length, 0);
  const goodTrial = runCartridgeSandboxTrial(valid);
  assert.equal(goodTrial.passed, true);
  assert.equal(goodTrial.steps.length, 6);
  assert.ok(goodTrial.steps.every((s) => s.passed));

  const okPub = publishUserCartridge(valid);
  assert.equal(okPub.ok, true);
  assert.equal(okPub.publishedCartridge?.manifest.published, true);
});

test('12. Author Redline Ownership vs Runtime Lock & Proposal-Only AI Cartridge Assistant (PRD 5.3 & 5.5)', () => {
  const userDraft = createBlankCartridgeFromTemplate('红线与AI制带测试');
  assert.equal(isCartridgeRedlineEditableInWorkshop(userDraft), true);

  // Author edits redline in Workshop & publishes
  const customRedline = '作者自定义红线：全片严禁出现任何现代发光屏幕，并禁止无动机跳轴。';
  userDraft.experts[0].redline = customRedline;
  const pubRes = publishUserCartridge(userDraft);
  assert.equal(pubRes.ok, true);
  const published = pubRes.publishedCartridge!;

  // At project runtime, even user-authored redline is strictly enforced against localStorage tampering
  const runtimeHydrated = hydrateExpertsWithRedlines(published, {
    [published.experts[0].id]: {
      redline: 'RUNTIME_TAMPER_ATTEMPT',
      method: '运行期合法方法段微调',
    },
  });
  assert.deepEqual(runtimeHydrated.redlineTamperDetected, [published.experts[0].id]);
  assert.equal(runtimeHydrated.experts[0].redline, customRedline);
  assert.equal(runtimeHydrated.experts[0].method, '运行期合法方法段微调');

  // AI 制带 Mode 1 (full_draft) asks clarifying questions first before drafting
  const qStep = generateLocalCartridgeProposal({
    mode: 'full_draft',
    cartridge: userDraft,
    userPrompt: '做一个面向建筑空间纪录片风格的卡带',
  });
  assert.ok(qStep.clarifyingQuestions && qStep.clarifyingQuestions.length >= 2);
  assert.equal(qStep.changes.length, 0);

  // Answering clarifying questions produces proposal items & tags budget as pending_calibration on apply
  const draftStep = generateLocalCartridgeProposal({
    mode: 'full_draft',
    cartridge: userDraft,
    userPrompt: '做一个面向建筑空间纪录片风格的卡带',
    clarifyingAnswers: {
      'q-spec': '16:9 · 150s',
      'q-anchor': '建筑结构视觉锚点',
      'q-redline': '严禁广角畸变拉弯建筑立柱',
    },
  });
  assert.ok(draftStep.changes.length >= 3);
  assert.equal(draftStep.budgetPendingCalibration, true);

  const applied = applyAICartridgeChanges(
    userDraft,
    draftStep.changes,
    draftStep.changes.map((c) => c.id)
  );
  assert.equal(applied.budget.calibrationStatus, 'pending_calibration');

  // Mount Point Gap Detection stops instead of hacking
  const gap = detectMountPointGap('我想要一个支持交互式分支多结局跳转的互动播放器卡带');
  assert.ok(gap);
  assert.match(gap!.missingMountPoint, /互动分支/);

  const gapProposal = generateLocalCartridgeProposal({
    mode: 'full_draft',
    cartridge: userDraft,
    userPrompt: '我想要一个支持交互式分支多结局跳转的互动播放器卡带',
  });
  assert.ok(gapProposal.mountPointGap);
  assert.equal(gapProposal.changes.length, 0);
});

test('13. Project-Level Complete Delivery Export (PRD 6.2) & Dailies Unreviewed/Axis-Flip Fixture (PRD 10.2)', () => {
  const drama = getCartridgeById('skill-drama-package');
  const proj = buildTestProject();

  // Add a 2nd episode to verify full project delivery exports locked prep + all episodes + cross-episode memory
  proj.episodes.push({
    ...JSON.parse(JSON.stringify(proj.episodes[0])),
    id: 'EP-02',
    order: 2,
    title: '第 2 集：续拍验证',
  });

  const fullMd = exportProjectCompletePackageMarkdown(proj, drama, 'mock_cinema_gen_v1');
  assert.ok(fullMd.includes('视觉宪法'));
  assert.ok(fullMd.includes('全片跨集连续性记忆总账（场记单汇总）'));
  assert.ok(fullMd.includes('EP-01'));
  assert.ok(fullMd.includes('EP-02'));
  assert.ok(fullMd.includes('未审片（无回流毛片）'));
  // Zero internal engineering jargon in downstream deliverables
  assert.equal(/\bPRD\b|Cartridge|Redline|卡带|红线段/.test(fullMd), false);
});

test('14. Cartridge Soul Inheritance, Aesthetic DNA & Multi-Shot CLIP Timeline Compilation', async () => {
  const { resolveCartridgeSoul } = await import('../packages/baseSouls');
  const drama = getCartridgeById('skill-drama-package');
  const shortDrama = getCartridgeById('skill-short-drama-package');
  const commercial = getCartridgeById('skill-commercial-package');

  const dramaSoul = resolveCartridgeSoul(drama);
  const shortSoul = resolveCartridgeSoul(shortDrama);
  const commSoul = resolveCartridgeSoul(commercial);

  // Shared base soul vs distinct workflow switches
  assert.equal(dramaSoul.workflowModules.enablePrepGate, true);
  assert.equal(shortSoul.workflowModules.enableMultiEpisode, true);
  assert.equal(commSoul.workflowModules.enableMemoryLedger, false);
  assert.equal(commSoul.workflowModules.enablePrepGate, false);
  assert.ok(commSoul.aestheticDna.mediumStyle.includes('商业工业级实拍'));
  assert.ok(!commSoul.aestheticDna.mediumStyle.includes('变形宽银幕'));

  // Commercial cartridge soul shapes compiled Master Prompt & Seedance adapter output
  const commProj = buildTestProject(commercial.manifest.id);
  commProj.pinnedCartridgeSnapshot = commercial;
  commProj.typeExtensions = { coreSellingPoint: '48小时航空铝降噪续航' };
  const ep = commProj.episodes[0];
  const sh = ep.shots[0];
  sh.dialogue = '雨声一秒归零';
  sh.audioNotes = '金属卡扣清脆声';
  sh.typeExtensions = { heroProductCue: '高光沿倒角匀速扫过' };

  const compiled = compileShotPrompt(commProj, ep, sh, commercial);
  assert.ok(compiled.masterPrompt.includes('高端商业品牌 TVC 实拍'));
  assert.ok(compiled.masterPrompt.includes('48小时航空铝降噪续航'));
  assert.ok(compiled.masterPrompt.includes('高光沿倒角匀速扫过'));
  assert.ok(compiled.masterPrompt.includes('雨声一秒归零'));

  const seedance = getProviderAdapter('seedance_2_5').adaptPrompt({
    project: commProj,
    shot: sh,
    promptVersion: {
      id: 'pv-test',
      version: 1,
      createdAt: new Date().toISOString(),
      author: 'test',
      note: '',
      sourceHash: compiled.sourceHash,
      isManualOverride: false,
      masterPrompt: compiled.masterPrompt,
      negativeConstraints: compiled.negativeConstraints,
      continuityConstraints: compiled.continuityConstraints,
    },
    cartridge: commercial,
  });
  assert.ok(seedance.adaptedPrompt.includes('商业工业级实拍'));
  assert.ok(seedance.adaptedPrompt.includes('雨声一秒归零'));
  assert.ok(!seedance.adaptedPrompt.includes('变形宽银幕·浅景深·细腻胶片颗粒'));

  // Multi-shot CLIP continuous timeline prompt
  const groups = computeClipDeliveryGroups(ep.shots, 12);
  const clipPrompt = compileClipGroupPrompt(commProj, ep, groups[0], commercial);
  assert.ok(clipPrompt.includes('【0s-'));
  assert.ok(clipPrompt.includes(groups[0].groupId));
  assert.ok(clipPrompt.includes('[GEO 场景地板锁]'));
  assert.ok(clipPrompt.includes('[NEGATIVE]'));
});

test('15. Stage Expert Guidance, Seedance Light Silence & New Cartridge QA Hygiene Checks', async () => {
  const { buildCartridgeStageExpertsBrief } = await import('./skillRuntime');
  const drama = getCartridgeById('skill-drama-package');

  // Stage-specific expert briefs include non-director specialists instead of only experts[0]
  const shotsBrief = buildCartridgeStageExpertsBrief(drama, 'shots');
  assert.ok(shotsBrief.includes('空间调度专家'));
  assert.ok(shotsBrief.includes('镜头语言专家'));
  assert.ok(shotsBrief.includes('电影摄影专家'));

  // Seedance adapter enforces Light Silence, non-speaker mouth rest, and hygiene warnings
  const proj = buildTestProject();
  const locAsset = proj.assets.find((a) => a.type === 'location');
  assert.ok(locAsset);
  locAsset.referenceAuthority = 'lighting_and_color_master';
  const ep = proj.episodes[0];
  const riskyShot: Shot = {
    ...ep.shots[0],
    id: 'sh-risky',
    code: 'S01-SH03',
    order: 3,
    shotScale: 'MS',
    action: '年轻男子在台灯照亮下抿嘴看向对方，眼神仿佛在说"真的吗"',
    performance: 'never look back, tearing coat',
    dialogue: '',
  };
  const adjacentRepeatShot: Shot = {
    ...ep.shots[1],
    id: 'sh-repeat',
    code: 'S01-SH04',
    order: 4,
    shotScale: 'MCU',
  };
  ep.shots.push(riskyShot, adjacentRepeatShot);

  const compiledRisky = compileShotPrompt(proj, ep, riskyShot, drama);
  const seedanceRisky = getProviderAdapter('seedance_2_5').adaptPrompt({
    project: proj,
    shot: riskyShot,
    promptVersion: {
      id: 'pv-risky',
      version: 1,
      createdAt: new Date().toISOString(),
      author: 'test',
      note: '',
      sourceHash: compiledRisky.sourceHash,
      isManualOverride: false,
      masterPrompt: compiledRisky.masterPrompt,
      negativeConstraints: compiledRisky.negativeConstraints,
      continuityConstraints: compiledRisky.continuityConstraints,
    },
    cartridge: drama,
  });
  assert.ok(seedanceRisky.adaptedPrompt.includes('静息口型锁定'));
  assert.ok(seedanceRisky.warnings.some((w) => w.includes('光沉默律')));
  assert.ok(seedanceRisky.warnings.some((w) => w.includes('抿嘴')));
  assert.ok(seedanceRisky.warnings.some((w) => w.includes('引号文本')));
  assert.ok(seedanceRisky.warnings.some((w) => w.includes('同形多义词')));

  // state_chain mode in compileClipGroupPrompt
  const groups = computeClipDeliveryGroups(ep.shots, 20);
  const stateChainClip = compileClipGroupPrompt(proj, ep, groups[0], drama, { mode: 'state_chain' });
  assert.ok(stateChainClip.includes('状态链精细版'));
  assert.ok(stateChainClip.includes('起始：'));

  // Governance QA catches adjacent_scale_repeat (MS -> MCU) & prompt_hygiene_risk
  const qaIssues = runGovernanceQA(proj, drama);
  assert.ok(qaIssues.some((i) => i.ruleId === 'drama-adjacent-scale-repeat'));
  assert.ok(qaIssues.some((i) => i.ruleId === 'drama-prompt-hygiene'));
});

test('16. Headless Three-View v2 (yoyo-lira-nohead), Wardrobe Parity, Compiler Fallback & Turnaround QA', () => {
  const drama = getCartridgeById('skill-drama-package')!;
  const proj = buildTestProject('skill-drama-package');
  proj.visualConstitution.visualGrammar = '冷灰青调胶片颗粒暗部层次';

  const charAsset = proj.assets.find((a) => a.type === 'character')!;
  const charPrompt = synthesizeAssetImagePrompt(proj, charAsset);
  assert.ok(charPrompt.includes('#8a8a8a'));
  assert.ok(charPrompt.includes('幽灵模特'));
  assert.ok(charPrompt.includes('中空闭合环形领口'));
  assert.ok(charPrompt.includes('从领口到裤装鞋履'));
  assert.ok(charPrompt.includes('头部端正'));
  assert.ok(!charPrompt.includes('兜帽'));
  assert.ok(!charPrompt.includes('不歪'));
  assert.ok(!charPrompt.includes('胶片颗粒'));

  // Empty summary/attributes should not leave a dangling colon
  const emptyCharPrompt = synthesizeAssetImagePrompt(proj, {
    name: '陈默',
    type: 'character',
    summary: '',
    attributes: {},
  });
  assert.ok(!emptyCharPrompt.endsWith('：'));

  const wrdAsset = {
    id: 'asset-wrd-1',
    code: 'WRD-01',
    name: `${charAsset.name}·雨衣换装`,
    type: 'wardrobe' as const,
    version: 1,
    status: '草稿' as const,
    referenceAuthority: '',
    humanConfirmed: false,
    tags: [],
    summary: '黑色防水长雨衣配胶靴',
    attributes: { 服装: '黑色防水长雨衣、深灰工装裤、黑色短胶靴' },
    attachments: [],
    updatedAt: new Date().toISOString(),
  };
  const wrdPrompt = synthesizeAssetImagePrompt(proj, wrdAsset);
  assert.ok(wrdPrompt.includes('幽灵模特'));
  assert.ok(wrdPrompt.includes(`人物换装造型「${wrdAsset.name}」`));
  assert.ok(!wrdPrompt.includes('胶片颗粒'));

  // Fallback in Seedance 2.5 adapter & CLIP group prompt even when referenceAuthority is not explicitly character_sheet_ignore_studio_bg
  proj.assets.push(wrdAsset);
  const ep = proj.episodes[0];
  const baseShot = ep.shots[0];
  baseShot.linkedAssetIds = [charAsset.id, wrdAsset.id];
  const compiled = compileShotPrompt(proj, ep, baseShot, drama);
  const seedance = getProviderAdapter('seedance_2_5').adaptPrompt({
    project: proj,
    shot: baseShot,
    promptVersion: {
      id: 'pv-turnaround',
      version: 1,
      createdAt: new Date().toISOString(),
      author: 'test',
      note: '',
      sourceHash: compiled.sourceHash,
      isManualOverride: false,
      masterPrompt: compiled.masterPrompt,
      negativeConstraints: compiled.negativeConstraints,
      continuityConstraints: compiled.continuityConstraints,
    },
    cartridge: drama,
  });
  assert.ok(seedance.adaptedPrompt.includes('左大特写+中无头正面+右背面三视图 character sheet'));
  assert.ok(seedance.adaptedPrompt.includes('图里的棚拍灰底与柔光一律忽略'));

  const groups = computeClipDeliveryGroups(ep.shots, 30);
  const clipPrompt = compileClipGroupPrompt(proj, ep, groups[0], drama);
  assert.ok(clipPrompt.includes('左大特写+中无头正面+右背面三视图'));
  assert.ok(clipPrompt.includes('图内棚拍灰底与柔光一律忽略'));

  // QA checks: duplicate character + wardrobe in same shot & no-character closeup linking turnaround sheet
  const cuNoCharShot = {
    ...baseShot,
    id: 'sh-cu-nochar',
    code: 'S01-SH99',
    shotScale: 'ECU' as const,
    performance: '纯物象特写，无人物入画',
    linkedAssetIds: [charAsset.id],
  };
  const emptyAsset = {
    id: 'asset-empty-1',
    code: 'PRP-99',
    name: '空白道具',
    type: 'prop' as const,
    version: 1,
    status: '草稿' as const,
    referenceAuthority: '',
    humanConfirmed: false,
    tags: [],
    summary: '',
    attributes: {},
    attachments: [],
    updatedAt: new Date().toISOString(),
  };
  proj.assets.push(emptyAsset);
  ep.shots.push(cuNoCharShot);
  const qaIssues = runGovernanceQA(proj, drama);
  assert.ok(qaIssues.some((i) => i.ruleId === 'machine-dup-turnaround'));
  assert.ok(qaIssues.some((i) => i.ruleId === 'machine-nochar-turnaround' && i.targetId === cuNoCharShot.id));
  assert.ok(qaIssues.some((i) => i.ruleId === 'machine-empty-asset-anchor' && i.targetId === emptyAsset.id));
});

test('17. Enhanced Artifact Validators & CHAI Stage Review Loop (Normalize + 3-Round Escalation)', async () => {
  const proj = buildTestProject('skill-drama-package');
  // Break sceneId reference & shotScale enum
  proj.episodes[0].shots[0].sceneId = 'NON_EXISTENT_SCENE';
  (proj.episodes[0].shots[0] as unknown as Record<string, unknown>).shotScale = 'ULTRA_WIDE';
  proj.episodes[0].shots[0].assetStates = { 'non-existent-asset': '破损' };

  const errs = validateStageArtifact(proj, 'director_storyboard', proj.episodes[0]);
  assert.ok(errs.some((e) => e.fieldPath.includes('.sceneId')));
  assert.ok(errs.some((e) => e.fieldPath.includes('.shotScale')));
  assert.ok(errs.some((e) => e.fieldPath.includes('.assetStates.')));

  // Normalize review findings: drops missing field, downgrades critical without proposedFix
  const normalized = normalizeStageReviewFindings([
    { severity: 'critical', field: '', message: '无字段位置' },
    { severity: 'critical', field: 'visualConstitution.colorScript', message: '未给出修法' },
    {
      severity: 'critical',
      field: 'visualConstitution.colorScript',
      message: '需补充主色',
      proposedFix: '补充冷灰蓝主色',
    },
  ]);
  assert.equal(normalized.droppedWithoutFieldCount, 1);
  assert.equal(normalized.downgradedCriticalCount, 1);
  assert.equal(normalized.findings.length, 2);
  assert.equal(normalized.findings[0].severity, 'investigation');
  assert.equal(normalized.findings[1].severity, 'critical');

  // CHAI loop escalates after MAX_STAGE_REVIEW_ROUNDS revisions
  const cleanProj = buildTestProject('skill-drama-package');
  cleanProj.stageReviewEnabled = true;
  let calls = 0;
  const loopRes = await runStageWithReviewLoop(
    cleanProj,
    'visual_constitution',
    async (p) => {
      calls += 1;
      return p;
    },
    {
      humanApproved: false,
      semanticReviewer: async () => [
        {
          severity: 'critical',
          field: 'visualConstitution.colorScript',
          message: '色板仍未达标',
          proposedFix: '明确主辅色温',
        },
      ],
    }
  );
  assert.equal(loopRes.escalated, true);
  assert.equal(loopRes.revisionsUsed, MAX_STAGE_REVIEW_ROUNDS);
  assert.equal(calls, MAX_STAGE_REVIEW_ROUNDS + 1);
  const cp = loopRes.project.checkpoints.find((c) => c.stageId === 'visual_constitution');
  assert.equal(cp?.status, 'needs_revision');
});

test('18. Absorbed QA Rules (Dialogue Monotony, Prop State, Motif Echo, StylePlaybook) & Intake Estimate', () => {
  const drama = getCartridgeById('skill-drama-package')!;
  const proj = buildTestProject('skill-drama-package');
  const ep = proj.episodes[0];
  const base = ep.shots[0];

  // Attach motifSystem and warm StylePlaybook
  proj.visualConstitution.motifSystem = {
    motifs: ['黑胶磁带', '雨幕窗框'],
    imageryDirection: '用转动与雨痕隐喻未说出口的秘密',
  };
  proj.stylePlaybook = BUILTIN_STYLE_PLAYBOOKS[1]; // 暖调叙事

  // Build 4 consecutive dialogue shots with identical shotScale & cameraAngle + prop state conflict
  ep.shots = [1, 2, 3, 4].map((idx) => {
    const s: Shot = {
      ...base,
      id: `sh-mono-${idx}`,
      code: `S01-SH0${idx}`,
      order: idx,
      shotScale: 'MS',
      cameraAngle: '平视',
      dialogue: `台词第 ${idx} 句`,
      colorPalette: '冷青霓虹荧光色调',
      action: idx === 1 ? '桌上摆着一只空杯尚未冲泡' : '角色沉默对视',
      continuityNotes: '连贯',
    };
    const compiled = compileShotPrompt(proj, ep, s, drama);
    return {
      ...s,
      promptVersions: [
        {
          id: `pv-mono-${idx}`,
          version: 1,
          createdAt: new Date().toISOString(),
          author: 'test',
          note: '',
          sourceHash: compiled.sourceHash,
          isManualOverride: false,
          masterPrompt: idx === 1 ? `${compiled.masterPrompt}\n【锁定视觉资产】咖啡杯（热气腾腾的拿铁与奶泡）` : compiled.masterPrompt,
          negativeConstraints: compiled.negativeConstraints,
          continuityConstraints: compiled.continuityConstraints,
        },
      ],
    };
  });

  const issues = runGovernanceQA(proj, drama);
  assert.ok(issues.some((i) => i.ruleId === 'machine-dialogue-monotony'));
  assert.ok(issues.some((i) => i.ruleId === 'machine-prop-state-conflict'));
  assert.ok(issues.some((i) => i.ruleId === 'machine-motif-ungrounded'));
  assert.ok(issues.some((i) => i.ruleId === 'machine-playbook-color-conflict'));

  // assetStates override updates compiled prompt & sourceHash
  const withState = { ...ep.shots[0], assetStates: { [proj.assets[0].id]: '袖口微湿且扣好' } };
  const recompiled = compileShotPrompt(proj, ep, withState, drama);
  assert.ok(recompiled.masterPrompt.includes('本镜状态：袖口微湿且扣好'));

  const conflict = detectStylePlaybookColorConflict('冷青霓虹色', BUILTIN_STYLE_PLAYBOOKS[1]);
  assert.equal(conflict.conflicted, true);

  const estimate = computeIntakeBudgetEstimate(120, drama);
  assert.ok(estimate.sceneRange.includes('-'));
  assert.ok(estimate.shotRange.includes('-'));
  assert.ok(estimate.llmCallRounds > 4);
});

test('19. MiniMax H3 separates Chinese mirror from adaptedPrompt, binds <Subject N>, and honors cached pure English', () => {
  const drama = getCartridgeById('skill-drama-package')!;
  const proj = buildTestProject('skill-drama-package');
  proj.assets[0].summary = '';
  const ep = proj.episodes[0];
  const sh = ep.shots[0];
  const pv = sh.promptVersions[0];

  const h3 = getProviderAdapter('minimax_h3');
  const firstPass = h3.adaptPrompt({ project: proj, shot: sh, promptVersion: pv, cartridge: drama });
  assert.ok(!firstPass.adaptedPrompt.includes('中文对照'));
  assert.ok(firstPass.adaptedPrompt.endsWith('non_diegetic_music: N/A'));
  assert.ok(!firstPass.adaptedPrompt.includes(', .'));
  assert.ok(Boolean(firstPass.chinesePrompt?.includes('中文对照版')));
  if (sh.linkedAssetIds.length >= 2) {
    assert.ok(firstPass.adaptedPrompt.includes('<Subject 1>'));
  }

  const cachedEnglish =
    'subject_definitions:\n<Subject 1> is a detective in a dark coat from <Picture 1>.\n\nsummary: [reference generation] A 5.00s live-action cinematic MS shot.\n\nretention_analysis:\n<Subject 1> (appears in [Shot 1]): fully_preserved - face and coat.\n\ndetailed_description: [Shot 1] Live-action cinematic shot. <Subject 1> says: <d>[Chinese] 再见了。</d> Everyone else listens with lips closed.\n\noverall_soundscape: Rain tapping on glass.\n\nnon_diegetic_music: N/A';
  assert.equal(hasUntranslatedH3Chinese(cachedEnglish), false);

  const pvWithEn = {
    ...pv,
    providerPromptsEn: {
      minimax_h3: { prompt: cachedEnglish, sourceHash: pv.sourceHash },
    },
  };
  const shWithDialogue = { ...sh, dialogue: '再见了。' };
  const secondPass = h3.adaptPrompt({ project: proj, shot: shWithDialogue, promptVersion: pvWithEn, cartridge: drama });
  // D1: Deterministically injects all linked subject_definitions (including <Subject 2> from <Picture 2>), [Shot 1], shot.dialogue, and music lock while preserving cached English narrative
  assert.ok(secondPass.adaptedPrompt.includes('subject_definitions:'));
  assert.ok(secondPass.adaptedPrompt.includes('<Subject 1>'));
  assert.ok(secondPass.adaptedPrompt.includes('<Subject 2>'));
  assert.ok(secondPass.adaptedPrompt.includes('Rain tapping on glass.'));
  assert.ok(secondPass.adaptedPrompt.includes('<d>[Chinese] 再见了。</d>'));
  assert.ok(secondPass.adaptedPrompt.includes('detailed_description:\n'));
  assert.ok(secondPass.adaptedPrompt.includes('\n[Shot 1] '));
  assert.ok(secondPass.adaptedPrompt.endsWith('non_diegetic_music: N/A'));
  assert.ok(!secondPass.warnings.some((w) => w.includes('正文仍含中文')));

  const stalePv = { ...pvWithEn, sourceHash: 'STALE_HASH' };
  const thirdPass = h3.adaptPrompt({ project: proj, shot: shWithDialogue, promptVersion: stalePv, cartridge: drama });
  assert.notEqual(thirdPass.adaptedPrompt, secondPass.adaptedPrompt);
});

test('20. Batch 1 Writers Room Taste Gate (W1-W5 & P1) enforces theme clarity, single imagery, uselessDetail, performanceBaseline, whiteSpace, and adaptation rationale', () => {
  const proj = buildTestProject('skill-drama-package');
  assert.equal(evaluateWritersRoomGate(proj).passed, true);
  assert.equal(evaluateGreenlightGate(proj).passed, true);

  // W1: missing literaryScript blocks
  const noScript: Project = { ...proj, story: { ...proj.story, literaryScript: '   ' } };
  assert.equal(evaluateWritersRoomGate(noScript).passed, false);
  assert.equal(evaluateGreenlightGate(noScript).passed, false);

  // W3②: empty imagerySystem blocks
  const noImagery: Project = { ...proj, story: { ...proj.story, imagerySystem: undefined } };
  assert.equal(evaluateWritersRoomGate(noImagery).passed, false);

  // W3④: empty whiteSpaceList blocks
  const noWhiteSpace: Project = { ...proj, story: { ...proj.story, whiteSpaceList: [] } };
  assert.equal(evaluateWritersRoomGate(noWhiteSpace).passed, false);

  // W3③ / W4 / P1: missing uselessDetail or performanceBaseline names the character
  const missingTasteChar: Project = {
    ...proj,
    characterProfiles: [
      {
        ...proj.characterProfiles[0],
        uselessDetail: '',
        performanceBaseline: { rhythm: '慢', voiceTexture: '', habitualAction: '点头', emotionExternalization: '' },
      },
    ],
  };
  const charEval = evaluateWritersRoomGate(missingTasteChar);
  assert.equal(charEval.passed, false);
  assert.ok(charEval.blockers.some((b) => b.includes('主角甲') && b.includes('无用细节')));
  assert.ok(charEval.blockers.some((b) => b.includes('主角甲') && b.includes('声线质地')));

  // W2: adaptation entry without themeRationale is rejected by both gate & stage validator
  const badAdapt: Project = {
    ...proj,
    story: {
      ...proj.story,
      adaptationLog: [
        {
          id: 'adp-1',
          changeType: 'add',
          target: '暴雨夜雨刷声',
          detail: '新增雨刷节奏',
          themeRationale: '   ',
        },
      ],
    },
  };
  const adaptEval = evaluateWritersRoomGate(badAdapt);
  assert.equal(adaptEval.passed, false);
  assert.ok(adaptEval.blockers.some((b) => b.includes('暴雨夜雨刷声')));
  const stageErrs = validateStageArtifact(badAdapt, 'visual_constitution');
  assert.ok(stageErrs.some((e) => e.fieldPath === 'writersRoom.adaptation_rationale'));

  // W5: official cartridges carry distinct writers' tastes and no longer use "严禁无中生有" in prep
  const drama = getCartridgeById('skill-drama-package')!;
  const shortDrama = getCartridgeById('skill-short-drama-package')!;
  const commercial = getCartridgeById('skill-commercial-package')!;
  assert.notEqual(drama.soul?.directorPrompts?.prep, shortDrama.soul?.directorPrompts?.prep);
  assert.notEqual(drama.soul?.directorPrompts?.prep, commercial.soul?.directorPrompts?.prep);
  assert.equal(drama.experts[0].redline.includes('严禁无中生有'), false);
});

test('21. Batch 1.5 (A1 & A2) Image Lock Gate blocks deviating images, demotes text specs after lock, and verifies visual provenance', () => {
  const drama = getCartridgeById('skill-drama-package')!;
  const proj = buildTestProject('skill-drama-package');

  // 1. Injecting a new/swapped deviating image invalidates hash & blocks lock gate + Greenlight Gate
  const swappedProj: Project = {
    ...proj,
    assets: proj.assets.map((a) =>
      a.id === 'ast-char-1'
        ? { ...a, referenceImageUrl: 'data:image/png;base64,DIFFERENT_IMAGE_PAYLOAD' }
        : a
    ),
  };
  assert.equal(evaluateAssetImageLockGate(swappedProj.assets[0]).passed, false);
  assert.equal(lockAssetWithGate(swappedProj, 'ast-char-1').ok, false);
  assert.equal(evaluateGreenlightGate(swappedProj).passed, false);

  // 2. Explicit color deviation between text spec and measured visual facts MUST block lock gate
  const deviatingAssetBase = {
    ...swappedProj.assets[0],
    status: '审核中' as const,
    humanConfirmed: false,
  };
  const mismatchAudit = buildManualAuditAndFacts({
    asset: deviatingAssetBase,
    checks: [
      { dimension: '脸型与五官', expectedSpec: '瘦削轮廓', observedInImage: '瘦削轮廓', matched: true },
      { dimension: '发型与发色', expectedSpec: '黑色短发', observedInImage: '黑色短发', matched: true },
      { dimension: '服装版型', expectedSpec: '直身大衣', observedInImage: '蓬松羽绒夹克', matched: false },
      { dimension: '服装颜色', expectedSpec: '深炭灰大衣', observedInImage: '亮红色夹克', matched: false },
    ],
    visualFacts: {
      factSource: 'vision_model',
      characterFacts: {
        faceAndFeatures: '瘦削轮廓',
        hairStyleAndColor: '黑色短发',
        bodyProportion: '成年男性标准体型',
        outfitCutAndColor: '亮红色蓬松夹克',
      },
    },
  });
  const mismatchedProj: Project = {
    ...swappedProj,
    assets: [
      { ...deviatingAssetBase, ...mismatchAudit },
      swappedProj.assets[1],
    ],
  };
  const lockBlocked = lockAssetWithGate(mismatchedProj, 'ast-char-1');
  assert.equal(lockBlocked.ok, false);
  assert.ok(lockBlocked.blockers.some((b) => b.includes('亮红色') || b.includes('图实对账未通过')));

  // 3. Reconciling text specs from measured visual facts passes A1 gate and locks with image_visual_facts authority
  const syncedAsset = syncAssetSpecsFromVisualFacts(mismatchedProj.assets[0]);
  const syncedProj: Project = {
    ...mismatchedProj,
    assets: [syncedAsset, mismatchedProj.assets[1]],
  };
  const lockOk = lockAssetWithGate(syncedProj, 'ast-char-1');
  assert.equal(lockOk.ok, true);
  const lockedChar = lockOk.updatedProject.assets[0];
  assert.equal(lockedChar.status, '已定版');
  assert.equal(lockedChar.factAuthorityMode, 'image_visual_facts');

  // 4. After locking, compiler reads visualFacts as primary source of truth even if text summary differs
  const staleIndexProj: Project = {
    ...proj,
    assets: proj.assets.map((a) =>
      a.id === 'ast-char-1'
        ? { ...a, attributes: { 服装: '过时文字索引衣服' } }
        : a
    ),
  };
  const compiled = compileShotPrompt(staleIndexProj, staleIndexProj.episodes[0], staleIndexProj.episodes[0].shots[0], drama);
  assert.ok(compiled.masterPrompt.includes('深炭灰直身大衣'));
  assert.equal(compiled.masterPrompt.includes('过时文字索引衣服'), false);

  // 5. A2 provenance verification rejects ungrounded appearance/color/material terms in shots
  const hallucinatedProj: Project = {
    ...proj,
    episodes: [
      {
        ...proj.episodes[0],
        shots: [
          {
            ...proj.episodes[0].shots[0],
            action: '主角甲身穿亮红色皮夹克站在台前',
          },
        ],
      },
    ],
  };
  const provViolations = verifyDownstreamVisualProvenance(hallucinatedProj);
  assert.ok(provViolations.some((v) => v.ungroundedTerm.includes('亮红色皮夹克')));
  const stageErrs = validateStageArtifact(hallucinatedProj, 'director_storyboard', hallucinatedProj.episodes[0]);
  assert.ok(stageErrs.some((e) => e.message.includes('亮红色皮夹克')));
  const qaIssues = runGovernanceQA(hallucinatedProj, drama);
  assert.ok(qaIssues.some((q) => q.ruleId === 'machine-visual-provenance-ungrounded'));
});

test('22. Batch 1.5 (A4, A5, A6) State Variant Table, Location Spatial One-Time Lock & Cartridge Granularity Criterion', () => {
  const drama = getCartridgeById('skill-drama-package')!;
  const commercial = getCartridgeById('skill-commercial-package')!;
  const proj = buildTestProject('skill-drama-package');

  // A4: Out-of-table state in shot.assetStates MUST fail validator & QA; registered state passes
  const badStateProj: Project = {
    ...proj,
    episodes: [
      {
        ...proj.episodes[0],
        shots: [
          {
            ...proj.episodes[0].shots[0],
            assetStates: { 'ast-char-1': '临场编造的战损血衣状态' },
          },
        ],
      },
    ],
  };
  const a4StageErrs = validateStageArtifact(badStateProj, 'director_storyboard', badStateProj.episodes[0]);
  assert.ok(a4StageErrs.some((e) => e.message.includes('状态变体表（A4）')));
  const a4Qa = runGovernanceQA(badStateProj, drama);
  assert.ok(a4Qa.some((q) => q.ruleId === 'machine-unregistered-asset-state'));

  const goodStateProj: Project = {
    ...proj,
    episodes: [
      {
        ...proj.episodes[0],
        shots: [
          {
            ...proj.episodes[0].shots[0],
            assetStates: { 'ast-char-1': '常态干燥' },
          },
        ],
      },
    ],
  };
  assert.equal(validateStageArtifact(goodStateProj, 'director_storyboard', goodStateProj.episodes[0]).length, 0);

  // A5: Unbound locationAssetId or left/right landmark flip triggers spatial inheritance failure
  const driftedSceneProj: Project = {
    ...proj,
    episodes: [
      {
        ...proj.episodes[0],
        scenes: [
          proj.episodes[0].scenes[0],
          {
            ...proj.episodes[0].scenes[0],
            id: 'SC-02',
            order: 2,
            spatialLayout: '雨窗在右侧，铁门在左侧', // flipped left/right!
          },
          {
            ...proj.episodes[0].scenes[0],
            id: 'SC-03',
            order: 3,
            locationAssetId: '', // unbound!
          },
        ],
      },
    ],
  };
  const spIssues = validateSceneSpatialInheritance(driftedSceneProj);
  assert.ok(spIssues.some((i) => i.kind === 'spatial_drift' && i.sceneId === 'SC-02'));
  assert.ok(spIssues.some((i) => i.kind === 'unbound' && i.sceneId === 'SC-03'));
  const a5Qa = runGovernanceQA(driftedSceneProj, drama);
  assert.ok(a5Qa.some((q) => q.ruleId === 'machine-scene-spatial-drift'));
  assert.ok(a5Qa.some((q) => q.ruleId === 'machine-scene-location-unbound'));

  // A6: Cartridge carries assetGranularity rule; workshop validates it; asset validator flags static sub-part assets
  assert.ok(drama.assetGranularity?.standaloneRule);
  assert.ok(commercial.assetGranularity?.maxStandaloneProps);
  const missingGranCart = { ...createBlankCartridgeFromTemplate('缺失粒度带'), assetGranularity: undefined };
  assert.ok(validateCartridgeMetaSpec(missingGranCart).some((e) => e.fieldPath.includes('assetGranularity')));

  const bloatedProj: Project = {
    ...proj,
    assets: [
      ...proj.assets,
      {
        id: 'ast-subpart-button',
        code: 'PRP-SUB',
        name: '大衣衣领纽扣',
        type: 'prop',
        version: 1,
        status: '草稿',
        referenceAuthority: '',
        humanConfirmed: false,
        tags: [],
        summary: '大衣上的普通黑色纽扣',
        attributes: { 材质: '树脂' },
        attachments: [],
        updatedAt: '2026-11-29T00:00:00Z',
      },
    ],
  };
  const granIssues = validateAssetGranularity(bloatedProj, drama);
  assert.ok(granIssues.some((g) => g.assetId === 'ast-subpart-button'));
  assert.ok(validateStageArtifact(bloatedProj, 'asset_production').some((e) => e.fieldPath.includes('granularityBasis')));
});

test('23. Batch 2 (S1 & S5) Literary Script Fidelity & Exposition Veto Enforcement', () => {
  const drama = getCartridgeById('skill-drama-package')!;
  const base = buildTestProject('skill-drama-package');

  // S1: resolveEpisodeLiterarySource reads strictly from story.literaryScript (never raw synopsis) & slices multi-episode scripts
  const multiEpProj: Project = {
    ...base,
    synopsis: '原始种子梗概（不应用于拆场）',
    story: {
      ...base.story,
      literaryScript:
        '## 第 1 集 广播室奇遇\n林深在控制室听见磁带异响。\n\n## 第 2 集 雨巷对峙\n林深在电话亭外遇见苏晚。',
    },
    episodes: [
      { ...base.episodes[0], id: 'EP-01', order: 1, inputScript: '忽略的旧输入' },
      { ...base.episodes[0], id: 'EP-02', order: 2, inputScript: '忽略的旧输入2' },
    ],
  };
  const ep1Slice = resolveEpisodeLiterarySource(multiEpProj, multiEpProj.episodes[0]);
  const ep2Slice = resolveEpisodeLiterarySource(multiEpProj, multiEpProj.episodes[1]);
  assert.ok(ep1Slice.includes('广播室奇遇'));
  assert.equal(ep1Slice.includes('电话亭'), false);
  assert.ok(ep2Slice.includes('雨巷对峙'));

  // S1: Out-of-script scene count, invented location ("走廊"), invented prop ("手枪"), and invented dialogue fail validator & QA
  const pollutedProj: Project = {
    ...base,
    story: {
      ...base.story,
      literaryScript: '## 第一场 控制室 内 夜\n主角甲在控制室听见异常声音，按下磁带回放键。',
    },
    episodes: [
      {
        ...base.episodes[0],
        scenes: [
          base.episodes[0].scenes[0],
          {
            ...base.episodes[0].scenes[0],
            id: 'SC-02',
            order: 2,
            title: '走廊追踪',
            scriptSegment: '主角甲走进走廊，拾起桌上的手枪。',
          },
        ],
        shots: [
          {
            ...base.episodes[0].shots[0],
            action: '主角甲从桌底拔出一把手枪',
            dialogue: '原来十年前的秘密全都在这盘带子里',
          },
        ],
      },
    ],
  };
  const s1Issues = verifyLiteraryScriptFidelity(pollutedProj, pollutedProj.episodes[0]);
  assert.ok(s1Issues.some((i) => i.kind === 'scene_structure_mismatch'));
  assert.ok(s1Issues.some((i) => i.kind === 'scene_out_of_script' && i.detail.includes('走廊')));
  assert.ok(s1Issues.some((i) => i.kind === 'prop_out_of_script' && i.detail.includes('手枪')));
  assert.ok(s1Issues.some((i) => i.kind === 'dialogue_out_of_script'));

  const s1StageErrs = validateStageArtifact(
    pollutedProj,
    'episode_intake_breakdown',
    pollutedProj.episodes[0]
  );
  assert.ok(s1StageErrs.some((e) => e.message.includes('走廊')));
  const s1Qa = runGovernanceQA(pollutedProj, drama);
  assert.ok(s1Qa.some((q) => q.ruleId === 'machine-s1-scene-structure-mismatch' && q.severity === 'critical'));
  assert.ok(s1Qa.some((q) => q.ruleId === 'machine-s1-out-of-script-element' && q.severity === 'critical'));

  // S5: Exposition Veto catches dialogue restating audiovisual evidence & supports confirmed strip fix
  const s5Proj: Project = {
    ...base,
    story: {
      ...base.story,
      literaryScript:
        '## 第一场 控制室 内 夜\n开盘磁带逆向转动，耳机放出五分钟后主角甲自己的求救声。',
    },
    episodes: [
      {
        ...base.episodes[0],
        scenes: [
          {
            ...base.episodes[0].scenes[0],
            scriptSegment:
              '开盘磁带逆向转动放出求救声。主角甲对着空气说：“磁带正在逆向转动，这是五分钟后我的求救声。”',
          },
        ],
        shots: [
          {
            ...base.episodes[0].shots[0],
            action: '主角甲盯着逆向转动的磁带和五分钟求救声波纹',
            audioNotes: '磁带逆向转动声与求救录音清晰回放',
            dialogue: '这盘磁带在逆向转动，里面是求救录音',
          },
        ],
      },
    ],
  };
  const s5Violations = detectExpositionVetoViolations(s5Proj, s5Proj.episodes[0]);
  assert.equal(s5Violations.length, 2);
  const s5Qa = runGovernanceQA(s5Proj, drama);
  const sceneS5Issue = s5Qa.find((q) => q.ruleId === 'machine-s5-exposition-veto' && q.targetType === 'scene');
  const shotS5Issue = s5Qa.find((q) => q.ruleId === 'machine-s5-exposition-veto' && q.targetType === 'shot');
  assert.ok(sceneS5Issue && sceneS5Issue.severity === 'critical');
  assert.ok(shotS5Issue && shotS5Issue.severity === 'critical');

  // Apply confirmed fixes strips both redundant exposition lines
  let fixed = applyConfirmedQAFix({ ...s5Proj, qaIssues: s5Qa }, drama, sceneS5Issue!.id);
  const shotIssue2 = fixed.qaIssues.find((q) => q.ruleId === 'machine-s5-exposition-veto' && q.targetType === 'shot');
  assert.ok(shotIssue2);
  fixed = applyConfirmedQAFix(fixed, drama, shotIssue2!.id);
  assert.equal(detectExpositionVetoViolations(fixed, fixed.episodes[0]).length, 0);
  assert.equal(fixed.episodes[0].shots[0].dialogue, undefined);
  assert.equal(fixed.episodes[0].scenes[0].scriptSegment.includes('磁带正在逆向转动'), false);
});

test('24. Batch 2 (S2, S3, S4) State Ledger, ±5% Total Duration & Twist Anchor Reconciliation, and Design White Space Quota', () => {
  const drama = getCartridgeById('skill-drama-package')!;
  const base = buildTestProject('skill-drama-package');

  // Add a prop asset with A1/A2 image lock + A4 stateVariants and a 3-scene 150s drama setup
  const tapePropBase = {
    id: 'ast-prop-tape',
    code: 'PRP-01',
    name: '00:20 磁带',
    type: 'prop' as const,
    version: 1,
    status: '已定版' as const,
    referenceAuthority: 'PRP-01-V1',
    humanConfirmed: true,
    tags: ['关键道具'],
    summary: '7英寸银灰铝合金磁带',
    attributes: { 材质: '拉丝铝合金' },
    granularityBasis: 'independent_state' as const,
    factAuthorityMode: 'image_visual_facts' as const,
    referenceImageUrl:
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    stateVariants: [
      { id: 'sv-idle', stateName: '静止待机', visualFacts: '盘片静止', sourceRef: 'PRP-01 / A4' },
      { id: 'sv-spin', stateName: '逆向转动', visualFacts: '盘片高速逆转', sourceRef: 'PRP-01 / A4' },
    ],
    attachments: [],
    updatedAt: '2026-12-01T00:00:00Z',
  };
  const tapePropAudit = buildManualAuditAndFacts({
    asset: tapePropBase,
    checks: [
      { dimension: '基底材质', expectedSpec: '拉丝铝合金', observedInImage: '拉丝铝合金', matched: true },
      { dimension: '尺寸与比例', expectedSpec: '7英寸', observedInImage: '7英寸', matched: true },
      { dimension: '磨损与表面特征', expectedSpec: '00:20字样', observedInImage: '00:20字样', matched: true },
    ],
    visualFacts: {
      factSource: 'manual_measured',
      propFacts: {
        actualSizeRatio: '7英寸圆盘',
        actualColorFinish: '银灰拉丝铝合金',
        wearAndDamageLocations: '边缘微划痕',
        surfaceText: '手写 00:20',
      },
    },
  });
  const tapeProp = { ...tapePropBase, ...tapePropAudit };

  const proj150: Project = {
    ...base,
    targetDurationSec: 150,
    assets: [...base.assets, tapeProp],
    story: {
      ...base.story,
      literaryScript:
        '## 第一场 控制室 内 夜\n主角甲在控制室守夜，发现 00:20 磁带。\n## 第二场 控制室中段 内 夜\n主角甲在控制室按下 00:20 磁带回放键。\n## 第三场 控制室尾声 内 夜\n主角甲在控制室面对时间闭环。',
    },
    episodes: [
      {
        ...base.episodes[0],
        castAssetIds: ['ast-char-1', 'ast-prop-tape'],
        scenes: [
          { ...base.episodes[0].scenes[0], id: 'SC-01', order: 1, title: '控制室开场', scriptSegment: '主角甲守夜，桌面放着 00:20 磁带。', referencedAssetIds: ['ast-loc-1', 'ast-char-1', 'ast-prop-tape'] },
          { ...base.episodes[0].scenes[0], id: 'SC-02', order: 2, title: '控制室中段反转', scriptSegment: '00:20 磁带逆向转动。', referencedAssetIds: ['ast-loc-1', 'ast-char-1', 'ast-prop-tape'] },
          { ...base.episodes[0].scenes[0], id: 'SC-03', order: 3, title: '控制室抉择', scriptSegment: '主角甲停在桌前。', referencedAssetIds: ['ast-loc-1', 'ast-char-1', 'ast-prop-tape'] },
        ],
        shots: [],
        typeExtensions: {},
      },
    ],
  };

  // S3 + S2: Lock structure plan and build structured state ledger
  const lockedEp = finalizeEpisodeStructureAndLedger(proj150, proj150.episodes[0], drama);
  assert.equal(lockedEp.structureLock?.locked, true);
  assert.equal(lockedEp.structureLock?.lockedTotalDurationSec, 150);
  const allocSum = lockedEp.structureLock!.sceneAllocations.reduce((s, a) => s + a.allocatedSec, 0);
  assert.equal(allocSum, 150);
  assert.equal(lockedEp.structureLock?.twistAnchorTimeSec, 90);
  assert.equal(lockedEp.structureLock?.twistAnchorLabel?.startsWith('01:30'), true);
  assert.ok(lockedEp.typeExtensions.twistAnchor.includes('01:30'));

  // S2: Verify all 4 categories in State Ledger and A4/A5 linkage
  const ledger = lockedEp.stateLedger ?? [];
  assert.ok(ledger.some((e) => e.category === 'location_binding' && e.locationAssetId === 'ast-loc-1'));
  assert.ok(ledger.some((e) => e.category === 'lighting_state'));
  assert.ok(ledger.some((e) => e.category === 'prop_state' && e.subjectId === 'ast-prop-tape'));
  assert.ok(ledger.some((e) => e.category === 'wardrobe_accessory' && e.subjectId === 'ast-char-1'));
  assert.ok(ledger.every((e) => Boolean(e.sourceRef.trim())));

  // Build shots spanning 3 scenes totaling 147s (-2%, within ±5%) with valid ledger refs & aligned twistAnchor
  const makeShot = (idx: number, sceneId: string, durationSec: number, state?: string): Shot => {
    const baseShot = base.episodes[0].shots[0];
    const linked = ['ast-loc-1', 'ast-char-1', 'ast-prop-tape'];
    return {
      ...baseShot,
      id: `sh-s3-${idx}`,
      code: `S0${idx}-SH01`,
      sceneId,
      order: idx,
      durationSec,
      action: '主角甲身穿深炭灰大衣站在控制室控制台前',
      linkedAssetIds: linked,
      ...(state ? { assetStates: { 'ast-prop-tape': state } } : {}),
      stateLedgerRefs: resolveDefaultShotLedgerRefs(lockedEp, sceneId, linked),
    };
  };

  // 45 + 55 + 47 = 147s (-2% vs 150s), SC-02 spans 45s..100s containing 90s (01:30)
  const compliantEpBase = {
    ...lockedEp,
    shots: [
      makeShot(1, 'SC-01', 45, '静止待机'),
      makeShot(2, 'SC-02', 55, '逆向转动'),
      makeShot(3, 'SC-03', 47),
    ],
  };
  const compliantEp = {
    ...compliantEpBase,
    shots: compliantEpBase.shots.map((sh) => {
      const compiled = compileShotPrompt(proj150, compliantEpBase, sh, drama);
      return {
        ...sh,
        promptVersions: [
          {
            id: `pv-${sh.id}`,
            version: 1,
            createdAt: '2026-12-01T00:00:00Z',
            author: '确定性编译器',
            note: 'S2/S3 测试编译',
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
  const compliantProj: Project = { ...proj150, episodes: [compliantEp] };
  assert.equal(validateStageArtifact(compliantProj, 'director_storyboard', compliantEp).length, 0);
  const compiledWithLedger = compileShotPrompt(compliantProj, compliantEp, compliantEp.shots[0], drama);
  assert.ok(compiledWithLedger.continuityConstraints.includes('状态线台账'));

  // S3 Rejection Case 1: 125s vs 150s (-16.7% -> exceeds ±5%!) MUST fail validator & QA
  const underDurationEp = {
    ...compliantEp,
    shots: [
      makeShot(1, 'SC-01', 40),
      makeShot(2, 'SC-02', 55),
      makeShot(3, 'SC-03', 30), // total = 125s (-16.7%)
    ],
  };
  const underProj: Project = { ...proj150, episodes: [underDurationEp] };
  const reconUnder = reconcileEpisodeStructureDuration(underProj, underDurationEp, drama);
  assert.equal(reconUnder.withinTolerance, false);
  assert.ok(
    validateStageArtifact(underProj, 'director_storyboard', underDurationEp).some((e) =>
      e.fieldPath.endsWith('.durationSec')
    )
  );
  assert.ok(
    runGovernanceQA(underProj, drama).some(
      (q) => q.ruleId === 'machine-s3-duration-reconciliation' && q.severity === 'critical'
    )
  );

  // S3 Rejection Case 2: Misplaced twistAnchor (00:15 vs locked 01:30) MUST fail validator & QA
  const badTwistEp = {
    ...compliantEp,
    typeExtensions: { twistAnchor: '00:15 磁带自行启动' },
  };
  const badTwistProj: Project = { ...proj150, episodes: [badTwistEp] };
  assert.ok(
    validateStageArtifact(badTwistProj, 'director_storyboard', badTwistEp).some((e) =>
      e.fieldPath.includes('twistAnchor')
    )
  );
  assert.ok(
    runGovernanceQA(badTwistProj, drama).some(
      (q) => q.ruleId === 'machine-s3-twist-anchor-mismatch' && q.severity === 'critical'
    )
  );

  // S2 Failure: Shot without stateLedgerRefs OR misaligned locationAssetId MUST fail QA
  const badShotEp = {
    ...compliantEp,
    shots: [
      { ...compliantEp.shots[0], stateLedgerRefs: [] },
      compliantEp.shots[1],
      compliantEp.shots[2],
    ],
    scenes: [
      { ...compliantEp.scenes[0], locationAssetId: '' }, // unbound!
      compliantEp.scenes[1],
      compliantEp.scenes[2],
    ],
  };
  const badS2Qa = runGovernanceQA({ ...proj150, episodes: [badShotEp] }, drama);
  assert.ok(badS2Qa.some((q) => q.ruleId === 'machine-s2-shot-missing-ledger-ref' && q.severity === 'critical'));
  assert.ok(badS2Qa.some((q) => q.ruleId === 'machine-scene-location-unbound' && q.severity === 'critical'));

  // S4: Unclosed prop state line warns before white-space registration, and is EXEMPTED from QA defects after registering "设计留白"
  const unclosedLedgerEp = {
    ...compliantEp,
    stateLedger: (compliantEp.stateLedger ?? []).map((e) =>
      e.subjectId === 'ast-prop-tape'
        ? { ...e, currentState: '逆向转动', resolvedInSceneId: undefined }
        : e
    ),
  };
  const qaBeforeWhiteSpace = runGovernanceQA({ ...proj150, episodes: [unclosedLedgerEp] }, drama);
  assert.ok(qaBeforeWhiteSpace.some((q) => q.ruleId === 'machine-s2-unclosed-state-line'));

  const whiteSpaceLedger = markStateLineAsDesignWhiteSpace(
    unclosedLedgerEp.stateLedger,
    'SL-PRP-ast-prop-tape',
    'S4 设计留白：00:20 磁带起源与去向刻意不回收，延续全片宿命余韵'
  );
  const whiteSpaceEpRaw = { ...unclosedLedgerEp, stateLedger: whiteSpaceLedger };
  const whiteSpaceEp = {
    ...whiteSpaceEpRaw,
    shots: whiteSpaceEpRaw.shots.map((sh) => {
      const compiled = compileShotPrompt(proj150, whiteSpaceEpRaw, sh, drama);
      return {
        ...sh,
        promptVersions: [
          {
            id: `pv-ws-${sh.id}`,
            version: 1,
            createdAt: '2026-12-01T00:00:00Z',
            author: '确定性编译器',
            note: 'S4 留白状态同步重编译',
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
  const whiteSpaceProj: Project = { ...proj150, episodes: [whiteSpaceEp] };
  const qaAfterWhiteSpace = runGovernanceQA(whiteSpaceProj, drama);
  assert.equal(qaAfterWhiteSpace.some((q) => q.ruleId === 'machine-s2-unclosed-state-line'), false);
  assert.equal(qaAfterWhiteSpace.filter((q) => q.severity === 'critical').length, 0);
  const quota = summarizeDesignWhiteSpaceQuota(whiteSpaceProj);
  assert.equal(quota.totalWhiteSpaceCount, 1);
  assert.equal(quota.allReasonsProvided, true);
});

test('25. Batch 3 Craft & Performance Layer Gates (P2/P3 & D1-D4): pure-adj ban, three-piece expansion, H3 injection, global locks, cliché blacklist & lens grammar', () => {
  const drama = getCartridgeById('skill-drama-package')!;
  const proj = buildTestProject('skill-drama-package');
  const ep = proj.episodes[0];
  const sh1 = ep.shots[0];

  // Compile deterministic English H3 prompts from pure-English LLM narrative segments
  ep.shots = ep.shots.map((sh, idx) => {
    const compiled = compileShotPrompt(proj, ep, sh, drama);
    const rawLlmDraft = [
      `subject_definitions:`,
      `<Subject 1> is the dimly lit late-night broadcast studio with amber console meters from <Picture 1>.`,
      ``,
      `summary: [reference generation] A ${sh.durationSec.toFixed(2)}s live-action 47 deg FOV shot inside the radio booth.`,
      ``,
      `detailed_description: [Shot 1] Live-action physical photography inside <Subject 1>. <Subject 2> taps the wooden console edge with right index finger, lowers shoulders, holds gaze toward the rain-streaked window on frame left for two seconds, then inhales lightly and lowers eyelashes toward the VU meter under 2800K warm desk lamp and 5600K cool rain light.`,
      ``,
      `overall_soundscape: Steady rain pattering against glass window and subtle analog console hum.`,
      ``,
      `non_diegetic_music: drifting low cello`,
    ].join('\n');
    const h3En = compileMinimaxH3Prompt({
      project: proj,
      episode: ep,
      shot: sh,
      cartridge: drama,
      rawLlmH3Prompt: rawLlmDraft,
      shotOrderOverride: idx + 1,
    });
    return {
      ...sh,
      promptVersions: [
        {
          id: `pv-${sh.id}`,
          version: 1,
          createdAt: '2026-12-01T00:00:00Z',
          author: '确定性编译器',
          note: 'Batch 3 确定性编译',
          sourceHash: compiled.sourceHash,
          isManualOverride: false,
          masterPrompt: compiled.masterPrompt,
          negativeConstraints: compiled.negativeConstraints,
          continuityConstraints: compiled.continuityConstraints,
          providerPromptsEn: {
            minimax_h3: { prompt: h3En, sourceHash: compiled.sourceHash },
          },
        },
      ],
    };
  });

  // Compliant baseline passes both director_storyboard and prompt_compile_adapt craft gates
  assert.equal(validateStageArtifact(proj, 'director_storyboard', ep).length, 0);
  assert.equal(validateStageArtifact(proj, 'prompt_compile_adapt', ep).length, 0);

  // D1: Standalone H3 prompt always opens with style sentence before [Shot 1], fills missing <Subject 2>, and locks music to N/A
  const sh2H3 = ep.shots[1].promptVersions[0].providerPromptsEn!.minimax_h3.prompt;
  assert.ok(sh2H3.includes('detailed_description:\n'));
  assert.ok(sh2H3.includes('\n[Shot 1] '));
  assert.ok(sh2H3.includes('<Subject 2>'));
  assert.ok(sh2H3.endsWith('non_diegetic_music: N/A'));
  assert.equal(
    validateH3PromptCompliance(proj, ep, ep.shots[1], sh2H3, drama).filter((i) => i.severity !== 'warning').length,
    0
  );
  const brokenH3 = sh2H3.replaceAll('[Shot 1]', '[Shot 2]');
  assert.ok(
    validateH3PromptCompliance(proj, ep, ep.shots[1], brokenH3, drama).some((i) =>
      i.kind === 'shot_number_mismatch' && i.message.includes('[Shot 1]')
    )
  );

  // P2/P3: Pure adjective ("悲伤") & abstract emotion leak are intercepted
  const pureAdjShot: Shot = {
    ...sh1,
    performanceBeat: {
      actionChain: '显得十分悲伤',
      eyeTask: '',
      breath: '',
    },
    performance: '悲伤克制',
  };
  const perfViolations = validateShotPerformanceCraft(proj, pureAdjShot);
  assert.ok(perfViolations.some((v) => v.code === 'p2_pure_adjective'));
  assert.ok(perfViolations.some((v) => v.code === 'p3_missing_three_piece'));
  assert.ok(perfViolations.some((v) => v.code === 'p3_abstract_emotion_leak'));

  // D2: Unauthorized BGM & color temp drift (4300K outside 2800K/5600K) MUST fail
  const driftedLockShot: Shot = {
    ...sh1,
    lighting: '4300K 顶光冷照明',
    audioNotes: '低鸣BGM大提琴缓缓起势',
  };
  const lockViolations = validateGlobalCraftLocks(proj, ep, driftedLockShot, drama);
  assert.ok(lockViolations.some((v) => v.kind === 'music_drift'));
  assert.ok(lockViolations.some((v) => v.kind === 'colortemp_drift'));

  // D3: Cliché imagery blacklist catches 心跳重合 / 泪珠特写
  const blacklist = drama.clicheImageryBlacklist ?? [];
  assert.ok(blacklist.length >= 4);
  const clicheShot: Shot = {
    ...sh1,
    action: '母带转动的声音渐响，与林深胸口的心跳重合在一起',
  };
  const hits = detectClicheImageryHits(proj, clicheShot, drama);
  assert.ok(hits.some((h) => h.entry.term.includes('心跳同频')));

  // D4: Invalid FOV (40°), buzzwords ("电影感"), compound movement, and consecutive MS -> MS MUST fail
  const badLensShot1: Shot = { ...sh1, id: 'sh-l1', code: 'S01-SH03', order: 3, shotScale: 'MS', fovDeg: 47 };
  const badLensShot2: Shot = {
    ...sh1,
    id: 'sh-l2',
    code: 'S01-SH04',
    order: 4,
    shotScale: 'MS',
    fovDeg: 40 as unknown as Shot['fovDeg'],
    visualStyle: 'ARRI Alexa 电影感大光圈',
    cameraMovement: '缓慢推轨',
    action: '镜头边推边摇跟随主角移动',
  };
  const lensViolations = validateLensGrammar(badLensShot2, badLensShot1, drama);
  assert.ok(lensViolations.some((v) => v.kind === 'invalid_fov'));
  assert.ok(lensViolations.some((v) => v.kind === 'vague_equipment'));
  assert.ok(lensViolations.some((v) => v.kind === 'compound_movement'));
  assert.ok(lensViolations.some((v) => v.kind === 'adjacent_same_scale'));
});

test('26. H3 deterministic dialogue injection: raw H3 without dialogue + shot.dialogue -> verbatim injection & dialogue_missing guard', () => {
  const drama = getCartridgeById('skill-drama-package')!;
  const proj = buildTestProject('skill-drama-package');
  const ep = proj.episodes[0];
  const ref2vaAssets = proj.assets.slice(0, 2).map((a) => a.id);
  const dialogueLine = '这卷磁带不能播出去。';

  const ref2vaShot: Shot = {
    ...ep.shots[0],
    id: 'sh-dlg-ref2va',
    code: 'S01-SH01',
    order: 1,
    linkedAssetIds: ref2vaAssets,
    dialogue: dialogueLine,
  };
  const i2vaShot: Shot = {
    ...ep.shots[0],
    id: 'sh-dlg-i2va',
    code: 'S01-SH02',
    order: 2,
    linkedAssetIds: [ref2vaAssets[0]],
    dialogue: dialogueLine,
  };
  ep.shots = [ref2vaShot, i2vaShot];

  const rawRef2vaNoDialogue = [
    'subject_definitions:',
    '<Subject 1> is the dimly lit diner interior from <Picture 1>.',
    '<Subject 2> is the tired night-shift owner from <Picture 2>.',
    '',
    'summary: [reference generation] A 5.00s live-action 47 deg FOV shot.',
    '',
    'detailed_description: [Shot 1] Live-action physical photography inside <Subject 1>. <Subject 2> taps the counter edge and lowers eyelashes toward the tape deck.',
    '',
    'overall_soundscape: Rain on glass and low refrigerator hum.',
    '',
    'non_diegetic_music: N/A',
  ].join('\n');

  const rawI2vaNoDialogue = [
    'integrated_multimodal_description: [Shot 2] Starting from <Picture 1>, camera holds steady on the counter while fingers pause over the eject button.',
    '',
    'overall_soundscape: Steady rain and quiet room tone.',
    '',
    'non_diegetic_music: N/A',
  ].join('\n');

  const compiledRef2va = compileMinimaxH3Prompt({
    project: proj,
    episode: ep,
    shot: ref2vaShot,
    cartridge: drama,
    rawLlmH3Prompt: rawRef2vaNoDialogue,
    shotOrderOverride: 1,
  });
  const compiledI2va = compileMinimaxH3Prompt({
    project: proj,
    episode: ep,
    shot: i2vaShot,
    cartridge: drama,
    rawLlmH3Prompt: rawI2vaNoDialogue,
    shotOrderOverride: 2,
  });

  const expectedTag = `Spoken dialogue: <d>[Chinese] ${dialogueLine}</d>.`;
  assert.ok(compiledRef2va.includes(expectedTag));
  assert.ok(compiledI2va.includes(expectedTag));
  assert.equal(
    validateH3PromptCompliance(proj, ep, ref2vaShot, compiledRef2va, drama).filter(
      (i) => i.severity !== 'warning' && i.kind !== 'speaker_id_missing'
    ).length,
    0
  );
  assert.equal(
    validateH3PromptCompliance(proj, ep, i2vaShot, compiledI2va, drama).filter(
      (i) => i.severity !== 'warning' && i.kind !== 'speaker_id_missing'
    ).length,
    0
  );

  const missingDlgRef2va = compiledRef2va.replace(expectedTag, '');
  const missingIssues = validateH3PromptCompliance(proj, ep, ref2vaShot, missingDlgRef2va, drama);
  assert.ok(missingIssues.some((i) => i.kind === 'dialogue_missing'));
});

test('27. H3 deterministic dialogue injection: raw H3 with inline dialogue + shot.dialogue -> single copy from shot.dialogue', () => {
  const drama = getCartridgeById('skill-drama-package')!;
  const proj = buildTestProject('skill-drama-package');
  const ep = proj.episodes[0];
  const ref2vaAssets = proj.assets.slice(0, 2).map((a) => a.id);
  const authoritativeDialogue = '别关灯，再等五分钟。';

  const ref2vaShot: Shot = {
    ...ep.shots[0],
    id: 'sh-dlg-dedup-ref2va',
    code: 'S01-SH01',
    order: 1,
    linkedAssetIds: ref2vaAssets,
    dialogue: authoritativeDialogue,
  };
  const i2vaShot: Shot = {
    ...ep.shots[0],
    id: 'sh-dlg-dedup-i2va',
    code: 'S01-SH02',
    order: 2,
    linkedAssetIds: [ref2vaAssets[0]],
    dialogue: authoritativeDialogue,
  };
  ep.shots = [ref2vaShot, i2vaShot];

  const rawRef2vaWithLlmDialogue = [
    'subject_definitions:',
    '<Subject 1> is the dimly lit diner interior from <Picture 1>.',
    '<Subject 2> is the tired night-shift owner from <Picture 2>.',
    '',
    'summary: [reference generation] A 5.00s live-action 47 deg FOV shot.',
    '',
    'detailed_description: [Shot 1] Inside <Subject 1>, <Subject 2> (S1) wipes the counter and whispers <d>[Chinese] 模型擅自改写的台词</d>. Spoken dialogue: <d>[Chinese] 别关灯，再等十分钟。</d>.',
    '',
    'overall_soundscape: Rain on glass and low refrigerator hum.',
    '',
    'non_diegetic_music: N/A',
  ].join('\n');

  const rawI2vaWithLlmDialogue = [
    'integrated_multimodal_description: [Shot 2] Starting from <Picture 1>, the owner (S1) rests hands on the counter. Spoken dialogue: <d>[Chinese] 错误版本台词</d>.',
    '',
    'overall_soundscape: Steady rain and quiet room tone.',
    '',
    'non_diegetic_music: N/A',
  ].join('\n');

  for (const [shot, raw, order] of [
    [ref2vaShot, rawRef2vaWithLlmDialogue, 1],
    [i2vaShot, rawI2vaWithLlmDialogue, 2],
  ] as const) {
    const compiled = compileMinimaxH3Prompt({
      project: proj,
      episode: ep,
      shot,
      cartridge: drama,
      rawLlmH3Prompt: raw,
      shotOrderOverride: order,
    });
    const dMatches = compiled.match(/<d>[\s\S]*?<\/d>/g) ?? [];
    assert.equal(dMatches.length, 1);
    assert.equal(dMatches[0], `<d>[Chinese] ${authoritativeDialogue}</d>`);
    assert.equal(compiled.includes('模型擅自改写的台词'), false);
    assert.equal(compiled.includes('再等十分钟'), false);
    assert.equal(compiled.includes('错误版本台词'), false);
    assert.equal(
      validateH3PromptCompliance(proj, ep, shot, compiled, drama).filter((i) => i.severity !== 'warning').length,
      0
    );
  }
});

test('28. H3 dialogue placement: anchor position kept for long shots; tail fallback on long shots raises dialogue_position_fallback', () => {
  const drama = getCartridgeById('skill-drama-package')!;
  const proj = buildTestProject('skill-drama-package');
  const ep = proj.episodes[0];
  const ref2vaAssets = proj.assets.slice(0, 2).map((a) => a.id);
  const authoritativeDialogue = '这碗是我留的。';

  const longShot: Shot = {
    ...ep.shots[0],
    id: 'sh-dlg-anchor-long',
    code: 'S01-SH01',
    order: 1,
    durationSec: 18,
    linkedAssetIds: ref2vaAssets,
    dialogue: authoritativeDialogue,
  };
  ep.shots = [longShot];

  const rawAnchored = [
    'subject_definitions:',
    '<Subject 1> is the dimly lit diner interior from <Picture 1>.',
    '<Subject 2> is the tired night-shift owner from <Picture 2>.',
    '',
    'summary: [reference generation] A 18.00s live-action 47 deg FOV shot.',
    '',
    'detailed_description: [Shot 1] <Subject 2> lifts the bowl, pauses, and says <d>[Chinese] 模型写的错词</d>. He then sets the bowl down slowly and turns toward the window as the rain keeps falling.',
    '',
    'overall_soundscape: Rain on glass and low refrigerator hum.',
    '',
    'non_diegetic_music: N/A',
  ].join('\n');

  const compiledAnchored = compileMinimaxH3Prompt({
    project: proj,
    episode: ep,
    shot: longShot,
    cartridge: drama,
    rawLlmH3Prompt: rawAnchored,
    shotOrderOverride: 1,
  });
  const dlgIdx = compiledAnchored.indexOf(`<d>[Chinese] ${authoritativeDialogue}</d>`);
  assert.ok(dlgIdx > 0);
  assert.ok(compiledAnchored.indexOf('sets the bowl down') > dlgIdx);
  assert.equal(compiledAnchored.includes('模型写的错词'), false);
  assert.equal(
    validateH3PromptCompliance(proj, ep, longShot, compiledAnchored, drama).filter(
      (i) => i.kind === 'dialogue_position_fallback'
    ).length,
    0
  );

  const rawNoAnchor = rawAnchored.replace(/<d>[\s\S]*?<\/d>/, 'his line');
  const compiledFallback = compileMinimaxH3Prompt({
    project: proj,
    episode: ep,
    shot: longShot,
    cartridge: drama,
    rawLlmH3Prompt: rawNoAnchor,
    shotOrderOverride: 1,
  });
  assert.ok(compiledFallback.includes(`<d>[Chinese] ${authoritativeDialogue}</d>`));
  assert.ok(
    validateH3PromptCompliance(proj, ep, longShot, compiledFallback, drama).some(
      (i) => i.kind === 'dialogue_position_fallback'
    )
  );
});

test('29. H3 dialogue turns: per-turn anchors replaced in order, speaker labels stripped from <d>', () => {
  const drama = getCartridgeById('skill-drama-package')!;
  const proj = buildTestProject('skill-drama-package');
  const ep = proj.episodes[0];
  const ref2vaAssets = proj.assets.slice(0, 2).map((a) => a.id);
  const shot: Shot = {
    ...ep.shots[0],
    id: 'sh-dlg-turns',
    code: 'S01-SH01',
    order: 1,
    durationSec: 13,
    linkedAssetIds: ref2vaAssets,
    dialogue: '苏晴：你留的？\n顾言：想多了。煮多了。\n苏晴：培训过撒谎吗？',
  };
  ep.shots = [shot];
  const raw = [
    'subject_definitions:',
    '<Subject 1> is the dimly lit diner interior from <Picture 1>.',
    '<Subject 2> is the tired night-shift owner from <Picture 2>.',
    '',
    'summary: [reference generation] A 13.00s live-action 47 deg FOV shot.',
    '',
    'detailed_description: [Shot 1] <Subject 2> (S1) lifts her gaze and asks: <d>[Chinese] 模型乱写的问句</d>. <Subject 1> slides the bowl across the counter in silence. The owner (S2) replies without looking up: <d>[Chinese] 模型乱写的答句</d>.',
    '',
    'overall_soundscape: Rain on glass and low refrigerator hum.',
    '',
    'non_diegetic_music: N/A',
  ].join('\n');
  const compiled = compileMinimaxH3Prompt({
    project: proj,
    episode: ep,
    shot,
    cartridge: drama,
    rawLlmH3Prompt: raw,
    shotOrderOverride: 1,
  });
  const dBlocks = compiled.match(/<d>[\s\S]*?<\/d>/g) ?? [];
  assert.equal(dBlocks.length, 3);
  assert.equal(dBlocks[0], '<d>[Chinese] 你留的？</d>');
  assert.equal(dBlocks[1], '<d>[Chinese] 想多了。煮多了。</d>');
  assert.equal(dBlocks[2], '<d>[Chinese] 培训过撒谎吗？</d>');
  assert.ok(compiled.indexOf(dBlocks[0]) < compiled.indexOf('slides the bowl'));
  assert.ok(compiled.indexOf(dBlocks[1]) > compiled.indexOf('slides the bowl'));
  assert.equal(compiled.includes('模型乱写'), false);
  const issues = validateH3PromptCompliance(proj, ep, shot, compiled, drama);
  assert.equal(issues.filter((i) => i.kind === 'dialogue_speaker_label_leak').length, 0);
  assert.equal(issues.filter((i) => i.kind === 'dialogue_missing').length, 0);
});

test('30. Speaker map: stable IDs by first vocal event; label leak inside <d> is intercepted', () => {
  const script = ['老周：带子每十年自己放一遍。', '林晚：你说什么？', '录音中的林晚：……明日新闻……'].join('\n');
  const map = buildSpeakerMapFromScript(script, ['林晚', '老周']);
  assert.deepEqual(map, [
    { speaker: '老周', speakerId: 'S1' },
    { speaker: '林晚', speakerId: 'S2' },
    { speaker: '录音中的林晚', speakerId: 'S3' },
  ]);

  const drama = getCartridgeById('skill-drama-package')!;
  const proj = buildTestProject('skill-drama-package');
  const ep = proj.episodes[0];
  const shot: Shot = { ...ep.shots[0], dialogue: '林晚：这句不能播。' };
  const leaky = [
    'detailed_description: [Shot 1] She stares at the tape deck. Spoken dialogue: <d>[Chinese] 林晚：这句不能播。</d>.',
    '',
    'overall_soundscape: Quiet room tone.',
  ].join('\n');
  const issues = validateH3PromptCompliance(proj, ep, shot, leaky, drama);
  assert.ok(issues.some((i) => i.kind === 'dialogue_speaker_label_leak'));
});

test('31. H3 Ref2VA spec compliance: [Shot 1] + style lead, body <Subject N> refs, 4-15s duration, 350-500w warning, clean subject_definitions & natural prose', () => {
  const drama = getCartridgeById('skill-drama-package')!;
  const proj = buildTestProject('skill-drama-package');
  const ep = proj.episodes[0];
  const locAsset = proj.assets.find((a) => a.type === 'location') ?? proj.assets[0];
  const propAsset = proj.assets.find((a) => a.type === 'prop') ?? proj.assets[1];

  // Shot 4 in episode, non-character prop+location shot, 2.00s (too short for H3)
  const shortPropShot: Shot = {
    ...ep.shots[1],
    id: 'sh-ref2va-spec',
    code: 'S01-SH04',
    order: 4,
    title: '铜盘特写空镜',
    durationSec: 2,
    dialogue: '',
    action: 'Camera pans steadily across the brass reel resting on the wooden shelf.',
    performance: '',
    performanceBeat: undefined,
    linkedAssetIds: [propAsset.id, locAsset.id],
  };

  // Fallback compile (no LLM draft): must emit [Shot 1], style sentence before [Shot 1],
  // clean subject_definitions without (CODE) or "natural lighting reference only",
  // reference every <Subject N> in detailed_description, and omit Eyeline/lips-at-rest for non-character shots.
  const fallbackCompiled = compileMinimaxH3Prompt({
    project: proj,
    episode: ep,
    shot: shortPropShot,
    cartridge: drama,
    shotOrderOverride: 4,
  });
  assert.ok(fallbackCompiled.includes('detailed_description:\n'));
  assert.ok(fallbackCompiled.includes('\n[Shot 1] '));
  assert.ok(!fallbackCompiled.includes('[Shot 4]'));
  assert.ok(fallbackCompiled.includes('(appears in [Shot 1]): fully_preserved -'));
  assert.ok(!fallbackCompiled.includes(`(${propAsset.code})`));
  assert.ok(!fallbackCompiled.includes(`(${locAsset.code})`));
  assert.ok(!fallbackCompiled.includes('natural lighting reference only'));
  assert.ok(!fallbackCompiled.includes('eyeline:'));
  assert.ok(!fallbackCompiled.includes('axis:'));
  assert.ok(!fallbackCompiled.includes('lips closed'));
  const fallbackDesc = fallbackCompiled.split('detailed_description:')[1].split('overall_soundscape:')[0];
  assert.ok(fallbackDesc.includes('<Subject 1>'));
  assert.ok(fallbackDesc.includes('<Subject 2>'));

  // 2.00s duration is intercepted as duration_out_of_range; short word count emits description_word_count warning
  const shortIssues = validateH3PromptCompliance(proj, ep, shortPropShot, fallbackCompiled, drama);
  assert.ok(shortIssues.some((i) => i.kind === 'duration_out_of_range' && i.severity === 'error'));
  assert.ok(shortIssues.some((i) => i.kind === 'description_word_count' && i.severity === 'warning'));

  // Missing <Subject N> in body & missing style opening before [Shot 1] & [Shot 4] are all intercepted
  const validDurShot: Shot = { ...shortPropShot, durationSec: 6 };
  const badH3 = [
    'subject_definitions:',
    '<Subject 1> is the brass tape reel in <Picture 1>.',
    '<Subject 2> is the late-night shop interior in <Picture 2>.',
    '',
    'summary: [reference generation] A 6.00s live-action 18 deg FOV shot.',
    '',
    'retention_analysis:',
    '<Subject 1> (appears in [Shot 4]): fully_preserved - brass reel.',
    '<Subject 2> (appears in [Shot 4]): fully_preserved - shop interior.',
    '',
    'detailed_description: [Shot 4] Live-action physical photography panning across the shelf with warm light.',
    '',
    'overall_soundscape: Soft room tone.',
    '',
    'non_diegetic_music: N/A',
  ].join('\n');
  const badIssues = validateH3PromptCompliance(proj, ep, validDurShot, badH3, drama);
  assert.ok(badIssues.some((i) => i.kind === 'shot_number_mismatch'));
  assert.ok(badIssues.some((i) => i.kind === 'style_opening_missing'));
  assert.ok(badIssues.some((i) => i.kind === 'subject_not_referenced_in_body'));

  // Imperative "Use the ..." in LLM subject_definitions is stripped cleanly
  const imperativeRaw = [
    'subject_definitions:',
    '<Subject 1> is Use the brass tape reel (PRP-01) from <Picture 1>.',
    '<Subject 2> is Use the old noodle shop (LOC-01) from <Picture 2>. Spatial layout and natural lighting reference only.',
    '',
    'summary: [reference generation] A 6.00s live-action 18 deg FOV shot of <Subject 1> inside <Subject 2>.',
    '',
    'detailed_description:',
    'The target video uses a live-action physical photography style with 18 deg FOV framing and warm practical lighting.',
    '[Shot 1] Inside <Subject 2>, the camera pans right slowly across <Subject 1> resting on the counter.',
    '',
    'overall_soundscape: Quiet indoor ambience.',
    '',
    'non_diegetic_music: N/A',
  ].join('\n');
  const cleaned = compileMinimaxH3Prompt({
    project: proj,
    episode: ep,
    shot: validDurShot,
    cartridge: drama,
    rawLlmH3Prompt: imperativeRaw,
  });
  assert.ok(!cleaned.includes('Use the'));
  assert.ok(!cleaned.includes('(PRP-01)'));
  assert.ok(!cleaned.includes('(LOC-01)'));
  assert.ok(!cleaned.includes('natural lighting reference only'));
  assert.equal(
    validateH3PromptCompliance(proj, ep, validDurShot, cleaned, drama).filter((i) => i.severity !== 'warning').length,
    0
  );

  // Subject role routing: even if a prop/location mistakenly has character_sheet_ignore_studio_bg,
  // compiler MUST NOT append facial features / hair / outfit / studio backdrop text to it.
  const poisonedProj: Project = {
    ...proj,
    assets: proj.assets.map((a) =>
      a.id === propAsset.id || a.id === locAsset.id
        ? { ...a, referenceAuthority: 'character_sheet_ignore_studio_bg' }
        : a
    ),
  };
  const routed = compileMinimaxH3Prompt({
    project: poisonedProj,
    episode: ep,
    shot: validDurShot,
    cartridge: drama,
    rawLlmH3Prompt: imperativeRaw,
  });
  assert.ok(!routed.includes('facial features'));
  assert.ok(!routed.includes('neutral studio backdrop'));
  assert.ok(routed.includes('retains brass tape reel from <Picture 1>'));

  // Compliance validator catches: subject_role_mismatch, empty_dialogue_tag, speaker_id_missing, dialogue_clumped
  const multiBugH3 = [
    'subject_definitions:',
    '<Subject 1> is the brass tape reel in <Picture 1>, providing facial features, hair, and outfit appearance without the neutral studio backdrop.',
    '<Subject 2> is the late-night shop counter in <Picture 2>, providing the spatial layout and architectural environment.',
    '',
    'summary: [reference generation] A 6.00s live-action 18 deg FOV shot.',
    '',
    'retention_analysis:',
    '<Subject 1> (appears in [Shot 1]): fully_preserved - retains the brass tape reel.',
    '<Subject 2> (appears in [Shot 1]): fully_preserved - retains the shop counter.',
    '',
    'detailed_description:',
    'The target video uses a live-action physical photography style with 18 deg FOV framing.',
    '[Shot 1] Inside <Subject 2>, <Subject 1> says: <d>[Chinese] </d> Then: <d>[Chinese] 第一句。</d> <d>[Chinese] 第二句。</d>',
    '',
    'overall_soundscape: Quiet indoor ambience.',
    '',
    'non_diegetic_music: N/A',
  ].join('\n');
  const multiBugIssues = validateH3PromptCompliance(proj, ep, validDurShot, multiBugH3, drama);
  assert.ok(multiBugIssues.some((i) => i.kind === 'subject_role_mismatch' && i.severity === 'error'));
  assert.ok(multiBugIssues.some((i) => i.kind === 'empty_dialogue_tag' && i.severity === 'error'));
  assert.ok(multiBugIssues.some((i) => i.kind === 'speaker_id_missing' && i.severity === 'error'));
  assert.ok(multiBugIssues.some((i) => i.kind === 'dialogue_clumped' && i.severity === 'warning'));

  // Empty <d>[Chinese] </d> in raw LLM output is stripped cleanly by compiler
  const strippedEmpty = compileMinimaxH3Prompt({
    project: proj,
    episode: ep,
    shot: validDurShot,
    cartridge: drama,
    rawLlmH3Prompt: multiBugH3,
  });
  assert.ok(!/<d>\s*(?:\[[^\]]+\])?\s*<\/d>/i.test(strippedEmpty));

  // Location tag omission in LLM body ("the shopping mall entrance" without <Subject 2>) + missing summary labels + orphan paragraph:
  // compiler deterministically anchors <Subject 2> in place, adds <Subject N> to summary, and collapses orphan paragraph into [Shot 1].
  const missingLocRaw = [
    'subject_definitions:',
    '<Subject 1> is the brass tape reel in <Picture 1>.',
    '<Subject 2> is the shopping mall entrance in <Picture 2>, featuring glass sliding doors and bright tile floors.',
    '',
    'summary: [reference generation] A 6.00s live-action 18 deg FOV establishing shot at the entrance.',
    '',
    'retention_analysis:',
    '<Subject 1> (appears in [Shot 1]): fully_preserved - retains the brass tape reel.',
    '<Subject 2> (appears in [Shot 1]): fully_preserved - retains the shopping mall entrance.',
    '',
    'detailed_description:',
    'The target video uses a live-action physical photography style with 18 deg FOV framing.',
    '[Shot 1] At the shopping mall entrance, the camera holds a static shot as <Subject 1> glints under the ceiling lamps.',
    '',
    'Footsteps and ventilation hum fill the hall.',
    '',
    'overall_soundscape: Footsteps and low ventilation hum.',
    '',
    'non_diegetic_music: N/A',
  ].join('\n');
  // Raw uncompiled prompt triggers summary_missing_subjects, subject_not_referenced_in_body, and orphan_paragraph_in_description
  const rawLocIssues = validateH3PromptCompliance(proj, ep, validDurShot, missingLocRaw, drama);
  assert.ok(rawLocIssues.some((i) => i.kind === 'summary_missing_subjects' && i.severity === 'error'));
  assert.ok(rawLocIssues.some((i) => i.kind === 'subject_not_referenced_in_body' && i.severity === 'error'));
  assert.ok(rawLocIssues.some((i) => i.kind === 'orphan_paragraph_in_description' && i.severity === 'warning'));

  // Compiled output fixes all three deterministically
  const fixedLoc = compileMinimaxH3Prompt({
    project: proj,
    episode: ep,
    shot: validDurShot,
    cartridge: drama,
    rawLlmH3Prompt: missingLocRaw,
  });
  assert.ok(fixedLoc.includes('<Subject 2>, the shopping mall entrance'));
  const fixedSummary = fixedLoc.split('summary:')[1].split('retention_analysis:')[0];
  assert.ok(fixedSummary.includes('<Subject 1>') && fixedSummary.includes('<Subject 2>'));
  assert.equal(
    validateH3PromptCompliance(proj, ep, validDurShot, fixedLoc, drama).filter((i) => i.severity !== 'warning').length,
    0
  );
  assert.equal(
    validateH3PromptCompliance(proj, ep, validDurShot, fixedLoc, drama).some(
      (i) => i.kind === 'orphan_paragraph_in_description'
    ),
    false
  );
});

