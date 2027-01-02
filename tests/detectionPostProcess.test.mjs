import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  DETECTION_TARGET_SIZE,
  DEFAULT_CONTAINMENT_THRESHOLD,
  DEFAULT_MAX_DETECTIONS,
  DEFAULT_MIN_PADDING_PX,
  DEFAULT_NUM_ANCHORS,
  DEFAULT_PADDING_RATIO,
  computeBoxArea,
  computeBoxContainment,
  computeBoxIoU,
  computeIntersectionArea,
  getTopDetections,
  padAndClampBoundingBox
} from '../src/utils/detectionPostProcess.js';
import {
  DETECTION_SIZE,
  computeLetterboxTransform,
  mapBoundingBoxToFullRes
} from '../src/utils/pdfPipeline.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

/**
 * Helper to build a synthetic YOLOv8 [1, 5, numAnchors] Float32Array output
 * from a list of { xc, yc, w, h, conf } entries in 640x640 tensor space.
 */
function buildSyntheticYoloOutput(detections, numAnchors = DEFAULT_NUM_ANCHORS) {
  const output = new Float32Array(5 * numAnchors);
  detections.forEach((det, idx) => {
    output[0 * numAnchors + idx] = det.xc;
    output[1 * numAnchors + idx] = det.yc;
    output[2 * numAnchors + idx] = det.w;
    output[3 * numAnchors + idx] = det.h;
    output[4 * numAnchors + idx] = det.conf;
  });
  return output;
}

test('detectionPostProcess.js is DOM-free and exports expected defaults in Node', () => {
  assert.equal(typeof globalThis.self, 'undefined');
  assert.equal(typeof globalThis.window, 'undefined');
  assert.equal(DEFAULT_MAX_DETECTIONS, 8);
  assert.equal(DEFAULT_CONTAINMENT_THRESHOLD, 0.85);
});

test('4-up US Letter sheet (494x640) retains all 4 distinct labels ordered by confidence', () => {
  const imgWidth = 494;
  const imgHeight = 640;
  const xRatio = imgWidth / 640;
  const yRatio = imgHeight / 640;

  // Four non-overlapping quadrant labels on a 4-up Letter sheet, given out of confidence order
  const rawQuadrants = [
    { x: 20, y: 20, w: 210, h: 280, conf: 0.84 },
    { x: 264, y: 20, w: 210, h: 280, conf: 0.96 },
    { x: 20, y: 340, w: 210, h: 280, conf: 0.79 },
    { x: 264, y: 340, w: 210, h: 280, conf: 0.91 }
  ];

  const output = buildSyntheticYoloOutput(
    rawQuadrants.map((q) => ({
      xc: (q.x + q.w / 2) / xRatio,
      yc: (q.y + q.h / 2) / yRatio,
      w: q.w / xRatio,
      h: q.h / yRatio,
      conf: q.conf
    }))
  );

  const results = getTopDetections(output, xRatio, yRatio, imgWidth, imgHeight);
  assert.equal(results.length, 4);

  // Ordered descending by confidence
  const confidences = results.map((r) => Number(r.confidence.toFixed(2)));
  assert.deepEqual(confidences, [0.96, 0.91, 0.84, 0.79]);

  // Every result preserves the expected candidate shape
  for (const res of results) {
    assert.equal(res.pageWidth, imgWidth);
    assert.equal(res.pageHeight, imgHeight);
    assert.equal(res.boundingBox.length, 4);
    assert.ok(res.boundingBox[2] > 0 && res.boundingBox[3] > 0);
  }

  // Respects explicit maxDetections option
  const limited = getTopDetections(output, xRatio, yRatio, imgWidth, imgHeight, {
    maxDetections: 2
  });
  assert.equal(limited.length, 2);
  assert.deepEqual(
    limited.map((r) => Number(r.confidence.toFixed(2))),
    [0.96, 0.91]
  );
});

test('nested QR box (100% contained, IoU ~0.1491) suppresses cleanly without dropping adjacent labels', () => {
  const imgWidth = 494;
  const imgHeight = 640;
  const xRatio = imgWidth / 640;
  const yRatio = imgHeight / 640;

  // Outer shipping label: 200x300 (area 60,000)
  const outer = { x: 40, y: 40, w: 200, h: 300, conf: 0.94 };
  // Inner QR code inside outer label: ~94.6x94.6 (area ~8,949 => IoU ~0.1491, containment 1.0)
  const innerQr = { x: 120, y: 180, w: 94.6, h: 94.6, conf: 0.72 };
  // Separate adjacent label on the right half that must survive
  const adjacent = { x: 264, y: 40, w: 200, h: 300, conf: 0.88 };

  const rawOuterBox = [outer.x, outer.y, outer.w, outer.h];
  const rawInnerBox = [innerQr.x, innerQr.y, innerQr.w, innerQr.h];
  const rawIoU = computeBoxIoU(rawInnerBox, rawOuterBox);
  assert.ok(
    Math.abs(rawIoU - 0.1491) < 0.002,
    `expected raw IoU near 0.1491, got ${rawIoU}`
  );
  assert.equal(computeBoxContainment(rawInnerBox, rawOuterBox), 1);

  const output = buildSyntheticYoloOutput(
    [outer, innerQr, adjacent].map((b) => ({
      xc: (b.x + b.w / 2) / xRatio,
      yc: (b.y + b.h / 2) / yRatio,
      w: b.w / xRatio,
      h: b.h / yRatio,
      conf: b.conf
    }))
  );

  // Outer + inner QR only -> returns 1 outer label
  const singleOutput = buildSyntheticYoloOutput(
    [outer, innerQr].map((b) => ({
      xc: (b.x + b.w / 2) / xRatio,
      yc: (b.y + b.h / 2) / yRatio,
      w: b.w / xRatio,
      h: b.h / yRatio,
      conf: b.conf
    }))
  );
  const singleResults = getTopDetections(
    singleOutput,
    xRatio,
    yRatio,
    imgWidth,
    imgHeight
  );
  assert.equal(singleResults.length, 1);
  assert.ok(Math.abs(singleResults[0].confidence - 0.94) < 1e-5);

  // Outer + inner QR + adjacent label -> suppresses QR, preserves both shipping labels
  const multiResults = getTopDetections(output, xRatio, yRatio, imgWidth, imgHeight);
  assert.equal(multiResults.length, 2);
  assert.deepEqual(
    multiResults.map((r) => Number(r.confidence.toFixed(2))),
    [0.94, 0.88]
  );
});

test('zero-area, sub-minimum-size, and non-finite boxes never produce NaN IoU or evict valid labels', () => {
  // Direct geometry guards
  assert.equal(computeBoxArea([10, 10, 0, 0]), 0);
  assert.equal(computeBoxArea([10, 10, -5, 20]), 0);
  assert.equal(computeBoxArea([10, 10, Number.NaN, 20]), 0);
  assert.equal(computeIntersectionArea([10, 10, 0, 0], [10, 10, 0, 0]), 0);
  assert.equal(computeBoxIoU([10, 10, 0, 0], [10, 10, 0, 0]), 0);
  assert.equal(Number.isNaN(computeBoxIoU([10, 10, 0, 0], [10, 10, 0, 0])), false);
  assert.equal(computeBoxContainment([10, 10, 0, 0], [10, 10, 0, 0]), 0);

  const imgWidth = 494;
  const imgHeight = 640;
  const xRatio = imgWidth / 640;
  const yRatio = imgHeight / 640;

  // High-confidence malformed boxes followed by a valid shipping label
  const output = buildSyntheticYoloOutput([
    { xc: 100, yc: 100, w: 0, h: 0, conf: 0.99 },
    { xc: 100, yc: 100, w: 0, h: 0, conf: 0.98 },
    { xc: Number.NaN, yc: 200, w: 100, h: 150, conf: 0.97 },
    { xc: 200, yc: 200, w: Number.POSITIVE_INFINITY, h: 150, conf: 0.96 },
    { xc: 200, yc: 200, w: -40, h: 150, conf: 0.95 },
    { xc: 200, yc: 200, w: 2, h: 2, conf: 0.94 }, // sub-minimum size
    { xc: 320, yc: 320, w: 260, h: 320, conf: 0.85 } // valid label
  ]);

  const results = getTopDetections(output, xRatio, yRatio, imgWidth, imgHeight, {
    maxDetections: 1
  });
  assert.equal(results.length, 1);
  assert.ok(Math.abs(results[0].confidence - 0.85) < 1e-5);
});

test('tight 87.2 px detection box scaled 4.955x to 2448x3168 never clips inside raw model boundary', () => {
  const imgWidth = 494;
  const imgHeight = 640;
  const fullWidth = 2448;
  const fullHeight = 3168;
  const xRatio = imgWidth / 640;
  const yRatio = imgHeight / 640;

  const rawX1 = 100.7;
  const rawY1 = 120.6;
  const rawW = 87.2;
  const rawH = 140.3;
  const rawX2 = rawX1 + rawW;
  const rawY2 = rawY1 + rawH;

  const output = buildSyntheticYoloOutput([
    {
      xc: (rawX1 + rawW / 2) / xRatio,
      yc: (rawY1 + rawH / 2) / yRatio,
      w: rawW / xRatio,
      h: rawH / yRatio,
      conf: 0.92
    }
  ]);

  const results = getTopDetections(output, xRatio, yRatio, imgWidth, imgHeight);
  assert.equal(results.length, 1);

  const [bx, by, bw, bh] = results[0].boundingBox;
  assert.ok(Number.isInteger(bx) && Number.isInteger(by));
  assert.ok(Number.isInteger(bw) && Number.isInteger(bh));

  // In detection space, padded + outward-rounded box strictly encloses raw model boundary
  assert.ok(bx <= rawX1, `left ${bx} clipped inside raw ${rawX1}`);
  assert.ok(by <= rawY1, `top ${by} clipped inside raw ${rawY1}`);
  assert.ok(bx + bw >= rawX2, `right ${bx + bw} clipped inside raw ${rawX2}`);
  assert.ok(by + bh >= rawY2, `bottom ${by + bh} clipped inside raw ${rawY2}`);

  // Adaptive floor applies at least 2 px padding on each side of the 87.2 px width
  assert.ok(rawX1 - bx >= 2, `expected >= 2px left quiet zone, got ${rawX1 - bx}`);
  assert.ok(
    bx + bw - rawX2 >= 2,
    `expected >= 2px right quiet zone, got ${bx + bw - rawX2}`
  );

  // Scaled ~4.955x to 2448x3168 full PDF resolution
  const [fullX, fullY, fullW, fullH] = mapBoundingBoxToFullRes(
    results[0].boundingBox,
    imgWidth,
    imgHeight,
    fullWidth,
    fullHeight
  );
  const [rawFullX, rawFullY, rawFullW, rawFullH] = mapBoundingBoxToFullRes(
    [rawX1, rawY1, rawW, rawH],
    imgWidth,
    imgHeight,
    fullWidth,
    fullHeight
  );

  assert.ok(fullX <= rawFullX, 'full-res left edge clipped inside raw model boundary');
  assert.ok(fullY <= rawFullY, 'full-res top edge clipped inside raw model boundary');
  assert.ok(
    fullX + fullW >= rawFullX + rawFullW,
    'full-res right edge clipped inside raw model boundary'
  );
  assert.ok(
    fullY + fullH >= rawFullY + rawFullH,
    'full-res bottom edge clipped inside raw model boundary'
  );
});

test('boundary clamping keeps boxes within page bounds and rejects off-page detections', () => {
  const imgWidth = 494;
  const imgHeight = 640;

  // Top-left corner box: padding must clamp to 0
  const topLeft = padAndClampBoundingBox([0.4, 0.3, 120.2, 180.4], imgWidth, imgHeight);
  assert.equal(topLeft[0], 0);
  assert.equal(topLeft[1], 0);
  assert.ok(topLeft[0] + topLeft[2] <= imgWidth);
  assert.ok(topLeft[1] + topLeft[3] <= imgHeight);

  // Bottom-right corner box: padding must clamp to [imgWidth, imgHeight]
  const bottomRight = padAndClampBoundingBox(
    [393.6, 489.8, 100.4, 150.2],
    imgWidth,
    imgHeight
  );
  assert.ok(bottomRight[0] >= 0 && bottomRight[1] >= 0);
  assert.equal(bottomRight[0] + bottomRight[2], imgWidth);
  assert.equal(bottomRight[1] + bottomRight[3], imgHeight);

  // Completely off-page box is rejected by getTopDetections
  const xRatio = imgWidth / 640;
  const yRatio = imgHeight / 640;
  const offPageOutput = buildSyntheticYoloOutput([
    { xc: -100, yc: -100, w: 40, h: 40, conf: 0.9 },
    { xc: 900, yc: 900, w: 40, h: 40, conf: 0.9 }
  ]);
  assert.deepEqual(
    getTopDetections(offPageOutput, xRatio, yRatio, imgWidth, imgHeight),
    []
  );
});

test('labelWorker.js delegates preprocessing and post-processing to src/utils/detectionPostProcess.js', () => {
  const workerSource = fs.readFileSync(
    path.join(repoRoot, 'src/workers/labelWorker.js'),
    'utf8'
  );
  assert.match(
    workerSource,
    /import\s*\{[^}]*\bDETECTION_TARGET_SIZE\b[^}]*\bpreprocessRgbaToNchw\b[^}]*\bgetTopDetections\b[^}]*\}\s*from\s*'\.\.\/utils\/detectionPostProcess\.js';/
  );
  assert.doesNotMatch(workerSource, /function\s+getTopDetections\s*\(/);
  assert.doesNotMatch(workerSource, /function\s+preprocess\s*\(/);
  assert.match(workerSource, /letterbox,/);
  assert.match(workerSource, /\{\s*letterbox:\s*job\.letterbox \|\| null\s*\}/);
  assert.match(workerSource, /createSessionWithSimdFallback/);
});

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

test('getTopDetections un-letterboxes portrait and landscape predictions with adaptive quiet-zone padding', () => {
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

    const output = buildSyntheticYoloOutput([
      { xc: modelXc, yc: modelYc, w: modelW, h: modelH, conf: 0.94 }
    ]);

    const results = getTopDetections(
      output,
      s.width / DETECTION_TARGET_SIZE,
      s.height / DETECTION_TARGET_SIZE,
      s.width,
      s.height,
      {
        letterbox: {
          scale: lb.scale,
          padX: lb.padX,
          padY: lb.padY,
          targetSize: lb.targetSize
        }
      }
    );

    assert.equal(results.length, 1, `${s.name}: expected 1 candidate`);
    const [bx, by, bw, bh] = results[0].boundingBox;
    const px = Math.max(DEFAULT_MIN_PADDING_PX, gw * DEFAULT_PADDING_RATIO);
    const py = Math.max(DEFAULT_MIN_PADDING_PX, gh * DEFAULT_PADDING_RATIO);
    const expectedX1 = Math.floor(Math.max(0, gx - px));
    const expectedY1 = Math.floor(Math.max(0, gy - py));
    const expectedX2 = Math.ceil(Math.min(s.width, gx + gw + px));
    const expectedY2 = Math.ceil(Math.min(s.height, gy + gh + py));

    assert.ok(
      Math.abs(bx - expectedX1) <= 1,
      `${s.name}: x1 mismatch (got ${bx}, expected ${expectedX1})`
    );
    assert.ok(
      Math.abs(by - expectedY1) <= 1,
      `${s.name}: y1 mismatch (got ${by}, expected ${expectedY1})`
    );
    assert.ok(
      Math.abs(bw - (expectedX2 - expectedX1)) <= 1,
      `${s.name}: width mismatch (got ${bw}, expected ${expectedX2 - expectedX1})`
    );
    assert.ok(
      Math.abs(bh - (expectedY2 - expectedY1)) <= 1,
      `${s.name}: height mismatch (got ${bh}, expected ${expectedY2 - expectedY1})`
    );
    // Outward rounding + adaptive padding strictly encloses ground-truth box
    assert.ok(bx <= gx && by <= gy && bx + bw >= gx + gw && by + bh >= gy + gh);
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
  const output = buildSyntheticYoloOutput([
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
    {
      letterbox: {
        scale: lb.scale,
        padX: lb.padX,
        padY: lb.padY,
        targetSize: lb.targetSize
      }
    }
  );

  assert.equal(results.length, 1, 'box completely inside gray bar must be discarded');
  const [bx, by, bw, bh] = results[0].boundingBox;
  assert.equal(bx, 0, 'left edge must clamp cleanly to 0');
  assert.ok(bx + bw <= width, 'right edge must stay within image width');
  assert.ok(by >= 0 && by + bh <= height, 'vertical bounds must stay within image height');
  // Right edge must remain near 600 + 1.5% quiet zone (not shifted right by the clipped left overhang)
  assert.ok(
    bw >= 600 && bw <= 616,
    `expected clamped width near 600..616, got ${bw}`
  );
});

test('getTopDetections preserves backward-compatible xRatio/yRatio decoding when letterbox is omitted', () => {
  const width = 850;
  const height = 1100;
  const xRatio = width / DETECTION_TARGET_SIZE;
  const yRatio = height / DETECTION_TARGET_SIZE;

  const output = buildSyntheticYoloOutput([
    { xc: 320, yc: 320, w: 320, h: 320, conf: 0.9 }
  ]);

  const results = getTopDetections(output, xRatio, yRatio, width, height);
  assert.equal(results.length, 1);
  const [bx, by, bw, bh] = results[0].boundingBox;
  // Raw stretched box: x1 = 212.5, y1 = 275, w = 425, h = 550
  const px = 425 * DEFAULT_PADDING_RATIO;
  const py = 550 * DEFAULT_PADDING_RATIO;
  const expectedX1 = Math.floor(212.5 - px);
  const expectedY1 = Math.floor(275 - py);
  const expectedX2 = Math.ceil(212.5 + 425 + px);
  const expectedY2 = Math.ceil(275 + 550 + py);
  assert.equal(bx, expectedX1);
  assert.equal(by, expectedY1);
  assert.equal(bw, expectedX2 - expectedX1);
  assert.equal(bh, expectedY2 - expectedY1);
});
