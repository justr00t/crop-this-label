import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  BUSY_DROP_NOTICE,
  buildMultiFileNotice,
  extractDroppedFiles,
  getDropOverlayCopy,
  hasFileDragPayload
} from '../src/utils/dragDrop.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

test('hasFileDragPayload matches file drags and rejects plain text drags', () => {
  assert.equal(hasFileDragPayload({ types: ['Files'] }), true);
  assert.equal(hasFileDragPayload({ types: ['text/plain', 'Files'] }), true);
  assert.equal(
    hasFileDragPayload({
      types: {
        contains: (value) => value === 'Files'
      }
    }),
    true
  );

  assert.equal(hasFileDragPayload({ types: ['text/plain', 'text/html'] }), false);
  assert.equal(hasFileDragPayload({ types: [] }), false);
  assert.equal(hasFileDragPayload(null), false);
  assert.equal(hasFileDragPayload(undefined), false);
});

test('extractDroppedFiles returns an array of files or empty array', () => {
  const fileA = { name: 'a.pdf' };
  const fileB = { name: 'b.png' };
  assert.deepEqual(extractDroppedFiles({ files: [fileA, fileB] }), [fileA, fileB]);
  assert.deepEqual(extractDroppedFiles({ files: [] }), []);
  assert.deepEqual(extractDroppedFiles(null), []);
});

test('buildMultiFileNotice formats singular and plural extra-file counts', () => {
  assert.equal(buildMultiFileNotice(1), '');
  assert.equal(
    buildMultiFileNotice(2),
    'One file runs at a time. Cropping the first file; 1 extra file was skipped.'
  );
  assert.equal(
    buildMultiFileNotice(3),
    'One file runs at a time. Cropping the first file; 2 extra files were skipped.'
  );
  assert.equal(
    buildMultiFileNotice(3, { queued: true }),
    'One file runs at a time. Queued the first file; 2 extra files were skipped.'
  );
});

test('getDropOverlayCopy adapts overlay messaging across all workbench states', () => {
  const success = getDropOverlayCopy('success');
  assert.match(success.heading, /replace/i);
  assert.match(success.footer, /Esc/i);

  const loading = getDropOverlayCopy('loading');
  assert.match(loading.heading, /queue/i);
  assert.match(loading.description, /loading/i);

  const processing = getDropOverlayCopy('processing');
  assert.match(processing.heading, /in progress/i);
  assert.match(processing.description, /Cancel/i);

  const error = getDropOverlayCopy('error');
  assert.match(error.heading, /try again/i);

  const ready = getDropOverlayCopy('ready');
  assert.match(ready.heading, /Drop a shipping label/i);

  assert.ok(BUSY_DROP_NOTICE.includes('Cancel'));
});

test('App.jsx attaches window drag-and-drop, blur, Escape, and pending queue while FileDropzone has no drag handlers', () => {
  const appSource = fs.readFileSync(path.join(repoRoot, 'src/App.jsx'), 'utf8');
  const dropzoneSource = fs.readFileSync(
    path.join(repoRoot, 'src/components/FileDropzone.jsx'),
    'utf8'
  );
  const appCss = fs.readFileSync(path.join(repoRoot, 'src/App.css'), 'utf8');

  assert.match(appSource, /window\.addEventListener\('dragenter'/);
  assert.match(appSource, /window\.addEventListener\('dragover'/);
  assert.match(appSource, /window\.addEventListener\('dragleave'/);
  assert.match(appSource, /window\.addEventListener\('drop'/);
  assert.match(appSource, /window\.addEventListener\('blur'/);
  assert.match(appSource, /window\.addEventListener\('keydown'/);
  assert.match(appSource, /dragDepthRef/);
  assert.match(appSource, /pendingFileRef/);
  assert.match(appSource, /<GlobalDropOverlay\s+isOpen=\{isDragging\}\s+status=\{status\}\s*\/>/);
  assert.match(appSource, /<IntakeNotice[\s\S]*onDismiss=/);

  assert.doesNotMatch(dropzoneSource, /onDragOver/);
  assert.doesNotMatch(dropzoneSource, /onDragLeave/);
  assert.doesNotMatch(dropzoneSource, /onDrop/);

  assert.match(appCss, /\.global-drop-overlay\s*\{[\s\S]*pointer-events:\s*none;/);
  assert.match(appCss, /\.global-drop-overlay\s+\*\s*\{[\s\S]*pointer-events:\s*none;/);
  assert.doesNotMatch(appCss, /#[0-9a-fA-F]{3,8}\b/);
  assert.doesNotMatch(appCss, /\brgba?\s*\(/);
});
