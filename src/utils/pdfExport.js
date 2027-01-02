let pdfLibPromise = null;

function loadPdfLib() {
  if (!pdfLibPromise) {
    pdfLibPromise = import('pdf-lib').catch((err) => {
      pdfLibPromise = null;
      throw err;
    });
  }
  return pdfLibPromise;
}

// Physical 4 in x 6 in thermal label page dimensions in PDF points (72 pt/in).
// At 300 DPI, a 1200 x 1800 px canvas fills 288 x 432 pt with zero distortion.
export const LABEL_PDF_WIDTH_PT = 288;
export const LABEL_PDF_HEIGHT_PT = 432;

/**
 * Releases pixel backing memory for a temporary HTMLCanvasElement / OffscreenCanvas.
 */
export function clearCanvas(canvas) {
  if (!canvas || typeof canvas !== 'object') return;
  canvas.width = 0;
  canvas.height = 0;
}

/**
 * Converts a canvas (HTMLCanvasElement or OffscreenCanvas) to lossless PNG bytes.
 */
export async function canvasToPngBytes(canvas) {
  if (!canvas) {
    throw new Error('Cannot encode an empty canvas to PNG.');
  }

  if (typeof canvas.convertToBlob === 'function') {
    const blob = await canvas.convertToBlob({ type: 'image/png' });
    if (!blob) {
      throw new Error('Failed to encode canvas to PNG.');
    }
    return new Uint8Array(await blob.arrayBuffer());
  }

  if (typeof canvas.toBlob === 'function') {
    const blob = await new Promise((resolve, reject) => {
      canvas.toBlob((result) => {
        if (!result) {
          reject(new Error('Failed to encode canvas to PNG.'));
          return;
        }
        resolve(result);
      }, 'image/png');
    });
    return new Uint8Array(await blob.arrayBuffer());
  }

  throw new Error('Unsupported canvas object: missing toBlob/convertToBlob.');
}

async function resolveSourceToPngBytes(source) {
  if (!source) return null;

  if (source instanceof Uint8Array) {
    return source;
  }

  if (source instanceof ArrayBuffer) {
    return new Uint8Array(source);
  }

  if (typeof Blob !== 'undefined' && source instanceof Blob) {
    return new Uint8Array(await source.arrayBuffer());
  }

  if (
    typeof source.toBlob === 'function' ||
    typeof source.convertToBlob === 'function'
  ) {
    return canvasToPngBytes(source);
  }

  throw new Error('Unsupported label source for PDF export.');
}

function yieldToEventLoop() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

async function producePngBytes(entry) {
  let resolved = typeof entry === 'function' ? await entry() : entry;
  let canvasToClear = null;
  let onPngEncoded = null;

  if (
    resolved &&
    typeof resolved === 'object' &&
    'canvas' in resolved &&
    resolved.canvas
  ) {
    if (resolved.clearAfterEmbed) {
      canvasToClear = resolved.canvas;
    }
    if (typeof resolved.onPngEncoded === 'function') {
      onPngEncoded = resolved.onPngEncoded;
    }
    resolved = resolved.canvas;
  }

  let pngBytes;
  try {
    pngBytes = await resolveSourceToPngBytes(resolved);
  } finally {
    if (canvasToClear) {
      clearCanvas(canvasToClear);
    }
  }

  if (pngBytes && pngBytes.byteLength > 0 && onPngEncoded) {
    try {
      onPngEncoded(pngBytes);
    } catch {
      // Cache population errors must never abort PDF export.
    }
  }

  return pngBytes;
}

function normalizePagePointDimension(value, fallback) {
  const numeric = Number(value);
  return Number.isFinite(numeric) && numeric > 0 ? numeric : fallback;
}

async function embedPngPage(pdfDoc, pngBytes, widthPt, heightPt) {
  const embeddedPng = await pdfDoc.embedPng(pngBytes);
  const page = pdfDoc.addPage([widthPt, heightPt]);
  page.setMediaBox(0, 0, widthPt, heightPt);
  page.setCropBox(0, 0, widthPt, heightPt);
  page.drawImage(embeddedPng, {
    x: 0,
    y: 0,
    width: widthPt,
    height: heightPt
  });
}

/**
 * Builds a calibrated PDF with explicit physical point dimensions from one or more sources.
 *
 * Each entry in `sources` may be:
 * - an HTMLCanvasElement / OffscreenCanvas
 * - lossless PNG bytes (`Uint8Array`, `ArrayBuffer`, or `Blob`)
 * - an async producer `() => Promise<source | { canvas, clearAfterEmbed?: boolean, onPngEncoded?: (bytes: Uint8Array) => void } | null>`
 *
 * By default (`concurrency = 1`), producers are invoked strictly sequentially so batch
 * exports only hold one temporary canvas at a time. When `concurrency > 1`, producers
 * and PNG encoding run up to `concurrency` items ahead while embedding pages in strict
 * input index order.
 *
 * Every page sets both MediaBox and CropBox to [0, 0, widthPt, heightPt].
 */
export async function createPdfFromSources(
  sources,
  {
    widthPt = LABEL_PDF_WIDTH_PT,
    heightPt = LABEL_PDF_HEIGHT_PT,
    concurrency = 1,
    yieldBetweenPages = false
  } = {}
) {
  const list = Array.isArray(sources) ? sources : [];
  if (list.length === 0) {
    throw new Error('At least one label is required to create a PDF.');
  }

  const pageWidthPt = normalizePagePointDimension(widthPt, LABEL_PDF_WIDTH_PT);
  const pageHeightPt = normalizePagePointDimension(heightPt, LABEL_PDF_HEIGHT_PT);
  const maxConcurrency = Math.max(1, Math.floor(Number(concurrency) || 1));
  const { PDFDocument } = await loadPdfLib();
  const pdfDoc = await PDFDocument.create();
  let pagesAdded = 0;

  if (maxConcurrency === 1) {
    for (let i = 0; i < list.length; i += 1) {
      const pngBytes = await producePngBytes(list[i]);
      if (!pngBytes || pngBytes.byteLength === 0) {
        continue;
      }
      await embedPngPage(pdfDoc, pngBytes, pageWidthPt, pageHeightPt);
      pagesAdded += 1;
      if (yieldBetweenPages && i < list.length - 1) {
        await yieldToEventLoop();
      }
    }
  } else {
    const inFlight = new Map();
    let nextToStart = 0;
    let aborted = false;

    const launchNext = () => {
      if (aborted || nextToStart >= list.length) return;
      const idx = nextToStart;
      nextToStart += 1;
      const task = producePngBytes(list[idx]).then(
        (value) => ({ ok: true, value }),
        (error) => ({ ok: false, error })
      );
      inFlight.set(idx, task);
    };

    const initialCount = Math.min(maxConcurrency, list.length);
    for (let k = 0; k < initialCount; k += 1) {
      launchNext();
    }

    for (let i = 0; i < list.length; i += 1) {
      const result = await inFlight.get(i);
      inFlight.delete(i);

      if (!result.ok) {
        aborted = true;
        await Promise.allSettled(inFlight.values());
        inFlight.clear();
        throw result.error;
      }

      // Start the next producer before awaiting embedPng so encoding overlaps with embedding.
      launchNext();

      const pngBytes = result.value;
      if (!pngBytes || pngBytes.byteLength === 0) {
        continue;
      }

      try {
        await embedPngPage(pdfDoc, pngBytes, pageWidthPt, pageHeightPt);
      } catch (embedErr) {
        aborted = true;
        await Promise.allSettled(inFlight.values());
        inFlight.clear();
        throw embedErr;
      }

      pagesAdded += 1;
      if (yieldBetweenPages && i < list.length - 1) {
        await yieldToEventLoop();
      }
    }
  }

  if (pagesAdded === 0) {
    throw new Error('No valid labels were available to export as PDF.');
  }

  return pdfDoc.save();
}

/**
 * Backward-compatible wrapper that builds a calibrated 4x6 (288 x 432 pt) PDF
 * from one or more label sources.
 */
export async function create4x6PdfFromSources(
  sources,
  { concurrency = 1, yieldBetweenPages = false } = {}
) {
  return createPdfFromSources(sources, {
    widthPt: LABEL_PDF_WIDTH_PT,
    heightPt: LABEL_PDF_HEIGHT_PT,
    concurrency,
    yieldBetweenPages
  });
}

/**
 * Triggers a browser download for a generated PDF via a temporary blob: URL
 * and revokes that URL after the download starts.
 */
export function triggerPdfDownload(
  pdfBytes,
  filename,
  {
    createObjectURL = (blob) => URL.createObjectURL(blob),
    revokeObjectURL = (url) => URL.revokeObjectURL(url),
    createLink = () => document.createElement('a'),
    scheduleRevoke = (fn) => setTimeout(fn, 1000)
  } = {}
) {
  const blob = new Blob([pdfBytes], { type: 'application/pdf' });
  const url = createObjectURL(blob);
  try {
    const link = createLink();
    link.href = url;
    link.download = filename;
    link.click();
  } finally {
    scheduleRevoke(() => {
      revokeObjectURL(url);
    });
  }
  return url;
}
