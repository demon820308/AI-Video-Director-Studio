import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_SHOT_IN_POINT,
  DEFAULT_SHOT_OUT_POINT,
  executeSceneWithRetry,
  materializeAssetsFromPrepDraft,
  normalizeAISceneBreakdownProposal,
  normalizeAIShotDrafts,
  normalizePrepAssetsDraft,
  runEpisodeStoryboardBatch,
} from './aiGeneratorClient';
import { getCartridgeById } from '../packages/cartridgeRegistry';
import type { Project } from '../types/studio';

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
