export const MAX_QUEUE_FILES = 20;
export const MAX_FILE_SIZE_BYTES = 25 * 1024 * 1024; // 25 MB

export const ALLOWED_MIME_TYPES = new Set([
  'application/pdf',
  'image/png',
  'image/jpeg',
  'image/webp'
]);

export const ALLOWED_EXTENSIONS = new Set([
  '.pdf',
  '.png',
  '.jpg',
  '.jpeg',
  '.webp'
]);

export const QUEUE_STATUS = {
  QUEUED: 'queued',
  SCANNING: 'scanning',
  READY: 'ready',
  ERROR: 'error'
};

export function getFileExtension(fileName) {
  const lower = (fileName || '').toLowerCase();
  const dotIdx = lower.lastIndexOf('.');
  return dotIdx >= 0 ? lower.slice(dotIdx) : '';
}

export function validateUploadedFile(file) {
  if (!file) {
    return {
      ok: false,
      isPdf: false,
      title: 'No file selected',
      detail: 'Please select a shipping label PDF, PNG, JPG, or WEBP file.'
    };
  }

  if (file.size === 0) {
    return {
      ok: false,
      isPdf: false,
      title: 'Empty file',
      detail:
        'The selected file is empty. Please upload a valid shipping label PDF or image.'
    };
  }

  if (file.size > MAX_FILE_SIZE_BYTES) {
    const maxMb = Math.round(MAX_FILE_SIZE_BYTES / (1024 * 1024));
    return {
      ok: false,
      isPdf: false,
      title: 'File too large',
      detail: `Files must be ${maxMb} MB or smaller. Please compress or split the document and try again.`
    };
  }

  const mime = (file.type || '').toLowerCase();
  const ext = getFileExtension(file.name);

  if (mime) {
    if (!ALLOWED_MIME_TYPES.has(mime)) {
      return {
        ok: false,
        isPdf: false,
        title: 'Unsupported file type',
        detail: 'Please upload a PDF, PNG, JPG, or WEBP shipping label.'
      };
    }
    return { ok: true, isPdf: mime === 'application/pdf' };
  }

  if (!ALLOWED_EXTENSIONS.has(ext)) {
    return {
      ok: false,
      isPdf: false,
      title: 'Unsupported file type',
      detail: 'Please upload a PDF, PNG, JPG, or WEBP shipping label.'
    };
  }

  return { ok: true, isPdf: ext === '.pdf' };
}

export function createQueueEntry(file, id) {
  const validation = validateUploadedFile(file);
  const name =
    (typeof file?.name === 'string' && file.name.trim()) || 'Pasted Image';

  return {
    id,
    file,
    name,
    size: typeof file?.size === 'number' ? file.size : 0,
    mimeType: file?.type || '',
    isPdf: Boolean(validation.isPdf),
    validation,
    status: validation.ok ? QUEUE_STATUS.QUEUED : QUEUE_STATUS.ERROR,
    error: validation.ok
      ? null
      : {
          title: validation.title,
          detail: validation.detail
        },
    detections: [],
    activeCandidateIndex: 0,
    labelStateById: {},
    sourcePageCount: 0,
    pdfTotalPages: 0,
    scannedPageCount: 0
  };
}

export function enqueueFiles(
  currentQueue,
  incomingFiles,
  nextIdFn,
  maxQueueSize = MAX_QUEUE_FILES
) {
  const existing = Array.isArray(currentQueue) ? currentQueue : [];
  const files = Array.isArray(incomingFiles)
    ? incomingFiles.filter(Boolean)
    : [];
  const remainingSlots = Math.max(0, maxQueueSize - existing.length);
  const acceptedFiles = files.slice(0, remainingSlots);
  const overflowCount = Math.max(0, files.length - acceptedFiles.length);

  const addedEntries = acceptedFiles.map((file, idx) =>
    createQueueEntry(file, nextIdFn ? nextIdFn(idx) : `queue-${Date.now()}-${idx}`)
  );

  return {
    nextQueue: [...existing, ...addedEntries],
    addedEntries,
    overflowCount
  };
}

export function buildQueueOverflowNotice(overflowCount, maxQueueSize = MAX_QUEUE_FILES) {
  if (!overflowCount || overflowCount <= 0) return '';
  const skippedLabel =
    overflowCount === 1 ? '1 extra file was' : `${overflowCount} extra files were`;
  return `Queue limit is ${maxQueueSize} files. ${skippedLabel} skipped.`;
}

export function getQueueSummary(queue) {
  const items = Array.isArray(queue) ? queue : [];
  let readyFiles = 0;
  let scanningFiles = 0;
  let queuedFiles = 0;
  let errorFiles = 0;
  let totalReadyLabels = 0;

  for (const item of items) {
    if (item.status === QUEUE_STATUS.READY) {
      readyFiles += 1;
      totalReadyLabels += Array.isArray(item.detections)
        ? item.detections.length
        : 0;
    } else if (item.status === QUEUE_STATUS.SCANNING) {
      scanningFiles += 1;
    } else if (item.status === QUEUE_STATUS.QUEUED) {
      queuedFiles += 1;
    } else if (item.status === QUEUE_STATUS.ERROR) {
      errorFiles += 1;
    }
  }

  return {
    totalFiles: items.length,
    readyFiles,
    scanningFiles,
    queuedFiles,
    errorFiles,
    totalReadyLabels
  };
}

export function collectReadyLabels(queue) {
  const items = Array.isArray(queue) ? queue : [];
  const flattened = [];
  let globalIndex = 0;

  for (const item of items) {
    if (item.status !== QUEUE_STATUS.READY || !Array.isArray(item.detections)) {
      continue;
    }
    for (let i = 0; i < item.detections.length; i += 1) {
      globalIndex += 1;
      flattened.push({
        queueItem: item,
        detection: item.detections[i],
        perFileIndex: i + 1,
        globalIndex
      });
    }
  }

  return flattened;
}
