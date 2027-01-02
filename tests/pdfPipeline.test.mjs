import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  DETECTION_SIZE,
  LETTERBOX_FILL_COLOR,
  MODAL_STAGE_MAX_HEIGHT,
  MODAL_PREVIEW_MIN_SCALE,
  MODAL_PREVIEW_MAX_SCALE,
  MODAL_PAGE_CACHE_LIMIT,
  computeDetectionScale,
  computeLetterboxTransform,
  computeModalPreviewScale,
  getModalPageCacheEntry,
  setModalPageCacheEntry,
  clearModalPageCache,
  mapBoundingBoxToFullRes,
  extractDetectionImageData,
  isDrawableCanvasSource
} from '../src/utils/pdfPipeline.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

test('computeDetectionScale fits US Letter (612x792) within 640x640', () => {
  const scale = computeDetectionScale(612, 792);
  const width = Math.floor(612 * scale);
  const height = Math.floor(792 * scale);
  assert.ok(width <= DETECTION_SIZE, `width ${width} exceeds ${DETECTION_SIZE}`);
  assert.ok(height <= DETECTION_SIZE, `height ${height} exceeds ${DETECTION_SIZE}`);
  assert.equal(height, DETECTION_SIZE);
  assert.equal(width, 494);
});

test('computeDetectionScale fits landscape pages within 640x640', () => {
  const scale = computeDetectionScale(792, 612);
  const width = Math.floor(792 * scale);
  const height = Math.floor(612 * scale);
  assert.equal(width, DETECTION_SIZE);
  assert.equal(height, 494);
});

test('mapBoundingBoxToFullRes maps detection coordinates to 4x US Letter resolution', () => {
  const [sx, sy, sw, sh] = mapBoundingBoxToFullRes(
    [50, 80, 200, 300],
    494,
    640,
    2448,
    3168
  );
  assert.ok(Math.abs(sx - (50 * 2448) / 494) < 1e-6);
  assert.ok(Math.abs(sy - (80 * 3168) / 640) < 1e-6);
  assert.ok(Math.abs(sw - (200 * 2448) / 494) < 1e-6);
  assert.ok(Math.abs(sh - (300 * 3168) / 640) < 1e-6);
});

test('extractDetectionImageData applies centered Ultralytics letterbox for portrait and landscape sources and zeroes temp canvas', () => {
  let lastCanvas = null;
  let fillStyleUsed = null;
  let fillRectArgs = null;
  let drawArgs = null;
  let getImageDataArgs = null;

  const originalDocument = globalThis.document;
  globalThis.document = {
    createElement(tag) {
      assert.equal(tag, 'canvas');
      const canvas = {
        width: 0,
        height: 0,
        getContext(kind) {
          assert.equal(kind, '2d');
          return {
            fillStyle: '',
            fillRect(...args) {
              fillStyleUsed = this.fillStyle;
              fillRectArgs = args;
            },
            drawImage(...args) {
              drawArgs = args;
            },
            getImageData(x, y, w, h) {
              getImageDataArgs = [x, y, w, h];
              return {
                width: w,
                height: h,
                data: new Uint8ClampedArray(w * h * 4)
              };
            }
          };
        }
      };
      lastCanvas = canvas;
      return canvas;
    }
  };

  try {
    // Portrait US Letter detection canvas (494x640) -> scale=1, padX=73, padY=0
    const portraitSource = { width: 494, height: 640 };
    const portraitResult = extractDetectionImageData(portraitSource);
    assert.equal(fillStyleUsed, LETTERBOX_FILL_COLOR);
    assert.equal(LETTERBOX_FILL_COLOR, 'rgb(114, 114, 114)');
    assert.deepEqual(fillRectArgs, [0, 0, 640, 640]);
    assert.deepEqual(drawArgs, [portraitSource, 73, 0, 494, 640]);
    assert.deepEqual(getImageDataArgs, [0, 0, 640, 640]);
    assert.equal(portraitResult.imageData.data.byteLength, 640 * 640 * 4);
    assert.deepEqual(portraitResult.letterbox, {
      scale: 1,
      padX: 73,
      padY: 0,
      targetSize: 640
    });
    assert.equal(lastCanvas.width, 0);
    assert.equal(lastCanvas.height, 0);

    // Landscape wide screenshot (2560x1080) -> scale=0.25, draw=640x270, padX=0, padY=185
    const landscapeSource = { naturalWidth: 2560, naturalHeight: 1080, width: 800, height: 338 };
    const landscapeResult = extractDetectionImageData(landscapeSource);
    const expectedLb = computeLetterboxTransform(2560, 1080, 640);
    assert.equal(fillStyleUsed, LETTERBOX_FILL_COLOR);
    assert.deepEqual(drawArgs, [
      landscapeSource,
      expectedLb.padX,
      expectedLb.padY,
      expectedLb.drawWidth,
      expectedLb.drawHeight
    ]);
    assert.deepEqual(landscapeResult.letterbox, {
      scale: 0.25,
      padX: 0,
      padY: 185,
      targetSize: 640
    });
    assert.equal(lastCanvas.width, 0);
    assert.equal(lastCanvas.height, 0);
  } finally {
    globalThis.document = originalDocument;
  }
});

test('App.jsx uses transferable postMessage for init and infer without per-page toDataURL or modelBuffer cloning', () => {
  const appSource = fs.readFileSync(path.join(repoRoot, 'src/App.jsx'), 'utf8');

  // Verify init posts modelUrl directly to the worker for parallel fetching
  assert.match(
    appSource,
    /worker\.postMessage\(\s*\{\s*type:\s*'init',\s*modelUrl[^}]*\}\s*\)/,
    'Worker init must post modelUrl directly to the worker'
  );

  // Verify infer transfers imageData.data.buffer, forwards letterbox, and does not include modelBuffer
  const inferMatch = appSource.match(
    /worker\.postMessage\(\s*\{[^{}]*type:\s*'infer'[^{}]*\},\s*\[imageData\.data\.buffer\]\s*\)/
  );
  assert.ok(inferMatch, 'Worker infer must transfer [imageData.data.buffer]');
  assert.match(
    inferMatch[0],
    /\bletterbox\b/,
    'Worker infer payload must forward letterbox metadata'
  );
  assert.doesNotMatch(
    inferMatch[0],
    /modelBuffer/,
    'Worker infer payload must not include modelBuffer'
  );

  // Verify processPdf does not call toDataURL or render at PDF_RENDER_SCALE
  const processPdfStart = appSource.indexOf('const processPdf = useCallback(');
  const processFileStart = appSource.indexOf('const processFile = useCallback(');
  assert.ok(
    processPdfStart >= 0 && processFileStart > processPdfStart,
    'processPdf should exist in src/App.jsx before processFile'
  );
  const processPdfSource = appSource.slice(processPdfStart, processFileStart);
  assert.doesNotMatch(
    processPdfSource,
    /toDataURL/,
    'processPdf must not call synchronous toDataURL during scanning'
  );
  assert.doesNotMatch(
    processPdfSource,
    /PDF_RENDER_SCALE/,
    'processPdf must render at detection scale, not PDF_RENDER_SCALE (4.0)'
  );
});

test('computeModalPreviewScale clamps display scale within [1.5, 2.0] across DPRs and page sizes', () => {
  // US Letter (612x792) at 1x DPR and 520px stage: 520/792 = 0.656 -> clamped to 1.5
  assert.equal(
    computeModalPreviewScale(612, 792, {
      stageMaxHeight: MODAL_STAGE_MAX_HEIGHT,
      devicePixelRatio: 1
    }),
    MODAL_PREVIEW_MIN_SCALE
  );

  // US Letter at 2x DPR: 1040/792 = 1.313 -> clamped to 1.5
  assert.equal(
    computeModalPreviewScale(612, 792, {
      stageMaxHeight: MODAL_STAGE_MAX_HEIGHT,
      devicePixelRatio: 2
    }),
    MODAL_PREVIEW_MIN_SCALE
  );

  // US Letter at 3x DPR: 1560/792 = 1.9696... -> within [1.5, 2.0]
  const scale3x = computeModalPreviewScale(612, 792, {
    stageMaxHeight: MODAL_STAGE_MAX_HEIGHT,
    devicePixelRatio: 3
  });
  assert.ok(
    scale3x > MODAL_PREVIEW_MIN_SCALE && scale3x < MODAL_PREVIEW_MAX_SCALE,
    `expected scale3x (${scale3x}) strictly between 1.5 and 2.0`
  );
  assert.ok(Math.abs(scale3x - (520 * 3) / 792) < 1e-6);

  // Small 4x6 label page (288x432) at 2x DPR: 1040/432 = 2.407 -> clamped to 2.0
  assert.equal(
    computeModalPreviewScale(288, 432, {
      stageMaxHeight: MODAL_STAGE_MAX_HEIGHT,
      devicePixelRatio: 2
    }),
    MODAL_PREVIEW_MAX_SCALE
  );

  // Invalid dimensions fall back cleanly to minScale
  assert.equal(computeModalPreviewScale(0, 792), MODAL_PREVIEW_MIN_SCALE);
  assert.equal(computeModalPreviewScale(612, 0), MODAL_PREVIEW_MIN_SCALE);
});

test('modal preview bounding box round-trips cleanly to 4x print canvas and on modal reopen', () => {
  const scale = computeModalPreviewScale(612, 792, {
    stageMaxHeight: 520,
    devicePixelRatio: 1
  });
  const previewWidth = Math.floor(612 * scale); // 918
  const previewHeight = Math.floor(792 * scale); // 1188
  const fullWidth = 612 * 4; // 2448
  const fullHeight = 792 * 4; // 3168

  // Crop selected in modal preview space
  const modalBox = [153, 198, 459, 693];

  // Downstream applyCrop / resolveCropSpecForDetection maps to 4x print canvas
  const fullResBox = mapBoundingBoxToFullRes(
    modalBox,
    previewWidth,
    previewHeight,
    fullWidth,
    fullHeight
  );
  assert.deepEqual(
    fullResBox.map((v) => Math.round(v)),
    [408, 528, 1224, 1848]
  );

  // Reopening modal on same preview dimensions preserves exact alignment
  const reopenedSame = mapBoundingBoxToFullRes(
    modalBox,
    previewWidth,
    previewHeight,
    previewWidth,
    previewHeight
  );
  assert.deepEqual(reopenedSame, modalBox);

  // Reopening modal at a different DPR (e.g. 2.0x preview = 1224x1584) rescales cleanly
  const reopened2x = mapBoundingBoxToFullRes(
    modalBox,
    previewWidth,
    previewHeight,
    1224,
    1584
  );
  assert.deepEqual(
    reopened2x.map((v) => Math.round(v)),
    [204, 264, 612, 924]
  );
});

test('modalPageUrls LRU cache evicts oldest blob URLs beyond limit and revokes all on clear', () => {
  const cache = new Map();
  const revoked = [];
  const revokeUrl = (url) => revoked.push(url);

  assert.equal(MODAL_PAGE_CACHE_LIMIT, 3);

  setModalPageCacheEntry(
    cache,
    0,
    { src: 'blob:page-0', width: 918, height: 1188 },
    { revokeUrl }
  );
  setModalPageCacheEntry(
    cache,
    1,
    { src: 'blob:page-1', width: 918, height: 1188 },
    { revokeUrl }
  );
  setModalPageCacheEntry(
    cache,
    2,
    { src: 'blob:page-2', width: 918, height: 1188 },
    { revokeUrl }
  );
  assert.equal(cache.size, 3);
  assert.deepEqual(revoked, []);

  // Touch page 0 so page 1 becomes the least recently used
  const hit = getModalPageCacheEntry(cache, 0);
  assert.equal(hit?.src, 'blob:page-0');

  // Inserting page 3 must evict and revoke page 1
  setModalPageCacheEntry(
    cache,
    3,
    { src: 'blob:page-3', width: 918, height: 1188 },
    { revokeUrl }
  );
  assert.equal(cache.size, 3);
  assert.equal(cache.has(1), false);
  assert.deepEqual(revoked, ['blob:page-1']);

  // Closing modal revokes all remaining cached URLs
  clearModalPageCache(cache, { revokeUrl });
  assert.equal(cache.size, 0);
  assert.deepEqual(revoked, [
    'blob:page-1',
    'blob:page-2',
    'blob:page-0',
    'blob:page-3'
  ]);
});

test('App.jsx renders modal previews at display scale and revokes modal blob URLs on close and apply', () => {
  const appSource = fs.readFileSync(path.join(repoRoot, 'src/App.jsx'), 'utf8');

  const loadModalStart = appSource.indexOf('const loadModalPage = useCallback(');
  const openModalStart = appSource.indexOf('const openManualCropModal = useCallback(');
  assert.ok(loadModalStart >= 0 && openModalStart > loadModalStart);
  const loadModalSource = appSource.slice(loadModalStart, openModalStart);

  assert.doesNotMatch(
    loadModalSource,
    /renderFullResPdfPage/,
    'loadModalPage must not render at 4x via renderFullResPdfPage'
  );
  assert.match(
    loadModalSource,
    /computeModalPreviewScale/,
    'loadModalPage must compute display-capped scale via computeModalPreviewScale'
  );
  assert.match(
    loadModalSource,
    /previewCanvas\.width = 0;\s*previewCanvas\.height = 0;/,
    'loadModalPage must zero temporary preview canvas dimensions in finally'
  );
  assert.match(
    loadModalSource,
    /setModalPageCacheEntry\(/,
    'loadModalPage must store entries through bounded LRU cache helper'
  );

  const closeModalStart = appSource.indexOf('const closeManualCropModal = useCallback(');
  const openGuideStart = appSource.indexOf('const openPrinterGuide = useCallback(');
  assert.ok(closeModalStart >= 0 && openGuideStart > closeModalStart);
  const closeModalSource = appSource.slice(closeModalStart, openGuideStart);
  assert.match(
    closeModalSource,
    /revokeModalPageUrls\(/,
    'closeManualCropModal must revoke cached modal blob URLs'
  );

  const applyManualStart = appSource.indexOf('const handleApplyManualCrop = useCallback(');
  const applyManualEnd = appSource.indexOf('const handleCandidateOptionKeyDown = useCallback(');
  assert.ok(applyManualStart >= 0 && applyManualEnd > applyManualStart);
  const applyManualSource = appSource.slice(applyManualStart, applyManualEnd);
  assert.match(
    applyManualSource,
    /revokeModalPageUrls\(/,
    'handleApplyManualCrop must revoke cached modal blob URLs'
  );
  assert.match(
    applyManualSource,
    /bucket\?\.pageThumbnails\?\.\[pageIndex\] \|\| null/,
    'handleApplyManualCrop must store thumbnail or null instead of revoked modal blob URL for PDFs'
  );
});

test('ManualCropModal coalesces pointermove via requestAnimationFrame and stabilizes handler dependencies', () => {
  const modalSource = fs.readFileSync(
    path.join(repoRoot, 'src/components/ManualCropModal.jsx'),
    'utf8'
  );

  // Pointer move must coalesce behind a single requestAnimationFrame without synchronous setCropBox
  const moveStart = modalSource.indexOf('const handlePointerMove = useCallback(');
  const upStart = modalSource.indexOf('const handlePointerUp = useCallback(');
  assert.ok(moveStart >= 0 && upStart > moveStart);
  const moveSource = modalSource.slice(moveStart, upStart);
  assert.match(moveSource, /requestAnimationFrame\(/);
  assert.doesNotMatch(
    moveSource,
    /setCropBox\(/,
    'handlePointerMove must not call setCropBox synchronously'
  );

  // Pointer up must cancel pending rAF and flush final pending pointer coordinates
  const keyStart = modalSource.indexOf('const handleCropBoxKeyDown = useCallback(');
  assert.ok(keyStart > upStart);
  const upSource = modalSource.slice(upStart, keyStart);
  assert.match(upSource, /cancelAnimationFrame\(/);
  assert.match(upSource, /commitDragPointer\(/);

  // Handler dependency arrays must omit cropBox
  const downStart = modalSource.indexOf('const handlePointerDown = useCallback(');
  const downSource = modalSource.slice(downStart, moveStart);
  assert.doesNotMatch(downSource, /\[[^\]]*\bcropBox\b[^\]]*\]/);

  const resizeKeyStart = modalSource.indexOf('const handleResizeHandleKeyDown = useCallback(');
  const lockedStart = modalSource.indexOf('const handleSelectLocked = ');
  assert.ok(resizeKeyStart > keyStart && lockedStart > resizeKeyStart);
  const cropKeySource = modalSource.slice(keyStart, resizeKeyStart);
  const resizeKeySource = modalSource.slice(resizeKeyStart, lockedStart);
  assert.doesNotMatch(cropKeySource, /\[[^\]]*\bcropBox\b[^\]]*\]/);
  assert.doesNotMatch(resizeKeySource, /\[[^\]]*\bcropBox\b[^\]]*\]/);
});

test('isDrawableCanvasSource rejects null, 0x0 evicted canvases, and unloaded images while accepting valid sources', () => {
  assert.equal(isDrawableCanvasSource(null), false);
  assert.equal(isDrawableCanvasSource(undefined), false);
  assert.equal(isDrawableCanvasSource('canvas'), false);
  assert.equal(isDrawableCanvasSource({}), false);

  // Evicted / zeroed canvases
  assert.equal(isDrawableCanvasSource({ width: 0, height: 0 }), false);
  assert.equal(isDrawableCanvasSource({ width: 2448, height: 0 }), false);
  assert.equal(isDrawableCanvasSource({ width: 0, height: 3168 }), false);
  assert.equal(isDrawableCanvasSource({ width: -10, height: 100 }), false);
  assert.equal(isDrawableCanvasSource({ width: Number.NaN, height: 100 }), false);
  assert.equal(isDrawableCanvasSource({ width: Number.POSITIVE_INFINITY, height: 100 }), false);

  // Unloaded / broken HTMLImageElement (naturalWidth === 0 even if layout width > 0)
  assert.equal(
    isDrawableCanvasSource({ naturalWidth: 0, naturalHeight: 0, width: 300, height: 150 }),
    false
  );
  assert.equal(
    isDrawableCanvasSource({ naturalWidth: 1200, naturalHeight: 0 }),
    false
  );

  // Valid canvases and loaded images
  assert.equal(isDrawableCanvasSource({ width: 2448, height: 3168 }), true);
  assert.equal(isDrawableCanvasSource({ width: 1, height: 1 }), true);
  assert.equal(isDrawableCanvasSource({ naturalWidth: 2000, naturalHeight: 3000 }), true);
  assert.equal(
    isDrawableCanvasSource({ naturalWidth: 2560, naturalHeight: 1080, width: 800, height: 338 }),
    true
  );
});

test('App.jsx stores PDF page metadata on activeCropRef and re-hydrates evicted PDF canvases in rerenderActiveCrop', () => {
  const appSource = fs.readFileSync(path.join(repoRoot, 'src/App.jsx'), 'utf8');

  const drawOutputStart = appSource.indexOf('const drawCroppedOutput = useCallback(');
  const drawOutputEnd = appSource.indexOf('const renderDetectionToOffscreenCanvas = useCallback(');
  assert.ok(drawOutputStart > 0 && drawOutputEnd > drawOutputStart);
  const drawOutputBlock = appSource.slice(drawOutputStart, drawOutputEnd);
  assert.match(drawOutputBlock, /pageIndex\s*=\s*null/);
  assert.match(drawOutputBlock, /sourceType\s*=\s*null/);
  assert.match(
    drawOutputBlock,
    /activeCropRef\.current\s*=\s*cropSpec;/
  );

  const rerenderStart = appSource.indexOf('const rerenderActiveCrop = useCallback(');
  const rotateStart = appSource.indexOf('const handleRotate =');
  assert.ok(rerenderStart > 0 && rotateStart > rerenderStart);
  const rerenderBlock = appSource.slice(rerenderStart, rotateStart);
  assert.match(
    rerenderBlock,
    /if\s*\(\s*activeCrop\s*&&\s*isDrawableCanvasSource\(activeCrop\.source\)\s*\)/
  );
  assert.match(
    rerenderBlock,
    /activeCrop\.sourceType\s*===\s*'pdf'/
  );
  assert.match(
    rerenderBlock,
    /renderFullResPdfPage\(activeCrop\.pageIndex,\s*isStale,\s*cropQueueId\)/
  );
  assert.match(
    rerenderBlock,
    /if\s*\(\s*!isDrawableCanvasSource\(freshCanvas\)\s*\|\|\s*isStale\(\)\s*\)\s*return;/
  );
});
