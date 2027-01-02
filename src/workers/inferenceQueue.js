/**
 * Cooperative run-ID cancellation queue for labelWorker.js.
 *
 * Replaces an uncancellable promise chain with an explicit pending job array
 * and a single async drain loop so cancelled runs are evicted synchronously
 * before preprocess/inference and drop references to transferred ImageData
 * buffers immediately.
 */
function defaultYieldToEventLoop() {
  if (typeof MessageChannel === 'function') {
    return new Promise((resolve) => {
      const channel = new MessageChannel();
      channel.port1.onmessage = () => {
        channel.port1.close();
        channel.port2.close();
        resolve();
      };
      channel.port2.postMessage(null);
    });
  }
  return new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}

export function createInferenceQueue({
  executeJob,
  yieldToEventLoop = defaultYieldToEventLoop
}) {
  let minValidRunId = 0;
  const pendingJobs = [];
  let isDraining = false;
  let drainPromise = Promise.resolve();

  function isCancelled(runId) {
    return typeof runId === 'number' && runId < minValidRunId;
  }

  function releaseJobPayload(job) {
    if (job && typeof job === 'object' && 'imageData' in job) {
      job.imageData = null;
    }
  }

  function cancel(nextMinValidRunId) {
    if (
      typeof nextMinValidRunId === 'number' &&
      Number.isFinite(nextMinValidRunId) &&
      nextMinValidRunId > minValidRunId
    ) {
      minValidRunId = nextMinValidRunId;
    }

    let evictedCount = 0;
    for (let i = pendingJobs.length - 1; i >= 0; i -= 1) {
      const job = pendingJobs[i];
      if (isCancelled(job.runId)) {
        releaseJobPayload(job);
        pendingJobs.splice(i, 1);
        evictedCount += 1;
      }
    }
    return evictedCount;
  }

  async function drain() {
    while (pendingJobs.length > 0) {
      const job = pendingJobs.shift();
      if (!job || isCancelled(job.runId)) {
        releaseJobPayload(job);
        continue;
      }
      try {
        await executeJob(job, { isCancelled, yieldToEventLoop });
      } finally {
        releaseJobPayload(job);
      }
      if (pendingJobs.length > 0) {
        await yieldToEventLoop();
      }
    }
  }

  function enqueue(job) {
    if (!job || isCancelled(job.runId)) {
      releaseJobPayload(job);
      return false;
    }
    pendingJobs.push(job);
    if (!isDraining) {
      isDraining = true;
      drainPromise = drain().finally(() => {
        isDraining = false;
        if (pendingJobs.length > 0) {
          isDraining = true;
          drainPromise = drain().finally(() => {
            isDraining = false;
          });
        }
      });
    }
    return true;
  }

  return {
    cancel,
    enqueue,
    isCancelled,
    getPendingCount: () => pendingJobs.length,
    getMinValidRunId: () => minValidRunId,
    whenIdle: () => drainPromise
  };
}
