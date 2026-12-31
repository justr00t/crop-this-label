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
  X,
  ExternalLink,
  SlidersHorizontal,
  FileText
} from 'lucide-react';
import * as pdfjsLib from 'pdfjs-dist/build/pdf.mjs';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import modelUrl from './assets/label-model.onnx';
import { BrandLogo } from './components/BrandLogo';
import { FileDropzone } from './components/FileDropzone';
import { ManualCropModal } from './components/ManualCropModal';
import { PrinterGuideDrawer } from './components/PrinterGuideDrawer';
import { GlobalDropOverlay } from './components/GlobalDropOverlay';
import { IntakeNotice } from './components/IntakeNotice';
import { ExportToast } from './components/ExportToast';
import { WorkbenchSection } from './components/WorkbenchSection';
import { useWorkbenchAccessibility } from './hooks/useWorkbenchAccessibility';
import {
  applyThemeToDocument,
  createToastDismissalTimestamp,
  isExportToastSuppressed,
  readPreferences,
  writePreferences
} from './utils/preferences';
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
import {
  PDF_PAGE_BATCH_SIZE,
  sortDetections,
  findBestMatchId,
  buildLabelFilename,
  buildLabelPdfFilename,
  buildBatchPdfFilename,
  getBatchProgressSummary
} from './utils/batchWorkflow';
import {
  create4x6PdfFromSources,
  triggerPdfDownload,
  clearCanvas
} from './utils/pdfExport';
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
import {
  ERROR_CATEGORIES,
  getRecoveryTips,
  classifyFileFormat,
  detectBrowserFamily,
  buildGitHubIssueUrl
} from './utils/errorRecovery';
import { generateSampleCarrierSheetFile } from './utils/sampleCarrierSheet';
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
const PDF_RENDER_SCALE = 4.0;
const MAX_CANVAS_EDGE = 4096;
const MAX_CANVAS_PIXELS = 16 * 1024 * 1024; // 16 MP

const DEFAULT_ERROR_MESSAGE = {
  title: 'No shipping label found',
  detail:
    'Please check that you uploaded a valid shipping label PDF or screenshot and try again.',
  category: ERROR_CATEGORIES.ZERO_DETECTION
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
      category: ERROR_CATEGORIES.VALIDATION,
      title: 'No file selected',
      detail: 'Please select a shipping label PDF, PNG, JPG, or WEBP file.'
    };
  }

  if (file.size === 0) {
    return {
      ok: false,
      category: ERROR_CATEGORIES.VALIDATION,
      title: 'Empty file',
      detail: 'The selected file is empty. Please upload a valid shipping label PDF or image.'
    };
  }

  if (file.size > MAX_FILE_SIZE_BYTES) {
    const maxMb = Math.round(MAX_FILE_SIZE_BYTES / (1024 * 1024));
    return {
      ok: false,
      category: ERROR_CATEGORIES.FILE_SIZE,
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
        category: ERROR_CATEGORIES.VALIDATION,
        title: 'Unsupported file type',
        detail: 'Please upload a PDF, PNG, JPG, or WEBP shipping label.'
      };
    }
    return { ok: true, isPdf: mime === 'application/pdf' };
  }

  if (!ALLOWED_EXTENSIONS.has(ext)) {
    return {
      ok: false,
      category: ERROR_CATEGORIES.VALIDATION,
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

function App() {
  const [status, setStatus] = useState('loading');
  const [theme, setTheme] = useState(
    () => document.documentElement.getAttribute('data-theme') || 'light'
  );
  const [defaultRotationDeg, setDefaultRotationDeg] = useState(
    () => readPreferences().defaultRotationDeg
  );
  const [exportToast, setExportToast] = useState(null);
  const [isDragging, setIsDragging] = useState(false);
  const [intakeNotice, setIntakeNotice] = useState(null);
  const [sourceFileName, setSourceFileName] = useState('Waiting for file');
  const [originalImage, setOriginalImage] = useState(null);
  const [processedImage, setProcessedImage] = useState(null);
  const [allDetections, setAllDetections] = useState([]);
  const [detectionIndex, setDetectionIndex] = useState(0);
  const [rotationDeg, setRotationDeg] = useState(defaultRotationDeg);
  const [sortMode, setSortMode] = useState('page');
  const [labelStateById, setLabelStateById] = useState({});
  const [pdfTotalPages, setPdfTotalPages] = useState(0);
  const [scannedPageCount, setScannedPageCount] = useState(0);
  const [isScanningMore, setIsScanningMore] = useState(false);
  const [isBatchExporting, setIsBatchExporting] = useState(false);
  const [isPdfExporting, setIsPdfExporting] = useState(false);
  const [isGeneratingSample, setIsGeneratingSample] = useState(false);
  const [fitMode, setFitMode] = useState(FIT_MODES.FIT);
  const [scanningProgress, setScanningProgress] = useState({ current: 0, total: 0 });
  const [errorMessage, setErrorMessage] = useState(null);
  const [sourcePageCount, setSourcePageCount] = useState(0);
  const [cropModalOpen, setCropModalOpen] = useState(false);
  const [printerGuideOpen, setPrinterGuideOpen] = useState(false);
  const [printNotice, setPrintNotice] = useState(null);
  const [batchPrintImages, setBatchPrintImages] = useState(null);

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
  const batchPrintImageRefs = useRef([]);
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
  const lastFileTypeRef = useRef('unknown');
  const cropModalTriggerRef = useRef(null);
  const printerGuideTriggerRef = useRef(null);
  const activeCropRef = useRef(null);
  const defaultRotationDegRef = useRef(defaultRotationDeg);
  const rotationDegRef = useRef(rotationDeg);
  const toastDismissedInSessionRef = useRef(false);
  const fitModeRef = useRef(FIT_MODES.FIT);
  const totalPagesRef = useRef(0);
  const pdfTotalPagesRef = useRef(0);
  const scannedPageCountRef = useRef(0);
  const isAppendingChunkRef = useRef(false);
  const sortModeRef = useRef('page');
  const labelStateByIdRef = useRef({});
  const activeLabelIdRef = useRef(null);
  const detectionIdCounterRef = useRef(0);
  const croppedCacheRef = useRef(new Map());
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
    const { ok } = writePreferences({ theme: next });
    if (!ok) {
      hasManualThemeOverrideRef.current = true;
    }
  };

  const triggerExportToast = useCallback((kind, count = 1) => {
    if (toastDismissedInSessionRef.current) return;
    if (isExportToastSuppressed(readPreferences())) return;

    const message =
      kind === 'print'
        ? count > 1
          ? `${count} labels sent to printer.`
          : '4×6 label sent to printer.'
        : count > 1
          ? `${count} label PNGs downloaded.`
          : '4×6 label PNG downloaded.';

    setExportToast({ kind, message });
  }, []);

  const dismissExportToast = useCallback(() => {
    toastDismissedInSessionRef.current = true;
    setExportToast(null);
    writePreferences({
      toastDismissedUntil: createToastDismissalTimestamp()
    });
  }, []);

  useEffect(() => {
    if (typeof window.matchMedia !== 'function') {
      return undefined;
    }

    const mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
    const handleSchemeChange = (event) => {
      if (hasManualThemeOverrideRef.current || readPreferences().theme !== null) {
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
    pdfTotalPagesRef.current = 0;
    scannedPageCountRef.current = 0;
    isAppendingChunkRef.current = false;
    activeLabelIdRef.current = null;
    detectionIdCounterRef.current = 0;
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
        const docPageTotal = pdfTotalPagesRef.current || totalPagesRef.current || 1;
        const pageCandidates = candidates.map((c, localIdx) => ({
          ...c,
          id: `label-p${pending.pageIndex + 1}-${localIdx + 1}-${++detectionIdCounterRef.current}`,
          pageIndex: pending.pageIndex,
          pageNum: pending.pageIndex + 1,
          pageTotal: docPageTotal,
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
          finalizeDetectionsRef.current?.(isAppendingChunkRef.current);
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
          finalizeDetectionsRef.current?.(isAppendingChunkRef.current);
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

  const isUrlCached = useCallback((url) => {
    if (!url) return false;
    for (const entry of croppedCacheRef.current.values()) {
      if (entry.url === url) return true;
    }
    return false;
  }, []);

  const releaseProcessedImageUrl = useCallback(
    (nextUrl = null) => {
      const prevUrl = processedImageUrlRef.current;
      processedImageUrlRef.current = nextUrl;
      if (prevUrl && prevUrl !== nextUrl && !isUrlCached(prevUrl)) {
        revokeProcessedImageUrl(prevUrl);
      }
    },
    [revokeProcessedImageUrl, isUrlCached]
  );

  const releaseCroppedCache = useCallback(() => {
    for (const entry of croppedCacheRef.current.values()) {
      revokeProcessedImageUrl(entry.url);
    }
    croppedCacheRef.current.clear();
  }, [revokeProcessedImageUrl]);

  const setCachedCropUrl = useCallback(
    (labelId, url, savedRotationDeg, savedFitMode = fitModeRef.current) => {
      if (!labelId || !url) return;
      const prev = croppedCacheRef.current.get(labelId);
      croppedCacheRef.current.set(labelId, {
        url,
        rotationDeg: savedRotationDeg,
        fitMode: savedFitMode
      });
      if (
        prev &&
        prev.url !== url &&
        processedImageUrlRef.current !== prev.url
      ) {
        revokeProcessedImageUrl(prev.url);
      }
    },
    [revokeProcessedImageUrl]
  );

  const updateLabelState = useCallback((labelId, patch) => {
    if (!labelId) return;
    setLabelStateById((prev) => {
      const next = {
        ...prev,
        [labelId]: {
          rotationDeg: defaultRotationDegRef.current,
          printed: false,
          downloaded: false,
          ...(prev[labelId] || {}),
          ...patch
        }
      };
      labelStateByIdRef.current = next;
      return next;
    });
  }, []);

  const markLabelsState = useCallback((labelIds, patch) => {
    if (!Array.isArray(labelIds) || labelIds.length === 0) return;
    setLabelStateById((prev) => {
      const next = { ...prev };
      for (const id of labelIds) {
        if (!id) continue;
        next[id] = {
          rotationDeg: defaultRotationDegRef.current,
          printed: false,
          downloaded: false,
          ...(next[id] || {}),
          ...patch
        };
      }
      labelStateByIdRef.current = next;
      return next;
    });
  }, []);

  const publishCanvasBlob = useCallback(
    (canvas, seq, onSuccess, cacheMeta = null) => {
      if (!canvas) return;
      canvas.toBlob((blob) => {
        if (!blob) return;
        const nextUrl = URL.createObjectURL(blob);
        if (processedImageSeqRef.current !== seq) {
          URL.revokeObjectURL(nextUrl);
          return;
        }
        if (cacheMeta?.labelId) {
          setCachedCropUrl(
            cacheMeta.labelId,
            nextUrl,
            cacheMeta.rotationDeg || 0,
            cacheMeta.fitMode || fitModeRef.current
          );
        }
        releaseProcessedImageUrl(nextUrl);
        setProcessedImage(nextUrl);
        if (onSuccess) {
          onSuccess();
        }
      }, 'image/png');
    },
    [releaseProcessedImageUrl, setCachedCropUrl]
  );

  const drawCroppedToCanvas = useCallback(
    (
      targetCanvas,
      source,
      sx,
      sy,
      sw,
      sh,
      savedRotationDeg = 0,
      mode = fitModeRef.current
    ) => {
      if (!targetCanvas) return false;
      return Boolean(
        renderCroppedLabelToCanvas(
          targetCanvas,
          { source, sx, sy, sw, sh },
          {
            rotationDeg: normalizeRotationDeg(savedRotationDeg),
            fitMode: mode,
            targetWidth: CONFIG.TARGET_WIDTH,
            targetHeight: CONFIG.TARGET_HEIGHT
          }
        )
      );
    },
    []
  );

  const drawCroppedOutput = useCallback(
    (
      source,
      sx,
      sy,
      sw,
      sh,
      runId,
      seq,
      labelId = null,
      savedRotationDeg = 0,
      mode = fitModeRef.current
    ) => {
      const canvas = processedCanvasRef.current;
      if (!canvas) return false;

      const cropSpec = { source, sx, sy, sw, sh, runId };
      activeCropRef.current = cropSpec;

      const layout = renderCroppedLabelToCanvas(canvas, cropSpec, {
        rotationDeg: savedRotationDeg,
        fitMode: mode,
        targetWidth: CONFIG.TARGET_WIDTH,
        targetHeight: CONFIG.TARGET_HEIGHT
      });
      if (!layout) return false;

      publishCanvasBlob(
        canvas,
        seq,
        () => {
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
        },
        labelId
          ? { labelId, rotationDeg: savedRotationDeg, fitMode: mode }
          : null
      );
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

      for (const [cachedKey, cachedCanvas] of fullPageCanvasCacheRef.current.entries()) {
        if (cachedKey !== pageIndex) {
          cachedCanvas.width = 0;
          cachedCanvas.height = 0;
          fullPageCanvasCacheRef.current.delete(cachedKey);
        }
      }
      fullPageCanvasCacheRef.current.set(pageIndex, fullCanvas);
      return fullCanvas;
    } finally {
      if (typeof page.cleanup === 'function') {
        page.cleanup();
      }
    }
  }, []);

  const renderDetectionToOffscreenCanvas = useCallback(
    async (detection, savedRotationDeg, isStale) => {
      if (!detection) return null;
      const normalizedRot = normalizeRotationDeg(savedRotationDeg);
      const { boundingBox, pageIndex = 0, pageWidth, pageHeight, sourceType } =
        detection;
      const tempCanvas = document.createElement('canvas');
      try {
        let drawn = false;
        if (sourceType === 'pdf' && pdfDocRef.current) {
          const fullCanvas = await renderFullResPdfPage(pageIndex, isStale);
          if (!fullCanvas || isStale()) {
            clearCanvas(tempCanvas);
            return null;
          }
          const [sx, sy, sw, sh] = mapBoundingBoxToFullRes(
            boundingBox,
            pageWidth || fullCanvas.width,
            pageHeight || fullCanvas.height,
            fullCanvas.width,
            fullCanvas.height
          );
          drawn = drawCroppedToCanvas(
            tempCanvas,
            fullCanvas,
            sx,
            sy,
            sw,
            sh,
            normalizedRot
          );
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
          drawn = drawCroppedToCanvas(
            tempCanvas,
            img,
            sx,
            sy,
            sw,
            sh,
            normalizedRot
          );
        }

        if (!drawn || isStale()) {
          clearCanvas(tempCanvas);
          return null;
        }
        return { canvas: tempCanvas, clearAfterEmbed: true };
      } catch (err) {
        clearCanvas(tempCanvas);
        throw err;
      }
    },
    [renderFullResPdfPage, drawCroppedToCanvas]
  );

  const renderDetectionBlobUrl = useCallback(
    async (detection, savedRotationDeg, isStale) => {
      if (!detection) return null;
      const normalizedRot = normalizeRotationDeg(savedRotationDeg);
      const activeFitMode = fitModeRef.current;
      const cached = detection.id
        ? croppedCacheRef.current.get(detection.id)
        : null;
      if (
        cached &&
        cached.rotationDeg === normalizedRot &&
        cached.fitMode === activeFitMode
      ) {
        return cached.url;
      }

      const { boundingBox, pageIndex = 0, pageWidth, pageHeight, sourceType } =
        detection;
      const tempCanvas = document.createElement('canvas');
      try {
        let drawn = false;
        if (sourceType === 'pdf' && pdfDocRef.current) {
          const fullCanvas = await renderFullResPdfPage(pageIndex, isStale);
          if (!fullCanvas || isStale()) return null;
          const [sx, sy, sw, sh] = mapBoundingBoxToFullRes(
            boundingBox,
            pageWidth || fullCanvas.width,
            pageHeight || fullCanvas.height,
            fullCanvas.width,
            fullCanvas.height
          );
          drawn = drawCroppedToCanvas(
            tempCanvas,
            fullCanvas,
            sx,
            sy,
            sw,
            sh,
            normalizedRot
          );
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
          drawn = drawCroppedToCanvas(
            tempCanvas,
            img,
            sx,
            sy,
            sw,
            sh,
            normalizedRot
          );
        }

        if (!drawn || isStale()) return null;
        const url = await canvasToObjectUrl(tempCanvas, 'image/png');
        if (isStale()) {
          URL.revokeObjectURL(url);
          return null;
        }
        if (detection.id) {
          setCachedCropUrl(detection.id, url, normalizedRot, activeFitMode);
        }
        return url;
      } finally {
        tempCanvas.width = 0;
        tempCanvas.height = 0;
      }
    },
    [renderFullResPdfPage, drawCroppedToCanvas, setCachedCropUrl]
  );

  const applyCrop = useCallback(
    async (detection, index = 0, overrideRotationDeg = null) => {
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

      const savedRotation =
        overrideRotationDeg !== null
          ? ((overrideRotationDeg % 360) + 360) % 360
          : labelStateByIdRef.current[detection.id]?.rotationDeg ??
            defaultRotationDegRef.current;

      activeLabelIdRef.current = detection.id || null;
      setDetectionIndex(index);
      rotationDegRef.current = savedRotation;
      setRotationDeg(savedRotation);

      const cached = detection.id
        ? croppedCacheRef.current.get(detection.id)
        : null;
      if (
        cached &&
        cached.rotationDeg === savedRotation &&
        cached.fitMode === fitModeRef.current
      ) {
        releaseProcessedImageUrl(cached.url);
        setProcessedImage(cached.url);
      }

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
          drawCroppedOutput(
            fullCanvas,
            sx,
            sy,
            sw,
            sh,
            runId,
            seq,
            detection.id,
            savedRotation
          );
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
          drawCroppedOutput(
            img,
            sx,
            sy,
            sw,
            sh,
            runId,
            seq,
            detection.id,
            savedRotation
          );
        } else {
          throw new Error('Source image is no longer available.');
        }
      } catch {
        if (isStale()) return;
        announce('');
        setErrorMessage({
          title: 'Unable to render cropped label',
          detail:
            'The source page image could not be decoded. Please try uploading the file again.',
          category: ERROR_CATEGORIES.DECODE_FAILURE,
          fileType: lastFileTypeRef.current,
          pageCount: pdfTotalPagesRef.current || null
        });
        setStatus('error');
      }
    },
    [
      renderFullResPdfPage,
      drawCroppedOutput,
      releaseProcessedImageUrl,
      announce
    ]
  );

  const finalizeDetections = useCallback(
    (isAppendingChunk = false) => {
      isAppendingChunkRef.current = false;
      setIsScanningMore(false);
      if (pdfTotalPagesRef.current > 0) {
        scannedPageCountRef.current = Math.min(
          totalPagesRef.current,
          pdfTotalPagesRef.current
        );
        setScannedPageCount(scannedPageCountRef.current);
      }

      const sorted = sortDetections(
        resultsAccumulator.current,
        sortModeRef.current
      );
      const outcome = resolvePdfCompletionOutcome({
        totalPages: totalPagesRef.current,
        detectionsCount: sorted.length,
        failedPages: pageFailuresRef.current,
        lastWorkerError: lastWorkerErrorRef.current
      });
      if (outcome.kind === 'worker-error') {
        announce('');
        setErrorMessage({
          ...outcome.error,
          fileType: lastFileTypeRef.current,
          pageCount: pdfTotalPagesRef.current || null
        });
        setStatus('error');
        return;
      }
      if (outcome.kind === 'no-label') {
        announce('');
        setErrorMessage(
          pdfTotalPagesRef.current > scannedPageCountRef.current
            ? {
                title: 'No shipping labels found in scanned pages',
                detail: `Scanned ${scannedPageCountRef.current} of ${pdfTotalPagesRef.current} pages without finding a shipping label. Scan the next pages to continue.`,
                category: ERROR_CATEGORIES.ZERO_DETECTION,
                fileType: lastFileTypeRef.current,
                pageCount: pdfTotalPagesRef.current
              }
            : {
                ...DEFAULT_ERROR_MESSAGE,
                fileType: lastFileTypeRef.current,
                pageCount: pdfTotalPagesRef.current || null
              }
        );
        setStatus('error');
        return;
      }

      setAllDetections(sorted);
      if (isAppendingChunk && activeLabelIdRef.current) {
        const preservedIdx = sorted.findIndex(
          (item) => item.id === activeLabelIdRef.current
        );
        if (preservedIdx >= 0) {
          setDetectionIndex(preservedIdx);
          setStatus('success');
          announce(
            `Scanned ${scannedPageCountRef.current} of ${pdfTotalPagesRef.current} pages. ${sorted.length} shipping labels found in total.`
          );
          return;
        }
      }
      applyCrop(sorted[0], 0);
    },
    [applyCrop, announce]
  );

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
      releaseCroppedCache();
      releaseProcessedImageUrl(null);
    };
  }, [releaseCroppedCache, releaseProcessedImageUrl]);

  const clearWorkingState = useCallback(() => {
    processedImageSeqRef.current += 1;
    releaseCroppedCache();
    releaseProcessedImageUrl(null);
    setOriginalImage(null);
    setProcessedImage(null);
    setAllDetections([]);
    setDetectionIndex(0);
    candidateOptionRefs.current = [];
    rotationDegRef.current = defaultRotationDegRef.current;
    setRotationDeg(defaultRotationDegRef.current);
    setSortMode('page');
    sortModeRef.current = 'page';
    setLabelStateById({});
    labelStateByIdRef.current = {};
    setPdfTotalPages(0);
    setScannedPageCount(0);
    setIsScanningMore(false);
    setIsBatchExporting(false);
    setIsPdfExporting(false);
    fitModeRef.current = FIT_MODES.FIT;
    setFitMode(FIT_MODES.FIT);
    setScanningProgress({ current: 0, total: 0 });
    setErrorMessage(null);
    setPrintNotice(null);
    setSourcePageCount(0);
    setCropModalOpen(false);
    rejectPendingWorkerRequests();
    releaseDocumentResources();
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  }, [
    releaseCroppedCache,
    releaseProcessedImageUrl,
    rejectPendingWorkerRequests,
    releaseDocumentResources
  ]);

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

  const scanPdfPageRange = useCallback(
    async (pdf, startPage, endPage, runId) => {
      const batchPageCount = Math.max(0, endPage - startPage + 1);
      const pagePromises = [];
      let failedPageCount = 0;
      let lastPageError = null;

      for (let i = startPage; i <= endPage; i++) {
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
        failedPageCount >= batchPageCount &&
        batchPageCount > 0
      ) {
        throw (
          lastPageError ||
          Object.assign(new Error('Detection Error'), { isWorkerError: true })
        );
      }
    },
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

      const docTotalPages = pdf.numPages || 0;
      if (docTotalPages === 0) {
        throw new Error('The uploaded PDF contains no pages.');
      }

      const initialBatchEnd = Math.min(docTotalPages, PDF_PAGE_BATCH_SIZE);
      pdfTotalPagesRef.current = docTotalPages;
      scannedPageCountRef.current = 0;
      isAppendingChunkRef.current = false;
      sourceTypeRef.current = 'pdf';
      setSourcePageCount(docTotalPages);
      setPdfTotalPages(docTotalPages);
      setScannedPageCount(0);

      totalPagesRef.current = initialBatchEnd;
      setScanningProgress({ current: 0, total: initialBatchEnd });
      if (initialBatchEnd > 1) {
        announce(
          docTotalPages > initialBatchEnd
            ? `Scanning pages 1 to ${initialBatchEnd} of ${docTotalPages}.`
            : `Scanning ${initialBatchEnd} pages. Page 1 of ${initialBatchEnd}.`
        );
      }
      pageThumbnailsRef.current = new Array(docTotalPages);

      await scanPdfPageRange(pdf, 1, initialBatchEnd, runId);
    },
    [scanPdfPageRange, announce]
  );

  const handleScanNextPages = useCallback(async () => {
    const pdf = pdfDocRef.current;
    if (!pdf || isScanningMore) return;
    const currentScanned = scannedPageCountRef.current;
    const docTotal = pdfTotalPagesRef.current;
    if (currentScanned >= docTotal) return;

    const runId = activeRunIdRef.current;
    const startPage = currentScanned + 1;
    const endPage = Math.min(currentScanned + PDF_PAGE_BATCH_SIZE, docTotal);

    setIsScanningMore(true);
    isAppendingChunkRef.current = true;
    pagesFinished.current = currentScanned;
    totalPagesRef.current = endPage;
    setScanningProgress({ current: currentScanned, total: endPage });
    announce(`Scanning pages ${startPage} to ${endPage} of ${docTotal}.`);

    try {
      await scanPdfPageRange(pdf, startPage, endPage, runId);
    } catch (err) {
      if (err?.name === 'AbortError' || activeRunIdRef.current !== runId) {
        return;
      }
      setIsScanningMore(false);
      isAppendingChunkRef.current = false;
      announce('Could not scan additional PDF pages.');
    }
  }, [isScanningMore, scanPdfPageRange, announce]);

  const processFile = useCallback(
    async (uploadedFile) => {
      if (!uploadedFile || isUploadBlockedStatus(status)) return;

      const detectedFileType = classifyFileFormat(uploadedFile);
      lastFileTypeRef.current = detectedFileType;

      const validation = validateUploadedFile(uploadedFile);
      if (!validation.ok) {
        clearWorkingState();
        announce('');
        setSourceFileName(uploadedFile.name || 'Unsupported file');
        setErrorMessage({
          title: validation.title,
          detail: validation.detail,
          category: validation.category,
          fileType: detectedFileType,
          pageCount: null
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
        const capturedPageCount = pdfTotalPagesRef.current || null;
        activeRunIdRef.current += 1;
        clearWorkingState();
        announce('');
        setSourceFileName(uploadedFile.name || 'Pasted Image');
        setErrorMessage({
          ...formatDetectorError(err),
          fileType: detectedFileType,
          pageCount: capturedPageCount
        });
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

  const handleLoadSampleSheet = useCallback(async () => {
    if (isGeneratingSample || statusRef.current !== 'ready') {
      return;
    }

    setIsGeneratingSample(true);
    setIntakeNotice(null);
    try {
      const sampleFile = await generateSampleCarrierSheetFile();
      if (!isMountedRef.current || statusRef.current !== 'ready') {
        return;
      }
      await processFile(sampleFile);
    } catch {
      if (!isMountedRef.current) return;
      announce('');
      setErrorMessage({
        title: 'Could not generate sample carrier sheet',
        detail:
          'Your browser could not encode the synthetic sample sheet. Try uploading a shipping label file directly.'
      });
      setStatus('error');
    } finally {
      if (isMountedRef.current) {
        setIsGeneratingSample(false);
      }
    }
  }, [isGeneratingSample, processFile, announce]);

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
      const activeId = activeLabelIdRef.current;
      publishCanvasBlob(
        canvas,
        seq,
        null,
        activeId
          ? {
              labelId: activeId,
              rotationDeg: nextRotation,
              fitMode: nextFitMode
            }
          : null
      );
      return true;
    },
    [publishCanvasBlob]
  );

  const handleRotate = (angle = 90) => {
    if (!processedImage || !activeCropRef.current) return;
    const nextRotation = normalizeRotationDeg(rotationDegRef.current + angle);
    rotationDegRef.current = nextRotation;
    setRotationDeg(nextRotation);
    defaultRotationDegRef.current = nextRotation;
    setDefaultRotationDeg(nextRotation);
    writePreferences({ defaultRotationDeg: nextRotation });
    const activeId = activeLabelIdRef.current;
    if (activeId) {
      updateLabelState(activeId, { rotationDeg: nextRotation });
    }
    if (!rerenderActiveCrop(nextRotation, fitModeRef.current)) return;

    announce(
      nextRotation === 0
        ? 'Label rotated to 0 degrees. Ready to print.'
        : `Label rotated to ${nextRotation} degrees.`
    );
  };

  const handleResetRotation = () => {
    defaultRotationDegRef.current = 0;
    setDefaultRotationDeg(0);
    writePreferences({ defaultRotationDeg: 0 });
    const activeDetection = allDetections[detectionIndex];
    if (activeDetection?.id) {
      updateLabelState(activeDetection.id, { rotationDeg: 0 });
    }
    if (activeCropRef.current) {
      rotationDegRef.current = 0;
      setRotationDeg(0);
      rerenderActiveCrop(0, fitModeRef.current);
      announce('Label orientation reset to 0 degrees.');
    } else if (activeDetection) {
      applyCrop(activeDetection, detectionIndex, 0);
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

  const handleSortModeChange = (nextMode) => {
    if (nextMode === sortMode) return;
    sortModeRef.current = nextMode;
    setSortMode(nextMode);
    const reordered = sortDetections(resultsAccumulator.current, nextMode);
    const activeId = activeLabelIdRef.current;
    const nextIdx = activeId
      ? Math.max(
          0,
          reordered.findIndex((item) => item.id === activeId)
        )
      : 0;
    setAllDetections(reordered);
    setDetectionIndex(nextIdx);
    announce(
      nextMode === 'page'
        ? 'Sorted labels in ascending page order.'
        : 'Sorted labels by detection confidence.'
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
      setBatchPrintImages(null);
      batchPrintImageRefs.current = [];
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
    setPrintNotice(null);
    setBatchPrintImages(null);
    batchPrintImageRefs.current = [];
    pinPrintUrl(printUrl);

    try {
      const ready = await waitForImageReady(printImageRef.current);
      if (
        !ready ||
        !isMountedRef.current ||
        processedImageUrlRef.current !== printUrl
      ) {
        releasePrintUrl(printUrl);
        if (isMountedRef.current && processedImageUrlRef.current === printUrl) {
          const msg =
            'Could not prepare the label for printing. Check Print Setup or download the 4×6 PNG instead.';
          setPrintNotice(msg);
          announce(msg);
        }
        return;
      }

      if (activeLabelIdRef.current) {
        updateLabelState(activeLabelIdRef.current, { printed: true });
      }

      document.documentElement.setAttribute(PRINT_ACTIVE_ATTR, 'true');
      isPreparingPrintRef.current = false;
      window.print();
      triggerExportToast('print', 1);
    } catch {
      document.documentElement.removeAttribute(PRINT_ACTIVE_ATTR);
      releasePrintUrl(printUrl);
      const msg =
        'Your browser blocked or cancelled the print dialog. Allow popups/printing for this site, open Print Setup, or download the 4×6 PNG.';
      setPrintNotice(msg);
      announce(msg);
    } finally {
      isPreparingPrintRef.current = false;
    }
  };

  const handlePrintAll = async () => {
    if (
      status !== 'success' ||
      allDetections.length === 0 ||
      isBatchExporting ||
      isPreparingPrintRef.current
    ) {
      return;
    }

    const runId = activeRunIdRef.current;
    const isStale = () =>
      activeRunIdRef.current !== runId || !isMountedRef.current;

    isPreparingPrintRef.current = true;
    setPrintNotice(null);
    setIsBatchExporting(true);
    const pinnedUrls = [];

    try {
      const renderedEntries = [];
      for (let i = 0; i < allDetections.length; i++) {
        if (isStale()) {
          pinnedUrls.forEach(releasePrintUrl);
          return;
        }
        const cand = allDetections[i];
        const savedRot =
          labelStateByIdRef.current[cand.id]?.rotationDeg ??
          defaultRotationDegRef.current;
        const url = await renderDetectionBlobUrl(cand, savedRot, isStale);
        if (url) {
          pinPrintUrl(url);
          pinnedUrls.push(url);
          renderedEntries.push({
            id: cand.id || `${cand.pageNum || 1}-${i}`,
            src: url,
            alt: `4x6 Thermal Label #${i + 1} (Page ${cand.pageNum || 1})`,
            candId: cand.id
          });
        }
      }

      if (isStale() || renderedEntries.length === 0) {
        pinnedUrls.forEach(releasePrintUrl);
        return;
      }

      batchPrintImageRefs.current = new Array(renderedEntries.length);
      setBatchPrintImages(renderedEntries);

      await new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve))
      );

      if (isStale()) {
        setBatchPrintImages(null);
        pinnedUrls.forEach(releasePrintUrl);
        return;
      }

      const readyResults = await Promise.all(
        batchPrintImageRefs.current.map((imgEl) => waitForImageReady(imgEl))
      );

      if (isStale() || readyResults.some((ready) => !ready)) {
        setBatchPrintImages(null);
        pinnedUrls.forEach(releasePrintUrl);
        return;
      }

      markLabelsState(
        renderedEntries.map(({ candId }) => candId).filter(Boolean),
        { printed: true }
      );
      announce(`Prepared ${renderedEntries.length} labels for printing.`);

      document.documentElement.setAttribute(PRINT_ACTIVE_ATTR, 'true');
      isPreparingPrintRef.current = false;
      window.print();
      triggerExportToast('print', renderedEntries.length);
    } catch {
      document.documentElement.removeAttribute(PRINT_ACTIVE_ATTR);
      setBatchPrintImages(null);
      pinnedUrls.forEach(releasePrintUrl);
      const msg =
        'Your browser blocked or cancelled the batch print dialog. Allow popups/printing for this site, open Print Setup, or download the 4×6 PNGs.';
      setPrintNotice(msg);
      announce(msg);
    } finally {
      isPreparingPrintRef.current = false;
      setIsBatchExporting(false);
    }
  };

  const handleDownloadSingle = () => {
    if (status !== 'success' || !processedImage || isPdfExporting || isBatchExporting) {
      return;
    }
    const filename = buildLabelFilename(
      sourceFileName,
      activeCand?.pageNum || 1,
      activeDetectionIndex + 1
    );
    const link = document.createElement('a');
    link.href = processedImage;
    link.download = filename;
    link.click();
    if (activeCand?.id) {
      updateLabelState(activeCand.id, { downloaded: true });
    }
    triggerExportToast('download', 1);
  };

  const handleDownloadSinglePdf = async () => {
    if (
      status !== 'success' ||
      !processedImage ||
      !processedCanvasRef.current ||
      isPdfExporting ||
      isBatchExporting
    ) {
      return;
    }
    const runId = activeRunIdRef.current;
    const isStale = () =>
      activeRunIdRef.current !== runId || !isMountedRef.current;
    setIsPdfExporting(true);
    try {
      const pdfBytes = await create4x6PdfFromSources([
        processedCanvasRef.current
      ]);
      if (isStale()) return;
      const filename = buildLabelPdfFilename(
        sourceFileName,
        activeCand?.pageNum || 1,
        activeDetectionIndex + 1
      );
      triggerPdfDownload(pdfBytes, filename);
      if (activeCand?.id) {
        updateLabelState(activeCand.id, { downloaded: true });
      }
      announce('Downloaded 4 by 6 PDF label.');
      triggerExportToast('download', 1);
    } catch {
      if (!isStale()) {
        announce('Could not generate 4 by 6 PDF label.');
      }
    } finally {
      if (isMountedRef.current) {
        setIsPdfExporting(false);
      }
    }
  };

  const handleDownloadAllPdf = async () => {
    if (
      status !== 'success' ||
      allDetections.length === 0 ||
      isPdfExporting ||
      isBatchExporting
    ) {
      return;
    }
    const runId = activeRunIdRef.current;
    const isStale = () =>
      activeRunIdRef.current !== runId || !isMountedRef.current;
    setIsPdfExporting(true);
    try {
      const orderedDetections = sortDetections(allDetections, 'page');
      const exportedIds = [];
      const sources = orderedDetections.map((cand) => async () => {
        if (isStale()) return null;
        const savedRot =
          labelStateByIdRef.current[cand.id]?.rotationDeg ??
          defaultRotationDegRef.current;
        const rendered = await renderDetectionToOffscreenCanvas(
          cand,
          savedRot,
          isStale
        );
        if (rendered && cand.id) {
          exportedIds.push(cand.id);
        }
        return rendered;
      });
      const pdfBytes = await create4x6PdfFromSources(sources);
      if (isStale()) return;
      const filename = buildBatchPdfFilename(
        sourceFileName,
        orderedDetections.length
      );
      triggerPdfDownload(pdfBytes, filename);
      if (exportedIds.length > 0) {
        markLabelsState(exportedIds, { downloaded: true });
      }
      announce(
        `Downloaded ${orderedDetections.length} labels in one 4 by 6 PDF file.`
      );
      triggerExportToast('download', orderedDetections.length);
    } catch {
      if (!isStale()) {
        announce('Could not generate multi-page 4 by 6 PDF.');
      }
    } finally {
      if (isMountedRef.current) {
        setIsPdfExporting(false);
      }
    }
  };

  const activeDetectionIndex =
    detectionIndex >= 0 && detectionIndex < allDetections.length
      ? detectionIndex
      : 0;
  const activeCand = allDetections[activeDetectionIndex] || null;
  const bestMatchId = findBestMatchId(allDetections);
  const hasMorePdfPages =
    pdfTotalPages > 0 && scannedPageCount < pdfTotalPages;
  const remainingPdfPages = Math.max(0, pdfTotalPages - scannedPageCount);
  const batchProgress = getBatchProgressSummary(allDetections, labelStateById);
  const isMultiLabelBatch = allDetections.length > 1;
  const isExportBusy = isPdfExporting || isBatchExporting;
  const activeDownloadFilename = isMultiLabelBatch
    ? buildBatchPdfFilename(sourceFileName, allDetections.length)
    : activeCand
      ? buildLabelPdfFilename(
          sourceFileName,
          activeCand.pageNum || 1,
          activeDetectionIndex + 1
        )
      : '';
  const fitModeLabel = fitMode === FIT_MODES.FIT ? 'FIT LOCKED' : 'FILL 4×6';
  const stageMetaText = isMultiLabelBatch
    ? `4" × 6" · LABEL ${activeDetectionIndex + 1} OF ${allDetections.length} · ${fitModeLabel} · ${
        rotationDeg > 0 ? `ROTATED ${rotationDeg}°` : 'READY TO PRINT'
      }`
    : `4" × 6" · ${fitModeLabel} · ${rotationDeg > 0 ? `ROTATED ${rotationDeg}°` : 'READY TO PRINT'}`;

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

  const openPrinterGuide = useCallback((triggerEl = null) => {
    printerGuideTriggerRef.current = triggerEl || document.activeElement;
    setPrinterGuideOpen(true);
  }, []);

  const closePrinterGuide = useCallback(() => {
    setPrinterGuideOpen(false);
    const trigger = printerGuideTriggerRef.current;
    printerGuideTriggerRef.current = null;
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
          id: `label-manual-p${pageNum || 1}-${++detectionIdCounterRef.current}`,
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

  const activeErrorCategory =
    errorMessage?.category ||
    (status === 'model-error'
      ? ERROR_CATEGORIES.WORKER_INIT
      : ERROR_CATEGORIES.ZERO_DETECTION);
  const activeRecoveryTips = getRecoveryTips(activeErrorCategory);
  const activeIssueUrl = buildGitHubIssueUrl({
    category: activeErrorCategory,
    fileType: errorMessage?.fileType || lastFileTypeRef.current,
    pageCount:
      errorMessage?.pageCount ?? (pdfTotalPages > 0 ? pdfTotalPages : null),
    browserFamily: detectBrowserFamily()
  });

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
            <button
              type="button"
              className="kraft-btn"
              onClick={(e) => openPrinterGuide(e.currentTarget)}
            >
              <SlidersHorizontal size={14} aria-hidden="true" />
              <span>Print Setup</span>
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
                <ul className="error-recovery-tips">
                  {activeRecoveryTips.map((tip) => (
                    <li key={tip}>{tip}</li>
                  ))}
                </ul>
                <div className="source-actions-row">
                  <button
                    type="button"
                    className="kraft-btn"
                    onClick={handleRetryModelLoad}
                  >
                    <RefreshCw size={14} aria-hidden="true" />
                    <span>Retry Loading Model</span>
                  </button>
                  <button
                    type="button"
                    className="kraft-btn"
                    onClick={(e) => openPrinterGuide(e.currentTarget)}
                  >
                    <SlidersHorizontal size={14} aria-hidden="true" />
                    <span>Print Setup</span>
                  </button>
                  <a
                    href={activeIssueUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="kraft-btn"
                  >
                    <ExternalLink size={14} aria-hidden="true" />
                    <span>Report an Issue</span>
                  </a>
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

                {status === 'ready' && (
                  <div className="sample-intake-row">
                    <button
                      type="button"
                      className="kraft-btn sample-sheet-btn"
                      onClick={handleLoadSampleSheet}
                      disabled={status === 'processing' || isGeneratingSample}
                    >
                      <FileText size={14} aria-hidden="true" />
                      <span>Load Sample Carrier Sheet</span>
                    </button>
                  </div>
                )}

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

                {hasMorePdfPages && (
                  <div className="batch-scan-banner" role="status">
                    <span className="batch-scan-banner-text">
                      {isScanningMore ? (
                        <>
                          Scanning page{' '}
                          {Math.min(
                            scanningProgress.current + 1,
                            scanningProgress.total
                          )}{' '}
                          of {pdfTotalPages}…
                        </>
                      ) : (
                        <>
                          {scannedPageCount} of {pdfTotalPages} pages scanned{' '}
                          <span className="batch-scan-remaining">
                            ({remainingPdfPages}{' '}
                            {remainingPdfPages === 1 ? 'page' : 'pages'}{' '}
                            remaining)
                          </span>
                        </>
                      )}
                    </span>
                    <button
                      type="button"
                      className="kraft-btn batch-scan-more-btn"
                      onClick={handleScanNextPages}
                      disabled={isScanningMore}
                    >
                      {isScanningMore
                        ? 'Scanning…'
                        : `Scan Next ${PDF_PAGE_BATCH_SIZE} Pages`}
                    </button>
                  </div>
                )}

                <div className="candidate-strip">
                  <div className="candidate-strip-header">
                    <span id="candidate-strip-heading" className="strip-heading">
                      Found Labels ({allDetections.length}):
                    </span>
                    {isMultiLabelBatch && (
                      <div className="candidate-strip-controls">
                        <span className="batch-progress-meta">
                          {batchProgress.printedCount > 0 ||
                          batchProgress.savedCount === 0
                            ? `${batchProgress.printedCount} of ${batchProgress.total} printed`
                            : `${batchProgress.savedCount} of ${batchProgress.total} saved`}
                        </span>
                        <div
                          className="sort-toggle"
                          role="group"
                          aria-label="Sort labels"
                        >
                          <button
                            type="button"
                            className="sort-toggle-btn"
                            aria-pressed={sortMode === 'page'}
                            onClick={() => handleSortModeChange('page')}
                          >
                            Page Order
                          </button>
                          <button
                            type="button"
                            className="sort-toggle-btn"
                            aria-pressed={sortMode === 'confidence'}
                            onClick={() => handleSortModeChange('confidence')}
                          >
                            Confidence
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                  <div
                    className="candidate-listbox"
                    role="listbox"
                    aria-labelledby="candidate-strip-heading"
                  >
                    {allDetections.map((cand, idx) => {
                      const candState = cand.id
                        ? labelStateById[cand.id]
                        : null;
                      const candRot = candState?.rotationDeg ?? defaultRotationDeg;
                      const isPrinted = Boolean(candState?.printed);
                      const isSaved = Boolean(candState?.downloaded);
                      const isBestMatch = cand.id === bestMatchId;
                      return (
                        <button
                          key={cand.id || `${cand.pageNum}-${idx}`}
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
                          <div className="cand-badges">
                            {candRot > 0 && (
                              <span className="cand-rotation-badge">
                                {candRot}°
                              </span>
                            )}
                            {isPrinted ? (
                              <span className="cand-status-badge">Printed</span>
                            ) : isSaved ? (
                              <span className="cand-status-badge">Saved</span>
                            ) : (
                              <span
                                className={
                                  cand.isManual || isBestMatch
                                    ? 'cand-score-pill'
                                    : 'cand-score-pill cand-score-pill-neutral'
                                }
                              >
                                {cand.isManual
                                  ? 'Manual Crop'
                                  : isBestMatch
                                    ? `Best Match · ${Math.round(cand.confidence * 100)}%`
                                    : `${Math.round(cand.confidence * 100)}% Match`}
                              </span>
                            )}
                          </div>
                        </button>
                      );
                    })}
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
                <ul className="error-recovery-tips">
                  {activeRecoveryTips.map((tip) => (
                    <li key={tip}>{tip}</li>
                  ))}
                </ul>
                <div className="source-actions-row">
                  {hasMorePdfPages && (
                    <button
                      type="button"
                      className="kraft-btn-primary"
                      onClick={handleScanNextPages}
                      disabled={isScanningMore}
                    >
                      <span>
                        {isScanningMore
                          ? 'Scanning…'
                          : `Scan Next ${PDF_PAGE_BATCH_SIZE} Pages`}
                      </span>
                    </button>
                  )}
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
                    <Upload size={14} aria-hidden="true" />
                    <span>Try Another File</span>
                  </button>
                  <button
                    type="button"
                    className="kraft-btn"
                    onClick={(e) => openPrinterGuide(e.currentTarget)}
                  >
                    <SlidersHorizontal size={14} aria-hidden="true" />
                    <span>Print Setup</span>
                  </button>
                  <a
                    href={activeIssueUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="kraft-btn"
                  >
                    <ExternalLink size={14} aria-hidden="true" />
                    <span>Report a missed label</span>
                  </a>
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
          meta={stageMetaText}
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
          {printNotice && (
            <div className="print-recovery-notice" role="status">
              <div className="print-recovery-notice-header">
                <p className="print-recovery-notice-text">{printNotice}</p>
                <button
                  type="button"
                  className="intake-notice-dismiss"
                  onClick={() => setPrintNotice(null)}
                  aria-label="Dismiss print notice"
                >
                  <X size={14} aria-hidden="true" />
                </button>
              </div>
              <div className="print-recovery-notice-actions">
                <button
                  type="button"
                  className="kraft-btn"
                  onClick={(e) => openPrinterGuide(e.currentTarget)}
                >
                  <SlidersHorizontal size={14} aria-hidden="true" />
                  <span>Print Setup</span>
                </button>
                <button
                  type="button"
                  className="kraft-btn"
                  disabled={status !== 'success' || !processedImage}
                  onClick={handleDownloadSingle}
                >
                  <Download size={14} aria-hidden="true" />
                  <span>Download 4×6 PNG</span>
                </button>
              </div>
            </div>
          )}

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

            <div className="export-controls-stack">
              <div className="export-group">
                {isMultiLabelBatch ? (
                  <>
                    <button
                      type="button"
                      className="kraft-btn-primary"
                      disabled={
                        status !== 'success' ||
                        !processedImage ||
                        isExportBusy
                      }
                      onClick={handleDownloadAllPdf}
                    >
                      <Download size={15} />
                      <span>
                        {isPdfExporting
                          ? 'Generating PDF…'
                          : 'Download All (PDF)'}
                      </span>
                    </button>
                    <button
                      type="button"
                      className="kraft-btn"
                      disabled={
                        status !== 'success' ||
                        !processedImage ||
                        isExportBusy
                      }
                      onClick={handleDownloadSinglePdf}
                    >
                      <Download size={15} />
                      <span>Download 4×6 PDF</span>
                    </button>
                    <button
                      type="button"
                      className="kraft-btn"
                      disabled={
                        status !== 'success' ||
                        !processedImage ||
                        isExportBusy
                      }
                      onClick={handleDownloadSingle}
                    >
                      <Download size={15} />
                      <span>Download 4×6 PNG</span>
                    </button>
                    <button
                      type="button"
                      className="kraft-btn"
                      onClick={handlePrintAll}
                      disabled={
                        status !== 'success' ||
                        !processedImage ||
                        isExportBusy
                      }
                    >
                      <Printer size={15} />
                      <span>
                        {isBatchExporting
                          ? 'Preparing…'
                          : `Print All (${allDetections.length})`}
                      </span>
                    </button>
                    <button
                      type="button"
                      className="kraft-btn"
                      onClick={handlePrint}
                      disabled={
                        status !== 'success' ||
                        !processedImage ||
                        isExportBusy
                      }
                    >
                      <Printer size={15} />
                      <span>Print 4×6 Label</span>
                    </button>
                  </>
                ) : (
                  <>
                    <button
                      type="button"
                      className="kraft-btn"
                      onClick={handlePrint}
                      disabled={
                        status !== 'success' ||
                        !processedImage ||
                        isExportBusy
                      }
                    >
                      <Printer size={15} />
                      <span>Print 4×6 Label</span>
                    </button>
                    <button
                      type="button"
                      className="kraft-btn"
                      disabled={
                        status !== 'success' ||
                        !processedImage ||
                        isExportBusy
                      }
                      onClick={handleDownloadSingle}
                    >
                      <Download size={15} />
                      <span>Download 4×6 PNG</span>
                    </button>
                    <button
                      type="button"
                      className="kraft-btn-primary"
                      disabled={
                        status !== 'success' ||
                        !processedImage ||
                        isExportBusy
                      }
                      onClick={handleDownloadSinglePdf}
                    >
                      <Download size={16} />
                      <span>
                        {isPdfExporting
                          ? 'Generating PDF…'
                          : 'Download 4×6 PDF'}
                      </span>
                    </button>
                  </>
                )}
                <button
                  type="button"
                  className="kraft-btn export-setup-btn"
                  onClick={(e) => openPrinterGuide(e.currentTarget)}
                  aria-label="Print Setup, open 4x6 thermal printer guide"
                >
                  <SlidersHorizontal size={14} aria-hidden="true" />
                  <span>Print Setup</span>
                </button>
              </div>
              {status === 'success' && activeDownloadFilename && (
                <span className="export-filename-caption">
                  {activeDownloadFilename}
                </span>
              )}
            </div>
          </div>
        </WorkbenchSection>
      </main>
        <GlobalDropOverlay isOpen={isDragging} status={status} />

        <ExportToast
          toast={exportToast}
          coffeeUrl={COFFEE_URL}
          onDismiss={dismissExportToast}
        />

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

        {printerGuideOpen && (
          <PrinterGuideDrawer onClose={closePrinterGuide} />
        )}
      </div>

      {status === 'success' && (batchPrintImages?.length > 0 || processedImage) && (
        <div className="print-sheet" aria-hidden="true">
          {batchPrintImages?.length > 0 ? (
            batchPrintImages.map((entry, idx) => (
              <div key={entry.id || idx} className="print-page">
                <img
                  ref={(el) => {
                    batchPrintImageRefs.current[idx] = el;
                  }}
                  src={entry.src}
                  alt={entry.alt}
                  className="print-sheet-img"
                />
              </div>
            ))
          ) : (
            <img
              ref={printImageRef}
              src={processedImage}
              alt="Cropped 4x6 thermal shipping label"
              className="print-sheet-img"
            />
          )}
        </div>
      )}
    </>
  );
}

export default App;
