import { useState, useEffect, useRef, useCallback } from 'react';
import {
  Upload,
  Crop,
  RotateCw,
  RotateCcw,
  RefreshCw,
  FlipVertical,
  Printer,
  Download,
  Coffee,
  ShieldCheck,
  Sun,
  Moon,
  X
} from 'lucide-react';
import * as pdfjsLib from 'pdfjs-dist/build/pdf.mjs';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import modelUrl from './assets/label-model.onnx';
import { BrandLogo } from './components/BrandLogo';
import { FileDropzone } from './components/FileDropzone';
import { ManualCropModal } from './components/ManualCropModal';
import { GlobalDropOverlay } from './components/GlobalDropOverlay';
import { IntakeNotice } from './components/IntakeNotice';
import { WorkbenchSection } from './components/WorkbenchSection';
import { useWorkbenchAccessibility } from './hooks/useWorkbenchAccessibility';
import {
  BUSY_DROP_NOTICE,
  buildMultiFileNotice,
  extractDroppedFiles,
  hasFileDragPayload
} from './utils/dragDrop';
import {
  DETECTION_SIZE,
  computeDetectionScale,
  mapBoundingBoxToFullRes,
  extractDetectionImageData,
  canvasToObjectUrl
} from './utils/pdfPipeline';
import { PRINT_ACTIVE_ATTR, waitForImageReady } from './utils/printSheet';
import {
  MODEL_STARTUP_TIMEOUT_MS,
  MODEL_LOAD_ERROR_MESSAGE,
  isUploadBlockedStatus,
  isFatalWorkerError,
  formatDetectorError,
  resolvePdfCompletionOutcome
} from './utils/modelLifecycle';
import {
  LABEL_TARGET_WIDTH,
  LABEL_TARGET_HEIGHT,
  FIT_MODES,
  normalizeRotationDeg,
  renderCroppedLabelToCanvas
} from './utils/labelRenderer';
import './App.css';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

const CONFIG = {
  TARGET_WIDTH: LABEL_TARGET_WIDTH,
  TARGET_HEIGHT: LABEL_TARGET_HEIGHT
};

const MAX_FILE_SIZE_BYTES = 25 * 1024 * 1024; // 25 MB
const ALLOWED_MIME_TYPES = new Set([
  'application/pdf',
  'image/png',
  'image/jpeg',
  'image/webp'
]);
const ALLOWED_EXTENSIONS = new Set(['.pdf', '.png', '.jpg', '.jpeg', '.webp']);
const MAX_PDF_PAGES = 20;
const PDF_RENDER_SCALE = 4.0;
const MAX_CANVAS_EDGE = 4096;
const MAX_CANVAS_PIXELS = 16 * 1024 * 1024; // 16 MP

const DEFAULT_ERROR_MESSAGE = {
  title: 'No shipping label found',
  detail:
    'Please check that you uploaded a valid shipping label PDF or screenshot and try again.'
};

function getFileExtension(fileName) {
  const lower = (fileName || '').toLowerCase();
  const dotIdx = lower.lastIndexOf('.');
  return dotIdx >= 0 ? lower.slice(dotIdx) : '';
}

function validateUploadedFile(file) {
  if (!file) {
    return {
      ok: false,
      title: 'No file selected',
      detail: 'Please select a shipping label PDF, PNG, JPG, or WEBP file.'
    };
  }

  if (file.size === 0) {
    return {
      ok: false,
      title: 'Empty file',
      detail: 'The selected file is empty. Please upload a valid shipping label PDF or image.'
    };
  }

  if (file.size > MAX_FILE_SIZE_BYTES) {
    const maxMb = Math.round(MAX_FILE_SIZE_BYTES / (1024 * 1024));
    return {
      ok: false,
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
        title: 'Unsupported file type',
        detail: 'Please upload a PDF, PNG, JPG, or WEBP shipping label.'
      };
    }
    return { ok: true, isPdf: mime === 'application/pdf' };
  }

  if (!ALLOWED_EXTENSIONS.has(ext)) {
    return {
      ok: false,
      title: 'Unsupported file type',
      detail: 'Please upload a PDF, PNG, JPG, or WEBP shipping label.'
    };
  }

  return { ok: true, isPdf: ext === '.pdf' };
}

function computeBoundedPdfScale(baseWidth, baseHeight, desiredScale = PDF_RENDER_SCALE) {
  if (!baseWidth || !baseHeight) return 1.0;
  const maxEdgeScale = Math.min(MAX_CANVAS_EDGE / baseWidth, MAX_CANVAS_EDGE / baseHeight);
  const maxPixelScale = Math.sqrt(MAX_CANVAS_PIXELS / (baseWidth * baseHeight));
  return Math.max(0.1, Math.min(desiredScale, maxEdgeScale, maxPixelScale));
}

function createAbortError() {
  const err = new Error('Processing cancelled');
  err.name = 'AbortError';
  return err;
}

function createInitError(message) {
  const err = new Error(message);
  err.isInitError = true;
  return err;
}

const COFFEE_URL = 'https://buymeacoffee.com/cropthislabel';
const THEME_STORAGE_KEY = 'crop-this-label-theme';
const THEME_COLORS = {
  light: '#f9f8f7',
  dark: '#1a1919'
};

function readSavedTheme() {
  try {
    const saved = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (saved === 'light' || saved === 'dark') {
      return saved;
    }
  } catch {
    // Ignore storage access errors in restricted browsing contexts.
  }
  return null;
}

function writeSavedTheme(nextTheme) {
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, nextTheme);
    return true;
  } catch {
    // Ignore storage access errors in restricted browsing contexts.
    return false;
  }
}

function applyThemeToDocument(nextTheme) {
  document.documentElement.setAttribute('data-theme', nextTheme);
  const metaThemeColor = document.querySelector('meta[name="theme-color"]');
  if (metaThemeColor) {
    metaThemeColor.setAttribute('content', THEME_COLORS[nextTheme] || THEME_COLORS.light);
  }
}

function App() {
  const [status, setStatus] = useState('loading');
  const [theme, setTheme] = useState(
    () => document.documentElement.getAttribute('data-theme') || 'light'
  );
  const [isDragging, setIsDragging] = useState(false);
  const [intakeNotice, setIntakeNotice] = useState(null);
  const [sourceFileName, setSourceFileName] = useState('Waiting for file');
  const [originalImage, setOriginalImage] = useState(null);
  const [processedImage, setProcessedImage] = useState(null);
  const [allDetections, setAllDetections] = useState([]);
  const [detectionIndex, setDetectionIndex] = useState(0);
  const [rotationDeg, setRotationDeg] = useState(0);
  const [fitMode, setFitMode] = useState(FIT_MODES.FIT);
  const [scanningProgress, setScanningProgress] = useState({ current: 0, total: 0 });
  const [errorMessage, setErrorMessage] = useState(null);
  const [sourcePageCount, setSourcePageCount] = useState(0);
  const [cropModalOpen, setCropModalOpen] = useState(false);

  const {
    announcement,
    announce,
    markUserReset,
    dropzoneRef,
    processingHeadingRef,
    successHeadingRef,
    errorHeadingRef
  } = useWorkbenchAccessibility(status);

  const statusRef = useRef(status);
  const dragDepthRef = useRef(0);
  const pendingFileRef = useRef(null);
  const workerRef = useRef(null);
  const workerReadyPromiseRef = useRef(null);
  const workerInitFailedRef = useRef(false);
  const modelInitRunIdRef = useRef(0);
  const modelInitInFlightRef = useRef(false);
  const disableSimdRef = useRef(false);
  const modelAbortControllerRef = useRef(null);
  const rejectWorkerInitRef = useRef(null);
  const pendingWorkerRequestsRef = useRef(new Map());
  const requestIdCounterRef = useRef(0);
  const activeRunIdRef = useRef(0);
  const cropRequestIdRef = useRef(0);
  const fileInputRef = useRef(null);
  const candidateOptionRefs = useRef([]);
  const processedCanvasRef = useRef(null);
  const processedImageUrlRef = useRef(null);
  const processedImageSeqRef = useRef(0);
  const pendingPrintUrlsRef = useRef(new Map());
  const deferredRevokeUrlsRef = useRef(new Set());
  const printImageRef = useRef(null);
  const isPreparingPrintRef = useRef(false);
  const isMountedRef = useRef(true);
  const pdfDocRef = useRef(null);
  const fullPageCanvasCacheRef = useRef(new Map());
  const modalPageUrlsRef = useRef(new Map());
  const pageThumbnailsRef = useRef([]);
  const thumbnailPromisesRef = useRef(new Map());
  const objectUrlsRef = useRef([]);
  const sourceImageRef = useRef(null);
  const sourceTypeRef = useRef(null);
  const cropModalTriggerRef = useRef(null);
  const activeCropRef = useRef(null);
  const rotationDegRef = useRef(0);
  const fitModeRef = useRef(FIT_MODES.FIT);
  const totalPagesRef = useRef(0);
  const resultsAccumulator = useRef([]);
  const pagesFinished = useRef(0);
  const pageFailuresRef = useRef(0);
  const lastWorkerErrorRef = useRef(null);
  const finalizeDetectionsRef = useRef(null);
  const hasManualThemeOverrideRef = useRef(false);

  const toggleTheme = () => {
    const next = theme === 'dark' ? 'light' : 'dark';
    setTheme(next);
    applyThemeToDocument(next);
    if (!writeSavedTheme(next)) {
      hasManualThemeOverrideRef.current = true;
    }
  };

  useEffect(() => {
    if (typeof window.matchMedia !== 'function') {
      return undefined;
    }

    const mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
    const handleSchemeChange = (event) => {
      if (hasManualThemeOverrideRef.current || readSavedTheme() !== null) {
        return;
      }
      const next = event.matches ? 'dark' : 'light';
      setTheme(next);
      applyThemeToDocument(next);
    };

    if (typeof mediaQuery.addEventListener === 'function') {
      mediaQuery.addEventListener('change', handleSchemeChange);
      return () => mediaQuery.removeEventListener('change', handleSchemeChange);
    }
    if (typeof mediaQuery.addListener === 'function') {
      mediaQuery.addListener(handleSchemeChange);
      return () => mediaQuery.removeListener(handleSchemeChange);
    }
    return undefined;
  }, []);

  useEffect(() => {
    statusRef.current = status;
  }, [status]);

  const releaseDocumentResources = useCallback(() => {
    cropRequestIdRef.current += 1;

    const existingPdf = pdfDocRef.current;
    pdfDocRef.current = null;
    if (existingPdf && typeof existingPdf.destroy === 'function') {
      Promise.resolve(existingPdf.destroy()).catch(() => {});
    }

    for (const canvas of fullPageCanvasCacheRef.current.values()) {
      canvas.width = 0;
      canvas.height = 0;
    }
    fullPageCanvasCacheRef.current.clear();

    for (const url of modalPageUrlsRef.current.values()) {
      URL.revokeObjectURL(url);
    }
    modalPageUrlsRef.current.clear();

    for (const url of objectUrlsRef.current) {
      URL.revokeObjectURL(url);
    }
    objectUrlsRef.current = [];

    sourceImageRef.current = null;
    sourceTypeRef.current = null;
    activeCropRef.current = null;
    pageThumbnailsRef.current = [];
    thumbnailPromisesRef.current.clear();
    totalPagesRef.current = 0;
    resultsAccumulator.current = [];
    pagesFinished.current = 0;
    pageFailuresRef.current = 0;
    lastWorkerErrorRef.current = null;
  }, []);

  const rejectPendingWorkerRequests = useCallback(() => {
    for (const pending of pendingWorkerRequestsRef.current.values()) {
      pending.reject(createAbortError());
    }
    pendingWorkerRequestsRef.current.clear();
  }, []);

  const spawnWorker = useCallback(function spawn() {
    if (modelAbortControllerRef.current) {
      modelAbortControllerRef.current.abort();
      modelAbortControllerRef.current = null;
    }
    if (rejectWorkerInitRef.current) {
      rejectWorkerInitRef.current(createAbortError());
      rejectWorkerInitRef.current = null;
    }
    if (workerRef.current) {
      workerRef.current.terminate();
      workerRef.current = null;
    }
    workerInitFailedRef.current = false;

    const controller = new AbortController();
    modelAbortControllerRef.current = controller;

    const worker = new Worker(
      new URL('./workers/labelWorker.js', import.meta.url),
      { type: 'module' }
    );

    let resolveInit;
    let rejectInit;
    let initSettled = false;
    let initTimeoutId = null;

    const clearInitTimeout = () => {
      if (initTimeoutId !== null) {
        clearTimeout(initTimeoutId);
        initTimeoutId = null;
      }
    };

    const settleResolve = () => {
      if (!initSettled) {
        initSettled = true;
        clearInitTimeout();
        if (rejectWorkerInitRef.current === settleReject) {
          rejectWorkerInitRef.current = null;
        }
        resolveInit();
      }
    };

    const settleReject = (err) => {
      if (!initSettled) {
        initSettled = true;
        clearInitTimeout();
        if (rejectWorkerInitRef.current === settleReject) {
          rejectWorkerInitRef.current = null;
        }
        if (err?.name !== 'AbortError') {
          workerInitFailedRef.current = true;
        }
        rejectInit(err);
      }
    };

    const initPromise = new Promise((resolve, reject) => {
      resolveInit = resolve;
      rejectInit = reject;
    });
    // Prevent unhandled rejection if caller does not attach immediately
    initPromise.catch(() => {});

    initTimeoutId = setTimeout(() => {
      if (initSettled) return;
      controller.abort();
      if (workerRef.current === worker) {
        worker.terminate();
        workerRef.current = null;
      }
      settleReject(
        createInitError(
          'Timed out while initializing the label detection model.'
        )
      );
    }, MODEL_STARTUP_TIMEOUT_MS);

    rejectWorkerInitRef.current = settleReject;
    workerReadyPromiseRef.current = initPromise;

    worker.onmessage = (e) => {
      const { type, requestId, payload, message, simdFailed } = e.data || {};
      if (type === 'init-success') {
        settleResolve();
        return;
      }
      if (type === 'init-error') {
        if (simdFailed && !disableSimdRef.current) {
          disableSimdRef.current = true;
          clearInitTimeout();
          if (rejectWorkerInitRef.current === settleReject) {
            rejectWorkerInitRef.current = null;
          }
          spawn();
          const retryPromise = workerReadyPromiseRef.current;
          if (retryPromise) {
            retryPromise.then(settleResolve, settleReject);
          } else {
            settleReject(
              createInitError(
                message || 'Unable to initialize the label detection model.'
              )
            );
          }
          return;
        }
        settleReject(
          createInitError(
            message || 'Unable to initialize the label detection model.'
          )
        );
        return;
      }

      const pending = pendingWorkerRequestsRef.current.get(requestId);
      if (!pending) {
        return;
      }
      pendingWorkerRequestsRef.current.delete(requestId);

      if (activeRunIdRef.current !== pending.runId) {
        pending.reject(createAbortError());
        return;
      }

      if (type === 'success') {
        const candidates = payload?.candidates || [];
        const pageCandidates = candidates.map((c) => ({
          ...c,
          pageIndex: pending.pageIndex,
          pageNum: pending.pageIndex + 1,
          pageTotal: totalPagesRef.current,
          sourceType: pending.sourceType
        }));
        resultsAccumulator.current = [
          ...resultsAccumulator.current,
          ...pageCandidates
        ];
        pagesFinished.current += 1;
        setScanningProgress({
          current: pagesFinished.current,
          total: totalPagesRef.current
        });
        if (
          totalPagesRef.current > 1 &&
          pagesFinished.current < totalPagesRef.current
        ) {
          announce(
            `Scanning page ${pagesFinished.current + 1} of ${totalPagesRef.current}.`
          );
        }
        pending.resolve(payload);

        if (
          pagesFinished.current >= totalPagesRef.current &&
          totalPagesRef.current > 0
        ) {
          finalizeDetectionsRef.current?.();
        }
      } else {
        const workerErr = new Error(message || 'Detection Error');
        workerErr.isWorkerError = true;
        if (isFatalWorkerError(workerErr)) {
          workerErr.isFatalWorkerError = true;
        }
        pageFailuresRef.current += 1;
        lastWorkerErrorRef.current = workerErr;
        pagesFinished.current += 1;
        setScanningProgress({
          current: pagesFinished.current,
          total: totalPagesRef.current
        });
        if (
          !workerErr.isFatalWorkerError &&
          pending.sourceType === 'pdf' &&
          totalPagesRef.current > 1 &&
          pagesFinished.current < totalPagesRef.current
        ) {
          announce(
            `Scanning page ${pagesFinished.current + 1} of ${totalPagesRef.current}.`
          );
        }
        pending.reject(workerErr);

        if (
          !workerErr.isFatalWorkerError &&
          pending.sourceType === 'pdf' &&
          pagesFinished.current >= totalPagesRef.current &&
          totalPagesRef.current > 0
        ) {
          finalizeDetectionsRef.current?.();
        }
      }
    };

    worker.onerror = () => {
      const crashError = new Error(
        'Label detection worker encountered an error.'
      );
      crashError.isWorkerError = true;
      crashError.isFatalWorkerError = true;
      settleReject(
        createInitError('Label detection worker encountered an error.')
      );
      for (const pending of pendingWorkerRequestsRef.current.values()) {
        pending.reject(crashError);
      }
      pendingWorkerRequestsRef.current.clear();
    };

    workerRef.current = worker;

    fetch(modelUrl, { signal: controller.signal })
      .then((response) => {
        if (!response.ok) {
          throw new Error(
            `Failed to load label detection model (HTTP ${response.status}).`
          );
        }
        return response.arrayBuffer();
      })
      .then((buffer) => {
        if (controller.signal.aborted || workerRef.current !== worker) {
          return;
        }
        worker.postMessage(
          {
            type: 'init',
            modelBuffer: buffer,
            disableSimd: disableSimdRef.current
          },
          [buffer]
        );
      })
      .catch((err) => {
        if (err?.name === 'AbortError' || controller.signal.aborted) {
          settleReject(createAbortError());
          return;
        }
        console.warn('AI Model fetch failed:', err);
        settleReject(
          createInitError(
            'Unable to load the label detection model. Please check your connection and try again.'
          )
        );
      });

    return worker;
  }, [announce]);

  const revokeProcessedImageUrl = useCallback((url) => {
    if (!url || !url.startsWith('blob:')) return;
    const pendingCount = pendingPrintUrlsRef.current.get(url) || 0;
    if (pendingCount > 0) {
      deferredRevokeUrlsRef.current.add(url);
      return;
    }
    URL.revokeObjectURL(url);
  }, []);

  const releaseProcessedImageUrl = useCallback(
    (nextUrl = null) => {
      const prevUrl = processedImageUrlRef.current;
      processedImageUrlRef.current = nextUrl;
      if (prevUrl && prevUrl !== nextUrl) {
        revokeProcessedImageUrl(prevUrl);
      }
    },
    [revokeProcessedImageUrl]
  );

  const publishCanvasBlob = useCallback(
    (canvas, seq, onSuccess) => {
      if (!canvas) return;
      canvas.toBlob((blob) => {
        if (!blob) return;
        const nextUrl = URL.createObjectURL(blob);
        if (processedImageSeqRef.current !== seq) {
          URL.revokeObjectURL(nextUrl);
          return;
        }
        releaseProcessedImageUrl(nextUrl);
        setProcessedImage(nextUrl);
        if (onSuccess) {
          onSuccess();
        }
      }, 'image/png');
    },
    [releaseProcessedImageUrl]
  );

  const drawCroppedOutput = useCallback(
    (source, sx, sy, sw, sh, runId, seq, rotation = 0, mode = fitModeRef.current) => {
      const canvas = processedCanvasRef.current;
      if (!canvas) return false;

      const cropSpec = { source, sx, sy, sw, sh, runId };
      activeCropRef.current = cropSpec;

      const layout = renderCroppedLabelToCanvas(canvas, cropSpec, {
        rotationDeg: rotation,
        fitMode: mode,
        targetWidth: CONFIG.TARGET_WIDTH,
        targetHeight: CONFIG.TARGET_HEIGHT
      });
      if (!layout) return false;

      publishCanvasBlob(canvas, seq, () => {
        if (activeRunIdRef.current !== runId) return;
        const wasProcessing = statusRef.current === 'processing';
        setErrorMessage(null);
        setStatus('success');
        if (wasProcessing) {
          const count = resultsAccumulator.current.length;
          if (count === 1) {
            announce('1 shipping label found. Ready to print or download.');
          } else if (count > 1) {
            announce(
              `${count} shipping labels found. Showing Label #1. Ready to print or download.`
            );
          }
        }
      });
      return true;
    },
    [publishCanvasBlob, announce]
  );

  const renderFullResPdfPage = useCallback(async (pageIndex, isStale) => {
    const cached = fullPageCanvasCacheRef.current.get(pageIndex);
    if (cached) return cached;

    const pdf = pdfDocRef.current;
    if (!pdf) {
      throw new Error('PDF document is no longer available.');
    }

    const page = await pdf.getPage(pageIndex + 1);
    try {
      if (isStale()) return null;

      const baseViewport = page.getViewport({ scale: 1.0 });
      const renderScale = computeBoundedPdfScale(
        baseViewport.width,
        baseViewport.height,
        PDF_RENDER_SCALE
      );
      const viewport = page.getViewport({ scale: renderScale });
      const fullWidth = Math.max(
        1,
        Math.min(MAX_CANVAS_EDGE, Math.floor(viewport.width))
      );
      const fullHeight = Math.max(
        1,
        Math.min(MAX_CANVAS_EDGE, Math.floor(viewport.height))
      );

      const fullCanvas = document.createElement('canvas');
      fullCanvas.width = fullWidth;
      fullCanvas.height = fullHeight;
      const context = fullCanvas.getContext('2d');
      if (!context) {
        fullCanvas.width = 0;
        fullCanvas.height = 0;
        throw new Error('Could not acquire 2D canvas context.');
      }
      context.fillStyle = 'white';
      context.fillRect(0, 0, fullWidth, fullHeight);
      await page.render({ canvasContext: context, viewport }).promise;

      if (isStale()) {
        fullCanvas.width = 0;
        fullCanvas.height = 0;
        return null;
      }

      fullPageCanvasCacheRef.current.set(pageIndex, fullCanvas);
      return fullCanvas;
    } finally {
      if (typeof page.cleanup === 'function') {
        page.cleanup();
      }
    }
  }, []);

  const applyCrop = useCallback(
    async (detection, index = 0) => {
      if (!detection) return;
      const { boundingBox, pageIndex = 0, pageWidth, pageHeight, sourceType } =
        detection;
      const runId = activeRunIdRef.current;
      const cropReqId = ++cropRequestIdRef.current;
      const seq = ++processedImageSeqRef.current;
      const isStale = () =>
        activeRunIdRef.current !== runId ||
        cropRequestIdRef.current !== cropReqId ||
        processedImageSeqRef.current !== seq;

      setDetectionIndex(index);
      rotationDegRef.current = 0;
      setRotationDeg(0);

      const existingThumb =
        pageThumbnailsRef.current[pageIndex] || detection.pageSrc;
      if (existingThumb) {
        setOriginalImage(existingThumb);
      } else if (thumbnailPromisesRef.current.has(pageIndex)) {
        thumbnailPromisesRef.current
          .get(pageIndex)
          .then((url) => {
            if (!isStale() && url) {
              setOriginalImage(url);
            }
          })
          .catch(() => {});
      }

      try {
        if (sourceType === 'pdf' && pdfDocRef.current) {
          const fullCanvas = await renderFullResPdfPage(pageIndex, isStale);
          if (!fullCanvas || isStale()) return;

          const [sx, sy, sw, sh] = mapBoundingBoxToFullRes(
            boundingBox,
            pageWidth || fullCanvas.width,
            pageHeight || fullCanvas.height,
            fullCanvas.width,
            fullCanvas.height
          );
          drawCroppedOutput(fullCanvas, sx, sy, sw, sh, runId, seq);
        } else if (sourceImageRef.current) {
          const img = sourceImageRef.current;
          const fullWidth = img.naturalWidth || img.width;
          const fullHeight = img.naturalHeight || img.height;
          const [sx, sy, sw, sh] = mapBoundingBoxToFullRes(
            boundingBox,
            pageWidth || fullWidth,
            pageHeight || fullHeight,
            fullWidth,
            fullHeight
          );
          drawCroppedOutput(img, sx, sy, sw, sh, runId, seq);
        } else {
          throw new Error('Source image is no longer available.');
        }
      } catch {
        if (isStale()) return;
        announce('');
        setErrorMessage({
          title: 'Unable to render cropped label',
          detail:
            'The source page image could not be decoded. Please try uploading the file again.'
        });
        setStatus('error');
      }
    },
    [renderFullResPdfPage, drawCroppedOutput, announce]
  );

  const finalizeDetections = useCallback(() => {
    const sorted = [...resultsAccumulator.current].sort(
      (a, b) => b.confidence - a.confidence
    );
    const outcome = resolvePdfCompletionOutcome({
      totalPages: totalPagesRef.current,
      detectionsCount: sorted.length,
      failedPages: pageFailuresRef.current,
      lastWorkerError: lastWorkerErrorRef.current
    });
    if (outcome.kind === 'worker-error') {
      announce('');
      setErrorMessage(outcome.error);
      setStatus('error');
      return;
    }
    if (outcome.kind === 'no-label') {
      announce('');
      setErrorMessage(DEFAULT_ERROR_MESSAGE);
      setStatus('error');
      return;
    }
    setAllDetections(sorted);
    applyCrop(sorted[0], 0);
  }, [applyCrop, announce]);

  useEffect(() => {
    finalizeDetectionsRef.current = finalizeDetections;
  }, [finalizeDetections]);

  const startModelInitialization = useCallback(
    async ({ force = false, focusOnReady = false } = {}) => {
      if (!force && modelInitInFlightRef.current) {
        return;
      }

      const initRunId = ++modelInitRunIdRef.current;
      modelInitInFlightRef.current = true;
      setErrorMessage(null);
      setStatus('loading');

      spawnWorker();
      const readyPromise = workerReadyPromiseRef.current;

      try {
        if (readyPromise) {
          await readyPromise;
        }
        if (modelInitRunIdRef.current !== initRunId) {
          return;
        }
        modelInitInFlightRef.current = false;
        if (focusOnReady) {
          markUserReset();
        }
        setStatus('ready');
      } catch (err) {
        if (
          err?.name === 'AbortError' ||
          modelInitRunIdRef.current !== initRunId
        ) {
          return;
        }
        modelInitInFlightRef.current = false;
        pendingFileRef.current = null;
        setIntakeNotice(null);
        announce('');
        setErrorMessage(formatDetectorError(err));
        setStatus('model-error');
      }
    },
    [spawnWorker, markUserReset, announce]
  );

  useEffect(() => {
    document.title = 'Crop This Label — 4×6 Thermal Label Cropper';
    startModelInitialization({ force: true });

    return () => {
      modelInitRunIdRef.current += 1;
      modelInitInFlightRef.current = false;
      if (modelAbortControllerRef.current) {
        modelAbortControllerRef.current.abort();
        modelAbortControllerRef.current = null;
      }
      if (rejectWorkerInitRef.current) {
        rejectWorkerInitRef.current(createAbortError());
        rejectWorkerInitRef.current = null;
      }
      rejectPendingWorkerRequests();
      releaseDocumentResources();
      workerRef.current?.terminate();
      workerRef.current = null;
      workerReadyPromiseRef.current = null;
    };
  }, [
    startModelInitialization,
    rejectPendingWorkerRequests,
    releaseDocumentResources
  ]);

  useEffect(() => {
    return () => {
      processedImageSeqRef.current += 1;
      releaseProcessedImageUrl(null);
    };
  }, [releaseProcessedImageUrl]);

  const clearWorkingState = useCallback(() => {
    processedImageSeqRef.current += 1;
    releaseProcessedImageUrl(null);
    setOriginalImage(null);
    setProcessedImage(null);
    setAllDetections([]);
    setDetectionIndex(0);
    candidateOptionRefs.current = [];
    rotationDegRef.current = 0;
    setRotationDeg(0);
    fitModeRef.current = FIT_MODES.FIT;
    setFitMode(FIT_MODES.FIT);
    setScanningProgress({ current: 0, total: 0 });
    setErrorMessage(null);
    setSourcePageCount(0);
    setCropModalOpen(false);
    rejectPendingWorkerRequests();
    releaseDocumentResources();
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  }, [releaseProcessedImageUrl, rejectPendingWorkerRequests, releaseDocumentResources]);

  const reset = useCallback(() => {
    activeRunIdRef.current += 1;
    pendingFileRef.current = null;
    setIntakeNotice(null);
    clearWorkingState();
    setSourceFileName('Waiting for file');
    markUserReset();
    setStatus('ready');
    announce('Workbench cleared. Ready for a new shipping label file.');
  }, [clearWorkingState, markUserReset, announce]);

  const handleRetryModelLoad = useCallback(() => {
    if (modelInitInFlightRef.current || statusRef.current === 'loading') {
      return;
    }
    activeRunIdRef.current += 1;
    clearWorkingState();
    setSourceFileName('Waiting for file');
    announce('Retrying label detector initialization.');
    startModelInitialization({ focusOnReady: true });
  }, [clearWorkingState, announce, startModelInitialization]);

  const handleCancelProcessing = useCallback(() => {
    activeRunIdRef.current += 1;
    pendingFileRef.current = null;
    setIntakeNotice(null);
    rejectPendingWorkerRequests();
    clearWorkingState();
    setSourceFileName('Waiting for file');
    announce('Scanning cancelled. Reloading label detector.');
    startModelInitialization({ force: true, focusOnReady: true });
  }, [
    rejectPendingWorkerRequests,
    clearWorkingState,
    announce,
    startModelInitialization
  ]);

  const sendImageDataToWorker = useCallback(
    async (imageData, sourceWidth, sourceHeight, pageIndex, runId, sourceType) => {
      if (activeRunIdRef.current !== runId) {
        throw createAbortError();
      }

      if (!workerRef.current || workerInitFailedRef.current) {
        throw createInitError('AI session not initialized.');
      }

      const readyPromise = workerReadyPromiseRef.current;
      if (readyPromise) {
        await readyPromise;
      }

      if (activeRunIdRef.current !== runId) {
        throw createAbortError();
      }

      const worker = workerRef.current;
      if (!worker) {
        throw createInitError('AI session not initialized.');
      }

      const requestId = ++requestIdCounterRef.current;

      return new Promise((resolve, reject) => {
        pendingWorkerRequestsRef.current.set(requestId, {
          requestId,
          runId,
          pageIndex,
          sourceType,
          resolve,
          reject
        });
        worker.postMessage(
          {
            type: 'infer',
            requestId,
            imageData: imageData.data,
            width: imageData.width,
            height: imageData.height,
            sourceWidth,
            sourceHeight,
            pageIndex
          },
          [imageData.data.buffer]
        );
      });
    },
    []
  );

  const dispatchImageToWorker = useCallback(
    (imageSrc, pageIndex, runId) =>
      new Promise((resolve, reject) => {
        if (activeRunIdRef.current !== runId) {
          reject(createAbortError());
          return;
        }

        const img = new Image();
        img.onload = () => {
          if (activeRunIdRef.current !== runId) {
            reject(createAbortError());
            return;
          }

          const srcWidth = img.naturalWidth || img.width;
          const srcHeight = img.naturalHeight || img.height;
          if (!srcWidth || !srcHeight) {
            reject(new Error('Image has invalid dimensions.'));
            return;
          }

          sourceImageRef.current = img;

          let imageData;
          try {
            imageData = extractDetectionImageData(img, DETECTION_SIZE);
          } catch (err) {
            reject(err);
            return;
          }

          sendImageDataToWorker(
            imageData,
            srcWidth,
            srcHeight,
            pageIndex,
            runId,
            'image'
          )
            .then(resolve)
            .catch(reject);
        };
        img.onerror = () => {
          reject(new Error('Unable to decode the uploaded image.'));
        };
        img.src = imageSrc;
      }),
    [sendImageDataToWorker]
  );

  const processPdf = useCallback(
    async (file, runId) => {
      const arrayBuffer = await file.arrayBuffer();
      if (activeRunIdRef.current !== runId) throw createAbortError();

      const pdf = await pdfjsLib.getDocument({
        data: arrayBuffer,
        isEvalSupported: false
      }).promise;

      if (activeRunIdRef.current !== runId) {
        if (pdf && typeof pdf.destroy === 'function') {
          Promise.resolve(pdf.destroy()).catch(() => {});
        }
        throw createAbortError();
      }

      pdfDocRef.current = pdf;

      const totalPages = Math.min(pdf.numPages || 0, MAX_PDF_PAGES);
      if (totalPages === 0) {
        throw new Error('The uploaded PDF contains no pages.');
      }

      totalPagesRef.current = totalPages;
      sourceTypeRef.current = 'pdf';
      setSourcePageCount(totalPages);
      setScanningProgress({ current: 0, total: totalPages });
      if (totalPages > 1) {
        announce(`Scanning ${totalPages} pages. Page 1 of ${totalPages}.`);
      }
      pageThumbnailsRef.current = new Array(totalPages);

      const pagePromises = [];
      let failedPageCount = 0;
      let lastPageError = null;

      for (let i = 1; i <= totalPages; i++) {
        if (activeRunIdRef.current !== runId) throw createAbortError();

        const pageIndex = i - 1;
        const page = await pdf.getPage(i);
        if (activeRunIdRef.current !== runId) {
          if (typeof page.cleanup === 'function') page.cleanup();
          throw createAbortError();
        }

        const baseViewport = page.getViewport({ scale: 1.0 });
        const detectionScale = computeDetectionScale(
          baseViewport.width,
          baseViewport.height,
          DETECTION_SIZE
        );
        const viewport = page.getViewport({ scale: detectionScale });
        const detWidth = Math.max(1, Math.floor(viewport.width));
        const detHeight = Math.max(1, Math.floor(viewport.height));

        const renderCanvas = document.createElement('canvas');
        let imageData;
        try {
          renderCanvas.width = detWidth;
          renderCanvas.height = detHeight;
          const context = renderCanvas.getContext('2d');
          if (!context) {
            throw new Error('Could not acquire 2D canvas context.');
          }
          context.fillStyle = 'white';
          context.fillRect(0, 0, detWidth, detHeight);
          await page.render({ canvasContext: context, viewport }).promise;
          if (activeRunIdRef.current !== runId) throw createAbortError();

          imageData = extractDetectionImageData(renderCanvas, DETECTION_SIZE);
        } catch (err) {
          renderCanvas.width = 0;
          renderCanvas.height = 0;
          if (typeof page.cleanup === 'function') {
            page.cleanup();
          }
          throw err;
        }

        if (typeof page.cleanup === 'function') {
          page.cleanup();
        }

        const workerPromise = sendImageDataToWorker(
          imageData,
          detWidth,
          detHeight,
          pageIndex,
          runId,
          'pdf'
        ).catch((err) => {
          if (err?.name === 'AbortError' || activeRunIdRef.current !== runId) {
            throw createAbortError();
          }
          if (isFatalWorkerError(err)) {
            throw err;
          }
          failedPageCount += 1;
          lastPageError = err;
          return null;
        });
        pagePromises.push(workerPromise);

        const thumbPromise = canvasToObjectUrl(renderCanvas)
          .then((url) => {
            if (activeRunIdRef.current !== runId) {
              URL.revokeObjectURL(url);
              return null;
            }
            objectUrlsRef.current.push(url);
            pageThumbnailsRef.current[pageIndex] = url;
            if (pageIndex === 0) {
              setOriginalImage(url);
            }
            return url;
          })
          .catch(() => null)
          .finally(() => {
            renderCanvas.width = 0;
            renderCanvas.height = 0;
          });
        thumbnailPromisesRef.current.set(pageIndex, thumbPromise);
      }

      await Promise.all(pagePromises);
      if (activeRunIdRef.current !== runId) {
        throw createAbortError();
      }
      if (
        resultsAccumulator.current.length === 0 &&
        failedPageCount >= totalPages &&
        totalPages > 0
      ) {
        throw (
          lastPageError ||
          Object.assign(new Error('Detection Error'), { isWorkerError: true })
        );
      }
    },
    [sendImageDataToWorker, announce]
  );

  const processFile = useCallback(
    async (uploadedFile) => {
      if (!uploadedFile || isUploadBlockedStatus(status)) return;

      const validation = validateUploadedFile(uploadedFile);
      if (!validation.ok) {
        clearWorkingState();
        announce('');
        setSourceFileName(uploadedFile.name || 'Unsupported file');
        setErrorMessage({
          title: validation.title,
          detail: validation.detail
        });
        setStatus('error');
        return;
      }

      const runId = ++activeRunIdRef.current;
      clearWorkingState();
      setSourceFileName(uploadedFile.name || 'Pasted Image');
      setStatus('processing');
      announce(
        validation.isPdf
          ? 'Scanning PDF for shipping labels.'
          : 'Scanning image for shipping labels.'
      );

      try {
        if (validation.isPdf) {
          await processPdf(uploadedFile, runId);
        } else {
          const imageUrl = URL.createObjectURL(uploadedFile);
          objectUrlsRef.current.push(imageUrl);
          totalPagesRef.current = 1;
          sourceTypeRef.current = 'image';
          setSourcePageCount(1);
          pageThumbnailsRef.current = [imageUrl];
          setOriginalImage(imageUrl);
          setScanningProgress({ current: 0, total: 1 });

          await dispatchImageToWorker(imageUrl, 0, runId);
        }
      } catch (err) {
        if (err?.name === 'AbortError' || activeRunIdRef.current !== runId) {
          return;
        }
        activeRunIdRef.current += 1;
        clearWorkingState();
        announce('');
        setSourceFileName(uploadedFile.name || 'Pasted Image');
        setErrorMessage(formatDetectorError(err));
        setStatus('error');
      }
    },
    [status, clearWorkingState, processPdf, dispatchImageToWorker, announce]
  );
  const handleIncomingFiles = useCallback(
    (files) => {
      if (!files || files.length === 0) return;
      const currentStatus = statusRef.current;

      if (currentStatus === 'model-error') {
        return;
      }

      if (currentStatus === 'processing') {
        setIntakeNotice({ kind: 'busy', message: BUSY_DROP_NOTICE });
        announce(BUSY_DROP_NOTICE);
        return;
      }

      const primaryFile = files[0];

      if (currentStatus === 'loading') {
        pendingFileRef.current = primaryFile;
        if (files.length > 1) {
          const msg = buildMultiFileNotice(files.length, { queued: true });
          setIntakeNotice({ kind: 'multi-file', message: msg });
          announce(msg);
        } else {
          setIntakeNotice(null);
          announce(
            'File queued. It will start cropping automatically once the label detector finishes loading.'
          );
        }
        return;
      }

      if (files.length > 1) {
        const msg = buildMultiFileNotice(files.length);
        setIntakeNotice({ kind: 'multi-file', message: msg });
      } else {
        setIntakeNotice(null);
      }

      processFile(primaryFile);
    },
    [processFile, announce]
  );

  useEffect(() => {
    if (status === 'ready' && pendingFileRef.current) {
      const queuedFile = pendingFileRef.current;
      pendingFileRef.current = null;
      processFile(queuedFile);
    }
  }, [status, processFile]);

  useEffect(() => {
    if (status !== 'processing') {
      setIntakeNotice((prev) => (prev?.kind === 'busy' ? null : prev));
    }
  }, [status]);

  useEffect(() => {
    const handlePaste = (e) => {
      if (isUploadBlockedStatus(status)) return;
      const items = e.clipboardData?.items;
      if (!items) return;
      for (const item of items) {
        if (item.type.startsWith('image/') || item.type === 'application/pdf') {
          const blob = item.getAsFile();
          if (blob) {
            e.preventDefault();
            handleIncomingFiles([blob]);
            break;
          }
        }
      }
    };
    window.addEventListener('paste', handlePaste);
    return () => window.removeEventListener('paste', handlePaste);
  }, [status, handleIncomingFiles]);

  useEffect(() => {
    const resetDragState = () => {
      dragDepthRef.current = 0;
      setIsDragging(false);
    };

    const handleWindowDragEnter = (e) => {
      if (!hasFileDragPayload(e.dataTransfer)) return;
      e.preventDefault();
      if (statusRef.current === 'model-error') return;
      dragDepthRef.current += 1;
      setIsDragging(true);
    };

    const handleWindowDragOver = (e) => {
      if (!hasFileDragPayload(e.dataTransfer)) return;
      e.preventDefault();
      if (e.dataTransfer) {
        try {
          e.dataTransfer.dropEffect =
            statusRef.current === 'model-error' ? 'none' : 'copy';
        } catch {
          // Ignore read-only dropEffect in synthetic events
        }
      }
    };

    const handleWindowDragLeave = (e) => {
      if (!hasFileDragPayload(e.dataTransfer) && dragDepthRef.current === 0) {
        return;
      }
      dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
      if (dragDepthRef.current === 0) {
        setIsDragging(false);
      }
    };

    const handleWindowDrop = (e) => {
      const files = extractDroppedFiles(e.dataTransfer);
      const isFileDrop = files.length > 0 || hasFileDragPayload(e.dataTransfer);
      resetDragState();
      if (!isFileDrop) return;
      e.preventDefault();
      if (statusRef.current === 'model-error') return;
      if (files.length > 0) {
        handleIncomingFiles(files);
      }
    };

    const handleWindowKeyDown = (e) => {
      if (e.key === 'Escape' && dragDepthRef.current > 0) {
        resetDragState();
      }
    };

    window.addEventListener('dragenter', handleWindowDragEnter);
    window.addEventListener('dragover', handleWindowDragOver);
    window.addEventListener('dragleave', handleWindowDragLeave);
    window.addEventListener('drop', handleWindowDrop);
    window.addEventListener('blur', resetDragState);
    window.addEventListener('keydown', handleWindowKeyDown);

    return () => {
      window.removeEventListener('dragenter', handleWindowDragEnter);
      window.removeEventListener('dragover', handleWindowDragOver);
      window.removeEventListener('dragleave', handleWindowDragLeave);
      window.removeEventListener('drop', handleWindowDrop);
      window.removeEventListener('blur', resetDragState);
      window.removeEventListener('keydown', handleWindowKeyDown);
    };
  }, [handleIncomingFiles]);

  const handleFileUpload = (e) => {
    if (isUploadBlockedStatus(status)) return;
    const files = e.target.files ? Array.from(e.target.files) : [];
    if (files.length > 0) handleIncomingFiles(files);
  };

  const rerenderActiveCrop = useCallback(
    (nextRotation, nextFitMode) => {
      const activeCrop = activeCropRef.current;
      const canvas = processedCanvasRef.current;
      if (!activeCrop || !canvas) return false;

      const layout = renderCroppedLabelToCanvas(canvas, activeCrop, {
        rotationDeg: nextRotation,
        fitMode: nextFitMode,
        targetWidth: CONFIG.TARGET_WIDTH,
        targetHeight: CONFIG.TARGET_HEIGHT
      });
      if (!layout) return false;

      const seq = ++processedImageSeqRef.current;
      publishCanvasBlob(canvas, seq);
      return true;
    },
    [publishCanvasBlob]
  );

  const handleRotate = (angle = 90) => {
    if (!processedImage || !activeCropRef.current) return;
    const nextRotation = normalizeRotationDeg(rotationDegRef.current + angle);
    rotationDegRef.current = nextRotation;
    setRotationDeg(nextRotation);
    if (!rerenderActiveCrop(nextRotation, fitModeRef.current)) return;

    announce(
      nextRotation === 0
        ? 'Label rotated to 0 degrees. Ready to print.'
        : `Label rotated to ${nextRotation} degrees.`
    );
  };

  const handleResetRotation = () => {
    if (activeCropRef.current) {
      rotationDegRef.current = 0;
      setRotationDeg(0);
      rerenderActiveCrop(0, fitModeRef.current);
      announce('Label orientation reset to 0 degrees.');
    } else if (allDetections[detectionIndex]) {
      applyCrop(allDetections[detectionIndex], detectionIndex);
      announce('Label orientation reset to 0 degrees.');
    }
  };

  const handleFitModeChange = (nextMode) => {
    if (!processedImage || !activeCropRef.current || nextMode === fitModeRef.current) {
      return;
    }
    fitModeRef.current = nextMode;
    setFitMode(nextMode);
    if (!rerenderActiveCrop(rotationDegRef.current, nextMode)) return;

    announce(
      nextMode === FIT_MODES.FIT
        ? 'Fit Ratio enabled. Aspect ratio locked for 4 by 6 thermal printing.'
        : 'Fill 4 by 6 enabled. Label scaled edge to edge.'
    );
  };

  const pinPrintUrl = useCallback((url) => {
    if (!url || !url.startsWith('blob:')) return;
    const nextCount = (pendingPrintUrlsRef.current.get(url) || 0) + 1;
    pendingPrintUrlsRef.current.set(url, nextCount);
  }, []);

  const releasePrintUrl = useCallback((url) => {
    if (!url || !url.startsWith('blob:')) return;
    const prevCount = pendingPrintUrlsRef.current.get(url) || 0;
    if (prevCount <= 1) {
      pendingPrintUrlsRef.current.delete(url);
      if (deferredRevokeUrlsRef.current.has(url)) {
        deferredRevokeUrlsRef.current.delete(url);
        URL.revokeObjectURL(url);
      }
    } else {
      pendingPrintUrlsRef.current.set(url, prevCount - 1);
    }
  }, []);

  const releaseAllPrintPins = useCallback(() => {
    for (const url of Array.from(pendingPrintUrlsRef.current.keys())) {
      pendingPrintUrlsRef.current.delete(url);
      if (deferredRevokeUrlsRef.current.has(url)) {
        deferredRevokeUrlsRef.current.delete(url);
        URL.revokeObjectURL(url);
      }
    }
  }, []);

  useEffect(() => {
    isMountedRef.current = true;
    const handleAfterPrint = () => {
      document.documentElement.removeAttribute(PRINT_ACTIVE_ATTR);
      releaseAllPrintPins();
    };
    window.addEventListener('afterprint', handleAfterPrint);
    return () => {
      isMountedRef.current = false;
      window.removeEventListener('afterprint', handleAfterPrint);
      document.documentElement.removeAttribute(PRINT_ACTIVE_ATTR);
      releaseAllPrintPins();
    };
  }, [releaseAllPrintPins]);

  const handlePrint = async () => {
    if (status !== 'success' || !processedImage || isPreparingPrintRef.current) {
      return;
    }

    const printUrl = processedImage;
    isPreparingPrintRef.current = true;
    pinPrintUrl(printUrl);

    try {
      const ready = await waitForImageReady(printImageRef.current);
      if (
        !ready ||
        !isMountedRef.current ||
        processedImageUrlRef.current !== printUrl
      ) {
        releasePrintUrl(printUrl);
        return;
      }

      document.documentElement.setAttribute(PRINT_ACTIVE_ATTR, 'true');
      isPreparingPrintRef.current = false;
      window.print();
    } catch {
      document.documentElement.removeAttribute(PRINT_ACTIVE_ATTR);
      releasePrintUrl(printUrl);
    } finally {
      isPreparingPrintRef.current = false;
    }
  };

  const activeDetectionIndex =
    detectionIndex >= 0 && detectionIndex < allDetections.length
      ? detectionIndex
      : 0;
  const activeCand = allDetections[activeDetectionIndex] || null;

  const loadModalPage = useCallback(
    async (pageIndex) => {
      const runId = activeRunIdRef.current;
      const isStale = () => activeRunIdRef.current !== runId;

      if (sourceTypeRef.current === 'pdf' && pdfDocRef.current) {
        const fullCanvas = await renderFullResPdfPage(pageIndex, isStale);
        if (!fullCanvas || isStale()) return null;

        let src = modalPageUrlsRef.current.get(pageIndex);
        if (!src) {
          src = await canvasToObjectUrl(fullCanvas, 'image/jpeg', 0.92);
          if (isStale()) {
            URL.revokeObjectURL(src);
            return null;
          }
          modalPageUrlsRef.current.set(pageIndex, src);
        }
        return {
          src,
          width: fullCanvas.width,
          height: fullCanvas.height
        };
      }

      if (sourceImageRef.current) {
        const img = sourceImageRef.current;
        const src = pageThumbnailsRef.current[0] || img.src;
        return {
          src,
          width: img.naturalWidth || img.width,
          height: img.naturalHeight || img.height
        };
      }

      return null;
    },
    [renderFullResPdfPage]
  );

  const openManualCropModal = useCallback((triggerEl = null) => {
    cropModalTriggerRef.current = triggerEl || document.activeElement;
    setCropModalOpen(true);
  }, []);

  const closeManualCropModal = useCallback(() => {
    setCropModalOpen(false);
    const trigger = cropModalTriggerRef.current;
    cropModalTriggerRef.current = null;
    requestAnimationFrame(() => {
      if (trigger && typeof trigger.focus === 'function' && trigger.isConnected) {
        trigger.focus();
      }
    });
  }, []);

  const handleApplyManualCrop = useCallback(
    ({
      boundingBox,
      pageSrc,
      pageIndex,
      pageNum,
      pageTotal,
      pageWidth,
      pageHeight
    }) => {
      const wasError = statusRef.current === 'error';
      const currentSourceType =
        sourceTypeRef.current || (pdfDocRef.current ? 'pdf' : 'image');

      setCropModalOpen(false);

      if (wasError || allDetections.length === 0) {
        const manualDetection = {
          boundingBox,
          confidence: 1,
          pageSrc,
          pageIndex,
          pageNum,
          pageTotal: pageTotal || totalPagesRef.current || 1,
          pageWidth,
          pageHeight,
          sourceType: currentSourceType,
          isManual: true,
          label: 'Manual Crop'
        };
        resultsAccumulator.current = [manualDetection];
        setAllDetections([manualDetection]);
        applyCrop(manualDetection, 0);
        announce('Manual crop applied. Ready to print or download.');
        cropModalTriggerRef.current = null;
        requestAnimationFrame(() => {
          successHeadingRef.current?.focus();
        });
      } else {
        const idx =
          detectionIndex >= 0 && detectionIndex < allDetections.length
            ? detectionIndex
            : 0;
        const existing = allDetections[idx];
        const updated = {
          ...existing,
          boundingBox,
          pageSrc,
          pageIndex,
          pageNum,
          pageTotal: pageTotal || existing.pageTotal || totalPagesRef.current || 1,
          pageWidth,
          pageHeight,
          sourceType: existing.sourceType || currentSourceType,
          isManual: true
        };
        const nextDetections = allDetections.map((item, i) =>
          i === idx ? updated : item
        );
        resultsAccumulator.current = nextDetections;
        setAllDetections(nextDetections);
        applyCrop(updated, idx);
        announce(
          `Crop updated for Label #${idx + 1}, page ${pageNum} of ${updated.pageTotal}. Ready to print or download.`
        );
        const trigger = cropModalTriggerRef.current;
        cropModalTriggerRef.current = null;
        requestAnimationFrame(() => {
          if (trigger && typeof trigger.focus === 'function' && trigger.isConnected) {
            trigger.focus();
          }
        });
      }
    },
    [allDetections, detectionIndex, applyCrop, announce, successHeadingRef]
  );

  useEffect(() => {
    candidateOptionRefs.current.length = allDetections.length;
  }, [allDetections.length]);

  const handleCandidateOptionKeyDown = useCallback(
    (event, currentIdx) => {
      const count = allDetections.length;
      if (count === 0) return;

      let nextIdx;
      switch (event.key) {
        case 'ArrowDown':
          nextIdx = (currentIdx + 1) % count;
          break;
        case 'ArrowUp':
          nextIdx = (currentIdx - 1 + count) % count;
          break;
        case 'Home':
          nextIdx = 0;
          break;
        case 'End':
          nextIdx = count - 1;
          break;
        default:
          return;
      }

      event.preventDefault();
      candidateOptionRefs.current[nextIdx]?.focus();
      const nextCand = allDetections[nextIdx];
      if (nextIdx !== activeDetectionIndex && nextCand) {
        applyCrop(nextCand, nextIdx);
        announce(
          `Selected Label #${nextIdx + 1} of ${allDetections.length}, page ${nextCand.pageNum || 1} of ${nextCand.pageTotal || 1}.`
        );
      }
    },
    [allDetections, activeDetectionIndex, applyCrop, announce]
  );
  const intakeMeta =
    status === 'model-error'
      ? 'Detector offline'
      : status === 'loading'
        ? 'Loading detector...'
        : sourceFileName;

  return (
    <>
      <div className="workbench-page" data-state={status}>
      <div
        className="sr-only"
        role="status"
        aria-live="polite"
        aria-atomic="true"
      >
        {announcement}
      </div>

      {/* TOP INSTRUMENT BAR / MASTHEAD */}
      <header className="app-masthead">
        <div className="masthead-inner">
          <div className="brand-lockup">
            <BrandLogo size={42} />
            <div className="brand-titles">
              <h1>Crop This Label</h1>
              <p>4×6 Thermal Label Cropper</p>
            </div>
          </div>

          <span className="wasm-pill">
            <ShieldCheck size={14} aria-hidden="true" />
            <span>Local Processing · Files never leave your browser</span>
          </span>

          <div className="masthead-actions">
            <button
              type="button"
              className="kraft-btn"
              onClick={toggleTheme}
              aria-pressed={theme === 'dark'}
              aria-label={
                theme === 'dark'
                  ? 'Light Ink, switch to light theme'
                  : 'Dark Ink, switch to dark theme'
              }
            >
              {theme === 'dark' ? (
                <Sun size={14} aria-hidden="true" />
              ) : (
                <Moon size={14} aria-hidden="true" />
              )}
              <span>{theme === 'dark' ? 'Light Ink' : 'Dark Ink'}</span>
            </button>
            <a
              href={COFFEE_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="kraft-btn"
            >
              <Coffee size={14} aria-hidden="true" />
              <span>Buy Me a Coffee</span>
            </a>
          </div>
        </div>
      </header>

      {/* PROGRESSIVE FOCUS WORKBENCH (STEP 1 -> STEP 2 SEPARATED STATIONS) */}
      <main className="workbench-shell">
        {/* STEP 1: SOURCE DOCUMENT & INTAKE CONTROL */}
        <WorkbenchSection
          className="zone-intake"
          titleId="zoneIntakeTitle"
          title="STEP 1 · SOURCE DOCUMENT"
          meta={intakeMeta}
          metaTitle={intakeMeta}
        >
          <div className="intake-body">
            <input
              ref={fileInputRef}
              type="file"
              accept=".pdf,image/png,image/jpeg,image/webp"
              onChange={handleFileUpload}
              disabled={isUploadBlockedStatus(status)}
              style={{ display: 'none' }}
            />

            <IntakeNotice
              notice={intakeNotice}
              onDismiss={() => setIntakeNotice(null)}
            />

            {status === 'model-error' && (
              <div className="error-callout" role="alert">
                <h3 ref={errorHeadingRef} tabIndex={-1}>
                  {errorMessage?.title || MODEL_LOAD_ERROR_MESSAGE.title}
                </h3>
                <p>
                  {errorMessage?.detail || MODEL_LOAD_ERROR_MESSAGE.detail}
                </p>
                <div className="source-actions-row">
                  <button
                    type="button"
                    className="kraft-btn"
                    onClick={handleRetryModelLoad}
                  >
                    <RefreshCw size={14} aria-hidden="true" />
                    <span>Retry Loading Model</span>
                  </button>
                </div>
              </div>
            )}

            {(status === 'loading' || status === 'ready') && (
              <>
                <FileDropzone
                  status={status}
                  isDragging={isDragging}
                  triggerRef={dropzoneRef}
                  onBrowse={() => fileInputRef.current?.click()}
                />

                <p className="progressive-hint">
                  We'll automatically find and crop your 4×6 label.
                </p>

                <div className="carrier-ledger-note">
                  ALL MAJOR SHIPPING CARRIERS SUPPORTED
                </div>
              </>
            )}

            {status === 'processing' && (
              <div className="source-sheet-preview">
                <div className="sheet-thumb">
                  {originalImage && (
                    <img
                      src={originalImage}
                      alt="Scanning document page"
                      className="sheet-thumb-img"
                    />
                  )}
                  <span className="sheet-bbox-badge">SCANNING...</span>
                </div>
                <div className="source-summary">
                  <h3 ref={processingHeadingRef} tabIndex={-1}>
                    {scanningProgress.total > 1
                      ? `Finding your shipping label (page ${Math.min(
                          scanningProgress.current + 1,
                          scanningProgress.total
                        )} of ${scanningProgress.total})...`
                      : 'Finding your shipping label...'}
                  </h3>
                  <p>
                    Scanning your document and cropping it to 4×6 format.
                  </p>
                  <span className="zone-meta">
                    100% PRIVATE · NEVER LEAVES YOUR BROWSER
                  </span>
                  <div className="source-actions-row" style={{ marginTop: 'var(--space-3)' }}>
                    <button
                      type="button"
                      className="kraft-btn"
                      onClick={handleCancelProcessing}
                    >
                      <X size={14} />
                      <span>Cancel</span>
                    </button>
                  </div>
                </div>
              </div>
            )}

            {status === 'success' && (
              <>
                <div className="source-sheet-preview">
                  <button
                    type="button"
                    className="sheet-thumb sheet-thumb-btn"
                    onClick={(e) => openManualCropModal(e.currentTarget)}
                    aria-label="Adjust crop on source document"
                    title="Click to adjust crop"
                  >
                    {originalImage && (
                      <img
                        src={originalImage}
                        alt="Detected shipping label page"
                        className="sheet-thumb-img"
                      />
                    )}
                    {activeCand && (
                      <svg
                        className="sheet-bbox-svg"
                        viewBox={`0 0 ${activeCand.pageWidth || 1700} ${activeCand.pageHeight || 2200}`}
                        preserveAspectRatio="xMidYMid meet"
                        aria-hidden="true"
                      >
                        <rect
                          x={activeCand.boundingBox[0]}
                          y={activeCand.boundingBox[1]}
                          width={activeCand.boundingBox[2]}
                          height={activeCand.boundingBox[3]}
                          className="sheet-bbox-rect"
                        />
                      </svg>
                    )}
                    {activeCand && (
                      <span className="sheet-bbox-badge">
                        Label #{activeDetectionIndex + 1}
                      </span>
                    )}
                  </button>
                  <div className="source-summary">
                    <h3 ref={successHeadingRef} tabIndex={-1}>
                      {allDetections.length}{' '}
                      {allDetections.length === 1
                        ? 'shipping label'
                        : 'shipping labels'}{' '}
                      found
                    </h3>
                    <p>
                      Cropped, auto-oriented, and sized for a 4×6 thermal printer.
                    </p>
                    <div className="source-actions-row">
                      <button
                        type="button"
                        className="kraft-btn"
                        onClick={(e) => openManualCropModal(e.currentTarget)}
                      >
                        <Crop size={14} aria-hidden="true" />
                        <span>Adjust Crop</span>
                      </button>
                      <button
                        type="button"
                        className="kraft-btn"
                        onClick={() => fileInputRef.current?.click()}
                      >
                        <Upload size={14} />
                        <span>Upload New File</span>
                      </button>
                      <button
                        type="button"
                        className="kraft-btn"
                        onClick={reset}
                      >
                        <span>Clear</span>
                      </button>
                    </div>
                  </div>
                </div>

                <div className="candidate-strip">
                  <span id="candidate-strip-heading" className="strip-heading">
                    Found Labels ({allDetections.length}):
                  </span>
                  <div
                    className="candidate-listbox"
                    role="listbox"
                    aria-labelledby="candidate-strip-heading"
                  >
                    {allDetections.map((cand, idx) => (
                      <button
                        key={`${cand.pageNum}-${idx}`}
                        ref={(el) => {
                          candidateOptionRefs.current[idx] = el;
                        }}
                        type="button"
                        role="option"
                        aria-selected={idx === activeDetectionIndex}
                        tabIndex={idx === activeDetectionIndex ? 0 : -1}
                        className="cand-btn"
                        onClick={() => {
                          applyCrop(cand, idx);
                          announce(
                            `Selected Label #${idx + 1} of ${allDetections.length}, page ${cand.pageNum || 1} of ${cand.pageTotal || 1}.`
                          );
                        }}
                        onKeyDown={(event) =>
                          handleCandidateOptionKeyDown(event, idx)
                        }
                      >
                        <div>
                          <span className="cand-meta-primary">
                            Label #{idx + 1} · Page {cand.pageNum || 1} of{' '}
                            {cand.pageTotal || 1}
                          </span>
                        </div>
                        <span className="cand-score-pill">
                          {cand.isManual
                            ? 'Manual Crop'
                            : idx === 0
                              ? `Best Match · ${Math.round(cand.confidence * 100)}%`
                              : `${Math.round(cand.confidence * 100)}% Match`}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              </>
            )}

            {status === 'error' && (
              <div className="error-callout" role="alert">
                <h3 ref={errorHeadingRef} tabIndex={-1}>
                  {errorMessage?.title || DEFAULT_ERROR_MESSAGE.title}
                </h3>
                <p>{errorMessage?.detail || DEFAULT_ERROR_MESSAGE.detail}</p>
                <div className="source-actions-row">
                  {sourcePageCount > 0 && (
                    <button
                      type="button"
                      className="kraft-btn-primary"
                      onClick={(e) => openManualCropModal(e.currentTarget)}
                    >
                      <Crop size={15} aria-hidden="true" />
                      <span>Crop Manually</span>
                    </button>
                  )}
                  {errorMessage?.canReloadModel && (
                    <button
                      type="button"
                      className="kraft-btn"
                      onClick={handleRetryModelLoad}
                    >
                      <RefreshCw size={14} aria-hidden="true" />
                      <span>Retry Loading Model</span>
                    </button>
                  )}
                  <button
                    type="button"
                    className="kraft-btn"
                    onClick={() => fileInputRef.current?.click()}
                  >
                    <Upload size={14} />
                    <span>Try Another File</span>
                  </button>
                  <button
                    type="button"
                    className="kraft-btn"
                    onClick={reset}
                  >
                    <span>Clear</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        </WorkbenchSection>

        {/* STEP 2: CALIBRATED 4x6 THERMAL OUTPUT STAGE */}
        <WorkbenchSection
          className="zone-stage"
          titleId="zoneStageTitle"
          title="STEP 2 · YOUR 4×6 LABEL"
          meta={`4" × 6" · ${fitMode === FIT_MODES.FIT ? 'FIT LOCKED' : 'FILL 4×6'} · ${rotationDeg > 0 ? `ROTATED ${rotationDeg}°` : 'READY TO PRINT'}`}
        >

          <canvas ref={processedCanvasRef} style={{ display: 'none' }} />

          <div className="stage-workspace">
            <div className="stage-dimension-bar">
              <span>← 4 INCHES →</span>
              <span>6 INCHES TALL</span>
            </div>

            <div className="stage-sheet-rig">
              <div className="label-sheet-frame">
                {processedImage ? (
                  <img
                    src={processedImage}
                    alt="Cropped 4x6 thermal shipping label"
                    className="cropped-label-img"
                  />
                ) : (
                  <div className="empty-stage-blueprint">
                    <BrandLogo size={52} />
                    <h3>Finding your label...</h3>
                    <p>
                      Your cropped 4" × 6" shipping label will appear here
                      automatically.
                    </p>
                    <span className="zone-meta">
                      4" × 6" THERMAL FORMAT
                    </span>
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* ORIENTATION & PRIMARY COMPLETION BAR */}
          <div className="stage-controls-bar">
            <div
              className="transform-group"
              role="group"
              aria-label="Label Orientation Controls"
            >
              <button
                type="button"
                className="kraft-btn"
                onClick={() => handleRotate(90)}
                disabled={!processedImage}
              >
                <RotateCw size={14} />
                <span>Rotate 90°</span>
              </button>
              <button
                type="button"
                className="kraft-btn"
                onClick={() => handleRotate(180)}
                disabled={!processedImage}
              >
                <FlipVertical size={14} />
                <span>Flip 180°</span>
              </button>
              <button
                type="button"
                className="kraft-btn"
                onClick={handleResetRotation}
                disabled={!processedImage}
              >
                <RotateCcw size={14} />
                <span>Reset</span>
              </button>
              <div
                className="fit-mode-toggle"
                role="group"
                aria-label="Label scaling mode"
              >
                <button
                  type="button"
                  className="fit-mode-btn"
                  aria-pressed={fitMode === FIT_MODES.FIT}
                  onClick={() => handleFitModeChange(FIT_MODES.FIT)}
                  disabled={!processedImage}
                >
                  Fit Ratio
                </button>
                <button
                  type="button"
                  className="fit-mode-btn"
                  aria-pressed={fitMode === FIT_MODES.FILL}
                  onClick={() => handleFitModeChange(FIT_MODES.FILL)}
                  disabled={!processedImage}
                >
                  Fill 4×6
                </button>
              </div>
            </div>

            <div className="export-group">
              <button
                type="button"
                className="kraft-btn"
                onClick={handlePrint}
                disabled={status !== 'success' || !processedImage}
              >
                <Printer size={15} />
                <span>Print 4×6 Label</span>
              </button>
              <button
                type="button"
                className="kraft-btn-primary"
                disabled={status !== 'success' || !processedImage}
                onClick={() => {
                  if (status !== 'success' || !processedImage) return;
                  const link = document.createElement('a');
                  link.href = processedImage;
                  link.download = `label_4x6_${Date.now()}.png`;
                  link.click();
                }}
              >
                <Download size={16} />
                <span>Download 4×6 PNG</span>
              </button>
            </div>
          </div>
        </WorkbenchSection>
      </main>
        <GlobalDropOverlay isOpen={isDragging} status={status} />

        {cropModalOpen && (
          <ManualCropModal
            pageTotal={Math.max(1, sourcePageCount)}
            initialPageIndex={
              status === 'success' && activeCand ? activeCand.pageIndex ?? 0 : 0
            }
            initialDetection={status === 'success' ? activeCand : null}
            loadPage={loadModalPage}
            onCancel={closeManualCropModal}
            onApply={handleApplyManualCrop}
          />
        )}
      </div>

      {status === 'success' && processedImage && (
        <div className="print-sheet" aria-hidden="true">
          <img
            ref={printImageRef}
            src={processedImage}
            alt="Cropped 4x6 thermal shipping label"
            className="print-sheet-img"
          />
        </div>
      )}
    </>
  );
}

export default App;
