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
  isPromptStale,
  deriveNegativeConstraints,
  computeClipDeliveryGroups,
  getProviderAdapter,
  hasUntranslatedH3Chinese,
  synthesizeAssetImagePrompt,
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
  normalizeStageReviewFindings,
  runStageWithReviewLoop,
  MAX_STAGE_REVIEW_ROUNDS,
} from './stageReviewer';
import {
  BUILTIN_STYLE_PLAYBOOKS,
  computeIntakeBudgetEstimate,
  detectStylePlaybookColorConflict,
} from './stylePlaybooks';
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
      locked: true,
      keyDecisions: [],
    },
    characterProfiles: [],
    assets: [
      {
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
        attachments: [],
        updatedAt: '2026-11-29T00:00:00Z',
      },
      {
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
        attributes: { 光源: '2800K 台灯' },
        attachments: [],
        updatedAt: '2026-11-29T00:00:00Z',
      },
    ],
    story: {
      logline: '测试一句话故事',
      synopsis: '测试梗概',
      themeStatement: '测试主题',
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
            shotScale: 'WS',
            cameraPosition: '右侧后方机位',
            cameraAngle: '平视',
            cameraMovement: '缓慢推轨',
            composition: '三分法构图',
            subjectPlacement: '偏右',
            action: '主角甲身穿深炭灰大衣望向左窗',
            performance: '克制警惕',
            emotion: '孤寂',
            spatialRelation: '窗左门右',
            axisSide: 'A侧（标准轴线内）',
            eyelineDirection: '向画面左侧',
            lighting: '2800K 暖台灯主光与 5600K 冷雨窗背光',
            colorPalette: '冷灰蓝与琥珀暖光',
            visualStyle: '35mm 胶片电影感',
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
            shotScale: 'MCU',
            cameraPosition: '正侧方机位',
            cameraAngle: '平视',
            cameraMovement: '固定机位',
            composition: '近景居中偏右',
            subjectPlacement: '偏右',
            action: '主角甲凝视控制台仪表',
            performance: '瞳孔微缩',
            emotion: '警觉',
            spatialRelation: '保持 A 侧轴线',
            axisSide: 'A侧（标准轴线内）',
            eyelineDirection: '向画面左侧',
            lighting: '2800K 台灯照亮半脸',
            colorPalette: '低饱和冷暖对比',
            visualStyle: '50mm 定焦',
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
  const secondPass = h3.adaptPrompt({ project: proj, shot: sh, promptVersion: pvWithEn, cartridge: drama });
  assert.equal(secondPass.adaptedPrompt, cachedEnglish);
  assert.ok(!secondPass.warnings.some((w) => w.includes('正文仍含中文')));

  const stalePv = { ...pvWithEn, sourceHash: 'STALE_HASH' };
  const thirdPass = h3.adaptPrompt({ project: proj, shot: sh, promptVersion: stalePv, cartridge: drama });
  assert.notEqual(thirdPass.adaptedPrompt, cachedEnglish);
});




