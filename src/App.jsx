import { useState, useEffect, useLayoutEffect, useRef, useCallback, lazy, Suspense } from 'react';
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
  Scissors,
  ExternalLink,
  SlidersHorizontal,
  FileText
} from 'lucide-react';
import modelUrl from './assets/label-model.onnx';
import { BrandLogo } from './components/BrandLogo';
import { FileDropzone } from './components/FileDropzone';
import { GlobalDropOverlay } from './components/GlobalDropOverlay';
import { IntakeNotice } from './components/IntakeNotice';
import { IntakeQueueStrip } from './components/IntakeQueueStrip';
import { ExportToast } from './components/ExportToast';
import { WorkbenchSection } from './components/WorkbenchSection';
import { useWorkbenchAccessibility } from './hooks/useWorkbenchAccessibility';
import {
  applyThemeToDocument,
  createToastDismissalTimestamp,
  isExportToastSuppressed,
  readPreferences,
  readPrintPreferences,
  writePreferences,
  writePrintPreferences
} from './utils/preferences';
import {
  extractDroppedFiles,
  hasFileDragPayload
} from './utils/dragDrop';
import {
  MAX_QUEUE_FILES,
  QUEUE_STATUS,
  enqueueFiles,
  buildQueueOverflowNotice,
  getQueueSummary,
  collectReadyLabels
} from './utils/intakeQueue';
import {
  DETECTION_SIZE,
  MODAL_STAGE_MAX_HEIGHT,
  computeDetectionScale,
  computeModalPreviewScale,
  getModalPageCacheEntry,
  setModalPageCacheEntry,
  clearModalPageCache,
  mapBoundingBoxToFullRes,
  extractDetectionImageData,
  isDrawableCanvasSource,
  canvasToBlob,
  canvasToObjectUrl
} from './utils/pdfPipeline';
import {
  MAX_FULL_PAGE_CANVAS_CACHE,
  buildCropGeometryFingerprint,
  createCropCacheEntry,
  getMatchingCroppedCacheEntry,
  getOrRenderFullResPage,
  groupEntriesByPage
} from './utils/exportCache';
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
  createPdfFromSources,
  triggerPdfDownload,
  clearCanvas
} from './utils/pdfExport';
import {
  PRINT_ACTIVE_ATTR,
  waitForImageReady,
  syncDynamicPrintStyle
} from './utils/printSheet';
import {
  MODEL_STARTUP_TIMEOUT_MS,
  MODEL_LOAD_ERROR_MESSAGE,
  isUploadBlockedStatus,
  isFatalWorkerError,
  formatDetectorError,
  resolvePdfCompletionOutcome
} from './utils/modelLifecycle';
import {
  FIT_MODES,
  THERMAL_PRESETS,
  MARGIN_OPTIONS_MM,
  normalizeRotationDeg,
  renderCroppedLabelToCanvas
} from './utils/labelRenderer';
import {
  PRESET_GROUPS,
  DEFAULT_PRESET_ID,
  getPresetById,
  getPresetsByGroup,
  isSheetPreset,
  buildPresetExportFilename
} from './utils/labelPresets';
import {
  initPresetSheetCanvas,
  drawLabelInSheetSlot,
  drawSheetCutGuides,
  packDetectionsIntoSheets,
  renderPresetToCanvas
} from './utils/sheetImposition';
import {
  flattenReadySheetDetections,
  flattenQueueReadyDetections,
  findActiveQueueSheetPosition,
  resolveAutoPackSheet
} from './utils/sheetQueue';
import {
  ERROR_CATEGORIES,
  getRecoveryTips,
  classifyFileFormat,
  detectBrowserFamily,
  buildGitHubIssueUrl
} from './utils/errorRecovery';
import {
  buildSheetCompositionSignature,
  computePreviewCanvasSize,
  paintCanvasToPreview,
  createActivePngExportCache
} from './utils/stagePreview';
import './App.css';

let pdfjsPromise = null;

function loadPdfJs() {
  if (!pdfjsPromise) {
    pdfjsPromise = Promise.all([
      import('pdfjs-dist/build/pdf.mjs'),
      import('pdfjs-dist/build/pdf.worker.min.mjs?url')
    ])
      .then(([pdfjsLib, workerModule]) => {
        pdfjsLib.GlobalWorkerOptions.workerSrc = workerModule.default;
        return pdfjsLib;
      })
      .catch((err) => {
        pdfjsPromise = null;
        throw err;
      });
  }
  return pdfjsPromise;
}

const ManualCropModal = lazy(() =>
  import('./components/ManualCropModal').then((module) => ({
    default: module.ManualCropModal
  }))
);

const PrinterGuideDrawer = lazy(() =>
  import('./components/PrinterGuideDrawer').then((module) => ({
    default: module.PrinterGuideDrawer
  }))
);

const DEFAULT_DOCUMENT_TITLE = 'Crop This Label — 4×6 Thermal & Sheet Label Cropper';

const PDF_RENDER_SCALE = 4.0;
const MAX_CANVAS_EDGE = 4096;
const MAX_CANVAS_PIXELS = 16 * 1024 * 1024; // 16 MP

const THERMAL_PRESET_OPTIONS = [
  { id: THERMAL_PRESETS.ORIGINAL, label: 'Original' },
  { id: THERMAL_PRESETS.CRISP, label: 'Crisp Barcode' },
  { id: THERMAL_PRESETS.THRESHOLD, label: 'B&W Threshold' }
];

const DEFAULT_ERROR_MESSAGE = {
  title: 'No shipping label found',
  detail:
    'Please check that you uploaded a valid shipping label PDF or screenshot and try again.',
  category: ERROR_CATEGORIES.ZERO_DETECTION
};

function createResourceBucket() {
  return {
    pdfDoc: null,
    released: false,
    fullPageCanvasCache: new Map(),
    fullPageRenderPromises: new Map(),
    modalPageUrls: new Map(),
    pageThumbnails: [],
    thumbnailPromises: new Map(),
    objectUrls: [],
    sourceImage: null,
    sourceType: null,
    croppedCache: new Map()
  };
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
  const initialPrefsRef = useRef(null);
  if (!initialPrefsRef.current) {
    initialPrefsRef.current = readPrintPreferences();
  }

  const [status, setStatus] = useState('ready');
  const [modelStatus, setModelStatus] = useState('warming');
  const [theme, setTheme] = useState(
    () => document.documentElement.getAttribute('data-theme') || 'light'
  );
  const [defaultRotationDeg, setDefaultRotationDeg] = useState(
    () => readPreferences().defaultRotationDeg
  );
  const [exportToast, setExportToast] = useState(null);
  const [isDragging, setIsDragging] = useState(false);
  const [intakeNotice, setIntakeNotice] = useState(null);
  const [queue, setQueue] = useState([]);
  const [activeQueueId, setActiveQueueId] = useState(null);
  const [sourceFileName, setSourceFileName] = useState('Waiting for file');
  const [originalImage, setOriginalImage] = useState(null);
  const [hasProcessedOutput, setHasProcessedOutput] = useState(false);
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
  const [fitMode, setFitMode] = useState(() => initialPrefsRef.current.fitMode);
  const [thermalPreset, setThermalPreset] = useState(
    () => initialPrefsRef.current.thermalPreset
  );
  const [marginMm, setMarginMm] = useState(
    () => initialPrefsRef.current.marginMm
  );
  const [presetId, setPresetId] = useState(DEFAULT_PRESET_ID);
  const [selectedSlot, setSelectedSlot] = useState(0);
  const [sheetPlacement, setSheetPlacement] = useState('single');
  const [showCutGuides, setShowCutGuides] = useState(true);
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
  const queueRef = useRef([]);
  const activeQueueIdRef = useRef(null);
  const queueIdCounterRef = useRef(0);
  const queueResourcesRef = useRef(new Map());
  const scanningQueueIdRef = useRef(null);
  const pumpQueueRef = useRef(null);
  const workerRef = useRef(null);
  const workerReadyPromiseRef = useRef(null);
  const workerInitFailedRef = useRef(false);
  const modelInitRunIdRef = useRef(0);
  const modelInitInFlightRef = useRef(false);
  const disableSimdRef = useRef(false);
  const rejectWorkerInitRef = useRef(null);
  const pendingWorkerRequestsRef = useRef(new Map());
  const requestIdCounterRef = useRef(0);
  const activeRunIdRef = useRef(0);
  const cropRequestIdRef = useRef(0);
  const fileInputRef = useRef(null);
  const candidateOptionRefs = useRef([]);
  const processedCanvasRef = useRef(null);
  const previewCanvasRef = useRef(null);
  const stageFrameRef = useRef(null);
  const hasProcessedOutputRef = useRef(false);
  const processedRenderVersionRef = useRef(0);
  const processedImageSeqRef = useRef(0);
  const activeSheetSignatureRef = useRef(null);
  const lastPaintedPreviewRef = useRef({ version: -1, width: 0, height: 0 });
  const activePngExportCacheRef = useRef(null);
  const pendingPrintUrlsRef = useRef(new Map());
  const deferredRevokeUrlsRef = useRef(new Set());
  const printImageRef = useRef(null);
  const batchPrintImageRefs = useRef([]);
  const isPreparingPrintRef = useRef(false);
  const isMountedRef = useRef(true);
  const lastFileTypeRef = useRef('unknown');
  const cropModalTriggerRef = useRef(null);
  const cropModalOpenRef = useRef(false);
  const modalSessionIdRef = useRef(0);
  const printerGuideTriggerRef = useRef(null);
  const activeCropRef = useRef(null);
  const defaultRotationDegRef = useRef(defaultRotationDeg);
  const rotationDegRef = useRef(rotationDeg);
  const toastDismissedInSessionRef = useRef(false);
  const fitModeRef = useRef(initialPrefsRef.current.fitMode);
  const thermalPresetRef = useRef(initialPrefsRef.current.thermalPreset);
  const marginMmRef = useRef(initialPrefsRef.current.marginMm);
  const handleIncomingFilesRef = useRef(null);
  const rerenderActiveCropRef = useRef(null);
  const presetIdRef = useRef(DEFAULT_PRESET_ID);
  const lastThermalPresetRef = useRef(DEFAULT_PRESET_ID);
  const lastSheetPresetRef = useRef('letter-2up');
  const selectedSlotRef = useRef(0);
  const sheetPlacementRef = useRef('single');
  const showCutGuidesRef = useRef(true);
  const allDetectionsRef = useRef([]);
  const detectionIndexRef = useRef(0);
  const savedDocumentTitleRef = useRef(null);
  const totalPagesRef = useRef(0);
  const pdfTotalPagesRef = useRef(0);
  const scannedPageCountRef = useRef(0);
  const isAppendingChunkRef = useRef(false);
  const sortModeRef = useRef('page');
  const labelStateByIdRef = useRef({});
  const activeLabelIdRef = useRef(null);
  const detectionIdCounterRef = useRef(0);
  const resultsAccumulator = useRef([]);
  const pagesFinished = useRef(0);
  const pageFailuresRef = useRef(0);
  const lastWorkerErrorRef = useRef(null);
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

  const activePreset = getPresetById(presetId);
  const activeIsSheet = isSheetPreset(activePreset);
  const thermalPresets = getPresetsByGroup(PRESET_GROUPS.THERMAL);
  const sheetPresets = getPresetsByGroup(PRESET_GROUPS.SHEET);

  useEffect(() => {
    syncDynamicPrintStyle(activePreset);
  }, [activePreset]);

  const revokeProcessedImageUrl = useCallback((url) => {
    if (!url || !url.startsWith('blob:')) return;
    const pendingCount = pendingPrintUrlsRef.current.get(url) || 0;
    if (pendingCount > 0) {
      deferredRevokeUrlsRef.current.add(url);
      return;
    }
    URL.revokeObjectURL(url);
  }, []);

  const getOrCreateResourceBucket = useCallback((itemId) => {
    if (!itemId) return null;
    let bucket = queueResourcesRef.current.get(itemId);
    if (!bucket) {
      bucket = createResourceBucket();
      queueResourcesRef.current.set(itemId, bucket);
    }
    return bucket;
  }, []);

  const revokeModalPageUrls = useCallback((queueItemId = activeQueueIdRef.current) => {
    if (!queueItemId) return;
    const bucket = queueResourcesRef.current.get(queueItemId);
    if (!bucket) return;
    clearModalPageCache(bucket.modalPageUrls);
  }, []);

  const releaseResourceBucket = useCallback(
    (bucket) => {
      if (!bucket) return;

      bucket.released = true;

      const existingPdf = bucket.pdfDoc;
      bucket.pdfDoc = null;
      if (existingPdf && typeof existingPdf.destroy === 'function') {
        Promise.resolve(existingPdf.destroy()).catch(() => {});
      }

      if (bucket.fullPageRenderPromises) {
        bucket.fullPageRenderPromises.clear();
      }

      for (const canvas of bucket.fullPageCanvasCache.values()) {
        canvas.width = 0;
        canvas.height = 0;
      }
      bucket.fullPageCanvasCache.clear();

      clearModalPageCache(bucket.modalPageUrls);

      for (const url of bucket.objectUrls) {
        URL.revokeObjectURL(url);
      }
      bucket.objectUrls = [];

      for (const entry of bucket.croppedCache.values()) {
        entry.blob = null;
        revokeProcessedImageUrl(entry.url);
      }
      bucket.croppedCache.clear();

      bucket.sourceImage = null;
      bucket.sourceType = null;
      bucket.pageThumbnails = [];
      bucket.thumbnailPromises.clear();
    },
    [revokeProcessedImageUrl]
  );

  const releaseQueueItemResources = useCallback(
    (itemId) => {
      if (!itemId) return;
      const bucket = queueResourcesRef.current.get(itemId);
      if (bucket) {
        queueResourcesRef.current.delete(itemId);
        releaseResourceBucket(bucket);
      }
    },
    [releaseResourceBucket]
  );

  const releaseDocumentResources = useCallback(() => {
    cropRequestIdRef.current += 1;

    for (const bucket of queueResourcesRef.current.values()) {
      releaseResourceBucket(bucket);
    }
    queueResourcesRef.current.clear();

    activeCropRef.current = null;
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
  }, [releaseResourceBucket]);

  const rejectPendingWorkerRequests = useCallback(() => {
    if (workerRef.current && !workerInitFailedRef.current) {
      workerRef.current.postMessage({
        type: 'cancel',
        minValidRunId: activeRunIdRef.current
      });
    }
    for (const pending of pendingWorkerRequestsRef.current.values()) {
      pending.reject(createAbortError());
    }
    pendingWorkerRequestsRef.current.clear();
  }, []);

  const spawnWorker = useCallback(function spawn() {
    if (rejectWorkerInitRef.current) {
      rejectWorkerInitRef.current(createAbortError());
      rejectWorkerInitRef.current = null;
    }
    if (workerRef.current) {
      workerRef.current.terminate();
      workerRef.current = null;
    }
    workerInitFailedRef.current = false;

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
          queueItemId: pending.queueItemId,
          sourceFileName: pending.sourceFileName,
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
        if (pending.queueItemId === activeQueueIdRef.current) {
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
        }
        pending.resolve(payload);
      } else {
        const workerErr = new Error(message || 'Detection Error');
        workerErr.isWorkerError = true;
        if (isFatalWorkerError(workerErr)) {
          workerErr.isFatalWorkerError = true;
        }
        pageFailuresRef.current += 1;
        lastWorkerErrorRef.current = workerErr;
        pagesFinished.current += 1;
        if (pending.queueItemId === activeQueueIdRef.current) {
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
        }
        pending.reject(workerErr);
      }
    };

    worker.onerror = () => {
      if (workerRef.current === worker) {
        workerInitFailedRef.current = true;
      }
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

    worker.postMessage({
      type: 'init',
      modelUrl,
      disableSimd: disableSimdRef.current
    });

    return worker;
  }, [announce]);

  const getActivePngExportCache = useCallback(() => {
    if (!activePngExportCacheRef.current) {
      activePngExportCacheRef.current = createActivePngExportCache({
        revokeObjectURL: revokeProcessedImageUrl
      });
    }
    return activePngExportCacheRef.current;
  }, [revokeProcessedImageUrl]);

  const clearActivePngExport = useCallback(() => {
    activePngExportCacheRef.current?.clear();
  }, []);

  const paintPreviewCanvas = useCallback((force = false) => {
    const sourceCanvas = processedCanvasRef.current;
    const previewCanvas = previewCanvasRef.current;
    if (!sourceCanvas || !previewCanvas || !hasProcessedOutputRef.current) {
      return false;
    }
    const srcW = sourceCanvas.width || 0;
    const srcH = sourceCanvas.height || 0;
    if (srcW <= 0 || srcH <= 0) {
      return false;
    }

    const containerEl = stageFrameRef.current || previewCanvas.parentElement;
    const rect =
      containerEl && typeof containerEl.getBoundingClientRect === 'function'
        ? containerEl.getBoundingClientRect()
        : { width: 0, height: 0 };
    const dpr =
      typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;

    const targetSize = computePreviewCanvasSize({
      sourceWidth: srcW,
      sourceHeight: srcH,
      containerWidth: rect.width,
      containerHeight: rect.height,
      devicePixelRatio: dpr
    });
    if (targetSize.width <= 0 || targetSize.height <= 0) {
      return false;
    }

    const version = processedRenderVersionRef.current;
    const prevPainted = lastPaintedPreviewRef.current;
    if (
      !force &&
      prevPainted.version === version &&
      prevPainted.width === targetSize.width &&
      prevPainted.height === targetSize.height
    ) {
      return true;
    }

    const painted = paintCanvasToPreview(sourceCanvas, previewCanvas, {
      containerWidth: rect.width,
      containerHeight: rect.height,
      devicePixelRatio: dpr
    });
    if (!painted) {
      return false;
    }

    lastPaintedPreviewRef.current = {
      version,
      width: painted.width,
      height: painted.height
    };
    return true;
  }, []);

  const commitProcessedCanvasRender = useCallback(
    ({ sheetSignature = null } = {}) => {
      processedRenderVersionRef.current += 1;
      activeSheetSignatureRef.current = sheetSignature;
      clearActivePngExport();
      hasProcessedOutputRef.current = true;
      setHasProcessedOutput(true);
      paintPreviewCanvas(true);
    },
    [clearActivePngExport, paintPreviewCanvas]
  );

  const clearProcessedOutput = useCallback(() => {
    processedRenderVersionRef.current += 1;
    activeSheetSignatureRef.current = null;
    lastPaintedPreviewRef.current = { version: -1, width: 0, height: 0 };
    clearActivePngExport();
    hasProcessedOutputRef.current = false;
    setHasProcessedOutput(false);
    if (printImageRef.current) {
      printImageRef.current.removeAttribute('src');
    }
  }, [clearActivePngExport]);

  const ensureActivePngExport = useCallback(
    async ({ runId = activeRunIdRef.current, version = processedRenderVersionRef.current } = {}) => {
      const canvas = processedCanvasRef.current;
      if (!canvas || !hasProcessedOutputRef.current) {
        return null;
      }
      const isStale = () =>
        !isMountedRef.current ||
        activeRunIdRef.current !== runId ||
        processedRenderVersionRef.current !== version;
      if (isStale()) {
        return null;
      }
      return getActivePngExportCache().ensure(canvas, version, isStale);
    },
    [getActivePngExportCache]
  );

  const releaseCroppedCache = useCallback(() => {
    for (const bucket of queueResourcesRef.current.values()) {
      for (const entry of bucket.croppedCache.values()) {
        entry.blob = null;
        revokeProcessedImageUrl(entry.url);
      }
      bucket.croppedCache.clear();
    }
  }, [revokeProcessedImageUrl]);

  const setCachedCropUrl = useCallback(
    (
      queueItemId,
      labelId,
      url,
      savedRotationDeg,
      savedFitMode = fitModeRef.current,
      savedThermalPreset = thermalPresetRef.current,
      savedMarginMm = marginMmRef.current,
      savedPresetId = presetIdRef.current,
      blob = null,
      geometryFingerprint = ''
    ) => {
      if (!queueItemId || !labelId || !url) return;
      const bucket = queueResourcesRef.current.get(queueItemId);
      if (!bucket) return;
      const prev = bucket.croppedCache.get(labelId);
      bucket.croppedCache.set(
        labelId,
        createCropCacheEntry({
          url,
          blob,
          rotationDeg: savedRotationDeg,
          fitMode: savedFitMode,
          thermalPreset: savedThermalPreset,
          marginMm: savedMarginMm,
          presetId: savedPresetId,
          geometryFingerprint
        })
      );
      if (prev) {
        prev.blob = null;
      }
      if (prev && prev.url !== url) {
        revokeProcessedImageUrl(prev.url);
      }
    },
    [revokeProcessedImageUrl]
  );

  const invalidateCachedCrop = useCallback(
    (queueItemId, labelId) => {
      if (!queueItemId || !labelId) return;
      const bucket = queueResourcesRef.current.get(queueItemId);
      if (!bucket) return;
      const prev = bucket.croppedCache.get(labelId);
      if (!prev) return;
      prev.blob = null;
      bucket.croppedCache.delete(labelId);
      if (prev.url) {
        revokeProcessedImageUrl(prev.url);
      }
    },
    [revokeProcessedImageUrl]
  );

  const updateQueueItem = useCallback((itemId, updater) => {
    const applyUpdate = (list) =>
      list.map((item) => {
        if (item.id !== itemId) return item;
        return typeof updater === 'function' ? updater(item) : { ...item, ...updater };
      });
    queueRef.current = applyUpdate(queueRef.current);
    setQueue((prev) => {
      const next = applyUpdate(prev);
      queueRef.current = next;
      return next;
    });
  }, []);

  const updateLabelState = useCallback(
    (labelId, patch, targetQueueId = activeQueueIdRef.current) => {
      if (!labelId) return;
      if (targetQueueId === activeQueueIdRef.current) {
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
      }
      if (targetQueueId) {
        updateQueueItem(targetQueueId, (item) => ({
          ...item,
          labelStateById: {
            ...item.labelStateById,
            [labelId]: {
              rotationDeg: defaultRotationDegRef.current,
              printed: false,
              downloaded: false,
              ...(item.labelStateById?.[labelId] || {}),
              ...patch
            }
          }
        }));
      }
    },
    [updateQueueItem]
  );

  const markLabelsState = useCallback((entries, patch) => {
    if (!Array.isArray(entries) || entries.length === 0) return;
    const byQueue = new Map();
    for (const entry of entries) {
      const labelId = typeof entry === 'string' ? entry : entry?.labelId;
      const queueItemId =
        typeof entry === 'string'
          ? activeQueueIdRef.current
          : entry?.queueItemId || activeQueueIdRef.current;
      if (!labelId || !queueItemId) continue;
      if (!byQueue.has(queueItemId)) {
        byQueue.set(queueItemId, []);
      }
      byQueue.get(queueItemId).push(labelId);
    }

    const activeIds = byQueue.get(activeQueueIdRef.current);
    if (activeIds && activeIds.length > 0) {
      setLabelStateById((prev) => {
        const next = { ...prev };
        for (const id of activeIds) {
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
    }

    setQueue((prev) => {
      const next = prev.map((item) => {
        const ids = byQueue.get(item.id);
        if (!ids || ids.length === 0) return item;
        const nextMap = { ...(item.labelStateById || {}) };
        for (const id of ids) {
          nextMap[id] = {
            rotationDeg: defaultRotationDegRef.current,
            printed: false,
            downloaded: false,
            ...(nextMap[id] || {}),
            ...patch
          };
        }
        return { ...item, labelStateById: nextMap };
      });
      queueRef.current = next;
      return next;
    });
  }, []);

  const resolveAutoPackSheetSlots = useCallback(
    (chunk, activeRotationDeg = rotationDegRef.current) =>
      chunk.map((cand, slotIdx) => {
        if (!cand) return null;
        const candQueueId = cand.queueItemId || activeQueueIdRef.current;
        const queueItem = queueRef.current.find((q) => q.id === candQueueId);
        const savedRot =
          cand.id === activeLabelIdRef.current
            ? activeRotationDeg
            : queueItem?.labelStateById?.[cand.id]?.rotationDeg ??
              labelStateByIdRef.current[cand.id]?.rotationDeg ??
              defaultRotationDegRef.current;
        return {
          slotIndex: slotIdx,
          queueItemId: candQueueId || '',
          detectionId: cand.id || '',
          rotationDeg: normalizeRotationDeg(savedRot)
        };
      }),
    []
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
      mode = fitModeRef.current,
      preset = thermalPresetRef.current,
      margin = marginMmRef.current,
      targetPreset = getPresetById(presetIdRef.current)
    ) => {
      if (!targetCanvas) return false;
      return Boolean(
        renderCroppedLabelToCanvas(
          targetCanvas,
          { source, sx, sy, sw, sh },
          {
            rotationDeg: normalizeRotationDeg(savedRotationDeg),
            fitMode: mode,
            thermalPreset: preset,
            marginMm: margin,
            targetWidth: targetPreset.widthPx,
            targetHeight: targetPreset.heightPx
          }
        )
      );
    },
    []
  );

  const renderFullResPdfPage = useCallback(
    async (pageIndex, isStale, queueItemId = activeQueueIdRef.current) => {
      const bucket = queueResourcesRef.current.get(queueItemId);
      if (!bucket) {
        throw new Error('PDF document is no longer available.');
      }

      return getOrRenderFullResPage({
        bucket,
        pageIndex,
        isStale,
        maxEntries: MAX_FULL_PAGE_CANVAS_CACHE,
        renderPage: async (isAllStale) => {
          const pdf = bucket.pdfDoc;
          if (!pdf) {
            throw new Error('PDF document is no longer available.');
          }

          const page = await pdf.getPage(pageIndex + 1);
          let fullCanvas = null;
          try {
            if (isAllStale()) return null;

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

            fullCanvas = document.createElement('canvas');
            fullCanvas.width = fullWidth;
            fullCanvas.height = fullHeight;
            const context = fullCanvas.getContext('2d');
            if (!context) {
              clearCanvas(fullCanvas);
              fullCanvas = null;
              throw new Error('Could not acquire 2D canvas context.');
            }
            context.fillStyle = 'white';
            context.fillRect(0, 0, fullWidth, fullHeight);
            await page.render({ canvasContext: context, viewport }).promise;

            if (isAllStale()) {
              clearCanvas(fullCanvas);
              fullCanvas = null;
              return null;
            }

            return fullCanvas;
          } catch (err) {
            if (fullCanvas) {
              clearCanvas(fullCanvas);
            }
            throw err;
          } finally {
            if (typeof page.cleanup === 'function') {
              page.cleanup();
            }
          }
        }
      });
    },
    []
  );

  const resolveCropSpecForDetection = useCallback(
    async (
      detection,
      isStale,
      queueItemId = detection?.queueItemId || activeQueueIdRef.current
    ) => {
      if (!detection || !queueItemId) return null;
      const bucket = queueResourcesRef.current.get(queueItemId);
      if (!bucket) return null;
      const { boundingBox, pageIndex = 0, pageWidth, pageHeight, sourceType } =
        detection;
      if (sourceType === 'pdf' && bucket.pdfDoc) {
        const fullCanvas = await renderFullResPdfPage(
          pageIndex,
          isStale,
          queueItemId
        );
        if (!fullCanvas || isStale()) return null;
        const [sx, sy, sw, sh] = mapBoundingBoxToFullRes(
          boundingBox,
          pageWidth || fullCanvas.width,
          pageHeight || fullCanvas.height,
          fullCanvas.width,
          fullCanvas.height
        );
        return {
          source: fullCanvas,
          sx,
          sy,
          sw,
          sh,
          pageIndex,
          sourceType: 'pdf'
        };
      }
      if (bucket.sourceImage) {
        const img = bucket.sourceImage;
        const fullWidth = img.naturalWidth || img.width;
        const fullHeight = img.naturalHeight || img.height;
        const [sx, sy, sw, sh] = mapBoundingBoxToFullRes(
          boundingBox,
          pageWidth || fullWidth,
          pageHeight || fullHeight,
          fullWidth,
          fullHeight
        );
        return {
          source: img,
          sx,
          sy,
          sw,
          sh,
          pageIndex,
          sourceType: sourceType || 'image'
        };
      }
      return null;
    },
    [renderFullResPdfPage]
  );

  const composeSheetDetectionsToCanvas = useCallback(
    async (
      targetCanvas,
      preset,
      sheetDetections,
      showGuides,
      isStale,
      {
        marginMm = marginMmRef.current,
        thermalPreset = thermalPresetRef.current
      } = {}
    ) => {
      const ctx = initPresetSheetCanvas(targetCanvas, preset);
      if (!ctx) return false;

      const groupedSlots = groupEntriesByPage(sheetDetections, (cand) => {
        if (!cand) return '__empty__';
        const candQueueId = cand.queueItemId || activeQueueIdRef.current || '';
        return `${candQueueId}:${cand.pageIndex ?? 0}`;
      });

      for (const { item: cand, originalIndex: slotIdx } of groupedSlots) {
        if (isStale()) return false;
        if (!cand) continue;
        const candQueueId = cand.queueItemId || activeQueueIdRef.current;
        const cropSpec = await resolveCropSpecForDetection(
          cand,
          isStale,
          candQueueId
        );
        if (!cropSpec || isStale()) return false;
        const queueItem = queueRef.current.find((q) => q.id === candQueueId);
        const savedRot =
          cand.id === activeLabelIdRef.current
            ? rotationDegRef.current
            : queueItem?.labelStateById?.[cand.id]?.rotationDeg ??
              labelStateByIdRef.current[cand.id]?.rotationDeg ??
              defaultRotationDegRef.current;
        drawLabelInSheetSlot(ctx, preset, slotIdx, cropSpec, savedRot, {
          marginMm,
          thermalPreset
        });
      }

      if (showGuides) {
        drawSheetCutGuides(ctx, preset);
      }
      return true;
    },
    [resolveCropSpecForDetection]
  );

  const drawCroppedOutput = useCallback(
    (
      source,
      sx,
      sy,
      sw,
      sh,
      queueItemId,
      seq,
      labelId = null,
      savedRotationDeg = 0,
      mode = fitModeRef.current,
      preset = thermalPresetRef.current,
      margin = marginMmRef.current,
      pageIndex = null,
      sourceType = null
    ) => {
      const canvas = processedCanvasRef.current;
      if (!canvas) return false;

      const cropSpec = {
        source,
        sx,
        sy,
        sw,
        sh,
        queueItemId,
        pageIndex,
        sourceType
      };
      activeCropRef.current = cropSpec;

      const currentPreset = getPresetById(presetIdRef.current);
      const isSheet = isSheetPreset(currentPreset);
      const onRenderReady = () => {
        if (activeQueueIdRef.current !== queueItemId) return;
        const wasProcessing = statusRef.current === 'processing';
        setErrorMessage(null);
        setStatus('success');
        if (wasProcessing) {
          const activeItem = queueRef.current.find((q) => q.id === queueItemId);
          const count = activeItem?.detections?.length || 1;
          if (count === 1) {
            announce('1 shipping label found. Ready to print or download.');
          } else if (count > 1) {
            announce(
              `${count} shipping labels found. Showing Label #1. Ready to print or download.`
            );
          }
        }
      };

      const autoPack =
        isSheet && sheetPlacementRef.current === 'auto'
          ? resolveAutoPackSheet(queueRef.current, {
              activeQueueId: queueItemId,
              activeLabelId: labelId || activeLabelIdRef.current,
              fallbackIndex: detectionIndexRef.current,
              slotsPerSheet: currentPreset.slots
            })
          : null;

      if (autoPack && autoPack.totalLabels > 1) {
        const { chunk } = autoPack;
        const sheetSignature = buildSheetCompositionSignature({
          presetId: currentPreset.id,
          placement: 'auto',
          showCutGuides: showCutGuidesRef.current,
          marginMm: margin,
          thermalPreset: preset,
          slots: resolveAutoPackSheetSlots(chunk, savedRotationDeg)
        });
        if (
          hasProcessedOutputRef.current &&
          activeSheetSignatureRef.current === sheetSignature &&
          canvas.width === currentPreset.widthPx &&
          canvas.height === currentPreset.heightPx
        ) {
          onRenderReady();
          return true;
        }

        const isStale = () =>
          activeQueueIdRef.current !== queueItemId ||
          processedImageSeqRef.current !== seq ||
          !isMountedRef.current;

        composeSheetDetectionsToCanvas(
          canvas,
          currentPreset,
          chunk,
          showCutGuidesRef.current,
          isStale,
          { marginMm: margin, thermalPreset: preset }
        )
          .then((ok) => {
            if (!ok || isStale()) return;
            commitProcessedCanvasRender({ sheetSignature });
            onRenderReady();
          })
          .catch(() => {});
        return true;
      }

      const singleSheetSignature = isSheet
        ? buildSheetCompositionSignature({
            presetId: currentPreset.id,
            placement: 'single',
            showCutGuides: showCutGuidesRef.current,
            marginMm: margin,
            thermalPreset: preset,
            slots: [
              {
                slotIndex: selectedSlotRef.current,
                queueItemId: queueItemId || '',
                detectionId: labelId || activeLabelIdRef.current || '',
                rotationDeg: savedRotationDeg
              }
            ]
          })
        : null;

      if (
        isSheet &&
        hasProcessedOutputRef.current &&
        activeSheetSignatureRef.current === singleSheetSignature &&
        canvas.width === currentPreset.widthPx &&
        canvas.height === currentPreset.heightPx
      ) {
        onRenderReady();
        return true;
      }

      const layout = isSheet
        ? renderPresetToCanvas(
            canvas,
            currentPreset,
            [
              {
                slotIndex: selectedSlotRef.current,
                cropSpec,
                rotationDeg: savedRotationDeg
              }
            ],
            {
              fitMode: mode,
              marginMm: margin,
              thermalPreset: preset,
              showCutGuides: showCutGuidesRef.current
            }
          )
        : renderCroppedLabelToCanvas(canvas, cropSpec, {
            rotationDeg: savedRotationDeg,
            fitMode: mode,
            thermalPreset: preset,
            marginMm: margin,
            targetWidth: currentPreset.widthPx,
            targetHeight: currentPreset.heightPx
          });
      if (!layout) return false;

      commitProcessedCanvasRender({ sheetSignature: singleSheetSignature });
      onRenderReady();
      return true;
    },
    [
      commitProcessedCanvasRender,
      announce,
      composeSheetDetectionsToCanvas,
      resolveAutoPackSheetSlots
    ]
  );

  const renderDetectionToOffscreenCanvas = useCallback(
    async (
      detection,
      savedRotationDeg,
      isStale,
      queueItemId = detection?.queueItemId || activeQueueIdRef.current
    ) => {
      if (!detection || !queueItemId || isStale()) return null;
      const bucket = queueResourcesRef.current.get(queueItemId);
      if (!bucket) return null;

      const normalizedRot = normalizeRotationDeg(savedRotationDeg);
      const activeFitMode = fitModeRef.current;
      const activeThermal = thermalPresetRef.current;
      const activeMargin = marginMmRef.current;
      const currentPreset = getPresetById(presetIdRef.current);
      const geometryFingerprint = buildCropGeometryFingerprint(detection);
      const canUseCroppedCache = !isSheetPreset(currentPreset) && Boolean(detection.id);

      if (canUseCroppedCache) {
        const cached = getMatchingCroppedCacheEntry(bucket.croppedCache, detection.id, {
          rotationDeg: normalizedRot,
          fitMode: activeFitMode,
          thermalPreset: activeThermal,
          marginMm: activeMargin,
          presetId: currentPreset.id,
          geometryFingerprint
        });
        if (cached?.blob) {
          return cached.blob;
        }
      }

      const tempCanvas = document.createElement('canvas');
      try {
        const cropSpec = await resolveCropSpecForDetection(
          detection,
          isStale,
          queueItemId
        );
        if (!cropSpec || isStale()) {
          clearCanvas(tempCanvas);
          return null;
        }
        const drawn = drawCroppedToCanvas(
          tempCanvas,
          cropSpec.source,
          cropSpec.sx,
          cropSpec.sy,
          cropSpec.sw,
          cropSpec.sh,
          normalizedRot,
          activeFitMode,
          activeThermal,
          activeMargin,
          currentPreset
        );

        if (!drawn || isStale()) {
          clearCanvas(tempCanvas);
          return null;
        }
        return {
          canvas: tempCanvas,
          clearAfterEmbed: true,
          onPngEncoded: canUseCroppedCache
            ? (pngBytes) => {
                if (
                  isStale() ||
                  queueResourcesRef.current.get(queueItemId) !== bucket
                ) {
                  return;
                }
                const blob = new Blob([pngBytes], { type: 'image/png' });
                const url = URL.createObjectURL(blob);
                setCachedCropUrl(
                  queueItemId,
                  detection.id,
                  url,
                  normalizedRot,
                  activeFitMode,
                  activeThermal,
                  activeMargin,
                  currentPreset.id,
                  blob,
                  geometryFingerprint
                );
              }
            : undefined
        };
      } catch (err) {
        clearCanvas(tempCanvas);
        throw err;
      }
    },
    [resolveCropSpecForDetection, drawCroppedToCanvas, setCachedCropUrl]
  );

  const renderDetectionBlobUrl = useCallback(
    async (
      detection,
      savedRotationDeg,
      isStale,
      queueItemId = detection?.queueItemId || activeQueueIdRef.current
    ) => {
      if (!detection || !queueItemId) return null;
      const bucket = queueResourcesRef.current.get(queueItemId);
      if (!bucket) return null;

      const normalizedRot = normalizeRotationDeg(savedRotationDeg);
      const activeFitMode = fitModeRef.current;
      const activeThermal = thermalPresetRef.current;
      const activeMargin = marginMmRef.current;
      const currentPreset = getPresetById(presetIdRef.current);
      const geometryFingerprint = buildCropGeometryFingerprint(detection);
      const cached =
        !isSheetPreset(currentPreset) && detection.id
          ? getMatchingCroppedCacheEntry(bucket.croppedCache, detection.id, {
              rotationDeg: normalizedRot,
              fitMode: activeFitMode,
              thermalPreset: activeThermal,
              marginMm: activeMargin,
              presetId: currentPreset.id,
              geometryFingerprint
            })
          : null;
      if (cached) {
        return cached.url;
      }

      const tempCanvas = document.createElement('canvas');
      try {
        const cropSpec = await resolveCropSpecForDetection(
          detection,
          isStale,
          queueItemId
        );
        if (!cropSpec || isStale()) return null;
        const drawn = drawCroppedToCanvas(
          tempCanvas,
          cropSpec.source,
          cropSpec.sx,
          cropSpec.sy,
          cropSpec.sw,
          cropSpec.sh,
          normalizedRot,
          activeFitMode,
          activeThermal,
          activeMargin,
          currentPreset
        );

        if (!drawn || isStale()) return null;
        const blob = await canvasToBlob(tempCanvas, 'image/png');
        if (isStale()) {
          return null;
        }
        const url = URL.createObjectURL(blob);
        if (!isSheetPreset(currentPreset) && detection.id) {
          setCachedCropUrl(
            queueItemId,
            detection.id,
            url,
            normalizedRot,
            activeFitMode,
            activeThermal,
            activeMargin,
            currentPreset.id,
            blob,
            geometryFingerprint
          );
        }
        return url;
      } finally {
        tempCanvas.width = 0;
        tempCanvas.height = 0;
      }
    },
    [resolveCropSpecForDetection, drawCroppedToCanvas, setCachedCropUrl]
  );

  const renderSheetBlobUrl = useCallback(
    async (sheetDetections, preset, showGuides, isStale) => {
      if (!Array.isArray(sheetDetections) || sheetDetections.length === 0) {
        return null;
      }
      const tempCanvas = document.createElement('canvas');
      try {
        const drawn = await composeSheetDetectionsToCanvas(
          tempCanvas,
          preset,
          sheetDetections,
          showGuides,
          isStale
        );
        if (!drawn || isStale()) return null;
        const url = await canvasToObjectUrl(tempCanvas, 'image/png');
        if (isStale()) {
          URL.revokeObjectURL(url);
          return null;
        }
        return url;
      } finally {
        tempCanvas.width = 0;
        tempCanvas.height = 0;
      }
    },
    [composeSheetDetectionsToCanvas]
  );

  const applyCrop = useCallback(
    async (
      detection,
      index = 0,
      overrideRotationDeg = null,
      targetQueueId = detection?.queueItemId || activeQueueIdRef.current
    ) => {
      if (!detection || !targetQueueId) return;
      const bucket = queueResourcesRef.current.get(targetQueueId);
      if (!bucket) return;

      const { boundingBox, pageIndex = 0, pageWidth, pageHeight, sourceType } =
        detection;
      const cropReqId = ++cropRequestIdRef.current;
      const seq = ++processedImageSeqRef.current;
      const isStale = () =>
        activeQueueIdRef.current !== targetQueueId ||
        cropRequestIdRef.current !== cropReqId ||
        processedImageSeqRef.current !== seq;

      const queueItem = queueRef.current.find((q) => q.id === targetQueueId);
      const itemLabelStates =
        queueItem?.labelStateById || labelStateByIdRef.current;
      const savedRotation =
        overrideRotationDeg !== null
          ? ((overrideRotationDeg % 360) + 360) % 360
          : itemLabelStates[detection.id]?.rotationDeg ??
            defaultRotationDegRef.current;

      activeLabelIdRef.current = detection.id || null;
      detectionIndexRef.current = index;
      setDetectionIndex(index);
      updateQueueItem(targetQueueId, { activeCandidateIndex: index });
      rotationDegRef.current = savedRotation;
      setRotationDeg(savedRotation);

      const existingThumb =
        bucket.pageThumbnails[pageIndex] || detection.pageSrc;
      if (existingThumb) {
        setOriginalImage(existingThumb);
      } else if (bucket.thumbnailPromises.has(pageIndex)) {
        bucket.thumbnailPromises
          .get(pageIndex)
          .then((url) => {
            if (!isStale() && url) {
              setOriginalImage(url);
            }
          })
          .catch(() => {});
      }

      try {
        if (sourceType === 'pdf' && bucket.pdfDoc) {
          const fullCanvas = await renderFullResPdfPage(
            pageIndex,
            isStale,
            targetQueueId
          );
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
            targetQueueId,
            seq,
            detection.id,
            savedRotation,
            fitModeRef.current,
            thermalPresetRef.current,
            marginMmRef.current,
            pageIndex,
            'pdf'
          );
        } else if (bucket.sourceImage) {
          const img = bucket.sourceImage;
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
            targetQueueId,
            seq,
            detection.id,
            savedRotation,
            fitModeRef.current,
            thermalPresetRef.current,
            marginMmRef.current,
            pageIndex,
            sourceType || 'image'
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
      updateQueueItem,
      announce
    ]
  );

  const syncActiveViewForItem = useCallback(
    (item) => {
      if (!item) {
        activeQueueIdRef.current = null;
        activeCropRef.current = null;
        setActiveQueueId(null);
        setSourceFileName('Waiting for file');
        setOriginalImage(null);
        clearProcessedOutput();
        allDetectionsRef.current = [];
        detectionIndexRef.current = 0;
        setAllDetections([]);
        setDetectionIndex(0);
        rotationDegRef.current = 0;
        setRotationDeg(0);
        setLabelStateById({});
        labelStateByIdRef.current = {};
        setPdfTotalPages(0);
        setScannedPageCount(0);
        setSourcePageCount(0);
        setErrorMessage(null);
        setStatus('ready');
        return;
      }

      activeQueueIdRef.current = item.id;
      setActiveQueueId(item.id);
      setSourceFileName(item.name);
      setPdfTotalPages(item.pdfTotalPages || 0);
      setScannedPageCount(item.scannedPageCount || 0);
      setSourcePageCount(item.sourcePageCount || 0);
      const nextLabelStates = item.labelStateById || {};
      labelStateByIdRef.current = nextLabelStates;
      setLabelStateById(nextLabelStates);

      if (item.status === QUEUE_STATUS.READY && item.detections.length > 0) {
        const sorted = sortDetections(item.detections, sortModeRef.current);
        const targetIdx =
          item.activeCandidateIndex >= 0 &&
          item.activeCandidateIndex < sorted.length
            ? item.activeCandidateIndex
            : 0;
        allDetectionsRef.current = sorted;
        detectionIndexRef.current = targetIdx;
        setAllDetections(sorted);
        setErrorMessage(null);
        setStatus('success');
        applyCrop(sorted[targetIdx], targetIdx, null, item.id);
        return;
      }

      if (item.status === QUEUE_STATUS.ERROR) {
        activeCropRef.current = null;
        allDetectionsRef.current = [];
        detectionIndexRef.current = 0;
        setAllDetections([]);
        setDetectionIndex(0);
        clearProcessedOutput();
        const bucket = queueResourcesRef.current.get(item.id);
        setOriginalImage(bucket?.pageThumbnails?.[0] || null);
        setErrorMessage(item.error || DEFAULT_ERROR_MESSAGE);
        setStatus('error');
        return;
      }

      // QUEUED or SCANNING
      activeCropRef.current = null;
      allDetectionsRef.current = [];
      detectionIndexRef.current = 0;
      setAllDetections([]);
      setDetectionIndex(0);
      clearProcessedOutput();
      const bucket = queueResourcesRef.current.get(item.id);
      setOriginalImage(bucket?.pageThumbnails?.[0] || null);
      setErrorMessage(null);
      if (scanningQueueIdRef.current === item.id) {
        setScanningProgress({
          current: pagesFinished.current,
          total: Math.max(1, totalPagesRef.current)
        });
      } else {
        setScanningProgress({ current: 0, total: 1 });
      }
      setStatus('processing');
    },
    [applyCrop, clearProcessedOutput]
  );

  const startModelInitialization = useCallback(
    async ({ force = false } = {}) => {
      if (!force && modelInitInFlightRef.current) {
        return;
      }

      const initRunId = ++modelInitRunIdRef.current;
      modelInitInFlightRef.current = true;
      setErrorMessage(null);
      setModelStatus('warming');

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
        setModelStatus('ready');
      } catch (err) {
        if (
          err?.name === 'AbortError' ||
          modelInitRunIdRef.current !== initRunId
        ) {
          return;
        }
        modelInitInFlightRef.current = false;
        activeRunIdRef.current += 1;
        processedImageSeqRef.current += 1;
        rejectPendingWorkerRequests();
        scanningQueueIdRef.current = null;
        activeQueueIdRef.current = null;
        setActiveQueueId(null);
        queueRef.current = [];
        setQueue([]);
        releaseCroppedCache();
        clearProcessedOutput();
        setOriginalImage(null);
        allDetectionsRef.current = [];
        setAllDetections([]);
        detectionIndexRef.current = 0;
        setDetectionIndex(0);
        releaseDocumentResources();
        pendingFileRef.current = null;
        setIntakeNotice(null);
        setModelStatus('error');
        announce('');
        setErrorMessage(formatDetectorError(err));
        statusRef.current = 'model-error';
        setStatus('model-error');
      }
    },
    [
      spawnWorker,
      rejectPendingWorkerRequests,
      releaseCroppedCache,
      clearProcessedOutput,
      releaseDocumentResources,
      announce
    ]
  );

  useEffect(() => {
    document.title = DEFAULT_DOCUMENT_TITLE;
    startModelInitialization({ force: true });

    return () => {
      modelInitRunIdRef.current += 1;
      modelInitInFlightRef.current = false;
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
      processedRenderVersionRef.current += 1;
      releaseCroppedCache();
      clearActivePngExport();
    };
  }, [releaseCroppedCache, clearActivePngExport]);

  useLayoutEffect(() => {
    if (!hasProcessedOutput) return;
    paintPreviewCanvas();
  }, [hasProcessedOutput, presetId, paintPreviewCanvas]);

  useEffect(() => {
    if (!hasProcessedOutput) return;
    const handleResize = () => {
      paintPreviewCanvas();
    };
    window.addEventListener('resize', handleResize);

    const frameEl = stageFrameRef.current;
    let observer = null;
    if (frameEl && typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(() => {
        paintPreviewCanvas();
      });
      observer.observe(frameEl);
    }

    return () => {
      window.removeEventListener('resize', handleResize);
      observer?.disconnect();
    };
  }, [hasProcessedOutput, paintPreviewCanvas]);

  const clearWorkingState = useCallback(() => {
    processedImageSeqRef.current += 1;
    scanningQueueIdRef.current = null;
    activeQueueIdRef.current = null;
    setActiveQueueId(null);
    queueRef.current = [];
    setQueue([]);
    releaseCroppedCache();
    clearProcessedOutput();
    setOriginalImage(null);
    allDetectionsRef.current = [];
    setAllDetections([]);
    detectionIndexRef.current = 0;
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
    selectedSlotRef.current = 0;
    setSelectedSlot(0);
    sheetPlacementRef.current = 'single';
    setSheetPlacement('single');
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
    clearProcessedOutput,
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
    if (modelInitInFlightRef.current) {
      return;
    }
    activeRunIdRef.current += 1;
    clearWorkingState();
    setSourceFileName('Waiting for file');
    markUserReset();
    statusRef.current = 'ready';
    setStatus('ready');
    announce('Retrying label detector initialization.');
    startModelInitialization();
  }, [clearWorkingState, markUserReset, announce, startModelInitialization]);

  const handleCancelProcessing = useCallback(() => {
    activeRunIdRef.current += 1;
    pendingFileRef.current = null;
    setIntakeNotice(null);
    rejectPendingWorkerRequests();
    clearWorkingState();
    setSourceFileName('Waiting for file');
    if (workerRef.current && !workerInitFailedRef.current) {
      markUserReset();
      statusRef.current = 'ready';
      setStatus('ready');
      announce('Scanning cancelled. Ready for a new shipping label file.');
      return;
    }
    markUserReset();
    statusRef.current = 'ready';
    setStatus('ready');
    announce('Scanning cancelled. Reloading label detector.');
    startModelInitialization({ force: true });
  }, [
    rejectPendingWorkerRequests,
    clearWorkingState,
    markUserReset,
    announce,
    startModelInitialization
  ]);

  const sendImageDataToWorker = useCallback(
    async (
      imageData,
      sourceWidth,
      sourceHeight,
      pageIndex,
      runId,
      sourceType,
      queueItemId,
      itemFileName,
      letterbox = null
    ) => {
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
          queueItemId,
          sourceFileName: itemFileName,
          resolve,
          reject
        });
        worker.postMessage(
          {
            type: 'infer',
            requestId,
            runId,
            imageData: imageData.data,
            width: imageData.width,
            height: imageData.height,
            sourceWidth,
            sourceHeight,
            letterbox,
            pageIndex
          },
          [imageData.data.buffer]
        );
      });
    },
    []
  );

  const dispatchImageToWorker = useCallback(
    (imageSrc, pageIndex, runId, bucket, queueItemId, itemFileName) =>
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

          bucket.sourceImage = img;

          let imageData;
          let letterbox;
          try {
            ({ imageData, letterbox } = extractDetectionImageData(
              img,
              DETECTION_SIZE
            ));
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
            'image',
            queueItemId,
            itemFileName,
            letterbox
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
    async (pdf, startPage, endPage, runId, bucket, queueItemId, itemFileName) => {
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
        let letterbox;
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

          ({ imageData, letterbox } = extractDetectionImageData(
            renderCanvas,
            DETECTION_SIZE
          ));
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
          'pdf',
          queueItemId,
          itemFileName,
          letterbox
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
            if (
              activeRunIdRef.current !== runId ||
              !queueResourcesRef.current.has(queueItemId)
            ) {
              URL.revokeObjectURL(url);
              return null;
            }
            bucket.objectUrls.push(url);
            bucket.pageThumbnails[pageIndex] = url;
            if (pageIndex === 0 && activeQueueIdRef.current === queueItemId) {
              setOriginalImage(url);
            }
            return url;
          })
          .catch(() => null)
          .finally(() => {
            renderCanvas.width = 0;
            renderCanvas.height = 0;
          });
        bucket.thumbnailPromises.set(pageIndex, thumbPromise);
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
    async (item, bucket, runId) => {
      const arrayBuffer = await item.file.arrayBuffer();
      if (activeRunIdRef.current !== runId) throw createAbortError();

      const pdfjsLib = await loadPdfJs();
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

      bucket.pdfDoc = pdf;
      bucket.sourceType = 'pdf';
      const docTotalPages = pdf.numPages || 0;
      if (docTotalPages === 0) {
        throw new Error('The uploaded PDF contains no pages.');
      }

      const initialBatchEnd = Math.min(docTotalPages, PDF_PAGE_BATCH_SIZE);
      pdfTotalPagesRef.current = docTotalPages;
      totalPagesRef.current = initialBatchEnd;
      bucket.pageThumbnails = new Array(docTotalPages);

      if (activeQueueIdRef.current === item.id) {
        setSourcePageCount(docTotalPages);
        setPdfTotalPages(docTotalPages);
        setScannedPageCount(0);
        setScanningProgress({ current: 0, total: initialBatchEnd });
        if (initialBatchEnd > 1) {
          announce(
            docTotalPages > initialBatchEnd
              ? `Scanning pages 1 to ${initialBatchEnd} of ${docTotalPages}.`
              : `Scanning ${initialBatchEnd} pages. Page 1 of ${initialBatchEnd}.`
          );
        }
      }

      await scanPdfPageRange(
        pdf,
        1,
        initialBatchEnd,
        runId,
        bucket,
        item.id,
        item.name
      );

      return { docTotalPages, scannedPages: initialBatchEnd };
    },
    [scanPdfPageRange, announce]
  );

  const processFile = useCallback(
    async (item) => {
      if (!item) return;
      if (!item.validation && typeof item.name === 'string') {
        handleIncomingFilesRef.current?.([item]);
        return;
      }
      if (!item.validation?.ok) return;
      const runId = ++activeRunIdRef.current;
      scanningQueueIdRef.current = item.id;

      resultsAccumulator.current = [];
      pagesFinished.current = 0;
      pageFailuresRef.current = 0;
      lastWorkerErrorRef.current = null;
      totalPagesRef.current = 1;
      pdfTotalPagesRef.current = 0;
      scannedPageCountRef.current = 0;
      isAppendingChunkRef.current = false;

      const bucket = getOrCreateResourceBucket(item.id);
      updateQueueItem(item.id, { status: QUEUE_STATUS.SCANNING, error: null });

      if (activeQueueIdRef.current === item.id) {
        setSourceFileName(item.name);
        setErrorMessage(null);
        setOriginalImage(null);
        clearProcessedOutput();
        setScanningProgress({ current: 0, total: 1 });
        setStatus('processing');
        announce(`Scanning ${item.name} for shipping labels.`);
      }

      let docTotalPages = 1;
      let scannedPages = 1;

      try {
        if (item.isPdf) {
          const pdfResult = await processPdf(item, bucket, runId);
          docTotalPages = pdfResult.docTotalPages;
          scannedPages = pdfResult.scannedPages;
        } else {
          const imageUrl = URL.createObjectURL(item.file);
          bucket.objectUrls.push(imageUrl);
          bucket.sourceType = 'image';
          bucket.pageThumbnails = [imageUrl];
          totalPagesRef.current = 1;
          docTotalPages = 1;
          scannedPages = 1;

          if (activeQueueIdRef.current === item.id) {
            setSourcePageCount(1);
            setOriginalImage(imageUrl);
            setScanningProgress({ current: 0, total: 1 });
          }

          await dispatchImageToWorker(
            imageUrl,
            0,
            runId,
            bucket,
            item.id,
            item.name
          );
        }

        if (activeRunIdRef.current !== runId) {
          return;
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

        let updatedEntry = null;
        if (outcome.kind === 'worker-error') {
          updatedEntry = {
            ...item,
            status: QUEUE_STATUS.ERROR,
            error: outcome.error,
            detections: [],
            sourcePageCount: docTotalPages,
            pdfTotalPages: item.isPdf ? docTotalPages : 0,
            scannedPageCount: item.isPdf ? scannedPages : 0
          };
        } else if (outcome.kind === 'no-label') {
          updatedEntry = {
            ...item,
            status: QUEUE_STATUS.ERROR,
            error:
              item.isPdf && docTotalPages > scannedPages
                ? {
                    title: 'No shipping labels found in scanned pages',
                    detail: `Scanned ${scannedPages} of ${docTotalPages} pages without finding a shipping label. Scan the next pages to continue.`
                  }
                : DEFAULT_ERROR_MESSAGE,
            detections: [],
            sourcePageCount: docTotalPages,
            pdfTotalPages: item.isPdf ? docTotalPages : 0,
            scannedPageCount: item.isPdf ? scannedPages : 0
          };
        } else {
          updatedEntry = {
            ...item,
            status: QUEUE_STATUS.READY,
            error: null,
            detections: sorted,
            activeCandidateIndex: 0,
            sourcePageCount: docTotalPages,
            pdfTotalPages: item.isPdf ? docTotalPages : 0,
            scannedPageCount: item.isPdf ? scannedPages : 0
          };
        }

        updateQueueItem(item.id, updatedEntry);

        if (activeQueueIdRef.current === item.id) {
          syncActiveViewForItem(updatedEntry);
        } else if (
          updatedEntry.status === QUEUE_STATUS.READY &&
          statusRef.current !== 'success'
        ) {
          syncActiveViewForItem(updatedEntry);
        } else if (
          updatedEntry.status === QUEUE_STATUS.READY &&
          isSheetPreset(getPresetById(presetIdRef.current)) &&
          sheetPlacementRef.current === 'auto'
        ) {
          rerenderActiveCropRef.current?.();
        }
      } catch (err) {
        if (err?.name === 'AbortError' || activeRunIdRef.current !== runId) {
          return;
        }
        const formattedErr = formatDetectorError(err);
        const erroredEntry = {
          ...item,
          status: QUEUE_STATUS.ERROR,
          error: formattedErr,
          detections: [],
          sourcePageCount: item.isPdf ? docTotalPages : 0,
          pdfTotalPages: item.isPdf ? docTotalPages : 0,
          scannedPageCount: item.isPdf ? scannedPages : 0
        };
        updateQueueItem(item.id, erroredEntry);
        if (activeQueueIdRef.current === item.id) {
          announce('');
          syncActiveViewForItem(erroredEntry);
        }
      } finally {
        if (scanningQueueIdRef.current === item.id) {
          scanningQueueIdRef.current = null;
          pumpQueueRef.current?.();
        }
      }
    },
    [
      getOrCreateResourceBucket,
      updateQueueItem,
      clearProcessedOutput,
      processPdf,
      dispatchImageToWorker,
      syncActiveViewForItem,
      announce
    ]
  );

  const pumpQueue = useCallback(() => {
    if (
      statusRef.current === 'model-error' ||
      workerInitFailedRef.current ||
      scanningQueueIdRef.current !== null ||
      isAppendingChunkRef.current
    ) {
      return;
    }
    const nextItem = queueRef.current.find(
      (entry) => entry.status === QUEUE_STATUS.QUEUED
    );
    if (nextItem) {
      processFile(nextItem);
    }
  }, [processFile]);

  useEffect(() => {
    pumpQueueRef.current = pumpQueue;
  }, [pumpQueue]);

  const handleScanNextPages = useCallback(async () => {
    const itemId = activeQueueIdRef.current;
    if (!itemId || isScanningMore || scanningQueueIdRef.current !== null) return;
    const activeItem = queueRef.current.find((q) => q.id === itemId);
    const bucket = queueResourcesRef.current.get(itemId);
    const pdf = bucket?.pdfDoc;
    if (!activeItem || !pdf) return;

    const currentScanned = activeItem.scannedPageCount || 0;
    const docTotal = activeItem.pdfTotalPages || 0;
    if (currentScanned >= docTotal) return;

    const runId = ++activeRunIdRef.current;
    const startPage = currentScanned + 1;
    const endPage = Math.min(currentScanned + PDF_PAGE_BATCH_SIZE, docTotal);

    setIsScanningMore(true);
    isAppendingChunkRef.current = true;
    resultsAccumulator.current = [...(activeItem.detections || [])];
    pagesFinished.current = currentScanned;
    pageFailuresRef.current = 0;
    lastWorkerErrorRef.current = null;
    totalPagesRef.current = endPage;
    pdfTotalPagesRef.current = docTotal;
    setScanningProgress({ current: currentScanned, total: endPage });
    announce(`Scanning pages ${startPage} to ${endPage} of ${docTotal}.`);

    try {
      await scanPdfPageRange(
        pdf,
        startPage,
        endPage,
        runId,
        bucket,
        itemId,
        activeItem.name
      );
      if (activeRunIdRef.current !== runId) return;

      const sorted = sortDetections(
        resultsAccumulator.current,
        sortModeRef.current
      );
      const outcome = resolvePdfCompletionOutcome({
        totalPages: endPage,
        detectionsCount: sorted.length,
        failedPages: pageFailuresRef.current,
        lastWorkerError: lastWorkerErrorRef.current
      });

      isAppendingChunkRef.current = false;
      setIsScanningMore(false);

      if (outcome.kind === 'worker-error') {
        const updated = {
          ...activeItem,
          status: QUEUE_STATUS.ERROR,
          error: outcome.error,
          scannedPageCount: endPage
        };
        updateQueueItem(itemId, updated);
        if (activeQueueIdRef.current === itemId) {
          syncActiveViewForItem(updated);
        }
        return;
      }

      if (outcome.kind === 'no-label') {
        const updated = {
          ...activeItem,
          status: QUEUE_STATUS.ERROR,
          error:
            docTotal > endPage
              ? {
                  title: 'No shipping labels found in scanned pages',
                  detail: `Scanned ${endPage} of ${docTotal} pages without finding a shipping label. Scan the next pages to continue.`
                }
              : DEFAULT_ERROR_MESSAGE,
          scannedPageCount: endPage
        };
        updateQueueItem(itemId, updated);
        if (activeQueueIdRef.current === itemId) {
          syncActiveViewForItem(updated);
        }
        return;
      }

      const preservedIdx = activeLabelIdRef.current
        ? Math.max(
            0,
            sorted.findIndex((item) => item.id === activeLabelIdRef.current)
          )
        : 0;
      const updated = {
        ...activeItem,
        status: QUEUE_STATUS.READY,
        error: null,
        detections: sorted,
        activeCandidateIndex: preservedIdx,
        scannedPageCount: endPage
      };
      updateQueueItem(itemId, updated);
      if (activeQueueIdRef.current === itemId) {
        setScannedPageCount(endPage);
        setAllDetections(sorted);
        setDetectionIndex(preservedIdx);
        if (statusRef.current !== 'success') {
          syncActiveViewForItem(updated);
        } else {
          announce(
            `Scanned ${endPage} of ${docTotal} pages. ${sorted.length} shipping labels found in total.`
          );
        }
      }
    } catch (err) {
      if (err?.name === 'AbortError' || activeRunIdRef.current !== runId) {
        return;
      }
      setIsScanningMore(false);
      isAppendingChunkRef.current = false;
      announce('Could not scan additional PDF pages.');
    } finally {
      isAppendingChunkRef.current = false;
      setIsScanningMore(false);
      pumpQueueRef.current?.();
    }
  }, [isScanningMore, scanPdfPageRange, updateQueueItem, syncActiveViewForItem, announce]);

  const handleIncomingFiles = useCallback(
    (files) => {
      if (!files || files.length === 0) return;
      const currentStatus = statusRef.current;

      if (currentStatus === 'model-error') {
        return;
      }

      lastFileTypeRef.current = classifyFileFormat(files[0]);

      const { nextQueue, addedEntries, overflowCount } = enqueueFiles(
        queueRef.current,
        files,
        () => `q-${++queueIdCounterRef.current}`,
        MAX_QUEUE_FILES
      );

      if (overflowCount > 0) {
        const msg = buildQueueOverflowNotice(overflowCount, MAX_QUEUE_FILES);
        setIntakeNotice({ kind: 'multi-file', message: msg });
        announce(msg);
      } else {
        setIntakeNotice(null);
      }

      if (addedEntries.length === 0) {
        return;
      }

      queueRef.current = nextQueue;
      setQueue(nextQueue);

      const currentActive = nextQueue.find(
        (q) => q.id === activeQueueIdRef.current
      );
      const shouldSelectNew =
        !currentActive || currentActive.status === QUEUE_STATUS.ERROR;

      if (shouldSelectNew) {
        const firstValid = addedEntries.find(
          (entry) => entry.status === QUEUE_STATUS.QUEUED
        );
        const initialSelection = firstValid || addedEntries[0];
        syncActiveViewForItem(initialSelection);
      }

      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }

      pumpQueue();
    },
    [announce, syncActiveViewForItem, pumpQueue]
  );

  handleIncomingFilesRef.current = handleIncomingFiles;

  const handleLoadSampleSheet = useCallback(async () => {
    if (isGeneratingSample || statusRef.current !== 'ready') {
      return;
    }

    setIsGeneratingSample(true);
    setIntakeNotice(null);
    try {
      const { generateSampleCarrierSheetFile } = await import(
        './utils/sampleCarrierSheet'
      );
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
    if (status !== 'ready') return undefined;

    let idleId = null;
    let timeoutId = null;

    const prefetchPdfJs = () => {
      loadPdfJs().catch(() => {
        // Swallow idle prefetch errors; processPdf will retry on demand.
      });
    };

    if (
      typeof window !== 'undefined' &&
      typeof window.requestIdleCallback === 'function'
    ) {
      idleId = window.requestIdleCallback(prefetchPdfJs, { timeout: 2500 });
    } else if (typeof window !== 'undefined') {
      timeoutId = window.setTimeout(prefetchPdfJs, 1200);
    }

    return () => {
      if (
        idleId !== null &&
        typeof window !== 'undefined' &&
        typeof window.cancelIdleCallback === 'function'
      ) {
        window.cancelIdleCallback(idleId);
      }
      if (timeoutId !== null && typeof window !== 'undefined') {
        window.clearTimeout(timeoutId);
      }
    };
  }, [status]);

  useEffect(() => {
    if (
      status === 'ready' &&
      (pendingFileRef.current ||
        queueRef.current.some((q) => q.status === QUEUE_STATUS.QUEUED))
    ) {
      pendingFileRef.current = null;
      const firstValid = queueRef.current.find(
        (q) => q.status === QUEUE_STATUS.QUEUED
      );
      const target = firstValid || queueRef.current[0];
      if (target) {
        syncActiveViewForItem(target);
        pumpQueue();
      }
    }
  }, [status, syncActiveViewForItem, pumpQueue]);

  useEffect(() => {
    const handlePaste = (e) => {
      if (statusRef.current === 'model-error') return;
      const items = e.clipboardData?.items;
      if (!items) return;
      const pastedFiles = [];
      for (const item of items) {
        if (item.type.startsWith('image/') || item.type === 'application/pdf') {
          const blob = item.getAsFile();
          if (blob) {
            pastedFiles.push(blob);
          }
        }
      }
      if (pastedFiles.length > 0) {
        e.preventDefault();
        handleIncomingFiles(pastedFiles);
      }
    };
    window.addEventListener('paste', handlePaste);
    return () => window.removeEventListener('paste', handlePaste);
  }, [handleIncomingFiles]);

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
    if (statusRef.current === 'model-error') return;
    const files = e.target.files ? Array.from(e.target.files) : [];
    if (files.length > 0) handleIncomingFiles(files);
  };

  const handleSelectQueueItem = useCallback(
    (itemId) => {
      const item = queueRef.current.find((q) => q.id === itemId);
      if (!item || item.id === activeQueueIdRef.current) return;
      syncActiveViewForItem(item);
      announce(`Selected ${item.name}.`);
    },
    [syncActiveViewForItem, announce]
  );

  const handleRemoveQueueItem = useCallback(
    (itemId) => {
      const removed = queueRef.current.find((q) => q.id === itemId);
      if (!removed) return;

      if (scanningQueueIdRef.current === itemId) {
        activeRunIdRef.current += 1;
        rejectPendingWorkerRequests();
        scanningQueueIdRef.current = null;
      }

      releaseQueueItemResources(itemId);

      const remaining = queueRef.current.filter((q) => q.id !== itemId);
      queueRef.current = remaining;
      setQueue(remaining);

      if (remaining.length === 0) {
        reset();
        return;
      }

      if (activeQueueIdRef.current === itemId) {
        const nextActive =
          remaining.find((q) => q.status === QUEUE_STATUS.READY) ||
          remaining.find((q) => q.status === QUEUE_STATUS.SCANNING) ||
          remaining.find((q) => q.status === QUEUE_STATUS.QUEUED) ||
          remaining[0];
        syncActiveViewForItem(nextActive);
      } else if (
        isSheetPreset(getPresetById(presetIdRef.current)) &&
        sheetPlacementRef.current === 'auto'
      ) {
        const remainingReadyCount = collectReadyLabels(remaining).length;
        const nextPlacement = remainingReadyCount > 1 ? 'auto' : 'single';
        if (nextPlacement !== sheetPlacementRef.current) {
          sheetPlacementRef.current = nextPlacement;
          setSheetPlacement(nextPlacement);
        }
        rerenderActiveCropRef.current?.(
          rotationDegRef.current,
          fitModeRef.current,
          thermalPresetRef.current,
          marginMmRef.current,
          presetIdRef.current,
          selectedSlotRef.current,
          nextPlacement,
          showCutGuidesRef.current
        );
      }

      announce(`Removed ${removed.name} from queue.`);
      pumpQueue();
    },
    [
      rejectPendingWorkerRequests,
      releaseQueueItemResources,
      reset,
      syncActiveViewForItem,
      announce,
      pumpQueue
    ]
  );

  const rerenderActiveCrop = useCallback(
    (
      nextRotation = rotationDegRef.current,
      nextFitMode = fitModeRef.current,
      nextThermalPreset = thermalPresetRef.current,
      nextMarginMm = marginMmRef.current,
      nextPresetId = presetIdRef.current,
      nextSlot = selectedSlotRef.current,
      nextPlacement = sheetPlacementRef.current,
      nextShowCutGuides = showCutGuidesRef.current
    ) => {
      const canvas = processedCanvasRef.current;
      if (!canvas) return false;

      const activeCrop = activeCropRef.current;
      const targetQueueId = activeQueueIdRef.current;
      const activeId = activeLabelIdRef.current;
      const detections = allDetectionsRef.current;
      const activeDetection =
        (activeId && detections.find((item) => item.id === activeId)) ||
        detections[detectionIndexRef.current] ||
        null;
      const targetLabelId = activeId || activeDetection?.id || null;

      const targetPreset = getPresetById(nextPresetId);
      const isSheet = isSheetPreset(targetPreset);

      const autoPack =
        isSheet && nextPlacement === 'auto'
          ? resolveAutoPackSheet(queueRef.current, {
              activeQueueId: targetQueueId,
              activeLabelId: targetLabelId,
              fallbackIndex: detectionIndexRef.current,
              slotsPerSheet: targetPreset.slots
            })
          : null;

      if (autoPack && autoPack.totalLabels > 1) {
        const seq = ++processedImageSeqRef.current;
        const runId = activeRunIdRef.current;
        const { chunk } = autoPack;
        const sheetSignature = buildSheetCompositionSignature({
          presetId: targetPreset.id,
          placement: 'auto',
          showCutGuides: nextShowCutGuides,
          marginMm: nextMarginMm,
          thermalPreset: nextThermalPreset,
          slots: resolveAutoPackSheetSlots(chunk, nextRotation)
        });
        if (
          hasProcessedOutputRef.current &&
          activeSheetSignatureRef.current === sheetSignature &&
          canvas.width === targetPreset.widthPx &&
          canvas.height === targetPreset.heightPx
        ) {
          return true;
        }

        const isStale = () =>
          activeRunIdRef.current !== runId ||
          processedImageSeqRef.current !== seq ||
          activeQueueIdRef.current !== targetQueueId ||
          !isMountedRef.current;

        composeSheetDetectionsToCanvas(
          canvas,
          targetPreset,
          chunk,
          nextShowCutGuides,
          isStale,
          { marginMm: nextMarginMm, thermalPreset: nextThermalPreset }
        )
          .then((ok) => {
            if (!ok || isStale()) return;
            commitProcessedCanvasRender({ sheetSignature });
          })
          .catch(() => {});
        return true;
      }

      const singleSheetSignature = isSheet
        ? buildSheetCompositionSignature({
            presetId: targetPreset.id,
            placement: 'single',
            showCutGuides: nextShowCutGuides,
            marginMm: nextMarginMm,
            thermalPreset: nextThermalPreset,
            slots: [
              {
                slotIndex: nextSlot,
                queueItemId: targetQueueId || '',
                detectionId: targetLabelId || '',
                rotationDeg: nextRotation
              }
            ]
          })
        : null;

      if (
        isSheet &&
        hasProcessedOutputRef.current &&
        activeSheetSignatureRef.current === singleSheetSignature &&
        canvas.width === targetPreset.widthPx &&
        canvas.height === targetPreset.heightPx
      ) {
        return true;
      }

      if (!activeCrop && (!activeDetection || !targetQueueId)) {
        return false;
      }

      const seq = ++processedImageSeqRef.current;
      const runId = activeRunIdRef.current;

      const renderWithCropSpec = (cropSpec) => {
        const layout = isSheet
          ? renderPresetToCanvas(
              canvas,
              targetPreset,
              [
                {
                  slotIndex: nextSlot,
                  cropSpec,
                  rotationDeg: nextRotation
                }
              ],
              {
                fitMode: nextFitMode,
                marginMm: nextMarginMm,
                thermalPreset: nextThermalPreset,
                showCutGuides: nextShowCutGuides
              }
            )
          : renderCroppedLabelToCanvas(canvas, cropSpec, {
              rotationDeg: nextRotation,
              fitMode: nextFitMode,
              thermalPreset: nextThermalPreset,
              marginMm: nextMarginMm,
              targetWidth: targetPreset.widthPx,
              targetHeight: targetPreset.heightPx
            });
        if (!layout) return false;

        commitProcessedCanvasRender({ sheetSignature: singleSheetSignature });
        return true;
      };

      if (activeCrop && isDrawableCanvasSource(activeCrop.source)) {
        return renderWithCropSpec(activeCrop);
      }

      const isStale = () =>
        activeRunIdRef.current !== runId ||
        processedImageSeqRef.current !== seq ||
        activeQueueIdRef.current !== targetQueueId ||
        activeLabelIdRef.current !== targetLabelId ||
        !isMountedRef.current;

      if (
        activeCrop &&
        activeCrop.sourceType === 'pdf' &&
        Number.isFinite(activeCrop.pageIndex)
      ) {
        const cropQueueId = activeCrop.queueItemId || targetQueueId;
        renderFullResPdfPage(activeCrop.pageIndex, isStale, cropQueueId)
          .then((freshCanvas) => {
            if (!isDrawableCanvasSource(freshCanvas) || isStale()) return;
            const refreshedCrop = {
              ...activeCrop,
              source: freshCanvas,
              queueItemId: cropQueueId
            };
            activeCropRef.current = refreshedCrop;
            renderWithCropSpec(refreshedCrop);
          })
          .catch(() => {});
        return true;
      }

      if (!activeDetection || !targetQueueId) {
        return false;
      }

      resolveCropSpecForDetection(activeDetection, isStale, targetQueueId)
        .then((resolved) => {
          if (!resolved || !isDrawableCanvasSource(resolved.source) || isStale()) return;
          const hydratedCrop = { ...resolved, queueItemId: targetQueueId };
          activeCropRef.current = hydratedCrop;
          renderWithCropSpec(hydratedCrop);
        })
        .catch(() => {});
      return true;
    },
    [
      commitProcessedCanvasRender,
      composeSheetDetectionsToCanvas,
      renderFullResPdfPage,
      resolveAutoPackSheetSlots,
      resolveCropSpecForDetection
    ]
  );

  rerenderActiveCropRef.current = rerenderActiveCrop;

  const handleRotate = (angle = 90) => {
    if (!hasProcessedOutput || (!activeCropRef.current && !activeLabelIdRef.current)) {
      return;
    }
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
    if (!rerenderActiveCrop(nextRotation)) return;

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
    if (activeCropRef.current || (hasProcessedOutput && activeLabelIdRef.current)) {
      rotationDegRef.current = 0;
      setRotationDeg(0);
      rerenderActiveCrop(0);
      announce('Label orientation reset to 0 degrees.');
    } else if (activeDetection) {
      applyCrop(activeDetection, detectionIndex, 0);
      announce('Label orientation reset to 0 degrees.');
    }
  };

  const handleFitModeChange = (nextMode) => {
    if (
      nextMode === fitModeRef.current ||
      isSheetPreset(getPresetById(presetIdRef.current))
    ) {
      return;
    }
    fitModeRef.current = nextMode;
    setFitMode(nextMode);
    writePrintPreferences({
      fitMode: nextMode,
      thermalPreset: thermalPresetRef.current,
      marginMm: marginMmRef.current
    });
    if (hasProcessedOutput && (activeCropRef.current || activeLabelIdRef.current)) {
      rerenderActiveCrop(
        rotationDegRef.current,
        nextMode,
        thermalPresetRef.current,
        marginMmRef.current
      );
    }

    const currentPreset = getPresetById(presetIdRef.current);
    announce(
      nextMode === FIT_MODES.FIT
        ? `Fit Ratio enabled. Aspect ratio locked for ${currentPreset.fullName} printing.`
        : `Fill ${currentPreset.shortLabel} enabled. Label scaled uniformly with aspect ratio locked and safe quiet-zone margin.`
    );
  };

  const handleThermalPresetChange = (nextPreset) => {
    if (nextPreset === thermalPresetRef.current) return;
    thermalPresetRef.current = nextPreset;
    setThermalPreset(nextPreset);
    writePrintPreferences({
      fitMode: fitModeRef.current,
      thermalPreset: nextPreset,
      marginMm: marginMmRef.current
    });
    if (hasProcessedOutput && (activeCropRef.current || activeLabelIdRef.current)) {
      rerenderActiveCrop(
        rotationDegRef.current,
        fitModeRef.current,
        nextPreset,
        marginMmRef.current
      );
    }

    const label =
      THERMAL_PRESET_OPTIONS.find((opt) => opt.id === nextPreset)?.label ||
      nextPreset;
    announce(`Thermal preset set to ${label}.`);
  };

  const handleMarginChange = (nextMargin) => {
    if (nextMargin === marginMmRef.current) return;
    marginMmRef.current = nextMargin;
    setMarginMm(nextMargin);
    writePrintPreferences({
      fitMode: fitModeRef.current,
      thermalPreset: thermalPresetRef.current,
      marginMm: nextMargin
    });
    if (hasProcessedOutput && (activeCropRef.current || activeLabelIdRef.current)) {
      rerenderActiveCrop(
        rotationDegRef.current,
        fitModeRef.current,
        thermalPresetRef.current,
        nextMargin
      );
    }

    announce(`Quiet-zone margin set to ${nextMargin} millimeters.`);
  };

  const handlePresetSelect = (nextPresetId) => {
    const nextPreset = getPresetById(nextPresetId);
    if (!nextPreset || nextPreset.id === presetIdRef.current) return;

    const prevPreset = getPresetById(presetIdRef.current);
    const nextIsSheet = isSheetPreset(nextPreset);
    const prevIsSheet = isSheetPreset(prevPreset);

    presetIdRef.current = nextPreset.id;
    setPresetId(nextPreset.id);

    if (nextIsSheet) {
      lastSheetPresetRef.current = nextPreset.id;
    } else {
      lastThermalPresetRef.current = nextPreset.id;
    }

    const clampedSlot = Math.max(
      0,
      Math.min(selectedSlotRef.current, nextPreset.slots - 1)
    );
    selectedSlotRef.current = clampedSlot;
    setSelectedSlot(clampedSlot);

    let nextPlacement = sheetPlacementRef.current;
    if (nextIsSheet && !prevIsSheet) {
      nextPlacement =
        collectReadyLabels(queueRef.current).length > 1 ? 'auto' : 'single';
      sheetPlacementRef.current = nextPlacement;
      setSheetPlacement(nextPlacement);
    } else if (!nextIsSheet) {
      nextPlacement = 'single';
      sheetPlacementRef.current = 'single';
      setSheetPlacement('single');
    }

    if (activeCropRef.current || (hasProcessedOutput && activeLabelIdRef.current)) {
      rerenderActiveCrop(
        rotationDegRef.current,
        fitModeRef.current,
        thermalPresetRef.current,
        marginMmRef.current,
        nextPreset.id,
        clampedSlot,
        nextPlacement,
        showCutGuidesRef.current
      );
    }

    announce(`Output preset set to ${nextPreset.fullName}.`);
  };

  const handleModeChange = (nextGroup) => {
    if (nextGroup === activePreset.group) return;
    const targetId =
      nextGroup === PRESET_GROUPS.SHEET
        ? lastSheetPresetRef.current
        : lastThermalPresetRef.current;
    handlePresetSelect(targetId);
  };

  const handleSlotSelect = (slotIdx) => {
    const currentPreset = getPresetById(presetIdRef.current);
    if (!isSheetPreset(currentPreset)) return;
    const clamped = Math.max(0, Math.min(currentPreset.slots - 1, slotIdx));
    sheetPlacementRef.current = 'single';
    setSheetPlacement('single');
    selectedSlotRef.current = clamped;
    setSelectedSlot(clamped);
    if (activeCropRef.current || (hasProcessedOutput && activeLabelIdRef.current)) {
      rerenderActiveCrop(
        rotationDegRef.current,
        fitModeRef.current,
        thermalPresetRef.current,
        marginMmRef.current,
        currentPreset.id,
        clamped,
        'single',
        showCutGuidesRef.current
      );
    }
    announce(
      `Placed label in ${currentPreset.slotAriaLabels?.[clamped] || `Slot ${clamped + 1}`}.`
    );
  };

  const handleAutoPackSelect = () => {
    const currentPreset = getPresetById(presetIdRef.current);
    if (
      !isSheetPreset(currentPreset) ||
      collectReadyLabels(queueRef.current).length <= 1
    ) {
      return;
    }
    sheetPlacementRef.current = 'auto';
    setSheetPlacement('auto');
    if (activeCropRef.current || (hasProcessedOutput && activeLabelIdRef.current)) {
      rerenderActiveCrop(
        rotationDegRef.current,
        fitModeRef.current,
        thermalPresetRef.current,
        marginMmRef.current,
        currentPreset.id,
        selectedSlotRef.current,
        'auto',
        showCutGuidesRef.current
      );
    }
    announce(`Auto-packed detected labels onto ${currentPreset.label} sheet.`);
  };

  const handleToggleCutGuides = () => {
    const next = !showCutGuidesRef.current;
    showCutGuidesRef.current = next;
    setShowCutGuides(next);
    if (
      (activeCropRef.current || (hasProcessedOutput && activeLabelIdRef.current)) &&
      isSheetPreset(getPresetById(presetIdRef.current))
    ) {
      rerenderActiveCrop(
        rotationDegRef.current,
        fitModeRef.current,
        thermalPresetRef.current,
        marginMmRef.current,
        presetIdRef.current,
        selectedSlotRef.current,
        sheetPlacementRef.current,
        next
      );
    }
    announce(next ? 'Cut guides shown on sheet.' : 'Cut guides hidden.');
  };

  const handleSortModeChange = (nextMode) => {
    if (nextMode === sortMode) return;
    sortModeRef.current = nextMode;
    setSortMode(nextMode);
    const activeItem = queueRef.current.find(
      (q) => q.id === activeQueueIdRef.current
    );
    const sourceDetections = activeItem?.detections || allDetections;
    const reordered = sortDetections(sourceDetections, nextMode);
    const activeId = activeLabelIdRef.current;
    const nextIdx = activeId
      ? Math.max(
          0,
          reordered.findIndex((item) => item.id === activeId)
        )
      : 0;
    if (activeItem) {
      updateQueueItem(activeItem.id, {
        detections: reordered,
        activeCandidateIndex: nextIdx
      });
    }
    allDetectionsRef.current = reordered;
    detectionIndexRef.current = nextIdx;
    setAllDetections(reordered);
    setDetectionIndex(nextIdx);
    if (
      (activeCropRef.current || (hasProcessedOutput && activeLabelIdRef.current)) &&
      isSheetPreset(getPresetById(presetIdRef.current)) &&
      sheetPlacementRef.current === 'auto'
    ) {
      rerenderActiveCrop();
    }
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
      if (savedDocumentTitleRef.current !== null) {
        document.title = savedDocumentTitleRef.current;
        savedDocumentTitleRef.current = null;
      }
      setBatchPrintImages(null);
      batchPrintImageRefs.current = [];
      releaseAllPrintPins();
    };
    window.addEventListener('afterprint', handleAfterPrint);
    return () => {
      isMountedRef.current = false;
      window.removeEventListener('afterprint', handleAfterPrint);
      document.documentElement.removeAttribute(PRINT_ACTIVE_ATTR);
      if (savedDocumentTitleRef.current !== null) {
        document.title = savedDocumentTitleRef.current;
        savedDocumentTitleRef.current = null;
      }
      releaseAllPrintPins();
    };
  }, [releaseAllPrintPins]);

  const handlePrint = async () => {
    if (
      status !== 'success' ||
      !hasProcessedOutput ||
      isPreparingPrintRef.current
    ) {
      return;
    }

    const currentPreset = getPresetById(presetIdRef.current);
    const runId = activeRunIdRef.current;
    const renderVersion = processedRenderVersionRef.current;
    const isStale = () =>
      !isMountedRef.current ||
      activeRunIdRef.current !== runId ||
      processedRenderVersionRef.current !== renderVersion;

    isPreparingPrintRef.current = true;
    setPrintNotice(null);
    setBatchPrintImages(null);
    batchPrintImageRefs.current = [];
    let printUrl = null;

    try {
      const exported = await ensureActivePngExport({
        runId,
        version: renderVersion
      });
      if (!exported || isStale()) {
        if (!isStale()) {
          const msg =
            'Could not prepare the label for printing. Check Print Setup or download the 4×6 PNG instead.';
          setPrintNotice(msg);
          announce(msg);
        }
        return;
      }

      printUrl = exported.url;
      pinPrintUrl(printUrl);

      const printImg = printImageRef.current;
      if (!printImg) {
        releasePrintUrl(printUrl);
        const msg =
          'Could not prepare the label for printing. Check Print Setup or download the 4×6 PNG instead.';
        setPrintNotice(msg);
        announce(msg);
        return;
      }
      if (printImg.src !== printUrl) {
        printImg.src = printUrl;
      }

      const ready = await waitForImageReady(printImg);
      if (!ready || isStale()) {
        releasePrintUrl(printUrl);
        if (!isStale()) {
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

      syncDynamicPrintStyle(currentPreset);
      if (savedDocumentTitleRef.current === null) {
        savedDocumentTitleRef.current = document.title;
      }
      document.title = `Crop This Label — ${currentPreset.printTitle}`;
      document.documentElement.setAttribute(PRINT_ACTIVE_ATTR, 'true');
      isPreparingPrintRef.current = false;
      window.print();
      triggerExportToast('print', 1);
    } catch {
      document.documentElement.removeAttribute(PRINT_ACTIVE_ATTR);
      if (savedDocumentTitleRef.current !== null) {
        document.title = savedDocumentTitleRef.current;
        savedDocumentTitleRef.current = null;
      }
      if (printUrl) {
        releasePrintUrl(printUrl);
      }
      const msg =
        'Your browser blocked or cancelled the print dialog. Allow popups/printing for this site, open Print Setup, or download the 4×6 PNG.';
      setPrintNotice(msg);
      announce(msg);
    } finally {
      isPreparingPrintRef.current = false;
    }
  };

  const handlePrintAll = async () => {
    const readyEntries = collectReadyLabels(queueRef.current);
    if (
      readyEntries.length === 0 ||
      isBatchExporting ||
      isPreparingPrintRef.current
    ) {
      return;
    }

    const currentPreset = getPresetById(presetIdRef.current);
    const isSheet = isSheetPreset(currentPreset);
    const runId = activeRunIdRef.current;
    const isStale = () =>
      activeRunIdRef.current !== runId || !isMountedRef.current;

    isPreparingPrintRef.current = true;
    setPrintNotice(null);
    setIsBatchExporting(true);
    const pinnedUrls = [];

    try {
      const renderedEntries = [];
      const printedEntries = [];

      if (isSheet) {
        const sheetSourceDetections = flattenReadySheetDetections(readyEntries);
        const sheets = packDetectionsIntoSheets(
          sheetSourceDetections,
          currentPreset.slots
        );
        for (let sIdx = 0; sIdx < sheets.length; sIdx += 1) {
          if (isStale()) {
            pinnedUrls.forEach(releasePrintUrl);
            return;
          }
          const chunk = sheets[sIdx];
          const url = await renderSheetBlobUrl(
            chunk,
            currentPreset,
            showCutGuidesRef.current,
            isStale
          );
          if (url) {
            pinPrintUrl(url);
            pinnedUrls.push(url);
            renderedEntries.push({
              id: `sheet-${currentPreset.id}-${sIdx + 1}`,
              src: url,
              alt: `${currentPreset.printTitle} #${sIdx + 1}`
            });
            for (const cand of chunk) {
              if (cand?.id) {
                printedEntries.push({
                  labelId: cand.id,
                  queueItemId: cand.queueItemId
                });
              }
            }
          }
        }
      } else {
        const groupedPrintEntries = groupEntriesByPage(
          readyEntries,
          ({ queueItem, detection: cand }) =>
            `${queueItem.id}:${cand.pageIndex ?? 0}`
        );
        const orderedRendered = new Array(readyEntries.length);
        const orderedPrinted = new Array(readyEntries.length);

        for (const { item, originalIndex } of groupedPrintEntries) {
          if (isStale()) {
            pinnedUrls.forEach(releasePrintUrl);
            return;
          }
          const { queueItem, detection: cand } = item;
          const savedRot =
            queueItem.labelStateById?.[cand.id]?.rotationDeg ??
            defaultRotationDegRef.current;
          const url = await renderDetectionBlobUrl(
            cand,
            savedRot,
            isStale,
            queueItem.id
          );
          if (url) {
            pinPrintUrl(url);
            pinnedUrls.push(url);
            orderedRendered[originalIndex] = {
              id: cand.id || `${queueItem.id}-${cand.pageNum || 1}-${originalIndex}`,
              src: url,
              alt: `${currentPreset.printTitle} #${originalIndex + 1} (${queueItem.name}, Page ${cand.pageNum || 1})`,
              candId: cand.id,
              queueItemId: queueItem.id
            };
            if (cand?.id) {
              orderedPrinted[originalIndex] = {
                labelId: cand.id,
                queueItemId: queueItem.id
              };
            }
          }
        }

        for (const entry of orderedRendered) {
          if (entry) renderedEntries.push(entry);
        }
        for (const entry of orderedPrinted) {
          if (entry) printedEntries.push(entry);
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

      markLabelsState(printedEntries, { printed: true });
      announce(
        isSheet
          ? `Prepared ${renderedEntries.length} ${currentPreset.label} sheets for printing.`
          : `Prepared ${renderedEntries.length} labels for printing.`
      );

      syncDynamicPrintStyle(currentPreset);
      if (savedDocumentTitleRef.current === null) {
        savedDocumentTitleRef.current = document.title;
      }
      document.title = `Crop This Label — ${currentPreset.printTitle}`;
      document.documentElement.setAttribute(PRINT_ACTIVE_ATTR, 'true');
      isPreparingPrintRef.current = false;
      window.print();
      triggerExportToast('print', renderedEntries.length);
    } catch {
      document.documentElement.removeAttribute(PRINT_ACTIVE_ATTR);
      if (savedDocumentTitleRef.current !== null) {
        document.title = savedDocumentTitleRef.current;
        savedDocumentTitleRef.current = null;
      }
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

  const handleDownloadSingle = async () => {
    if (
      status !== 'success' ||
      !hasProcessedOutput ||
      isPdfExporting ||
      isBatchExporting
    ) {
      return;
    }
    const runId = activeRunIdRef.current;
    const renderVersion = processedRenderVersionRef.current;
    const exported = await ensureActivePngExport({
      runId,
      version: renderVersion
    });
    if (
      !exported ||
      !isMountedRef.current ||
      activeRunIdRef.current !== runId ||
      processedRenderVersionRef.current !== renderVersion
    ) {
      return;
    }
    const currentPreset = getPresetById(presetIdRef.current);
    const filename = buildPresetExportFilename(currentPreset, Date.now());
    const link = document.createElement('a');
    link.href = exported.url;
    link.download = filename;
    link.click();
    if (activeCand?.id) {
      updateLabelState(activeCand.id, { downloaded: true });
    }
    triggerExportToast('download', 1);
  };

  const handleDownloadAll = async () => {
    const readyEntries = collectReadyLabels(queueRef.current);
    if (readyEntries.length === 0 || isBatchExporting || isPdfExporting) {
      return;
    }
    const currentPreset = getPresetById(presetIdRef.current);
    const isSheet = isSheetPreset(currentPreset);
    const runId = activeRunIdRef.current;
    const isStale = () =>
      activeRunIdRef.current !== runId || !isMountedRef.current;
    setIsBatchExporting(true);
    try {
      const downloadedEntries = [];
      if (isSheet) {
        const sheetSourceDetections = flattenReadySheetDetections(readyEntries);
        const sheets = packDetectionsIntoSheets(
          sheetSourceDetections,
          currentPreset.slots
        );
        const exportTimestamp = Date.now();
        let downloadedSheetCount = 0;

        for (let sIdx = 0; sIdx < sheets.length; sIdx += 1) {
          if (isStale()) return;
          const chunk = sheets[sIdx];
          const url = await renderSheetBlobUrl(
            chunk,
            currentPreset,
            showCutGuidesRef.current,
            isStale
          );
          if (!url) continue;
          if (isStale()) {
            URL.revokeObjectURL(url);
            return;
          }
          try {
            const link = document.createElement('a');
            link.href = url;
            link.download = buildPresetExportFilename(
              currentPreset,
              exportTimestamp,
              sIdx
            );
            link.click();
          } finally {
            setTimeout(() => URL.revokeObjectURL(url), 1000);
          }
          downloadedSheetCount += 1;
          for (const cand of chunk) {
            if (cand?.id) {
              downloadedEntries.push({
                labelId: cand.id,
                queueItemId: cand.queueItemId
              });
            }
          }
          if (sIdx < sheets.length - 1) {
            await new Promise((resolve) => setTimeout(resolve, 150));
          }
        }

        if (downloadedSheetCount > 0 && !isStale()) {
          markLabelsState(downloadedEntries, { downloaded: true });
          const sheetWord = downloadedSheetCount === 1 ? 'sheet' : 'sheets';
          announce(
            `Downloaded ${downloadedSheetCount} ${currentPreset.label} ${sheetWord} as PNG.`
          );
          triggerExportToast('download', downloadedSheetCount);
        }
      } else {
        for (let i = 0; i < readyEntries.length; i++) {
          if (isStale()) return;
          const { queueItem, detection: cand, perFileIndex } = readyEntries[i];
          const savedRot =
            queueItem.labelStateById?.[cand.id]?.rotationDeg ??
            defaultRotationDegRef.current;
          const url = await renderDetectionBlobUrl(
            cand,
            savedRot,
            isStale,
            queueItem.id
          );
          if (!url || isStale()) continue;
          const link = document.createElement('a');
          link.href = url;
          link.download = buildLabelFilename(
            queueItem.name,
            cand.pageNum || 1,
            perFileIndex
          );
          link.click();
          if (cand.id) {
            downloadedEntries.push({
              labelId: cand.id,
              queueItemId: queueItem.id
            });
          }
          if (i < readyEntries.length - 1) {
            await new Promise((resolve) => setTimeout(resolve, 150));
          }
        }
        if (downloadedEntries.length > 0 && !isStale()) {
          markLabelsState(downloadedEntries, { downloaded: true });
          announce(`Downloaded ${downloadedEntries.length} label PNG files.`);
          triggerExportToast('download', downloadedEntries.length);
        }
      }
    } finally {
      if (isMountedRef.current) {
        setIsBatchExporting(false);
      }
    }
  };

  const handleDownloadSinglePdf = async () => {
    if (
      status !== 'success' ||
      !hasProcessedOutput ||
      !processedCanvasRef.current ||
      isPdfExporting ||
      isBatchExporting
    ) {
      return;
    }
    const runId = activeRunIdRef.current;
    const renderVersion = processedRenderVersionRef.current;
    const isStale = () =>
      activeRunIdRef.current !== runId ||
      processedRenderVersionRef.current !== renderVersion ||
      !isMountedRef.current;
    setIsPdfExporting(true);
    try {
      const currentPreset = getPresetById(presetIdRef.current);
      const exported = await ensureActivePngExport({
        runId,
        version: renderVersion
      });
      if (!exported || isStale()) return;
      const pdfBytes = await createPdfFromSources([exported.blob], {
        widthPt: currentPreset.widthPt,
        heightPt: currentPreset.heightPt
      });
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
    const readyEntries = collectReadyLabels(queueRef.current);
    const orderedDetections = sortDetections(allDetections, 'page');
    const useQueueBatch = readyEntries.length > orderedDetections.length;
    const targetEntries = useQueueBatch
      ? readyEntries
      : orderedDetections.map((detection) => ({
          queueItem:
            queueRef.current.find((q) => q.id === activeQueueIdRef.current) || {
              id: activeQueueIdRef.current,
              labelStateById: labelStateByIdRef.current
            },
          detection
        }));

    if (
      status !== 'success' ||
      targetEntries.length === 0 ||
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
      const currentPreset = getPresetById(presetIdRef.current);
      const isSheet = isSheetPreset(currentPreset);
      const exportedEntries = [];
      let sources;

      if (isSheet) {
        const sheetSourceDetections = targetEntries.map(({ queueItem, detection }) => ({
          ...detection,
          queueItemId: queueItem?.id || activeQueueIdRef.current
        }));
        const sheets = packDetectionsIntoSheets(
          sheetSourceDetections,
          currentPreset.slots
        );
        const showGuides = showCutGuidesRef.current;
        const activeMargin = marginMmRef.current;
        const activeThermal = thermalPresetRef.current;

        sources = sheets.map((chunk) => async () => {
          if (isStale()) return null;
          const tempCanvas = document.createElement('canvas');
          try {
            const drawn = await composeSheetDetectionsToCanvas(
              tempCanvas,
              currentPreset,
              chunk,
              showGuides,
              isStale,
              { marginMm: activeMargin, thermalPreset: activeThermal }
            );
            if (!drawn || isStale()) {
              clearCanvas(tempCanvas);
              return null;
            }
            for (const cand of chunk) {
              if (cand?.id) {
                exportedEntries.push({
                  labelId: cand.id,
                  queueItemId: cand.queueItemId
                });
              }
            }
            return { canvas: tempCanvas, clearAfterEmbed: true };
          } catch (err) {
            clearCanvas(tempCanvas);
            throw err;
          }
        });
      } else {
        sources = targetEntries.map(({ queueItem, detection: cand }) => async () => {
          if (isStale()) return null;
          const savedRot =
            queueItem?.labelStateById?.[cand.id]?.rotationDeg ??
            defaultRotationDegRef.current;
          const rendered = await renderDetectionToOffscreenCanvas(
            cand,
            savedRot,
            isStale,
            queueItem?.id || activeQueueIdRef.current
          );
          if (rendered && cand.id) {
            exportedEntries.push({
              labelId: cand.id,
              queueItemId: queueItem?.id || activeQueueIdRef.current
            });
          }
          return rendered;
        });
      }

      const pdfBytes = await createPdfFromSources(sources, {
        widthPt: currentPreset.widthPt,
        heightPt: currentPreset.heightPt,
        concurrency: isSheet ? 1 : 2,
        yieldBetweenPages: true
      });
      if (isStale()) return;
      const filename = buildBatchPdfFilename(
        sourceFileName,
        targetEntries.length
      );
      triggerPdfDownload(pdfBytes, filename);
      if (exportedEntries.length > 0) {
        markLabelsState(exportedEntries, { downloaded: true });
      }
      announce(
        `Downloaded ${targetEntries.length} labels in one 4 by 6 PDF file.`
      );
      triggerExportToast('download', targetEntries.length);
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
  const queueSummary = getQueueSummary(queue);
  const totalReadyLabels = queueSummary.totalReadyLabels;
  const isMultiLabelBatch = totalReadyLabels >= 2;
  const isMultiCandidateFile = allDetections.length > 1;
  const isExportBusy = isPdfExporting || isBatchExporting;
  const activeDownloadFilename = isMultiLabelBatch
    ? buildBatchPdfFilename(sourceFileName, totalReadyLabels)
    : activeCand
      ? buildLabelFilename(
          sourceFileName,
          activeCand.pageNum || 1,
          activeDetectionIndex + 1
        )
      : '';
  const activeSheetPosition = activeIsSheet
    ? findActiveQueueSheetPosition(flattenQueueReadyDetections(queue), {
        activeQueueId,
        activeLabelId: activeCand?.id || null,
        fallbackIndex: activeDetectionIndex,
        slotsPerSheet: activePreset.slots
      })
    : null;
  const totalPackedSheets = activeIsSheet
    ? activeSheetPosition.totalSheets
    : 1;
  const activeSheetPageNum = activeIsSheet
    ? activeSheetPosition.sheetPageNum
    : 1;
  const fitModeLabel = activeIsSheet
    ? sheetPlacement === 'auto' && isMultiLabelBatch
      ? `AUTO-PACK · SHEET ${activeSheetPageNum}/${totalPackedSheets}`
      : `SLOT ${activePreset.slotLabels?.[selectedSlot] || selectedSlot + 1}`
    : fitMode === FIT_MODES.FIT
      ? 'FIT LOCKED'
      : `FILL ${activePreset.shortLabel.toUpperCase()}`;
  const stageTitleText = activeIsSheet
    ? `STEP 2 · ${activePreset.label.toUpperCase()} SHEET`
    : `STEP 2 · YOUR ${activePreset.shortLabel.toUpperCase()} LABEL`;
  const thermalPresetLabel =
    THERMAL_PRESET_OPTIONS.find((opt) => opt.id === thermalPreset)?.label ||
    'Original';
  const marginLabel = marginMm > 0 ? ` · ${marginMm}MM` : '';
  const stageMetaText = isMultiCandidateFile
    ? `${activePreset.label.toUpperCase()} · LABEL ${activeDetectionIndex + 1} OF ${allDetections.length} · ${fitModeLabel}${marginLabel} · ${
        rotationDeg > 0 ? `ROTATED ${rotationDeg}°` : thermalPresetLabel.toUpperCase()
      }`
    : `${activePreset.label.toUpperCase()} · ${fitModeLabel}${marginLabel} · ${
        rotationDeg > 0 ? `ROTATED ${rotationDeg}°` : thermalPresetLabel.toUpperCase()
      }`;

  const loadModalPage = useCallback(
    async (pageIndex) => {
      const queueItemId = activeQueueIdRef.current;
      const bucket = queueResourcesRef.current.get(queueItemId);
      if (!queueItemId || !bucket) return null;

      const sessionId = modalSessionIdRef.current;
      const isStale = () =>
        activeQueueIdRef.current !== queueItemId ||
        !cropModalOpenRef.current ||
        modalSessionIdRef.current !== sessionId ||
        !isMountedRef.current;

      if (bucket.sourceType === 'pdf' && bucket.pdfDoc) {
        const cached = getModalPageCacheEntry(bucket.modalPageUrls, pageIndex);
        if (cached) {
          return cached;
        }

        const pdf = bucket.pdfDoc;
        const page = await pdf.getPage(pageIndex + 1);
        const previewCanvas = document.createElement('canvas');
        try {
          if (isStale()) return null;

          const baseViewport = page.getViewport({ scale: 1.0 });
          const stageMaxHeight =
            typeof window !== 'undefined' && Number.isFinite(window.innerHeight)
              ? Math.min(window.innerHeight * 0.62, MODAL_STAGE_MAX_HEIGHT)
              : MODAL_STAGE_MAX_HEIGHT;
          const desiredScale = computeModalPreviewScale(
            baseViewport.width,
            baseViewport.height,
            {
              stageMaxHeight,
              devicePixelRatio:
                typeof window !== 'undefined' ? window.devicePixelRatio : 1
            }
          );
          const renderScale = computeBoundedPdfScale(
            baseViewport.width,
            baseViewport.height,
            desiredScale
          );
          const viewport = page.getViewport({ scale: renderScale });
          const previewWidth = Math.max(
            1,
            Math.min(MAX_CANVAS_EDGE, Math.floor(viewport.width))
          );
          const previewHeight = Math.max(
            1,
            Math.min(MAX_CANVAS_EDGE, Math.floor(viewport.height))
          );

          previewCanvas.width = previewWidth;
          previewCanvas.height = previewHeight;
          const context = previewCanvas.getContext('2d');
          if (!context) {
            throw new Error('Could not acquire 2D canvas context.');
          }
          context.fillStyle = 'white';
          context.fillRect(0, 0, previewWidth, previewHeight);
          await page.render({ canvasContext: context, viewport }).promise;

          if (isStale()) return null;

          const src = await canvasToObjectUrl(previewCanvas, 'image/jpeg', 0.92);
          if (isStale()) {
            URL.revokeObjectURL(src);
            return null;
          }

          const entry = {
            src,
            width: previewWidth,
            height: previewHeight
          };
          setModalPageCacheEntry(bucket.modalPageUrls, pageIndex, entry);
          return entry;
        } finally {
          previewCanvas.width = 0;
          previewCanvas.height = 0;
          if (typeof page.cleanup === 'function') {
            page.cleanup();
          }
        }
      }

      if (bucket.sourceImage) {
        const img = bucket.sourceImage;
        const src = bucket.pageThumbnails[0] || img.src;
        return {
          src,
          width: img.naturalWidth || img.width,
          height: img.naturalHeight || img.height
        };
      }

      return null;
    },
    []
  );

  const openManualCropModal = useCallback((triggerEl = null) => {
    cropModalTriggerRef.current = triggerEl || document.activeElement;
    modalSessionIdRef.current += 1;
    cropModalOpenRef.current = true;
    setCropModalOpen(true);
  }, []);

  const closeManualCropModal = useCallback(() => {
    cropModalOpenRef.current = false;
    modalSessionIdRef.current += 1;
    setCropModalOpen(false);
    revokeModalPageUrls(activeQueueIdRef.current);
    const trigger = cropModalTriggerRef.current;
    cropModalTriggerRef.current = null;
    requestAnimationFrame(() => {
      if (trigger && typeof trigger.focus === 'function' && trigger.isConnected) {
        trigger.focus();
      }
    });
  }, [revokeModalPageUrls]);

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
      const queueItemId = activeQueueIdRef.current;
      const bucket = queueResourcesRef.current.get(queueItemId);
      const activeItem = queueRef.current.find((q) => q.id === queueItemId);
      const wasError = statusRef.current === 'error';
      const currentSourceType =
        bucket?.sourceType || (bucket?.pdfDoc ? 'pdf' : 'image');

      cropModalOpenRef.current = false;
      modalSessionIdRef.current += 1;
      setCropModalOpen(false);
      revokeModalPageUrls(queueItemId);

      const safePdfPageSrc = bucket?.pageThumbnails?.[pageIndex] || null;

      if (wasError || allDetections.length === 0) {
        const manualDetection = {
          id: `manual-p${pageNum || 1}-${++detectionIdCounterRef.current}`,
          queueItemId,
          sourceFileName: activeItem?.name || sourceFileName,
          boundingBox,
          confidence: 1,
          pageSrc: currentSourceType === 'pdf' ? safePdfPageSrc : pageSrc,
          pageIndex,
          pageNum,
          pageTotal: pageTotal || activeItem?.sourcePageCount || 1,
          pageWidth,
          pageHeight,
          sourceType: currentSourceType,
          isManual: true,
          label: 'Manual Crop'
        };
        if (queueItemId) {
          updateQueueItem(queueItemId, {
            status: QUEUE_STATUS.READY,
            error: null,
            detections: [manualDetection],
            activeCandidateIndex: 0
          });
        }
        resultsAccumulator.current = [manualDetection];
        allDetectionsRef.current = [manualDetection];
        setAllDetections([manualDetection]);
        applyCrop(manualDetection, 0, null, queueItemId);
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
        const resolvedSourceType = existing.sourceType || currentSourceType;
        const updated = {
          ...existing,
          boundingBox,
          pageSrc: resolvedSourceType === 'pdf' ? safePdfPageSrc : pageSrc,
          pageIndex,
          pageNum,
          pageTotal:
            pageTotal || existing.pageTotal || activeItem?.sourcePageCount || 1,
          pageWidth,
          pageHeight,
          sourceType: resolvedSourceType,
          isManual: true
        };
        const nextDetections = allDetections.map((item, i) =>
          i === idx ? updated : item
        );
        if (queueItemId) {
          updateQueueItem(queueItemId, {
            status: QUEUE_STATUS.READY,
            error: null,
            detections: nextDetections,
            activeCandidateIndex: idx
          });
        }
        resultsAccumulator.current = nextDetections;
        allDetectionsRef.current = nextDetections;
        activeSheetSignatureRef.current = null;
        setAllDetections(nextDetections);
        invalidateCachedCrop(queueItemId, existing.id);
        applyCrop(updated, idx, null, queueItemId);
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
    [
      allDetections,
      detectionIndex,
      sourceFileName,
      updateQueueItem,
      invalidateCachedCrop,
      applyCrop,
      announce,
      successHeadingRef,
      revokeModalPageUrls
    ]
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
      : status === 'ready' && modelStatus === 'warming'
        ? 'Warming up detector...'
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
              multiple
              accept=".pdf,image/png,image/jpeg,image/webp"
              onChange={handleFileUpload}
              disabled={isUploadBlockedStatus(status)}
              style={{ display: 'none' }}
            />

            <IntakeNotice
              notice={intakeNotice}
              onDismiss={() => setIntakeNotice(null)}
            />

            <IntakeQueueStrip
              queue={queue}
              activeQueueId={activeQueueId}
              totalReadyLabels={totalReadyLabels}
              onSelectItem={handleSelectQueueItem}
              onRemoveItem={handleRemoveQueueItem}
              onClearQueue={reset}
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
                      {activePreset.id === '4x6'
                        ? 'Cropped, auto-oriented, and sized for a 4×6 thermal printer.'
                        : `Cropped, auto-oriented, and formatted for ${activePreset.fullName}.`}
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
                    {isMultiCandidateFile && (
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

        {/* STEP 2: CALIBRATED THERMAL & MULTI-UP SHEET OUTPUT STAGE */}
        <WorkbenchSection
          className="zone-stage"
          titleId="zoneStageTitle"
          title={stageTitleText}
          meta={stageMetaText}
        >

          <canvas ref={processedCanvasRef} style={{ display: 'none' }} />

          {/* TWO-TIER PRESET & SHEET IMPOSITION BAR */}
          <div className="stage-preset-bar">
            <div className="preset-tier-row">
              <div
                className="preset-mode-toggle"
                role="group"
                aria-label="Output format mode"
              >
                <button
                  type="button"
                  className="preset-mode-btn"
                  aria-pressed={activePreset.group === PRESET_GROUPS.THERMAL}
                  onClick={() => handleModeChange(PRESET_GROUPS.THERMAL)}
                >
                  Thermal Roll
                </button>
                <button
                  type="button"
                  className="preset-mode-btn"
                  aria-pressed={activePreset.group === PRESET_GROUPS.SHEET}
                  onClick={() => handleModeChange(PRESET_GROUPS.SHEET)}
                >
                  Desktop Sheet
                </button>
              </div>

              {activeIsSheet ? (
                <button
                  type="button"
                  className="preset-chip-btn cut-guides-btn"
                  aria-pressed={showCutGuides}
                  onClick={handleToggleCutGuides}
                >
                  <Scissors size={13} aria-hidden="true" />
                  <span>Cut Guides</span>
                </button>
              ) : (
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
                    disabled={!hasProcessedOutput}
                  >
                    Fit Ratio
                  </button>
                  <button
                    type="button"
                    className="fit-mode-btn"
                    aria-pressed={fitMode === FIT_MODES.FILL}
                    onClick={() => handleFitModeChange(FIT_MODES.FILL)}
                    disabled={!hasProcessedOutput}
                  >
                    {activePreset.id === '4x6'
                      ? 'Fill 4×6'
                      : `Fill ${activePreset.shortLabel}`}
                  </button>
                </div>
              )}
            </div>

            <div
              className="preset-tier-row preset-size-list"
              role="group"
              aria-label={
                activeIsSheet
                  ? 'Desktop sheet layout presets'
                  : 'Thermal label size presets'
              }
            >
              {(activeIsSheet ? sheetPresets : thermalPresets).map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  className="preset-chip-btn"
                  aria-pressed={activePreset.id === preset.id}
                  onClick={() => handlePresetSelect(preset.id)}
                >
                  {preset.label}
                </button>
              ))}
            </div>

            {activeIsSheet && (
              <div
                className="preset-tier-row preset-slot-bar"
                role="group"
                aria-label="Sheet slot placement"
              >
                <span className="preset-slot-label">Placement:</span>
                {isMultiLabelBatch && (
                  <button
                    type="button"
                    className="preset-slot-btn"
                    aria-pressed={sheetPlacement === 'auto'}
                    onClick={handleAutoPackSelect}
                  >
                    Auto-pack ({Math.min(totalReadyLabels, activePreset.slots)}/
                    {activePreset.slots})
                  </button>
                )}
                {(activePreset.slotLabels || []).map((slotLabel, idx) => (
                  <button
                    key={slotLabel}
                    type="button"
                    className="preset-slot-btn"
                    aria-label={activePreset.slotAriaLabels?.[idx] || slotLabel}
                    aria-pressed={
                      sheetPlacement === 'single' && selectedSlot === idx
                    }
                    onClick={() => handleSlotSelect(idx)}
                  >
                    {slotLabel}
                  </button>
                ))}
              </div>
            )}
          </div>

          <div
            className="stage-workspace"
            data-preset={activePreset.id}
            data-preset-group={activePreset.group}
          >
            <div className="stage-dimension-bar">
              <span>{activePreset.widthDimensionText}</span>
              <span>{activePreset.heightDimensionText}</span>
            </div>

            <div className="stage-sheet-rig">
              <div
                ref={stageFrameRef}
                className="label-sheet-frame"
                data-preset={activePreset.id}
                data-preset-group={activePreset.group}
              >
                {hasProcessedOutput ? (
                  <canvas
                    ref={previewCanvasRef}
                    role="img"
                    aria-label={`Cropped ${activePreset.printTitle}`}
                    className="cropped-label-img"
                  />
                ) : (
                  <div className="empty-stage-blueprint">
                    <BrandLogo size={52} />
                    <h3>Finding your label...</h3>
                    <p>
                      Your formatted {activePreset.fullName} output will appear
                      here automatically.
                    </p>
                    <span className="zone-meta">
                      {activePreset.fullName.toUpperCase()} · 300 DPI
                    </span>
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* THERMAL TUNING, ORIENTATION & PRIMARY COMPLETION BAR */}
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
                  disabled={status !== 'success' || !hasProcessedOutput}
                  onClick={handleDownloadSingle}
                >
                  <Download size={14} aria-hidden="true" />
                  <span>Download 4×6 PNG</span>
                </button>
              </div>
            </div>
          )}

          <div className="stage-controls-bar">
            <div className="stage-tuning-row">
              <div className="tuning-control-group">
                <span className="tuning-control-label">Thermal</span>
                <div
                  className="fit-mode-toggle"
                  role="group"
                  aria-label="Thermal print preset"
                >
                  {THERMAL_PRESET_OPTIONS.map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      className="fit-mode-btn"
                      aria-pressed={thermalPreset === opt.id}
                      onClick={() => handleThermalPresetChange(opt.id)}
                      disabled={!hasProcessedOutput}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="tuning-control-group">
                <span className="tuning-control-label">Margin</span>
                <div
                  className="fit-mode-toggle"
                  role="group"
                  aria-label="Quiet-zone margin padding"
                >
                  {MARGIN_OPTIONS_MM.map((mm) => (
                    <button
                      key={mm}
                      type="button"
                      className="fit-mode-btn"
                      aria-pressed={marginMm === mm}
                      onClick={() => handleMarginChange(mm)}
                      disabled={!hasProcessedOutput}
                    >
                      {mm} mm
                    </button>
                  ))}
                </div>
              </div>

              {!activeIsSheet && (
                <div className="tuning-control-group">
                  <span className="tuning-control-label">Scale</span>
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
                      disabled={!hasProcessedOutput}
                    >
                      Fit Ratio
                    </button>
                    <button
                      type="button"
                      className="fit-mode-btn"
                      aria-pressed={fitMode === FIT_MODES.FILL}
                      onClick={() => handleFitModeChange(FIT_MODES.FILL)}
                      disabled={!hasProcessedOutput}
                    >
                      Fill 4×6
                    </button>
                  </div>
                </div>
              )}
            </div>

            <div className="stage-actions-row">
              <div
                className="transform-group"
                role="group"
                aria-label="Label Orientation Controls"
              >
                <button
                  type="button"
                  className="kraft-btn"
                  onClick={() => handleRotate(90)}
                  disabled={!hasProcessedOutput}
                >
                  <RotateCw size={14} />
                  <span>Rotate 90°</span>
                </button>
                <button
                  type="button"
                  className="kraft-btn"
                  onClick={() => handleRotate(180)}
                  disabled={!hasProcessedOutput}
                >
                  <FlipVertical size={14} />
                  <span>Flip 180°</span>
                </button>
                <button
                  type="button"
                  className="kraft-btn"
                  onClick={handleResetRotation}
                  disabled={!hasProcessedOutput}
                >
                  <RotateCcw size={14} />
                  <span>Reset</span>
                </button>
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
                          !hasProcessedOutput ||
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
                          !hasProcessedOutput ||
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
                          !hasProcessedOutput ||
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
                        disabled={
                          status !== 'success' ||
                          !hasProcessedOutput ||
                          isExportBusy
                        }
                        onClick={handleDownloadAll}
                      >
                        <Download size={15} />
                        <span>Download All PNGs</span>
                      </button>
                      <button
                        type="button"
                        className="kraft-btn"
                        onClick={handlePrintAll}
                        disabled={
                          status !== 'success' ||
                          !hasProcessedOutput ||
                          isExportBusy
                        }
                      >
                        <Printer size={15} />
                        <span>
                          {isBatchExporting
                            ? 'Preparing…'
                            : activeIsSheet
                              ? `Print All (${totalPackedSheets} ${
                                  totalPackedSheets === 1 ? 'Sheet' : 'Sheets'
                                })`
                              : `Print All (${totalReadyLabels})`}
                        </span>
                      </button>
                      <button
                        type="button"
                        className="kraft-btn"
                        onClick={handlePrint}
                        disabled={
                          status !== 'success' ||
                          !hasProcessedOutput ||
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
                          !hasProcessedOutput ||
                          isExportBusy
                        }
                      >
                        <Printer size={15} />
                        <span>
                          {activeIsSheet
                            ? `Print ${activePreset.shortLabel}`
                            : `Print ${activePreset.shortLabel} Label`}
                        </span>
                      </button>
                      <button
                        type="button"
                        className="kraft-btn"
                        disabled={
                          status !== 'success' ||
                          !hasProcessedOutput ||
                          isExportBusy
                        }
                        onClick={handleDownloadSingle}
                      >
                        <Download size={15} />
                        <span>Download {activePreset.shortLabel} PNG</span>
                      </button>
                      <button
                        type="button"
                        className="kraft-btn-primary"
                        disabled={
                          status !== 'success' ||
                          !hasProcessedOutput ||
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
          <Suspense fallback={null}>
            <ManualCropModal
              activePreset={activePreset}
              pageTotal={Math.max(1, sourcePageCount)}
              initialPageIndex={
                status === 'success' && activeCand ? activeCand.pageIndex ?? 0 : 0
              }
              initialDetection={status === 'success' ? activeCand : null}
              loadPage={loadModalPage}
              onCancel={closeManualCropModal}
              onApply={handleApplyManualCrop}
            />
          </Suspense>
        )}

        {printerGuideOpen && (
          <Suspense fallback={null}>
            <PrinterGuideDrawer onClose={closePrinterGuide} />
          </Suspense>
        )}
      </div>

      {status === 'success' && (batchPrintImages?.length > 0 || hasProcessedOutput) && (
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
              alt={`Cropped ${activePreset.printTitle}`}
              className="print-sheet-img"
            />
          )}
        </div>
      )}
    </>
  );
}

export default App;
