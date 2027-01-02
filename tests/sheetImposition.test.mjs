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
  isWithinCanvasGuardrails,
  renderPresetToCanvas
} from '../src/utils/sheetImposition.js';
import {
  DYNAMIC_PRINT_STYLE_ID,
  buildDynamicPrintCss,
  syncDynamicPrintStyle
} from '../src/utils/printSheet.js';
import { FIT_MODES } from '../src/utils/labelRenderer.js';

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
