/**
 * Deterministic multi-carrier ONNX benchmark comparing anisotropic 640x640
 * stretch preprocessing vs. Ultralytics centered letterbox (114/255 gray pad)
 * against src/assets/label-model.onnx.
 *
 * All synthetic carrier sheets are strictly fictional and PII-free.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

import {
  DETECTION_TARGET_SIZE,
  preprocessRgbaToNchw,
  getTopDetections
} from '../src/utils/detectionPostProcess.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const require = createRequire(import.meta.url);
const ort = require('onnxruntime-web');

const LETTERBOX_PAD = 114;

// Deterministic Code-128-style bar/space module widths (fictional placeholder)
const BARCODE_PATTERN = [
  2, 1, 2, 2, 2, 2, 1, 2, 1, 1, 3, 2, 2, 1, 1, 3, 1, 2, 2, 2, 1, 1, 2, 3,
  1, 1, 2, 2, 3, 1, 1, 2, 2, 1, 2, 2, 1, 3, 1, 1, 2, 2, 1, 2, 3, 1, 1, 2,
  2, 1, 1, 2, 3, 2, 1, 1, 2, 2, 1, 3, 2, 1, 1, 2, 2, 2, 1, 2, 1, 2, 3, 1,
  2, 1, 2, 2, 1, 1, 3, 2, 1, 2, 2, 1, 1, 3, 2, 1, 2, 2, 1, 1, 2, 3, 1, 2,
  2, 1, 3, 1, 1, 2, 2, 2, 1, 1, 2, 2, 2, 1, 3, 1, 1, 2, 1, 2, 2, 3, 1, 1,
  2, 1, 2, 2, 2, 1, 1, 2, 3, 1, 2, 1, 1, 2, 2, 2, 1, 3, 1, 1, 2, 2, 2, 1,
  1, 2, 2, 1, 3, 1, 2, 1, 1, 2, 3, 1, 1, 2, 2, 2, 1, 2, 1, 1, 3, 2, 2, 1,
  2, 3, 3, 1, 1, 1, 2
];

function createRgbaSurface(width, height, bg = [255, 255, 255]) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = bg[0];
    data[i + 1] = bg[1];
    data[i + 2] = bg[2];
    data[i + 3] = 255;
  }
  return { width, height, data };
}

function fillRect(surface, x, y, w, h, rgb) {
  const x0 = Math.max(0, Math.floor(x));
  const y0 = Math.max(0, Math.floor(y));
  const x1 = Math.min(surface.width, Math.ceil(x + w));
  const y1 = Math.min(surface.height, Math.ceil(y + h));
  const { data, width } = surface;
  for (let py = y0; py < y1; py++) {
    let idx = (py * width + x0) * 4;
    for (let px = x0; px < x1; px++) {
      data[idx] = rgb[0];
      data[idx + 1] = rgb[1];
      data[idx + 2] = rgb[2];
      data[idx + 3] = 255;
      idx += 4;
    }
  }
}

function strokeRect(surface, x, y, w, h, lineWidth, rgb) {
  const lw = Math.max(1, Math.round(lineWidth));
  fillRect(surface, x, y, w, lw, rgb);
  fillRect(surface, x, y + h - lw, w, lw, rgb);
  fillRect(surface, x, y, lw, h, rgb);
  fillRect(surface, x + w - lw, y, lw, h, rgb);
}

function drawTextLines(surface, x, y, widths, lineHeight, gap, rgb = [20, 20, 20]) {
  let cy = y;
  for (const w of widths) {
    // Broken word segments to resemble realistic text density
    let cx = x;
    const segs = 4;
    const segGap = Math.max(2, lineHeight * 0.6);
    const segW = Math.max(4, (w - segGap * (segs - 1)) / segs);
    for (let s = 0; s < segs; s++) {
      const thisW = s === segs - 1 ? segW * 0.7 : segW;
      fillRect(surface, cx, cy, thisW, lineHeight, rgb);
      cx += segW + segGap;
    }
    cy += lineHeight + gap;
  }
}

function drawBarcode(surface, x, y, width, height) {
  const totalModules = BARCODE_PATTERN.reduce((acc, v) => acc + v, 0);
  const moduleW = width / totalModules;
  let cx = x;
  for (let i = 0; i < BARCODE_PATTERN.length; i++) {
    const sw = BARCODE_PATTERN[i] * moduleW;
    if (i % 2 === 0) {
      fillRect(surface, cx, y, Math.max(1, sw), height, [0, 0, 0]);
    }
    cx += sw;
  }
}

/**
 * Draws a strictly fictional, PII-free 4x6-style shipping label inside [lx, ly, lw, lh].
 */
function drawSyntheticLabel(surface, lx, ly, lw, lh) {
  const black = [0, 0, 0];
  const white = [255, 255, 255];
  const border = Math.max(2, Math.round(Math.min(lw, lh) * 0.008));

  fillRect(surface, lx, ly, lw, lh, white);
  strokeRect(surface, lx, ly, lw, lh, border, black);

  // Top service header band
  const topBandH = lh * 0.165;
  const serviceBoxW = lw * 0.25;
  fillRect(surface, lx + serviceBoxW, ly, border, topBandH, black);

  // Bold service class glyph block ("P" shape)
  const gx = lx + serviceBoxW * 0.25;
  const gy = ly + topBandH * 0.18;
  const gw = serviceBoxW * 0.5;
  const gh = topBandH * 0.64;
  const stroke = Math.max(3, gw * 0.24);
  fillRect(surface, gx, gy, stroke, gh, black);
  fillRect(surface, gx, gy, gw, stroke, black);
  fillRect(surface, gx, gy + gh * 0.45, gw, stroke, black);
  fillRect(surface, gx + gw - stroke, gy, stroke, gh * 0.55, black);

  // Postage indicia box top-right
  const indW = lw * 0.30;
  const indH = topBandH * 0.65;
  const indX = lx + lw - indW - lw * 0.035;
  const indY = ly + topBandH * 0.15;
  strokeRect(surface, indX, indY, indW, indH, Math.max(2, border * 0.7), black);
  drawTextLines(
    surface,
    indX + indW * 0.1,
    indY + indH * 0.18,
    [indW * 0.8, indW * 0.72, indW * 0.78],
    Math.max(2, indH * 0.12),
    Math.max(2, indH * 0.12)
  );

  // Thick divider under top band
  fillRect(surface, lx, ly + topBandH, lw, Math.max(3, border * 1.6), black);

  // Routing title band
  const routeY = ly + topBandH + Math.max(3, border * 1.6);
  const routeH = lh * 0.095;
  fillRect(surface, lx + lw * 0.14, routeY + routeH * 0.22, lw * 0.72, routeH * 0.28, black);
  fillRect(surface, lx + lw * 0.22, routeY + routeH * 0.64, lw * 0.56, routeH * 0.15, [40, 40, 40]);
  fillRect(surface, lx, routeY + routeH, lw, Math.max(2, border), black);

  // Fictional sender block (FROM)
  const fromY = routeY + routeH + lh * 0.03;
  drawTextLines(
    surface,
    lx + lw * 0.045,
    fromY,
    [lw * 0.28, lw * 0.42, lw * 0.38, lw * 0.34],
    Math.max(2, lh * 0.015),
    Math.max(2, lh * 0.01)
  );

  // Fictional routing tag box on right
  const tagW = lw * 0.16;
  const tagH = lh * 0.055;
  strokeRect(surface, lx + lw - tagW - lw * 0.045, fromY, tagW, tagH, Math.max(2, border * 0.7), black);
  fillRect(surface, lx + lw - tagW - lw * 0.025, fromY + tagH * 0.3, tagW * 0.72, tagH * 0.4, black);

  // Fictional recipient block (SHIP TO)
  const toY = fromY + lh * 0.145;
  drawTextLines(
    surface,
    lx + lw * 0.1,
    toY,
    [lw * 0.54, lw * 0.62, lw * 0.50],
    Math.max(3, lh * 0.024),
    Math.max(3, lh * 0.016)
  );

  // Barcode band with thick top/bottom rules and generous quiet zones
  const bcTop = ly + lh * 0.66;
  fillRect(surface, lx, bcTop, lw, Math.max(3, border * 2), black);
  fillRect(surface, lx + lw * 0.22, bcTop + lh * 0.025, lw * 0.56, lh * 0.018, black);

  const quietX = lw * 0.085;
  drawBarcode(surface, lx + quietX, bcTop + lh * 0.06, lw - quietX * 2, lh * 0.155);

  // Fictional tracking number bar (0000 0000 ...)
  drawTextLines(
    surface,
    lx + lw * 0.16,
    bcTop + lh * 0.23,
    [lw * 0.68],
    Math.max(2, lh * 0.018),
    0
  );

  // Bottom thick rule + footer strip
  const footerY = ly + lh * 0.94;
  fillRect(surface, lx, footerY, lw, Math.max(2, border * 1.4), black);
  fillRect(surface, lx + lw * 0.18, footerY + lh * 0.022, lw * 0.64, lh * 0.014, [30, 30, 30]);
}

function drawSyntheticLabelRotated90(surface, lx, ly, lw, lh) {
  // Draw canonical portrait label (lh x lw) and rotate 90deg clockwise into [lx, ly, lw, lh]
  const tmp = createRgbaSurface(lh, lw, [255, 255, 255]);
  drawSyntheticLabel(tmp, 0, 0, lh, lw);
  for (let y = 0; y < lh; y++) {
    for (let x = 0; x < lw; x++) {
      // Source (sx, sy) mapped by 90deg CW: (x, y) -> sx = y, sy = lw - 1 - x
      const sx = y;
      const sy = lw - 1 - x;
      const sIdx = (sy * tmp.width + sx) * 4;
      const dx = Math.floor(lx + x);
      const dy = Math.floor(ly + y);
      if (dx >= 0 && dx < surface.width && dy >= 0 && dy < surface.height) {
        const dIdx = (dy * surface.width + dx) * 4;
        surface.data[dIdx] = tmp.data[sIdx];
        surface.data[dIdx + 1] = tmp.data[sIdx + 1];
        surface.data[dIdx + 2] = tmp.data[sIdx + 2];
        surface.data[dIdx + 3] = 255;
      }
    }
  }
}

function drawDashedHorizontalLine(surface, x0, x1, y, rgb = [150, 150, 150]) {
  for (let x = x0; x < x1; x += 24) {
    fillRect(surface, x, y, Math.min(14, x1 - x), 2, rgb);
  }
}

function buildFixtures() {
  const fixtures = [];

  // 1. US Letter (8.5x11", 850x1100) — portrait sheet with 4x6 label in upper half + packing slip below
  {
    const s = createRgbaSurface(850, 1100, [255, 255, 255]);
    const gt = [225, 70, 400, 600];
    drawSyntheticLabel(s, ...gt);
    drawDashedHorizontalLine(s, 55, 795, 740);
    drawTextLines(s, 80, 790, [480, 620, 540, 420], 10, 12, [110, 110, 110]);
    fixtures.push({ name: 'US Letter (8.5x11)', surface: s, groundTruth: gt });
  }

  // 2. A4 (595x842 -> 826x1169) — portrait A4 sheet with 4x6 label + receipt notes
  {
    const s = createRgbaSurface(826, 1169, [255, 255, 255]);
    const gt = [213, 85, 400, 600];
    drawSyntheticLabel(s, ...gt);
    drawDashedHorizontalLine(s, 55, 771, 760);
    drawTextLines(s, 75, 815, [460, 590, 500], 10, 12, [110, 110, 110]);
    fixtures.push({ name: 'A4 (210x297mm)', surface: s, groundTruth: gt });
  }

  // 3. Half-sheet (8.5x5.5", 850x550) — landscape half-sheet with 6x4 landscape label
  {
    const s = createRgbaSurface(850, 550, [255, 255, 255]);
    const gt = [125, 75, 600, 400];
    drawSyntheticLabelRotated90(s, ...gt);
    fixtures.push({ name: 'Half-sheet (8.5x5.5)', surface: s, groundTruth: gt });
  }

  // 4. Wide carrier receipt (11x4.25", 1100x425) — 6x4 landscape label on left + receipt stub on right
  {
    const s = createRgbaSurface(1100, 425, [255, 255, 255]);
    const gt = [40, 22, 570, 380];
    drawSyntheticLabelRotated90(s, ...gt);
    drawTextLines(s, 670, 80, [340, 360, 310, 290], 8, 16, [130, 130, 130]);
    fixtures.push({ name: 'Carrier Receipt (11x4.25)', surface: s, groundTruth: gt });
  }

  // 5. Tall mobile marketplace screenshot (1170x2532) — 2.16x tall screenshot
  {
    const s = createRgbaSurface(1170, 2532, [242, 242, 247]);
    // Top phone status bar & marketplace app nav header
    fillRect(s, 0, 0, 1170, 190, [32, 34, 42]);
    fillRect(s, 380, 95, 410, 36, [235, 235, 240]);
    // White card area with 4x6 shipping label
    const gt = [185, 420, 800, 1200];
    drawSyntheticLabel(s, ...gt);
    // Bottom marketplace action button & tab bar
    fillRect(s, 110, 1840, 950, 110, [48, 92, 168]);
    fillRect(s, 0, 2350, 1170, 182, [255, 255, 255]);
    fixtures.push({ name: 'Mobile Screenshot (1170x2532)', surface: s, groundTruth: gt });
  }

  // 6. Wide desktop screenshot (2560x1080) — 2.37x ultrawide browser screenshot
  {
    const s = createRgbaSurface(2560, 1080, [236, 238, 242]);
    // Browser chrome top bar
    fillRect(s, 0, 0, 2560, 96, [44, 48, 56]);
    fillRect(s, 280, 26, 1200, 44, [66, 72, 84]);
    // Left sidebar
    fillRect(s, 0, 96, 360, 984, [248, 249, 251]);
    drawTextLines(s, 40, 150, [240, 200, 260, 220, 180], 14, 24, [150, 156, 166]);
    // Centered white document sheet containing the shipping label
    fillRect(s, 820, 130, 1180, 910, [255, 255, 255]);
    const gt = [1130, 165, 560, 840];
    drawSyntheticLabel(s, ...gt);
    fixtures.push({ name: 'Desktop Screenshot (2560x1080)', surface: s, groundTruth: gt });
  }

  return fixtures;
}

/**
 * Area-averaged / bilinear downsampler into a 640x640 RGBA buffer.
 * Matches Canvas 2D drawImage behavior cleanly without native canvas dependencies.
 */
function renderToModelInput(surface, mode, targetSize = DETECTION_TARGET_SIZE) {
  const out = new Uint8ClampedArray(targetSize * targetSize * 4);
  const bgVal = mode === 'letterbox' ? LETTERBOX_PAD : 255;
  for (let i = 0; i < out.length; i += 4) {
    out[i] = bgVal;
    out[i + 1] = bgVal;
    out[i + 2] = bgVal;
    out[i + 3] = 255;
  }

  let scale;
  let drawWidth;
  let drawHeight;
  let padX;
  let padY;

  if (mode === 'letterbox') {
    scale = Math.min(targetSize / surface.width, targetSize / surface.height);
    drawWidth = surface.width * scale;
    drawHeight = surface.height * scale;
    padX = (targetSize - drawWidth) / 2;
    padY = (targetSize - drawHeight) / 2;
  } else {
    scale = null;
    drawWidth = targetSize;
    drawHeight = targetSize;
    padX = 0;
    padY = 0;
  }

  const xStart = Math.max(0, Math.floor(padX));
  const yStart = Math.max(0, Math.floor(padY));
  const xEnd = Math.min(targetSize, Math.ceil(padX + drawWidth));
  const yEnd = Math.min(targetSize, Math.ceil(padY + drawHeight));

  const scaleX = surface.width / drawWidth;
  const scaleY = surface.height / drawHeight;

  for (let dy = yStart; dy < yEnd; dy++) {
    const sy0 = Math.max(0, Math.floor((dy - padY) * scaleY));
    const sy1 = Math.min(surface.height, Math.max(sy0 + 1, Math.ceil((dy + 1 - padY) * scaleY)));
    for (let dx = xStart; dx < xEnd; dx++) {
      const sx0 = Math.max(0, Math.floor((dx - padX) * scaleX));
      const sx1 = Math.min(surface.width, Math.max(sx0 + 1, Math.ceil((dx + 1 - padX) * scaleX)));

      let r = 0;
      let g = 0;
      let b = 0;
      let count = 0;
      for (let sy = sy0; sy < sy1; sy++) {
        let sIdx = (sy * surface.width + sx0) * 4;
        for (let sx = sx0; sx < sx1; sx++) {
          r += surface.data[sIdx];
          g += surface.data[sIdx + 1];
          b += surface.data[sIdx + 2];
          count++;
          sIdx += 4;
        }
      }
      const dIdx = (dy * targetSize + dx) * 4;
      out[dIdx] = Math.round(r / count);
      out[dIdx + 1] = Math.round(g / count);
      out[dIdx + 2] = Math.round(b / count);
      out[dIdx + 3] = 255;
    }
  }

  const letterbox =
    mode === 'letterbox' ? { scale, padX, padY, targetSize } : null;
  return { data: out, letterbox };
}

function computeIoU(boxA, boxB) {
  if (!boxA || !boxB) return 0;
  const xA = Math.max(boxA[0], boxB[0]);
  const yA = Math.max(boxA[1], boxB[1]);
  const xB = Math.min(boxA[0] + boxA[2], boxB[0] + boxB[2]);
  const yB = Math.min(boxA[1] + boxA[3], boxB[1] + boxB[3]);
  const inter = Math.max(0, xB - xA) * Math.max(0, yB - yA);
  const areaA = Math.max(0, boxA[2]) * Math.max(0, boxA[3]);
  const areaB = Math.max(0, boxB[2]) * Math.max(0, boxB[3]);
  const union = areaA + areaB - inter;
  return union > 0 ? inter / union : 0;
}

async function runBenchmark() {
  ort.env.wasm.wasmPaths = path.resolve(repoRoot, 'node_modules/onnxruntime-web/dist/') + '/';
  ort.env.wasm.numThreads = 1;

  const modelPath = path.join(repoRoot, 'src/assets/label-model.onnx');
  const modelBuf = fs.readFileSync(modelPath);
  const session = await ort.InferenceSession.create(new Uint8Array(modelBuf), {
    executionProviders: ['wasm']
  });

  const fixtures = buildFixtures();
  const rows = [];

  for (const fixture of fixtures) {
    const { surface, groundTruth } = fixture;
    const resultByMode = {};

    for (const mode of ['stretch', 'letterbox']) {
      const { data, letterbox } = renderToModelInput(surface, mode);
      const [tensorData] = preprocessRgbaToNchw(
        data,
        DETECTION_TARGET_SIZE,
        DETECTION_TARGET_SIZE
      );
      const tensor = new ort.Tensor('float32', tensorData, [
        1,
        3,
        DETECTION_TARGET_SIZE,
        DETECTION_TARGET_SIZE
      ]);
      try {
        const outputs = await session.run({ images: tensor });
        const output = outputs[Object.keys(outputs)[0]].data;
        const candidates = getTopDetections(
          output,
          surface.width / DETECTION_TARGET_SIZE,
          surface.height / DETECTION_TARGET_SIZE,
          surface.width,
          surface.height,
          { letterbox, paddingRatio: 0, minPaddingPx: 0 }
        );
        const top = candidates[0] || null;
        resultByMode[mode] = {
          iou: top ? computeIoU(top.boundingBox, groundTruth) : 0,
          confidence: top ? top.confidence : 0,
          box: top ? top.boundingBox : null
        };
      } finally {
        tensor.dispose();
      }
    }

    rows.push({
      fixture: fixture.name,
      stretchIoU: resultByMode.stretch.iou,
      letterboxIoU: resultByMode.letterbox.iou,
      deltaIoU: resultByMode.letterbox.iou - resultByMode.stretch.iou,
      stretchConf: resultByMode.stretch.confidence,
      letterboxConf: resultByMode.letterbox.confidence,
      groundTruth,
      stretchBox: resultByMode.stretch.box,
      letterboxBox: resultByMode.letterbox.box
    });
  }

  console.log('=== Multi-Carrier ONNX Letterbox Benchmark (src/assets/label-model.onnx) ===\n');
  console.log(
    'Fixture'.padEnd(32),
    'Stretch IoU'.padEnd(13),
    'Letterbox IoU'.padEnd(15),
    'Delta IoU'.padEnd(11),
    'Stretch Conf'.padEnd(14),
    'Letterbox Conf'
  );
  console.log('-'.repeat(100));

  const verbose = process.argv.includes('--verbose');
  let hasRegression = false;
  for (const r of rows) {
    const deltaStr = `${r.deltaIoU >= 0 ? '+' : ''}${r.deltaIoU.toFixed(4)}`;
    console.log(
      r.fixture.padEnd(32),
      r.stretchIoU.toFixed(4).padEnd(13),
      r.letterboxIoU.toFixed(4).padEnd(15),
      deltaStr.padEnd(11),
      r.stretchConf.toFixed(4).padEnd(14),
      r.letterboxConf.toFixed(4)
    );
    if (verbose) {
      console.log(
        `    GT=${JSON.stringify(r.groundTruth)}  Stretch=${JSON.stringify(r.stretchBox)}  Letterbox=${JSON.stringify(r.letterboxBox)}`
      );
    }
    if (r.letterboxIoU < r.stretchIoU - 0.01) {
      hasRegression = true;
    }
  }

  const avgStretch = rows.reduce((s, r) => s + r.stretchIoU, 0) / rows.length;
  const avgLetterbox = rows.reduce((s, r) => s + r.letterboxIoU, 0) / rows.length;
  console.log('-'.repeat(100));
  console.log(
    'MEAN'.padEnd(32),
    avgStretch.toFixed(4).padEnd(13),
    avgLetterbox.toFixed(4).padEnd(15),
    `${avgLetterbox - avgStretch >= 0 ? '+' : ''}${(avgLetterbox - avgStretch).toFixed(4)}`
  );

  if (hasRegression) {
    console.error('\nBENCHMARK GATE FAILED: IoU regression detected (> 0.01 drop).');
    process.exit(1);
  }
  console.log('\nBENCHMARK GATE PASSED: Zero IoU regressions across all 6 carrier layouts.');
}

runBenchmark().catch((err) => {
  console.error(err);
  process.exit(1);
});
