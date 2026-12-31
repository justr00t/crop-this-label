import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  DETECTION_SIZE,
  computeDetectionScale,
  mapBoundingBoxToFullRes,
  extractDetectionImageData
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

test('extractDetectionImageData extracts exactly 640x640 RGBA (1,638,400 bytes) and zeroes temp canvas', () => {
  let lastCanvas = null;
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
            fillRect() {},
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
    const fakeSource = { width: 494, height: 640 };
    const imageData = extractDetectionImageData(fakeSource);
    assert.deepEqual(drawArgs, [fakeSource, 0, 0, 640, 640]);
    assert.deepEqual(getImageDataArgs, [0, 0, 640, 640]);
    assert.equal(imageData.data.byteLength, 640 * 640 * 4);
    assert.equal(lastCanvas.width, 0);
    assert.equal(lastCanvas.height, 0);
  } finally {
    globalThis.document = originalDocument;
  }
});

test('App.jsx uses transferable postMessage for init and infer without per-page toDataURL or modelBuffer cloning', () => {
  const appSource = fs.readFileSync(path.join(repoRoot, 'src/App.jsx'), 'utf8');

  // Verify init transfers modelBuffer in the transfer list (allowing disableSimd flag)
  assert.match(
    appSource,
    /worker\.postMessage\(\s*\{\s*type:\s*'init',\s*modelBuffer:\s*(?:initialModelBuffer|buffer)[^}]*\},\s*\[\s*(?:initialModelBuffer|buffer)\s*\]\s*\)/,
    'Worker init must transfer modelBuffer via transfer list'
  );

  // Verify infer transfers imageData.data.buffer and does not include modelBuffer
  const inferMatch = appSource.match(
    /worker\.postMessage\(\s*\{[^{}]*type:\s*'infer'[^{}]*\},\s*\[imageData\.data\.buffer\]\s*\)/
  );
  assert.ok(inferMatch, 'Worker infer must transfer [imageData.data.buffer]');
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
