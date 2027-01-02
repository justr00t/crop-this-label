import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { PDFDocument } from 'pdf-lib';

import {
  DEFAULT_MAX_DETECTIONS as MAX_DETECTIONS,
  DETECTION_TARGET_SIZE as TARGET_SIZE,
  preprocessRgbaToNchw as preprocess,
  getTopDetections
} from '../src/utils/detectionPostProcess.js';
import {
  FIT_MODES,
  MARGIN_OPTIONS_MM,
  computeLabelDrawLayout,
  renderCroppedLabelToCanvas,
  resolveAutoOrientation
} from '../src/utils/labelRenderer.js';
import {
  LABEL_PRESETS,
  getPresetById,
  isSheetPreset
} from '../src/utils/labelPresets.js';
import {
  computeSheetSlotRects,
  computeSlotLabelPlacement
} from '../src/utils/sheetImposition.js';
import {
  MIN_CROP_SIZE,
  ASPECT_PORTRAIT,
  ASPECT_LANDSCAPE,
  clampCropBox,
  snapBoxToAspect
} from '../src/utils/cropMath.js';
import {
  LABEL_PDF_WIDTH_PT,
  LABEL_PDF_HEIGHT_PT,
  create4x6PdfFromSources
} from '../src/utils/pdfExport.js';
import {
  CARRIER_LAYOUT_FIXTURES,
  buildSyntheticYoloOutput
} from './fixtures/carrierLayouts.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

// Minimal valid 1x1 white PNG (67 bytes) for deterministic PDF export verification.
const MINIMAL_PNG_BYTES = Uint8Array.from(
  Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4//8/AAX+Av4N70a4AAAAAElFTkSuQmCC',
    'base64'
  )
);

function computeIoU(boxA, boxB) {
  const [ax, ay, aw, ah] = boxA;
  const [bx, by, bw, bh] = boxB;
  const xA = Math.max(ax, bx);
  const yA = Math.max(ay, by);
  const xB = Math.min(ax + aw, bx + bw);
  const yB = Math.min(ay + ah, by + bh);
  const interArea = Math.max(0, xB - xA) * Math.max(0, yB - yA);
  const unionArea = aw * ah + bw * bh - interArea;
  return unionArea > 0 ? interArea / unionArea : 0;
}

function isRectContained(innerRect, outerRect, epsilon = 0) {
  const [ix, iy, iw, ih] = innerRect;
  const [ox, oy, ow, oh] = outerRect;
  return (
    ix >= ox - epsilon &&
    iy >= oy - epsilon &&
    ix + iw <= ox + ow + epsilon &&
    iy + ih <= oy + oh + epsilon
  );
}

/**
 * Projects a sheet-space rectangle `[bx, by, bw, bh]` through the crop box `[cx, cy, cw, ch]`
 * and Canvas 2D transform (translate to center, rotate by totalRotationDeg, draw centered drawW x drawH).
 */
function projectRectToCanvasBounds(rect, cropBox, { drawW, drawH, totalRotation, centerX, centerY }) {
  const [bx, by, bw, bh] = rect;
  const [cx, cy, cw, ch] = cropBox;
  const cropCenterX = cx + cw / 2;
  const cropCenterY = cy + ch / 2;
  const rad = (totalRotation * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);

  const corners = [
    [bx, by],
    [bx + bw, by],
    [bx, by + bh],
    [bx + bw, by + bh]
  ];

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (const [px, py] of corners) {
    const lx = ((px - cropCenterX) / cw) * drawW;
    const ly = ((py - cropCenterY) / ch) * drawH;
    const rx = lx * cos - ly * sin;
    const ry = lx * sin + ly * cos;
    const tx = centerX + rx;
    const ty = centerY + ry;
    if (tx < minX) minX = tx;
    if (ty < minY) minY = ty;
    if (tx > maxX) maxX = tx;
    if (ty > maxY) maxY = ty;
  }

  return [minX, minY, maxX - minX, maxY - minY];
}

function createRecordingCanvas() {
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
    },
    toBlob(callback, mimeType) {
      callback(new Blob([MINIMAL_PNG_BYTES], { type: mimeType || 'image/png' }));
    }
  };
}

test('carrier fixture catalog covers all 10 required carrier classes and all 8 calibrated presets', () => {
  assert.equal(CARRIER_LAYOUT_FIXTURES.length, 10);

  const ids = new Set(CARRIER_LAYOUT_FIXTURES.map((f) => f.id));
  const expectedIds = [
    'usps',
    'ups',
    'fedex-doctab',
    'pirate-ship',
    'ebay',
    'poshmark',
    'mercari',
    'depop',
    'international-waybill',
    'half-sheet-receipt'
  ];
  for (const id of expectedIds) {
    assert.ok(ids.has(id), `Missing required carrier fixture: ${id}`);
  }

  const coveredPresetIds = new Set(
    CARRIER_LAYOUT_FIXTURES.flatMap((f) => f.targetPresetIds)
  );
  for (const preset of LABEL_PRESETS) {
    assert.ok(
      coveredPresetIds.has(preset.id),
      `Preset ${preset.id} must be covered by at least one carrier fixture`
    );
  }
});

test('all 10 carrier fixtures enforce strictly fictional, PII-free copy with zero real tracking patterns', () => {
  const realUpsRegex = /\b1Z[A-Z0-9]{16}\b/i;
  const realUspsRegex = /\b9[234]\d{2}[ -]?\d{4}[ -]?\d{4}[ -]?\d{4}[ -]?\d{4}[ -]?\d{2}\b/;
  const realEmailRegex = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i;
  const realUsStateZipRegex = /\b(?!XX\b)[A-Z]{2}[ ]+(?!0000\d\b)\d{5}(?:-\d{4})?\b/;
  const longDigitSequenceRegex = /\b\d(?:[ -]?\d){9,}\b/g;

  for (const fixture of CARRIER_LAYOUT_FIXTURES) {
    const fieldValues = Object.values(fixture.copy);
    const allCopy = fieldValues.join('\n');

    assert.match(
      allCopy,
      /NOT VALID FOR POSTAGE/,
      `${fixture.id}: copy must explicitly state NOT VALID FOR POSTAGE`
    );
    assert.match(
      fixture.copy.sender,
      /XX 0000\d/,
      `${fixture.id}: sender must use fictional XX 0000x postal code`
    );
    assert.match(
      fixture.copy.recipient,
      /XX 0000\d/,
      `${fixture.id}: recipient must use fictional XX 0000x postal code`
    );

    assert.doesNotMatch(allCopy, realUpsRegex, `${fixture.id}: matched real UPS 1Z tracking pattern`);
    assert.doesNotMatch(allCopy, realUspsRegex, `${fixture.id}: matched real USPS IMpb tracking pattern`);
    assert.doesNotMatch(allCopy, realEmailRegex, `${fixture.id}: matched email address`);
    assert.doesNotMatch(allCopy, realUsStateZipRegex, `${fixture.id}: matched real US state + ZIP`);

    for (const value of fieldValues) {
      const digitRuns = value.match(longDigitSequenceRegex) || [];
      for (const run of digitRuns) {
        const digitsOnly = run.replace(/[ -]/g, '');
        assert.match(
          digitsOnly,
          /^0+$/,
          `${fixture.id}: long digit sequence "${run}" must contain only placeholder zeros`
        );
      }
    }
  }
});

test('preprocess normalizes RGBA pixels to CHW Float32Array on both 640x640 fast path and resized sheets', () => {
  // 1. Exact 640x640 fast path
  const exactRgba = new Uint8ClampedArray(TARGET_SIZE * TARGET_SIZE * 4);
  // Pixel (0, 0): R=255, G=128, B=0, A=255
  exactRgba[0] = 255;
  exactRgba[1] = 128;
  exactRgba[2] = 0;
  exactRgba[3] = 255;
  // Last pixel (639, 639): R=51, G=102, B=204, A=255
  const lastSrc = (TARGET_SIZE * TARGET_SIZE - 1) * 4;
  exactRgba[lastSrc] = 51;
  exactRgba[lastSrc + 1] = 102;
  exactRgba[lastSrc + 2] = 204;
  exactRgba[lastSrc + 3] = 255;

  const [exactTensor, exactXRatio, exactYRatio] = preprocess(
    exactRgba,
    TARGET_SIZE,
    TARGET_SIZE
  );
  const pixelCount = TARGET_SIZE * TARGET_SIZE;
  assert.equal(exactTensor.length, 3 * pixelCount);
  assert.equal(exactXRatio, 1);
  assert.equal(exactYRatio, 1);
  assert.ok(Math.abs(exactTensor[0] - 1.0) < 1e-6);
  assert.ok(Math.abs(exactTensor[pixelCount] - 128 / 255) < 1e-6);
  assert.equal(exactTensor[2 * pixelCount], 0);
  assert.ok(Math.abs(exactTensor[pixelCount - 1] - 51 / 255) < 1e-6);
  assert.ok(Math.abs(exactTensor[2 * pixelCount - 1] - 102 / 255) < 1e-6);
  assert.ok(Math.abs(exactTensor[3 * pixelCount - 1] - 204 / 255) < 1e-6);

  // 2. Non-640x640 sheet (e.g. 2x2 synthetic RGBA upsampled to 640x640)
  const smallRgba = new Uint8ClampedArray([
    255, 0, 0, 255,     // top-left: red
    0, 255, 0, 255,     // top-right: green
    0, 0, 255, 255,     // bottom-left: blue
    255, 255, 255, 255  // bottom-right: white
  ]);
  const [scaledTensor, xRatio, yRatio] = preprocess(smallRgba, 2, 2);
  assert.equal(scaledTensor.length, 3 * pixelCount);
  assert.equal(xRatio, 2 / TARGET_SIZE);
  assert.equal(yRatio, 2 / TARGET_SIZE);
  // Top-left quadrant -> red
  assert.equal(scaledTensor[0], 1);
  assert.equal(scaledTensor[pixelCount], 0);
  assert.equal(scaledTensor[2 * pixelCount], 0);
  // Bottom-right quadrant -> white
  assert.equal(scaledTensor[pixelCount - 1], 1);
  assert.equal(scaledTensor[2 * pixelCount - 1], 1);
  assert.equal(scaledTensor[3 * pixelCount - 1], 1);
});

for (const fixture of CARRIER_LAYOUT_FIXTURES) {
  test(`[${fixture.id}] getTopDetections recovers ground-truth box, suppresses NMS duplicates, and protects barcode quiet zones`, () => {
    const xRatio = fixture.sheetWidth / TARGET_SIZE;
    const yRatio = fixture.sheetHeight / TARGET_SIZE;
    const detections = getTopDetections(
      fixture.yoloOutput,
      xRatio,
      yRatio,
      fixture.sheetWidth,
      fixture.sheetHeight
    );

    assert.ok(detections.length >= 1, `${fixture.id}: expected at least 1 detection`);
    assert.ok(
      detections.length <= MAX_DETECTIONS,
      `${fixture.id}: detections (${detections.length}) must not exceed MAX_DETECTIONS (${MAX_DETECTIONS})`
    );

    const top = detections[0];
    assert.equal(top.pageWidth, fixture.sheetWidth);
    assert.equal(top.pageHeight, fixture.sheetHeight);

    const iou = computeIoU(top.boundingBox, fixture.groundTruthBox);
    assert.ok(
      iou >= 0.94,
      `${fixture.id}: expected top detection IoU >= 0.94 against groundTruthBox, got ${iou.toFixed(4)}`
    );

    // Every returned pair must be deduplicated by NMS (IoU <= 0.5) and sorted descending by confidence
    for (let i = 1; i < detections.length; i += 1) {
      assert.ok(
        detections[i - 1].confidence >= detections[i].confidence,
        `${fixture.id}: detections must be sorted descending by confidence`
      );
      const pairIoU = computeIoU(detections[0].boundingBox, detections[i].boundingBox);
      assert.ok(
        pairIoU <= 0.5,
        `${fixture.id}: overlapping duplicate candidate was not suppressed (IoU=${pairIoU.toFixed(3)})`
      );
    }

    // Sub-threshold noise candidates (<= 0.15) must never appear
    for (const det of detections) {
      assert.ok(det.confidence > 0.15, `${fixture.id}: confidence ${det.confidence} must exceed 0.15`);
    }

    // 1% padding must preserve 100% of every barcode quiet-zone rectangle inside the detected box
    for (const bz of fixture.barcodeQuietZones) {
      assert.ok(
        isRectContained(bz.rect, top.boundingBox),
        `${fixture.id}: barcode quiet zone ${bz.id} [${bz.rect}] was clipped by detected box [${top.boundingBox}]`
      );
    }

    // Even when a raw model prediction hugs the exact barcode quiet-zone perimeter tightly,
    // the 1% padding expands the box so quiet zones remain 100% contained.
    const tightFixture = {
      ...fixture,
      syntheticDetections: [
        {
          anchorIndex: 42,
          box: fixture.groundTruthBox,
          confidence: 0.95
        }
      ]
    };
    const tightOutput = buildSyntheticYoloOutput(tightFixture);
    const [tightTop] = getTopDetections(
      tightOutput,
      xRatio,
      yRatio,
      fixture.sheetWidth,
      fixture.sheetHeight
    );
    for (const bz of fixture.barcodeQuietZones) {
      assert.ok(
        isRectContained(bz.rect, tightTop.boundingBox),
        `${fixture.id}: 1% padded box [${tightTop.boundingBox}] must contain ${bz.id} [${bz.rect}]`
      );
    }
  });

  test(`[${fixture.id}] layout, auto-orientation, quiet-zone margins (0/2/4 mm), and crop math invariants hold`, () => {
    const xRatio = fixture.sheetWidth / TARGET_SIZE;
    const yRatio = fixture.sheetHeight / TARGET_SIZE;
    const [top] = getTopDetections(
      fixture.yoloOutput,
      xRatio,
      yRatio,
      fixture.sheetWidth,
      fixture.sheetHeight
    );
    const [sx, sy, sw, sh] = top.boundingBox;
    const fakeSource = {
      naturalWidth: fixture.sheetWidth,
      naturalHeight: fixture.sheetHeight
    };

    // 1. Auto-orientation & Fit-mode aspect-ratio preservation across all target thermal presets and 0/2/4 mm margins
    const thermalPresetIds = new Set([
      '4x6',
      ...fixture.targetPresetIds.filter((id) => !isSheetPreset(getPresetById(id)))
    ]);

    for (const presetId of thermalPresetIds) {
      const preset = getPresetById(presetId);

      for (const marginMm of MARGIN_OPTIONS_MM) {
        const layout = computeLabelDrawLayout({
          sw,
          sh,
          rotationDeg: 0,
          fitMode: FIT_MODES.FIT,
          marginMm,
          targetWidth: preset.widthPx,
          targetHeight: preset.heightPx
        });

        const expectedRotation =
          presetId === '4x6'
            ? fixture.expectedAutoRotationDeg
            : resolveAutoOrientation(
                sw,
                sh,
                layout.printableWidth,
                layout.printableHeight
              );

        assert.equal(
          layout.baseRotation,
          expectedRotation,
          `${fixture.id} (${presetId}): unexpected auto-orientation baseRotation`
        );
        assert.equal(
          layout.totalRotation,
          expectedRotation,
          `${fixture.id} (${presetId}): unexpected auto-orientation totalRotation`
        );
        assert.ok(
          Math.abs(layout.drawW / layout.drawH - sw / sh) < 1e-6,
          `${fixture.id} (${presetId}, ${marginMm}mm): Fit mode must preserve exact source aspect ratio`
        );

        const canvas = createRecordingCanvas();
        const renderedLayout = renderCroppedLabelToCanvas(
          canvas,
          { source: fakeSource, sx, sy, sw, sh },
          {
            rotationDeg: 0,
            fitMode: FIT_MODES.FIT,
            marginMm,
            targetWidth: preset.widthPx,
            targetHeight: preset.heightPx
          }
        );
        assert.deepEqual(renderedLayout, layout);
        assert.equal(canvas.width, preset.widthPx);
        assert.equal(canvas.height, preset.heightPx);

        const printableRect = [
          layout.marginPx,
          layout.marginPx,
          layout.printableWidth,
          layout.printableHeight
        ];
        for (const bz of fixture.barcodeQuietZones) {
          const projected = projectRectToCanvasBounds(bz.rect, top.boundingBox, {
            drawW: layout.drawW,
            drawH: layout.drawH,
            totalRotation: layout.totalRotation,
            centerX: layout.canvasWidth / 2,
            centerY: layout.canvasHeight / 2
          });
          assert.ok(
            isRectContained(projected, printableRect, 1e-5),
            `${fixture.id} (${presetId}, ${marginMm}mm): projected barcode ${bz.id} [${projected.map((n) => n.toFixed(2))}] exceeded printable bounds [${printableRect}]`
          );
        }
      }
    }

    // 2. Multi-up sheet presets keep projected barcode quiet zones within slot safe rectangles
    const sheetPresetIds = fixture.targetPresetIds.filter((id) =>
      isSheetPreset(getPresetById(id))
    );
    for (const presetId of sheetPresetIds) {
      const preset = getPresetById(presetId);
      const slots = computeSheetSlotRects(preset);
      assert.ok(slots.length >= 2, `${fixture.id} (${presetId}): expected multi-up slots`);
      for (const slot of slots) {
        const placement = computeSlotLabelPlacement(
          { sw, sh, rotationDeg: 0 },
          slot
        );
        const expectedSlotRotation = resolveAutoOrientation(
          sw,
          sh,
          slot.safeW,
          slot.safeH
        );
        assert.equal(placement.baseRotation, expectedSlotRotation);
        assert.ok(Math.abs(placement.drawW / placement.drawH - sw / sh) < 1e-6);

        const slotSafeRect = [slot.safeX, slot.safeY, slot.safeW, slot.safeH];
        for (const bz of fixture.barcodeQuietZones) {
          const projected = projectRectToCanvasBounds(bz.rect, top.boundingBox, {
            drawW: placement.drawW,
            drawH: placement.drawH,
            totalRotation: placement.totalRotation,
            centerX: placement.centerX,
            centerY: placement.centerY
          });
          assert.ok(
            isRectContained(projected, slotSafeRect, 1e-5),
            `${fixture.id} (${presetId}, slot ${slot.index}): projected barcode ${bz.id} exceeded slot safe bounds`
          );
        }
      }
    }

    // 3. clampCropBox & snapBoxToAspect keep boxes strictly within sheet bounds
    const pageRect = [0, 0, fixture.sheetWidth, fixture.sheetHeight];
    const outOfBoundsShifts = [
      [-150, -150, sw + 400, sh + 400],
      [fixture.sheetWidth + 200, fixture.sheetHeight + 200, sw, sh],
      [sx, sy, 10, 10]
    ];
    for (const box of outOfBoundsShifts) {
      const clamped = clampCropBox(box, fixture.sheetWidth, fixture.sheetHeight);
      assert.ok(
        isRectContained(clamped, pageRect, 1e-6),
        `${fixture.id}: clampCropBox [${clamped}] exceeded page bounds [${pageRect}]`
      );
      assert.ok(clamped[2] >= MIN_CROP_SIZE && clamped[3] >= MIN_CROP_SIZE);
    }

    for (const targetAspect of [ASPECT_PORTRAIT, ASPECT_LANDSCAPE]) {
      const snapped = snapBoxToAspect(
        top.boundingBox,
        targetAspect,
        fixture.sheetWidth,
        fixture.sheetHeight
      );
      assert.ok(
        isRectContained(snapped, pageRect, 1e-6),
        `${fixture.id}: snapBoxToAspect [${snapped}] exceeded page bounds [${pageRect}]`
      );
      assert.ok(
        Math.abs(snapped[2] / snapped[3] - targetAspect) < 1e-3,
        `${fixture.id}: snapped box aspect ${(snapped[2] / snapped[3]).toFixed(4)} did not match target ${targetAspect.toFixed(4)}`
      );
    }
  });
}

test('create4x6PdfFromSources exports valid 288 x 432 pt MediaBox and CropBox pages for all 10 carrier layouts', async () => {
  const tempCanvases = [];

  const producers = CARRIER_LAYOUT_FIXTURES.map((fixture) => async () => {
    const xRatio = fixture.sheetWidth / TARGET_SIZE;
    const yRatio = fixture.sheetHeight / TARGET_SIZE;
    const [top] = getTopDetections(
      fixture.yoloOutput,
      xRatio,
      yRatio,
      fixture.sheetWidth,
      fixture.sheetHeight
    );
    const [sx, sy, sw, sh] = top.boundingBox;
    const canvas = createRecordingCanvas();
    renderCroppedLabelToCanvas(
      canvas,
      {
        source: { naturalWidth: fixture.sheetWidth, naturalHeight: fixture.sheetHeight },
        sx,
        sy,
        sw,
        sh
      },
      { rotationDeg: 0, fitMode: FIT_MODES.FIT, marginMm: 2 }
    );
    tempCanvases.push(canvas);
    return { canvas, clearAfterEmbed: true };
  });

  const pdfBytes = await create4x6PdfFromSources(producers);
  assert.ok(pdfBytes instanceof Uint8Array);
  assert.ok(pdfBytes.byteLength > 200);

  const parsed = await PDFDocument.load(pdfBytes);
  assert.equal(parsed.getPageCount(), CARRIER_LAYOUT_FIXTURES.length);

  for (let i = 0; i < CARRIER_LAYOUT_FIXTURES.length; i += 1) {
    const fixture = CARRIER_LAYOUT_FIXTURES[i];
    const page = parsed.getPage(i);
    assert.deepEqual(
      page.getMediaBox(),
      { x: 0, y: 0, width: LABEL_PDF_WIDTH_PT, height: LABEL_PDF_HEIGHT_PT },
      `${fixture.id}: PDF MediaBox must be exact 288 x 432 pt`
    );
    assert.deepEqual(
      page.getCropBox(),
      { x: 0, y: 0, width: LABEL_PDF_WIDTH_PT, height: LABEL_PDF_HEIGHT_PT },
      `${fixture.id}: PDF CropBox must be exact 288 x 432 pt`
    );
    assert.deepEqual(page.getSize(), { width: 288, height: 432 });
    assert.equal(tempCanvases[i].width, 0, `${fixture.id}: temporary canvas width must be cleared`);
    assert.equal(tempCanvases[i].height, 0, `${fixture.id}: temporary canvas height must be cleared`);
  }
});

test('labelWorker.js imports extracted preprocess/post-process module and preserves worker contracts', () => {
  const workerSource = fs.readFileSync(
    path.join(repoRoot, 'src/workers/labelWorker.js'),
    'utf8'
  );

  assert.match(workerSource, /from '\.\.\/utils\/detectionPostProcess\.js'/);
  assert.match(workerSource, /\bpreprocessRgbaToNchw\b/);
  assert.match(workerSource, /\bgetTopDetections\b/);
  assert.match(workerSource, /\bletterbox\b/);
  assert.match(workerSource, /createSessionWithSimdFallback/);
  assert.match(workerSource, /type === 'init'/);
  assert.match(workerSource, /type === 'cancel'/);
  assert.match(workerSource, /type: 'success'/);
  assert.match(workerSource, /type: 'error'/);
  assert.doesNotMatch(workerSource, /function preprocess\(/);
  assert.doesNotMatch(workerSource, /function getTopDetections\(/);
});
