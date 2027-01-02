import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  MIN_CROP_SIZE,
  ASPECT_PORTRAIT,
  ASPECT_LANDSCAPE,
  getPresetBaseAspect,
  getPresetCropLabels,
  detectCropOrientation,
  getTargetAspect,
  clampCropBox,
  roundAndClampCropBox,
  createCenteredCropBox,
  moveCropBox,
  snapBoxToAspect,
  displayDeltaToSourceDelta,
  resizeCropBox
} from '../src/utils/cropMath.js';
import {
  LABEL_PRESETS,
  getPresetById,
  isSheetPreset
} from '../src/utils/labelPresets.js';
import { AUTO_ORIENT_DEADBAND_RATIO } from '../src/utils/labelRenderer.js';
import { computeSheetSlotRects } from '../src/utils/sheetImposition.js';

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

test('getPresetBaseAspect computes exact portrait ratios for all thermal and sheet presets with 4:6 fallback', () => {
  assert.equal(getPresetBaseAspect(null), ASPECT_PORTRAIT);
  assert.equal(getPresetBaseAspect(undefined), ASPECT_PORTRAIT);

  assert.ok(Math.abs(getPresetBaseAspect(getPresetById('4x6')) - 4 / 6) < 1e-6);
  assert.ok(
    Math.abs(getPresetBaseAspect(getPresetById('4x6.75')) - 1200 / 2025) < 1e-6
  );
  assert.ok(Math.abs(getPresetBaseAspect(getPresetById('4x4')) - 1) < 1e-6);
  assert.ok(
    Math.abs(getPresetBaseAspect(getPresetById('a6')) - 1181 / 1772) < 1e-6
  );

  for (const preset of LABEL_PRESETS) {
    const baseAspect = getPresetBaseAspect(preset);
    assert.ok(baseAspect > 0 && baseAspect <= 1);
    if (isSheetPreset(preset)) {
      const slot = computeSheetSlotRects(preset)[0];
      const expected =
        Math.min(slot.safeW, slot.safeH) / Math.max(slot.safeW, slot.safeH);
      assert.ok(
        Math.abs(baseAspect - expected) < 1e-6,
        `Sheet preset ${preset.id} baseAspect mismatch: ${baseAspect} vs ${expected}`
      );
    } else {
      const expected =
        Math.min(preset.widthPx, preset.heightPx) /
        Math.max(preset.widthPx, preset.heightPx);
      assert.ok(
        Math.abs(baseAspect - expected) < 1e-6,
        `Thermal preset ${preset.id} baseAspect mismatch: ${baseAspect} vs ${expected}`
      );
    }
  }
});

test('getPresetCropLabels formats dynamic header, lock toggle, and orientation chip copy', () => {
  const fallback = getPresetCropLabels(null);
  assert.equal(fallback.title, 'ADJUST 4×6 CROP');
  assert.equal(fallback.lockButton, 'Lock 4×6 Ratio');
  assert.equal(fallback.isSquare, false);
  assert.equal(fallback.portraitChip, '4:6');
  assert.equal(fallback.landscapeChip, '6:4');

  const docTab = getPresetCropLabels(getPresetById('4x6.75'));
  assert.equal(docTab.title, 'ADJUST 4×6.75 CROP');
  assert.equal(docTab.lockButton, 'Lock 4×6.75 Ratio');
  assert.equal(docTab.isSquare, false);
  assert.equal(docTab.portraitChip, '4:6.75');
  assert.equal(docTab.landscapeChip, '6.75:4');

  const square = getPresetCropLabels(getPresetById('4x4'));
  assert.equal(square.title, 'ADJUST 4×4 CROP');
  assert.equal(square.lockButton, 'Lock 4×4 Ratio');
  assert.equal(square.isSquare, true);

  const sheet = getPresetCropLabels(getPresetById('letter-2up'));
  assert.equal(sheet.title, 'ADJUST LETTER 2-UP CROP');
  assert.equal(sheet.lockButton, 'Lock Letter 2-up Ratio');
  assert.equal(sheet.isSquare, false);
  assert.equal(sheet.portraitChip, 'Portrait');
  assert.equal(sheet.landscapeChip, 'Landscape');
});

test('preset-aware getTargetAspect, createCenteredCropBox, resizeCropBox, and snapBoxToAspect preserve every preset ratio within 0.001', () => {
  assert.equal(getTargetAspect('portrait'), ASPECT_PORTRAIT);
  assert.equal(getTargetAspect('landscape'), ASPECT_LANDSCAPE);

  for (const preset of LABEL_PRESETS) {
    const baseAspect = getPresetBaseAspect(preset);
    const portraitAspect = getTargetAspect('portrait', baseAspect);
    const landscapeAspect = getTargetAspect('landscape', baseAspect);
    assert.ok(Math.abs(portraitAspect - baseAspect) < 1e-6);
    assert.ok(Math.abs(landscapeAspect - 1 / baseAspect) < 1e-6);

    const centered = createCenteredCropBox(2550, 3300, 'portrait', 0.72, baseAspect);
    assert.ok(
      Math.abs(centered[2] / centered[3] - portraitAspect) < 1e-3,
      `${preset.id} createCenteredCropBox broke aspect`
    );

    for (const handle of ['nw', 'n', 'ne', 'w', 'e', 'sw', 's', 'se']) {
      const resized = resizeCropBox(centered, handle, 24, -18, 2550, 3300, {
        lockAspect: true,
        targetAspect: portraitAspect
      });
      assert.ok(
        Math.abs(resized[2] / resized[3] - portraitAspect) < 1e-3,
        `${preset.id} handle ${handle} broke portrait aspect`
      );
    }

    const snapped = snapBoxToAspect([400, 500, 1000, 1000], portraitAspect, 2550, 3300);
    assert.ok(
      Math.abs(snapped[2] / snapped[3] - portraitAspect) < 1e-3,
      `${preset.id} snapBoxToAspect broke portrait aspect`
    );
  }

  // Specific regression checks: 4px nudge on 4x6.75 DocTab and 4x4 square
  const docTabAspect = getPresetBaseAspect(getPresetById('4x6.75'));
  const docTabNudged = resizeCropBox([300, 300, 1200, 2025], 'e', 4, 0, 2550, 3300, {
    lockAspect: true,
    targetAspect: getTargetAspect('portrait', docTabAspect)
  });
  assert.ok(Math.abs(docTabNudged[2] / docTabNudged[3] - docTabAspect) < 1e-3);
  assert.ok(Math.abs(docTabNudged[2] - 1204) < 1e-3);

  const squareAspect = getPresetBaseAspect(getPresetById('4x4'));
  const squareNudged = resizeCropBox([300, 300, 1200, 1200], 'e', 4, 0, 2550, 3300, {
    lockAspect: true,
    targetAspect: getTargetAspect('portrait', squareAspect)
  });
  assert.ok(Math.abs(squareNudged[2] / squareNudged[3] - 1) < 1e-3);
  assert.ok(Math.abs(squareNudged[3] - 1204) < 1e-3);
});

test('detectCropOrientation applies near-square deadband to prevent 1px jitter flips', () => {
  assert.equal(AUTO_ORIENT_DEADBAND_RATIO, 1.08);
  assert.equal(detectCropOrientation([675, 1050, 1200, 1200], 'portrait'), 'portrait');
  assert.equal(detectCropOrientation([675, 1050, 1201, 1200], 'portrait'), 'portrait');
  assert.equal(detectCropOrientation([675, 1050, 1200, 1201], 'landscape'), 'landscape');
  assert.equal(detectCropOrientation([675, 1050, 1250, 1200], 'portrait'), 'portrait');
  assert.equal(detectCropOrientation([675, 1050, 1080, 1000], 'portrait'), 'portrait');
  assert.equal(detectCropOrientation([675, 1050, 1081, 1000], 'portrait'), 'landscape');
  assert.equal(detectCropOrientation([675, 1050, 1001, 1000], 'portrait', 0.5), 'portrait');

  // Clearly rectangular boxes still switch orientation cleanly
  assert.equal(detectCropOrientation([100, 100, 600, 400], 'portrait'), 'landscape');
  assert.equal(detectCropOrientation([100, 100, 400, 600], 'landscape'), 'portrait');
  assert.equal(detectCropOrientation(null, 'landscape'), 'landscape');
});

test('roundAndClampCropBox produces strictly in-bounds integer coordinates after rounding', () => {
  const edgeX = roundAndClampCropBox([100.5, 0, 899.5, 1000], 1000, 1000);
  assert.deepEqual(edgeX, [100, 0, 900, 1000]);
  assert.ok(edgeX.every(Number.isInteger));
  assert.ok(edgeX[0] >= 0 && edgeX[1] >= 0);
  assert.ok(edgeX[0] + edgeX[2] <= 1000 && edgeX[1] + edgeX[3] <= 1000);

  const edgeY = roundAndClampCropBox([0, 100.5, 1000, 899.5], 1000, 1000);
  assert.deepEqual(edgeY, [0, 100, 1000, 900]);
  assert.ok(edgeY[0] + edgeY[2] <= 1000 && edgeY[1] + edgeY[3] <= 1000);

  const clampedNegative = roundAndClampCropBox([-12.6, -5.4, 20.1, 2000.9], 1000, 1000);
  assert.deepEqual(clampedNegative, [0, 0, MIN_CROP_SIZE, 1000]);

  const tinyPage = roundAndClampCropBox([10.4, 10.6, 20.3, 20.7], 40, 50);
  assert.deepEqual(tinyPage, [0, 0, 40, 50]);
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
  assert.match(modalSource, /cropLabels\.title/);
  assert.match(modalSource, /cropLabels\.lockButton/);
  assert.match(modalSource, /!cropLabels\.isSquare/);
  assert.match(modalSource, /detectCropOrientation\(/);
  assert.match(modalSource, /roundAndClampCropBox\(/);
  assert.match(modalSource, /Freeform/);
  assert.match(modalSource, /Previous Page/);
  assert.match(modalSource, /Next Page/);
  assert.match(modalSource, /Escape/);

  assert.match(appSource, /activePreset=\{activePreset\}/);
  assert.match(appSource, /<span>Crop Manually<\/span>/);
  assert.match(appSource, /<span>Adjust Crop<\/span>/);
  assert.match(appSource, /sheet-thumb sheet-thumb-btn/);
  assert.match(appSource, /Manual Crop/);

  assert.match(htmlSource, /Crop Manually/);
});
