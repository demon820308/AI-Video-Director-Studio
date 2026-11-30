import test from 'node:test';
import assert from 'node:assert/strict';
import { INITIAL_SEED_PROJECTS } from '../data/seedProjects';
import {
  hydrateProjectAssetUrls,
  resolveAssetUrl,
  storageAdapter,
} from './storageAdapter';

test('storageAdapter detects non-Tauri Node/browser environment and resolves Windows/POSIX paths', () => {
  assert.equal(storageAdapter.isDesktop(), false);

  const winUrl = resolveAssetUrl(
    'projects/proj-1/assets/abc.png',
    'C:\\Users\\demo\\Studio\\',
    (p) => `asset://test/${p}`
  );
  assert.equal(winUrl, 'asset://test/C:\\Users\\demo\\Studio\\projects\\proj-1\\assets\\abc.png');

  const posixUrl = resolveAssetUrl(
    'projects/proj-1/assets/abc.png',
    '/tmp/studio/',
    (p) => `asset://test${p}`
  );
  assert.equal(posixUrl, 'asset://test/tmp/studio/projects/proj-1/assets/abc.png');
});

test('hydrateProjectAssetUrls updates only assets with desktop storageKey and leaves seeded URLs untouched', () => {
  const [seed] = INITIAL_SEED_PROJECTS;
  const originalSeedUrl = seed.assets[0].referenceImageUrl;

  const mutated = {
    ...seed,
    assets: seed.assets.map((a, idx) =>
      idx === 1
        ? {
            ...a,
            referenceStorageKey: 'projects/proj-midnight-broadcast/assets/deadbeef.png',
            referenceImageUrl: 'stale://old-url',
            attachments: [
              ...a.attachments,
              {
                id: 'att-local',
                name: 'ref.png',
                url: 'stale://old-url',
                storageKey: 'projects/proj-midnight-broadcast/assets/deadbeef.png',
                kind: 'image' as const,
                uploadedAt: '2026-11-28T00:00:00.000Z',
              },
            ],
          }
        : a
    ),
  };

  const hydrated = hydrateProjectAssetUrls(mutated, 'D:\\StudioData', (p) => `http://asset.localhost/${p}`);
  assert.equal(hydrated.assets[0].referenceImageUrl, originalSeedUrl);
  assert.equal(
    hydrated.assets[1].referenceImageUrl,
    'http://asset.localhost/D:\\StudioData\\projects\\proj-midnight-broadcast\\assets\\deadbeef.png'
  );
  assert.equal(
    hydrated.assets[1].attachments[hydrated.assets[1].attachments.length - 1].url,
    'http://asset.localhost/D:\\StudioData\\projects\\proj-midnight-broadcast\\assets\\deadbeef.png'
  );
});

test('hydrateProjectAssetUrls also resolves episode shot keyframeStorageKey and take storageKey', () => {
  const [seed] = INITIAL_SEED_PROJECTS;
  const mutated = {
    ...seed,
    episodes: seed.episodes.map((ep, epIdx) =>
      epIdx === 0
        ? {
            ...ep,
            shots: ep.shots.map((sh, idx) =>
              idx === 0
                ? {
                    ...sh,
                    keyframeStorageKey: 'projects/p1/assets/frame.png',
                  }
                : sh
            ),
            takes: [
              ...(ep.takes ?? []),
              {
                id: 'tk-local-video',
                shotId: ep.shots[0].id,
                takeNumber: 1,
                providerId: 'test',
                kind: 'video' as const,
                mediaNote: 'test video take',
                axisObserved: 'A侧（标准轴线内）' as const,
                eyelineObserved: '向画面右侧' as const,
                paletteAligned: true,
                assetConsistent: true,
                reviewStatus: 'pending' as const,
                createdAt: '2026-11-28T00:00:00.000Z',
                storageKey: 'projects/p1/assets/clip.mp4',
              },
            ],
          }
        : ep
    ),
  };
  const hydrated = hydrateProjectAssetUrls(mutated, 'D:\\StudioData', (p) => `http://asset.localhost/${p}`);
  assert.equal(
    hydrated.episodes[0].shots[0].keyframeUrl,
    'http://asset.localhost/D:\\StudioData\\projects\\p1\\assets\\frame.png'
  );
  const lastTake = hydrated.episodes[0].takes[hydrated.episodes[0].takes.length - 1];
  assert.equal(
    lastTake.videoUrl,
    'http://asset.localhost/D:\\StudioData\\projects\\p1\\assets\\clip.mp4'
  );
});
