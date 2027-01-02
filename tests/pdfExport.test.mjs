import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { PDFDocument } from 'pdf-lib';

import {
  LABEL_PDF_WIDTH_PT,
  LABEL_PDF_HEIGHT_PT,
  clearCanvas,
  canvasToPngBytes,
  createPdfFromSources,
  create4x6PdfFromSources,
  triggerPdfDownload
} from '../src/utils/pdfExport.js';
import { LABEL_PRESETS, getPresetById } from '../src/utils/labelPresets.js';
import { packDetectionsIntoSheets } from '../src/utils/sheetImposition.js';
import {
  buildLabelPdfFilename,
  buildBatchPdfFilename,
  planBatchExport,
  formatExportButtonLabels,
  formatSinglePdfExportAnnouncement,
  formatBatchPdfExportAnnouncement,
  formatExportToastMessage
} from '../src/utils/batchWorkflow.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

// Minimal valid 1x1 white PNG (67 bytes) for fast, deterministic lossless PNG embedding tests.
const SAMPLE_PNG_BYTES = Uint8Array.from(
  Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4//8/AAX+Av4N70a4AAAAAElFTkSuQmCC',
    'base64'
  )
);

function createMockCanvas(pngBytes = SAMPLE_PNG_BYTES, width = 1200, height = 1800) {
  return {
    width,
    height,
    toBlob(callback, mimeType) {
      assert.equal(mimeType, 'image/png');
      callback(new Blob([pngBytes], { type: 'image/png' }));
    }
  };
}

test('PDF page constants match 4x6 in at 72 pt/in (288 x 432 pt)', () => {
  assert.equal(LABEL_PDF_WIDTH_PT, 288);
  assert.equal(LABEL_PDF_HEIGHT_PT, 432);
});

test('single-label PDF export produces a 1-page PDF with MediaBox and CropBox [0, 0, 288, 432]', async () => {
  const mockCanvas = createMockCanvas();
  const pdfBytes = await create4x6PdfFromSources([mockCanvas]);

  assert.ok(pdfBytes instanceof Uint8Array);
  assert.ok(pdfBytes.byteLength > 100);

  const parsed = await PDFDocument.load(pdfBytes);
  assert.equal(parsed.getPageCount(), 1);

  const page = parsed.getPage(0);
  assert.deepEqual(page.getMediaBox(), { x: 0, y: 0, width: 288, height: 432 });
  assert.deepEqual(page.getCropBox(), { x: 0, y: 0, width: 288, height: 432 });
  assert.deepEqual(page.getSize(), { width: 288, height: 432 });

  // Non-temporary canvas (clearAfterEmbed not set) should remain intact
  assert.equal(mockCanvas.width, 1200);
  assert.equal(mockCanvas.height, 1800);
});

test('multi-page PDF export creates one 288x432 pt page per label and clears each temporary canvas sequentially', async () => {
  const lifecycleEvents = [];
  const tempCanvases = [];

  const producers = [1, 2, 3].map((idx) => async () => {
    // Verify previous temporary canvas was already cleared before creating the next one
    for (const prev of tempCanvases) {
      assert.equal(prev.width, 0, 'Previous temp canvas width must be cleared to 0');
      assert.equal(prev.height, 0, 'Previous temp canvas height must be cleared to 0');
    }

    const canvas = createMockCanvas(SAMPLE_PNG_BYTES, 1200, 1800);
    tempCanvases.push(canvas);
    lifecycleEvents.push(`render-${idx}`);
    return { canvas, clearAfterEmbed: true };
  });

  const pdfBytes = await create4x6PdfFromSources(producers);
  const parsed = await PDFDocument.load(pdfBytes);

  assert.equal(parsed.getPageCount(), 3);
  assert.deepEqual(lifecycleEvents, ['render-1', 'render-2', 'render-3']);

  for (let i = 0; i < 3; i++) {
    const page = parsed.getPage(i);
    assert.deepEqual(page.getMediaBox(), { x: 0, y: 0, width: 288, height: 432 });
    assert.deepEqual(page.getCropBox(), { x: 0, y: 0, width: 288, height: 432 });
    assert.equal(tempCanvases[i].width, 0);
    assert.equal(tempCanvases[i].height, 0);
  }
});

test('create4x6PdfFromSources clears temporary canvas even when encoding fails', async () => {
  const brokenCanvas = {
    width: 1200,
    height: 1800,
    toBlob(callback) {
      callback(null);
    }
  };

  await assert.rejects(
    () =>
      create4x6PdfFromSources([
        async () => ({ canvas: brokenCanvas, clearAfterEmbed: true })
      ]),
    /Failed to encode canvas to PNG/
  );

  assert.equal(brokenCanvas.width, 0);
  assert.equal(brokenCanvas.height, 0);
});

test('canvasToPngBytes supports OffscreenCanvas.convertToBlob and clearCanvas resets dimensions', async () => {
  const offscreen = {
    width: 1200,
    height: 1800,
    async convertToBlob({ type }) {
      assert.equal(type, 'image/png');
      return new Blob([SAMPLE_PNG_BYTES], { type: 'image/png' });
    }
  };

  const bytes = await canvasToPngBytes(offscreen);
  assert.deepEqual(bytes, SAMPLE_PNG_BYTES);

  clearCanvas(offscreen);
  assert.equal(offscreen.width, 0);
  assert.equal(offscreen.height, 0);
});

test('triggerPdfDownload downloads via temporary blob URL and revokes it', () => {
  const createdBlobs = [];
  const revokedUrls = [];
  const clickedLinks = [];
  let scheduledCallback = null;

  const url = triggerPdfDownload(new Uint8Array([37, 80, 68, 70]), 'label_4x6.pdf', {
    createObjectURL(blob) {
      createdBlobs.push(blob);
      return 'blob:https://cropthislabel.com/test-pdf-url';
    },
    revokeObjectURL(targetUrl) {
      revokedUrls.push(targetUrl);
    },
    createLink() {
      const link = {
        href: '',
        download: '',
        click() {
          clickedLinks.push({ href: this.href, download: this.download });
        }
      };
      return link;
    },
    scheduleRevoke(fn) {
      scheduledCallback = fn;
    }
  });

  assert.equal(url, 'blob:https://cropthislabel.com/test-pdf-url');
  assert.equal(createdBlobs.length, 1);
  assert.equal(createdBlobs[0].type, 'application/pdf');
  assert.deepEqual(clickedLinks, [
    {
      href: 'blob:https://cropthislabel.com/test-pdf-url',
      download: 'label_4x6.pdf'
    }
  ]);

  assert.equal(typeof scheduledCallback, 'function');
  assert.equal(revokedUrls.length, 0);
  scheduledCallback();
  assert.deepEqual(revokedUrls, ['blob:https://cropthislabel.com/test-pdf-url']);
});

test('PDF filename builders sanitize names and include active preset slug and sheet counts', () => {
  assert.equal(
    buildLabelPdfFilename('orders-batch.pdf', 3, 2),
    'orders-batch_p3_label2_4x6.pdf'
  );
  assert.equal(
    buildLabelPdfFilename('orders-batch.pdf', 3, 2, '4x6.75'),
    'orders-batch_p3_label2_4x6-75-doctab.pdf'
  );
  assert.equal(
    buildLabelPdfFilename('orders-batch.pdf', 1, 1, getPresetById('a6')),
    'orders-batch_p1_label1_a6.pdf'
  );
  assert.equal(
    buildLabelPdfFilename('Waiting for file', 1, 1, 'letter-4up'),
    'label_p1_label1_letter-4up.pdf'
  );

  // Thermal batch PDF filenames include label count and preset slug
  assert.equal(
    buildBatchPdfFilename('USPS Batch (Oct 2026) #4!.PDF', 5),
    'USPS-Batch-Oct-2026-4_5_labels_4x6.pdf'
  );
  assert.equal(
    buildBatchPdfFilename('USPS Batch (Oct 2026) #4!.PDF', 5, '4x4'),
    'USPS-Batch-Oct-2026-4_5_labels_4x4.pdf'
  );
  assert.equal(
    buildBatchPdfFilename('USPS Batch (Oct 2026) #4!.PDF', 3, 'a6'),
    'USPS-Batch-Oct-2026-4_3_labels_a6.pdf'
  );

  // Desktop sheet batch PDF filenames include packed sheet count and preset slug
  assert.equal(
    buildBatchPdfFilename('USPS Batch (Oct 2026) #4!.PDF', 5, 'letter-4up'),
    'USPS-Batch-Oct-2026-4_2_sheets_letter-4up.pdf'
  );
  assert.equal(
    buildBatchPdfFilename('orders.pdf', 2, getPresetById('a4-2up'), 1),
    'orders_1_sheet_a4-2up.pdf'
  );
  assert.equal(
    buildBatchPdfFilename('orders.pdf', 5, 'letter-2up'),
    'orders_3_sheets_letter-2up.pdf'
  );
  assert.equal(
    buildBatchPdfFilename('orders.pdf', 9, 'a4-4up'),
    'orders_3_sheets_a4-4up.pdf'
  );
});

test('planBatchExport, formatExportButtonLabels, and announcement helpers adapt to thermal and sheet presets', () => {
  const detections = [{ id: 'd1' }, { id: 'd2' }, { id: 'd3' }, { id: 'd4' }, { id: 'd5' }];

  const thermalPlan = planBatchExport(detections, 'a6');
  assert.equal(thermalPlan.isSheet, false);
  assert.equal(thermalPlan.labelCount, 5);
  assert.equal(thermalPlan.pageCount, 5);
  assert.equal(thermalPlan.sheetCount, 0);
  assert.equal(thermalPlan.sheets.length, 5);

  const sheetPlan = planBatchExport(detections, 'letter-4up');
  assert.equal(sheetPlan.isSheet, true);
  assert.equal(sheetPlan.labelCount, 5);
  assert.equal(sheetPlan.pageCount, 2);
  assert.equal(sheetPlan.sheetCount, 2);
  assert.equal(sheetPlan.slotsPerSheet, 4);
  assert.deepEqual(
    sheetPlan.sheets.map((chunk) => chunk.length),
    [4, 1]
  );

  assert.deepEqual(
    formatExportButtonLabels('a6', { totalReadyLabels: 5, totalPackedSheets: 1 }),
    {
      singlePdf: 'Download A6 PDF',
      singlePng: 'Download A6 PNG',
      singlePrint: 'Print A6 Label',
      batchPdf: 'Download All (PDF)',
      batchPng: 'Download All PNGs',
      batchPrint: 'Print All (5)'
    }
  );

  assert.deepEqual(
    formatExportButtonLabels('letter-4up', { totalReadyLabels: 5, totalPackedSheets: 2 }),
    {
      singlePdf: 'Download Letter 4-up PDF',
      singlePng: 'Download Letter 4-up PNG',
      singlePrint: 'Print Letter 4-up',
      batchPdf: 'Download All (PDF · 2 Sheets)',
      batchPng: 'Download All PNGs (2 Sheets)',
      batchPrint: 'Print All (2 Sheets)'
    }
  );

  assert.equal(
    formatSinglePdfExportAnnouncement('a6'),
    'Downloaded A6 PDF label.'
  );
  assert.equal(
    formatSinglePdfExportAnnouncement('letter-4up'),
    'Downloaded Letter 4-up PDF sheet.'
  );
  assert.equal(
    formatSinglePdfExportAnnouncement('4x4', { isError: true }),
    'Could not generate 4×4 PDF label.'
  );

  assert.equal(
    formatBatchPdfExportAnnouncement('4x6.75', { labelCount: 3 }),
    'Downloaded 3 labels in one 4×6.75 PDF file.'
  );
  assert.equal(
    formatBatchPdfExportAnnouncement('letter-4up', { labelCount: 5, sheetCount: 2 }),
    'Downloaded 5 labels across 2 Letter 4-up sheets in one PDF file.'
  );
  assert.equal(
    formatBatchPdfExportAnnouncement('a4-2up', { labelCount: 2, sheetCount: 1 }),
    'Downloaded 2 labels across 1 A4 2-up sheet in one PDF file.'
  );
  assert.equal(
    formatBatchPdfExportAnnouncement('a4-4up', { isError: true }),
    'Could not generate multi-page A4 4-up PDF.'
  );

  assert.equal(
    formatExportToastMessage('download', 'a6', 1),
    'A6 label downloaded.'
  );
  assert.equal(
    formatExportToastMessage('download', 'letter-4up', 2),
    '2 Letter 4-up sheets downloaded.'
  );
  assert.equal(
    formatExportToastMessage('print', '4x4', 1),
    '4×4 label sent to printer.'
  );
});

// Minimal valid 2x1 PNG so tests can distinguish page content order inside a generated PDF.
const SAMPLE_PNG_2X1_BYTES = Uint8Array.from(
  Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAAD0lEQVR4nGP4//8/AwAI/AL+p5qgoAAAAABJRU5ErkJggg==',
    'base64'
  )
);

test('pipelined create4x6PdfFromSources overlaps encoding with bounded concurrency, preserves strict page order, and yields between pages', async () => {
  const pngByIndex = [SAMPLE_PNG_BYTES, SAMPLE_PNG_2X1_BYTES, SAMPLE_PNG_BYTES, SAMPLE_PNG_2X1_BYTES];
  const delaysMs = [35, 5, 25, 5]; // Index 1 and 3 resolve much faster than 0 and 2
  const tempCanvases = [];
  let activeCount = 0;
  let peakActiveCount = 0;
  let activeLiveCanvases = 0;
  let peakLiveCanvases = 0;
  let timerCallbacksDuringExport = 0;

  const producers = pngByIndex.map((pngBytes, idx) => async () => {
    activeCount += 1;
    peakActiveCount = Math.max(peakActiveCount, activeCount);

    const canvas = {
      width: 1200,
      height: 1800,
      toBlob(callback, mimeType) {
        assert.equal(mimeType, 'image/png');
        activeLiveCanvases += 1;
        peakLiveCanvases = Math.max(peakLiveCanvases, activeLiveCanvases);
        setTimeout(() => {
          activeLiveCanvases -= 1;
          activeCount -= 1;
          callback(new Blob([pngBytes], { type: 'image/png' }));
        }, delaysMs[idx]);
      }
    };
    tempCanvases.push(canvas);
    return { canvas, clearAfterEmbed: true };
  });

  // Schedule a macrotask timer to verify yieldBetweenPages lets macrotasks run between pages
  let keepPinging = true;
  const ping = () => {
    if (!keepPinging) return;
    timerCallbacksDuringExport += 1;
    setTimeout(ping, 0);
  };
  setTimeout(ping, 0);

  let pdfBytes;
  try {
    pdfBytes = await create4x6PdfFromSources(producers, {
      concurrency: 2,
      yieldBetweenPages: true
    });
  } finally {
    keepPinging = false;
  }

  assert.equal(peakActiveCount, 2, 'Should overlap up to concurrency=2 producers');
  assert.ok(peakLiveCanvases <= 2, `Peak live canvases ${peakLiveCanvases} must not exceed concurrency=2`);
  assert.ok(timerCallbacksDuringExport >= 1, 'yieldBetweenPages should allow event-loop macrotasks to run');

  for (const canvas of tempCanvases) {
    assert.equal(canvas.width, 0, 'Every temporary canvas must be cleared');
    assert.equal(canvas.height, 0, 'Every temporary canvas must be cleared');
  }

  const parsed = await PDFDocument.load(pdfBytes);
  assert.equal(parsed.getPageCount(), 4);

  // Verify strict input index order by checking each page's embedded XObject image width (1, 2, 1, 2)
  const embeddedWidths = [];
  for (let i = 0; i < 4; i += 1) {
    const page = parsed.getPage(i);
    assert.deepEqual(page.getMediaBox(), { x: 0, y: 0, width: 288, height: 432 });
    assert.deepEqual(page.getCropBox(), { x: 0, y: 0, width: 288, height: 432 });
    const resources = page.node.Resources();
    const xObject = resources.lookup(parsed.context.obj('XObject'));
    const ref = xObject.entries()[0][1];
    const imageStream = parsed.context.lookup(ref);
    embeddedWidths.push(imageStream.dict.get(parsed.context.obj('Width')).asNumber());
  }
  assert.deepEqual(embeddedWidths, [1, 2, 1, 2], 'Embedded pages must match strict input order');
});

test('pipelined create4x6PdfFromSources clears all in-flight temporary canvases when one label fails', async () => {
  const canvases = [];

  const producers = [
    async () => {
      const canvas = {
        width: 1200,
        height: 1800,
        toBlob(callback) {
          setTimeout(() => callback(null), 10);
        }
      };
      canvases.push(canvas);
      return { canvas, clearAfterEmbed: true };
    },
    async () => {
      const canvas = {
        width: 1200,
        height: 1800,
        toBlob(callback) {
          setTimeout(() => callback(new Blob([SAMPLE_PNG_BYTES], { type: 'image/png' })), 25);
        }
      };
      canvases.push(canvas);
      return { canvas, clearAfterEmbed: true };
    },
    async () => {
      assert.fail('Producer 2 should not start after producer 0 fails');
    }
  ];

  await assert.rejects(
    () => create4x6PdfFromSources(producers, { concurrency: 2, yieldBetweenPages: true }),
    /Failed to encode canvas to PNG/
  );

  assert.equal(canvases.length, 2);
  for (const canvas of canvases) {
    assert.equal(canvas.width, 0);
    assert.equal(canvas.height, 0);
  }
});

test('create4x6PdfFromSources embeds cached PNG Blobs directly and invokes onPngEncoded for canvases', async () => {
  const cachedBlob = new Blob([SAMPLE_PNG_BYTES], { type: 'image/png' });
  let encodedByteLength = 0;
  const mockCanvas = createMockCanvas(SAMPLE_PNG_2X1_BYTES);

  const pdfBytes = await create4x6PdfFromSources(
    [
      async () => cachedBlob,
      async () => ({
        canvas: mockCanvas,
        clearAfterEmbed: true,
        onPngEncoded(bytes) {
          encodedByteLength = bytes.byteLength;
        }
      })
    ],
    { concurrency: 2, yieldBetweenPages: false }
  );

  const parsed = await PDFDocument.load(pdfBytes);
  assert.equal(parsed.getPageCount(), 2);
  assert.equal(encodedByteLength, SAMPLE_PNG_2X1_BYTES.byteLength);
  assert.equal(mockCanvas.width, 0);
  assert.equal(mockCanvas.height, 0);
});

test('createPdfFromSources produces exact MediaBox, CropBox, and page size for all 8 presets', async () => {
  const expectedByPresetId = {
    '4x6': { widthPt: 288, heightPt: 432 },
    '4x6.75': { widthPt: 288, heightPt: 486 },
    '4x4': { widthPt: 288, heightPt: 288 },
    a6: { widthPt: 283.46, heightPt: 425.2 },
    'letter-2up': { widthPt: 612, heightPt: 792 },
    'letter-4up': { widthPt: 612, heightPt: 792 },
    'a4-2up': { widthPt: 595.28, heightPt: 841.89 },
    'a4-4up': { widthPt: 595.28, heightPt: 841.89 }
  };

  assert.equal(LABEL_PRESETS.length, 8);

  for (const preset of LABEL_PRESETS) {
    const expected = expectedByPresetId[preset.id];
    assert.ok(expected, `Missing expected point dimensions for ${preset.id}`);
    assert.equal(preset.widthPt, expected.widthPt);
    assert.equal(preset.heightPt, expected.heightPt);

    const mockCanvas = createMockCanvas(SAMPLE_PNG_BYTES, preset.widthPx, preset.heightPx);
    const pdfBytes = await createPdfFromSources([mockCanvas], {
      widthPt: preset.widthPt,
      heightPt: preset.heightPt
    });

    const parsed = await PDFDocument.load(pdfBytes);
    assert.equal(parsed.getPageCount(), 1);
    const page = parsed.getPage(0);

    const mediaBox = page.getMediaBox();
    const cropBox = page.getCropBox();
    const size = page.getSize();

    assert.equal(mediaBox.x, 0);
    assert.equal(mediaBox.y, 0);
    assert.ok(Math.abs(mediaBox.width - expected.widthPt) < 1e-4, `${preset.id} MediaBox width`);
    assert.ok(Math.abs(mediaBox.height - expected.heightPt) < 1e-4, `${preset.id} MediaBox height`);
    assert.ok(Math.abs(cropBox.width - expected.widthPt) < 1e-4, `${preset.id} CropBox width`);
    assert.ok(Math.abs(cropBox.height - expected.heightPt) < 1e-4, `${preset.id} CropBox height`);
    assert.ok(Math.abs(size.width - expected.widthPt) < 1e-4, `${preset.id} page width`);
    assert.ok(Math.abs(size.height - expected.heightPt) < 1e-4, `${preset.id} page height`);

    // Zero aspect distortion relative to calibrated 300 DPI preset canvas
    const canvasAspect = preset.widthPx / preset.heightPx;
    const pdfAspect = mediaBox.width / mediaBox.height;
    assert.ok(
      Math.abs(pdfAspect - canvasAspect) / canvasAspect < 0.002,
      `${preset.id} PDF aspect ${pdfAspect} drifted from canvas aspect ${canvasAspect}`
    );
  }
});

test('batch PDF export on 2-up and 4-up sheet presets packs labels per page at Letter/A4 dimensions and clears temporary canvases sequentially', async () => {
  for (const presetId of ['letter-2up', 'a4-4up']) {
    const preset = getPresetById(presetId);
    const detections = [{ id: 'd1' }, { id: 'd2' }, { id: 'd3' }, { id: 'd4' }, { id: 'd5' }];
    const sheets = packDetectionsIntoSheets(detections, preset.slots);
    const tempCanvases = [];

    const producers = sheets.map(() => async () => {
      for (const prev of tempCanvases) {
        assert.equal(prev.width, 0, 'Previous sheet temp canvas width must be cleared');
        assert.equal(prev.height, 0, 'Previous sheet temp canvas height must be cleared');
      }
      const canvas = createMockCanvas(SAMPLE_PNG_BYTES, preset.widthPx, preset.heightPx);
      tempCanvases.push(canvas);
      return { canvas, clearAfterEmbed: true };
    });

    const pdfBytes = await createPdfFromSources(producers, {
      widthPt: preset.widthPt,
      heightPt: preset.heightPt,
      concurrency: 1,
      yieldBetweenPages: true
    });

    const parsed = await PDFDocument.load(pdfBytes);
    assert.equal(parsed.getPageCount(), sheets.length);

    for (let i = 0; i < sheets.length; i += 1) {
      const page = parsed.getPage(i);
      assert.ok(Math.abs(page.getMediaBox().width - preset.widthPt) < 1e-4);
      assert.ok(Math.abs(page.getMediaBox().height - preset.heightPt) < 1e-4);
      assert.ok(Math.abs(page.getCropBox().width - preset.widthPt) < 1e-4);
      assert.ok(Math.abs(page.getCropBox().height - preset.heightPt) < 1e-4);
      assert.equal(tempCanvases[i].width, 0);
      assert.equal(tempCanvases[i].height, 0);
    }
  }
});

test('App.jsx exposes preset-aware PDF/PNG/Print export actions and avoids object/embed tags', () => {
  const appSource = fs.readFileSync(path.join(repoRoot, 'src/App.jsx'), 'utf8');

  assert.match(appSource, /formatExportButtonLabels\(activePreset,/);
  assert.match(appSource, /exportLabels\.batchPdf/);
  assert.match(appSource, /exportLabels\.singlePdf/);
  assert.match(appSource, /exportLabels\.singlePng/);
  assert.match(appSource, /exportLabels\.batchPng/);
  assert.match(appSource, /exportLabels\.batchPrint/);
  assert.match(appSource, /exportLabels\.singlePrint/);
  assert.match(appSource, /Generating PDF…/);
  assert.match(appSource, /planBatchExport\(sheetSourceDetections,\s*currentPreset\)/);
  assert.match(appSource, /formatSinglePdfExportAnnouncement\(currentPreset\)/);
  assert.match(appSource, /formatBatchPdfExportAnnouncement\(currentPreset,/);
  assert.match(appSource, /sortDetections\(allDetections,\s*'page'\)/);
  assert.match(
    appSource,
    /createPdfFromSources\(\s*sources,\s*\{\s*widthPt:\s*currentPreset\.widthPt,\s*heightPt:\s*currentPreset\.heightPt,\s*concurrency:\s*isSheet\s*\?\s*1\s*:\s*2,\s*yieldBetweenPages:\s*true\s*\}\s*\)/
  );
  assert.doesNotMatch(appSource, /Download 4×6 PDF/);
  assert.doesNotMatch(appSource, /Download 4×6 PNG/);
  assert.doesNotMatch(appSource, /Print 4×6 Label/);
  assert.doesNotMatch(appSource, /<object\b|<embed\b/i);
});
