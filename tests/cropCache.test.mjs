import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { PDFDocument } from 'pdf-lib';

import {
  buildCropGeometryFingerprint,
  createCropCacheEntry,
  isCropCacheEntryMatch,
  resolveSinglePdfExportSource
} from '../src/utils/cropCache.js';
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

test('isCropCacheEntryMatch requires all render settings and geometryFingerprint to match', () => {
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

  assert.equal(isCropCacheEntryMatch(entry, target), true);
  assert.equal(isCropCacheEntryMatch(entry, { ...target, rotationDeg: 90 }), false);
  assert.equal(isCropCacheEntryMatch(entry, { ...target, fitMode: 'fill' }), false);
  assert.equal(
    isCropCacheEntryMatch(entry, { ...target, thermalPreset: 'crisp' }),
    false
  );
  assert.equal(isCropCacheEntryMatch(entry, { ...target, marginMm: 3 }), false);
  assert.equal(isCropCacheEntryMatch(entry, { ...target, presetId: '4x4' }), false);
  assert.equal(
    isCropCacheEntryMatch(entry, { ...target, geometryFingerprint: '1:0.2,0.2,0.4,0.5' }),
    false
  );
  assert.equal(isCropCacheEntryMatch({ ...entry, url: '' }, target), false);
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

  // Single-label preset cache hit -> returns cached PNG Blob directly
  assert.equal(
    resolveSinglePdfExportSource({
      cachedEntry,
      processedCanvas: mockCanvas,
      isSheet: false,
      settings
    }),
    blob
  );

  // Sheet preset -> falls back to processedCanvas
  assert.equal(
    resolveSinglePdfExportSource({
      cachedEntry,
      processedCanvas: mockCanvas,
      isSheet: true,
      settings
    }),
    mockCanvas
  );

  // Setting mismatch -> falls back to processedCanvas
  assert.equal(
    resolveSinglePdfExportSource({
      cachedEntry,
      processedCanvas: mockCanvas,
      isSheet: false,
      settings: { ...settings, rotationDeg: 90 }
    }),
    mockCanvas
  );

  // Geometry mismatch -> falls back to processedCanvas
  assert.equal(
    resolveSinglePdfExportSource({
      cachedEntry,
      processedCanvas: mockCanvas,
      isSheet: false,
      settings: { ...settings, geometryFingerprint: '0:0.200000,0.200000,0.400000,0.400000' }
    }),
    mockCanvas
  );

  // Missing blob -> falls back to processedCanvas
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

test('App.jsx returns early on crop cache hits, updates originalImage first, invalidates on manual crop, hydrates lazily, and uses Blob single-PDF export', () => {
  const appSource = fs.readFileSync(path.join(repoRoot, 'src/App.jsx'), 'utf8');

  // Early return in applyCrop after updating originalImage
  const applyCropStart = appSource.indexOf('const applyCrop = useCallback(');
  const syncActiveStart = appSource.indexOf('const syncActiveViewForItem = useCallback(');
  assert.ok(applyCropStart > 0 && syncActiveStart > applyCropStart);
  const applyCropBlock = appSource.slice(applyCropStart, syncActiveStart);

  const thumbUpdatePos = applyCropBlock.indexOf('const existingThumb =');
  const cacheMatchPos = applyCropBlock.indexOf('isCropCacheEntryMatch(cached,');
  assert.ok(
    thumbUpdatePos > 0 && cacheMatchPos > thumbUpdatePos,
    'originalImage must be updated before checking bucket.croppedCache in applyCrop'
  );
  assert.match(
    applyCropBlock,
    /activeCropRef\.current\s*=\s*null;\s*releaseProcessedImageUrl\(cached\.url\);\s*setProcessedImage\(cached\.url\);\s*setErrorMessage\(null\);\s*setStatus\('success'\);\s*return;/
  );

  // Manual crop invalidation
  const manualCropStart = appSource.indexOf('const handleApplyManualCrop = useCallback(');
  assert.ok(manualCropStart > 0);
  const manualCropBlock = appSource.slice(manualCropStart, manualCropStart + 4000);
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

  // Setting handlers do not bail out solely on !activeCropRef.current
  const pinPrintStart = appSource.indexOf('const pinPrintUrl = useCallback(');
  assert.ok(pinPrintStart > rotateStart);
  const handlersBlock = appSource.slice(rotateStart, pinPrintStart);
  assert.doesNotMatch(handlersBlock, /if\s*\(\s*!processedImage\s*\|\|\s*!activeCropRef\.current\s*\)/);
  assert.doesNotMatch(handlersBlock, /if\s*\(\s*processedImage\s*&&\s*activeCropRef\.current\s*\)/);
  assert.doesNotMatch(handlersBlock, /if\s*\(\s*activeCropRef\.current\s*\)/);

  // Single-PDF export resolves cached Blob via resolveSinglePdfExportSource
  const singlePdfStart = appSource.indexOf('const handleDownloadSinglePdf = async () =>');
  const allPdfStart = appSource.indexOf('const handleDownloadAllPdf = async () =>');
  assert.ok(singlePdfStart > 0 && allPdfStart > singlePdfStart);
  const singlePdfBlock = appSource.slice(singlePdfStart, allPdfStart);
  assert.match(singlePdfBlock, /resolveSinglePdfExportSource\(/);
  assert.match(singlePdfBlock, /create4x6PdfFromSources\(\[pdfSource\]\)/);
});
