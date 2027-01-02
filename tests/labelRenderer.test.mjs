import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  LABEL_TARGET_WIDTH,
  LABEL_TARGET_HEIGHT,
  AUTO_ORIENT_DEADBAND_RATIO,
  FIT_MODES,
  THERMAL_PRESETS,
  MARGIN_OPTIONS_MM,
  MIN_QUIET_ZONE_MM,
  marginMmToPixels,
  applyThermalEnhancement,
  configureCanvasSmoothing,
  normalizeRotationDeg,
  resolveAutoOrientation,
  computeLabelDrawLayout,
  renderCroppedLabelToCanvas
} from '../src/utils/labelRenderer.js';
import { LABEL_PRESETS, PRESET_GROUPS } from '../src/utils/labelPresets.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

function createMockCanvas() {
  const calls = [];
  const ctx = {
    fillStyle: '',
    fillRect(x, y, w, h) {
      calls.push({ op: 'fillRect', fillStyle: this.fillStyle, args: [x, y, w, h] });
    },
    save() {
      calls.push({ op: 'save' });
    },
    restore() {
      calls.push({ op: 'restore' });
    },
    translate(x, y) {
      calls.push({ op: 'translate', args: [x, y] });
    },
    rotate(rad) {
      calls.push({ op: 'rotate', args: [rad] });
    },
    drawImage(...args) {
      calls.push({ op: 'drawImage', args });
    }
  };

  return {
    width: 0,
    height: 0,
    calls,
    getContext(kind) {
      assert.equal(kind, '2d');
      return ctx;
    }
  };
}

test('normalizeRotationDeg wraps positive, negative, and multi-turn angles into [0, 360)', () => {
  assert.equal(normalizeRotationDeg(0), 0);
  assert.equal(normalizeRotationDeg(90), 90);
  assert.equal(normalizeRotationDeg(360), 0);
  assert.equal(normalizeRotationDeg(450), 90);
  assert.equal(normalizeRotationDeg(-90), 270);
});

test('computeLabelDrawLayout preserves exact 1:1 aspect ratio and 2 mm quiet-zone floor for square bounding boxes in Fit mode', () => {
  const layout = computeLabelDrawLayout({ sw: 1000, sh: 1000, rotationDeg: 0, fitMode: FIT_MODES.FIT });
  assert.equal(layout.canvasWidth, LABEL_TARGET_WIDTH);
  assert.equal(layout.canvasHeight, LABEL_TARGET_HEIGHT);
  assert.equal(layout.totalRotation, 0);
  assert.equal(layout.effectiveMarginPx, 24);
  assert.equal(layout.marginPx, 24);
  assert.equal(layout.drawW, 1152);
  assert.equal(layout.drawH, 1152);
  assert.equal(layout.scaleX, layout.scale);
  assert.equal(layout.scaleY, layout.scale);
  assert.equal(layout.drawW / layout.drawH, 1);
});

test('computeLabelDrawLayout auto-rotates wide bounding boxes to portrait and preserves aspect ratio in Fit mode', () => {
  // 1600x800 (2:1 wide) -> auto-rotated 90° to 800x1600 (1:2 tall) inside 1152x1752 printable area (24 px quiet zone)
  // scale = min(1152/800, 1752/1600) = min(1.44, 1.095) = 1.095
  const layout = computeLabelDrawLayout({ sw: 1600, sh: 800, rotationDeg: 0, fitMode: FIT_MODES.FIT });
  assert.equal(layout.baseRotation, 90);
  assert.equal(layout.totalRotation, 90);
  assert.equal(layout.canvasWidth, 1200);
  assert.equal(layout.canvasHeight, 1800);
  assert.equal(layout.effectiveMarginPx, 24);
  assert.equal(layout.drawW, 1752);
  assert.equal(layout.drawH, 876);
  assert.equal(layout.scaleX, layout.scale);
  assert.equal(layout.scaleY, layout.scale);
  assert.equal(layout.drawW / layout.drawH, 1600 / 800);
});

test('resolveAutoOrientation respects aspect deadband, square targets, matching orientations, and invalid inputs', () => {
  assert.equal(AUTO_ORIENT_DEADBAND_RATIO, 1.08);

  // Near-square source jitter inside deadband skips rotation on portrait and landscape targets
  assert.equal(resolveAutoOrientation(1001, 1000, 1200, 1800), 0);
  assert.equal(resolveAutoOrientation(1080, 1000, 1200, 1800), 0);
  assert.equal(resolveAutoOrientation(1000, 1080, 1800, 1200), 0);

  // Just outside deadband rotates only when source and target orientations differ
  assert.equal(resolveAutoOrientation(1081, 1000, 1200, 1800), 90);
  assert.equal(resolveAutoOrientation(1081, 1000, 1800, 1200), 0);
  assert.equal(resolveAutoOrientation(1000, 1081, 1800, 1200), 90);
  assert.equal(resolveAutoOrientation(1000, 1081, 1200, 1800), 0);

  // Square or near-square targets skip rotation regardless of source orientation
  assert.equal(resolveAutoOrientation(1600, 800, 1200, 1200), 0);
  assert.equal(resolveAutoOrientation(800, 1600, 1200, 1200), 0);
  assert.equal(resolveAutoOrientation(1600, 800, 1050, 1000), 0);

  // Non-finite / non-positive dimensions clamp to 1, invalid deadbandRatio < 1 falls back to default
  assert.equal(resolveAutoOrientation(NaN, 1000, 1200, 1800), 0);
  assert.equal(resolveAutoOrientation(0, -10, 1200, 1800), 0);
  assert.equal(resolveAutoOrientation(1600, 800, Infinity, 1800), 90);
  assert.equal(resolveAutoOrientation(1600, 800, Infinity, Infinity), 0);
  assert.equal(resolveAutoOrientation(1001, 1000, 1200, 1800, 0.5), 0);
  assert.equal(resolveAutoOrientation(1001, 1000, 1200, 1800, NaN), 0);
  assert.equal(resolveAutoOrientation(1001, 1000, 1200, 1800, 1), 90);
});

test('computeLabelDrawLayout skips rotation for near-square jitter on 4x6, wide crops on 4x4, and landscape crops on landscape targets', () => {
  // Near-square 1001x1000 jitter on 4x6 portrait target must not flip 90°
  const nearSquare4x6 = computeLabelDrawLayout({
    sw: 1001,
    sh: 1000,
    rotationDeg: 0,
    fitMode: FIT_MODES.FIT,
    targetWidth: 1200,
    targetHeight: 1800
  });
  assert.equal(nearSquare4x6.baseRotation, 0);
  assert.equal(nearSquare4x6.totalRotation, 0);
  assert.equal(nearSquare4x6.isQuarterTurn, false);

  // Wide 1600x800 crop on square 4x4 (1200x1200, 1152x1152 printable) target stays unrotated
  const wideOn4x4 = computeLabelDrawLayout({
    sw: 1600,
    sh: 800,
    rotationDeg: 0,
    fitMode: FIT_MODES.FIT,
    targetWidth: 1200,
    targetHeight: 1200
  });
  assert.equal(wideOn4x4.baseRotation, 0);
  assert.equal(wideOn4x4.totalRotation, 0);
  assert.equal(wideOn4x4.isQuarterTurn, false);
  assert.equal(wideOn4x4.effectiveMarginPx, 24);
  assert.equal(wideOn4x4.drawW, 1152);
  assert.equal(wideOn4x4.drawH, 576);

  // Landscape 1800x1200 crop on landscape 1800x1200 (1752x1152 printable) target stays at 0°
  const landscapeOnLandscape = computeLabelDrawLayout({
    sw: 1800,
    sh: 1200,
    rotationDeg: 0,
    fitMode: FIT_MODES.FIT,
    targetWidth: 1800,
    targetHeight: 1200
  });
  assert.equal(landscapeOnLandscape.baseRotation, 0);
  assert.equal(landscapeOnLandscape.totalRotation, 0);
  assert.equal(landscapeOnLandscape.isQuarterTurn, false);
  assert.equal(landscapeOnLandscape.effectiveMarginPx, 24);
  assert.equal(landscapeOnLandscape.scale, 1152 / 1200);
  assert.equal(landscapeOnLandscape.drawW, 1728);
  assert.equal(landscapeOnLandscape.drawH, 1152);
});

test('computeLabelDrawLayout enforces uniform 1.00x scaling and 24 px quiet-zone floor across carrier crops in Fit and Fill modes', () => {
  const carrierScenarios = [
    { name: '4x4 square on 4x6', sw: 1200, sh: 1200, targetWidth: 1200, targetHeight: 1800 },
    { name: '4x6 standard on 4x4', sw: 1200, sh: 1800, targetWidth: 1200, targetHeight: 1200 },
    { name: '4x6 standard on 4x6', sw: 1200, sh: 1800, targetWidth: 1200, targetHeight: 1800 },
    { name: '4x6.75 DocTab on 4x6', sw: 1200, sh: 2025, targetWidth: 1200, targetHeight: 1800 },
    { name: '8x4 waybill on 4x6', sw: 2400, sh: 1200, targetWidth: 1200, targetHeight: 1800 },
    { name: '8.5x5.5 receipt on 4x6', sw: 2550, sh: 1650, targetWidth: 1200, targetHeight: 1800 }
  ];

  for (const scenario of carrierScenarios) {
    for (const fitMode of [FIT_MODES.FIT, FIT_MODES.FILL]) {
      const layout = computeLabelDrawLayout({
        sw: scenario.sw,
        sh: scenario.sh,
        rotationDeg: 0,
        fitMode,
        marginMm: 0,
        targetWidth: scenario.targetWidth,
        targetHeight: scenario.targetHeight
      });

      assert.equal(layout.scaleX, layout.scale, `${scenario.name} (${fitMode}): scaleX must equal scale`);
      assert.equal(layout.scaleY, layout.scale, `${scenario.name} (${fitMode}): scaleY must equal scale`);
      assert.equal(layout.scaleX, layout.scaleY, `${scenario.name} (${fitMode}): scaleX must equal scaleY`);
      assert.ok(layout.effectiveMarginPx >= 24, `${scenario.name} (${fitMode}): effectiveMarginPx must be >= 24`);
      assert.equal(layout.marginPx, layout.effectiveMarginPx);

      const srcRatio = scenario.sw / scenario.sh;
      const drawnRatio = layout.drawW / layout.drawH;
      assert.ok(
        Math.abs(drawnRatio / srcRatio - 1) < 1e-9,
        `${scenario.name} (${fitMode}): aspect ratio distortion detected (${drawnRatio / srcRatio})`
      );

      const renderedW = layout.isQuarterTurn ? layout.drawH : layout.drawW;
      const renderedH = layout.isQuarterTurn ? layout.drawW : layout.drawH;
      const padX = (layout.canvasWidth - renderedW) / 2;
      const padY = (layout.canvasHeight - renderedH) / 2;
      assert.ok(padX >= 24 - 1e-9, `${scenario.name} (${fitMode}): horizontal padding ${padX} < 24 px`);
      assert.ok(padY >= 24 - 1e-9, `${scenario.name} (${fitMode}): vertical padding ${padY} < 24 px`);
    }
  }
});

test('renderCroppedLabelToCanvas keeps 1200x1800 portrait canvas across rapid 4x90° rotations with zero drift', () => {
  const canvas = createMockCanvas();
  const fakeSource = { naturalWidth: 2000, naturalHeight: 2000 };
  const cropSpec = { source: fakeSource, sx: 100, sy: 200, sw: 900, sh: 1100 };

  const layouts = [];
  let rotationDeg = 0;

  // Baseline at 0°
  const initialLayout = renderCroppedLabelToCanvas(canvas, cropSpec, {
    rotationDeg,
    fitMode: FIT_MODES.FIT
  });
  assert.equal(canvas.width, 1200);
  assert.equal(canvas.height, 1800);

  // Rapidly rotate 90° four times back to 0°
  for (let i = 0; i < 4; i += 1) {
    canvas.calls.length = 0;
    rotationDeg = normalizeRotationDeg(rotationDeg + 90);
    const layout = renderCroppedLabelToCanvas(canvas, cropSpec, {
      rotationDeg,
      fitMode: FIT_MODES.FIT
    });
    layouts.push({ rotationDeg, layout });

    // Every rotation must stay canonical 1200x1800 portrait with white background
    assert.equal(canvas.width, 1200);
    assert.equal(canvas.height, 1800);
    const fillOp = canvas.calls.find((c) => c.op === 'fillRect');
    assert.equal(fillOp.fillStyle, 'white');
    assert.deepEqual(fillOp.args, [0, 0, 1200, 1800]);

    const translateOp = canvas.calls.find((c) => c.op === 'translate');
    assert.deepEqual(translateOp.args, [600, 900]);

    // Aspect ratio of drawn image always equals source crop aspect ratio
    const drawOp = canvas.calls.find((c) => c.op === 'drawImage');
    const [, sx, sy, sw, sh, dx, dy, dw, dh] = drawOp.args;
    assert.deepEqual([sx, sy, sw, sh], [100, 200, 900, 1100]);
    assert.ok(Math.abs(dx - -dw / 2) < 1e-6);
    assert.ok(Math.abs(dy - -dh / 2) < 1e-6);
    assert.ok(Math.abs(dw / dh - sw / sh) < 1e-6);
  }

  assert.equal(rotationDeg, 0);
  assert.deepEqual(layouts[3].layout, initialLayout);
});

test('App.jsx and CSS implement FIT LOCKED header, Fit Ratio / Fill 4x6 toggle, and centered .label-sheet-frame', () => {
  const appSource = fs.readFileSync(path.join(repoRoot, 'src/App.jsx'), 'utf8');
  const indexCss = fs.readFileSync(path.join(repoRoot, 'src/index.css'), 'utf8');

  assert.match(appSource, /renderCroppedLabelToCanvas/, 'App.jsx must use renderCroppedLabelToCanvas');
  assert.match(appSource, /FIT LOCKED/, 'App.jsx must display FIT LOCKED indicator');
  assert.match(appSource, /Fit Ratio/, 'App.jsx must render Fit Ratio toggle button');
  assert.match(appSource, /Fill 4×6/, 'App.jsx must render Fill 4×6 toggle button');
  assert.match(
    appSource,
    /scaled uniformly with aspect ratio locked and safe quiet-zone margin/,
    'App.jsx live-region announcement must describe uniform aspect-locked Fill scaling'
  );
  assert.match(
    indexCss,
    /div\.label-sheet-frame\s*\{[^}]*align-items:\s*center;[^}]*justify-content:\s*center;/,
    'src/index.css must center content inside div.label-sheet-frame'
  );
});

test('marginMmToPixels converts 0, 2, and 4 mm at 300 DPI and computeLabelDrawLayout enforces quiet-zone floor', () => {
  assert.deepEqual(MARGIN_OPTIONS_MM, [0, 2, 4]);
  assert.equal(MIN_QUIET_ZONE_MM, 2);
  assert.equal(marginMmToPixels(0), 0);
  assert.equal(marginMmToPixels(2), 24);
  assert.equal(marginMmToPixels(4), 47);

  // marginMm: 0 still enforces the 2 mm (24 px) quiet-zone floor in Fit mode
  const fitWith0mm = computeLabelDrawLayout({
    sw: 1200,
    sh: 1800,
    fitMode: FIT_MODES.FIT,
    marginMm: 0
  });
  assert.equal(fitWith0mm.effectiveMarginPx, 24);
  assert.equal(fitWith0mm.marginPx, 24);
  assert.equal(fitWith0mm.printableWidth, 1152);
  assert.equal(fitWith0mm.printableHeight, 1752);
  assert.equal(fitWith0mm.scaleX, fitWith0mm.scale);
  assert.equal(fitWith0mm.scaleY, fitWith0mm.scale);

  // Fit mode honors user-selected 4 mm (47 px) margin
  const fitWith4mm = computeLabelDrawLayout({
    sw: 1200,
    sh: 1800,
    fitMode: FIT_MODES.FIT,
    marginMm: 4
  });
  assert.equal(fitWith4mm.effectiveMarginPx, 47);
  assert.equal(fitWith4mm.marginPx, 47);
  assert.equal(fitWith4mm.printableWidth, 1106);
  assert.equal(fitWith4mm.printableHeight, 1706);
  assert.ok(fitWith4mm.drawW <= 1106 && fitWith4mm.drawH <= 1706);
  assert.ok(Math.abs(fitWith4mm.drawW / fitWith4mm.drawH - 1200 / 1800) < 1e-9);

  // Fill mode applies the 2 mm (24 px) quiet-zone floor even when 4 mm is selected,
  // maximizing uniform label size without stretching or clipping
  const fillWith4mm = computeLabelDrawLayout({
    sw: 1000,
    sh: 1000,
    fitMode: FIT_MODES.FILL,
    marginMm: 4
  });
  assert.equal(fillWith4mm.effectiveMarginPx, 24);
  assert.equal(fillWith4mm.marginPx, 24);
  assert.equal(fillWith4mm.printableWidth, 1152);
  assert.equal(fillWith4mm.printableHeight, 1752);
  assert.equal(fillWith4mm.drawW, 1152);
  assert.equal(fillWith4mm.drawH, 1152);
  assert.equal(fillWith4mm.scaleX, fillWith4mm.scale);
  assert.equal(fillWith4mm.scaleY, fillWith4mm.scale);
  assert.equal(fillWith4mm.drawW / fillWith4mm.drawH, 1);
});

test('renderCroppedLabelToCanvas keeps drawn content strictly inside the quiet-zone inset box across all thermal presets', () => {
  const thermalPresets = LABEL_PRESETS.filter((p) => p.group === PRESET_GROUPS.THERMAL);
  assert.ok(thermalPresets.length >= 4);

  const fakeSource = { naturalWidth: 3000, naturalHeight: 3000 };
  const crops = [
    { source: fakeSource, sx: 0, sy: 0, sw: 1200, sh: 1200 },
    { source: fakeSource, sx: 0, sy: 0, sw: 1200, sh: 1800 },
    { source: fakeSource, sx: 0, sy: 0, sw: 1200, sh: 2025 },
    { source: fakeSource, sx: 0, sy: 0, sw: 2400, sh: 1200 },
    { source: fakeSource, sx: 0, sy: 0, sw: 2550, sh: 1650 }
  ];

  for (const preset of thermalPresets) {
    for (const cropSpec of crops) {
      for (const fitMode of [FIT_MODES.FIT, FIT_MODES.FILL]) {
        const canvas = createMockCanvas();
        const layout = renderCroppedLabelToCanvas(canvas, cropSpec, {
          fitMode,
          marginMm: 0,
          targetWidth: preset.widthPx,
          targetHeight: preset.heightPx
        });

        assert.equal(canvas.width, preset.widthPx);
        assert.equal(canvas.height, preset.heightPx);
        assert.ok(layout.effectiveMarginPx >= 24);
        assert.equal(layout.scaleX, layout.scale);
        assert.equal(layout.scaleY, layout.scale);

        const drawOp = canvas.calls.find((c) => c.op === 'drawImage');
        const [, , , sw, sh, dx, dy, dw, dh] = drawOp.args;
        assert.ok(Math.abs(dw / dh - sw / sh) < 1e-9);
        assert.ok(Math.abs(dx - -dw / 2) < 1e-9);
        assert.ok(Math.abs(dy - -dh / 2) < 1e-9);

        const renderedW = layout.isQuarterTurn ? dh : dw;
        const renderedH = layout.isQuarterTurn ? dw : dh;
        const left = canvas.width / 2 - renderedW / 2;
        const right = canvas.width / 2 + renderedW / 2;
        const top = canvas.height / 2 - renderedH / 2;
        const bottom = canvas.height / 2 + renderedH / 2;

        assert.ok(left >= layout.effectiveMarginPx - 1e-9, `${preset.id} (${fitMode}): left ${left} < inset`);
        assert.ok(right <= canvas.width - layout.effectiveMarginPx + 1e-9, `${preset.id} (${fitMode}): right ${right} > inset`);
        assert.ok(top >= layout.effectiveMarginPx - 1e-9, `${preset.id} (${fitMode}): top ${top} < inset`);
        assert.ok(bottom <= canvas.height - layout.effectiveMarginPx + 1e-9, `${preset.id} (${fitMode}): bottom ${bottom} > inset`);
      }
    }
  }
});

test('applyThermalEnhancement preserves Original, boosts Crisp Barcode contrast, and binarizes B&W Threshold', () => {
  const sample = () => ({
    data: new Uint8ClampedArray([
      40, 45, 50, 255,   // dark ink
      140, 140, 140, 255, // mid-gray
      225, 220, 215, 255  // faint paper background
    ])
  });

  const orig = sample();
  applyThermalEnhancement(orig, THERMAL_PRESETS.ORIGINAL);
  assert.deepEqual(Array.from(orig.data.slice(0, 4)), [40, 45, 50, 255]);

  const crisp = sample();
  applyThermalEnhancement(crisp, THERMAL_PRESETS.CRISP);
  // Dark ink crushed to pure black, paper background cleaned to pure white, mid-gray stays grayscale
  assert.deepEqual(Array.from(crisp.data.slice(0, 4)), [0, 0, 0, 255]);
  assert.equal(crisp.data[4], crisp.data[5]);
  assert.equal(crisp.data[5], crisp.data[6]);
  assert.deepEqual(Array.from(crisp.data.slice(8, 12)), [255, 255, 255, 255]);

  const bw = sample();
  applyThermalEnhancement(bw, THERMAL_PRESETS.THRESHOLD);
  assert.deepEqual(Array.from(bw.data.slice(0, 4)), [0, 0, 0, 255]);
  assert.deepEqual(Array.from(bw.data.slice(4, 8)), [0, 0, 0, 255]);
  assert.deepEqual(Array.from(bw.data.slice(8, 12)), [255, 255, 255, 255]);
});

function createReadbackMockCanvas() {
  const calls = [];
  const contextRequests = [];
  const ctx = {
    fillStyle: '',
    fillRect(x, y, w, h) {
      calls.push({ op: 'fillRect', fillStyle: this.fillStyle, args: [x, y, w, h] });
    },
    save() {
      calls.push({ op: 'save' });
    },
    restore() {
      calls.push({ op: 'restore' });
    },
    translate(x, y) {
      calls.push({ op: 'translate', args: [x, y] });
    },
    rotate(rad) {
      calls.push({ op: 'rotate', args: [rad] });
    },
    drawImage(...args) {
      calls.push({ op: 'drawImage', args });
    },
    getImageData(x, y, w, h) {
      calls.push({ op: 'getImageData', args: [x, y, w, h] });
      return {
        width: w,
        height: h,
        data: new Uint8ClampedArray(w * h * 4)
      };
    },
    putImageData(imageData, x, y) {
      calls.push({
        op: 'putImageData',
        args: [x, y, imageData.width, imageData.height]
      });
    }
  };

  return {
    width: 0,
    height: 0,
    calls,
    contextRequests,
    getContext(kind, options) {
      contextRequests.push({ kind, options });
      assert.equal(kind, '2d');
      return ctx;
    }
  };
}

test('renderCroppedLabelToCanvas requests willReadFrequently and scopes getImageData/putImageData to drawn bounds', () => {
  const fakeSource = { naturalWidth: 2000, naturalHeight: 2000 };
  const portraitCrop = { source: fakeSource, sx: 0, sy: 0, sw: 1200, sh: 1800 };

  // 0 mm margin, Fill mode -> uniform contain inside 24 px quiet-zone floor: 1152x1728 centered at [24, 36]
  const canvas0 = createReadbackMockCanvas();
  renderCroppedLabelToCanvas(canvas0, portraitCrop, {
    fitMode: FIT_MODES.FILL,
    marginMm: 0,
    thermalPreset: THERMAL_PRESETS.CRISP
  });
  assert.deepEqual(canvas0.contextRequests, [
    { kind: '2d', options: { willReadFrequently: true } }
  ]);
  assert.deepEqual(
    canvas0.calls.find((c) => c.op === 'getImageData')?.args,
    [24, 36, 1152, 1728]
  );
  assert.deepEqual(
    canvas0.calls.find((c) => c.op === 'putImageData')?.args,
    [24, 36, 1152, 1728]
  );

  // 2 mm margin (24 px), Fill mode -> [24, 36, 1152, 1728]
  const canvas2 = createReadbackMockCanvas();
  renderCroppedLabelToCanvas(canvas2, portraitCrop, {
    fitMode: FIT_MODES.FILL,
    marginMm: 2,
    thermalPreset: THERMAL_PRESETS.CRISP
  });
  assert.deepEqual(
    canvas2.calls.find((c) => c.op === 'getImageData')?.args,
    [24, 36, 1152, 1728]
  );
  assert.deepEqual(
    canvas2.calls.find((c) => c.op === 'putImageData')?.args,
    [24, 36, 1152, 1728]
  );

  // 4 mm margin, Fill mode -> uses 24 px quiet-zone floor to maximize uniform size: [24, 36, 1152, 1728]
  const canvas4 = createReadbackMockCanvas();
  renderCroppedLabelToCanvas(canvas4, portraitCrop, {
    fitMode: FIT_MODES.FILL,
    marginMm: 4,
    thermalPreset: THERMAL_PRESETS.THRESHOLD
  });
  assert.deepEqual(
    canvas4.calls.find((c) => c.op === 'getImageData')?.args,
    [24, 36, 1152, 1728]
  );
  assert.deepEqual(
    canvas4.calls.find((c) => c.op === 'putImageData')?.args,
    [24, 36, 1152, 1728]
  );

  // Wide crop auto-rotated 90° in Fit mode with 0 mm margin -> 24 px quiet-zone floor: 876x1752 centered at [162, 24]
  const wideCrop = { source: fakeSource, sx: 0, sy: 0, sw: 1600, sh: 800 };
  const canvasWideFit = createReadbackMockCanvas();
  renderCroppedLabelToCanvas(canvasWideFit, wideCrop, {
    fitMode: FIT_MODES.FIT,
    marginMm: 0,
    thermalPreset: THERMAL_PRESETS.CRISP
  });
  assert.deepEqual(
    canvasWideFit.calls.find((c) => c.op === 'getImageData')?.args,
    [162, 24, 876, 1752]
  );
  assert.deepEqual(
    canvasWideFit.calls.find((c) => c.op === 'putImageData')?.args,
    [162, 24, 876, 1752]
  );

  // Wide crop auto-rotated 90° in Fit mode with 4 mm margin -> fractional halfW (426.5) floors origin and ceils opposite edge
  const canvasWideFit4 = createReadbackMockCanvas();
  renderCroppedLabelToCanvas(canvasWideFit4, wideCrop, {
    fitMode: FIT_MODES.FIT,
    marginMm: 4,
    thermalPreset: THERMAL_PRESETS.CRISP
  });
  assert.deepEqual(
    canvasWideFit4.calls.find((c) => c.op === 'getImageData')?.args,
    [173, 47, 854, 1706]
  );
  assert.deepEqual(
    canvasWideFit4.calls.find((c) => c.op === 'putImageData')?.args,
    [173, 47, 854, 1706]
  );

  // Non-quarter-turn rotation clamps bounding box to canvas bounds (drawW=768, drawH=1152 -> 45° bbox ~1357.65 px)
  const canvas45 = createReadbackMockCanvas();
  renderCroppedLabelToCanvas(canvas45, portraitCrop, {
    rotationDeg: 45,
    fitMode: FIT_MODES.FILL,
    marginMm: 0,
    thermalPreset: THERMAL_PRESETS.CRISP
  });
  assert.deepEqual(
    canvas45.calls.find((c) => c.op === 'getImageData')?.args,
    [0, 221, 1200, 1358]
  );

  // Original preset skips getImageData/putImageData altogether
  const canvasOrig = createReadbackMockCanvas();
  renderCroppedLabelToCanvas(canvasOrig, portraitCrop, {
    fitMode: FIT_MODES.FIT,
    marginMm: 4,
    thermalPreset: THERMAL_PRESETS.ORIGINAL
  });
  assert.equal(canvasOrig.calls.find((c) => c.op === 'getImageData'), undefined);
  assert.equal(canvasOrig.calls.find((c) => c.op === 'putImageData'), undefined);
});

test('applyThermalEnhancement LUT matches reference formula accurately and supports unaligned buffer fallback', () => {
  const refCrisp = (r, g, b) => {
    const lum = 0.299 * r + 0.587 * g + 0.114 * b;
    if (lum <= 85) return 0;
    if (lum >= 210) return 255;
    const t = (lum - 85) / 125;
    const curved = t < 0.5 ? 2 * t * t : 1 - 2 * (1 - t) * (1 - t);
    return Math.round(curved * 255);
  };
  const refThreshold = (r, g, b) => {
    const lum = 0.299 * r + 0.587 * g + 0.114 * b;
    return lum < 172 ? 0 : 255;
  };

  // Exhaustive 0..255 grayscale sweep: exact match for both threshold and crisp
  const grayCrisp = new Uint8ClampedArray(256 * 4);
  const grayThreshold = new Uint8ClampedArray(256 * 4);
  for (let v = 0; v < 256; v += 1) {
    const idx = v * 4;
    grayCrisp[idx] = v;
    grayCrisp[idx + 1] = v;
    grayCrisp[idx + 2] = v;
    grayCrisp[idx + 3] = 128;
    grayThreshold[idx] = v;
    grayThreshold[idx + 1] = v;
    grayThreshold[idx + 2] = v;
    grayThreshold[idx + 3] = 128;
  }

  applyThermalEnhancement({ data: grayCrisp }, THERMAL_PRESETS.CRISP);
  applyThermalEnhancement({ data: grayThreshold }, THERMAL_PRESETS.THRESHOLD);

  for (let v = 0; v < 256; v += 1) {
    const idx = v * 4;
    const expectedCrisp = refCrisp(v, v, v);
    const expectedThreshold = refThreshold(v, v, v);
    assert.deepEqual(
      Array.from(grayCrisp.slice(idx, idx + 4)),
      [expectedCrisp, expectedCrisp, expectedCrisp, 255]
    );
    assert.deepEqual(
      Array.from(grayThreshold.slice(idx, idx + 4)),
      [expectedThreshold, expectedThreshold, expectedThreshold, 255]
    );
  }

  // Near-gray / color samples stay within <= 2 channel units in crisp mode
  const colorSamples = [
    [40, 45, 50],
    [120, 122, 118],
    [147, 148, 146],
    [175, 173, 176],
    [225, 220, 215]
  ];
  const colorBuf = new Uint8ClampedArray(colorSamples.length * 4);
  colorSamples.forEach(([r, g, b], p) => {
    colorBuf[p * 4] = r;
    colorBuf[p * 4 + 1] = g;
    colorBuf[p * 4 + 2] = b;
    colorBuf[p * 4 + 3] = 255;
  });
  applyThermalEnhancement({ data: colorBuf }, THERMAL_PRESETS.CRISP);
  colorSamples.forEach(([r, g, b], p) => {
    const expected = refCrisp(r, g, b);
    assert.ok(
      Math.abs(colorBuf[p * 4] - expected) <= 2,
      `crisp channel diff exceeded 2 for [${r},${g},${b}]: got ${colorBuf[p * 4]}, expected ${expected}`
    );
    assert.equal(colorBuf[p * 4], colorBuf[p * 4 + 1]);
    assert.equal(colorBuf[p * 4 + 1], colorBuf[p * 4 + 2]);
    assert.equal(colorBuf[p * 4 + 3], 255);
  });

  // Unaligned byteOffset fallback matches aligned Uint32Array path identically
  const seedPixels = [40, 45, 50, 200, 140, 142, 138, 180, 225, 220, 215, 255];
  for (const preset of [THERMAL_PRESETS.CRISP, THERMAL_PRESETS.THRESHOLD]) {
    const aligned = new Uint8ClampedArray(seedPixels);
    applyThermalEnhancement({ data: aligned }, preset);

    const backing = new ArrayBuffer(seedPixels.length + 3);
    const unaligned = new Uint8ClampedArray(backing, 1, seedPixels.length);
    unaligned.set(seedPixels);
    applyThermalEnhancement({ data: unaligned }, preset);

    assert.deepEqual(Array.from(unaligned), Array.from(aligned));
  }

  // Non-multiple-of-4 byteLength processes full pixels and leaves trailing bytes intact
  const oddLen = new Uint8ClampedArray([40, 45, 50, 128, 225, 220, 215, 128, 77, 88]);
  applyThermalEnhancement({ data: oddLen }, THERMAL_PRESETS.THRESHOLD);
  assert.deepEqual(Array.from(oddLen), [0, 0, 0, 255, 255, 255, 255, 255, 77, 88]);
});

test('configureCanvasSmoothing disables smoothing for threshold or near-integer scales >= 1 and uses high quality otherwise', () => {
  const ctx = {};

  // Near-integer scales >= 1 disable smoothing
  for (const scale of [0.98, 0.99, 1.0, 1.01, 1.02, 2.0, 2.015, 3.0]) {
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'low';
    const enabled = configureCanvasSmoothing(ctx, {
      scale,
      thermalPreset: THERMAL_PRESETS.ORIGINAL
    });
    assert.equal(enabled, false, `expected smoothing disabled at scale=${scale}`);
    assert.equal(ctx.imageSmoothingEnabled, false);
  }

  // Fractional or sub-1 scales enable high-quality smoothing in non-threshold modes
  for (const scale of [0.5, 0.75, 0.95, 1.0417, 1.25, 1.5, 2.5]) {
    ctx.imageSmoothingEnabled = false;
    ctx.imageSmoothingQuality = 'low';
    const enabled = configureCanvasSmoothing(ctx, {
      scale,
      thermalPreset: THERMAL_PRESETS.ORIGINAL
    });
    assert.equal(enabled, true, `expected smoothing enabled at scale=${scale}`);
    assert.equal(ctx.imageSmoothingEnabled, true);
    assert.equal(ctx.imageSmoothingQuality, 'high');
  }

  // Threshold preset always disables smoothing regardless of scale
  for (const scale of [0.5, 1.0417, 1.5]) {
    ctx.imageSmoothingEnabled = true;
    const enabled = configureCanvasSmoothing(ctx, {
      scale,
      thermalPreset: THERMAL_PRESETS.THRESHOLD
    });
    assert.equal(enabled, false);
    assert.equal(ctx.imageSmoothingEnabled, false);
  }
});

test('renderCroppedLabelToCanvas configures canvas smoothing before drawImage for integer, fractional, and threshold modes', () => {
  const createSmoothingTrackingCanvas = () => {
    const drawSmoothingStates = [];
    const ctx = {
      fillStyle: '',
      imageSmoothingEnabled: true,
      imageSmoothingQuality: 'low',
      fillRect() {},
      save() {},
      restore() {},
      translate() {},
      rotate() {},
      drawImage() {
        drawSmoothingStates.push({
          enabled: this.imageSmoothingEnabled,
          quality: this.imageSmoothingQuality
        });
      }
    };
    return {
      width: 0,
      height: 0,
      drawSmoothingStates,
      getContext: () => ctx
    };
  };

  // 1:1 printable size (1152x1752 on 1200x1800 with 24px quiet zone -> scale === 1.0) disables smoothing
  const intCanvas = createSmoothingTrackingCanvas();
  renderCroppedLabelToCanvas(
    intCanvas,
    { source: {}, sx: 0, sy: 0, sw: 1152, sh: 1752 },
    { thermalPreset: THERMAL_PRESETS.ORIGINAL }
  );
  assert.deepEqual(intCanvas.drawSmoothingStates, [{ enabled: false, quality: 'low' }]);

  // Fractional downscale (2000x3000 -> scale ~0.576) enables high-quality smoothing
  const fracCanvas = createSmoothingTrackingCanvas();
  renderCroppedLabelToCanvas(
    fracCanvas,
    { source: {}, sx: 0, sy: 0, sw: 2000, sh: 3000 },
    { thermalPreset: THERMAL_PRESETS.ORIGINAL }
  );
  assert.deepEqual(fracCanvas.drawSmoothingStates, [{ enabled: true, quality: 'high' }]);

  // Threshold mode disables smoothing even on fractional downscale
  const thresholdCanvas = createSmoothingTrackingCanvas();
  renderCroppedLabelToCanvas(
    thresholdCanvas,
    { source: {}, sx: 0, sy: 0, sw: 2000, sh: 3000 },
    { thermalPreset: THERMAL_PRESETS.THRESHOLD }
  );
  assert.deepEqual(thresholdCanvas.drawSmoothingStates, [{ enabled: false, quality: 'low' }]);
});
