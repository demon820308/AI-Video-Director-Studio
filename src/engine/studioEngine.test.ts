import test from 'node:test';
import assert from 'node:assert/strict';
import type { Project } from '../types/studio';
import { createSeedProjects } from '../data/seedProjects';
import { applyConfirmedQAFix, runProductionQA } from './qaEngine';
import {
  computePromptDiff,
  evaluatePromptCompleteness,
  getActivePromptVersion,
  isPromptStale,
  synthesizeMasterPrompt,
} from './promptEngine';
import { getProviderAdapter } from '../providers/providerRegistry';
import {
  exportProjectToJSON,
  exportProjectToMarkdown,
  parseImportedProjectJSON,
} from './exportEngine';
import {
  applyGeneratedPreviewToProject,
  buildStudioGenerationPrompt,
  computeSceneCountBudget,
  computeSceneShotBudget,
  decodeScriptBytes,
  hasUploadedScriptDraft,
  normalizeGeneratedAssets,
  normalizeGeneratedBible,
  normalizeGeneratedShots,
  normalizeGeneratedStoryScenes,
  parseScenesFromScriptDraft,
  resolveEffectiveScreenMap,
} from './studioGeneration';
import { getNextStepAction } from '../components/NextStepGuide';

test('QA engine detects seeded continuity, wardrobe, axis, prompt, and unresolved decision issues', () => {
  const [project] = createSeedProjects();
  const issues = runProductionQA(project);
  const categories = new Set(issues.map((i) => i.category));

  assert.ok(categories.has('character_wardrobe_conflict'), 'Should flag wardrobe color conflict on S02-SH01');
  assert.ok(categories.has('axis_eyeline_issue'), 'Should flag 180-degree axis flip on S02-SH02');
  assert.ok(categories.has('prompt_incomplete'), 'Should flag incomplete prompt on S03-SH01');
  assert.ok(categories.has('unresolved_decision'), 'Should flag pending Bible decision');
});

test('Human-confirmed QA fix resolves axis flip and wardrobe conflict cleanly', () => {
  const [project] = createSeedProjects();
  const axisIssue = project.qaIssues.find((i) => i.category === 'axis_eyeline_issue');
  assert.ok(axisIssue, 'Expected axis issue in seed project');

  const fixedAxis = applyConfirmedQAFix(project, axisIssue.id);
  const remainingAxis = fixedAxis.qaIssues.filter((i) => i.category === 'axis_eyeline_issue');
  assert.equal(remainingAxis.length, 0, 'Axis issue should be resolved after confirmation');
  assert.ok(
    fixedAxis.activityLog[0].summary.includes('已确认并应用 QA 修复'),
    'Activity log should record confirmed QA fix'
  );

  const wardrobeIssue = fixedAxis.qaIssues.find((i) => i.category === 'character_wardrobe_conflict');
  assert.ok(wardrobeIssue, 'Expected wardrobe conflict in seed project');
  const fixedWardrobe = applyConfirmedQAFix(fixedAxis, wardrobeIssue.id);
  const remainingWardrobe = fixedWardrobe.qaIssues.filter(
    (i) => i.category === 'character_wardrobe_conflict'
  );
  assert.equal(remainingWardrobe.length, 0, 'Wardrobe conflict should resolve cleanly to 0');
});

test('QA engine detects missing asset ref, lighting contradiction, action continuity break, and shot contradiction', () => {
  const [base] = createSeedProjects();
  const mutated = {
    ...base,
    shots: base.shots.map((s, idx) => {
      if (idx === 0) {
        return {
          ...s,
          linkedAssetIds: ['non-existent-asset'],
          lighting: '正午阳光直射，天空晴朗',
          cameraMovement: '固定机位' as const,
          action: '林深摘下耳机放在桌上，高速跟拍冲出走廊',
          outPoint: '00:07 摘下耳机',
        };
      }
      if (idx === 1) {
        return {
          ...s,
          action: '林深依然戴着耳机在桌上检查磁带',
          inPoint: '00:07 戴着耳机',
        };
      }
      return s;
    }),
  };

  const issues = runProductionQA(mutated);
  const categories = new Set(issues.map((i) => i.category));

  assert.ok(categories.has('missing_asset_ref'));
  assert.ok(categories.has('scene_spatial_conflict'));
  assert.ok(categories.has('shot_contradiction'));
  assert.ok(categories.has('action_continuity_break'));
});

test('Prompt synthesis meets all completeness rules and Provider Adapter never mutates assets', () => {
  const [project] = createSeedProjects();
  const draftShot = project.shots.find((s) => s.code === 'S03-SH01')!;
  const beforeReport = evaluatePromptCompleteness(draftShot, getActivePromptVersion(draftShot));
  assert.ok(beforeReport.passedCount < beforeReport.totalCount);

  const synthesized = synthesizeMasterPrompt(project, draftShot);
  const afterReport = evaluatePromptCompleteness(draftShot, {
    id: 'pv-test',
    version: 2,
    createdAt: new Date().toISOString(),
    author: 'tester',
    note: 'synthesized',
    ...synthesized,
  });
  assert.equal(afterReport.passedCount, afterReport.totalCount);

  const originalAssetsSnapshot = JSON.stringify(project.assets);
  const adapter = getProviderAdapter('mock_cinema_gen_v1');
  const adapted = adapter.adaptPrompt({
    project,
    shot: draftShot,
    ...synthesized,
  });

  assert.ok(adapted.adaptedPrompt.includes('[CAMERA]'));
  assert.equal(
    JSON.stringify(project.assets),
    originalAssetsSnapshot,
    'Provider Adapter must never mutate project asset specifications'
  );
});

test('Prompt diff highlights added and removed lines cleanly', () => {
  const diff = computePromptDiff('Line A\nOld Line', 'Line A\nNew Line');
  assert.equal(diff.some((d) => d.type === 'same' && d.text === 'Line A'), true);
  assert.equal(diff.some((d) => d.type === 'removed' && d.text === 'Old Line'), true);
  assert.equal(diff.some((d) => d.type === 'added' && d.text === 'New Line'), true);
});

test('Markdown and JSON export/import round-trip preserves project structure', () => {
  const [project] = createSeedProjects();
  const md = exportProjectToMarkdown(project, 'universal');
  assert.ok(md.includes('# 雨夜电台'));
  assert.ok(md.includes('S01-SH01'));
  assert.ok(md.includes('Project Bible'));

  const jsonStr = exportProjectToJSON(project);
  const parsed = parseImportedProjectJSON(jsonStr);
  assert.equal(parsed.ok, true);
  if (parsed.ok) {
    assert.equal(parsed.project.id, project.id);
    assert.equal(parsed.project.shots.length, project.shots.length);
  }

  const invalid = parseImportedProjectJSON('{"broken": true}');
  assert.equal(invalid.ok, false);
});

test('Seedance 2.5, MiniMax H3, and First-Frame compilers generate valid prompts without mutating assets', () => {
  const [base] = createSeedProjects();
  const project = {
    ...base,
    assets: base.assets.map((a) =>
      a.type === 'location'
        ? { ...a, referenceAuthority: 'lighting_and_color_master' as const }
        : a
    ),
  };
  const shot = project.shots[0];
  const synthesized = synthesizeMasterPrompt(project, shot);
  const snapshot = JSON.stringify(project.assets);

  const seedance = getProviderAdapter('seedance_2_5').adaptPrompt({
    project,
    shot,
    ...synthesized,
  });
  assert.ok(seedance.adaptedPrompt.includes('[STYLE LOCK]'));
  assert.ok(seedance.adaptedPrompt.includes('光源权威块'));
  assert.ok(seedance.adaptedPrompt.includes('{{Image 1}}'));

  const h3 = getProviderAdapter('minimax_h3').adaptPrompt({
    project,
    shot,
    ...synthesized,
  });
  assert.ok(h3.adaptedPrompt.includes('overall_soundscape:'));
  assert.ok(h3.adaptedPrompt.includes('中文核对对照版'));

  const still = getProviderAdapter('first_frame_still').adaptPrompt({
    project,
    shot,
    ...synthesized,
  });
  assert.ok(still.adaptedPrompt.includes('静态定格首帧'));
  assert.equal(JSON.stringify(project.assets), snapshot);
});

test('QA engine detects model risk lexicon, NEGATIVE overload, and dual-state reference conflicts', () => {
  const [base] = createSeedProjects();
  const extraOpenProp = {
    ...base.assets[0],
    id: 'prop-box-open',
    code: 'PRP-OPEN',
    name: '木箱（开）',
    type: 'prop' as const,
    stateTag: '开启',
  };
  const extraClosedProp = {
    ...base.assets[0],
    id: 'prop-box-closed',
    code: 'PRP-CLOSED',
    name: '木箱（闭）',
    type: 'prop' as const,
    stateTag: '闭合',
  };

  const mutated = {
    ...base,
    assets: [...base.assets, extraOpenProp, extraClosedProp],
    shots: base.shots.map((s, idx) =>
      idx === 0
        ? {
            ...s,
            linkedAssetIds: [...s.linkedAssetIds, 'prop-box-open', 'prop-box-closed'],
            action: '年轻男孩抿嘴看向窗外',
            promptVersions: [
              {
                ...s.promptVersions[0],
                masterPrompt: '禁止出现第三人，画面保持稳定。',
                negativeConstraints: 'a，b，c，d，e，f，g，h，i',
              },
            ],
          }
        : s
    ),
  };

  const issues = runProductionQA(mutated);
  const ids = new Set(issues.map((i) => i.id));
  assert.ok(ids.has(`qa-age-risk-${mutated.shots[0].id}`));
  assert.ok(ids.has(`qa-defensive-body-${mutated.shots[0].id}`));
  assert.ok(ids.has(`qa-lip-press-${mutated.shots[0].id}`));
  assert.ok(ids.has(`qa-neg-overload-${mutated.shots[0].id}`));
  assert.ok(ids.has(`qa-dual-state-${mutated.shots[0].id}-开启-闭合`));
});

test('Structured AI generation pipeline populates fresh project from Bible to Shots with Prompts', () => {
  const seed = createSeedProjects()[0];
  let project: Project = {
    ...seed,
    id: 'proj-fresh',
    title: '深海信标',
    synopsis: '潜水员在海底废墟发现仍在运行的旧时代信标。',
    stage: 'brief_clarification',
    bible: {
      ...seed.bible,
      coreTheme: '待与导演 Skill 共同提炼核心主题。',
      colorScript: '主色调与辅助高光色待在视觉参考资产中锁定。',
      keyDecisions: [],
    },
    scenes: [
      {
        id: 'SC-01',
        order: 1,
        title: '开场主场景',
        locationAssetId: '',
        intExt: '内景' as const,
        timeOfDay: '夜',
        weather: '待定',
        lightingNote: '',
        dramaticGoal: '',
        spatialLayout: '',
        scriptSegment: '',
        referencedAssetIds: [],
      },
    ],
    assets: [],
    shots: [],
  };

  assert.equal(getNextStepAction(project, false).targetView, 'settings');
  assert.equal(getNextStepAction(project, true).generateKind, 'bible');

  const bibleData = normalizeGeneratedBible(
    {
      coreTheme: '孤独探索者与消逝文明的跨时空对话',
      toneAndPacing: '深海静谧长镜头开篇，发现信标后节奏收紧',
      visualGrammar: '大远景建立压迫感，特写锁定面罩呼吸',
      colorScript: '深海墨蓝与信标琥珀脉冲光',
      lightingRules: '仅靠头灯与信标自身发光照明',
      cameraRules: '缓慢推进与稳定定焦',
      continuityRules: '潜水服左侧肩灯始终保持破损贴片',
      keyDecisions: [{ topic: '信标光色', decision: '琥珀暖光', rationale: '与深海冷蓝形成对比' }],
    },
    project
  );
  project = applyGeneratedPreviewToProject(project, { kind: 'bible', data: bibleData });
  assert.equal(getNextStepAction(project, true).targetView, 'story');

  const storyData = normalizeGeneratedStoryScenes(
    {
      logline: '潜水员发现海底信标。',
      themeStatement: '记忆不会因深海而熄灭。',
      relations: [],
      beats: [{ act: '第一幕', title: '下潜', summary: '林潜入海底废墟' }],
      scenes: [
        {
          title: '深海废墟入口',
          intExt: '外景',
          timeOfDay: '深海永恒暗夜',
          weather: '暗流',
          lightingNote: '头灯冷白光',
          dramaticGoal: '发现信标微光',
          spatialLayout: '沉船龙骨在左，信标塔在右',
          scriptSegment: '林游过沉船龙骨，看见右侧微弱琥珀光。',
        },
      ],
    },
    project
  );
  project = applyGeneratedPreviewToProject(project, { kind: 'story_scenes', data: storyData });
  assert.equal(project.scenes.length, 1);
  assert.equal(project.scenes[0].title, '深海废墟入口');
  assert.equal(getNextStepAction(project, true).targetView, 'assets');

  const assetsData = normalizeGeneratedAssets(
    {
      assets: [
        { name: '林', type: 'character', summary: '身穿深灰旧式硬壳潜水服的勘探员', tags: ['主角'], attributes: {} },
        { name: '深海废墟入口', type: 'location', summary: '布满珊瑚与倾斜龙骨的海底遗址', tags: ['外景'], attributes: {} },
      ],
    },
    project
  );
  project = applyGeneratedPreviewToProject(project, { kind: 'assets', data: assetsData });
  assert.equal(project.assets.length, 2);
  assert.ok(project.assets[0].imagePrompt && project.assets[0].imagePrompt.includes('林'));
  assert.ok(
    project.assets[0].imagePrompt?.includes('#8a8a8a') &&
      project.assets[0].imagePrompt?.includes('幽灵模特') &&
      project.assets[0].imagePrompt?.includes('从领口到鞋履') &&
      !project.assets[0].imagePrompt?.includes('分割线') &&
      !project.assets[0].imagePrompt?.includes('砍头'),
    'Character asset prompt should follow yoyo-lira-nohead v2 full-body ghost-mannequin spec without negative trigger words'
  );
  assert.ok(project.scenes[0].locationAssetId);
  assert.equal(getNextStepAction(project, true).targetView, 'storyboard');

  const shotsData = normalizeGeneratedShots(
    {
      shots: [
        {
          title: '接近沉船龙骨',
          shotScale: 'WS',
          cameraMovement: '缓慢推轨',
          action: '林举起头灯照向沉船龙骨',
          durationSec: 5,
          linkedAssetNames: ['林', '深海废墟入口'],
        },
      ],
    },
    project
  );
  project = applyGeneratedPreviewToProject(project, {
    kind: 'storyboard_shots',
    sceneId: project.scenes[0].id,
    sceneTitle: project.scenes[0].title,
    data: shotsData,
  });
  assert.equal(project.shots.length, 1);
  assert.equal(project.shots[0].linkedAssetIds.length, 2);
  assert.ok(project.shots[0].promptVersions[0]?.masterPrompt.length > 10);

  const clamped = normalizeGeneratedShots(
    { shots: [{ title: '长动作镜头', durationSec: 20 }] },
    { ...project, maxClipDurationSec: 5 }
  );
  assert.equal(clamped.shots[0].durationSec, 5);

  const fallbackLinked = normalizeGeneratedShots(
    { shots: [{ title: '林检查深海废墟入口', action: '林举起头灯', durationSec: 4 }] },
    project
  );
  const appliedFallback = applyGeneratedPreviewToProject(project, {
    kind: 'storyboard_shots',
    sceneId: project.scenes[0].id,
    sceneTitle: project.scenes[0].title,
    data: fallbackLinked,
  });
  assert.ok(appliedFallback.shots[0].linkedAssetIds.length >= 2);
});

test('Root-cause governance: screenMap inheritance, scale-trimmed synthesis, staleness, and new QA guards', () => {
  const [base] = createSeedProjects();
  const sc1 = {
    ...base.scenes[0],
    id: 'SC-10',
    order: 10,
    locationAssetId: base.assets.find((a) => a.type === 'location')!.id,
    screenMap: { 林深: '画左' as const, 苏晚: '画右' as const },
  };
  const sc2 = {
    ...base.scenes[0],
    id: 'SC-11',
    order: 11,
    locationAssetId: sc1.locationAssetId,
    screenMap: undefined,
  };
  const ceramicProp = {
    ...base.assets[0],
    id: 'ast-ceramic-cup',
    code: 'PRP-CUP',
    name: '白色陶瓷手冲杯',
    type: 'prop' as const,
    summary: '白色亮釉陶瓷手冲杯',
    attributes: { 材质与款式: '白色亮釉陶瓷，无花纹' },
  };
  const project: Project = {
    ...base,
    assets: [...base.assets, ceramicProp],
    scenes: [...base.scenes, sc1, sc2],
  };

  // 1. Same-location scene inherits screenMap and generation prompt includes keySpec & screenMap
  assert.deepEqual(resolveEffectiveScreenMap(project, sc2), { 林深: '画左', 苏晚: '画右' });
  const genPrompt = buildStudioGenerationPrompt('storyboard_shots', project, sc2);
  assert.ok(genPrompt.prompt.includes('画面站位表'));
  assert.ok(genPrompt.prompt.includes('白色亮釉陶瓷'));
  assert.ok(genPrompt.systemInstruction.includes('无人物'));

  // 2. CU shot synthesis trims location asset, omits Bible continuityRules dump, omits eyeline for 无人物
  const cuShot = {
    ...base.shots[0],
    id: 'shot-cu-test',
    code: 'S11-SH01',
    sceneId: sc2.id,
    shotScale: 'CU' as const,
    eyelineDirection: '无人物' as const,
    subjectPlacement: '林深位于画面右侧',
    composition: '特写构图',
    action: '林深开口发问，窗外冷光照在玻璃杯沿',
    performance: '嘴唇轻动，没有察觉异常',
    audioPlan: undefined,
    linkedAssetIds: [sc1.locationAssetId, ceramicProp.id],
  };
  const compiled = synthesizeMasterPrompt(project, cuShot);
  assert.ok(!compiled.masterPrompt.includes('视线方向：'), '无人物 should omit eyeline');
  assert.equal(compiled.negativeConstraints, '', 'Synthesized prompt should contain no negative prompt');
  assert.ok(!compiled.continuityConstraints.includes(project.bible.continuityRules), 'Should not dump full Bible continuityRules');
  assert.ok(compiled.masterPrompt.includes('白色陶瓷手冲杯'));
  assert.ok(!compiled.masterPrompt.includes(base.assets.find((a) => a.id === sc1.locationAssetId)!.name), 'CU should omit location asset block');

  // 3. Stale prompt detection + QA rules (screenMap flip, silent dialogue, prop material conflict, negative body, fallback warning)
  const normalizedWarn = normalizeGeneratedShots(
    { shots: [{ title: '异常枚举', shotScale: 'INVALID', eyelineDirection: '乱填', durationSec: 4 }] },
    project
  );
  assert.ok((normalizedWarn.shots[0].normalizationWarnings?.length ?? 0) >= 2);

  const shotWithStale = {
    ...cuShot,
    normalizationWarnings: normalizedWarn.shots[0].normalizationWarnings,
    promptVersions: [
      {
        id: 'pv-stale',
        version: 1,
        createdAt: new Date().toISOString(),
        author: 'tester',
        note: 'old',
        ...compiled,
        masterPrompt: '手停在桌面，不碰触杯子，没有察觉门外的人。',
        sourceHash: 'outdated-hash',
      },
    ],
    activePromptVersion: 1,
  };
  const projectWithShot: Project = { ...project, shots: [...project.shots, shotWithStale] };
  assert.equal(isPromptStale(projectWithShot, shotWithStale, shotWithStale.promptVersions[0]), true);

  const issues = runProductionQA(projectWithShot);
  const ids = new Set(issues.map((i) => i.id));
  assert.ok(ids.has(`qa-screenmap-${shotWithStale.id}-林深`), 'Should detect cross-scene screenMap axis flip');
  assert.ok(ids.has(`qa-silent-dialogue-${shotWithStale.id}`), 'Should detect speaking cue without dialogue');
  assert.ok(ids.has(`qa-prop-material-${shotWithStale.id}-${ceramicProp.id}`), 'Should detect ceramic vs glass material conflict');
  assert.ok(ids.has(`qa-norm-fallback-${shotWithStale.id}`), 'Should surface normalization fallbacks');
  assert.ok(ids.has(`qa-prompt-stale-${shotWithStale.id}`), 'Should flag stale prompt');
  assert.ok(ids.has(`qa-defensive-body-${shotWithStale.id}`), 'Should detect expanded negative phrases');

  // 4. QA rebuild_prompt fix refreshes sourceHash and clears stale warning
  const rebuilt = applyConfirmedQAFix(projectWithShot, `qa-prompt-stale-${shotWithStale.id}`);
  assert.equal(
    rebuilt.qaIssues.some((i) => i.id === `qa-prompt-stale-${shotWithStale.id}`),
    false,
    'Rebuilding prompt should clear stale issue'
  );

  // 5. Dynamic scene & shot duration budget for short 30s commercial + QA total duration overflow check
  assert.deepEqual(computeSceneCountBudget(30), { min: 1, max: 3 });
  assert.deepEqual(computeSceneCountBudget(120), { min: 3, max: 6 });

  const adScenes = [1, 2, 3, 4].map((n) => ({ ...base.scenes[0], id: `SC-0${n}`, order: n }));
  const adProject: Project = {
    ...base,
    id: 'proj-ad-30s',
    targetDurationSec: 30,
    maxClipDurationSec: 10,
    scenes: adScenes,
    shots: [],
  };
  const adBudget = computeSceneShotBudget(adProject, adScenes[0]);
  assert.equal(adBudget.sceneBudgetSec, 8);
  assert.ok(adBudget.maxShots <= 2, '30s 4-scene ad should cap shots per scene to <=2');
  const adPrompt = buildStudioGenerationPrompt('storyboard_shots', adProject, adScenes[0]);
  assert.ok(adPrompt.prompt.includes('全片目标时长：30 秒'));
  assert.ok(adPrompt.prompt.includes('本场时长预算约 8 秒'));

  // Re-applying storyboard_shots for a scene must replace (not append) old shots and hard-cap to maxShots
  const bloatedPreview = normalizeGeneratedShots(
    {
      shots: [1, 2, 3, 4, 5].map((n) => ({
        title: `镜头${n}`,
        shotScale: 'MS',
        cameraMovement: '固定机位',
        action: `动作${n}`,
        durationSec: 4,
        linkedAssetNames: [],
      })),
    },
    adProject
  );
  const firstApply = applyGeneratedPreviewToProject(adProject, {
    kind: 'storyboard_shots',
    sceneId: 'SC-01',
    sceneTitle: adScenes[0].title,
    data: bloatedPreview,
  });
  assert.equal(firstApply.shots.length, 2, 'Should hard-cap SC-01 to maxShots=2');
  const secondApply = applyGeneratedPreviewToProject(firstApply, {
    kind: 'storyboard_shots',
    sceneId: 'SC-01',
    sceneTitle: adScenes[0].title,
    data: bloatedPreview,
  });
  assert.equal(secondApply.shots.length, 2, 'Re-generating SC-01 must replace old shots instead of stacking');

  const overflowAd: Project = {
    ...adProject,
    shots: Array.from({ length: 10 }, (_, i) => ({
      ...base.shots[0],
      id: `ad-sh-${i}`,
      code: `S01-SH0${i + 1}`,
      sceneId: 'SC-01',
      durationSec: 5,
    })),
  };
  const overflowIssues = runProductionQA(overflowAd);
  assert.ok(
    overflowIssues.some((i) => i.id === `qa-total-duration-${overflowAd.id}`),
    'QA should flag total shot duration exceeding 125% of targetDurationSec'
  );
});

test('Uploaded script parsing, binary guard, faithful breakdown vs genre/duration-aware free creation', () => {
  const [base] = createSeedProjects();

  // 1. Reject binary DOCX/PDF magic bytes cleanly and decode UTF-8 BOM text
  assert.throws(
    () => decodeScriptBytes(new Uint8Array([0x50, 0x4b, 0x03, 0x04]), 'demo.docx'),
    /纯文本/
  );
  const utf8WithBom = new TextEncoder().encode('\uFEFF第1场 钟表铺 内 清晨\n老周擦拭铜摆。\n\n第2场 石板巷 外 雨夜\n阿青撑黑伞停步。');
  const decoded = decodeScriptBytes(utf8WithBom, '雨夜钟声.txt');
  assert.equal(decoded.title, '雨夜钟声');
  assert.ok(!decoded.content.startsWith('\uFEFF'));

  // 2. Pre-split explicit scene headers into SC-01 / SC-02 with inferred intExt & timeOfDay
  const parsedScenes = parseScenesFromScriptDraft(decoded.content);
  assert.equal(parsedScenes.length, 2);
  assert.equal(parsedScenes[0].id, 'SC-01');
  assert.equal(parsedScenes[0].intExt, '内景');
  assert.equal(parsedScenes[0].timeOfDay, '清晨');
  assert.equal(parsedScenes[1].id, 'SC-02');
  assert.equal(parsedScenes[1].intExt, '外景');
  assert.equal(parsedScenes[1].weather, '雨');

  // 3. With uploaded script: faithful breakdown ("原文即法律") + preserve original scriptDraft after apply
  const withScript: Project = {
    ...base,
    synopsis: '老周与阿青的钟表铺往事',
    story: { ...base.story, scriptDraft: decoded.content },
    scenes: parsedScenes,
    shots: [],
  };
  assert.equal(hasUploadedScriptDraft(withScript), true);
  const scriptPrompt = buildStudioGenerationPrompt('story_scenes', withScript);
  assert.ok(scriptPrompt.systemInstruction.includes('原文即法律'));
  assert.ok(scriptPrompt.prompt.includes('老周擦拭铜摆'));

  const aiScenes = normalizeGeneratedStoryScenes(
    {
      logline: '钟表匠与访客的重逢',
      themeStatement: '时间记得承诺',
      relations: [],
      beats: [{ act: '第一幕', title: '开铺', summary: '老周擦铜摆' }],
      scenes: [
        {
          title: '钟表铺',
          intExt: '内景',
          timeOfDay: '清晨',
          weather: '晴',
          lightingNote: '侧窗晨光',
          dramaticGoal: '建立日常',
          spatialLayout: '柜台居中',
          scriptSegment: '老周擦拭铜摆。',
        },
      ],
    },
    withScript
  );
  const afterBreakdown = applyGeneratedPreviewToProject(withScript, {
    kind: 'story_scenes',
    data: aiScenes,
  });
  assert.equal(afterBreakdown.story.scriptDraft, decoded.content, 'Must never overwrite user uploaded scriptDraft');
  assert.equal(afterBreakdown.scenes.length, 1, 'Re-running breakdown on unshot draft should replace pre-split scenes cleanly');

  // 4. Without uploaded script: free creation guided by genre, targetDurationSec, and aspectRatio
  const ideaOnly: Project = {
    ...base,
    genre: '国风产品宣传片',
    targetDurationSec: 25,
    aspectRatio: '9:16',
    synopsis: '一盏青瓷茶杯在晨雾中注满热茶。',
    story: { ...base.story, scriptDraft: '' },
    scenes: [],
    shots: [],
  };
  assert.equal(hasUploadedScriptDraft(ideaOnly), false);
  const freePrompt = buildStudioGenerationPrompt('story_scenes', ideaOnly);
  assert.ok(freePrompt.systemInstruction.includes('大胆自由发挥'));
  assert.ok(freePrompt.prompt.includes('超短体量（25s'));
  assert.ok(freePrompt.prompt.includes('类型策略（国风产品宣传片）'));
  assert.ok(freePrompt.prompt.includes('9:16 竖屏'));
});

test('System optimization: referenceAuthority, fuzzy location binding, per-shot assetStates, CU face filter, audio in masterPrompt, and new QA guards', () => {
  const [base] = createSeedProjects();
  const projectWithScenes: Project = {
    ...base,
    assets: [],
    shots: [],
    scenes: [
      {
        ...base.scenes[0],
        id: 'SC-01',
        order: 1,
        title: '咖啡馆吧台·深夜',
        locationAssetId: '',
        spatialLayout: '狭长咖啡馆吧台',
        scriptSegment: '周衡擦杯，桌上有两只白瓷咖啡杯。',
      },
    ],
  };

  // 1. Assets apply sets referenceAuthority automatically and binds locationAssetId via noun overlap / single-location fallback
  const genAssets = normalizeGeneratedAssets(
    {
      assets: [
        {
          name: '周衡',
          type: 'character',
          summary: '28岁清瘦男性，深灰针织衫，黑色短发',
          shortAnchor: '28岁清瘦男性，深灰针织衫与机械表',
          attributes: { 外观特征: '略长脸形，偏瘦下颌，眼神沉静，黑色短发自然略乱' },
          tags: ['周衡'],
        },
        {
          name: '深夜狭长咖啡馆',
          type: 'location',
          summary: '沿街狭长咖啡馆',
          attributes: {},
          tags: ['咖啡馆'],
        },
        {
          name: '白瓷咖啡杯',
          type: 'prop',
          summary: '两只白瓷咖啡杯，盛放黑咖啡与拿铁，带热气与奶泡',
          attributes: { 材质: '白瓷、咖啡液体、奶泡与水汽' },
          tags: ['咖啡杯'],
        },
      ],
    },
    projectWithScenes
  );
  const afterAssets = applyGeneratedPreviewToProject(projectWithScenes, { kind: 'assets', data: genAssets });
  const charAsset = afterAssets.assets.find((a) => a.type === 'character')!;
  const locAsset = afterAssets.assets.find((a) => a.type === 'location')!;
  const propAsset = afterAssets.assets.find((a) => a.type === 'prop')!;

  assert.equal(charAsset.referenceAuthority, 'character_sheet_ignore_studio_bg');
  assert.equal(locAsset.referenceAuthority, 'lighting_and_color_master');
  assert.equal(propAsset.referenceAuthority, 'appearance_only');
  assert.equal(afterAssets.scenes[0].locationAssetId, locAsset.id, 'Should bind locationAssetId even when title and location name differ');

  // 2. Per-shot assetStates overrides static prop description; CU + 无人物 omits character face; masterPrompt includes audio & deduplicates placement; no '…' truncation
  const genShots = normalizeGeneratedShots(
    {
      shots: [
        {
          title: '空杯手部特写',
          shotScale: 'CU',
          cameraMovement: '固定机位',
          composition: '两只空杯位于画中，周衡的手从画左伸入',
          subjectPlacement: '周衡在画中',
          action: '周衡的手轻推空杯',
          performance: '指尖停顿',
          eyelineDirection: '无人物',
          durationSec: 4,
          dialogue: '',
          ambience: '雨声',
          sfx: '瓷杯轻响',
          linkedAssetNames: ['周衡', '白瓷咖啡杯', '深夜狭长咖啡馆'],
          assetStates: { 白瓷咖啡杯: '两只洗净空杯，无液体' },
        },
        {
          title: '双人对视',
          shotScale: 'MS',
          cameraMovement: '固定机位',
          composition: '周衡位于画中偏左，林夏位于画右',
          subjectPlacement: '周衡在画中',
          action: '两人沉默对视',
          performance: '克制平静',
          eyelineDirection: '双人对视',
          durationSec: 5,
          dialogue: '好，路上小心。',
          linkedAssetNames: ['周衡', '深夜狭长咖啡馆'],
        },
      ],
    },
    afterAssets
  );
  const afterShots = applyGeneratedPreviewToProject(afterAssets, {
    kind: 'storyboard_shots',
    sceneId: 'SC-01',
    sceneTitle: afterAssets.scenes[0].title,
    data: genShots,
  });

  const cuShot = afterShots.shots[0];
  const cuPrompt = cuShot.promptVersions[0].masterPrompt;
  assert.ok(cuPrompt.includes('本镜状态：两只洗净空杯'), 'Per-shot assetStates should override default prop description');
  assert.ok(!cuPrompt.includes('奶泡'), 'Overridden empty cup should not leak default foam/liquid');
  assert.ok(!cuPrompt.includes('略长脸形'), 'CU with 无人物 should omit character face appearance');
  assert.ok(cuPrompt.includes('【声音与对白】'), 'Universal masterPrompt should retain audioPlan');
  assert.ok(!cuPrompt.includes('…'), 'Clause-based trimming and shortAnchor should avoid ellipsis cuts');

  const msShot = afterShots.shots[1];
  assert.equal(msShot.eyelineDirection, '双人对视');
  assert.ok(!msShot.promptVersions[0].masterPrompt.includes('周衡在画中'), 'Should deduplicate redundant subjectPlacement when composition already specifies screen positions');
  assert.ok(msShot.promptVersions[0].masterPrompt.includes('对白：好，路上小心。'));

  // Seedance adapter picks up auto-assigned referenceAuthority and per-shot assetStates
  const seedance = getProviderAdapter('seedance_2_5').adaptPrompt({
    project: afterShots,
    shot: cuShot,
    masterPrompt: cuPrompt,
    negativeConstraints: '',
    continuityConstraints: '',
  });
  assert.ok(seedance.adaptedPrompt.includes('光源权威块'));
  assert.ok(seedance.adaptedPrompt.includes('两只洗净空杯'));

  // 3. New deterministic QA checks: dialogue density, action overload, CU face leak, prop state conflict, transition scale mismatch
  const badProject: Project = {
    ...afterShots,
    shots: [
      {
        ...cuShot,
        id: 'shot-qa-bad-1',
        code: 'S01-SH01',
        order: 1,
        durationSec: 3,
        action: '周衡擦净糖罐，收银机打印小票，随后他折起小票放进围裙口袋，再把第二只空杯摆到灯下',
        editTransition: '糖罐停稳后切至手部特写',
        audioPlan: { dialogue: '你家那盆绿萝，我当年寄养在楼下花店。老板说它三年前死了，这条街什么都留不住。' },
        promptVersions: [
          {
            ...cuShot.promptVersions[0],
            masterPrompt: '【锁定视觉资产】周衡（CHR-01，略长脸形，黑色短发）；白瓷咖啡杯（PRP-01，咖啡液体、奶泡与水汽）。',
          },
        ],
      },
      {
        ...msShot,
        id: 'shot-qa-bad-2',
        code: 'S01-SH02',
        order: 2,
        shotScale: 'WS',
      },
    ],
  };

  const qaIds = new Set(runProductionQA(badProject).map((i) => i.id));
  assert.ok(qaIds.has('qa-dialogue-density-shot-qa-bad-1'), 'Should catch dialogue speech-rate overload');
  assert.ok(qaIds.has('qa-action-overload-shot-qa-bad-1'), 'Should catch 3s multi-stage action overload');
  assert.ok(qaIds.has('qa-cu-face-leak-shot-qa-bad-1'), 'Should catch CU 无人物 face leakage');
  assert.ok(qaIds.has('qa-prop-state-conflict-shot-qa-bad-1'), 'Should catch empty cup vs hot liquid/foam conflict');
  assert.ok(qaIds.has('qa-transition-scale-shot-qa-bad-1'), 'Should catch transition-to-CU followed by WS');
});
