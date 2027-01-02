import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  MAX_QUEUE_FILES,
  MAX_FILE_SIZE_BYTES,
  QUEUE_STATUS,
  validateUploadedFile,
  enqueueFiles,
  buildQueueOverflowNotice,
  getQueueSummary,
  collectReadyLabels
} from '../src/utils/intakeQueue.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

test('validateUploadedFile accepts valid PDF/images and rejects empty, oversized, or unsupported files', () => {
  assert.deepEqual(
    validateUploadedFile({ name: 'usps.pdf', size: 1024, type: 'application/pdf' }),
    { ok: true, isPdf: true }
  );
  assert.deepEqual(
    validateUploadedFile({ name: 'ups.png', size: 2048, type: 'image/png' }),
    { ok: true, isPdf: false }
  );
  assert.deepEqual(
    validateUploadedFile({ name: 'fedex.webp', size: 2048, type: '' }),
    { ok: true, isPdf: false }
  );

  const emptyRes = validateUploadedFile({
    name: 'empty.pdf',
    size: 0,
    type: 'application/pdf'
  });
  assert.equal(emptyRes.ok, false);
  assert.equal(emptyRes.title, 'Empty file');

  const bigRes = validateUploadedFile({
    name: 'huge.pdf',
    size: MAX_FILE_SIZE_BYTES + 1,
    type: 'application/pdf'
  });
  assert.equal(bigRes.ok, false);
  assert.equal(bigRes.title, 'File too large');

  const badTypeRes = validateUploadedFile({
    name: 'notes.txt',
    size: 120,
    type: 'text/plain'
  });
  assert.equal(badTypeRes.ok, false);
  assert.equal(badTypeRes.title, 'Unsupported file type');
});

test('enqueueFiles marks invalid siblings with per-item error while queuing valid files', () => {
  let seq = 0;
  const files = [
    { name: 'label-1.pdf', size: 4096, type: 'application/pdf' },
    { name: 'broken-empty.png', size: 0, type: 'image/png' },
    { name: 'label-2.png', size: 8192, type: 'image/png' }
  ];

  const { nextQueue, addedEntries, overflowCount } = enqueueFiles(
    [],
    files,
    () => `q-${++seq}`
  );

  assert.equal(overflowCount, 0);
  assert.equal(addedEntries.length, 3);
  assert.equal(nextQueue.length, 3);

  assert.equal(nextQueue[0].status, QUEUE_STATUS.QUEUED);
  assert.equal(nextQueue[0].isPdf, true);
  assert.equal(nextQueue[0].error, null);

  assert.equal(nextQueue[1].status, QUEUE_STATUS.ERROR);
  assert.equal(nextQueue[1].error.title, 'Empty file');

  assert.equal(nextQueue[2].status, QUEUE_STATUS.QUEUED);
  assert.equal(nextQueue[2].isPdf, false);
  assert.equal(nextQueue[2].error, null);
});

test('enqueueFiles enforces MAX_QUEUE_FILES cap and builds overflow notice', () => {
  let seq = 0;
  const files = Array.from({ length: MAX_QUEUE_FILES + 3 }, (_, idx) => ({
    name: `label-${idx + 1}.png`,
    size: 1024,
    type: 'image/png'
  }));

  const { nextQueue, addedEntries, overflowCount } = enqueueFiles(
    [],
    files,
    () => `q-${++seq}`
  );

  assert.equal(nextQueue.length, MAX_QUEUE_FILES);
  assert.equal(addedEntries.length, MAX_QUEUE_FILES);
  assert.equal(overflowCount, 3);
  assert.equal(
    buildQueueOverflowNotice(overflowCount),
    `Queue limit is ${MAX_QUEUE_FILES} files. 3 extra files were skipped.`
  );
  assert.equal(
    buildQueueOverflowNotice(1),
    `Queue limit is ${MAX_QUEUE_FILES} files. 1 extra file was skipped.`
  );
  assert.equal(buildQueueOverflowNotice(0), '');
});

test('getQueueSummary and collectReadyLabels aggregate labels across multiple ready queue entries', () => {
  const queue = [
    {
      id: 'q-1',
      name: 'usps-batch.pdf',
      status: QUEUE_STATUS.READY,
      detections: [
        { id: 'd-1', pageNum: 1 },
        { id: 'd-2', pageNum: 2 }
      ]
    },
    {
      id: 'q-2',
      name: 'bad.pdf',
      status: QUEUE_STATUS.ERROR,
      detections: []
    },
    {
      id: 'q-3',
      name: 'ups-single.png',
      status: QUEUE_STATUS.READY,
      detections: [{ id: 'd-3', pageNum: 1 }]
    },
    {
      id: 'q-4',
      name: 'fedex.pdf',
      status: QUEUE_STATUS.QUEUED,
      detections: []
    }
  ];

  assert.deepEqual(getQueueSummary(queue), {
    totalFiles: 4,
    readyFiles: 2,
    scanningFiles: 0,
    queuedFiles: 1,
    errorFiles: 1,
    totalReadyLabels: 3
  });

  const flattened = collectReadyLabels(queue);
  assert.equal(flattened.length, 3);
  assert.deepEqual(
    flattened.map((entry) => ({
      file: entry.queueItem.name,
      id: entry.detection.id,
      perFileIndex: entry.perFileIndex,
      globalIndex: entry.globalIndex
    })),
    [
      { file: 'usps-batch.pdf', id: 'd-1', perFileIndex: 1, globalIndex: 1 },
      { file: 'usps-batch.pdf', id: 'd-2', perFileIndex: 2, globalIndex: 2 },
      { file: 'ups-single.png', id: 'd-3', perFileIndex: 1, globalIndex: 3 }
    ]
  );
});

test('App.jsx enables multi-file input, mounts IntakeQueueStrip, and exposes thermal tuning and batch PNG export', () => {
  const appSource = fs.readFileSync(path.join(repoRoot, 'src/App.jsx'), 'utf8');
  const batchWorkflowSource = fs.readFileSync(
    path.join(repoRoot, 'src/utils/batchWorkflow.js'),
    'utf8'
  );
  assert.match(appSource, /<input[\s\S]*?type="file"[\s\S]*?\bmultiple\b/);
  assert.match(appSource, /<IntakeQueueStrip[\s\S]*?onRemoveItem=\{handleRemoveQueueItem\}/);
  assert.match(appSource, /exportLabels\.batchPng/);
  assert.match(batchWorkflowSource, /Download All PNGs/);
  assert.match(appSource, /Crisp Barcode/);
  assert.match(appSource, /B&W Threshold/);
  assert.match(appSource, /releaseQueueItemResources/);
  assert.match(appSource, /existingPdf\.destroy\(\)/);
});
