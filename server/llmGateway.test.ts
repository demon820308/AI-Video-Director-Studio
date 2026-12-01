import test from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import {
  callStructuredLlmJson,
  DEFAULT_STAGE_TIMEOUT_MS,
  extractJsonObject,
  isVisionRejectionError,
  MIN_STAGE_ANTHROPIC_MAX_TOKENS,
  MissingApiKeyError,
  resolveStageLlmOptions,
  sanitizeIncomingImages,
  validateSchemaRequiredFields,
} from './llmGateway';
import { createServerApp } from '../server';

test('G1/G2: resolveStageLlmOptions enforces >=16384 maxTokens and 180s default timeout per stage', () => {
  const prep = resolveStageLlmOptions('prep');
  assert.equal(prep.maxTokens, MIN_STAGE_ANTHROPIC_MAX_TOKENS);
  assert.equal(prep.timeoutMs, DEFAULT_STAGE_TIMEOUT_MS);

  const clamped = resolveStageLlmOptions('scenes', { maxTokens: 4096, timeoutMs: 240_000 });
  assert.equal(clamped.maxTokens, 16384);
  assert.equal(clamped.timeoutMs, 240_000);

  const prevShotsMax = process.env.ANTHROPIC_MAX_TOKENS_SHOTS;
  const prevShotsTimeout = process.env.LLM_TIMEOUT_MS_SHOTS;
  process.env.ANTHROPIC_MAX_TOKENS_SHOTS = '32768';
  process.env.LLM_TIMEOUT_MS_SHOTS = '210000';
  try {
    const shots = resolveStageLlmOptions('shots');
    assert.equal(shots.maxTokens, 32768);
    assert.equal(shots.timeoutMs, 210_000);
  } finally {
    if (prevShotsMax === undefined) delete process.env.ANTHROPIC_MAX_TOKENS_SHOTS;
    else process.env.ANTHROPIC_MAX_TOKENS_SHOTS = prevShotsMax;
    if (prevShotsTimeout === undefined) delete process.env.LLM_TIMEOUT_MS_SHOTS;
    else process.env.LLM_TIMEOUT_MS_SHOTS = prevShotsTimeout;
  }
});

test('G3: extractJsonObject and validateSchemaRequiredFields reject empty text and empty/incomplete JSON', () => {
  assert.throws(() => extractJsonObject(''), /空文本/);
  assert.throws(() => extractJsonObject('   \n  '), /空文本/);
  assert.throws(() => extractJsonObject('<think>only thinking</think>'), /空文本/);

  assert.throws(
    () =>
      validateSchemaRequiredFields(
        {},
        { type: 'OBJECT', required: ['summary', 'scenes'] }
      ),
    /空 JSON 对象/
  );
  assert.throws(
    () =>
      validateSchemaRequiredFields(
        { summary: 'ok' },
        { type: 'OBJECT', required: ['summary', 'scenes'] }
      ),
    /缺少必填字段：scenes/
  );

  const valid = validateSchemaRequiredFields(
    { summary: 'ok', scenes: [{ id: 'SC-01' }] },
    {
      type: 'OBJECT',
      properties: {
        summary: { type: 'STRING' },
        scenes: { type: 'ARRAY' },
      },
      required: ['summary', 'scenes'],
    }
  );
  assert.equal(valid.summary, 'ok');
});

test('G5: server.ts rejects unauthorized requests to LLM routes and accepts valid token', async () => {
  const { app, apiToken } = createServerApp({ apiToken: 'test-secret-token-1234', host: '127.0.0.1' });
  const server = await new Promise<import('node:http').Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });

  try {
    const addr = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    const healthResp = await fetch(`${baseUrl}/api/health`);
    assert.equal(healthResp.status, 200);
    const healthJson = (await healthResp.json()) as { ok: boolean; authRequired: boolean };
    assert.equal(healthJson.ok, true);
    assert.equal(healthJson.authRequired, true);

    const unauthProviders = await fetch(`${baseUrl}/api/ai/providers`);
    assert.equal(unauthProviders.status, 401);

    const unauthPrep = await fetch(`${baseUrl}/api/generate/prep`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ synopsis: 'test' }),
    });
    assert.equal(unauthPrep.status, 401);

    const authProviders = await fetch(`${baseUrl}/api/ai/providers`, {
      headers: { 'x-avds-token': apiToken },
    });
    assert.equal(authProviders.status, 200);

    const authBadPrep = await fetch(`${baseUrl}/api/generate/prep`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiToken}`,
      },
      body: JSON.stringify({ synopsis: '' }),
    });
    assert.equal(authBadPrep.status, 400);
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  }
});

test('G6: MissingApiKeyError names missing config key and exact UI settings entry', async () => {
  const prevAnthropicKey = process.env.ANTHROPIC_API_KEY;
  delete process.env.ANTHROPIC_API_KEY;
  try {
    await assert.rejects(
      () =>
        callStructuredLlmJson({
          aiConfig: { provider: 'anthropic', model: 'MiniMax-M2.7' },
          systemInstruction: 'sys',
          contents: 'hello',
          responseSchema: { type: 'OBJECT', properties: { ok: { type: 'BOOLEAN' } }, required: ['ok'] },
          featureLabel: 'AI 筹备一键解析',
          stage: 'prep',
        }),
      (err: unknown) => {
        assert.ok(err instanceof MissingApiKeyError);
        assert.ok(err.message.includes('ANTHROPIC_API_KEY'));
        assert.ok(err.message.includes('专家与机器设置'));
        return true;
      }
    );
  } finally {
    if (prevAnthropicKey !== undefined) {
      process.env.ANTHROPIC_API_KEY = prevAnthropicKey;
    }
  }
});

test('A1/A3: sanitizeIncomingImages validates MIME/base64/cap and /api/assets/inspect enforces auth & image presence', async () => {
  const sanitized = sanitizeIncomingImages([
    { label: 'CHR-01', mimeType: 'image/jpg', base64: 'data:image/jpeg;base64,QUJD' },
    { label: 'BAD', mimeType: 'text/plain', base64: 'QUJD' },
    { label: 'IMG-2', mimeType: 'image/png', base64: 'REVG' },
    { label: 'IMG-3', mimeType: 'image/webp', base64: 'R0hJ' },
    { label: 'IMG-4', mimeType: 'image/png', base64: 'SktM' },
    { label: 'IMG-5-OVER-CAP', mimeType: 'image/png', base64: 'TU5P' },
  ]);
  assert.equal(sanitized.length, 4);
  assert.equal(sanitized[0].mimeType, 'image/jpeg');
  assert.equal(sanitized[0].base64, 'QUJD');
  assert.equal(isVisionRejectionError('Model does not support image_url input'), true);

  const { app, apiToken } = createServerApp({ apiToken: 'test-inspect-token', host: '127.0.0.1' });
  const server = await new Promise<import('node:http').Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  try {
    const addr = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    const unauth = await fetch(`${baseUrl}/api/assets/inspect`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ asset: { id: 'a1' } }),
    });
    assert.equal(unauth.status, 401);

    const noImages = await fetch(`${baseUrl}/api/assets/inspect`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-avds-token': apiToken },
      body: JSON.stringify({ asset: { id: 'a1', code: 'CHR-01', name: '林深', type: 'character' }, images: [] }),
    });
    assert.equal(noImages.status, 400);
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  }
});
