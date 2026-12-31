import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  Upload,
  RotateCw,
  RotateCcw,
  FlipVertical,
  Printer,
  Download,
  Coffee,
  Sun,
  Moon,
  X
} from 'lucide-react';
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';
import pdfWorkerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';
import modelUrl from './assets/label-model.onnx';
import { BrandLogo } from './components/BrandLogo';
import './App.css';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

const CONFIG = {
  TARGET_WIDTH: 1200,
  TARGET_HEIGHT: 1800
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

function computeBoundedDimensions(width, height) {
  if (!width || !height) {
    return { width: 0, height: 0, scale: 0 };
  }
  const edgeScale = Math.min(1, MAX_CANVAS_EDGE / width, MAX_CANVAS_EDGE / height);
  const pixelScale = Math.min(1, Math.sqrt(MAX_CANVAS_PIXELS / (width * height)));
  const scale = Math.min(edgeScale, pixelScale);
  return {
    width: Math.max(1, Math.floor(width * scale)),
    height: Math.max(1, Math.floor(height * scale)),
    scale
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
  const [scanningProgress, setScanningProgress] = useState({ current: 0, total: 0 });
  const [errorMessage, setErrorMessage] = useState(null);

  const workerRef = useRef(null);
  const workerReadyPromiseRef = useRef(null);
  const workerInitFailedRef = useRef(false);
  const disableSimdRef = useRef(false);
  const modelAbortControllerRef = useRef(null);
  const rejectWorkerInitRef = useRef(null);
  const pendingWorkerRequestRef = useRef(null);
  const requestIdCounterRef = useRef(0);
  const activeRunIdRef = useRef(0);
  const fileInputRef = useRef(null);
  const processedCanvasRef = useRef(null);
  const processedImageUrlRef = useRef(null);
  const processedImageSeqRef = useRef(0);
  const pendingPrintUrlsRef = useRef(new Map());
  const deferredRevokeUrlsRef = useRef(new Set());
  const pageImagesRef = useRef([]);
  const resultsAccumulator = useRef([]);
  const pagesFinished = useRef(0);

  const toggleTheme = () => {
    const next = theme === 'dark' ? 'light' : 'dark';
    setTheme(next);
    document.documentElement.setAttribute('data-theme', next);
  };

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

      const pending = pendingWorkerRequestRef.current;
      if (!pending || (requestId !== undefined && pending.requestId !== requestId)) {
        return;
      }

      pendingWorkerRequestRef.current = null;
      if (type === 'success') {
        pending.resolve(payload);
      } else {
        pending.reject(new Error(message || 'Detection Error'));
      }
    };

    worker.onerror = () => {
      settleReject(
        createInitError('Label detection worker encountered an error.')
      );
      const pending = pendingWorkerRequestRef.current;
      if (pending) {
        pendingWorkerRequestRef.current = null;
        pending.reject(new Error('Label detection worker encountered an error.'));
      }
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
  }, []);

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

  const applyCrop = useCallback(
    (detection, index = 0) => {
      if (!detection) return;
      const { boundingBox, pageSrc } = detection;
      const [x, y, w, h] = boundingBox;
      const runId = activeRunIdRef.current;
      const seq = ++processedImageSeqRef.current;
      setDetectionIndex(index);
      setOriginalImage(pageSrc);
      setRotationDeg(0);

      const img = new Image();
      img.onload = () => {
        if (
          activeRunIdRef.current !== runId ||
          processedImageSeqRef.current !== seq
        ) {
          return;
        }
        const canvas = processedCanvasRef.current;
        if (!canvas) return;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        canvas.width = CONFIG.TARGET_WIDTH;
        canvas.height = CONFIG.TARGET_HEIGHT;
        ctx.fillStyle = 'white';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.save();
        const isLandscape = w > h;
        if (isLandscape) {
          ctx.translate(canvas.width / 2, canvas.height / 2);
          ctx.rotate((90 * Math.PI) / 180);
          ctx.drawImage(
            img,
            x,
            y,
            w,
            h,
            -canvas.height / 2,
            -canvas.width / 2,
            canvas.height,
            canvas.width
          );
        } else {
          ctx.drawImage(img, x, y, w, h, 0, 0, canvas.width, canvas.height);
        }
        ctx.restore();
        publishCanvasBlob(canvas, seq, () => {
          if (activeRunIdRef.current !== runId) return;
          setErrorMessage(null);
          setStatus('success');
        });
      };
      img.onerror = () => {
        if (
          activeRunIdRef.current !== runId ||
          processedImageSeqRef.current !== seq
        ) {
          return;
        }
        setErrorMessage({
          title: 'Unable to render cropped label',
          detail:
            'The source page image could not be decoded. Please try uploading the file again.'
        });
        setStatus('error');
      };
      img.src = pageSrc;
    },
    [publishCanvasBlob]
  );

  const finalizeDetections = useCallback(() => {
    const sorted = [...resultsAccumulator.current].sort(
      (a, b) => b.confidence - a.confidence
    );
    if (sorted.length === 0) {
      setErrorMessage(DEFAULT_ERROR_MESSAGE);
      setStatus('error');
      return;
    }
    setAllDetections(sorted);
    applyCrop(sorted[0], 0);
  }, [applyCrop]);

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
      if (pendingWorkerRequestRef.current) {
        pendingWorkerRequestRef.current.reject(createAbortError());
        pendingWorkerRequestRef.current = null;
      }
      workerRef.current?.terminate();
      workerRef.current = null;
      workerReadyPromiseRef.current = null;
    };
  }, [spawnWorker]);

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
    setRotationDeg(0);
    setScanningProgress({ current: 0, total: 0 });
    setErrorMessage(null);
    pageImagesRef.current = [];
    resultsAccumulator.current = [];
    pagesFinished.current = 0;
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  }, [releaseProcessedImageUrl]);

  const reset = useCallback(() => {
    clearWorkingState();
    setSourceFileName('Waiting for file');
    setStatus('ready');
  }, [clearWorkingState]);

  const handleCancelProcessing = useCallback(() => {
    activeRunIdRef.current += 1;
    if (pendingWorkerRequestRef.current) {
      pendingWorkerRequestRef.current.reject(createAbortError());
      pendingWorkerRequestRef.current = null;
    }
    spawnWorker();
    reset();
  }, [spawnWorker, reset]);

  const sendImageDataToWorker = useCallback(
    async (imageData, width, height, pageIndex, runId) => {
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
        pendingWorkerRequestRef.current = { requestId, resolve, reject };
        worker.postMessage(
          {
            type: 'infer',
            requestId,
            imageData: imageData.data,
            width,
            height,
            pageIndex
          },
          [imageData.data.buffer]
        );
      });
    },
    [spawnWorker]
  );

  const dispatchToWorker = useCallback(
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
          const bounded = computeBoundedDimensions(srcWidth, srcHeight);
          if (!bounded.width || !bounded.height) {
            reject(new Error('Image has invalid dimensions.'));
            return;
          }

          const canvas = document.createElement('canvas');
          let imageData;
          try {
            canvas.width = bounded.width;
            canvas.height = bounded.height;
            const ctx = canvas.getContext('2d');
            if (!ctx) {
              throw new Error('Could not acquire 2D canvas context.');
            }
            ctx.drawImage(img, 0, 0, bounded.width, bounded.height);
            imageData = ctx.getImageData(0, 0, bounded.width, bounded.height);
            if (bounded.scale < 1) {
              const effectivePageSrc = canvas.toDataURL('image/png');
              pageImagesRef.current[pageIndex] = effectivePageSrc;
              if (pageIndex === 0) {
                setOriginalImage(effectivePageSrc);
              }
            }
          } catch (err) {
            reject(err);
            return;
          } finally {
            canvas.width = 0;
            canvas.height = 0;
          }

          sendImageDataToWorker(
            imageData,
            bounded.width,
            bounded.height,
            pageIndex,
            runId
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

  const recordPageResult = useCallback((payload, totalPages, pageIndex) => {
    const candidates = payload?.candidates || [];
    const pageCandidates = candidates.map((c) => ({
      ...c,
      pageNum: pageIndex + 1,
      pageTotal: totalPages,
      pageSrc: pageImagesRef.current[pageIndex]
    }));
    resultsAccumulator.current = [
      ...resultsAccumulator.current,
      ...pageCandidates
    ];
    pagesFinished.current += 1;
    setScanningProgress({
      current: pagesFinished.current,
      total: totalPages
    });
  }, []);

  const processPdf = useCallback(
    async (file, runId) => {
      const arrayBuffer = await file.arrayBuffer();
      if (activeRunIdRef.current !== runId) throw createAbortError();

      const pdf = await pdfjsLib.getDocument({
        data: arrayBuffer,
        isEvalSupported: false
      }).promise;
      try {
        if (activeRunIdRef.current !== runId) throw createAbortError();

        const totalPages = Math.min(pdf.numPages || 0, MAX_PDF_PAGES);
        if (totalPages === 0) {
          throw new Error('The uploaded PDF contains no pages.');
        }

        setScanningProgress({ current: 0, total: totalPages });
        pageImagesRef.current = new Array(totalPages);

        for (let i = 1; i <= totalPages; i++) {
          if (activeRunIdRef.current !== runId) throw createAbortError();

          const pageIndex = i - 1;
          const page = await pdf.getPage(i);
          if (activeRunIdRef.current !== runId) throw createAbortError();

          const baseViewport = page.getViewport({ scale: 1.0 });
          const renderScale = computeBoundedPdfScale(
            baseViewport.width,
            baseViewport.height,
            PDF_RENDER_SCALE
          );
          const viewport = page.getViewport({ scale: renderScale });
          const canvasWidth = Math.max(1, Math.min(MAX_CANVAS_EDGE, Math.floor(viewport.width)));
          const canvasHeight = Math.max(1, Math.min(MAX_CANVAS_EDGE, Math.floor(viewport.height)));

          const canvas = document.createElement('canvas');
          let imageData;
          let pageSrc;
          try {
            canvas.width = canvasWidth;
            canvas.height = canvasHeight;
            const context = canvas.getContext('2d');
            if (!context) {
              throw new Error('Could not acquire 2D canvas context.');
            }
            context.fillStyle = 'white';
            context.fillRect(0, 0, canvas.width, canvas.height);
            await page.render({ canvasContext: context, viewport }).promise;
            if (activeRunIdRef.current !== runId) throw createAbortError();

            pageSrc = canvas.toDataURL('image/png');
            imageData = context.getImageData(0, 0, canvas.width, canvas.height);
          } finally {
            canvas.width = 0;
            canvas.height = 0;
            if (typeof page.cleanup === 'function') {
              page.cleanup();
            }
          }

          pageImagesRef.current[pageIndex] = pageSrc;
          if (pageIndex === 0) {
            setOriginalImage(pageSrc);
          }

          try {
            const payload = await sendImageDataToWorker(
              imageData,
              canvasWidth,
              canvasHeight,
              pageIndex,
              runId
            );
            if (activeRunIdRef.current !== runId) throw createAbortError();
            recordPageResult(payload, totalPages, pageIndex);
          } catch (err) {
            if (err?.name === 'AbortError' || activeRunIdRef.current !== runId) {
              throw createAbortError();
            }
            if (err?.isInitError) {
              throw err;
            }
            pagesFinished.current += 1;
            setScanningProgress({
              current: pagesFinished.current,
              total: totalPages
            });
          }
        }

        if (activeRunIdRef.current !== runId) throw createAbortError();
        finalizeDetections();
      } finally {
        if (pdf && typeof pdf.destroy === 'function') {
          await pdf.destroy();
        }
      }
    },
    [sendImageDataToWorker, recordPageResult, finalizeDetections]
  );

  const processFile = useCallback(
    async (uploadedFile) => {
      if (!uploadedFile || status === 'processing') return;

      const validation = validateUploadedFile(uploadedFile);
      if (!validation.ok) {
        clearWorkingState();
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

      try {
        if (validation.isPdf) {
          await processPdf(uploadedFile, runId);
        } else {
          const imageSrc = await new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(reader.result);
            reader.onerror = () =>
              reject(new Error('Unable to read the uploaded file.'));
            reader.readAsDataURL(uploadedFile);
          });
          if (activeRunIdRef.current !== runId) return;

          pageImagesRef.current = [imageSrc];
          setOriginalImage(imageSrc);
          setScanningProgress({ current: 0, total: 1 });

          const payload = await dispatchToWorker(imageSrc, 0, runId);
          if (activeRunIdRef.current !== runId) return;
          recordPageResult(payload, 1, 0);
          finalizeDetections();
        }
      } catch (err) {
        if (err?.name === 'AbortError' || activeRunIdRef.current !== runId) {
          return;
        }
        clearWorkingState();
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
    [
      status,
      clearWorkingState,
      processPdf,
      dispatchToWorker,
      recordPageResult,
      finalizeDetections
    ]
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
    if (status !== 'processing') {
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

  const handleRotate = (angle = 90) => {
    if (!processedImage) return;
    const canvas = processedCanvasRef.current;
    if (!canvas || !canvas.width || !canvas.height) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const oldWidth = canvas.width;
    const oldHeight = canvas.height;

    const buffer = document.createElement('canvas');
    buffer.width = oldWidth;
    buffer.height = oldHeight;
    const bufferCtx = buffer.getContext('2d');
    if (!bufferCtx) return;
    bufferCtx.drawImage(canvas, 0, 0);

    if (angle % 180 !== 0) {
      canvas.width = oldHeight;
      canvas.height = oldWidth;
    }

    ctx.save();
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.translate(canvas.width / 2, canvas.height / 2);
    ctx.rotate((angle * Math.PI) / 180);
    ctx.drawImage(buffer, -oldWidth / 2, -oldHeight / 2);
    ctx.restore();

    buffer.width = 0;
    buffer.height = 0;

    const seq = ++processedImageSeqRef.current;
    setRotationDeg((prev) => (prev + angle) % 360);
    publishCanvasBlob(canvas, seq);
  };

  const handleResetRotation = () => {
    if (allDetections[detectionIndex]) {
      applyCrop(allDetections[detectionIndex], detectionIndex);
    }
  };

  const handlePrint = () => {
    if (!processedImage) return;
    const printUrl = processedImage;
    const pw = window.open('', '_blank');
    if (!pw) {
      alert('Allow popups to print.');
      return;
    }

    const isBlobUrl = printUrl.startsWith('blob:');
    let printPinReleased = false;
    if (isBlobUrl) {
      const nextCount = (pendingPrintUrlsRef.current.get(printUrl) || 0) + 1;
      pendingPrintUrlsRef.current.set(printUrl, nextCount);
    }
    const releasePrintPin = () => {
      if (!isBlobUrl || printPinReleased) return;
      printPinReleased = true;
      const prevCount = pendingPrintUrlsRef.current.get(printUrl) || 0;
      if (prevCount <= 1) {
        pendingPrintUrlsRef.current.delete(printUrl);
        if (deferredRevokeUrlsRef.current.has(printUrl)) {
          deferredRevokeUrlsRef.current.delete(printUrl);
          URL.revokeObjectURL(printUrl);
        }
      } else {
        pendingPrintUrlsRef.current.set(printUrl, prevCount - 1);
      }
    };

    const styles = getComputedStyle(document.documentElement);
    const readToken = (name) => styles.getPropertyValue(['', '', name].join('-')).trim();
    const bg = readToken('background') || 'white';
    const ink = readToken('neutral-12') || 'black';
    const shadow = readToken('shadow-ui') || 'none';

    const doc = pw.document;
    doc.title = 'Crop This Label · 4×6 Thermal Print Stage';

    const styleEl = doc.createElement('style');
    styleEl.textContent =
      `@media print{@page{size:4in 6in;margin:0}body{margin:0;padding:0;background:transparent}img{width:100%;height:100%;object-fit:contain;display:block;border:0;box-shadow:none}}` +
      `@media screen{body{margin:0;padding:24px;background:${bg};color:${ink};display:flex;justify-content:center;align-items:center;min-height:100vh;box-sizing:border-box}img{max-height:88vh;width:auto;border:2px solid ${ink};box-shadow:${shadow};display:block}}`;
    doc.head.appendChild(styleEl);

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
  };

  const activeCand = allDetections[detectionIndex] || null;
  return (
    <div className="workbench-page" data-state={status}>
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

          <div className="masthead-actions">
            <button
              type="button"
              className="kraft-btn"
              onClick={toggleTheme}
              aria-label="Toggle Light or Dark Theme"
            >
              {theme === 'dark' ? <Sun size={14} /> : <Moon size={14} />}
              <span>{theme === 'dark' ? 'Light Ink' : 'Dark Ink'}</span>
            </button>
            <a
              href={COFFEE_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="kraft-btn"
              aria-label="Buy the developer a coffee"
            >
              <Coffee size={14} />
              <span>Buy Me a Coffee</span>
            </a>
          </div>
        </div>
      </header>

      {/* PROGRESSIVE FOCUS WORKBENCH (STEP 1 -> STEP 2 SEPARATED STATIONS) */}
      <main className="workbench-shell">
        {/* STEP 1: SOURCE DOCUMENT & INTAKE CONTROL */}
        <section className="zone-intake" aria-labelledby="zoneIntakeTitle">
          <div className="zone-header">
            <span className="zone-title" id="zoneIntakeTitle">
              STEP 1 · SOURCE DOCUMENT
            </span>
            <span className="zone-meta">{sourceFileName}</span>
          </div>

          <div className="intake-body">
            <input
              ref={fileInputRef}
              type="file"
              accept=".pdf,image/png,image/jpeg,image/webp"
              onChange={handleFileUpload}
              disabled={status === 'processing'}
              style={{ display: 'none' }}
            />

            {status === 'ready' && (
              <>
                <div
                  className="dropzone-well"
                  role="button"
                  tabIndex={0}
                  data-dragging={isDragging}
                  onClick={() => fileInputRef.current?.click()}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      fileInputRef.current?.click();
                    }
                  }}
                  onDragOver={handleDragOver}
                  onDragLeave={handleDragLeave}
                  onDrop={handleDrop}
                >
                  <div style={{ marginBottom: 'var(--space-3)' }}>
                    <Upload size={28} />
                  </div>
                  <h2 className="dropzone-headline">
                    Drop a shipping label PDF or screenshot
                  </h2>
                  <p className="dropzone-subcopy">
                    Or click to browse · Press Ctrl+V to paste from clipboard ·
                    Multi-page PDF, PNG, JPG, WEBP
                  </p>
                  <div className="format-tags">
                    <span>[PDF MULTI-PAGE]</span>
                    <span>[PNG]</span>
                    <span>[JPG]</span>
                    <span>[WEBP]</span>
                    <span>[CTRL+V PASTE]</span>
                  </div>
                </div>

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
                  <h2>
                    {scanningProgress.total > 1
                      ? `Finding your shipping label (page ${Math.min(
                          scanningProgress.current + 1,
                          scanningProgress.total
                        )} of ${scanningProgress.total})...`
                      : 'Finding your shipping label...'}
                  </h2>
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
                        Label #{detectionIndex + 1}
                      </span>
                    )}
                  </div>
                  <div className="source-summary">
                    <h2>
                      {allDetections.length}{' '}
                      {allDetections.length === 1
                        ? 'shipping label'
                        : 'shipping labels'}{' '}
                      found
                    </h2>
                    <p>
                      Cropped, straightened, and sized for a 4×6 thermal printer.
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

                <div
                  className="candidate-strip"
                  role="listbox"
                  aria-label="Found Labels"
                >
                  <span className="strip-heading">
                    Found Labels ({allDetections.length}):
                  </span>
                  {allDetections.map((cand, idx) => (
                    <button
                      key={`${cand.pageNum}-${idx}`}
                      type="button"
                      role="option"
                      aria-selected={idx === detectionIndex}
                      className="cand-btn"
                      onClick={() => applyCrop(cand, idx)}
                    >
                      <div>
                        <span className="cand-meta-primary">
                          Label #{idx + 1} · Page {cand.pageNum || 1} of{' '}
                          {cand.pageTotal || 1}
                        </span>
                      </div>
                      <span className="cand-score-pill">
                        {idx === 0
                          ? 'Best Match'
                          : `${Math.round(cand.confidence * 100)}% Match`}
                      </span>
                    </button>
                  ))}
                </div>
              </>
            )}

            {status === 'error' && (
              <div className="error-callout" role="alert">
                <h2>{errorMessage?.title || DEFAULT_ERROR_MESSAGE.title}</h2>
                <p>{errorMessage?.detail || DEFAULT_ERROR_MESSAGE.detail}</p>
                <div className="source-actions-row">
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
        </section>

        {/* STEP 2: CALIBRATED 4x6 THERMAL OUTPUT STAGE */}
        <section className="zone-stage" aria-labelledby="zoneStageTitle">
          <div className="zone-header">
            <span className="zone-title" id="zoneStageTitle">
              STEP 2 · YOUR 4×6 LABEL
            </span>
            <span className="zone-meta">
              4" × 6" ·{' '}
              {rotationDeg > 0 ? `ROTATED ${rotationDeg}°` : 'READY TO PRINT'}
            </span>
          </div>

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
        </section>
      </main>
    </div>
  );
}

export default App;
