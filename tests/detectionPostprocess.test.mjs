import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  DETECTION_SIZE,
  computeLetterboxTransform
} from '../src/utils/pdfPipeline.js';
import {
  DETECTION_TARGET_SIZE,
  getTopDetections
} from '../src/workers/detectionPostprocess.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

function makeYoloOutput(anchors) {
  const numAnchors = 8400;
  const output = new Float32Array(5 * numAnchors);
  anchors.forEach((a, idx) => {
    output[0 * numAnchors + idx] = a.xc;
    output[1 * numAnchors + idx] = a.yc;
    output[2 * numAnchors + idx] = a.w;
    output[3 * numAnchors + idx] = a.h;
    output[4 * numAnchors + idx] = a.conf;
  });
  return output;
}

test('computeLetterboxTransform computes exact uniform scale and centered padding across carrier aspect ratios', () => {
  // US Letter detection canvas (494x640) -> portrait bars on left/right
  const letter = computeLetterboxTransform(494, 640, DETECTION_SIZE);
  assert.equal(letter.scale, 1);
  assert.equal(letter.drawWidth, 494);
  assert.equal(letter.drawHeight, 640);
  assert.equal(letter.padX, 73);
  assert.equal(letter.padY, 0);

  // Tall mobile screenshot (1170x2532)
  const mobile = computeLetterboxTransform(1170, 2532, DETECTION_SIZE);
  assert.ok(Math.abs(mobile.scale - 640 / 2532) < 1e-12);
  assert.ok(Math.abs(mobile.drawHeight - 640) < 1e-9);
  assert.ok(mobile.padX > 170 && mobile.padX < 173);
  assert.equal(mobile.padY, 0);

  // Wide desktop screenshot (2560x1080) -> landscape bars on top/bottom
  const desktop = computeLetterboxTransform(2560, 1080, DETECTION_SIZE);
  assert.ok(Math.abs(desktop.scale - 640 / 2560) < 1e-12);
  assert.ok(Math.abs(desktop.drawWidth - 640) < 1e-9);
  assert.equal(desktop.padX, 0);
  assert.equal(desktop.padY, 185);

  // Wide carrier receipt (1100x425)
  const receipt = computeLetterboxTransform(1100, 425, DETECTION_SIZE);
  assert.ok(Math.abs(receipt.scale - 640 / 1100) < 1e-12);
  assert.equal(receipt.padX, 0);
  assert.ok(receipt.padY > 196 && receipt.padY < 197);

  // Invalid dimensions fall back safely
  const fallback = computeLetterboxTransform(0, 0, DETECTION_SIZE);
  assert.equal(fallback.scale, 1);
  assert.equal(fallback.padX, 0);
  assert.equal(fallback.padY, 0);
});

test('getTopDetections un-letterboxes portrait and landscape predictions with 1% quiet-zone padding', () => {
  const scenarios = [
    { name: 'Mobile 1170x2532', width: 1170, height: 2532, gt: [185, 420, 800, 1200] },
    { name: 'Desktop 2560x1080', width: 2560, height: 1080, gt: [1130, 165, 560, 840] },
    { name: 'Receipt 1100x425', width: 1100, height: 425, gt: [40, 22, 570, 380] }
  ];

  for (const s of scenarios) {
    const lb = computeLetterboxTransform(s.width, s.height, DETECTION_TARGET_SIZE);
    const [gx, gy, gw, gh] = s.gt;
    const modelXc = lb.padX + (gx + gw / 2) * lb.scale;
    const modelYc = lb.padY + (gy + gh / 2) * lb.scale;
    const modelW = gw * lb.scale;
    const modelH = gh * lb.scale;

    const output = makeYoloOutput([
      { xc: modelXc, yc: modelYc, w: modelW, h: modelH, conf: 0.94 }
    ]);

    const results = getTopDetections(
      output,
      s.width / DETECTION_TARGET_SIZE,
      s.height / DETECTION_TARGET_SIZE,
      s.width,
      s.height,
      { scale: lb.scale, padX: lb.padX, padY: lb.padY, targetSize: lb.targetSize }
    );

    assert.equal(results.length, 1, `${s.name}: expected 1 candidate`);
    const [bx, by, bw, bh] = results[0].boundingBox;
    const px = gw * 0.01;
    const py = gh * 0.01;
    const expectedX1 = Math.max(0, gx - px);
    const expectedY1 = Math.max(0, gy - py);
    const expectedX2 = Math.min(s.width, gx + gw + px);
    const expectedY2 = Math.min(s.height, gy + gh + py);

    assert.ok(
      Math.abs(bx - Math.floor(expectedX1)) <= 1,
      `${s.name}: x1 mismatch (got ${bx}, expected ${Math.floor(expectedX1)})`
    );
    assert.ok(
      Math.abs(by - Math.floor(expectedY1)) <= 1,
      `${s.name}: y1 mismatch (got ${by}, expected ${Math.floor(expectedY1)})`
    );
    assert.ok(
      Math.abs(bw - Math.floor(expectedX2 - expectedX1)) <= 1,
      `${s.name}: width mismatch (got ${bw}, expected ${Math.floor(expectedX2 - expectedX1)})`
    );
    assert.ok(
      Math.abs(bh - Math.floor(expectedY2 - expectedY1)) <= 1,
      `${s.name}: height mismatch (got ${bh}, expected ${Math.floor(expectedY2 - expectedY1)})`
    );
    assert.equal(results[0].pageWidth, s.width);
    assert.equal(results[0].pageHeight, s.height);
  }
});

test('getTopDetections clamps out-of-bounds boxes overhanging gray letterbox bars without shifting opposite edge', () => {
  // Tall mobile screenshot (1170x2532): padX ~= 172.13, scale = 640/2532
  const width = 1170;
  const height = 2532;
  const lb = computeLetterboxTransform(width, height, DETECTION_TARGET_SIZE);

  // Box 1: overhangs left gray bar by 20 model px, extends to source x=600
  const modelX1 = lb.padX - 20;
  const modelX2 = lb.padX + 600 * lb.scale;
  const modelY1 = lb.padY + 100 * lb.scale;
  const modelY2 = lb.padY + 900 * lb.scale;

  // Box 2: completely inside the left gray bar (must be filtered out)
  const output = makeYoloOutput([
    {
      xc: (modelX1 + modelX2) / 2,
      yc: (modelY1 + modelY2) / 2,
      w: modelX2 - modelX1,
      h: modelY2 - modelY1,
      conf: 0.91
    },
    {
      xc: 40,
      yc: 320,
      w: 50,
      h: 100,
      conf: 0.85
    }
  ]);

  const results = getTopDetections(
    output,
    width / DETECTION_TARGET_SIZE,
    height / DETECTION_TARGET_SIZE,
    width,
    height,
    { scale: lb.scale, padX: lb.padX, padY: lb.padY, targetSize: lb.targetSize }
  );

  assert.equal(results.length, 1, 'box completely inside gray bar must be discarded');
  const [bx, by, bw, bh] = results[0].boundingBox;
  assert.equal(bx, 0, 'left edge must clamp cleanly to 0');
  assert.ok(bx + bw <= width, 'right edge must stay within image width');
  assert.ok(by >= 0 && by + bh <= height, 'vertical bounds must stay within image height');
  // Right edge must remain near 600 + 1% quiet zone (not shifted right by the clipped left overhang)
  assert.ok(
    bw >= 600 && bw <= 615,
    `expected clamped width near 600..615, got ${bw}`
  );
});

test('getTopDetections preserves backward-compatible xRatio/yRatio decoding when letterbox is omitted', () => {
  const width = 850;
  const height = 1100;
  const xRatio = width / DETECTION_TARGET_SIZE;
  const yRatio = height / DETECTION_TARGET_SIZE;

  const output = makeYoloOutput([
    { xc: 320, yc: 320, w: 320, h: 320, conf: 0.9 }
  ]);

  const results = getTopDetections(output, xRatio, yRatio, width, height);
  assert.equal(results.length, 1);
  const [bx, by, bw, bh] = results[0].boundingBox;
  // Raw stretched box: x1 = 160*xRatio = 212.5, w = 425, px = 4.25 -> x1 = 208.25, w = 433.5
  assert.equal(bx, Math.floor(212.5 - 4.25));
  assert.equal(by, Math.floor(275 - 5.5));
  assert.equal(bw, Math.floor(425 + 8.5));
  assert.equal(bh, Math.floor(550 + 11));
});

test('labelWorker.js forwards letterbox metadata to inferenceQueue and getTopDetections', () => {
  const workerSource = fs.readFileSync(
    path.join(repoRoot, 'src/workers/labelWorker.js'),
    'utf8'
  );
  assert.match(workerSource, /letterbox,/);
  assert.match(workerSource, /job\.letterbox \|\| null/);
  assert.match(workerSource, /createSessionWithSimdFallback/);
});
