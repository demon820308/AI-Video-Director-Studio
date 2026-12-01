import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildJsonFormatDirective,
  DEFAULT_LLM_STORE,
  formatTauriError,
  isLlmConfigured,
  LLM_CONFIG_STORAGE_KEY,
  normalizeLlmStore,
  normalizeSkillProposal,
  parseJsonObject,
  saveLlmStore,
  toTauriError,
  unwrapDesktopStructuredData,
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

test('saveLlmStore does not persist plaintext apiKey to browser localStorage', async () => {
  const storeMap = new Map<string, string>();
  const originalLocalStorage = (globalThis as { localStorage?: Storage }).localStorage;
  (globalThis as { localStorage?: Storage }).localStorage = {
    get length() {
      return storeMap.size;
    },
    clear() {
      storeMap.clear();
    },
    getItem(key: string) {
      return storeMap.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(storeMap.keys())[index] ?? null;
    },
    removeItem(key: string) {
      storeMap.delete(key);
    },
    setItem(key: string, value: string) {
      storeMap.set(key, value);
    },
  };

  try {
    await saveLlmStore({
      activeProfileId: 'p1',
      profiles: [
        {
          id: 'p1',
          name: 'MiniMax',
          vendor: 'MiniMax',
          protocol: 'anthropic',
          baseUrl: 'https://api.minimaxi.com/anthropic',
          apiKey: 'sk-ant-plaintext-must-not-touch-disk',
          model: 'MiniMax-M2.7',
        },
      ],
    });
    const persisted = storeMap.get(LLM_CONFIG_STORAGE_KEY) ?? '';
    assert.ok(!persisted.includes('sk-ant-plaintext-must-not-touch-disk'));
  } finally {
    if (originalLocalStorage) {
      (globalThis as { localStorage?: Storage }).localStorage = originalLocalStorage;
    } else {
      delete (globalThis as { localStorage?: Storage }).localStorage;
    }
  }
});

test('toTauriError wraps plain Rust string and object rejections as Error instances', () => {
  const fromStr = toTauriError('HTTP 429: rate limit exceeded', 'fallback');
  assert.ok(fromStr instanceof Error);
  assert.equal(fromStr.message, 'HTTP 429: rate limit exceeded');

  const fromObj = toTauriError({ error: 'API key missing' }, 'fallback');
  assert.ok(fromObj instanceof Error);
  assert.equal(fromObj.message, 'API key missing');

  const existing = new Error('already error');
  assert.equal(toTauriError(existing, 'fallback'), existing);

  assert.equal(formatTauriError('', 'fallback'), 'fallback');
});

test('unwrapDesktopStructuredData unwraps result/proposal envelopes when required keys live inside', () => {
  const schema = { required: ['shots'] };
  const wrapped = { proposal: { shots: [{ title: '雨夜' }] } };
  const unwrapped = unwrapDesktopStructuredData(wrapped, schema);
  assert.ok(Array.isArray(unwrapped.shots));

  const direct = { shots: [{ title: '雨夜' }] };
  assert.equal(unwrapDesktopStructuredData(direct, schema), direct);
});
