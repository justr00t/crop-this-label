import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { QUEUE_STATUS } from '../src/utils/intakeQueue.js';
import {
  PRESET_GROUPS,
  getPresetById,
  getPresetsByGroup,
  isSheetPreset,
  buildPresetExportFilename
} from '../src/utils/labelPresets.js';
import {
  packDetectionsIntoSheets,
  renderPresetToCanvas
} from '../src/utils/sheetImposition.js';
import {
  flattenReadySheetDetections,
  flattenQueueReadyDetections,
  findActiveQueueSheetPosition,
  resolveAutoPackSheet
} from '../src/utils/sheetQueue.js';
import {
  buildCropGeometryFingerprint,
  createCropCacheEntry,
  getMatchingCroppedCacheEntry
} from '../src/utils/exportCache.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

function makeReadyQueueItem(id, detectionIds, status = QUEUE_STATUS.READY) {
  return {
    id,
    name: `${id}.pdf`,
    status,
    detections: detectionIds.map((detId, idx) => ({
      id: detId,
      pageIndex: idx,
      pageNum: idx + 1,
      pageWidth: 640,
      pageHeight: 828,
      boundingBox: [40, 60, 320, 480]
    }))
  };
}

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

test('flattenQueueReadyDetections flattens single-label files across the queue and skips non-ready items', () => {
  const queue = [
    makeReadyQueueItem('q-1', ['lbl-a']),
    makeReadyQueueItem('q-err', ['lbl-err'], QUEUE_STATUS.ERROR),
    makeReadyQueueItem('q-2', ['lbl-b']),
    makeReadyQueueItem('q-scan', ['lbl-scan'], QUEUE_STATUS.SCANNING),
    makeReadyQueueItem('q-3', ['lbl-c', 'lbl-d'])
  ];

  const flat = flattenQueueReadyDetections(queue);
  assert.deepEqual(
    flat.map((d) => `${d.queueItemId}:${d.id}`),
    ['q-1:lbl-a', 'q-2:lbl-b', 'q-3:lbl-c', 'q-3:lbl-d']
  );

  assert.deepEqual(flattenReadySheetDetections([]), []);
  assert.deepEqual(flattenReadySheetDetections(null), []);
});

test('resolveAutoPackSheet packs queued single-label files onto one sheet and tracks active sheet index', () => {
  const twoSingleFiles = [
    makeReadyQueueItem('q-1', ['lbl-1']),
    makeReadyQueueItem('q-2', ['lbl-2'])
  ];

  // Letter 2-up with 2 single-label files -> 1 sheet with both labels
  const twoUp = resolveAutoPackSheet(twoSingleFiles, {
    activeQueueId: 'q-2',
    activeLabelId: 'lbl-2',
    slotsPerSheet: 2
  });
  assert.equal(twoUp.totalLabels, 2);
  assert.equal(twoUp.totalSheets, 1);
  assert.equal(twoUp.globalIndex, 1);
  assert.equal(twoUp.sheetIndex, 0);
  assert.equal(twoUp.sheetPageNum, 1);
  assert.deepEqual(
    twoUp.chunk.map((d) => `${d.queueItemId}:${d.id}`),
    ['q-1:lbl-1', 'q-2:lbl-2']
  );

  // 5 single-label files on Letter 2-up -> 3 sheets; active file #3 is on sheet 2/3
  const fiveSingleFiles = [
    makeReadyQueueItem('q-1', ['lbl-1']),
    makeReadyQueueItem('q-2', ['lbl-2']),
    makeReadyQueueItem('q-3', ['lbl-3']),
    makeReadyQueueItem('q-4', ['lbl-4']),
    makeReadyQueueItem('q-5', ['lbl-5'])
  ];
  const onSheet2 = resolveAutoPackSheet(fiveSingleFiles, {
    activeQueueId: 'q-3',
    activeLabelId: 'lbl-3',
    slotsPerSheet: 2
  });
  assert.equal(onSheet2.totalLabels, 5);
  assert.equal(onSheet2.totalSheets, 3);
  assert.equal(onSheet2.globalIndex, 2);
  assert.equal(onSheet2.sheetIndex, 1);
  assert.equal(onSheet2.sheetPageNum, 2);
  assert.deepEqual(
    onSheet2.chunk.map((d) => d.id),
    ['lbl-3', 'lbl-4']
  );

  // Same 5 single-label files on Letter 4-up -> 2 sheets; active file #5 is on sheet 2/2
  const fourUpSheet2 = resolveAutoPackSheet(fiveSingleFiles, {
    activeQueueId: 'q-5',
    activeLabelId: 'lbl-5',
    slotsPerSheet: 4
  });
  assert.equal(fourUpSheet2.totalSheets, 2);
  assert.equal(fourUpSheet2.sheetIndex, 1);
  assert.equal(fourUpSheet2.sheetPageNum, 2);
  assert.deepEqual(
    fourUpSheet2.chunk.map((d) => d.id),
    ['lbl-5']
  );
});

test('findActiveQueueSheetPosition disambiguates duplicate detection IDs by queueItemId and handles fallback cleanly', () => {
  const flat = [
    { id: 'lbl-1', queueItemId: 'q-1' },
    { id: 'lbl-1', queueItemId: 'q-2' },
    { id: 'lbl-1', queueItemId: 'q-3' }
  ];

  const pos = findActiveQueueSheetPosition(flat, {
    activeQueueId: 'q-3',
    activeLabelId: 'lbl-1',
    slotsPerSheet: 2
  });
  assert.equal(pos.globalIndex, 2);
  assert.equal(pos.sheetIndex, 1);
  assert.equal(pos.sheetPageNum, 2);
  assert.equal(pos.totalSheets, 2);

  // Empty queue returns safe defaults
  const emptyPos = findActiveQueueSheetPosition([], { slotsPerSheet: 4 });
  assert.deepEqual(emptyPos, {
    globalIndex: 0,
    sheetIndex: 0,
    sheetPageNum: 1,
    totalSheets: 1,
    totalLabels: 0
  });
});

test('all four desktop sheet presets produce multi-up imposed canvases with cut guides and sheet filenames', () => {
  const sheetPresets = getPresetsByGroup(PRESET_GROUPS.SHEET);
  assert.deepEqual(
    sheetPresets.map((p) => p.id),
    ['letter-2up', 'letter-4up', 'a4-2up', 'a4-4up']
  );

  const fakeSource = { naturalWidth: 1600, naturalHeight: 2400 };
  const queue = [
    makeReadyQueueItem('q-1', ['lbl-1']),
    makeReadyQueueItem('q-2', ['lbl-2']),
    makeReadyQueueItem('q-3', ['lbl-3']),
    makeReadyQueueItem('q-4', ['lbl-4'])
  ];
  const flat = flattenQueueReadyDetections(queue);
  const ts = 1735682102000;

  for (const preset of sheetPresets) {
    assert.equal(isSheetPreset(preset), true);
    const sheets = packDetectionsIntoSheets(flat, preset.slots);
    const expectedSheetCount = Math.ceil(flat.length / preset.slots);
    assert.equal(sheets.length, expectedSheetCount);

    for (let sIdx = 0; sIdx < sheets.length; sIdx += 1) {
      const filename = buildPresetExportFilename(preset, ts, sIdx);
      assert.equal(filename, `label_${preset.fileSlug}_sheet${sIdx + 1}_${ts}.png`);

      const canvas = createMockCanvas();
      const entries = sheets[sIdx].map((_, slotIndex) => ({
        slotIndex,
        cropSpec: { source: fakeSource, sx: 100, sy: 100, sw: 1000, sh: 1500 },
        rotationDeg: 0
      }));
      const rendered = renderPresetToCanvas(canvas, preset, entries, {
        showCutGuides: true
      });
      assert.ok(rendered);
      assert.equal(canvas.width, preset.widthPx);
      assert.equal(canvas.height, preset.heightPx);
      assert.equal(
        canvas.calls.filter((c) => c.op === 'drawImage').length,
        sheets[sIdx].length
      );
      assert.equal(
        canvas.calls.filter((c) => c.op === 'stroke').length,
        preset.slots === 2 ? 1 : 2
      );
    }
  }
});

test('manual crop edit on a sheet preset invalidates pre-edit thermal croppedCache entry on return to 4x6', () => {
  const originalDetection = {
    id: 'lbl-1',
    pageIndex: 0,
    pageWidth: 640,
    pageHeight: 828,
    boundingBox: [40, 60, 320, 480]
  };
  const editedDetection = {
    ...originalDetection,
    boundingBox: [75, 95, 290, 440],
    isManual: true
  };

  const preEditFp = buildCropGeometryFingerprint(originalDetection);
  const postEditFp = buildCropGeometryFingerprint(editedDetection);
  assert.notEqual(preEditFp, postEditFp);

  const croppedCache = new Map();
  const thermalParams = {
    rotationDeg: 0,
    fitMode: 'fit',
    thermalPreset: 'original',
    marginMm: 0,
    presetId: getPresetById('4x6').id
  };

  // Pre-edit 4x6 render is cached under detection.id
  croppedCache.set(
    originalDetection.id,
    createCropCacheEntry({
      url: 'blob:pre-edit-4x6',
      blob: new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' }),
      ...thermalParams,
      geometryFingerprint: preEditFp
    })
  );

  // Even before explicit deletion, geometryFingerprint prevents stale cache hit after manual edit
  assert.equal(
    getMatchingCroppedCacheEntry(croppedCache, editedDetection.id, {
      ...thermalParams,
      geometryFingerprint: postEditFp
    }),
    null
  );

  // Explicit cache eviction removes the stale entry completely
  croppedCache.delete(originalDetection.id);
  assert.equal(croppedCache.has(originalDetection.id), false);
});

test('App.jsx wires batch sheet PNG imposition in handleDownloadAll and queue-wide Auto-pack', () => {
  const appSource = fs.readFileSync(path.join(repoRoot, 'src/App.jsx'), 'utf8');

  // 1. handleDownloadAll branches on isSheetPreset and packs/renders/revokes sheets
  const dlAllStart = appSource.indexOf('const handleDownloadAll = async () =>');
  const dlSinglePdfStart = appSource.indexOf('const handleDownloadSinglePdf = async () =>');
  assert.ok(dlAllStart > 0 && dlSinglePdfStart > dlAllStart);
  const dlAllBlock = appSource.slice(dlAllStart, dlSinglePdfStart);
  assert.match(dlAllBlock, /const currentPreset = getPresetById\(presetIdRef\.current\)/);
  assert.match(dlAllBlock, /const isSheet = isSheetPreset\(currentPreset\)/);
  assert.match(dlAllBlock, /flattenReadySheetDetections\(readyEntries\)/);
  assert.match(dlAllBlock, /packDetectionsIntoSheets\(\s*sheetSourceDetections,\s*currentPreset\.slots\s*\)/);
  assert.match(dlAllBlock, /renderSheetBlobUrl\(\s*chunk,\s*currentPreset,\s*showCutGuidesRef\.current,\s*isStale\s*\)/);
  assert.match(dlAllBlock, /buildPresetExportFilename\(\s*currentPreset,\s*exportTimestamp,\s*sIdx\s*\)/);
  assert.match(dlAllBlock, /URL\.revokeObjectURL\(url\)/);
  assert.match(dlAllBlock, /markLabelsState\(downloadedEntries,\s*\{\s*downloaded:\s*true\s*\}\)/);

  // 2. Queue-wide Auto-pack in handlePresetSelect, handleAutoPackSelect, drawCroppedOutput, rerenderActiveCrop
  const presetSelectStart = appSource.indexOf('const handlePresetSelect = (nextPresetId) =>');
  const modeChangeStart = appSource.indexOf('const handleModeChange = (nextGroup) =>');
  assert.ok(presetSelectStart > 0 && modeChangeStart > presetSelectStart);
  const presetSelectBlock = appSource.slice(presetSelectStart, modeChangeStart);
  assert.match(presetSelectBlock, /collectReadyLabels\(queueRef\.current\)\.length > 1/);

  const autoPackStart = appSource.indexOf('const handleAutoPackSelect = () =>');
  const toggleCutStart = appSource.indexOf('const handleToggleCutGuides = () =>');
  assert.ok(autoPackStart > 0 && toggleCutStart > autoPackStart);
  const autoPackBlock = appSource.slice(autoPackStart, toggleCutStart);
  assert.match(autoPackBlock, /collectReadyLabels\(queueRef\.current\)\.length <= 1/);

  const drawStart = appSource.indexOf('const drawCroppedOutput = useCallback(');
  const offscreenStart = appSource.indexOf('const renderDetectionToOffscreenCanvas = useCallback(');
  assert.ok(drawStart > 0 && offscreenStart > drawStart);
  const drawBlock = appSource.slice(drawStart, offscreenStart);
  assert.match(drawBlock, /resolveAutoPackSheet\(queueRef\.current,/);

  const rerenderStart = appSource.indexOf('const rerenderActiveCrop = useCallback(');
  const rotateStart = appSource.indexOf('const handleRotate =');
  assert.ok(rerenderStart > 0 && rotateStart > rerenderStart);
  const rerenderBlock = appSource.slice(rerenderStart, rotateStart);
  assert.match(rerenderBlock, /resolveAutoPackSheet\(queueRef\.current,/);

  // 3. Derived labels and Auto-pack button reflect totalReadyLabels and queue-wide sheet index
  assert.match(appSource, /findActiveQueueSheetPosition\(flattenQueueReadyDetections\(queue\),/);
  assert.match(appSource, /sheetPlacement === 'auto' && isMultiLabelBatch/);
  assert.match(appSource, /Auto-pack \(\{Math\.min\(totalReadyLabels, activePreset\.slots\)\}\//);
});
