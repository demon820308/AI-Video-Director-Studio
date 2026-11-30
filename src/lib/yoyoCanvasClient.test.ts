import assert from 'node:assert/strict';
import test from 'node:test';
import {
  matchesCanvasNodeCode,
  pickRegeneratedAssetCandidate,
  type CanvasCandidate,
} from './yoyoCanvasClient';

function makeCandidate(nodeId: string, filePath: string | null, seq = 1): CanvasCandidate {
  return {
    nodeId,
    seq,
    title: `[CHR-01] 陈默`,
    filePath,
    mediaUrl: filePath ? `https://example.com/${nodeId}.png` : null,
    genSize: '2048x1152',
    genDuration: null,
  };
}

test('matchesCanvasNodeCode matches bracketed, bare, and file-suffixed canvas node titles without prefix collision', () => {
  assert.equal(matchesCanvasNodeCode('[CHR-02] 林夏', 'CHR-02'), true);
  assert.equal(matchesCanvasNodeCode('CHR-02.png', 'CHR-02'), true);
  assert.equal(matchesCanvasNodeCode('chr-02 #09', 'CHR-02'), true);
  assert.equal(matchesCanvasNodeCode('CHR-02', 'CHR-02'), true);
  assert.equal(matchesCanvasNodeCode('CHR-020.png', 'CHR-02'), false);
  assert.equal(matchesCanvasNodeCode('CHR-01.png', 'CHR-02'), false);
  assert.equal(matchesCanvasNodeCode('', 'CHR-02'), false);
});

test('pickRegeneratedAssetCandidate returns newly forked node and ignores prior or failed nodes', () => {
  const n1 = makeCandidate('n1', '/tmp/n1.png', 1);
  const n2 = makeCandidate('n2', '/tmp/n2.png', 2);
  const n3Pending = makeCandidate('n3', null, 3);

  // Fork succeeded -> picks n2
  assert.equal(
    pickRegeneratedAssetCandidate([n1, n2], new Set(['n1']))?.nodeId,
    'n2'
  );
  // Fork still working or failed (no new filePath) -> returns undefined instead of re-picking n1
  assert.equal(
    pickRegeneratedAssetCandidate([n1, n3Pending], new Set(['n1'])),
    undefined
  );
  // First-time in-place fill (no prior file nodes) -> picks n1
  assert.equal(
    pickRegeneratedAssetCandidate([n1], new Set())?.nodeId,
    'n1'
  );
});
