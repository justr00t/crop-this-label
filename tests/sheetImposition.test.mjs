import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  PRESET_GROUPS,
  DEFAULT_PRESET_ID,
  MAX_PRESET_CANVAS_EDGE,
  MAX_PRESET_CANVAS_PIXELS,
  LABEL_PRESETS,
  getPresetById,
  getPresetsByGroup,
  isSheetPreset,
  buildPresetExportFilename
} from '../src/utils/labelPresets.js';
import {
  computeSheetSlotRects,
  computeCutLines,
  computeSlotLabelPlacement,
  packDetectionsIntoSheets,
  packQueueLabelsIntoSheets,
  isWithinCanvasGuardrails,
  renderPresetToCanvas
} from '../src/utils/sheetImposition.js';
import { collectReadyLabels, QUEUE_STATUS } from '../src/utils/intakeQueue.js';
import {
  DYNAMIC_PRINT_STYLE_ID,
  buildDynamicPrintCss,
  syncDynamicPrintStyle
} from '../src/utils/printSheet.js';
import {
  FIT_MODES,
  THERMAL_PRESETS,
  marginMmToPixels
} from '../src/utils/labelRenderer.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

function createMockCanvas() {
  const calls = [];
  const ctx = {
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    fillRect(x, y, w, h) {
      calls.push({ op: 'fillRect', fillStyle: this.fillStyle, args: [x, y, w, h] });
    },
    save() {
      calls.push({ op: 'save' });
    },
    restore() {
      calls.push({ op: 'restore' });
    },
    beginPath() {
      calls.push({ op: 'beginPath' });
    },
    rect(x, y, w, h) {
      calls.push({ op: 'rect', args: [x, y, w, h] });
    },
    clip() {
      calls.push({ op: 'clip' });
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
    setLineDash(dash) {
      calls.push({ op: 'setLineDash', args: [dash] });
    },
    moveTo(x, y) {
      calls.push({ op: 'moveTo', args: [x, y] });
    },
    lineTo(x, y) {
      calls.push({ op: 'lineTo', args: [x, y] });
    },
    stroke() {
      calls.push({
        op: 'stroke',
        strokeStyle: this.strokeStyle,
        lineWidth: this.lineWidth
      });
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

test('LABEL_PRESETS defines all 4 thermal and 4 sheet presets within 16 MP / 4096px guardrails', () => {
  assert.equal(DEFAULT_PRESET_ID, '4x6');

  const thermal = getPresetsByGroup(PRESET_GROUPS.THERMAL);
  const sheets = getPresetsByGroup(PRESET_GROUPS.SHEET);

  assert.deepEqual(
    thermal.map((p) => p.id),
    ['4x6', '4x6.75', '4x4', 'a6']
  );
  assert.deepEqual(
    sheets.map((p) => p.id),
    ['letter-2up', 'letter-4up', 'a4-2up', 'a4-4up']
  );

  // Calibrated 300 DPI dimensions
  assert.deepEqual([getPresetById('4x6').widthPx, getPresetById('4x6').heightPx], [1200, 1800]);
  assert.deepEqual([getPresetById('4x6.75').widthPx, getPresetById('4x6.75').heightPx], [1200, 2025]);
  assert.deepEqual([getPresetById('4x4').widthPx, getPresetById('4x4').heightPx], [1200, 1200]);
  assert.deepEqual([getPresetById('a6').widthPx, getPresetById('a6').heightPx], [1181, 1772]);
  assert.deepEqual([getPresetById('letter-2up').widthPx, getPresetById('letter-2up').heightPx], [2550, 3300]);
  assert.deepEqual([getPresetById('letter-4up').widthPx, getPresetById('letter-4up').heightPx], [2550, 3300]);
  assert.deepEqual([getPresetById('a4-2up').widthPx, getPresetById('a4-2up').heightPx], [2480, 3508]);
  assert.deepEqual([getPresetById('a4-4up').widthPx, getPresetById('a4-4up').heightPx], [2480, 3508]);

  for (const preset of LABEL_PRESETS) {
    assert.ok(preset.widthPx <= MAX_PRESET_CANVAS_EDGE, `${preset.id} width exceeds edge cap`);
    assert.ok(preset.heightPx <= MAX_PRESET_CANVAS_EDGE, `${preset.id} height exceeds edge cap`);
    assert.ok(
      preset.widthPx * preset.heightPx <= MAX_PRESET_CANVAS_PIXELS,
      `${preset.id} pixel count exceeds 16 MP cap`
    );
    assert.equal(isWithinCanvasGuardrails(preset.widthPx, preset.heightPx), true);
  }

  // Fallback to default 4x6 for unknown preset IDs
  assert.equal(getPresetById('unknown-preset').id, '4x6');
});

test('buildPresetExportFilename formats label_{preset}_{timestamp}.png cleanly', () => {
  assert.equal(
    buildPresetExportFilename('4x6', 1735682102000),
    'label_4x6_1735682102000.png'
  );
  assert.equal(
    buildPresetExportFilename('4x6.75', 1735682102000),
    'label_4x6-75-doctab_1735682102000.png'
  );
  assert.equal(
    buildPresetExportFilename('letter-2up', 1735682102000),
    'label_letter-2up_1735682102000.png'
  );
  assert.equal(
    buildPresetExportFilename('a4-4up', 1735682102000, 1),
    'label_a4-4up_sheet2_1735682102000.png'
  );
});

test('computeSheetSlotRects and computeCutLines guarantee non-overlapping safe margins for 2-up and 4-up sheets', () => {
  for (const preset of getPresetsByGroup(PRESET_GROUPS.SHEET)) {
    assert.equal(isSheetPreset(preset), true);
    const slots = computeSheetSlotRects(preset);
    const cutLines = computeCutLines(preset);

    assert.equal(slots.length, preset.slots);
    assert.equal(cutLines.length, preset.slots === 2 ? 1 : 2);

    for (const slot of slots) {
      // Safe rect stays strictly inside cell and inside sheet bounds
      assert.ok(slot.safeX > slot.cellX);
      assert.ok(slot.safeY > slot.cellY);
      assert.ok(slot.safeX + slot.safeW < slot.cellX + slot.cellW);
      assert.ok(slot.safeY + slot.safeH < slot.cellY + slot.cellH);
      assert.ok(slot.safeX > 0 && slot.safeY > 0);
      assert.ok(slot.safeX + slot.safeW < preset.widthPx);
      assert.ok(slot.safeY + slot.safeH < preset.heightPx);

      // Cut lines never intersect any slot's safe rect (zero barcode overlap)
      for (const line of cutLines) {
        const isHorizontal = line.y1 === line.y2;
        if (isHorizontal) {
          assert.ok(
            line.y1 < slot.safeY || line.y1 > slot.safeY + slot.safeH,
            `Horizontal cut line y=${line.y1} overlaps slot ${slot.index} safe rect on ${preset.id}`
          );
        } else {
          assert.ok(
            line.x1 < slot.safeX || line.x1 > slot.safeX + slot.safeW,
            `Vertical cut line x=${line.x1} overlaps slot ${slot.index} safe rect on ${preset.id}`
          );
        }
      }
    }
  }

  // Thermal presets return empty slots and cut lines
  assert.deepEqual(computeSheetSlotRects(getPresetById('4x6')), []);
  assert.deepEqual(computeCutLines(getPresetById('4x6')), []);
});

test('computeSlotLabelPlacement preserves exact aspect ratio and applies rotation before sheet imposition', () => {
  const letter2up = getPresetById('letter-2up');
  const [topSlot] = computeSheetSlotRects(letter2up);

  // Portrait 4x6 label (1200x1800) placed in landscape 2-up half-sheet -> rotates 90° to lie horizontally
  const twoUpPlacement = computeSlotLabelPlacement(
    { sw: 1200, sh: 1800, rotationDeg: 0 },
    topSlot,
    { slotOrientation: letter2up.slotOrientation }
  );
  assert.equal(twoUpPlacement.totalRotation, 90);
  assert.ok(Math.abs(twoUpPlacement.drawW / twoUpPlacement.drawH - 1200 / 1800) < 1e-6);
  // Rotated bounding box (drawH x drawW) fits inside safeW x safeH
  assert.ok(twoUpPlacement.drawH <= topSlot.safeW + 1e-6);
  assert.ok(twoUpPlacement.drawW <= topSlot.safeH + 1e-6);

  // User rotates 90° before imposition -> totalRotation becomes 180° inside the 2-up slot
  const rotatedTwoUp = computeSlotLabelPlacement(
    { sw: 1200, sh: 1800, rotationDeg: 90 },
    topSlot,
    { slotOrientation: letter2up.slotOrientation }
  );
  assert.equal(rotatedTwoUp.totalRotation, 180);
  assert.ok(Math.abs(rotatedTwoUp.drawW / rotatedTwoUp.drawH - 1200 / 1800) < 1e-6);
  assert.ok(rotatedTwoUp.drawW <= topSlot.safeW + 1e-6);
  assert.ok(rotatedTwoUp.drawH <= topSlot.safeH + 1e-6);

  // Portrait 4x6 label placed in portrait 4-up quadrant -> stays upright (0°)
  const a4FourUp = getPresetById('a4-4up');
  const [q1] = computeSheetSlotRects(a4FourUp);
  const fourUpPlacement = computeSlotLabelPlacement(
    { sw: 1200, sh: 1800, rotationDeg: 0 },
    q1,
    { slotOrientation: a4FourUp.slotOrientation }
  );
  assert.equal(fourUpPlacement.totalRotation, 0);
  assert.ok(Math.abs(fourUpPlacement.drawW / fourUpPlacement.drawH - 1200 / 1800) < 1e-6);
  assert.ok(fourUpPlacement.drawW <= q1.safeW + 1e-6);
  assert.ok(fourUpPlacement.drawH <= q1.safeH + 1e-6);
});

test('computeSlotLabelPlacement avoids 180° flips on landscape 2-up slots and skips rotation for near-square crops', () => {
  // Near-square 1001x1000 jitter in letter-4up portrait slot stays at 0°
  const letter4up = getPresetById('letter-4up');
  const [letterQ1] = computeSheetSlotRects(letter4up);
  const nearSquare4up = computeSlotLabelPlacement(
    { sw: 1001, sh: 1000, rotationDeg: 0 },
    letterQ1,
    { slotOrientation: letter4up.slotOrientation }
  );
  assert.equal(nearSquare4up.baseRotation, 0);
  assert.equal(nearSquare4up.slotRotation, 0);
  assert.equal(nearSquare4up.totalRotation, 0);

  // Landscape 1800x1200 and near-square 1001x1000 crops in letter-2up and a4-2up stay at 0°
  for (const presetId of ['letter-2up', 'a4-2up']) {
    const preset = getPresetById(presetId);
    const [topSlot] = computeSheetSlotRects(preset);

    const landscapePlacement = computeSlotLabelPlacement(
      { sw: 1800, sh: 1200, rotationDeg: 0 },
      topSlot,
      { slotOrientation: preset.slotOrientation }
    );
    assert.equal(landscapePlacement.baseRotation, 0, `${presetId} landscape baseRotation`);
    assert.equal(landscapePlacement.slotRotation, 0, `${presetId} landscape slotRotation`);
    assert.equal(landscapePlacement.totalRotation, 0, `${presetId} landscape totalRotation`);
    assert.equal(landscapePlacement.isQuarterTurn, false);
    assert.ok(landscapePlacement.drawW <= topSlot.safeW + 1e-6);
    assert.ok(landscapePlacement.drawH <= topSlot.safeH + 1e-6);

    const nearSquarePlacement = computeSlotLabelPlacement(
      { sw: 1001, sh: 1000, rotationDeg: 0 },
      topSlot,
      { slotOrientation: preset.slotOrientation }
    );
    assert.equal(nearSquarePlacement.baseRotation, 0, `${presetId} near-square baseRotation`);
    assert.equal(nearSquarePlacement.slotRotation, 0, `${presetId} near-square slotRotation`);
    assert.equal(nearSquarePlacement.totalRotation, 0, `${presetId} near-square totalRotation`);
    assert.ok(nearSquarePlacement.drawW <= topSlot.safeW + 1e-6);
    assert.ok(nearSquarePlacement.drawH <= topSlot.safeH + 1e-6);

    // Portrait 1200x1800 still rotates 90° to fit horizontally across the 2-up slot
    const portraitPlacement = computeSlotLabelPlacement(
      { sw: 1200, sh: 1800, rotationDeg: 0 },
      topSlot,
      { slotOrientation: preset.slotOrientation }
    );
    assert.equal(portraitPlacement.baseRotation, 90, `${presetId} portrait baseRotation`);
    assert.equal(portraitPlacement.slotRotation, 0, `${presetId} portrait slotRotation`);
    assert.equal(portraitPlacement.totalRotation, 90, `${presetId} portrait totalRotation`);
  }
});

test('packDetectionsIntoSheets chunks multi-label batches cleanly for 2-up and 4-up', () => {
  const labels = [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }, { id: 'e' }];

  const twoUp = packDetectionsIntoSheets(labels, 2);
  assert.equal(twoUp.length, 3);
  assert.deepEqual(
    twoUp.map((sheet) => sheet.map((l) => l.id)),
    [['a', 'b'], ['c', 'd'], ['e']]
  );

  const fourUp = packDetectionsIntoSheets(labels, 4);
  assert.equal(fourUp.length, 2);
  assert.deepEqual(
    fourUp.map((sheet) => sheet.map((l) => l.id)),
    [['a', 'b', 'c', 'd'], ['e']]
  );
});

test('packQueueLabelsIntoSheets packs multi-file queues across 2-up and 4-up presets with active sheet index and filled slot count', () => {
  const makeQueueItem = (id, detIds, status = QUEUE_STATUS.READY) => ({
    id,
    name: `${id}.png`,
    status,
    detections: detIds.map((detId, idx) => ({
      id: detId,
      pageIndex: idx,
      pageNum: idx + 1,
      pageWidth: 1200,
      pageHeight: 1800,
      boundingBox: [0, 0, 1200, 1800]
    }))
  });

  // Two separate single-label files on Letter 2-up and Letter 4-up
  const twoFiles = [
    makeQueueItem('q-1', ['lbl-1']),
    makeQueueItem('q-2', ['lbl-2'])
  ];
  const twoEntries = collectReadyLabels(twoFiles);

  const twoOn2Up = packQueueLabelsIntoSheets(twoEntries, 2, {
    activeQueueId: 'q-1',
    activeLabelId: 'lbl-1'
  });
  assert.equal(twoOn2Up.totalLabels, 2);
  assert.equal(twoOn2Up.totalSheets, 1);
  assert.equal(twoOn2Up.activeSheetIndex, 0);
  assert.equal(twoOn2Up.activeSheetPageNum, 1);
  assert.equal(twoOn2Up.filledSlotCount, 2);
  assert.deepEqual(
    twoOn2Up.activeSheetChunk.map((d) => `${d.queueItemId}:${d.id}`),
    ['q-1:lbl-1', 'q-2:lbl-2']
  );

  const twoOn4Up = packQueueLabelsIntoSheets(twoEntries, 4, {
    activeQueueId: 'q-2',
    activeLabelId: 'lbl-2'
  });
  assert.equal(twoOn4Up.totalSheets, 1);
  assert.equal(twoOn4Up.activeSheetIndex, 0);
  assert.equal(twoOn4Up.filledSlotCount, 2);

  // Five separate single-label files (with non-ready entries skipped by collectReadyLabels)
  const fiveFiles = [
    makeQueueItem('q-1', ['lbl-1']),
    makeQueueItem('q-err', ['lbl-err'], QUEUE_STATUS.ERROR),
    makeQueueItem('q-2', ['lbl-2']),
    makeQueueItem('q-3', ['lbl-3']),
    makeQueueItem('q-4', ['lbl-4']),
    makeQueueItem('q-5', ['lbl-5'])
  ];
  const fiveEntries = collectReadyLabels(fiveFiles);

  // File #3 in 2-up -> sheet 2/3, 2 filled slots ([lbl-3, lbl-4])
  const fiveOn2UpMid = packQueueLabelsIntoSheets(fiveEntries, 2, {
    activeQueueId: 'q-3',
    activeLabelId: 'lbl-3'
  });
  assert.equal(fiveOn2UpMid.totalLabels, 5);
  assert.equal(fiveOn2UpMid.totalSheets, 3);
  assert.equal(fiveOn2UpMid.activeSheetIndex, 1);
  assert.equal(fiveOn2UpMid.activeSheetPageNum, 2);
  assert.equal(fiveOn2UpMid.filledSlotCount, 2);
  assert.deepEqual(
    fiveOn2UpMid.activeSheetChunk.map((d) => d.id),
    ['lbl-3', 'lbl-4']
  );

  // File #5 in 2-up -> trailing partial sheet 3/3, 1 filled slot ([lbl-5])
  const fiveOn2UpLast = packQueueLabelsIntoSheets(fiveEntries, 2, {
    activeQueueId: 'q-5',
    activeLabelId: 'lbl-5'
  });
  assert.equal(fiveOn2UpLast.activeSheetIndex, 2);
  assert.equal(fiveOn2UpLast.activeSheetPageNum, 3);
  assert.equal(fiveOn2UpLast.filledSlotCount, 1);
  assert.deepEqual(
    fiveOn2UpLast.activeSheetChunk.map((d) => d.id),
    ['lbl-5']
  );

  // File #5 in 4-up -> trailing partial sheet 2/2, 1 filled slot ([lbl-5])
  const fiveOn4UpLast = packQueueLabelsIntoSheets(fiveEntries, 4, {
    activeQueueId: 'q-5',
    activeLabelId: 'lbl-5'
  });
  assert.equal(fiveOn4UpLast.totalSheets, 2);
  assert.equal(fiveOn4UpLast.activeSheetIndex, 1);
  assert.equal(fiveOn4UpLast.activeSheetPageNum, 2);
  assert.equal(fiveOn4UpLast.filledSlotCount, 1);
  assert.deepEqual(
    fiveOn4UpLast.activeSheetChunk.map((d) => d.id),
    ['lbl-5']
  );

  // Single-file fallback (1 label) and empty queue fallback
  const singleFile = collectReadyLabels([makeQueueItem('q-only', ['lbl-only'])]);
  const singlePlan = packQueueLabelsIntoSheets(singleFile, 2, {
    activeQueueId: 'q-only',
    activeLabelId: 'lbl-only'
  });
  assert.equal(singlePlan.totalLabels, 1);
  assert.equal(singlePlan.totalSheets, 1);
  assert.equal(singlePlan.activeSheetIndex, 0);
  assert.equal(singlePlan.activeSheetPageNum, 1);
  assert.equal(singlePlan.filledSlotCount, 1);
  assert.deepEqual(
    singlePlan.activeSheetChunk.map((d) => `${d.queueItemId}:${d.id}`),
    ['q-only:lbl-only']
  );

  const emptyPlan = packQueueLabelsIntoSheets([], 4);
  assert.equal(emptyPlan.totalLabels, 0);
  assert.equal(emptyPlan.totalSheets, 1);
  assert.equal(emptyPlan.activeSheetIndex, 0);
  assert.equal(emptyPlan.activeSheetPageNum, 1);
  assert.equal(emptyPlan.filledSlotCount, 0);
  assert.deepEqual(emptyPlan.activeSheetChunk, []);
});

test('renderPresetToCanvas renders thermal presets and composed multi-up sheets with optional cut guides', () => {
  const fakeSource = { naturalWidth: 2000, naturalHeight: 3000 };
  const cropSpec = { source: fakeSource, sx: 100, sy: 100, sw: 1000, sh: 1500 };

  // Thermal 4x6.75 DocTab
  const thermalCanvas = createMockCanvas();
  const docTab = getPresetById('4x6.75');
  const thermalResult = renderPresetToCanvas(
    thermalCanvas,
    docTab,
    [{ slotIndex: 0, cropSpec, rotationDeg: 0 }],
    { fitMode: FIT_MODES.FIT }
  );
  assert.ok(thermalResult);
  assert.equal(thermalCanvas.width, 1200);
  assert.equal(thermalCanvas.height, 2025);
  assert.equal(
    thermalCanvas.calls.filter((c) => c.op === 'drawImage').length,
    1
  );

  // Sheet Letter 4-up with 2 labels and cut guides ON
  const sheetCanvas = createMockCanvas();
  const letter4up = getPresetById('letter-4up');
  const sheetResult = renderPresetToCanvas(
    sheetCanvas,
    letter4up,
    [
      { slotIndex: 0, cropSpec, rotationDeg: 0 },
      { slotIndex: 3, cropSpec, rotationDeg: 180 }
    ],
    { showCutGuides: true }
  );
  assert.ok(sheetResult);
  assert.equal(sheetCanvas.width, 2550);
  assert.equal(sheetCanvas.height, 3300);
  assert.equal(sheetCanvas.calls.filter((c) => c.op === 'drawImage').length, 2);
  assert.equal(sheetCanvas.calls.filter((c) => c.op === 'stroke').length, 2);

  // Sheet A4 2-up with cut guides OFF
  const noGuideCanvas = createMockCanvas();
  const a4TwoUp = getPresetById('a4-2up');
  renderPresetToCanvas(
    noGuideCanvas,
    a4TwoUp,
    [{ slotIndex: 1, cropSpec, rotationDeg: 0 }],
    { showCutGuides: false }
  );
  assert.equal(noGuideCanvas.width, 2480);
  assert.equal(noGuideCanvas.height, 3508);
  assert.equal(noGuideCanvas.calls.filter((c) => c.op === 'drawImage').length, 1);
  assert.equal(noGuideCanvas.calls.filter((c) => c.op === 'stroke').length, 0);
});

test('renderPresetToCanvas forwards marginMm and thermalPreset to both thermal and sheet presets without touching cut guides', () => {
  const fakeSource = { naturalWidth: 2000, naturalHeight: 3000 };
  const cropSpec = { source: fakeSource, sx: 100, sy: 100, sw: 1000, sh: 1500 };

  function createPixelTrackingMockCanvas(fillGray = 140) {
    const base = createMockCanvas();
    const imageDataOps = [];
    const baseCtx = base.getContext('2d');
    baseCtx.getImageData = (x, y, w, h) => {
      // Populate with a mid-gray pixel so crisp/threshold visibly transform it
      const data = new Uint8ClampedArray([fillGray, fillGray, fillGray, 255]);
      imageDataOps.push({ op: 'getImageData', x, y, w, h, data });
      return { width: w, height: h, data };
    };
    baseCtx.putImageData = (imageData, x, y) => {
      base.calls.push({ op: 'putImageData', x, y, pixel: Array.from(imageData.data.slice(0, 4)) });
      imageDataOps.push({ op: 'putImageData', x, y, pixel: Array.from(imageData.data.slice(0, 4)) });
    };
    return { ...base, imageDataOps };
  }

  // 1. Thermal preset (4x6.75) with 4mm margin + threshold
  const thermalCanvas = createPixelTrackingMockCanvas(140);
  const docTab = getPresetById('4x6.75');
  const thermalLayout = renderPresetToCanvas(
    thermalCanvas,
    docTab,
    [{ slotIndex: 0, cropSpec, rotationDeg: 0 }],
    { fitMode: FIT_MODES.FIT, marginMm: 4, thermalPreset: THERMAL_PRESETS.THRESHOLD }
  );
  assert.equal(thermalLayout.marginPx, marginMmToPixels(4));
  const thermalPut = thermalCanvas.imageDataOps.find((op) => op.op === 'putImageData');
  assert.ok(thermalPut, 'Thermal preset must run thermal enhancement pass');
  assert.deepEqual(thermalPut.pixel, [0, 0, 0, 255], 'Threshold should binarize lum=140 to pure black');

  // 2. Sheet preset (letter-4up) with 0mm vs 4mm margin + crisp/threshold and cut guides ON
  const sheetNoMarginCanvas = createPixelTrackingMockCanvas(140);
  const letter4up = getPresetById('letter-4up');
  const noMarginResult = renderPresetToCanvas(
    sheetNoMarginCanvas,
    letter4up,
    [{ slotIndex: 0, cropSpec, rotationDeg: 0 }],
    { marginMm: 0, thermalPreset: THERMAL_PRESETS.ORIGINAL, showCutGuides: true }
  );

  const sheetTunedCanvas = createPixelTrackingMockCanvas(140);
  const tunedResult = renderPresetToCanvas(
    sheetTunedCanvas,
    letter4up,
    [
      { slotIndex: 0, cropSpec, rotationDeg: 0 },
      { slotIndex: 3, cropSpec, rotationDeg: 0 }
    ],
    { marginMm: 4, thermalPreset: THERMAL_PRESETS.THRESHOLD, showCutGuides: true }
  );

  assert.equal(tunedResult.placements.length, 2);
  assert.equal(tunedResult.placements[0].marginPx, marginMmToPixels(4));
  assert.ok(
    tunedResult.placements[0].drawW < noMarginResult.placements[0].drawW,
    'Non-zero marginMm must visibly inset drawn label width inside sheet slot'
  );
  assert.ok(
    tunedResult.placements[0].drawH < noMarginResult.placements[0].drawH,
    'Non-zero marginMm must visibly inset drawn label height inside sheet slot'
  );

  const cutLines = computeCutLines(letter4up);
  const getOps = sheetTunedCanvas.imageDataOps.filter((op) => op.op === 'getImageData');
  const putOps = sheetTunedCanvas.imageDataOps.filter((op) => op.op === 'putImageData');
  assert.equal(getOps.length, 2, 'Each drawn sheet slot must run thermal enhancement');
  assert.equal(putOps.length, 2);
  for (const put of putOps) {
    assert.deepEqual(put.pixel, [0, 0, 0, 255], 'Threshold must binarize slot pixels');
  }

  // Every thermal getImageData rect must stay strictly away from cut lines
  for (const rect of getOps) {
    for (const line of cutLines) {
      if (line.y1 === line.y2) {
        assert.ok(
          line.y1 < rect.y || line.y1 > rect.y + rect.h,
          `Thermal pass y=[${rect.y}, ${rect.y + rect.h}] must not touch horizontal cut line y=${line.y1}`
        );
      } else {
        assert.ok(
          line.x1 < rect.x || line.x1 > rect.x + rect.w,
          `Thermal pass x=[${rect.x}, ${rect.x + rect.w}] must not touch vertical cut line x=${line.x1}`
        );
      }
    }
  }

  // Cut guides must be drawn AFTER all slot thermal passes and preserve gray stroke color
  const lastPutIdx = sheetTunedCanvas.calls.map((c) => c.op).lastIndexOf('putImageData');
  const firstStrokeIdx = sheetTunedCanvas.calls.findIndex((c) => c.op === 'stroke');
  assert.ok(firstStrokeIdx > lastPutIdx, 'Cut guides must draw after slot thermal enhancement');
  const strokeCalls = sheetTunedCanvas.calls.filter((c) => c.op === 'stroke');
  assert.equal(strokeCalls.length, 2);
  for (const stroke of strokeCalls) {
    assert.equal(stroke.strokeStyle, '#9b958e', 'Cut guides must stay clean gray');
  }

  // 3. Crisp preset also transforms mid-gray pixels on sheet slots
  const crispSheetCanvas = createPixelTrackingMockCanvas(120);
  renderPresetToCanvas(
    crispSheetCanvas,
    getPresetById('letter-2up'),
    [{ slotIndex: 0, cropSpec, rotationDeg: 0 }],
    { marginMm: 2, thermalPreset: THERMAL_PRESETS.CRISP, showCutGuides: true }
  );
  const crispPut = crispSheetCanvas.imageDataOps.find((op) => op.op === 'putImageData');
  assert.ok(crispPut, 'Crisp thermal preset must run on sheet slots');
  assert.notEqual(crispPut.pixel[0], 120, 'Crisp curve must adjust mid-gray contrast');
});

test('buildDynamicPrintCss and syncDynamicPrintStyle generate exact @page rules with zero margin', () => {
  const cases = [
    ['4x6', '4in 6in', '4in', '6in'],
    ['4x6.75', '4in 6.75in', '4in', '6.75in'],
    ['4x4', '4in 4in', '4in', '4in'],
    ['a6', '100mm 150mm', '100mm', '150mm'],
    ['letter-2up', 'letter', '8.5in', '11in'],
    ['a4-4up', 'A4', '210mm', '297mm']
  ];

  for (const [id, pageSize, w, h] of cases) {
    const css = buildDynamicPrintCss(getPresetById(id));
    assert.match(css, new RegExp(`@page\\s*\\{\\s*size:\\s*${pageSize};\\s*margin:\\s*0;\\s*\\}`));
    assert.match(css, new RegExp(`width:\\s*${w};\\s*height:\\s*${h};`));
  }

  // Mock document head sync
  const elements = new Map();
  const mockDoc = {
    head: {
      appendChild(el) {
        elements.set(el.id, el);
      }
    },
    getElementById(id) {
      return elements.get(id) || null;
    },
    createElement(tag) {
      return { tag, id: '', textContent: '' };
    }
  };

  syncDynamicPrintStyle(getPresetById('a4-2up'), mockDoc);
  const styleEl = mockDoc.getElementById(DYNAMIC_PRINT_STYLE_ID);
  assert.ok(styleEl);
  assert.match(styleEl.textContent, /@page \{ size: A4; margin: 0; \}/);
});

test('index.html documents both thermal presets and desktop multi-up Letter/A4 sheets', () => {
  const html = fs.readFileSync(path.join(repoRoot, 'index.html'), 'utf8');
  assert.match(html, /4×6\.75" DocTab/);
  assert.match(html, /A6 \(100×150mm\)|A6 100×150mm/);
  assert.match(html, /2-up/i);
  assert.match(html, /4-up/i);
  assert.match(html, /Letter/i);
  assert.match(html, /A4/);
});
