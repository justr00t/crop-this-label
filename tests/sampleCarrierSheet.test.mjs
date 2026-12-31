import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  SAMPLE_SHEET_WIDTH,
  SAMPLE_SHEET_HEIGHT,
  SAMPLE_SHEET_FILENAME,
  SAMPLE_SHEET_COPY,
  drawSampleCarrierSheet,
  generateSampleCarrierSheetFile
} from '../src/utils/sampleCarrierSheet.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

// Minimal valid 1x1 PNG bytes for verifying Blob/File PNG encoding in Node tests
const MINIMAL_PNG_BYTES = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
  0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53, 0xde, 0x00, 0x00, 0x00,
  0x0c, 0x49, 0x44, 0x41, 0x54, 0x08, 0xd7, 0x63, 0xf8, 0xff, 0xff, 0x3f,
  0x00, 0x05, 0xfe, 0x02, 0xfe, 0xdc, 0xcc, 0x59, 0xe7, 0x00, 0x00, 0x00,
  0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82
]);

function createRecordingCanvas({ failToBlob = false } = {}) {
  const texts = [];
  const fillRects = [];
  const strokeRects = [];
  const recordedDimensions = { maxWidth: 0, maxHeight: 0 };

  const ctx = {
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    font: '',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    fillRect(x, y, w, h) {
      fillRects.push({ x, y, w, h, fillStyle: this.fillStyle });
    },
    strokeRect(x, y, w, h) {
      strokeRects.push({ x, y, w, h, strokeStyle: this.strokeStyle });
    },
    fillText(text, x, y) {
      texts.push({ text: String(text), x, y });
    },
    beginPath() {},
    moveTo() {},
    lineTo() {},
    stroke() {},
    save() {},
    restore() {},
    setLineDash() {}
  };

  let _width = 0;
  let _height = 0;

  const canvas = {
    get width() {
      return _width;
    },
    set width(value) {
      _width = value;
      if (value > recordedDimensions.maxWidth) {
        recordedDimensions.maxWidth = value;
      }
    },
    get height() {
      return _height;
    },
    set height(value) {
      _height = value;
      if (value > recordedDimensions.maxHeight) {
        recordedDimensions.maxHeight = value;
      }
    },
    getContext(type) {
      return type === '2d' ? ctx : null;
    },
    toBlob(callback, mimeType) {
      if (failToBlob) {
        callback(null);
        return;
      }
      callback(new Blob([MINIMAL_PNG_BYTES], { type: mimeType || 'image/png' }));
    }
  };

  return { canvas, ctx, texts, fillRects, strokeRects, recordedDimensions };
}

test('generateSampleCarrierSheetFile draws 1700x2200 sheet, returns non-empty PNG File, and releases canvas memory', async () => {
  const { canvas, texts, fillRects, strokeRects, recordedDimensions } =
    createRecordingCanvas();

  const file = await generateSampleCarrierSheetFile({
    createCanvas: () => canvas
  });

  assert.equal(SAMPLE_SHEET_WIDTH, 1700);
  assert.equal(SAMPLE_SHEET_HEIGHT, 2200);
  assert.equal(recordedDimensions.maxWidth, 1700);
  assert.equal(recordedDimensions.maxHeight, 2200);

  // Canvas dimensions must be released after generation to prevent memory leaks
  assert.equal(canvas.width, 0);
  assert.equal(canvas.height, 0);

  // Non-empty PNG File payload
  assert.equal(file.name, SAMPLE_SHEET_FILENAME);
  assert.equal(file.type, 'image/png');
  assert.ok(file.size > 0, 'Generated PNG File must be non-empty');
  const bytes = new Uint8Array(await file.arrayBuffer());
  assert.deepEqual(
    Array.from(bytes.slice(0, 8)),
    [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
    'Payload must begin with valid PNG signature'
  );

  // Must draw outer border box, barcode bars, and text
  assert.ok(strokeRects.length >= 3, 'Expected border box and indicia/route boxes');
  assert.ok(fillRects.length > 40, 'Expected high-contrast barcode bars to be drawn');
  assert.ok(texts.length >= 10, 'Expected sender, recipient, routing, and tracking text');
});

test('drawSampleCarrierSheet uses strictly fictional sender, recipient, and tracking strings', () => {
  const { ctx, texts } = createRecordingCanvas();
  drawSampleCarrierSheet(ctx, SAMPLE_SHEET_WIDTH, SAMPLE_SHEET_HEIGHT);

  const renderedText = texts.map((entry) => entry.text).join('\n');

  // Verify clearly marked fictional sender, recipient, routing header, and tracking placeholder
  assert.match(renderedText, /SAMPLE SENDER STUDIO/);
  assert.match(renderedText, /100 EXAMPLE WAY/);
  assert.match(renderedText, /SAMPLEVILLE, XX 00000/);
  assert.match(renderedText, /JORDAN SAMPLE/);
  assert.match(renderedText, /404 DEMO AVENUE/);
  assert.match(renderedText, /TESTBURG, XX 00001/);
  assert.match(renderedText, /SAMPLE PRIORITY PARCEL/);
  assert.match(renderedText, /NOT VALID FOR POSTAGE/);
  assert.match(renderedText, /0000 0000 0000 0000 0000 00/);

  // Ensure no valid carrier tracking patterns (UPS 1Z..., real USPS 9400/9205/etc.)
  assert.doesNotMatch(renderedText, /\b1Z[A-Z0-9]{16}\b/i);
  assert.doesNotMatch(renderedText, /\b9[234]\d{2}\s?\d{4}\s?\d{4}\s?\d{4}\s?\d{4}\s?\d{2}\b/);
  assert.equal(SAMPLE_SHEET_COPY.trackingNumber, '0000 0000 0000 0000 0000 00');
});

test('generateSampleCarrierSheetFile releases canvas dimensions even when toBlob fails', async () => {
  const { canvas } = createRecordingCanvas({ failToBlob: true });

  await assert.rejects(
    () => generateSampleCarrierSheetFile({ createCanvas: () => canvas }),
    /Could not encode sample carrier sheet PNG/
  );
  assert.equal(canvas.width, 0);
  assert.equal(canvas.height, 0);
});

test('App.jsx wires Load Sample Carrier Sheet in ready state through processFile and docs stay in sync', () => {
  const appSource = fs.readFileSync(path.join(repoRoot, 'src/App.jsx'), 'utf8');
  const readme = fs.readFileSync(path.join(repoRoot, 'README.md'), 'utf8');
  const journey = fs.readFileSync(path.join(repoRoot, 'JOURNEY.md'), 'utf8');

  assert.match(appSource, /generateSampleCarrierSheetFile/);
  assert.match(appSource, /Load Sample Carrier Sheet/);
  assert.match(appSource, /await processFile\(sampleFile\)/);
  assert.match(appSource, /disabled=\{status === 'processing' \|\| isGeneratingSample\}/);

  assert.match(readme, /Load Sample Carrier Sheet/);
  assert.match(journey, /Load Sample Carrier Sheet/);
  assert.doesNotMatch(journey, /no sample sheet clutter/i);
});
