import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  MODEL_STARTUP_TIMEOUT_MS,
  MODEL_LOAD_ERROR_MESSAGE,
  DETECTOR_RUNTIME_ERROR_MESSAGE,
  isUploadBlockedStatus,
  isFatalWorkerError,
  formatDetectorError,
  resolvePdfCompletionOutcome
} from '../src/utils/modelLifecycle.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

test('isUploadBlockedStatus blocks uploads during processing and model-error only', () => {
  assert.equal(isUploadBlockedStatus('processing'), true);
  assert.equal(isUploadBlockedStatus('model-error'), true);
  assert.equal(isUploadBlockedStatus('ready'), false);
  assert.equal(isUploadBlockedStatus('success'), false);
  assert.equal(isUploadBlockedStatus('error'), false);
  assert.equal(isUploadBlockedStatus('loading'), false);
});

test('isFatalWorkerError identifies uninitialized session, init errors, timeouts, and worker crashes', () => {
  assert.equal(isFatalWorkerError(new Error('AI session not initialized.')), true);
  assert.equal(
    isFatalWorkerError(new Error('Label detection worker encountered an error.')),
    true
  );
  assert.equal(
    isFatalWorkerError(new Error('Timed out while initializing the label detection model.')),
    true
  );
  assert.equal(
    isFatalWorkerError(Object.assign(new Error('Custom'), { isInitError: true })),
    true
  );
  assert.equal(
    isFatalWorkerError(Object.assign(new Error('Custom'), { isFatalWorkerError: true })),
    true
  );
  assert.equal(isFatalWorkerError(new Error('Detection Error')), false);
  assert.equal(isFatalWorkerError(new Error('The uploaded PDF contains no pages.')), false);
});

test('formatDetectorError maps raw worker and model errors to plain user-facing copy with reload option', () => {
  const initHttpErr = formatDetectorError(
    Object.assign(new Error('Failed to load label detection model (HTTP 500).'), {
      isInitError: true
    })
  );
  assert.deepEqual(initHttpErr, MODEL_LOAD_ERROR_MESSAGE);

  const timeoutErr = formatDetectorError(
    new Error('Timed out while initializing the label detection model.')
  );
  assert.deepEqual(timeoutErr, MODEL_LOAD_ERROR_MESSAGE);

  const uninitErr = formatDetectorError(new Error('AI session not initialized.'));
  assert.deepEqual(uninitErr, DETECTOR_RUNTIME_ERROR_MESSAGE);
  assert.doesNotMatch(uninitErr.detail, /AI session not initialized/i);
  assert.equal(uninitErr.canReloadModel, true);

  const workerErr = formatDetectorError(
    Object.assign(new Error('Detection Error'), { isWorkerError: true })
  );
  assert.deepEqual(workerErr, DETECTOR_RUNTIME_ERROR_MESSAGE);
  assert.equal(workerErr.canReloadModel, true);

  const fileErr = formatDetectorError(
    new Error('The uploaded PDF contains no pages.')
  );
  assert.equal(fileErr.title, 'Could not process file');
  assert.equal(fileErr.detail, 'The uploaded PDF contains no pages.');
  assert.equal(fileErr.canReloadModel, false);
});

test('resolvePdfCompletionOutcome distinguishes all-page worker failures from valid zero-label PDFs', () => {
  const allFailed = resolvePdfCompletionOutcome({
    totalPages: 3,
    detectionsCount: 0,
    failedPages: 3,
    lastWorkerError: Object.assign(new Error('Detection Error'), {
      isWorkerError: true
    })
  });
  assert.equal(allFailed.kind, 'worker-error');
  assert.equal(allFailed.error.title, DETECTOR_RUNTIME_ERROR_MESSAGE.title);
  assert.equal(allFailed.error.canReloadModel, true);

  const validNoLabel = resolvePdfCompletionOutcome({
    totalPages: 2,
    detectionsCount: 0,
    failedPages: 0,
    lastWorkerError: null
  });
  assert.equal(validNoLabel.kind, 'no-label');

  const partialFailureWithDetection = resolvePdfCompletionOutcome({
    totalPages: 3,
    detectionsCount: 1,
    failedPages: 2,
    lastWorkerError: new Error('Detection Error')
  });
  assert.equal(partialFailureWithDetection.kind, 'success');
});

test('App.jsx mounts ready with background model warmup, exposes model-error retry UI, and index.css styles model-error', () => {
  const appSource = fs.readFileSync(path.join(repoRoot, 'src/App.jsx'), 'utf8');
  const cssSource = fs.readFileSync(path.join(repoRoot, 'src/index.css'), 'utf8');

  assert.ok(MODEL_STARTUP_TIMEOUT_MS >= 10000);
  assert.match(
    appSource,
    /const \[status, setStatus\] = useState\('ready'\)/,
    'App.jsx must start in ready status so upload controls are immediately interactive'
  );
  assert.match(
    appSource,
    /const \[modelStatus, setModelStatus\] = useState\('warming'\)/,
    'App.jsx must track background model warmup in a dedicated modelStatus state'
  );
  assert.match(
    appSource,
    /setStatus\('model-error'\)/,
    'App.jsx must transition to model-error when model startup fails'
  );
  assert.match(
    appSource,
    /Detector offline/,
    'App.jsx must show Detector offline header meta in model-error state'
  );
  assert.match(
    appSource,
    /Warming up detector\.\.\./,
    'App.jsx must show a non-blocking warmup indicator in intakeMeta while modelStatus is warming'
  );
  assert.match(
    appSource,
    /Retry Loading Model/,
    'App.jsx must render Retry Loading Model recovery action'
  );
  assert.match(
    appSource,
    /MODEL_STARTUP_TIMEOUT_MS/,
    'App.jsx must enforce a worker startup timeout'
  );
  assert.match(
    appSource,
    /isUploadBlockedStatus\(status\)/,
    'App.jsx must block uploads across processing and model-error states'
  );
  assert.match(
    cssSource,
    /\[data-state="model-error"\]\s+main\.workbench-shell/,
    'index.css must center Step 1 card in model-error state'
  );
  assert.match(
    cssSource,
    /\[data-state="model-error"\]\s+section\.zone-stage/,
    'index.css must hide Step 2 stage in model-error state'
  );
});

test('regression: startup does not block upload controls or early decoding on model initialization', () => {
  const appSource = fs.readFileSync(path.join(repoRoot, 'src/App.jsx'), 'utf8');

  assert.doesNotMatch(
    appSource,
    /useState\('loading'\)/,
    'App.jsx must not initialize workbench status to loading'
  );
  assert.doesNotMatch(
    appSource,
    /setStatus\('loading'\)/,
    'App.jsx must not force workbench status into loading during model initialization'
  );
  assert.doesNotMatch(
    appSource,
    /statusRef\.current === 'loading'/,
    'pumpQueue and handlers must not gate early decoding on loading status'
  );
  assert.equal(
    isUploadBlockedStatus('loading'),
    false,
    'isUploadBlockedStatus must not block uploads on loading'
  );
});
