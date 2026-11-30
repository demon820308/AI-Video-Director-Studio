import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildJsonFormatDirective,
  DEFAULT_LLM_STORE,
  isLlmConfigured,
  normalizeLlmStore,
  normalizeSkillProposal,
  parseJsonObject,
} from './llmClient';

test('parseJsonObject handles plain JSON, fenced markdown, and prose-wrapped JSON blocks', () => {
  const plain = parseJsonObject<{ summary: string }>('{"summary":"done"}');
  assert.equal(plain?.summary, 'done');

  const fenced = parseJsonObject<{ issues: { title: string }[] }>(
    '以下是分析结果：\n```json\n{"issues":[{"title":"axis"}]}\n```\n请查收。'
  );
  assert.equal(fenced?.issues[0].title, 'axis');

  const proseWrapped = parseJsonObject<{ summary: string }>('说明：{"summary":"ok"} 结束');
  assert.equal(proseWrapped?.summary, 'ok');

  assert.equal(parseJsonObject('not json'), null);
});

test('normalizeSkillProposal unwraps nested summary objects cleanly into flat strings', () => {
  const nested = JSON.stringify({
    summary: {
      project: '雨夜电台',
      overallVerdict: '可进入分场细化，但结局停格镜头仍需决策。',
      strengths: ['2.39:1画幅统一', 'VU表针设计克制'],
    },
    recommendations: [{ title: '锁定结局', detail: '确认是否补拍 2 秒双人定格' }],
    continuityWarnings: ['dec-03 仍待决策'],
  });

  const normalized = normalizeSkillProposal(nested, nested, {
    id: 'director',
    name: '导演分析 Skill',
  });
  assert.equal(normalized.summary, '可进入分场细化，但结局停格镜头仍需决策。');
  assert.ok(normalized.rationale.includes('2.39:1画幅统一'));
  assert.equal(normalized.recommendations.length, 1);
  assert.equal(normalized.continuityWarnings[0], 'dec-03 仍待决策');
});

test('normalizeLlmStore migrates legacy single config and preserves multi-profile store', () => {
  const migrated = normalizeLlmStore({
    provider: 'anthropic',
    baseUrl: 'https://api.minimaxi.com/anthropic/v1',
    apiKey: 'sk-mm',
    model: 'MiniMax-M2.5',
  });
  assert.equal(migrated.profiles.length, 1);
  assert.equal(migrated.profiles[0].vendor, 'MiniMax');
  assert.equal(migrated.profiles[0].protocol, 'anthropic');
  assert.equal(migrated.profiles[0].model, 'MiniMax-M2.5');
  assert.equal(migrated.activeProfileId, migrated.profiles[0].id);

  assert.equal(isLlmConfigured(DEFAULT_LLM_STORE, null, false), false);
  assert.equal(isLlmConfigured(DEFAULT_LLM_STORE, null, true), true);
});

test('buildJsonFormatDirective renders nested array item keys for desktop schemas', () => {
  const directive = buildJsonFormatDirective({
    type: 'object',
    properties: {
      summary: { type: 'string' },
      scenes: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            title: { type: 'string' },
            dramaticGoal: { type: 'string' },
            scriptSegment: { type: 'string' },
          },
        },
      },
    },
  });
  assert.ok(directive.includes('"title": "<string>"'));
  assert.ok(directive.includes('"dramaticGoal": "<string>"'));
  assert.ok(directive.includes('"scriptSegment": "<string>"'));
});
