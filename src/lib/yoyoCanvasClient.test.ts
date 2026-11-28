import assert from 'node:assert/strict';
import test from 'node:test';
import { matchesCanvasNodeCode } from './yoyoCanvasClient';

test('matchesCanvasNodeCode matches bracketed, bare, and file-suffixed canvas node titles without prefix collision', () => {
  assert.equal(matchesCanvasNodeCode('[CHR-02] 林夏', 'CHR-02'), true);
  assert.equal(matchesCanvasNodeCode('CHR-02.png', 'CHR-02'), true);
  assert.equal(matchesCanvasNodeCode('chr-02 #09', 'CHR-02'), true);
  assert.equal(matchesCanvasNodeCode('CHR-02', 'CHR-02'), true);
  assert.equal(matchesCanvasNodeCode('CHR-020.png', 'CHR-02'), false);
  assert.equal(matchesCanvasNodeCode('CHR-01.png', 'CHR-02'), false);
  assert.equal(matchesCanvasNodeCode('', 'CHR-02'), false);
});
