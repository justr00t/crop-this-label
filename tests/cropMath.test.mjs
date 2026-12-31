import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  MIN_CROP_SIZE,
  ASPECT_PORTRAIT,
  ASPECT_LANDSCAPE,
  getTargetAspect,
  clampCropBox,
  createCenteredCropBox,
  moveCropBox,
  snapBoxToAspect,
  displayDeltaToSourceDelta,
  resizeCropBox
} from '../src/utils/cropMath.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

test('createCenteredCropBox produces centered 4:6 portrait and 6:4 landscape boxes within page bounds', () => {
  const portrait = createCenteredCropBox(1700, 2200, 'portrait');
  const [px, py, pw, ph] = portrait;
  assert.ok(px >= 0 && py >= 0);
  assert.ok(px + pw <= 1700 + 1e-6);
  assert.ok(py + ph <= 2200 + 1e-6);
  assert.ok(Math.abs(pw / ph - ASPECT_PORTRAIT) < 1e-3);
  assert.ok(Math.abs(px + pw / 2 - 850) < 1e-3);
  assert.ok(Math.abs(py + ph / 2 - 1100) < 1e-3);

  const landscape = createCenteredCropBox(1700, 2200, 'landscape');
  const [lx, ly, lw, lh] = landscape;
  assert.ok(lx >= 0 && ly >= 0);
  assert.ok(lx + lw <= 1700 + 1e-6);
  assert.ok(ly + lh <= 2200 + 1e-6);
  assert.ok(Math.abs(lw / lh - ASPECT_LANDSCAPE) < 1e-3);
});

test('clampCropBox enforces [0, pageWidth], [0, pageHeight], and minimum 64x64 size', () => {
  assert.deepEqual(clampCropBox([-50, -30, 20, 10], 1000, 1500), [
    0,
    0,
    MIN_CROP_SIZE,
    MIN_CROP_SIZE
  ]);

  assert.deepEqual(clampCropBox([980, 1480, 200, 200], 1000, 1500), [
    800,
    1300,
    200,
    200
  ]);

  // Tiny source images smaller than 64px clamp to page dimensions
  assert.deepEqual(clampCropBox([10, 10, 20, 20], 40, 50), [0, 0, 40, 50]);
});

test('moveCropBox translates box without resizing and clamps to page edges', () => {
  const start = [100, 100, 400, 600];
  assert.deepEqual(moveCropBox(start, 50, -40, 1000, 1200), [150, 60, 400, 600]);
  assert.deepEqual(moveCropBox(start, -500, -500, 1000, 1200), [0, 0, 400, 600]);
  assert.deepEqual(moveCropBox(start, 900, 900, 1000, 1200), [600, 600, 400, 600]);
});

test('resizeCropBox supports all 8 handles in freeform mode while pinning opposite edges', () => {
  const start = [200, 200, 400, 600]; // right=600, bottom=800
  const opts = { lockAspect: false };

  const se = resizeCropBox(start, 'se', 80, 100, 1200, 1600, opts);
  assert.deepEqual(se, [200, 200, 480, 700]);

  const nw = resizeCropBox(start, 'nw', -50, -40, 1200, 1600, opts);
  assert.deepEqual(nw, [150, 160, 450, 640]);

  const n = resizeCropBox(start, 'n', 0, 50, 1200, 1600, opts);
  assert.deepEqual(n, [200, 250, 400, 550]);

  const s = resizeCropBox(start, 's', 0, -580, 1200, 1600, opts);
  assert.deepEqual(s, [200, 200, 400, MIN_CROP_SIZE]);

  const w = resizeCropBox(start, 'w', 380, 0, 1200, 1600, opts);
  assert.deepEqual(w, [600 - MIN_CROP_SIZE, 200, MIN_CROP_SIZE, 600]);

  const e = resizeCropBox(start, 'e', 800, 0, 1200, 1600, opts);
  assert.deepEqual(e, [200, 200, 1000, 600]);
});

test('resizeCropBox preserves 4:6 portrait and 6:4 landscape ratios when locked', () => {
  const portraitStart = [200, 200, 400, 600];
  for (const handle of ['nw', 'n', 'ne', 'w', 'e', 'sw', 's', 'se']) {
    const resized = resizeCropBox(portraitStart, handle, 40, 60, 1200, 1600, {
      lockAspect: true,
      targetAspect: getTargetAspect('portrait')
    });
    const [x, y, w, h] = resized;
    assert.ok(x >= 0 && y >= 0 && x + w <= 1200 + 1e-6 && y + h <= 1600 + 1e-6);
    assert.ok(w >= MIN_CROP_SIZE && h >= MIN_CROP_SIZE);
    assert.ok(
      Math.abs(w / h - ASPECT_PORTRAIT) < 1e-3,
      `Handle ${handle} broke 4:6 aspect: ${w}/${h}`
    );
  }

  const landscapeStart = [200, 200, 600, 400];
  for (const handle of ['nw', 'n', 'ne', 'w', 'e', 'sw', 's', 'se']) {
    const resized = resizeCropBox(landscapeStart, handle, -30, 25, 1200, 1600, {
      lockAspect: true,
      targetAspect: getTargetAspect('landscape')
    });
    const [x, y, w, h] = resized;
    assert.ok(x >= 0 && y >= 0 && x + w <= 1200 + 1e-6 && y + h <= 1600 + 1e-6);
    assert.ok(w >= MIN_CROP_SIZE && h >= MIN_CROP_SIZE);
    assert.ok(
      Math.abs(w / h - ASPECT_LANDSCAPE) < 1e-3,
      `Handle ${handle} broke 6:4 aspect: ${w}/${h}`
    );
  }
});

test('snapBoxToAspect adjusts freeform box to locked 4:6 or 6:4 within page bounds', () => {
  const freeform = [100, 100, 500, 500];
  const portrait = snapBoxToAspect(freeform, ASPECT_PORTRAIT, 1200, 1600);
  assert.ok(Math.abs(portrait[2] / portrait[3] - ASPECT_PORTRAIT) < 1e-3);

  const landscape = snapBoxToAspect(freeform, ASPECT_LANDSCAPE, 1200, 1600);
  assert.ok(Math.abs(landscape[2] / landscape[3] - ASPECT_LANDSCAPE) < 1e-3);
});

test('displayDeltaToSourceDelta converts CSS pixel deltas to natural page pixels', () => {
  const [dx, dy] = displayDeltaToSourceDelta(50, 100, 340, 440, 1700, 2200);
  assert.equal(dx, 250);
  assert.equal(dy, 500);
});

test('ManualCropModal, App.jsx, and index.html expose required manual crop controls and a11y attributes', () => {
  const modalSource = fs.readFileSync(
    path.join(repoRoot, 'src/components/ManualCropModal.jsx'),
    'utf8'
  );
  const appSource = fs.readFileSync(path.join(repoRoot, 'src/App.jsx'), 'utf8');
  const htmlSource = fs.readFileSync(path.join(repoRoot, 'index.html'), 'utf8');

  assert.match(modalSource, /role="dialog"/);
  assert.match(modalSource, /aria-modal="true"/);
  assert.match(modalSource, /aria-labelledby="modal-crop-title"/);
  assert.match(modalSource, /Lock 4×6 Ratio/);
  assert.match(modalSource, /Freeform/);
  assert.match(modalSource, /Previous Page/);
  assert.match(modalSource, /Next Page/);
  assert.match(modalSource, /Escape/);

  assert.match(appSource, /<span>Crop Manually<\/span>/);
  assert.match(appSource, /<span>Adjust Crop<\/span>/);
  assert.match(appSource, /sheet-thumb sheet-thumb-btn/);
  assert.match(appSource, /Manual Crop/);

  assert.match(htmlSource, /Crop Manually/);
});
