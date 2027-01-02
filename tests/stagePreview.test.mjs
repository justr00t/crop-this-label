import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  buildSheetCompositionSignature,
  computePreviewCanvasSize,
  paintCanvasToPreview,
  createActivePngExportCache
} from '../src/utils/stagePreview.js';
import { create4x6PdfFromSources } from '../src/utils/pdfExport.js';

// Valid 1x1 white PNG bytes for testing pdf-lib embedding from cached Blob
const TINY_PNG_BYTES = Uint8Array.from(
  Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==',
    'base64'
  )
);

test('buildSheetCompositionSignature hits cache for same-sheet Auto-pack navigation and misses on any visual change', () => {
  const baseSlots = [
    { slotIndex: 0, queueItemId: 'q1', detectionId: 'det-1', rotationDeg: 0 },
    { slotIndex: 1, queueItemId: 'q1', detectionId: 'det-2', rotationDeg: 90 },
    { slotIndex: 2, queueItemId: 'q1', detectionId: 'det-3', rotationDeg: 360 }
  ];

  const sigLabel1Selected = buildSheetCompositionSignature({
    presetId: 'letter-4up',
    placement: 'auto',
    showCutGuides: true,
    slots: baseSlots
  });

  // Navigating between Labels 1, 2, 3 on the same sheet keeps identical slot metadata
  // and normalizes equivalent rotations (360 -> 0, -270 -> 90).
  const sigLabel2Selected = buildSheetCompositionSignature({
    presetId: 'letter-4up',
    placement: 'auto',
    showCutGuides: true,
    slots: [
      { slotIndex: 0, queueItemId: 'q1', detectionId: 'det-1', rotationDeg: 0 },
      { slotIndex: 1, queueItemId: 'q1', detectionId: 'det-2', rotationDeg: -270 },
      { slotIndex: 2, queueItemId: 'q1', detectionId: 'det-3', rotationDeg: 0 }
    ]
  });

  assert.equal(sigLabel1Selected, sigLabel2Selected);

  // Any change to preset, placement, cut guides, slot rotation, detection ID, or queueItemId must miss.
  assert.notEqual(
    sigLabel1Selected,
    buildSheetCompositionSignature({
      presetId: 'a4-4up',
      placement: 'auto',
      showCutGuides: true,
      slots: baseSlots
    })
  );
  assert.notEqual(
    sigLabel1Selected,
    buildSheetCompositionSignature({
      presetId: 'letter-4up',
      placement: 'single',
      showCutGuides: true,
      slots: baseSlots
    })
  );
  assert.notEqual(
    sigLabel1Selected,
    buildSheetCompositionSignature({
      presetId: 'letter-4up',
      placement: 'auto',
      showCutGuides: false,
      slots: baseSlots
    })
  );
  assert.notEqual(
    sigLabel1Selected,
    buildSheetCompositionSignature({
      presetId: 'letter-4up',
      placement: 'auto',
      showCutGuides: true,
      slots: [
        baseSlots[0],
        { ...baseSlots[1], rotationDeg: 180 },
        baseSlots[2]
      ]
    })
  );
  assert.notEqual(
    sigLabel1Selected,
    buildSheetCompositionSignature({
      presetId: 'letter-4up',
      placement: 'auto',
      showCutGuides: true,
      slots: [
        baseSlots[0],
        { ...baseSlots[1], detectionId: 'det-4' },
        baseSlots[2]
      ]
    })
  );
  assert.notEqual(
    sigLabel1Selected,
    buildSheetCompositionSignature({
      presetId: 'letter-4up',
      placement: 'auto',
      showCutGuides: true,
      slots: [
        baseSlots[0],
        { ...baseSlots[1], queueItemId: 'q2' },
        baseSlots[2]
      ]
    })
  );
  assert.notEqual(
    sigLabel1Selected,
    buildSheetCompositionSignature({
      presetId: 'letter-4up',
      placement: 'auto',
      showCutGuides: true,
      marginMm: 4,
      slots: baseSlots
    })
  );
  assert.notEqual(
    sigLabel1Selected,
    buildSheetCompositionSignature({
      presetId: 'letter-4up',
      placement: 'auto',
      showCutGuides: true,
      thermalPreset: 'threshold',
      slots: baseSlots
    })
  );
});

test('computePreviewCanvasSize scales by devicePixelRatio, preserves aspect ratio, and caps to source dimensions', () => {
  // 4x6 300 DPI (1200x1800) inside 340x510 CSS box at 2x DPR -> 680x1020
  assert.deepEqual(
    computePreviewCanvasSize({
      sourceWidth: 1200,
      sourceHeight: 1800,
      containerWidth: 340,
      containerHeight: 510,
      devicePixelRatio: 2
    }),
    { width: 680, height: 1020 }
  );

  // High DPR / large container is capped to source dimensions (never upscales past 300 DPI)
  assert.deepEqual(
    computePreviewCanvasSize({
      sourceWidth: 1200,
      sourceHeight: 1800,
      containerWidth: 1000,
      containerHeight: 1500,
      devicePixelRatio: 3
    }),
    { width: 1200, height: 1800 }
  );

  // Zero-size container falls back gracefully while preserving aspect ratio
  assert.deepEqual(
    computePreviewCanvasSize({
      sourceWidth: 1200,
      sourceHeight: 1800,
      containerWidth: 0,
      containerHeight: 0,
      devicePixelRatio: 1
    }),
    { width: 340, height: 510 }
  );
});

test('paintCanvasToPreview draws directly from 300 DPI source canvas without invoking toBlob', () => {
  let toBlobCalls = 0;
  const drawCalls = [];

  const sourceCanvas = {
    width: 2550,
    height: 3300,
    toBlob() {
      toBlobCalls += 1;
    }
  };

  const ctx = {
    imageSmoothingEnabled: false,
    imageSmoothingQuality: 'low',
    clearRect() {},
    drawImage(...args) {
      drawCalls.push(args);
    }
  };

  const previewCanvas = {
    width: 0,
    height: 0,
    getContext(type) {
      assert.equal(type, '2d');
      return ctx;
    }
  };

  const result = paintCanvasToPreview(sourceCanvas, previewCanvas, {
    containerWidth: 340,
    containerHeight: 440,
    devicePixelRatio: 2
  });

  assert.deepEqual(result, { width: 680, height: 880 });
  assert.equal(previewCanvas.width, 680);
  assert.equal(previewCanvas.height, 880);
  assert.equal(toBlobCalls, 0);
  assert.equal(drawCalls.length, 1);
  assert.deepEqual(drawCalls[0], [sourceCanvas, 0, 0, 2550, 3300, 0, 0, 680, 880]);
  assert.equal(ctx.imageSmoothingEnabled, true);
  assert.equal(ctx.imageSmoothingQuality, 'high');
});

test('createActivePngExportCache encodes once per render version and reuses Blob across PNG and 4x6 PDF export', async () => {
  let encodeCalls = 0;
  let urlCounter = 0;
  const revokedUrls = [];

  const fakeCanvas = { width: 1200, height: 1800 };
  const cache = createActivePngExportCache({
    encodeCanvasToBlob: async (canvas) => {
      assert.equal(canvas, fakeCanvas);
      encodeCalls += 1;
      return new Blob([TINY_PNG_BYTES], { type: 'image/png' });
    },
    createObjectURL: () => `blob:test-png-${++urlCounter}`,
    revokeObjectURL: (url) => {
      revokedUrls.push(url);
    }
  });

  // 1. Download PNG triggers the single encode for render version 1
  const pngExport = await cache.ensure(fakeCanvas, 1);
  assert.ok(pngExport);
  assert.equal(pngExport.version, 1);
  assert.equal(pngExport.url, 'blob:test-png-1');
  assert.equal(encodeCalls, 1);

  // 2. Download 4x6 PDF for the same render version reuses cached Blob with zero extra encodes
  const pdfExport = await cache.ensure(fakeCanvas, 1);
  assert.equal(pdfExport, pngExport);
  assert.equal(encodeCalls, 1);

  const pdfBytes = await create4x6PdfFromSources([pdfExport.blob]);
  assert.ok(pdfBytes instanceof Uint8Array);
  assert.ok(pdfBytes.byteLength > 100);
  assert.equal(encodeCalls, 1);

  // 3. Clearing cache (on version advance or unmount) revokes the cached URL
  cache.clear();
  assert.deepEqual(revokedUrls, ['blob:test-png-1']);
  assert.equal(cache.getCached(), null);

  // 4. Next render version encodes fresh and caches new URL
  const v2Export = await cache.ensure(fakeCanvas, 2);
  assert.equal(v2Export.url, 'blob:test-png-2');
  assert.equal(encodeCalls, 2);
});

test('createActivePngExportCache guards against stale async encodes and deduplicates concurrent requests', async () => {
  let encodeCalls = 0;
  let resolveEncode;
  const revokedUrls = [];
  let urlCounter = 0;

  const fakeCanvas = { width: 1200, height: 1800 };
  const cache = createActivePngExportCache({
    encodeCanvasToBlob: () => {
      encodeCalls += 1;
      return new Promise((resolve) => {
        resolveEncode = resolve;
      });
    },
    createObjectURL: () => `blob:test-concurrent-${++urlCounter}`,
    revokeObjectURL: (url) => revokedUrls.push(url)
  });

  // Concurrent calls for the same version share one in-flight encode
  const p1 = cache.ensure(fakeCanvas, 3);
  const p2 = cache.ensure(fakeCanvas, 3);
  assert.equal(encodeCalls, 1);
  resolveEncode(new Blob([TINY_PNG_BYTES], { type: 'image/png' }));
  const [r1, r2] = await Promise.all([p1, p2]);
  assert.equal(r1, r2);
  assert.equal(r1.url, 'blob:test-concurrent-1');

  // If cache is cleared while a new encode is in flight, the stale result is discarded
  const stalePromise = cache.ensure(fakeCanvas, 4);
  assert.equal(encodeCalls, 2);
  cache.clear();
  assert.deepEqual(revokedUrls, ['blob:test-concurrent-1']);
  resolveEncode(new Blob([TINY_PNG_BYTES], { type: 'image/png' }));
  const staleResult = await stalePromise;
  assert.equal(staleResult, null);
  assert.equal(cache.getCached(), null);
});

test('App.jsx renders direct preview canvas with accessible role/aria-label and preserves batch export helpers', () => {
  const appSource = readFileSync(resolve(process.cwd(), 'src/App.jsx'), 'utf8');

  assert.match(appSource, /ref=\{previewCanvasRef\}/);
  assert.match(appSource, /role="img"/);
  assert.match(appSource, /aria-label=\{`Cropped \$\{activePreset\.printTitle\}`\}/);
  assert.doesNotMatch(appSource, /\bpublishCanvasBlob\b/);
  assert.match(appSource, /const ensureActivePngExport\s*=/);
  assert.match(
    appSource,
    /createPdfFromSources\(\[exported\.blob\],\s*\{\s*widthPt:\s*currentPreset\.widthPt,\s*heightPt:\s*currentPreset\.heightPt\s*\}\)/
  );
  assert.match(appSource, /const renderDetectionBlobUrl\s*=/);
  assert.match(appSource, /const renderSheetBlobUrl\s*=/);
});
