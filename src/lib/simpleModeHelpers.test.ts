import test from 'node:test';
import assert from 'node:assert/strict';
import {
  areAllAssetsGenerated,
  composePrepInput,
  decodeScriptBytes,
  getActiveShotVideoTake,
  isEpisodeStoryboardComplete,
  resolveSimpleStoryInputs,
  summarizeScriptSynopsis,
} from './simpleModeHelpers';
import { INITIAL_SEED_PROJECTS } from '../data/seedProjects';
import type { Episode } from '../types/studio';

test('decodeScriptBytes parses utf-8 text and rejects binary headers', () => {
  const utf8 = new TextEncoder().encode('# 第一场\n雨夜巷口，主角停下脚步。');
  const parsed = decodeScriptBytes(utf8, 'rainy_night.md');
  assert.equal(parsed.title, 'rainy_night');
  assert.ok(parsed.content.includes('雨夜巷口'));

  const pdfBytes = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d]);
  assert.throws(() => decodeScriptBytes(pdfBytes, 'script.pdf'));
});

test('summarizeScriptSynopsis strips markdown rules and truncates cleanly', () => {
  const summary = summarizeScriptSynopsis('---\n# 标题\n第一行剧情。\n第二行冲突。', 12);
  assert.ok(summary.length <= 13);
  assert.ok(summary.includes('标题'));
});

test('areAllAssetsGenerated checks reference image presence across assets', () => {
  const seed = structuredClone(INITIAL_SEED_PROJECTS[0]);
  seed.assets = seed.assets.map((a) => ({ ...a, referenceImageUrl: 'https://example.com/a.png' }));
  assert.equal(areAllAssetsGenerated(seed), true);

  seed.assets[0].referenceImageUrl = undefined;
  seed.assets[0].referenceStorageKey = undefined;
  assert.equal(areAllAssetsGenerated(seed), false);
});

test('isEpisodeStoryboardComplete verifies scene coverage and active prompts', () => {
  const ep = structuredClone(INITIAL_SEED_PROJECTS[0].episodes[0]) as Episode;
  assert.equal(isEpisodeStoryboardComplete(undefined), false);

  const hasAllScenes = ep.scenes.every((sc) => ep.shots.some((sh) => sh.sceneId === sc.id));
  if (hasAllScenes && ep.shots.length > 0) {
    assert.equal(isEpisodeStoryboardComplete(ep), true);
  }

  ep.shots = [];
  assert.equal(isEpisodeStoryboardComplete(ep), false);

  // Verify >12 scenes are all checked (no hardcoded 12-scene slice)
  const baseShot = structuredClone(INITIAL_SEED_PROJECTS[0].episodes[0].shots[0]);
  const fourteenScenes = Array.from({ length: 14 }, (_, idx) => ({
    ...ep.scenes[0],
    id: `SC-${idx + 1}`,
    order: idx + 1,
    title: `场次 ${idx + 1}`,
  }));
  ep.scenes = fourteenScenes;
  ep.shots = fourteenScenes.slice(0, 12).map((sc, idx) => ({
    ...baseShot,
    id: `sh-${idx + 1}`,
    sceneId: sc.id,
  }));
  assert.equal(isEpisodeStoryboardComplete(ep), false);

  ep.shots = fourteenScenes.map((sc, idx) => ({
    ...baseShot,
    id: `sh-${idx + 1}`,
    sceneId: sc.id,
  }));
  assert.equal(isEpisodeStoryboardComplete(ep), true);
});

test('getActiveShotVideoTake prefers selectedTakeNodeId and falls back to latest video take', () => {
  const ep = structuredClone(INITIAL_SEED_PROJECTS[0].episodes[0]) as Episode;
  const shot = ep.shots[0];
  ep.takes = [
    {
      id: 't1',
      shotId: shot.id,
      takeNumber: 1,
      providerId: 'universal',
      nodeId: 'node-1',
      videoUrl: 'https://example.com/v1.mp4',
      kind: 'video',
      mediaNote: '',
      axisObserved: 'A侧（标准轴线内）',
      eyelineObserved: '向画面左侧',
      paletteAligned: true,
      assetConsistent: true,
      reviewStatus: 'pending',
      createdAt: new Date().toISOString(),
    },
    {
      id: 't2',
      shotId: shot.id,
      takeNumber: 2,
      providerId: 'universal',
      nodeId: 'node-2',
      videoUrl: 'https://example.com/v2.mp4',
      kind: 'video',
      mediaNote: '',
      axisObserved: 'A侧（标准轴线内）',
      eyelineObserved: '向画面左侧',
      paletteAligned: true,
      assetConsistent: true,
      reviewStatus: 'pending',
      createdAt: new Date().toISOString(),
    },
  ];
  shot.selectedTakeNodeId = 'node-1';
  assert.equal(getActiveShotVideoTake(ep, shot)?.id, 't1');

  shot.selectedTakeNodeId = undefined;
  assert.equal(getActiveShotVideoTake(ep, shot)?.id, 't2');
});

test('resolveSimpleStoryInputs keeps synopsis and scriptDraft independent', () => {
  const onlySynopsis = resolveSimpleStoryInputs('短梗概', '');
  assert.deepEqual(onlySynopsis, { synopsis: '短梗概', scriptDraft: '' });

  const onlyScript = resolveSimpleStoryInputs('', '第一行\n第二行\n第三行');
  assert.equal(onlyScript.scriptDraft, '第一行\n第二行\n第三行');
  assert.ok(onlyScript.synopsis.includes('第一行'));

  const both = resolveSimpleStoryInputs('项目梗概', '本集详细剧本');
  assert.deepEqual(both, { synopsis: '项目梗概', scriptDraft: '本集详细剧本' });
});

test('composePrepInput preserves both synopsis and script when they differ', () => {
  const combined = composePrepInput('项目梗概', '本集剧本正文');
  assert.ok(combined.includes('项目梗概'));
  assert.ok(combined.includes('本集剧本正文'));
  assert.equal(composePrepInput('相同文本', '相同文本'), '相同文本');
  assert.equal(composePrepInput('仅梗概', ''), '仅梗概');
});
