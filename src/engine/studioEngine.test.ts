import test from 'node:test';
import assert from 'node:assert/strict';
import { createSeedProjects } from '../data/seedProjects';
import { applyConfirmedQAFix, runProductionQA } from './qaEngine';
import {
  computePromptDiff,
  evaluatePromptCompleteness,
  getActivePromptVersion,
  synthesizeMasterPrompt,
} from './promptEngine';
import { getProviderAdapter } from '../providers/providerRegistry';
import {
  exportProjectToJSON,
  exportProjectToMarkdown,
  parseImportedProjectJSON,
} from './exportEngine';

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
