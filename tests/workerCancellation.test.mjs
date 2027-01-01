import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { createInferenceQueue } from '../src/workers/inferenceQueue.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

test('createInferenceQueue evicts queued jobs with runId < minValidRunId and skips them (regression)', async () => {
  const firstPageGate = createDeferred();
  const executed = [];
  const posted = [];
  const disposedTensors = [];

  const queue = createInferenceQueue({
    async executeJob(job, { isCancelled }) {
      executed.push({ runId: job.runId, pageIndex: job.pageIndex });
      const tensor = {
        id: `${job.runId}-${job.pageIndex}`,
        disposed: false,
        dispose() {
          this.disposed = true;
          disposedTensors.push(this.id);
        }
      };

      try {
        if (job.runId === 1 && job.pageIndex === 0) {
          await firstPageGate.promise;
        }
        if (isCancelled(job.runId)) {
          return;
        }
        posted.push({ runId: job.runId, pageIndex: job.pageIndex });
      } finally {
        tensor.dispose();
      }
    }
  });

  // Enqueue 10 pages for run 1 (page 0 starts immediately, pages 1..9 wait in pendingJobs)
  const run1Jobs = [];
  for (let pageIndex = 0; pageIndex < 10; pageIndex += 1) {
    const job = {
      requestId: pageIndex + 1,
      runId: 1,
      pageIndex,
      imageData: new Uint8ClampedArray(16)
    };
    run1Jobs.push(job);
    assert.equal(queue.enqueue(job), true);
  }

  assert.equal(queue.getPendingCount(), 9);

  // Cancel run 1 synchronously with watermark = 2
  const evicted = queue.cancel(2);
  assert.equal(evicted, 9, 'all 9 queued pages from run 1 must be evicted synchronously');
  assert.equal(queue.getPendingCount(), 0);
  assert.equal(queue.getMinValidRunId(), 2);

  // Evicted jobs must drop references to transferred ImageData buffers immediately
  for (let i = 1; i < run1Jobs.length; i += 1) {
    assert.equal(run1Jobs[i].imageData, null);
  }

  // Enqueue 1-page PDF for run 3 while run 1 page 0 is still in flight
  const run3Job = {
    requestId: 11,
    runId: 3,
    pageIndex: 0,
    imageData: new Uint8ClampedArray(16)
  };
  assert.equal(queue.enqueue(run3Job), true);
  assert.equal(queue.getPendingCount(), 1);

  // Finish the single in-flight page from run 1
  firstPageGate.resolve();
  await queue.whenIdle();

  // Regression check: pages 1..9 of run 1 must NEVER have executed
  assert.deepEqual(executed, [
    { runId: 1, pageIndex: 0 },
    { runId: 3, pageIndex: 0 }
  ]);

  // Cancelled in-flight page must NOT post success, while run 3 must post success
  assert.deepEqual(posted, [{ runId: 3, pageIndex: 0 }]);

  // Tensor must be disposed even for the cancelled in-flight page
  assert.deepEqual(disposedTensors, ['1-0', '3-0']);
  assert.equal(run3Job.imageData, null);
});

test('createInferenceQueue enforces monotonic minValidRunId watermark and drops stale arrivals', async () => {
  const executed = [];
  const queue = createInferenceQueue({
    async executeJob(job) {
      executed.push(job.runId);
    }
  });

  queue.cancel(5);
  assert.equal(queue.getMinValidRunId(), 5);

  // Lower or invalid watermarks must not lower minValidRunId
  queue.cancel(2);
  queue.cancel(Number.NaN);
  assert.equal(queue.getMinValidRunId(), 5);

  // Stale job arriving after cancel is dropped immediately
  const staleJob = { requestId: 1, runId: 4, imageData: new Uint8ClampedArray(8) };
  assert.equal(queue.enqueue(staleJob), false);
  assert.equal(staleJob.imageData, null);

  // Boundary job (runId === minValidRunId) is valid and executes
  const validJob = { requestId: 2, runId: 5, imageData: new Uint8ClampedArray(8) };
  assert.equal(queue.enqueue(validJob), true);

  await queue.whenIdle();
  assert.deepEqual(executed, [5]);
});

test('createInferenceQueue runs valid multi-page batches sequentially in FIFO order', async () => {
  const order = [];
  const queue = createInferenceQueue({
    async executeJob(job) {
      order.push(`start:${job.pageIndex}`);
      await Promise.resolve();
      order.push(`end:${job.pageIndex}`);
    }
  });

  for (let i = 0; i < 4; i += 1) {
    queue.enqueue({ requestId: i + 1, runId: 1, pageIndex: i });
  }

  await queue.whenIdle();
  assert.deepEqual(order, [
    'start:0',
    'end:0',
    'start:1',
    'end:1',
    'start:2',
    'end:2',
    'start:3',
    'end:3'
  ]);
});

test('createInferenceQueue yields to the macrotask queue so cancel interrupts synchronous inferences', async () => {
  const executed = [];
  let queue;
  queue = createInferenceQueue({
    async executeJob(job, { isCancelled, yieldToEventLoop }) {
      executed.push(job.pageIndex);
      if (job.pageIndex === 0) {
        // Simulate a cancel message arriving on the worker macrotask queue
        // while page 0's synchronous WASM inference is executing.
        setTimeout(() => {
          queue.cancel(2);
        }, 0);
      }
      await yieldToEventLoop();
      if (isCancelled(job.runId)) {
        return;
      }
    }
  });

  for (let i = 0; i < 5; i += 1) {
    queue.enqueue({ requestId: i + 1, runId: 1, pageIndex: i });
  }

  await queue.whenIdle();
  assert.deepEqual(executed, [0]);
  assert.equal(queue.getPendingCount(), 0);
});

test('labelWorker.js and App.jsx wire runId cancellation and warm worker reuse on Cancel', () => {
  const workerSource = fs.readFileSync(
    path.join(repoRoot, 'src/workers/labelWorker.js'),
    'utf8'
  );
  const appSource = fs.readFileSync(
    path.join(repoRoot, 'src/App.jsx'),
    'utf8'
  );

  // Worker must replace uncancellable promise chain with explicit queue + cancel handler
  assert.doesNotMatch(workerSource, /inferQueue\s*=\s*inferQueue\.then/);
  assert.match(workerSource, /if\s*\(\s*type\s*===\s*'cancel'\s*\)/);
  assert.match(workerSource, /inferenceQueue\.cancel\(minValidRunId\)/);
  assert.match(workerSource, /finally\s*\{[\s\S]*tensor\.dispose\(\)/);

  // App.jsx must attach runId to infer messages
  assert.match(
    appSource,
    /type:\s*'infer',\s*\n\s*requestId,\s*\n\s*runId,/
  );

  // App.jsx must post cancel in rejectPendingWorkerRequests when healthy
  assert.match(
    appSource,
    /rejectPendingWorkerRequests[\s\S]*?type:\s*'cancel',\s*\n\s*minValidRunId:\s*activeRunIdRef\.current/
  );

  // App.jsx handleCancelProcessing must reuse warm worker when healthy and fall back when unhealthy
  assert.match(
    appSource,
    /handleCancelProcessing[\s\S]*?if\s*\(\s*workerRef\.current\s*&&\s*!workerInitFailedRef\.current\s*\)\s*\{[\s\S]*?markUserReset\(\);[\s\S]*?setStatus\('ready'\);[\s\S]*?return;[\s\S]*?\}/
  );
  assert.match(
    appSource,
    /handleCancelProcessing[\s\S]*?startModelInitialization\(\{\s*force:\s*true,\s*focusOnReady:\s*true\s*\}\)/
  );
});
