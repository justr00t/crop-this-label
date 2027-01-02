import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { PDFDocument } from 'pdf-lib';

import {
  MAX_FULL_PAGE_CANVAS_CACHE,
  buildCropGeometryFingerprint,
  createCropCacheEntry,
  matchesCroppedCacheEntry,
  getMatchingCroppedCacheEntry,
  resolveSinglePdfExportSource,
  getLruCanvas,
  setLruCanvas,
  getOrRenderFullResPage,
  groupEntriesByPage
} from '../src/utils/exportCache.js';
import { create4x6PdfFromSources } from '../src/utils/pdfExport.js';
import { canvasToBlob, canvasToObjectUrl } from '../src/utils/pdfPipeline.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

// Minimal valid 1x1 white PNG for deterministic Blob-backed PDF export tests.
const SAMPLE_PNG_BYTES = Uint8Array.from(
  Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4//8/AAX+Av4N70a4AAAAAElFTkSuQmCC',
    'base64'
  )
);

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

test('getOrRenderFullResPage discards zeroed cached canvases and re-renders the evicted page cleanly', async () => {
  const zeroedCached = makeCanvas('stale-zeroed', 0, 0);
  const bucket = {
    released: false,
    fullPageCanvasCache: new Map([[0, zeroedCached]]),
    fullPageRenderPromises: new Map()
  };

  let renderCalls = 0;
  const freshCanvas = makeCanvas('rehydrated-page-0', 2448, 3168);
  const result = await getOrRenderFullResPage({
    bucket,
    pageIndex: 0,
    renderPage: async () => {
      renderCalls += 1;
      return freshCanvas;
    }
  });

  assert.equal(renderCalls, 1, 'Zeroed cached canvas must trigger a fresh page render');
  assert.equal(result, freshCanvas);
  assert.equal(bucket.fullPageCanvasCache.get(0), freshCanvas);

  // Evicting page 0 by filling cache past maxEntries zeroes page 0; requesting page 0 again re-hydrates it
  for (let p = 1; p <= MAX_FULL_PAGE_CANVAS_CACHE; p += 1) {
    await getOrRenderFullResPage({
      bucket,
      pageIndex: p,
      renderPage: async () => makeCanvas(`page-${p}`, 2448, 3168)
    });
  }
  assert.equal(freshCanvas.width, 0);
  assert.equal(freshCanvas.height, 0);
  assert.equal(bucket.fullPageCanvasCache.has(0), false);

  const rehydratedAgain = makeCanvas('rehydrated-again-page-0', 2448, 3168);
  const recovered = await getOrRenderFullResPage({
    bucket,
    pageIndex: 0,
    renderPage: async () => {
      renderCalls += 1;
      return rehydratedAgain;
    }
  });
  assert.equal(renderCalls, 2);
  assert.equal(recovered, rehydratedAgain);
  assert.equal(recovered.width, 2448);
  assert.equal(recovered.height, 3168);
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

test('buildCropGeometryFingerprint produces stable fingerprints and detects page or boundingBox changes', () => {
  const baseDetection = {
    id: 'lbl-1',
    pageIndex: 0,
    pageWidth: 640,
    pageHeight: 828,
    boundingBox: [64, 82.8, 320, 414]
  };
  const sameNormalizedScale = {
    id: 'lbl-1',
    pageIndex: 0,
    pageWidth: 1280,
    pageHeight: 1656,
    boundingBox: [128, 165.6, 640, 828]
  };
  const movedBox = {
    ...baseDetection,
    boundingBox: [80, 82.8, 320, 414]
  };
  const differentPage = {
    ...baseDetection,
    pageIndex: 2
  };

  const fpBase = buildCropGeometryFingerprint(baseDetection);
  assert.equal(fpBase, buildCropGeometryFingerprint(sameNormalizedScale));
  assert.notEqual(fpBase, buildCropGeometryFingerprint(movedBox));
  assert.notEqual(fpBase, buildCropGeometryFingerprint(differentPage));
  assert.equal(buildCropGeometryFingerprint(null), '');
});

test('matchesCroppedCacheEntry requires valid url, all 5 render settings, and geometryFingerprint to match', () => {
  const blob = new Blob([SAMPLE_PNG_BYTES], { type: 'image/png' });
  const fp = buildCropGeometryFingerprint({
    pageIndex: 1,
    pageWidth: 640,
    pageHeight: 828,
    boundingBox: [40, 50, 300, 450]
  });
  const entry = createCropCacheEntry({
    url: 'blob:https://cropthislabel.com/label-1',
    blob,
    rotationDeg: 0,
    fitMode: 'fit',
    thermalPreset: 'original',
    marginMm: 0,
    presetId: '4x6',
    geometryFingerprint: fp
  });

  const target = {
    rotationDeg: 0,
    fitMode: 'fit',
    thermalPreset: 'original',
    marginMm: 0,
    presetId: '4x6',
    geometryFingerprint: fp
  };

  assert.equal(matchesCroppedCacheEntry(entry, target), true);
  assert.equal(
    matchesCroppedCacheEntry(entry, { ...target, geometryFingerprint: '1:0.2,0.2,0.4,0.5' }),
    false
  );
  assert.equal(
    matchesCroppedCacheEntry({ ...entry, geometryFingerprint: '' }, target),
    false
  );
  assert.equal(matchesCroppedCacheEntry({ ...entry, url: '' }, target), false);
});

test('resolveSinglePdfExportSource returns cached Blob on single-label hit and falls back to canvas otherwise', () => {
  const blob = new Blob([SAMPLE_PNG_BYTES], { type: 'image/png' });
  const mockCanvas = { width: 1200, height: 1800, toBlob() {} };
  const settings = {
    rotationDeg: 0,
    fitMode: 'fit',
    thermalPreset: 'original',
    marginMm: 0,
    presetId: '4x6',
    geometryFingerprint: '0:0.100000,0.100000,0.500000,0.500000'
  };
  const cachedEntry = createCropCacheEntry({
    url: 'blob:https://cropthislabel.com/cached-label-1',
    blob,
    ...settings
  });

  assert.equal(
    resolveSinglePdfExportSource({
      cachedEntry,
      processedCanvas: mockCanvas,
      isSheet: false,
      settings
    }),
    blob
  );
  assert.equal(
    resolveSinglePdfExportSource({
      cachedEntry,
      processedCanvas: mockCanvas,
      isSheet: true,
      settings
    }),
    mockCanvas
  );
  assert.equal(
    resolveSinglePdfExportSource({
      cachedEntry,
      processedCanvas: mockCanvas,
      isSheet: false,
      settings: { ...settings, rotationDeg: 90 }
    }),
    mockCanvas
  );
  assert.equal(
    resolveSinglePdfExportSource({
      cachedEntry,
      processedCanvas: mockCanvas,
      isSheet: false,
      settings: { ...settings, geometryFingerprint: '0:0.200000,0.200000,0.400000,0.400000' }
    }),
    mockCanvas
  );
  assert.equal(
    resolveSinglePdfExportSource({
      cachedEntry: { ...cachedEntry, blob: null },
      processedCanvas: mockCanvas,
      isSheet: false,
      settings
    }),
    mockCanvas
  );
});

test('create4x6PdfFromSources embeds a cached PNG Blob directly without touching a canvas', async () => {
  const cachedBlob = new Blob([SAMPLE_PNG_BYTES], { type: 'image/png' });
  const pdfBytes = await create4x6PdfFromSources([cachedBlob]);

  assert.ok(pdfBytes instanceof Uint8Array);
  const parsed = await PDFDocument.load(pdfBytes);
  assert.equal(parsed.getPageCount(), 1);
  const page = parsed.getPage(0);
  assert.deepEqual(page.getMediaBox(), { x: 0, y: 0, width: 288, height: 432 });
  assert.deepEqual(page.getCropBox(), { x: 0, y: 0, width: 288, height: 432 });
});

test('canvasToBlob returns the encoded Blob directly and canvasToObjectUrl wraps it', async () => {
  const expectedBlob = new Blob([SAMPLE_PNG_BYTES], { type: 'image/png' });
  const mockCanvas = {
    toBlob(cb, mimeType) {
      assert.equal(mimeType, 'image/png');
      cb(expectedBlob);
    }
  };

  const blob = await canvasToBlob(mockCanvas, 'image/png');
  assert.equal(blob, expectedBlob);

  const originalCreate = URL.createObjectURL;
  let capturedBlob = null;
  URL.createObjectURL = (b) => {
    capturedBlob = b;
    return 'blob:test-object-url';
  };
  try {
    const url = await canvasToObjectUrl(mockCanvas, 'image/png');
    assert.equal(url, 'blob:test-object-url');
    assert.equal(capturedBlob, expectedBlob);
  } finally {
    URL.createObjectURL = originalCreate;
  }
});

test('App.jsx enforces geometry fingerprinting, manual-crop invalidation, lazy hydration, and lazy single-encode PDF export', () => {
  const appSource = fs.readFileSync(path.join(repoRoot, 'src/App.jsx'), 'utf8');

  // Batch PDF/print cache helpers pass geometryFingerprint
  const offscreenStart = appSource.indexOf('const renderDetectionToOffscreenCanvas = useCallback(');
  const blobUrlStart = appSource.indexOf('const renderDetectionBlobUrl = useCallback(');
  const sheetBlobStart = appSource.indexOf('const renderSheetBlobUrl = useCallback(');
  assert.ok(offscreenStart > 0 && blobUrlStart > offscreenStart && sheetBlobStart > blobUrlStart);
  const offscreenBlock = appSource.slice(offscreenStart, blobUrlStart);
  const blobUrlBlock = appSource.slice(blobUrlStart, sheetBlobStart);
  assert.match(offscreenBlock, /buildCropGeometryFingerprint\(detection\)/);
  assert.match(blobUrlBlock, /buildCropGeometryFingerprint\(detection\)/);
  assert.match(offscreenBlock, /geometryFingerprint/);
  assert.match(blobUrlBlock, /geometryFingerprint/);

  // Manual crop invalidates both croppedCache and sheet composition signature
  const manualCropStart = appSource.indexOf('const handleApplyManualCrop = useCallback(');
  assert.ok(manualCropStart > 0);
  const manualCropBlock = appSource.slice(manualCropStart, manualCropStart + 4000);
  assert.match(manualCropBlock, /activeSheetSignatureRef\.current\s*=\s*null;/);
  assert.match(
    manualCropBlock,
    /invalidateCachedCrop\(queueItemId,\s*existing\.id\);\s*applyCrop\(updated,\s*idx,\s*null,\s*queueItemId\);/
  );

  // Lazy hydration in rerenderActiveCrop with stale guards
  const rerenderStart = appSource.indexOf('const rerenderActiveCrop = useCallback(');
  const rotateStart = appSource.indexOf('const handleRotate =');
  assert.ok(rerenderStart > 0 && rotateStart > rerenderStart);
  const rerenderBlock = appSource.slice(rerenderStart, rotateStart);
  assert.match(rerenderBlock, /resolveCropSpecForDetection\(activeDetection,\s*isStale,\s*targetQueueId\)/);
  assert.match(rerenderBlock, /processedImageSeqRef\.current\s*!==\s*seq/);
  assert.match(rerenderBlock, /activeQueueIdRef\.current\s*!==\s*targetQueueId/);
  assert.match(rerenderBlock, /activeLabelIdRef\.current\s*!==\s*targetLabelId/);
  assert.match(rerenderBlock, /commitProcessedCanvasRender\(/);

  // Setting handlers use hasProcessedOutput and do not bail out solely on !activeCropRef.current
  const pinPrintStart = appSource.indexOf('const pinPrintUrl = useCallback(');
  assert.ok(pinPrintStart > rotateStart);
  const handlersBlock = appSource.slice(rotateStart, pinPrintStart);
  assert.doesNotMatch(handlersBlock, /\bprocessedImage\b/);
  assert.doesNotMatch(handlersBlock, /if\s*\(\s*!hasProcessedOutput\s*\|\|\s*!activeCropRef\.current\s*\)/);
  assert.doesNotMatch(handlersBlock, /if\s*\(\s*hasProcessedOutput\s*&&\s*activeCropRef\.current\s*\)/);
  assert.doesNotMatch(handlersBlock, /if\s*\(\s*activeCropRef\.current\s*\)/);

  // Single-PDF export shares lazy single-encode PNG blob from active canvas
  const singlePdfStart = appSource.indexOf('const handleDownloadSinglePdf = async () =>');
  const allPdfStart = appSource.indexOf('const handleDownloadAllPdf = async () =>');
  assert.ok(singlePdfStart > 0 && allPdfStart > singlePdfStart);
  const singlePdfBlock = appSource.slice(singlePdfStart, allPdfStart);
  assert.match(singlePdfBlock, /ensureActivePngExport\(/);
  assert.match(
    singlePdfBlock,
    /createPdfFromSources\(\[exported\.blob\],\s*\{\s*widthPt:\s*currentPreset\.widthPt,\s*heightPt:\s*currentPreset\.heightPt\s*\}\)/
  );
});
