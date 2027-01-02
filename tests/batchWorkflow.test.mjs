import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  PDF_PAGE_BATCH_SIZE,
  sortDetections,
  findBestMatchId,
  sanitizeBaseFilename,
  buildLabelFilename,
  getBatchProgressSummary
} from '../src/utils/batchWorkflow.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

test('PDF_PAGE_BATCH_SIZE is 20', () => {
  assert.equal(PDF_PAGE_BATCH_SIZE, 20);
});

test('sortDetections defaults to ascending page order, then top-to-bottom y, then descending confidence', () => {
  const input = [
    { id: 'p3', pageNum: 3, boundingBox: [10, 100, 200, 300], confidence: 0.99 },
    { id: 'p1-bottom', pageNum: 1, boundingBox: [10, 400, 200, 300], confidence: 0.95 },
    { id: 'p1-top-low', pageNum: 1, boundingBox: [10, 50, 200, 300], confidence: 0.80 },
    { id: 'p1-top-high', pageNum: 1, boundingBox: [10, 50, 200, 300], confidence: 0.92 },
    { id: 'p2', pageNum: 2, boundingBox: [10, 100, 200, 300], confidence: 0.88 }
  ];

  const byPage = sortDetections(input, 'page');
  assert.deepEqual(
    byPage.map((d) => d.id),
    ['p1-top-high', 'p1-top-low', 'p1-bottom', 'p2', 'p3']
  );

  // Does not mutate input array
  assert.equal(input[0].id, 'p3');
});

test('sortDetections orders by descending confidence when sortMode is confidence', () => {
  const input = [
    { id: 'p1', pageNum: 1, boundingBox: [10, 100, 200, 300], confidence: 0.82 },
    { id: 'p3', pageNum: 3, boundingBox: [10, 100, 200, 300], confidence: 0.99 },
    { id: 'p2', pageNum: 2, boundingBox: [10, 100, 200, 300], confidence: 0.94 }
  ];

  const byConfidence = sortDetections(input, 'confidence');
  assert.deepEqual(
    byConfidence.map((d) => d.id),
    ['p3', 'p2', 'p1']
  );
});

test('findBestMatchId returns highest-confidence detection id regardless of array order', () => {
  const items = [
    { id: 'a', confidence: 0.91 },
    { id: 'b', confidence: 0.98 },
    { id: 'c', confidence: 0.85 }
  ];
  assert.equal(findBestMatchId(items), 'b');
  assert.equal(findBestMatchId([]), null);
});

test('sanitizeBaseFilename and buildLabelFilename produce sanitized descriptive PNG names', () => {
  assert.equal(
    buildLabelFilename('orders-batch.pdf', 3, 1),
    'orders-batch_p3_label1.png'
  );
  assert.equal(
    buildLabelFilename('orders-batch.pdf', 2, 2),
    'orders-batch_p2_label2.png'
  );
  assert.equal(
    buildLabelFilename('USPS Batch (Oct 2026) #4!.PDF', 12, 4),
    'USPS-Batch-Oct-2026-4_p12_label4.png'
  );
  assert.equal(
    buildLabelFilename('Waiting for file', 1, 1),
    'label_p1_label1.png'
  );
  assert.equal(
    buildLabelFilename('orders-batch.pdf', 3, 1, 'a6'),
    'orders-batch_p3_label1_a6.png'
  );
  assert.equal(
    buildLabelFilename('orders-batch.pdf', 1, 2, '4x6.75'),
    'orders-batch_p1_label2_4x6-75-doctab.png'
  );
  assert.equal(sanitizeBaseFilename('   '), 'label');
  assert.equal(sanitizeBaseFilename('path/to/my_label.png'), 'my_label');
});

test('getBatchProgressSummary counts printed and saved labels accurately', () => {
  const detections = [{ id: 'l1' }, { id: 'l2' }, { id: 'l3' }, { id: 'l4' }];
  const state = {
    l1: { rotationDeg: 0, printed: true, downloaded: false },
    l2: { rotationDeg: 90, printed: false, downloaded: true },
    l3: { rotationDeg: 180, printed: true, downloaded: true }
  };
  assert.deepEqual(getBatchProgressSummary(detections, state), {
    total: 4,
    printedCount: 2,
    savedCount: 2
  });
});

test('App.css includes multi-page 4x6 CSS page breaks for same-document batch printing', () => {
  const appCss = fs.readFileSync(path.join(repoRoot, 'src/App.css'), 'utf8');
  const printBlock = appCss.slice(appCss.indexOf('@media print'));
  assert.match(printBlock, /\.print-page\s*\{[^}]*width:\s*4in;[^}]*height:\s*6in;/);
  assert.match(printBlock, /page-break-after:\s*always;\s*break-after:\s*page;/);
  assert.match(
    printBlock,
    /\.print-page:last-child\s*\{\s*page-break-after:\s*auto;\s*break-after:\s*auto;\s*\}/
  );
});

test('index.html FAQ mentions chunked 20-page scanning for large PDFs', () => {
  const html = fs.readFileSync(path.join(repoRoot, 'index.html'), 'utf8');
  assert.match(html, /20-page chunks/i);
  assert.match(html, /Scan Next 20 Pages/);
});
