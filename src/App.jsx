import { useState, useEffect, useRef, useCallback } from 'react';
import {
  Upload,
  RotateCw,
  RotateCcw,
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
import { WorkbenchSection } from './components/WorkbenchSection';
import { useWorkbenchAccessibility } from './hooks/useWorkbenchAccessibility';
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
  getBatchProgressSummary
} from './utils/batchWorkflow';
import { buildPrintDocumentHtml } from './utils/printDocument';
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
  const [status, setStatus] = useState('ready');
  const [theme, setTheme] = useState(
    () => document.documentElement.getAttribute('data-theme') || 'light'
  );
  const [isDragging, setIsDragging] = useState(false);
  const [sourceFileName, setSourceFileName] = useState('Waiting for file');
  const [originalImage, setOriginalImage] = useState(null);
  const [processedImage, setProcessedImage] = useState(null);
  const [allDetections, setAllDetections] = useState([]);
  const [detectionIndex, setDetectionIndex] = useState(0);
  const [rotationDeg, setRotationDeg] = useState(0);
  const [sortMode, setSortMode] = useState('page');
  const [labelStateById, setLabelStateById] = useState({});
  const [pdfTotalPages, setPdfTotalPages] = useState(0);
  const [scannedPageCount, setScannedPageCount] = useState(0);
  const [isScanningMore, setIsScanningMore] = useState(false);
  const [isBatchExporting, setIsBatchExporting] = useState(false);
  const [fitMode, setFitMode] = useState(FIT_MODES.FIT);
  const [scanningProgress, setScanningProgress] = useState({ current: 0, total: 0 });
  const [errorMessage, setErrorMessage] = useState(null);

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
  const hasAnnouncedEngineReadyRef = useRef(false);
  const workerRef = useRef(null);
  const workerReadyPromiseRef = useRef(null);
  const workerInitFailedRef = useRef(false);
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
  const pdfDocRef = useRef(null);
  const fullPageCanvasCacheRef = useRef(new Map());
  const pageThumbnailsRef = useRef([]);
  const thumbnailPromisesRef = useRef(new Map());
  const objectUrlsRef = useRef([]);
  const sourceImageRef = useRef(null);
  const activeCropRef = useRef(null);
  const rotationDegRef = useRef(0);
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

    for (const url of objectUrlsRef.current) {
      URL.revokeObjectURL(url);
    }
    objectUrlsRef.current = [];

    sourceImageRef.current = null;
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

    const settleResolve = () => {
      if (!initSettled) {
        initSettled = true;
        if (rejectWorkerInitRef.current === settleReject) {
          rejectWorkerInitRef.current = null;
        }
        resolveInit();
      }
    };

    const settleReject = (err) => {
      if (!initSettled) {
        initSettled = true;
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
    // Prevent unhandled rejection if background warmup fails before an upload
    initPromise.catch(() => {});

    rejectWorkerInitRef.current = settleReject;
    workerReadyPromiseRef.current = initPromise;

    worker.onmessage = (e) => {
      const { type, requestId, payload, message, simdFailed } = e.data || {};
      if (type === 'init-success') {
        settleResolve();
        if (!hasAnnouncedEngineReadyRef.current) {
          hasAnnouncedEngineReadyRef.current = true;
          if (statusRef.current === 'ready') {
            announce(
              'Label cropper ready. Drop or select a shipping label file.'
            );
          }
        }
        return;
      }
      if (type === 'init-error') {
        if (simdFailed && !disableSimdRef.current) {
          disableSimdRef.current = true;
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
        pagesFinished.current += 1;
        setScanningProgress({
          current: pagesFinished.current,
          total: totalPagesRef.current
        });
        if (
          pending.sourceType === 'pdf' &&
          totalPagesRef.current > 1 &&
          pagesFinished.current < totalPagesRef.current
        ) {
          announce(
            `Scanning page ${pagesFinished.current + 1} of ${totalPagesRef.current}.`
          );
        }
        pending.reject(new Error(message || 'Detection Error'));

        if (
          pending.sourceType === 'pdf' &&
          pagesFinished.current >= totalPagesRef.current &&
          totalPagesRef.current > 0
        ) {
          finalizeDetectionsRef.current?.(isAppendingChunkRef.current);
        }
      }
    };

    worker.onerror = () => {
      settleReject(
        createInitError('Label detection worker encountered an error.')
      );
      for (const pending of pendingWorkerRequestsRef.current.values()) {
        pending.reject(new Error('Label detection worker encountered an error.'));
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
          rotationDeg: 0,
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
          rotationDeg: 0,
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
          : labelStateByIdRef.current[detection.id]?.rotationDeg || 0;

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

      const existingThumb = pageThumbnailsRef.current[pageIndex];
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
            'The source page image could not be decoded. Please try uploading the file again.'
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
      if (sorted.length === 0) {
        announce('');
        setErrorMessage(
          pdfTotalPagesRef.current > scannedPageCountRef.current
            ? {
                title: 'No shipping labels found in scanned pages',
                detail: `Scanned ${scannedPageCountRef.current} of ${pdfTotalPagesRef.current} pages without finding a shipping label. Scan the next pages to continue.`
              }
            : DEFAULT_ERROR_MESSAGE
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

  useEffect(() => {
    document.title = 'Crop This Label — 4×6 Thermal Label Cropper';
    spawnWorker();

    return () => {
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
  }, [spawnWorker, rejectPendingWorkerRequests, releaseDocumentResources]);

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
    rotationDegRef.current = 0;
    setRotationDeg(0);
    setSortMode('page');
    sortModeRef.current = 'page';
    setLabelStateById({});
    labelStateByIdRef.current = {};
    setPdfTotalPages(0);
    setScannedPageCount(0);
    setIsScanningMore(false);
    setIsBatchExporting(false);
    fitModeRef.current = FIT_MODES.FIT;
    setFitMode(FIT_MODES.FIT);
    setScanningProgress({ current: 0, total: 0 });
    setErrorMessage(null);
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
    clearWorkingState();
    setSourceFileName('Waiting for file');
    markUserReset();
    setStatus('ready');
    announce('Workbench cleared. Ready for a new shipping label file.');
  }, [clearWorkingState, markUserReset, announce]);

  const handleCancelProcessing = useCallback(() => {
    activeRunIdRef.current += 1;
    rejectPendingWorkerRequests();
    spawnWorker();
    clearWorkingState();
    setSourceFileName('Waiting for file');
    markUserReset();
    setStatus('ready');
    announce('Scanning cancelled. Ready for a new shipping label file.');
  }, [
    rejectPendingWorkerRequests,
    spawnWorker,
    clearWorkingState,
    markUserReset,
    announce
  ]);

  const sendImageDataToWorker = useCallback(
    async (imageData, sourceWidth, sourceHeight, pageIndex, runId, sourceType) => {
      if (activeRunIdRef.current !== runId) {
        throw createAbortError();
      }

      if (!workerRef.current || workerInitFailedRef.current) {
        spawnWorker();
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
        throw createAbortError();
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
    [spawnWorker]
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
      const pagePromises = [];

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
          if (err?.isInitError) {
            throw err;
          }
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
      if (!uploadedFile || status === 'loading' || status === 'processing') return;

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
        setErrorMessage({
          title: 'Could not process file',
          detail:
            err?.message ||
            'Please check that you uploaded a valid shipping label PDF or screenshot and try again.'
        });
        setStatus('error');
      }
    },
    [status, clearWorkingState, processPdf, dispatchImageToWorker, announce]
  );
  useEffect(() => {
    const handlePaste = (e) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      for (const item of items) {
        if (item.type.startsWith('image/') || item.type === 'application/pdf') {
          const blob = item.getAsFile();
          if (blob) {
            e.preventDefault();
            processFile(blob);
            break;
          }
        }
      }
    };
    window.addEventListener('paste', handlePaste);
    return () => window.removeEventListener('paste', handlePaste);
  }, [processFile]);

  const handleFileUpload = (e) => {
    const file = e.target.files?.[0];
    if (file) processFile(file);
  };

  const handleDragOver = (e) => {
    e.preventDefault();
    if (status !== 'loading' && status !== 'processing') {
      setIsDragging(true);
    }
  };

  const handleDragLeave = (e) => {
    e.preventDefault();
    setIsDragging(false);
  };

  const handleDrop = (e) => {
    e.preventDefault();
    setIsDragging(false);
    const file = e.dataTransfer?.files?.[0];
    if (file) processFile(file);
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

  const pinBlobUrlForPrint = useCallback((url) => {
    if (!url || !url.startsWith('blob:')) return () => {};
    const nextCount = (pendingPrintUrlsRef.current.get(url) || 0) + 1;
    pendingPrintUrlsRef.current.set(url, nextCount);
    let released = false;
    return () => {
      if (released) return;
      released = true;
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
    };
  }, []);

  const readPrintTheme = () => {
    const styles = getComputedStyle(document.documentElement);
    const readToken = (name) =>
      styles.getPropertyValue(['', '', name].join('-')).trim();
    return {
      lang: document.documentElement.lang || 'en',
      bg: readToken('background') || 'white',
      ink: readToken('neutral-12') || 'black',
      shadow: readToken('shadow-ui') || 'none'
    };
  };
  const handlePrint = () => {
    if (!processedImage) return;
    const printUrl = processedImage;
    const pw = window.open('', '_blank');
    if (!pw) {
      alert('Allow popups to print.');
      return;
    }

    const releasePrintPin = pinBlobUrlForPrint(printUrl);
    const { lang, bg, ink, shadow } = readPrintTheme();
    const doc = pw.document;
    doc.open();
    doc.write(buildPrintDocumentHtml({ lang, bg, ink, shadow }));
    doc.close();

    const img = doc.createElement('img');
    img.alt = '4x6 Thermal Label';
    img.addEventListener(
      'load',
      () => {
        pw.setTimeout(() => {
          pw.print();
          releasePrintPin();
          pw.close();
        }, 400);
      },
      { once: true }
    );
    img.addEventListener('error', releasePrintPin, { once: true });
    pw.addEventListener('pagehide', releasePrintPin, { once: true });
    pw.addEventListener('beforeunload', releasePrintPin, { once: true });
    img.src = printUrl;
    doc.body.appendChild(img);

    if (activeLabelIdRef.current) {
      updateLabelState(activeLabelIdRef.current, { printed: true });
    }
  };

  const handlePrintAll = async () => {
    if (allDetections.length === 0 || isBatchExporting) return;
    const pw = window.open('', '_blank');
    if (!pw) {
      alert('Allow popups to print.');
      return;
    }

    const runId = activeRunIdRef.current;
    const isStale = () => activeRunIdRef.current !== runId;
    const { lang, bg, ink, shadow } = readPrintTheme();
    const doc = pw.document;
    doc.open();
    doc.write(
      buildPrintDocumentHtml({
        lang,
        title: `Crop This Label · Print All (${allDetections.length} Labels)`,
        bg,
        ink,
        shadow
      })
    );
    doc.close();

    const loadingNote = doc.createElement('p');
    loadingNote.textContent = `Preparing ${allDetections.length} thermal labels for printing...`;
    loadingNote.style.fontFamily = 'monospace';
    doc.body.appendChild(loadingNote);

    setIsBatchExporting(true);
    const releasePins = [];
    const releaseAllPins = () => {
      while (releasePins.length > 0) {
        const fn = releasePins.pop();
        fn();
      }
    };
    pw.addEventListener('pagehide', releaseAllPins, { once: true });
    pw.addEventListener('beforeunload', releaseAllPins, { once: true });

    try {
      const renderedEntries = [];
      for (let i = 0; i < allDetections.length; i++) {
        if (isStale() || pw.closed) {
          releaseAllPins();
          return;
        }
        const cand = allDetections[i];
        const savedRot = labelStateByIdRef.current[cand.id]?.rotationDeg || 0;
        const url = await renderDetectionBlobUrl(cand, savedRot, isStale);
        if (url) {
          releasePins.push(pinBlobUrlForPrint(url));
          renderedEntries.push({ cand, idx: i, url });
        }
      }

      if (isStale() || pw.closed || renderedEntries.length === 0) {
        releaseAllPins();
        if (!pw.closed) pw.close();
        return;
      }

      loadingNote.remove();

      const loadPromises = renderedEntries.map(({ cand, idx, url }) => {
        const pageDiv = doc.createElement('div');
        pageDiv.className = 'print-page';
        const img = doc.createElement('img');
        img.alt = `4x6 Thermal Label #${idx + 1} (Page ${cand.pageNum || 1})`;
        const loadPromise = new Promise((resolve) => {
          img.addEventListener('load', resolve, { once: true });
          img.addEventListener('error', resolve, { once: true });
        });
        img.src = url;
        pageDiv.appendChild(img);
        doc.body.appendChild(pageDiv);
        return loadPromise;
      });

      await Promise.all(loadPromises);
      if (isStale() || pw.closed) {
        releaseAllPins();
        return;
      }

      markLabelsState(
        renderedEntries.map(({ cand }) => cand.id),
        { printed: true }
      );
      announce(`Prepared ${renderedEntries.length} labels for printing.`);

      pw.setTimeout(() => {
        pw.print();
        releaseAllPins();
        pw.close();
      }, 400);
    } finally {
      setIsBatchExporting(false);
    }
  };

  const handleDownloadSingle = () => {
    if (status !== 'success' || !processedImage) return;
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
  };

  const handleDownloadAll = async () => {
    if (status !== 'success' || allDetections.length === 0 || isBatchExporting) {
      return;
    }
    const runId = activeRunIdRef.current;
    const isStale = () => activeRunIdRef.current !== runId;
    setIsBatchExporting(true);
    try {
      const downloadedIds = [];
      for (let i = 0; i < allDetections.length; i++) {
        if (isStale()) return;
        const cand = allDetections[i];
        const savedRot = labelStateByIdRef.current[cand.id]?.rotationDeg || 0;
        const url = await renderDetectionBlobUrl(cand, savedRot, isStale);
        if (!url || isStale()) continue;
        const link = document.createElement('a');
        link.href = url;
        link.download = buildLabelFilename(
          sourceFileName,
          cand.pageNum || 1,
          i + 1
        );
        link.click();
        downloadedIds.push(cand.id);
        if (i < allDetections.length - 1) {
          await new Promise((resolve) => setTimeout(resolve, 150));
        }
      }
      if (downloadedIds.length > 0 && !isStale()) {
        markLabelsState(downloadedIds, { downloaded: true });
        announce(`Downloaded ${downloadedIds.length} label PNG files.`);
      }
    } finally {
      setIsBatchExporting(false);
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
  const activeDownloadFilename = activeCand
    ? buildLabelFilename(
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
  return (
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
          meta={sourceFileName}
        >
          <div className="intake-body">
            <input
              ref={fileInputRef}
              type="file"
              accept=".pdf,image/png,image/jpeg,image/webp"
              onChange={handleFileUpload}
              disabled={status === 'loading' || status === 'processing'}
              style={{ display: 'none' }}
            />

            {(status === 'loading' || status === 'ready') && (
              <>
                <FileDropzone
                  status={status}
                  isDragging={isDragging}
                  triggerRef={dropzoneRef}
                  onBrowse={() => fileInputRef.current?.click()}
                  onDragOver={handleDragOver}
                  onDragLeave={handleDragLeave}
                  onDrop={handleDrop}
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
                  <div className="sheet-thumb">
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
                  </div>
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
                      const candRot = candState?.rotationDeg || 0;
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
                                  isBestMatch
                                    ? 'cand-score-pill'
                                    : 'cand-score-pill cand-score-pill-neutral'
                                }
                              >
                                {isBestMatch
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
                      onClick={handlePrintAll}
                      disabled={
                        status !== 'success' ||
                        !processedImage ||
                        isBatchExporting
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
                      disabled={status !== 'success' || !processedImage}
                    >
                      <Printer size={15} />
                      <span>Print 4×6 Label</span>
                    </button>
                    <button
                      type="button"
                      className="kraft-btn"
                      disabled={status !== 'success' || !processedImage}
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
                        !processedImage ||
                        isBatchExporting
                      }
                      onClick={handleDownloadAll}
                    >
                      <Download size={15} />
                      <span>Download All</span>
                    </button>
                  </>
                ) : (
                  <>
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
                      onClick={handleDownloadSingle}
                    >
                      <Download size={16} />
                      <span>Download 4×6 PNG</span>
                    </button>
                  </>
                )}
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
    </div>
  );
}

export default App;
