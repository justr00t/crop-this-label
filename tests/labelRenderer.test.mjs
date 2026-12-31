import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  LABEL_TARGET_WIDTH,
  LABEL_TARGET_HEIGHT,
  FIT_MODES,
  THERMAL_PRESETS,
  MARGIN_OPTIONS_MM,
  marginMmToPixels,
  applyThermalEnhancement,
  normalizeRotationDeg,
  computeLabelDrawLayout,
  renderCroppedLabelToCanvas
} from '../src/utils/labelRenderer.js';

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

test('computeLabelDrawLayout preserves exact 1:1 aspect ratio for square bounding boxes in Fit mode', () => {
  const layout = computeLabelDrawLayout({ sw: 1000, sh: 1000, rotationDeg: 0, fitMode: FIT_MODES.FIT });
  assert.equal(layout.canvasWidth, LABEL_TARGET_WIDTH);
  assert.equal(layout.canvasHeight, LABEL_TARGET_HEIGHT);
  assert.equal(layout.totalRotation, 0);
  assert.equal(layout.drawW, 1200);
  assert.equal(layout.drawH, 1200);
  assert.equal(layout.drawW / layout.drawH, 1);
});

test('computeLabelDrawLayout auto-rotates wide bounding boxes to portrait and preserves aspect ratio in Fit mode', () => {
  // 1600x800 (2:1 wide) -> auto-rotated 90° to 800x1600 (1:2 tall) inside 1200x1800
  // scale = min(1200/800, 1800/1600) = min(1.5, 1.125) = 1.125
  const layout = computeLabelDrawLayout({ sw: 1600, sh: 800, rotationDeg: 0, fitMode: FIT_MODES.FIT });
  assert.equal(layout.baseRotation, 90);
  assert.equal(layout.totalRotation, 90);
  assert.equal(layout.canvasWidth, 1200);
  assert.equal(layout.canvasHeight, 1800);
  assert.equal(layout.drawW, 1800);
  assert.equal(layout.drawH, 900);
  assert.equal(layout.drawW / layout.drawH, 1600 / 800);
});

test('computeLabelDrawLayout scales edge-to-edge in Fill 4x6 mode for both portrait and rotated crops', () => {
  const squareFill = computeLabelDrawLayout({ sw: 1000, sh: 1000, rotationDeg: 0, fitMode: FIT_MODES.FILL });
  assert.equal(squareFill.drawW, 1200);
  assert.equal(squareFill.drawH, 1800);

  const wideFill = computeLabelDrawLayout({ sw: 1600, sh: 800, rotationDeg: 0, fitMode: FIT_MODES.FILL });
  assert.equal(wideFill.totalRotation, 90);
  assert.equal(wideFill.drawW, 1800);
  assert.equal(wideFill.drawH, 1200);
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
    indexCss,
    /div\.label-sheet-frame\s*\{[^}]*align-items:\s*center;[^}]*justify-content:\s*center;/,
    'src/index.css must center content inside div.label-sheet-frame'
  );
});

test('marginMmToPixels converts 0, 2, and 4 mm at 300 DPI and computeLabelDrawLayout reserves quiet-zone margins', () => {
  assert.deepEqual(MARGIN_OPTIONS_MM, [0, 2, 4]);
  assert.equal(marginMmToPixels(0), 0);
  assert.equal(marginMmToPixels(2), 24);
  assert.equal(marginMmToPixels(4), 47);

  const fitWith2mm = computeLabelDrawLayout({
    sw: 1200,
    sh: 1800,
    fitMode: FIT_MODES.FIT,
    marginMm: 2
  });
  assert.equal(fitWith2mm.canvasWidth, 1200);
  assert.equal(fitWith2mm.canvasHeight, 1800);
  assert.equal(fitWith2mm.marginPx, 24);
  assert.equal(fitWith2mm.printableWidth, 1152);
  assert.equal(fitWith2mm.printableHeight, 1752);
  assert.ok(fitWith2mm.drawW <= 1152 && fitWith2mm.drawH <= 1752);
  assert.ok(Math.abs(fitWith2mm.drawW / fitWith2mm.drawH - 1200 / 1800) < 1e-6);

  const fillWith4mm = computeLabelDrawLayout({
    sw: 1000,
    sh: 1000,
    fitMode: FIT_MODES.FILL,
    marginMm: 4
  });
  assert.equal(fillWith4mm.marginPx, 47);
  assert.equal(fillWith4mm.drawW, 1200 - 94);
  assert.equal(fillWith4mm.drawH, 1800 - 94);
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
