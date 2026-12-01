import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyWritersRoomPrepToProject,
  DEFAULT_SHOT_IN_POINT,
  DEFAULT_SHOT_OUT_POINT,
  executeSceneWithRetry,
  materializeAssetsFromPrepDraft,
  normalizeAISceneBreakdownProposal,
  normalizeAIShotDrafts,
  normalizePrepAssetsDraft,
  requestAISceneBreakdown,
  requestAIShotStoryboard,
  runEpisodeStoryboardBatch,
  translateShotsToMinimaxH3En,
} from './aiGeneratorClient';
import {
  buildManualAuditAndFacts,
  isVisionCapableLlmConfig,
  prepareScenesGenerationContract,
  prepareShotsGenerationContract,
} from './assetVisionEngine';
import { finalizeEpisodeStructureAndLedger } from './structureEngine';
import { validateStageArtifact, runGovernanceQA } from './governanceEngine';
import { compileMinimaxH3Prompt, compileShotPrompt, hasUntranslatedH3Chinese } from './compileEngine';
import { evaluateWritersRoomGate } from './greenlightGate';
import { getCartridgeById } from '../packages/cartridgeRegistry';
import type { Project, Shot } from '../types/studio';

test('normalizeAISceneBreakdownProposal maps snake_case/alias keys and rejects empty placeholder scenes', () => {
  const normalized = normalizeAISceneBreakdownProposal({
    rawInput: {
      summary: '拆场完成',
      scenes: [
        {
          scene_id: 'SC-01',
          scene_title: '雨夜电台控制台',
          int_ext: '内景',
          time_of_day: '夜',
          weather: '暴雨',
          dramatic_goal: '开盘机自启打破孤寂',
          spatial_layout: '控制台居中，窗在左侧',
          script_segment: '林深靠在控制台前听雨，开盘磁带突然自行转动。',
        },
      ],
    },
    episodeId: 'EP-01',
    validAssetIds: new Set(),
    defaultLightingDirection: '低压侧逆光',
    modelLabel: 'openai_compatible / test-model',
  });

  assert.equal(normalized.scenes.length, 1);
  assert.equal(normalized.scenes[0].title, '雨夜电台控制台');
  assert.equal(normalized.scenes[0].timeOfDay, '夜');
  assert.equal(normalized.scenes[0].weather, '暴雨');
  assert.equal(normalized.scenes[0].dramaticGoal, '开盘机自启打破孤寂');
  assert.equal(
    normalized.scenes[0].scriptSegment,
    '林深靠在控制台前听雨，开盘磁带突然自行转动。'
  );

  assert.throws(() => {
    normalizeAISceneBreakdownProposal({
      rawInput: {
        scenes: [{ unknown_a: '1' }, { unknown_a: '2' }, { unknown_a: '3' }, { unknown_a: '4' }],
      },
      episodeId: 'EP-01',
      validAssetIds: new Set(),
      defaultLightingDirection: '低压侧逆光',
      modelLabel: 'openai_compatible / test-model',
    });
  }, /缺少有效场次标题/);
});

test('materializeAssetsFromPrepDraft auto-assigns character_sheet_ignore_studio_bg and headless v2 imagePrompt for character & wardrobe', () => {
  const proj = {
    assets: [],
    aspectRatio: '16:9',
    visualConstitution: { visualGrammar: '电影胶片颗粒' },
  } as unknown as Project;
  const assets = materializeAssetsFromPrepDraft(proj, [
    {
      code: 'CHR-01',
      name: '林深',
      type: 'character',
      summary: '30岁男性，深蓝工装夹克',
      referenceAuthority: '',
      tags: ['主角'],
      attributes: [{ key: '服装', value: '深蓝工装夹克、深灰长裤' }],
    },
    {
      code: 'WRD-01',
      name: '林深·雨衣造型',
      type: 'wardrobe',
      summary: '黑色长雨衣',
      referenceAuthority: '',
      tags: ['换装'],
      attributes: [{ key: '服装', value: '黑色防水长雨衣、胶靴' }],
    },
    {
      code: 'LOC-01',
      name: '旧电台',
      type: 'location',
      summary: '狭长控制室',
      referenceAuthority: 'lighting_and_color_master',
      tags: ['内景'],
      attributes: [],
    },
  ]);

  assert.equal(assets.length, 3);
  assert.equal(assets[0].referenceAuthority, 'character_sheet_ignore_studio_bg');
  assert.equal(assets[1].referenceAuthority, 'character_sheet_ignore_studio_bg');
  assert.equal(assets[2].referenceAuthority, 'lighting_and_color_master');
  assert.ok(assets[0].imagePrompt?.includes('幽灵模特'));
  assert.ok(assets[1].imagePrompt?.includes('幽灵模特'));
  assert.ok(!assets[0].imagePrompt?.includes('兜帽'));
  assert.ok(!assets[0].imagePrompt?.includes('不歪'));

  // Plain-object attributes + missing summary + profile visualAnchor fallback
  const normalizedDrafts = normalizePrepAssetsDraft([
    {
      name: '陈默',
      type: 'character',
      attributes: { 上衣: '深藏青羊毛大衣', 下装: '深灰西裤' },
    },
    {
      name: '林岚',
      type: 'character',
      summary: '',
      attributes: {},
    },
  ]);
  assert.equal(normalizedDrafts[0].attributes.length, 2);
  assert.ok(normalizedDrafts[0].summary.includes('深藏青羊毛大衣'));

  const materializedWithProfile = materializeAssetsFromPrepDraft(proj, normalizedDrafts, undefined, [
    { name: '林岚', visualAnchor: '30岁东亚女性，齐肩黑发，米白色风衣配深灰长裤' },
  ]);
  assert.equal(materializedWithProfile[1].summary, '30岁东亚女性，齐肩黑发，米白色风衣配深灰长裤');
  assert.ok(materializedWithProfile[1].imagePrompt?.includes('米白色风衣'));
});

test('normalizeAIShotDrafts rejects cliche in/out points, validates blocking bounds, and keeps narrativeGroupType/assetStates', () => {
  const proj = {
    assets: [],
    visualConstitution: { colorScript: '冷灰蓝', visualGrammar: '写实' },
    routingSheet: { lightingDirection: '侧逆冷光' },
  } as unknown as Project;
  const scene = {
    id: 'SC-01',
    order: 1,
    title: '控制室',
    locationAssetId: 'loc-1',
    intExt: '内景' as const,
    timeOfDay: '夜',
    weather: '雨',
    lightingNote: '冷光',
    dramaticGoal: '发现异常',
    spatialLayout: '长桌居中',
    scriptSegment: '林深推门入内',
    referencedAssetIds: [],
  };

  const drafts = normalizeAIShotDrafts({
    scene,
    project: proj,
    validAssetIds: new Set(['loc-1', 'chr-1']),
    rawShots: [
      {
        title: '套话与越界坐标',
        shotScale: 'MS',
        inPoint: '承接上一镜动作',
        outPoint: '衔接下一镜',
        narrativeGroupType: 'causal',
        assetStates: { 'loc-1': '灯具关闭' },
        blocking: { cameraX: 120, cameraY: 80, subjectX: 50, subjectY: 40, axisAngleDeg: 10 },
      },
      {
        title: '合规坐标与实体状态',
        shotScale: 'CU',
        inPoint: '右手抬起停在半空',
        outPoint: '指尖按停磁带按键',
        blocking: { cameraX: 35, cameraY: 78, subjectX: 48, subjectY: 42, secondaryX: 64, secondaryY: 42, axisAngleDeg: 15 },
        minimaxH3PromptEn:
          'integrated_multimodal_description: [Shot 1] Live-action close-up.\n\noverall_soundscape: Quiet room.\n\nnon_diegetic_music: N/A',
      },
      {
        title: '含汉字英文字段过滤',
        shotScale: 'MS',
        inPoint: '站在窗边',
        outPoint: '手停在桌面',
        minimaxH3PromptEn: 'integrated_multimodal_description: [Shot 1] 陈默站在窗边。',
      },
    ],
  });

  assert.equal(drafts[0].inPoint, DEFAULT_SHOT_IN_POINT);
  assert.equal(drafts[0].outPoint, DEFAULT_SHOT_OUT_POINT);
  assert.equal(drafts[0].narrativeGroupType, 'causal');
  assert.deepEqual(drafts[0].assetStates, { 'loc-1': '灯具关闭' });
  assert.equal(drafts[0].blocking?.cameraX, 50);
  assert.ok((drafts[0].normalizationWarnings?.length ?? 0) >= 3);

  assert.equal(drafts[1].inPoint, '右手抬起停在半空');
  assert.equal(drafts[1].blocking?.cameraX, 35);
  assert.equal(drafts[1].blocking?.secondaryX, 64);
  assert.ok(drafts[1].minimaxH3PromptEn?.includes('integrated_multimodal_description:'));
  assert.equal(drafts[2].minimaxH3PromptEn, undefined);
});

test('executeSceneWithRetry aborts fatal errors immediately and runEpisodeStoryboardBatch persists per scene & resumes', async () => {
  let fatalCalls = 0;
  const fatalOutcome = await executeSceneWithRetry(
    async () => {
      fatalCalls += 1;
      const err = new Error('HTTP 401 unauthorized') as Error & { status?: number };
      err.status = 401;
      throw err;
    },
    async () => {}
  );
  assert.equal(fatalOutcome.ok, false);
  if (!fatalOutcome.ok) assert.equal(fatalOutcome.fatal, true);
  assert.equal(fatalCalls, 1);

  const drama = getCartridgeById('skill-drama-package')!;
  const baseProj = {
    id: 'proj-batch',
    schemaVersion: '1.1',
    cartridgeId: drama.manifest.id,
    cartridgeVersion: drama.manifest.version,
    title: '批跑测试',
    englishTitle: 'Batch',
    synopsis: '测试',
    targetDurationSec: 60,
    aspectRatio: '16:9',
    status: '筹备中',
    currentStage: 'director_storyboard',
    activeEpisodeId: 'EP-01',
    createdAt: '2026-11-30T00:00:00Z',
    updatedAt: '2026-11-30T00:00:00Z',
    routingTags: {
      genrePrimary: 'suspense',
      emotionPrimary: 'tense',
      formatPrimary: 'cinema',
      constraintTags: [],
      confidence: 'high',
      userConfirmed: true,
    },
    routingSheet: {
      generatedAt: '2026-11-30T00:00:00Z',
      tagsSnapshot: {
        genrePrimary: 'suspense',
        emotionPrimary: 'tense',
        formatPrimary: 'cinema',
        constraintTags: [],
        confidence: 'high',
        userConfirmed: true,
      },
      lightingDirection: '冷调侧逆光',
      cameraDirection: '稳镜',
      scaleAndPacingDirection: '3-5s',
      activeVetoes: [],
      resolutions: [],
    },
    toneOptions: [],
    selectedToneId: '',
    selectedToneLocked: true,
    visualConstitution: {
      coreTheme: '测试',
      toneAndPacing: '稳',
      visualGrammar: '写实',
      colorScript: '冷灰蓝',
      lightingRatio: '4:1',
      colorTempSpec: '5600K',
      focalLengthSpec: '35mm',
      lightingRules: '侧逆光',
      cameraRules: '固定',
      continuityRules: '连贯',
      locked: true,
      keyDecisions: [],
    },
    characterProfiles: [],
    assets: [
      {
        id: 'loc-1',
        code: 'LOC-01',
        name: '电台',
        type: 'location',
        version: 1,
        status: '已定版',
        referenceAuthority: 'lighting_and_color_master',
        humanConfirmed: true,
        tags: [],
        summary: '狭长控制室',
        attributes: {},
        attachments: [],
        updatedAt: '2026-11-30T00:00:00Z',
      },
    ],
    story: { logline: '', synopsis: '', themeStatement: '', beats: [] },
    memory: { facts: [], appearances: [], rejections: [], pendingProposals: [] },
    unfreezeRecords: [],
    checkpoints: [],
    checkpointHistory: [],
    typeExtensions: {},
    episodes: [
      {
        id: 'EP-01',
        order: 1,
        title: '第一集',
        inputScript: '测试',
        castAssetIds: [],
        castConfirmed: true,
        scenes: [
          {
            id: 'SC-01',
            order: 1,
            title: '开场',
            locationAssetId: 'loc-1',
            intExt: '内景',
            timeOfDay: '夜',
            weather: '雨',
            lightingNote: '冷光',
            dramaticGoal: '建立悬念',
            spatialLayout: '桌台居中',
            scriptSegment: '雨夜听音',
            referencedAssetIds: ['loc-1'],
          },
          {
            id: 'SC-02',
            order: 2,
            title: '转折',
            locationAssetId: 'loc-1',
            intExt: '内景',
            timeOfDay: '夜',
            weather: '雨',
            lightingNote: '冷光',
            dramaticGoal: '发现线索',
            spatialLayout: '桌台居中',
            scriptSegment: '磁带启动',
            referencedAssetIds: ['loc-1'],
          },
        ],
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
    activityLog: [],
  } as unknown as Project;

  const settledSnapshots: number[] = [];
  const firstRun = await runEpisodeStoryboardBatch({
    project: baseProj,
    episodeId: 'EP-01',
    cartridge: drama,
    sleep: async () => {},
    onSceneSettled: (p) => settledSnapshots.push(p.episodes[0].shots.length),
    requestShots: async ({ scene }) => {
      if (scene.id === 'SC-02') {
        throw new Error('network timeout 504');
      }
      return {
        episodeId: 'EP-01',
        sceneId: scene.id,
        summary: 'ok',
        model: 'test',
        createdAt: '2026-11-30T00:00:00Z',
        shots: [
          {
            title: '首镜',
            narrativeGroupId: 'NG-1',
            narrativePurpose: '起势',
            shotScale: 'MS',
            cameraPosition: 'A侧',
            cameraAngle: '平视',
            cameraMovement: '固定机位',
            composition: '居中',
            subjectPlacement: '画中',
            action: '林深坐在调音台前观察',
            performance: '专注凝视',
            emotion: '警觉',
            spatialRelation: '台前',
            axisSide: 'A侧（标准轴线内）',
            eyelineDirection: '向画面右侧',
            lighting: '冷光',
            colorPalette: '冷灰蓝',
            visualStyle: '写实',
            inPoint: '双手搭在台沿',
            outPoint: '身体前倾盯住电平表',
            durationSec: 4,
            editTransition: '硬切',
            continuityNotes: '保持',
            linkedAssetIds: ['loc-1'],
          },
        ],
      };
    },
  });

  assert.equal(firstRun.summary.succeededScenes.length, 1);
  assert.equal(firstRun.summary.failedScenes.length, 1);
  assert.equal(firstRun.project.episodes[0].shots.length, 1);
  assert.ok(settledSnapshots.includes(1));

  // Resume run should skip SC-01 and complete SC-02
  const resumed = await runEpisodeStoryboardBatch({
    project: firstRun.project,
    episodeId: 'EP-01',
    cartridge: drama,
    sleep: async () => {},
    requestShots: async ({ scene }) => ({
      episodeId: 'EP-01',
      sceneId: scene.id,
      summary: 'ok',
      model: 'test',
      createdAt: '2026-11-30T00:00:00Z',
      shots: [
        {
          title: '第二场首镜',
          narrativeGroupId: 'NG-2',
          narrativePurpose: '转折',
          shotScale: 'CU',
          cameraPosition: 'A侧',
          cameraAngle: '俯视',
          cameraMovement: '缓慢推轨',
          composition: '特写',
          subjectPlacement: '画中',
          action: '磁带轴心开始旋转',
          performance: '无人物',
          emotion: '悬疑',
          spatialRelation: '桌面',
          axisSide: 'A侧（标准轴线内）',
          eyelineDirection: '向下凝视',
          lighting: '冷光',
          colorPalette: '冷灰蓝',
          visualStyle: '写实',
          inPoint: '静止磁带盘',
          outPoint: '红色指示灯亮起',
          durationSec: 4,
          editTransition: '硬切',
          continuityNotes: '保持',
          linkedAssetIds: ['loc-1'],
        },
      ],
    }),
  });

  assert.equal(resumed.summary.skippedCount, 1);
  assert.equal(resumed.summary.succeededScenes.length, 1);
  assert.equal(resumed.summary.failedScenes.length, 0);
  assert.equal(resumed.project.episodes[0].shots.length, 2);
  const cp = resumed.project.checkpoints.find((c) => c.stageId === 'director_storyboard');
  assert.equal(cp?.status, 'completed');
});

test('runEpisodeStoryboardBatch does not truncate episodes with >12 scenes when cartridge budget exceeds 12', async () => {
  const drama = getCartridgeById('skill-drama-package')!;
  const highBudgetCartridge = {
    ...drama,
    budget: {
      ...drama.budget,
      recommendedScenesMax: 18,
    },
  };
  const scenes = Array.from({ length: 15 }, (_, idx) => ({
    id: `SC-${String(idx + 1).padStart(2, '0')}`,
    order: idx + 1,
    title: `第${idx + 1}场`,
    locationAssetId: 'loc-1',
    intExt: '内景' as const,
    timeOfDay: '夜',
    weather: '晴',
    lightingNote: '冷光',
    dramaticGoal: '推进剧情',
    spatialLayout: '长桌居中',
    scriptSegment: `场次 ${idx + 1} 正文`,
    referencedAssetIds: ['loc-1'],
  }));

  const proj = {
    id: 'proj-15-scenes',
    schemaVersion: '1.1',
    cartridgeId: highBudgetCartridge.manifest.id,
    cartridgeVersion: highBudgetCartridge.manifest.version,
    title: '超12场测试',
    englishTitle: 'Fifteen Scenes',
    synopsis: '测试',
    targetDurationSec: 180,
    aspectRatio: '16:9',
    status: '筹备中',
    currentStage: 'director_storyboard',
    activeEpisodeId: 'EP-01',
    createdAt: '2026-12-01T00:00:00Z',
    updatedAt: '2026-12-01T00:00:00Z',
    routingTags: {
      genrePrimary: 'suspense',
      emotionPrimary: 'tense',
      formatPrimary: 'cinema',
      constraintTags: [],
      confidence: 'high',
      userConfirmed: true,
    },
    routingSheet: {
      generatedAt: '2026-12-01T00:00:00Z',
      tagsSnapshot: {
        genrePrimary: 'suspense',
        emotionPrimary: 'tense',
        formatPrimary: 'cinema',
        constraintTags: [],
        confidence: 'high',
        userConfirmed: true,
      },
      lightingDirection: '冷调侧逆光',
      cameraDirection: '稳镜',
      scaleAndPacingDirection: '3-5s',
      activeVetoes: [],
      resolutions: [],
    },
    toneOptions: [],
    selectedToneId: '',
    selectedToneLocked: true,
    visualConstitution: {
      coreTheme: '测试',
      toneAndPacing: '稳',
      visualGrammar: '写实',
      colorScript: '冷灰蓝',
      lightingRatio: '4:1',
      colorTempSpec: '5600K',
      focalLengthSpec: '35mm',
      lightingRules: '侧逆光',
      cameraRules: '固定',
      continuityRules: '连贯',
      locked: true,
      keyDecisions: [],
    },
    characterProfiles: [],
    assets: [],
    story: { logline: '', synopsis: '', themeStatement: '', beats: [] },
    memory: { facts: [], appearances: [], rejections: [], pendingProposals: [] },
    unfreezeRecords: [],
    checkpoints: [],
    checkpointHistory: [],
    typeExtensions: {},
    episodes: [
      {
        id: 'EP-01',
        order: 1,
        title: '第一集',
        inputScript: '测试',
        castAssetIds: [],
        castConfirmed: true,
        scenes,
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
    activityLog: [],
  } as unknown as Project;

  const processedSceneIds: string[] = [];
  const res = await runEpisodeStoryboardBatch({
    project: proj,
    episodeId: 'EP-01',
    cartridge: highBudgetCartridge,
    sleep: async () => {},
    requestShots: async ({ scene }) => {
      processedSceneIds.push(scene.id);
      return {
        episodeId: 'EP-01',
        sceneId: scene.id,
        summary: 'ok',
        model: 'test',
        createdAt: '2026-12-01T00:00:00Z',
        shots: [
          {
            title: `${scene.id} 镜1`,
            narrativeGroupId: `NG-${scene.id}`,
            narrativePurpose: '推进',
            shotScale: 'MS',
            cameraPosition: 'A侧',
            cameraAngle: '平视',
            cameraMovement: '固定机位',
            composition: '居中',
            subjectPlacement: '画中',
            action: '人物走向控制台',
            performance: '低头看表盘',
            emotion: '紧张',
            spatialRelation: '台前',
            axisSide: 'A侧（标准轴线内）',
            eyelineDirection: '向画面右侧',
            lighting: '冷光',
            colorPalette: '冷灰蓝',
            visualStyle: '写实',
            inPoint: '人物站在门边',
            outPoint: '手停在开关旁',
            durationSec: 4,
            editTransition: '硬切',
            continuityNotes: '连贯',
            linkedAssetIds: [],
          },
        ],
      };
    },
  });

  assert.equal(processedSceneIds.length, 15);
  assert.equal(res.summary.succeededScenes.length, 15);
  assert.equal(res.project.episodes[0].shots.length, 15);
});

test('applyWritersRoomPrepToProject populates literaryScript, imagerySystem, whiteSpace, adaptationLog, and character P1 baseline from seed proposal', () => {
  const base = {
    id: 'p-seed-1',
    schemaVersion: '1.1',
    cartridgeId: 'skill-drama-package',
    cartridgeVersion: '1.0.0',
    title: '一句话种子测试',
    englishTitle: 'Seed Test',
    synopsis: '深夜电台接到明天新闻的来电。',
    targetDurationSec: 150,
    aspectRatio: '16:9',
    status: '筹备中',
    currentStage: 'visual_constitution',
    activeEpisodeId: 'EP-01',
    createdAt: '2026-12-01T00:00:00Z',
    updatedAt: '2026-12-01T00:00:00Z',
    visualConstitution: {
      coreTheme: '',
      toneAndPacing: '',
      visualGrammar: '',
      colorScript: '',
      lightingRatio: '',
      colorTempSpec: '',
      focalLengthSpec: '',
      lightingRules: '',
      cameraRules: '',
      continuityRules: '',
      locked: false,
      keyDecisions: [],
    },
    characterProfiles: [],
    assets: [],
    story: { logline: '', synopsis: '深夜电台接到明天新闻的来电。', themeStatement: '', beats: [] },
    typeExtensions: {},
  } as unknown as Project;

  const updated = applyWritersRoomPrepToProject(
    base,
    {
      summary: '编剧定版完成',
      model: 'test',
      createdAt: '2026-12-01T00:00:00Z',
      literaryScriptDraft: '## 第一场 直播间 内 夜\n林晚接听来电，电话里传来她自己的声音。',
      themeOneLiner: '人能否在预知结局后改写循环本身。',
      imagerySystemDraft: {
        systemName: '模拟磁带机械循环',
        coreMotifs: ['红色录音灯', '转动母带'],
        conflictFreeNote: '全片围绕模拟广播器物构建',
      },
      whiteSpaceDraft: [
        { item: '十年前第一任主播辞职后的下落', deliberateReason: '本可交代，决定不解释以维持循环宿命感' },
      ],
      adaptationLogDraft: [
        {
          changeType: 'add',
          target: '凉透的咖啡杯细节',
          detail: '开场增加林晚转动咖啡杯缺口的动作',
          themeRationale: '外化她对时间流逝与秩序的强迫性控制',
        },
      ],
      visualConstitutionDraft: {
        coreTheme: '人能否在预知结局后改写循环本身。',
        toneAndPacing: '冷峻克制',
        visualGrammar: '16:9 写实',
        colorScript: '炭灰冷蓝与 2800K 暖台灯',
        lightingRatio: '6:1',
        colorTempSpec: '2800K / 5600K',
        focalLengthSpec: '35mm / 50mm',
        lightingRules: '实景灯源驱动',
        cameraRules: '单镜单运镜',
        continuityRules: '保持耳机与录音灯状态',
      },
      characterProfiles: [
        {
          name: '林晚',
          roleInStory: '夜班主播',
          motivation: '核实异常来电来源',
          visualAnchor: '深灰针织衫，半摘监听耳机',
          sourceQuote: '“深夜电台接到明天新闻的来电。”',
          uselessDetail: '总把杯盖缺口转到正对自己',
          performanceBaseline: {
            rhythm: '低语速、句尾留半拍',
            voiceTexture: '疲惫但平稳的女中音',
            habitualAction: '指尖轻搭耳机罩壳',
            emotionExternalization: '越害怕越冷静克制，说话字数更少',
          },
        },
      ],
      assetsDraft: [],
    },
    { applyConstitution: true, applyProfiles: true }
  );

  assert.equal(evaluateWritersRoomGate(updated).passed, true);
  assert.equal(updated.characterProfiles[0].want, undefined);
  assert.equal(updated.story.adaptationLog?.length, 1);
});

test('Batch 1.5 (A3/A4/A5/A6): vision vs text-only capability, A4 zero out-of-table states, A5 scene location binding, A6 sub-part folding', () => {
  // A3: Engine vision capability detection
  assert.equal(isVisionCapableLlmConfig({ provider: 'gemini', model: 'gemini-2.5-flash' }).supported, true);
  assert.equal(isVisionCapableLlmConfig({ provider: 'openai', model: 'gpt-4o' }).supported, true);
  assert.equal(isVisionCapableLlmConfig({ protocol: 'agy', model: 'gemini-4-hydrogen-medium' }).supported, false);
  assert.equal(isVisionCapableLlmConfig({ provider: 'openai', model: 'deepseek-chat' }).supported, false);
  assert.equal(isVisionCapableLlmConfig({ provider: 'anthropic', model: 'MiniMax-M2.5' }).supported, false);

  const drama = getCartridgeById('skill-drama-package')!;

  // A6: Repeated prep normalization deterministically folds static sub-parts into parent asset
  const prepDrafts = normalizePrepAssetsDraft([
    {
      code: 'CHR-01',
      name: '林深',
      type: 'character',
      summary: '32岁值班员，深炭灰大衣',
      granularityBasis: 'independent_binding',
      attributes: { 服装: '深炭灰大衣' },
      stateVariants: [{ stateName: '常态干燥', visualFacts: '深炭灰大衣干燥' }],
    },
    {
      code: 'PRP-01',
      name: '大衣衣领纽扣',
      type: 'prop',
      summary: '黑色树脂四孔纽扣',
      attributes: { 材质: '黑色树脂' },
    },
  ]);
  const run1 = materializeAssetsFromPrepDraft({ assets: [], aspectRatio: '16:9', visualConstitution: { visualGrammar: '写实' } } as unknown as Project, prepDrafts, '2026-12-01T00:00:00Z', [], drama);
  const run2 = materializeAssetsFromPrepDraft({ assets: [], aspectRatio: '16:9', visualConstitution: { visualGrammar: '写实' } } as unknown as Project, prepDrafts, '2026-12-01T00:00:00Z', [], drama);
  assert.equal(run1.length, 1);
  assert.equal(run2.length, 1);
  assert.equal(run1[0].subParts?.[0]?.name, '大衣衣领纽扣');
  assert.equal(run1[0].stateVariants?.[0]?.stateName, '常态干燥');

  // A5: normalizeAISceneBreakdownProposal binds single/matching location asset & inherits spatial baseline
  const locBase = {
    id: 'loc-1',
    code: 'LOC-01',
    name: '广播控制室',
    type: 'location' as const,
    version: 1,
    status: '已定版' as const,
    referenceAuthority: 'LOC-01-V1',
    humanConfirmed: true,
    tags: [],
    summary: '广播控制室',
    attributes: { 空间布局: '窗在左门在右' },
    referenceImageUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    attachments: [],
    granularityBasis: 'independent_binding' as const,
    updatedAt: '2026-12-01T00:00:00Z',
  };
  const locAudit = buildManualAuditAndFacts({
    asset: locBase,
    checks: [
      { dimension: '空间结构与地标', expectedSpec: '控制台居中', observedInImage: '控制台居中', matched: true },
      { dimension: '主光源与光影方向', expectedSpec: '台灯暖光', observedInImage: '台灯暖光', matched: true },
      { dimension: '左右平面参照与门位', expectedSpec: '窗在左门在右', observedInImage: '窗在左门在右', matched: true },
    ],
    visualFacts: {
      factSource: 'manual_measured',
      locationFacts: {
        leftRightAnchors: '窗在左，控制台居中，铁门在右',
        doorWindowPositions: '左侧落地窗，右侧铁门',
        furnitureOrientation: '控制台居中',
        lightSources: '2800K 暖台灯',
        depthLayout: '纵深 4m',
        axisBaseline: '标准 A 侧轴线（窗在左门在右）',
      },
    },
  });
  const locAsset = { ...locBase, ...locAudit };
  const charBase = {
    id: 'chr-1',
    code: 'CHR-01',
    name: '林深',
    type: 'character' as const,
    version: 1,
    status: '已定版' as const,
    referenceAuthority: 'CHR-01-V1',
    humanConfirmed: true,
    tags: [],
    summary: '林深',
    attributes: { 服装: '深炭灰大衣' },
    referenceImageUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    attachments: [],
    granularityBasis: 'independent_binding' as const,
    stateVariants: [{ id: 'sv-1', stateName: '常态干燥', visualFacts: '深炭灰大衣干燥', sourceRef: 'CHR-01' }],
    updatedAt: '2026-12-01T00:00:00Z',
  };
  const charAudit = buildManualAuditAndFacts({
    asset: charBase,
    checks: [
      { dimension: '脸型与五官', expectedSpec: '清晰', observedInImage: '清晰', matched: true },
      { dimension: '发型与发色', expectedSpec: '黑色短发', observedInImage: '黑色短发', matched: true },
      { dimension: '服装版型', expectedSpec: '直身大衣', observedInImage: '直身大衣', matched: true },
      { dimension: '服装颜色', expectedSpec: '深炭灰', observedInImage: '深炭灰', matched: true },
    ],
    visualFacts: {
      factSource: 'manual_measured',
      characterFacts: {
        faceAndFeatures: '瘦削面容',
        hairStyleAndColor: '黑色短发',
        bodyProportion: '标准体型',
        outfitCutAndColor: '深炭灰直身大衣',
      },
    },
  });
  const charAsset = { ...charBase, ...charAudit };

  const sceneProp = normalizeAISceneBreakdownProposal({
    rawInput: {
      summary: '拆场',
      scenes: [
        {
          id: 'SC-01',
          title: '广播控制室夜守',
          locationAssetId: '', // deliberately omitted -> A5 zero-unbound resolver binds loc-1
          intExt: '内景',
          timeOfDay: '夜',
          weather: '雨',
          dramaticGoal: '启动录音机',
          spatialLayout: '', // deliberately empty -> A5 inherits from loc-1 locationFacts
          scriptSegment: '林深坐在广播控制室控制台前',
        },
      ],
    },
    episodeId: 'EP-01',
    validAssetIds: new Set(['loc-1', 'chr-1']),
    projectAssets: [locAsset, charAsset],
    defaultLightingDirection: '低压侧逆光',
    modelLabel: 'test',
  });
  assert.equal(sceneProp.scenes[0].locationAssetId, 'loc-1');
  assert.ok(sceneProp.scenes[0].spatialLayout.includes('窗在左'));

  // A3 + A4: Same acceptance gate accepts drafts produced under both pure-text A2 route & multimodal A3 route, and zeroes out-of-table assetStates
  const project = {
    id: 'p-a3',
    schemaVersion: '1.1',
    cartridgeId: drama.manifest.id,
    cartridgeVersion: drama.manifest.version,
    pinnedCartridgeSnapshot: drama,
    title: 'A3验收',
    englishTitle: 'A3',
    synopsis: '测试',
    targetDurationSec: 60,
    aspectRatio: '16:9',
    status: '拍摄制作中',
    currentStage: 'director_storyboard',
    activeEpisodeId: 'EP-01',
    createdAt: '2026-12-01T00:00:00Z',
    updatedAt: '2026-12-01T00:00:00Z',
    routingTags: { genrePrimary: 'suspense', emotionPrimary: 'brooding_noir', formatPrimary: 'cinema_anamorphic', constraintTags: [], confidence: 'high', userConfirmed: true },
    routingSheet: { generatedAt: '2026-12-01T00:00:00Z', tagsSnapshot: { genrePrimary: 'suspense', emotionPrimary: 'brooding_noir', formatPrimary: 'cinema_anamorphic', constraintTags: [], confidence: 'high', userConfirmed: true }, lightingDirection: '2800K暖光', cameraDirection: '35mm', scaleAndPacingDirection: '4s', activeVetoes: [], resolutions: [] },
    toneOptions: [],
    selectedToneId: 't1',
    selectedToneLocked: true,
    visualConstitution: { coreTheme: '主题', toneAndPacing: '稳', visualGrammar: '写实', colorScript: '冷灰蓝', lightingRatio: '6:1', colorTempSpec: '2800K/5600K', focalLengthSpec: '35mm', lightingRules: '实景', cameraRules: '单运镜', continuityRules: '连贯', locked: true, keyDecisions: [] },
    characterProfiles: [],
    assets: [locAsset, charAsset],
    story: { logline: '', synopsis: '', themeStatement: '', beats: [] },
    memory: { facts: [], appearances: [], rejections: [], pendingProposals: [] },
    unfreezeRecords: [],
    checkpoints: [],
    checkpointHistory: [],
    typeExtensions: { coreImagery: '雨窗' },
    episodes: [
      {
        id: 'EP-01',
        order: 1,
        title: 'EP-01',
        inputScript: '林深值守',
        castAssetIds: ['chr-1'],
        castConfirmed: true,
        scenes: [{ ...sceneProp.scenes[0], order: 1 }],
        shots: [],
        takes: [],
        stageRevisions: {},
        settled: false,
        typeExtensions: { twistAnchor: '00:15' },
      },
    ],
    qaIssues: [],
    skillHistory: [],
    mockJobs: [],
    activityLog: [],
  } as unknown as Project;

  const rawDrafts = normalizeAIShotDrafts({
    scene: project.episodes[0].scenes[0],
    project,
    validAssetIds: new Set(['loc-1', 'chr-1']),
    rawShots: [
      {
        title: '文本/视觉双轨同门校验镜',
        performanceBeat: {
          actionChain: '右手指尖轻敲调音台沿两下，随后稳住推子侧边',
          eyeTask: '双眼平视望向左侧雨窗 2 秒，眼睑微沉回落电平表',
          breath: '鼻腔浅吸半拍后缓缓吐气，肩线沉稳',
          derivedFramingRationale: '体现手敲台沿与雨窗视线落点，采用 47° 中景定机',
          baselineSourceRef: '林深 P1 基线（轻敲调音台沿/慢半拍）',
        },
        performance: '动作链：右手指尖轻敲调音台沿；眼任务：双眼平视望向左侧雨窗；呼吸：鼻腔浅吸半拍缓缓吐气',
        action: '林深身穿深炭灰大衣坐在控制台前望向左侧雨窗',
        emotion: '夜班观察状态',
        shotScale: 'MS',
        fovDeg: 47,
        cameraPosition: 'A侧',
        cameraAngle: '平视',
        cameraMovement: '固定机位',
        composition: '三分法',
        subjectPlacement: '居中偏右',
        spatialRelation: '窗在左门在右',
        axisSide: 'A侧（标准轴线内）',
        eyelineDirection: '向画面左侧',
        lighting: '2800K 暖台灯',
        colorPalette: '冷灰蓝',
        visualStyle: '47° 离散FOV 实拍中景',
        inPoint: '手指停在推子上',
        outPoint: '微微抬头看窗',
        durationSec: 5,
        linkedAssetIds: ['loc-1', 'chr-1'],
        assetStates: { 'chr-1': '表外幻觉状态' }, // A4 MUST zero this out!
        blocking: { cameraX: 50, cameraY: 75, subjectX: 50, subjectY: 42, axisAngleDeg: 0 },
      },
    ],
  });

  assert.equal(rawDrafts[0].assetStates, undefined);
  assert.ok(rawDrafts[0].normalizationWarnings?.some((w) => w.includes('已归零拦截（A4）')));

  const materializedShot: Shot = {
    id: 'sh-a3-1',
    code: 'S01-SH01',
    sceneId: 'SC-01',
    order: 1,
    status: '规划中',
    promptVersions: [],
    activePromptVersion: 1,
    ...rawDrafts[0],
    blocking: rawDrafts[0].blocking!,
  };
  const compiled = compileShotPrompt(project, project.episodes[0], materializedShot, drama);
  materializedShot.promptVersions = [
    {
      id: 'pv-a3-1',
      version: 1,
      createdAt: '2026-12-01T00:00:00Z',
      author: '确定性编译器',
      note: '测试编译',
      sourceHash: compiled.sourceHash,
      isManualOverride: false,
      masterPrompt: compiled.masterPrompt,
      negativeConstraints: compiled.negativeConstraints,
      continuityConstraints: compiled.continuityConstraints,
    },
  ];
  const checkedProj: Project = {
    ...project,
    episodes: [{ ...project.episodes[0], shots: [materializedShot] }],
  };
  assert.equal(validateStageArtifact(checkedProj, 'director_storyboard', checkedProj.episodes[0]).length, 0);
  const criticalIssues = runGovernanceQA(checkedProj, drama).filter((q) => q.severity === 'critical');
  assert.equal(criticalIssues.length, 0);
});

test('Batch 2 (S1/S2/S3/S5): literaryScript guard, S5 exposition pruning in breakdown & shots, S2 stateLedgerRefs validation, and S3 ±5% batch rejection', async () => {
  const drama = getCartridgeById('skill-drama-package')!;

  // 1. S1: requestAISceneBreakdown rejects when story.literaryScript is missing even if synopsis & inputScript exist
  const noLiteraryProj = {
    id: 'p-s1-missing',
    title: '缺少定版稿',
    synopsis: '原始种子梗概',
    targetDurationSec: 120,
    visualConstitution: {},
    routingSheet: { lightingDirection: '冷光' },
    assets: [],
    story: { logline: '', synopsis: '原始种子梗概', themeStatement: '', beats: [] },
    memory: { facts: [], appearances: [], rejections: [], pendingProposals: [] },
    episodes: [
      {
        id: 'EP-01',
        order: 1,
        title: '第一集',
        inputScript: '旧输入脚本',
        castAssetIds: [],
        castConfirmed: true,
        scenes: [],
        shots: [],
        takes: [],
        stageRevisions: {},
        settled: false,
        typeExtensions: {},
      },
    ],
  } as unknown as Project;
  await assert.rejects(
    () =>
      requestAISceneBreakdown({
        project: noLiteraryProj,
        episode: noLiteraryProj.episodes[0],
        cartridge: drama,
      }),
    /literaryScript|编剧部文学剧本定版稿/
  );

  // 2. Shared contract helpers used by server.ts & desktopLlmBridge.ts enforce S1/S2/S3/S5 instructions
  const scenesContract = prepareScenesGenerationContract({
    projectTitle: '测试片',
    episodeId: 'EP-01',
    literaryScript: '## 第一场 控制室 内 夜\n磁带自行倒转。',
  });
  assert.ok(scenesContract.contract.systemInstruction.includes('S1 只对编剧定版稿负责'));
  assert.ok(scenesContract.contract.systemInstruction.includes('S5 解说否决'));
  const shotsContract = prepareShotsGenerationContract(
    {
      projectTitle: '测试片',
      episodeId: 'EP-01',
      scene: { id: 'SC-01', title: '控制室' },
      literaryScript: '## 第一场 控制室 内 夜\n磁带自行倒转。',
    },
    0
  );
  assert.ok(shotsContract.contract.systemInstruction.includes('stateLedgerRefs'));
  assert.ok(shotsContract.contract.systemInstruction.includes('±5%'));

  // 3. S5 & S3: normalizeAISceneBreakdownProposal strips audiovisual-redundant dialogue quotes and attaches structureLockDraft
  const normScenes = normalizeAISceneBreakdownProposal({
    rawInput: {
      summary: '拆场提案',
      scenes: [
        {
          id: 'SC-01',
          title: '控制室夜守',
          locationAssetId: 'loc-1',
          intExt: '内景',
          timeOfDay: '夜',
          weather: '暴雨',
          dramaticGoal: '听见求救声',
          spatialLayout: '窗在左门在右',
          scriptSegment:
            '开盘磁带逆向转动，耳机放出林深五分钟后的求救声。林深开口说：“这盘磁带在逆向转动，里面是我五分钟后的求救声！”',
        },
        {
          id: 'SC-02',
          title: '雨巷追源',
          locationAssetId: 'loc-1',
          intExt: '外景',
          timeOfDay: '夜',
          weather: '暴雨',
          dramaticGoal: '追踪电话亭',
          spatialLayout: '窗在左门在右',
          scriptSegment: '林深冲入暴雨巷道望向电话亭。',
        },
      ],
    },
    episodeId: 'EP-01',
    validAssetIds: new Set(['loc-1']),
    defaultLightingDirection: '2800K 台灯',
    modelLabel: 'test',
    project: {
      ...noLiteraryProj,
      targetDurationSec: 150,
    },
    cartridge: drama,
  });
  assert.equal(normScenes.scenes[0].scriptSegment.includes('这盘磁带在逆向转动'), true);
  assert.ok((normScenes.expositionVetoes?.length ?? 0) >= 1);
  assert.equal(normScenes.structureLockDraft?.lockedTotalDurationSec, 150);
  const draftSum = normScenes.structureLockDraft!.sceneAllocations.reduce(
    (s, a) => s + a.allocatedSec,
    0
  );
  assert.equal(draftSum, 150);

  // 4. S2 & S5 in normalizeAIShotDrafts + S3 ±5% reconciliation in runEpisodeStoryboardBatch
  const baseProj = {
    ...noLiteraryProj,
    targetDurationSec: 60,
    cartridgeId: drama.manifest.id,
    cartridgeVersion: drama.manifest.version,
    pinnedCartridgeSnapshot: drama,
    routingTags: {
      genrePrimary: 'suspense',
      emotionPrimary: 'brooding_noir',
      formatPrimary: 'cinema_anamorphic',
      constraintTags: [],
      confidence: 'high' as const,
      userConfirmed: true,
    },
    routingSheet: {
      generatedAt: '2026-12-01T00:00:00Z',
      tagsSnapshot: {
        genrePrimary: 'suspense',
        emotionPrimary: 'brooding_noir',
        formatPrimary: 'cinema_anamorphic',
        constraintTags: [],
        confidence: 'high' as const,
        userConfirmed: true,
      },
      lightingDirection: '2800K 暖台灯',
      cameraDirection: '35mm',
      scaleAndPacingDirection: '4-6s',
      activeVetoes: [],
      resolutions: [],
    },
    visualConstitution: {
      coreTheme: '主题',
      toneAndPacing: '稳',
      visualGrammar: '写实',
      colorScript: '冷灰蓝',
      lightingRatio: '6:1',
      colorTempSpec: '2800K/5600K',
      focalLengthSpec: '35mm',
      lightingRules: '实景',
      cameraRules: '单运镜',
      continuityRules: '连贯',
      locked: true,
      keyDecisions: [],
    },
    assets: [
      {
        id: 'loc-1',
        code: 'LOC-01',
        name: '控制室',
        type: 'location' as const,
        version: 1,
        status: '已定版' as const,
        referenceAuthority: 'LOC-01',
        humanConfirmed: true,
        tags: [],
        summary: '控制室',
        attributes: {},
        attachments: [],
        updatedAt: '2026-12-01T00:00:00Z',
      },
    ],
    story: {
      logline: '测试',
      synopsis: '测试',
      themeStatement: '测试',
      literaryScript: '## 第一场 控制室 内 夜\n开盘磁带逆向转动。',
      beats: [],
    },
    episodes: [
      {
        ...noLiteraryProj.episodes[0],
        scenes: [
          {
            id: 'SC-01',
            order: 1,
            title: '控制室',
            locationAssetId: 'loc-1',
            intExt: '内景' as const,
            timeOfDay: '夜',
            weather: '雨',
            lightingNote: '2800K 台灯',
            dramaticGoal: '磁带自启',
            spatialLayout: '窗在左门在右',
            scriptSegment: '开盘磁带逆向转动。',
            referencedAssetIds: ['loc-1'],
          },
        ],
      },
    ],
    checkpoints: [],
    checkpointHistory: [],
    qaIssues: [],
    activityLog: [],
    typeExtensions: {},
  } as unknown as Project;

  const lockedEp = finalizeEpisodeStructureAndLedger(baseProj, baseProj.episodes[0], drama);
  const lockedProj: Project = { ...baseProj, episodes: [lockedEp] };

  const normalizedShots = normalizeAIShotDrafts({
    rawShots: [
      {
        title: '状态引用与解说否决镜',
        shotScale: 'CU',
        action: '开盘磁带逆向转动并亮起红色电平灯',
        audioNotes: '磁带逆向转动声',
        dialogue: '磁带正在逆向转动，红色电平灯亮了',
        inPoint: '磁带盘静止',
        outPoint: '盘片转动稳定',
        durationSec: 6,
        linkedAssetIds: ['loc-1'],
        stateLedgerRefs: ['SL-LOC-SC-01', 'UNKNOWN-SL-99'],
        blocking: { cameraX: 50, cameraY: 74, subjectX: 50, subjectY: 40, axisAngleDeg: 0 },
      },
    ],
    scene: lockedEp.scenes[0],
    project: lockedProj,
    validAssetIds: new Set(['loc-1']),
    episode: lockedEp,
  });
  assert.deepEqual(normalizedShots[0].stateLedgerRefs, ['SL-LOC-SC-01']);
  assert.equal(normalizedShots[0].dialogue, '磁带正在逆向转动，红色电平灯亮了');
  assert.ok(normalizedShots[0].normalizationWarnings?.some((w) => w.includes('UNKNOWN-SL-99')));
  assert.ok(normalizedShots[0].normalizationWarnings?.some((w) => w.includes('S5 解说否决')));

  // S3 batch reconciliation: total 20s vs locked 60s (-66.7%) MUST mark checkpoint `needs_revision`
  const rejectedBatch = await runEpisodeStoryboardBatch({
    project: lockedProj,
    episodeId: 'EP-01',
    cartridge: drama,
    sleep: async () => {},
    requestShots: async () => ({
      episodeId: 'EP-01',
      sceneId: 'SC-01',
      summary: 'ok',
      model: 'test',
      createdAt: '2026-12-01T00:00:00Z',
      shots: [
        {
          ...normalizedShots[0],
          durationSec: 10,
        },
        {
          ...normalizedShots[0],
          title: '镜2',
          durationSec: 10,
        },
      ],
    }),
  });
  assert.equal(rejectedBatch.summary.reconciliationRejected, true);
  const cpRejected = rejectedBatch.project.checkpoints.find(
    (c) => c.stageId === 'director_storyboard'
  );
  assert.equal(cpRejected?.status, 'needs_revision');
});

test('Batch 3 P2/D1 Shot Contract & Normalization: performanceBeat precedes shotScale/fovDeg in schema and strips pure-adjective defaults', () => {
  const drama = getCartridgeById('skill-drama-package')!;
  const resContract = prepareShotsGenerationContract(
    {
      projectTitle: '合同顺序验证',
      visualGrammar: '写实摄影',
      lightingRules: '2800K 主光',
      cameraRules: '单镜单运镜',
      continuityRules: '严格连贯',
      colorTempSpec: '2800K / 5600K',
      focalLengthSpec: '29° / 63°',
      lockedCraftLocks: {
        musicPolicy: 'none_na',
        musicDefaultCue: 'N/A',
        lightingBaseline: '2800K 主光 + 5600K 窗光',
        colorTempQuota: ['2800K', '5600K'],
      },
      clicheImageryBlacklist: drama.clicheImageryBlacklist,
      scene: {
        id: 'SC-01',
        order: 1,
        title: '测试场',
        locationAssetId: 'loc-1',
        intExt: '内景',
        timeOfDay: '夜',
        weather: '雨',
        lightingNote: '2800K 台灯',
        dramaticGoal: '推进',
        spatialLayout: '桌前',
        scriptSegment: '角色起身离开',
        referencedAssetIds: ['loc-1'],
      },
      targetShotCount: 1,
    },
    0
  );
  const shotProps = Object.keys(
    (resContract.contract.jsonSchema.properties as Record<string, { items: { properties: Record<string, unknown> } }>).shots
      .items.properties
  );
  assert.ok(shotProps.indexOf('performanceBeat') >= 0);
  assert.ok(shotProps.indexOf('shotScale') > shotProps.indexOf('performanceBeat'));
  assert.ok(shotProps.indexOf('fovDeg') > shotProps.indexOf('performanceBeat'));
  assert.ok(resContract.contract.systemInstruction.includes('P2 表演节拍先行'));

  // Normalization warns on pure adjectives and deterministically compiles H3 [Shot N] & non_diegetic_music
  const baseProj = {
    id: 'p-norm',
    targetDurationSec: 60,
    aspectRatio: '16:9',
    visualConstitution: {
      colorScript: '冷暖',
      lightingRules: '2800K',
      cameraRules: '单运镜',
      visualGrammar: '写实',
      colorTempSpec: '2800K',
      focalLengthSpec: '47°',
      lightingRatio: '4:1',
      continuityRules: '连贯',
      coreTheme: '测试',
      toneAndPacing: '稳',
      locked: true,
      keyDecisions: [],
      globalLocks: {
        musicPolicy: 'none_na',
        musicDefaultCue: 'N/A',
        lightingBaseline: '2800K',
        colorTempQuota: ['2800K'],
      },
    },
    routingSheet: { lightingDirection: '2800K' },
    assets: [
      { id: 'loc-1', code: 'LOC-01', name: '直播间', type: 'location', summary: '电台间', attributes: {}, status: '已定版' },
      { id: 'chr-1', code: 'CHR-01', name: '林晚', type: 'character', summary: '深夜主播', attributes: {}, status: '已定版' },
    ],
    characterProfiles: [
      {
        id: 'cp-1',
        name: '林晚',
        linkedAssetId: 'chr-1',
        performanceBaseline: {
          rhythm: '慢半拍开口',
          voiceTexture: '略哑女低音',
          habitualAction: '指腹摩挲铜扣',
          emotionExternalization: '喉结微沉、视线垂落台面',
        },
      },
    ],
    episodes: [],
    typeExtensions: {},
  } as unknown as Project;

  const drafts = normalizeAIShotDrafts({
    scene: {
      id: 'SC-01',
      order: 1,
      title: '直播间',
      locationAssetId: 'loc-1',
      intExt: '内景',
      timeOfDay: '夜',
      weather: '雨',
      lightingNote: '2800K',
      dramaticGoal: '测试',
      spatialLayout: '台前',
      scriptSegment: '试测',
      referencedAssetIds: ['loc-1', 'chr-1'],
    },
    project: baseProj,
    validAssetIds: new Set(['loc-1', 'chr-1']),
    cartridge: drama,
    rawShots: [
      {
        title: '缺节拍镜',
        performance: '悲伤克制',
        action: '林晚站立在直播间里，泪珠特写缓缓滑落，母带心跳重合',
        shotScale: 'MS',
        fovDeg: 47,
        cameraMovement: '固定机位',
        lighting: '2800K 台灯',
        audioNotes: '低鸣BGM垫底',
        linkedAssetIds: ['loc-1', 'chr-1'],
        minimaxH3PromptEn:
          'subject_definitions:\n<Subject 1> from <Picture 1>.\n\nsummary: [Ref2VA] A 4.00s shot.\n\ndetailed_description: [Shot 1] Sad expression in room.\n\noverall_soundscape: Ambient rain.\n\nnon_diegetic_music: slow cello',
      },
    ],
  });
  assert.ok(drafts[0].normalizationWarnings?.some((w) => w.includes('P2 拦截')));
  assert.ok(drafts[0].normalizationWarnings?.some((w) => w.includes('P3 拦截')));
  assert.ok(drafts[0].normalizationWarnings?.some((w) => w.includes('D3 俗套意象拦截')));
  assert.ok(drafts[0].normalizationWarnings?.some((w) => w.includes('D2 锁定表拦截')));
  assert.ok(drafts[0].minimaxH3PromptEn?.endsWith('non_diegetic_music: N/A'));
});

test('runEpisodeStoryboardBatch runs scenes concurrently and preserves scene order & shot numbering', async () => {
  const drama = getCartridgeById('skill-drama-package')!;
  const makeScene = (id: string, order: number, title: string) => ({
    id,
    order,
    title,
    locationAssetId: 'loc-1',
    intExt: '内景' as const,
    timeOfDay: '夜',
    weather: '晴',
    lightingNote: '冷光',
    dramaticGoal: '推进剧情',
    spatialLayout: '长桌居中',
    scriptSegment: `${title} 正文`,
    referencedAssetIds: ['loc-1'],
  });
  const prepared = {
    id: 'proj-concurrent',
    schemaVersion: '1.1',
    cartridgeId: drama.manifest.id,
    cartridgeVersion: drama.manifest.version,
    title: '并发测试',
    englishTitle: 'Concurrent',
    synopsis: '测试',
    targetDurationSec: 60,
    aspectRatio: '16:9',
    status: '筹备中',
    currentStage: 'director_storyboard',
    activeEpisodeId: 'EP-01',
    createdAt: '2026-12-01T00:00:00Z',
    updatedAt: '2026-12-01T00:00:00Z',
    routingSheet: { lightingDirection: '冷光', activeVetoes: [] },
    visualConstitution: {
      colorScript: '冷暖',
      lightingRules: '2800K',
      cameraRules: '单运镜',
      visualGrammar: '写实',
      colorTempSpec: '2800K',
      focalLengthSpec: '47°',
      lightingRatio: '4:1',
      continuityRules: '连贯',
      coreTheme: '测试',
      toneAndPacing: '稳',
      locked: false,
      keyDecisions: [],
    },
    assets: [
      { id: 'loc-1', code: 'LOC-01', name: '房间', type: 'location', summary: '房间', attributes: {}, status: '已定版' },
    ],
    characterProfiles: [],
    episodes: [
      {
        id: 'EP-01',
        title: '第一集',
        order: 1,
        scenes: [
          makeScene('SC-01', 1, '第一场'),
          makeScene('SC-02', 2, '第二场'),
          makeScene('SC-03', 3, '第三场'),
        ],
        shots: [],
        castAssetIds: [],
      },
    ],
    memory: { facts: [], appearances: [], unconfirmedCount: 0 },
    checkpoints: [],
    checkpointHistory: [],
    activityLog: [],
    qaIssues: [],
    typeExtensions: {},
  } as unknown as Project;

  let inFlight = 0;
  let maxInFlight = 0;
  const delays: Record<string, number> = { 'SC-01': 35, 'SC-02': 15, 'SC-03': 5 };

  const res = await runEpisodeStoryboardBatch({
    project: prepared,
    episodeId: 'EP-01',
    cartridge: drama,
    concurrency: 3,
    requestShots: async ({ scene }) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((r) => setTimeout(r, delays[scene.id] ?? 10));
      inFlight -= 1;
      return {
        episodeId: 'EP-01',
        sceneId: scene.id,
        summary: `${scene.id} ok`,
        model: 'mock',
        createdAt: new Date().toISOString(),
        shots: [
          {
            title: `${scene.id}-镜头`,
            narrativeGroupId: `grp-${scene.id}`,
            narrativePurpose: '推进',
            performance: '动作',
            action: '动作',
            emotion: '平稳',
            shotScale: 'MS',
            fovDeg: 47,
            cameraPosition: '正面',
            cameraAngle: '平视',
            cameraMovement: '固定机位',
            composition: '三分法',
            subjectPlacement: '居中',
            spatialRelation: '正面',
            axisSide: 'A侧（标准轴线内）',
            eyelineDirection: '向画面右侧',
            lighting: '自然光',
            colorPalette: '中性',
            visualStyle: '写实',
            inPoint: '起',
            outPoint: '落',
            durationSec: 4,
            editTransition: '切',
            continuityNotes: '无',
            dialogue: '',
            audioNotes: '环境音',
            linkedAssetIds: ['loc-1'],
            minimaxH3PromptEn:
              'subject_definitions:\nnone\n\nsummary: [Ref2VA] A 4.00s shot.\n\ndetailed_description: [Shot 1] Quiet frame.\n\noverall_soundscape: Ambient.\n\nnon_diegetic_music: N/A',
          },
        ],
      };
    },
  });

  assert.equal(maxInFlight, 3);
  const outEp = res.project.episodes[0];
  assert.deepEqual(
    outEp.shots.map((s) => s.sceneId),
    ['SC-01', 'SC-02', 'SC-03']
  );
  assert.deepEqual(
    outEp.shots.map((s) => s.order),
    [1, 2, 3]
  );
  assert.deepEqual(
    outEp.shots.map((s) => s.code),
    ['S01-SH01', 'S02-SH02', 'S03-SH03']
  );
  assert.ok(
    outEp.shots[2].promptVersions[0].providerPromptsEn?.minimax_h3?.prompt.includes('[Shot 1]')
  );
});

test('requestAIShotStoryboard skips fetching reference images when provider is agy', async () => {
  const drama = getCartridgeById('skill-drama-package')!;
  const sc = {
    id: 'SC-01',
    order: 1,
    title: '第一场',
    locationAssetId: 'loc-1',
    intExt: '内景' as const,
    timeOfDay: '夜',
    weather: '晴',
    lightingNote: '冷光',
    dramaticGoal: '推进',
    spatialLayout: '长桌',
    scriptSegment: '正文',
    referencedAssetIds: ['loc-1'],
  };
  const withImgProject = {
    id: 'proj-agy-skip',
    title: '跳过图测试',
    aspectRatio: '16:9',
    visualConstitution: {
      colorScript: '冷暖',
      lightingRules: '2800K',
      cameraRules: '单运镜',
      visualGrammar: '写实',
      colorTempSpec: '2800K',
      focalLengthSpec: '47°',
      lightingRatio: '4:1',
      continuityRules: '连贯',
      coreTheme: '测试',
      toneAndPacing: '稳',
      locked: false,
      keyDecisions: [],
    },
    routingSheet: { activeVetoes: [] },
    assets: [
      {
        id: 'loc-1',
        code: 'LOC-01',
        name: '房间',
        type: 'location',
        summary: '房间',
        attributes: {},
        status: '已定版',
        referenceImageUrl: 'https://example.com/ref-asset.png',
      },
    ],
    characterProfiles: [],
    episodes: [{ id: 'EP-01', title: '第一集', order: 1, scenes: [sc], shots: [], castAssetIds: [] }],
    memory: { facts: [], appearances: [], unconfirmedCount: 0 },
  } as unknown as Project;

  const origFetch = globalThis.fetch;
  const fetchedUrls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input.toString();
    fetchedUrls.push(url);
    if (url === '/api/generate/shots') {
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      assert.equal(body.groundingImages, undefined);
      return new Response(
        JSON.stringify({
          provider: 'agy',
          model: 'gemini-2.5-flash',
          createdAt: new Date().toISOString(),
          proposal: { summary: 'ok', shots: [] },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    throw new Error(`Unexpected image fetch for agy: ${url}`);
  }) as typeof fetch;

  try {
    await requestAIShotStoryboard({
      project: withImgProject,
      episode: withImgProject.episodes[0],
      scene: sc,
      cartridge: drama,
      aiConfig: { provider: 'agy', model: 'gemini-2.5-flash' },
    });
    assert.deepEqual(fetchedUrls, ['/api/generate/shots']);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('dialogue preservation: S5 keeps normal narrative dialogue, supports alias/array, and H3 fallback includes dialogue', () => {
  const drama = getCartridgeById('skill-drama-package')!;
  const sc = {
    id: 'SC-01',
    order: 1,
    title: '初见',
    locationAssetId: 'loc-1',
    intExt: '内景' as const,
    timeOfDay: '夜',
    weather: '雨',
    lightingNote: '2800K 台灯',
    dramaticGoal: '两人初次交锋',
    spatialLayout: '木桌居中',
    scriptSegment: '林晚推开木门拿起手机，冷冷看着陈默说：“你看这个手机，昨晚是谁给你打的电话？”',
    referencedAssetIds: ['loc-1'],
  };
  const proj = {
    id: 'proj-dialogue-keep',
    title: '对白保留测试',
    aspectRatio: '16:9',
    visualConstitution: {
      colorScript: '冷暖',
      lightingRules: '2800K',
      cameraRules: '单运镜',
      visualGrammar: '写实',
      colorTempSpec: '2800K',
      focalLengthSpec: '47°',
      lightingRatio: '4:1',
      continuityRules: '连贯',
      coreTheme: '测试',
      toneAndPacing: '稳',
      locked: false,
      keyDecisions: [],
    },
    routingSheet: { lightingDirection: '2800K', activeVetoes: [] },
    assets: [
      { id: 'loc-1', code: 'LOC-01', name: 'Studio', type: 'location', summary: 'Dark studio', attributes: {}, status: '已定版' },
    ],
    characterProfiles: [],
    episodes: [{ id: 'EP-01', title: '第一集', order: 1, scenes: [sc], shots: [], castAssetIds: [] }],
    memory: { facts: [], appearances: [], unconfirmedCount: 0 },
  } as unknown as Project;

  const drafts = normalizeAIShotDrafts({
    scene: sc,
    project: proj,
    validAssetIds: new Set(['loc-1']),
    cartridge: drama,
    rawShots: [
      {
        title: '初见质问',
        action: '林晚推开木门，拿起桌上的手机看向陈默',
        shotScale: 'MCU',
        fovDeg: 29,
        cameraMovement: '固定机位',
        dialogue: '你看这个手机，昨晚是谁给你打的电话？',
        linkedAssetIds: ['loc-1'],
      },
      {
        title: '别名数组兼容',
        action: '陈默低头回避视线',
        shotScale: 'CU',
        fovDeg: 18,
        cameraMovement: '固定机位',
        dialog: ['我没接。', '那不是我打的。'],
        linkedAssetIds: ['loc-1'],
      },
    ],
  });

  assert.equal(drafts[0].dialogue, '你看这个手机，昨晚是谁给你打的电话？');
  assert.equal(drafts[1].dialogue, '我没接。 / 那不是我打的。');

  const h3Fallback = compileMinimaxH3Prompt({
    project: proj,
    episode: proj.episodes[0],
    shot: {
      ...drafts[0],
      id: 'sh-1',
      code: 'S01-SH01',
      sceneId: 'SC-01',
      order: 1,
      status: '规划中',
      promptVersions: [],
      activePromptVersion: 1,
      action: 'Lin Wan opens the wooden door and picks up the phone',
      performance: 'steady gaze',
      spatialRelation: 'center frame',
      composition: 'rule of thirds',
      subjectPlacement: 'center',
      cameraPosition: 'front',
      cameraAngle: 'eye level',
      lighting: '2800K lamp',
      colorPalette: 'warm amber',
    } as unknown as Shot,
    cartridge: drama,
  });
  assert.ok(h3Fallback.includes('<d>[Chinese] 你看这个手机，昨晚是谁给你打的电话？</d>'));
  assert.equal(hasUntranslatedH3Chinese(h3Fallback), false);
});

test('translateShotsToMinimaxH3En discards responses that still contain untranslated Chinese', async () => {
  const shot: Shot = {
    id: 'sh-zh-check',
    code: 'S01-SH01',
    sceneId: 'SC-01',
    order: 1,
    title: '夜航便利店',
    narrativePurpose: '建立空间',
    performance: '平静擦拭柜台',
    action: '顾言擦拭浅灰柜台',
    emotion: '克制',
    shotScale: 'MCU',
    cameraPosition: '柜台外侧',
    cameraAngle: '平视略向下',
    cameraMovement: '固定机位',
    composition: '三分法',
    subjectPlacement: '左侧三分之一',
    spatialRelation: '顾言站在柜台内侧',
    axisSide: 'A侧（标准轴线内）',
    eyelineDirection: '向画面右侧',
    lighting: '5600K冷白顶灯',
    colorPalette: '冷白与暖米色',
    visualStyle: '实拍',
    inPoint: '手落台面',
    outPoint: '折好抹布',
    durationSec: 3,
    editTransition: '硬切',
    continuityNotes: '',
    dialogue: '',
    audioNotes: '液体轻沸',
    linkedAssetIds: [],
    status: '规划中',
    promptVersions: [
      {
        id: 'pv-1',
        version: 1,
        createdAt: '2026-01-01T00:00:00Z',
        author: 'test',
        note: 'init',
        sourceHash: 'hash-1',
        isManualOverride: false,
        masterPrompt: 'test',
        negativeConstraints: '',
        continuityConstraints: '',
      },
    ],
    activePromptVersion: 1,
  } as unknown as Shot;
  const proj = {
    id: 'proj-h3-tr',
    title: '测试',
    synopsis: '',
    aspectRatio: '16:9',
    assets: [],
    episodes: [
      {
        id: 'ep-1',
        number: 1,
        title: '第一集',
        scenes: [{ id: 'SC-01', code: 'SC-01', title: '夜航便利店', summary: '', location: '便利店', timeOfDay: '夜', linkedAssetIds: [] }],
        shots: [shot],
        takes: [],
      },
    ],
  } as unknown as Project;

  const origFetch = globalThis.fetch;
  try {
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          provider: 'mock',
          model: 'mock-h3',
          items: [
            {
              shotId: 'sh-zh-check',
              prompt:
                'integrated_multimodal_description: [Shot 1] 顾言站在柜台内侧擦拭台面。\n\noverall_soundscape: Quiet room.\n\nnon_diegetic_music: N/A',
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )) as typeof fetch;

    const dirty = await translateShotsToMinimaxH3En({
      project: proj,
      episode: proj.episodes[0],
      shots: [shot],
    });
    assert.equal(dirty.translations['sh-zh-check'], undefined);

    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          provider: 'mock',
          model: 'mock-h3',
          items: [
            {
              shotId: 'sh-zh-check',
              prompt:
                'integrated_multimodal_description: [Shot 1] Live-action physical photography, 29 deg FOV MCU framing. Gu Yan wipes the pale grey counter slowly.\n\noverall_soundscape: Gentle simmering broth and soft cloth friction.\n\nnon_diegetic_music: N/A',
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )) as typeof fetch;

    const clean = await translateShotsToMinimaxH3En({
      project: proj,
      episode: proj.episodes[0],
      shots: [shot],
    });
    assert.ok(clean.translations['sh-zh-check']);
    assert.equal(hasUntranslatedH3Chinese(clean.translations['sh-zh-check'].prompt), false);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('H3 root-cause hygiene: compiles Chinese asset names to <Subject N> without dropping H3 and preserves <d> Chinese dialogue', () => {
  const drama = getCartridgeById('skill-drama-package')!;
  const proj = {
    id: 'proj-h3-root',
    title: '夜航便利店',
    synopsis: '深夜便利店对话',
    aspectRatio: '16:9',
    visualConstitution: { visualGrammar: '实拍', colorScript: '冷白与暖米色' },
    routingSheet: { lightingDirection: '5600K冷白顶灯' },
    assets: [
      { id: 'A-CHR', code: 'CHR-01', name: '顾言', type: 'character', summary: '夜间店员' },
      { id: 'A-LOC', code: 'LOC-01', name: '夜航便利店', type: 'location', summary: '深夜便利店' },
    ],
    episodes: [
      {
        id: 'ep-1',
        number: 1,
        title: '第一集',
        scenes: [
          {
            id: 'SC-01',
            code: 'SC-01',
            title: '夜航便利店',
            summary: '',
            location: '便利店',
            timeOfDay: '夜',
            scriptSegment: '顾言站在柜台后低声问：「要哪一格？」',
            linkedAssetIds: ['A-CHR', 'A-LOC'],
          },
        ],
        shots: [],
        takes: [],
      },
    ],
  } as unknown as Project;

  const drafts = normalizeAIShotDrafts({
    project: proj,
    episode: proj.episodes[0],
    scene: proj.episodes[0].scenes[0],
    validAssetIds: new Set(['A-CHR', 'A-LOC']),
    cartridge: drama,
    rawShots: [
      {
        title: '柜台问询',
        action: '顾言擦拭柜台并抬眼看向顾客',
        performance: '肩背平直，视线落向第一格',
        shotScale: 'MCU',
        durationSec: 4,
        linkedAssetIds: ['A-CHR', 'A-LOC'],
        // Intentionally omit `dialogue` and leave Chinese asset names in minimaxH3PromptEn
        minimaxH3PromptEn: [
          'subject_definitions:',
          '<Subject 1> is 顾言 in <Picture 1>.',
          '<Subject 2> is 夜航便利店 in <Picture 2>.',
          '',
          'summary: [reference generation] A 4.00s live-action 29 deg FOV MCU shot.',
          '',
          'retention_analysis:',
          '<Subject 1> (appears in [Shot 1]): fully_preserved - face and shirt.',
          '<Subject 2> (appears in [Shot 1]): fully_preserved - counter and shelving.',
          '',
          'detailed_description:',
          'The target video uses a live-action physical photography style with 29 deg FOV framing.',
          '[Shot 1] Inside 夜航便利店, 顾言 (S1) pauses his hand on the counter and asks softly: <d>[Chinese] 要哪一格？</d>',
          '',
          'overall_soundscape: Gentle broth simmering and soft hum of fluorescent tubes.',
          '',
          'non_diegetic_music: N/A',
        ].join('\n'),
      },
    ],
  });

  assert.equal(drafts.length, 1);
  assert.equal(drafts[0].dialogue, '要哪一格？');
  assert.ok(drafts[0].minimaxH3PromptEn, 'H3 prompt should not be discarded when Chinese asset names can be compiled to <Subject N>');
  assert.ok(drafts[0].minimaxH3PromptEn!.includes('<d>[Chinese] 要哪一格？</d>'));
  assert.equal(hasUntranslatedH3Chinese(drafts[0].minimaxH3PromptEn!), false);

  // Even when shot.dialogue is empty, compileMinimaxH3Prompt must not wipe out existing <d> Chinese dialogue
  const emptyDlgShot = {
    id: 'sh-keep-d',
    code: 'S01-SH01',
    sceneId: 'SC-01',
    order: 1,
    title: '保留对白',
    action: 'counter action',
    performance: 'steady gaze',
    shotScale: 'MCU',
    cameraPosition: 'front',
    cameraAngle: 'eye level',
    cameraMovement: '固定机位',
    composition: 'center',
    subjectPlacement: 'center',
    spatialRelation: 'counter',
    axisSide: 'A侧（标准轴线内）',
    eyelineDirection: '向画面右侧',
    lighting: '5600K',
    colorPalette: 'cool white',
    visualStyle: 'live-action',
    inPoint: 'hand',
    outPoint: 'hold',
    durationSec: 4,
    editTransition: 'cut',
    continuityNotes: '',
    dialogue: '',
    linkedAssetIds: ['A-CHR', 'A-LOC'],
    status: '规划中',
    promptVersions: [],
    activePromptVersion: 1,
  } as unknown as Shot;

  const compiledKeepD = compileMinimaxH3Prompt({
    project: proj,
    episode: proj.episodes[0],
    shot: emptyDlgShot,
    cartridge: drama,
    rawLlmH3Prompt: drafts[0].minimaxH3PromptEn,
  });
  assert.ok(compiledKeepD.includes('<d>[Chinese] 要哪一格？</d>'));
  assert.equal(hasUntranslatedH3Chinese(compiledKeepD), false);
});

