export const MODEL_STARTUP_TIMEOUT_MS = 45000;

export const MODEL_LOAD_ERROR_MESSAGE = {
  title: 'Label detector failed to load',
  detail:
    'Could not load the local label detector. Check your connection and try again.',
  canReloadModel: true,
  category: 'worker_init'
};

export const DETECTOR_RUNTIME_ERROR_MESSAGE = {
  title: 'Label detector encountered an error',
  detail:
    'The local label detector could not scan your file. Reload the model and try again.',
  canReloadModel: true,
  category: 'worker_init'
};

const MODEL_LOAD_ERROR_PATTERNS = [
  /failed to load label detection model/i,
  /unable to (load|initialize) the label detection model/i,
  /model initialization error/i,
  /timed out while initializing/i
];

const FATAL_WORKER_ERROR_PATTERNS = [
  /ai session not initialized/i,
  /worker encountered an error/i,
  ...MODEL_LOAD_ERROR_PATTERNS
];

export function isUploadBlockedStatus(status) {
  return (
    status === 'loading' ||
    status === 'processing' ||
    status === 'model-error'
  );
}

export function isFatalWorkerError(error) {
  if (!error) return false;
  if (error.isInitError || error.isFatalWorkerError) {
    return true;
  }
  const message = typeof error === 'string' ? error : error.message || '';
  return FATAL_WORKER_ERROR_PATTERNS.some((pattern) => pattern.test(message));
}

export function formatDetectorError(error) {
  const message =
    typeof error === 'string'
      ? error
      : typeof error?.message === 'string'
        ? error.message
        : '';

  if (
    error?.isInitError ||
    MODEL_LOAD_ERROR_PATTERNS.some((pattern) => pattern.test(message))
  ) {
    return { ...MODEL_LOAD_ERROR_MESSAGE };
  }

  if (
    isFatalWorkerError(error) ||
    error?.isWorkerError ||
    /detection error/i.test(message)
  ) {
    return { ...DETECTOR_RUNTIME_ERROR_MESSAGE };
  }

  return {
    title: 'Could not process file',
    detail:
      message ||
      'Please check that you uploaded a valid shipping label PDF or screenshot and try again.',
    canReloadModel: false,
    category: 'decode_failure'
  };
}

export function resolvePdfCompletionOutcome({
  totalPages = 0,
  detectionsCount = 0,
  failedPages = 0,
  lastWorkerError = null
} = {}) {
  if (detectionsCount > 0) {
    return { kind: 'success' };
  }

  if (totalPages > 0 && failedPages >= totalPages) {
    const error = formatDetectorError(
      lastWorkerError ||
        Object.assign(new Error('Detection Error'), { isWorkerError: true })
    );
    return {
      kind: 'worker-error',
      error: {
        ...error,
        canReloadModel: true
      }
    };
  }

  return { kind: 'no-label' };
}
