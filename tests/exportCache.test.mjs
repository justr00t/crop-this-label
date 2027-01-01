import assert from 'node:assert/strict';
import test from 'node:test';

import {
  MAX_FULL_PAGE_CANVAS_CACHE,
  matchesCroppedCacheEntry,
  getMatchingCroppedCacheEntry,
  getLruCanvas,
  setLruCanvas,
  getOrRenderFullResPage,
  groupEntriesByPage
} from '../src/utils/exportCache.js';

function makeCanvas(id, width = 2448, height = 3168) {
  return { id, width, height };
}

test('LRU canvas cache evicts oldest entry at limit 4, refreshes recency on hit, and zeroes evicted canvases', () => {
  assert.equal(MAX_FULL_PAGE_CANVAS_CACHE, 4);
  const cache = new Map();

  const c0 = makeCanvas('p0');
  const c1 = makeCanvas('p1');
  const c2 = makeCanvas('p2');
  const c3 = makeCanvas('p3');
  const c4 = makeCanvas('p4');

  setLruCanvas(cache, 0, c0);
  setLruCanvas(cache, 1, c1);
  setLruCanvas(cache, 2, c2);
  setLruCanvas(cache, 3, c3);
  assert.equal(cache.size, 4);

  // Touch page 0 so page 1 becomes the least recently used entry
  assert.equal(getLruCanvas(cache, 0), c0);

  // Inserting page 4 should evict page 1 and zero its dimensions
  setLruCanvas(cache, 4, c4);
  assert.equal(cache.size, 4);
  assert.equal(cache.has(1), false);
  assert.equal(c1.width, 0);
  assert.equal(c1.height, 0);

  // Pages 0, 2, 3, 4 remain intact
  assert.deepEqual(Array.from(cache.keys()), [2, 3, 0, 4]);
  for (const canvas of [c0, c2, c3, c4]) {
    assert.equal(canvas.width, 2448);
    assert.equal(canvas.height, 3168);
  }
});

test('getOrRenderFullResPage deduplicates concurrent in-flight renders for the same pageIndex', async () => {
  const bucket = {
    released: false,
    fullPageCanvasCache: new Map(),
    fullPageRenderPromises: new Map()
  };

  let renderCalls = 0;
  let resolveRender;
  const renderPromise = new Promise((resolve) => {
    resolveRender = resolve;
  });

  const renderPage = async () => {
    renderCalls += 1;
    await renderPromise;
    return makeCanvas('page-2');
  };

  const p1 = getOrRenderFullResPage({ bucket, pageIndex: 2, renderPage });
  const p2 = getOrRenderFullResPage({ bucket, pageIndex: 2, renderPage });

  assert.equal(renderCalls, 1, 'Concurrent calls must share a single in-flight render');
  assert.equal(bucket.fullPageRenderPromises.size, 1);

  resolveRender();
  const [r1, r2] = await Promise.all([p1, p2]);

  assert.equal(r1, r2);
  assert.equal(r1.id, 'page-2');
  assert.equal(bucket.fullPageRenderPromises.size, 0);
  assert.equal(bucket.fullPageCanvasCache.get(2), r1);

  // Subsequent call hits LRU cache without re-rendering
  const r3 = await getOrRenderFullResPage({ bucket, pageIndex: 2, renderPage });
  assert.equal(r3, r1);
  assert.equal(renderCalls, 1);
});

test('getOrRenderFullResPage keeps shared render alive if one waiter is stale, and zeroes canvas when all waiters are stale', async () => {
  const bucket = {
    released: false,
    fullPageCanvasCache: new Map(),
    fullPageRenderPromises: new Map()
  };

  let staleA = false;
  let resolveFirst;
  const firstCanvas = makeCanvas('shared');

  const pA = getOrRenderFullResPage({
    bucket,
    pageIndex: 0,
    isStale: () => staleA,
    renderPage: async () => {
      await new Promise((r) => {
        resolveFirst = r;
      });
      return firstCanvas;
    }
  });
  const pB = getOrRenderFullResPage({
    bucket,
    pageIndex: 0,
    isStale: () => false,
    renderPage: async () => {
      assert.fail('Should deduplicate with pA');
    }
  });

  staleA = true;
  resolveFirst();
  const [resA, resB] = await Promise.all([pA, pB]);
  assert.equal(resA, null, 'Stale waiter A receives null');
  assert.equal(resB, firstCanvas, 'Active waiter B still receives the rendered canvas');
  assert.equal(firstCanvas.width, 2448);

  // When the only waiter becomes stale before completion, canvas is zeroed and not cached
  let staleC = false;
  let resolveSecond;
  const abortedCanvas = makeCanvas('aborted');
  const pC = getOrRenderFullResPage({
    bucket,
    pageIndex: 1,
    isStale: () => staleC,
    renderPage: async () => {
      await new Promise((r) => {
        resolveSecond = r;
      });
      return abortedCanvas;
    }
  });

  staleC = true;
  resolveSecond();
  const resC = await pC;
  assert.equal(resC, null);
  assert.equal(abortedCanvas.width, 0);
  assert.equal(abortedCanvas.height, 0);
  assert.equal(bucket.fullPageCanvasCache.has(1), false);
});

test('getOrRenderFullResPage clears in-flight entry on error so subsequent retries succeed', async () => {
  const bucket = {
    released: false,
    fullPageCanvasCache: new Map(),
    fullPageRenderPromises: new Map()
  };

  await assert.rejects(
    () =>
      getOrRenderFullResPage({
        bucket,
        pageIndex: 0,
        renderPage: async () => {
          throw new Error('Transient PDF decode failure');
        }
      }),
    /Transient PDF decode failure/
  );

  assert.equal(bucket.fullPageRenderPromises.size, 0);

  const recovered = makeCanvas('recovered');
  const result = await getOrRenderFullResPage({
    bucket,
    pageIndex: 0,
    renderPage: async () => recovered
  });
  assert.equal(result, recovered);
});

test('croppedCache matching checks all 5 render parameters (rotationDeg, fitMode, thermalPreset, marginMm, presetId)', () => {
  const blob = new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' });
  const baseParams = {
    rotationDeg: 90,
    fitMode: 'fit',
    thermalPreset: 'crisp',
    marginMm: 2,
    presetId: '4x6'
  };

  const cache = new Map([
    [
      'label-1',
      {
        url: 'blob:test-label-1',
        blob,
        ...baseParams
      }
    ]
  ]);

  const hit = getMatchingCroppedCacheEntry(cache, 'label-1', { ...baseParams });
  assert.ok(hit);
  assert.equal(hit.blob, blob);
  assert.equal(hit.url, 'blob:test-label-1');

  // Changing any single one of the 5 parameters must miss
  assert.equal(
    getMatchingCroppedCacheEntry(cache, 'label-1', { ...baseParams, rotationDeg: 0 }),
    null
  );
  assert.equal(
    getMatchingCroppedCacheEntry(cache, 'label-1', { ...baseParams, fitMode: 'fill' }),
    null
  );
  assert.equal(
    getMatchingCroppedCacheEntry(cache, 'label-1', { ...baseParams, thermalPreset: 'original' }),
    null
  );
  assert.equal(
    getMatchingCroppedCacheEntry(cache, 'label-1', { ...baseParams, marginMm: 0 }),
    null
  );
  assert.equal(
    getMatchingCroppedCacheEntry(cache, 'label-1', { ...baseParams, presetId: '4x4' }),
    null
  );
  assert.equal(matchesCroppedCacheEntry(null, baseParams), false);
});

test('groupEntriesByPage groups interleaved multi-file detections by (queueItemId, pageIndex) while preserving original indices', () => {
  const confidenceSorted = [
    { id: 'a-p2-1', queueItemId: 'fileA', pageIndex: 2 },
    { id: 'b-p0-1', queueItemId: 'fileB', pageIndex: 0 },
    { id: 'a-p0-1', queueItemId: 'fileA', pageIndex: 0 },
    { id: 'a-p2-2', queueItemId: 'fileA', pageIndex: 2 },
    { id: 'b-p0-2', queueItemId: 'fileB', pageIndex: 0 },
    { id: 'a-p0-2', queueItemId: 'fileA', pageIndex: 0 }
  ];

  const grouped = groupEntriesByPage(
    confidenceSorted,
    (d) => `${d.queueItemId}:${d.pageIndex}`
  );

  // Page order is grouped so each (queueItemId, pageIndex) appears contiguously
  assert.deepEqual(
    grouped.map((g) => g.item.id),
    ['a-p2-1', 'a-p2-2', 'b-p0-1', 'b-p0-2', 'a-p0-1', 'a-p0-2']
  );

  // Writing results into originalIndex reconstructs the exact confidence sort order
  const output = new Array(confidenceSorted.length);
  for (const { item, originalIndex } of grouped) {
    output[originalIndex] = item.id;
  }
  assert.deepEqual(
    output,
    confidenceSorted.map((d) => d.id)
  );
});
