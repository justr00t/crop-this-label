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

/**
 * Builds a calibrated 4x6 (288 x 432 pt) PDF from one or more label sources.
 *
 * Each entry in `sources` may be:
 * - an HTMLCanvasElement / OffscreenCanvas (typically 1200 x 1800 px)
 * - lossless PNG bytes (`Uint8Array`, `ArrayBuffer`, or `Blob`)
 * - an async producer `() => Promise<source | { canvas, clearAfterEmbed?: boolean } | null>`
 *   which is invoked sequentially so batch exports only hold one temporary canvas at a time.
 *
 * Every page sets both MediaBox and CropBox to [0, 0, 288, 432].
 */
export async function create4x6PdfFromSources(sources) {
  const list = Array.isArray(sources) ? sources : [];
  if (list.length === 0) {
    throw new Error('At least one label is required to create a PDF.');
  }

  const { PDFDocument } = await loadPdfLib();
  const pdfDoc = await PDFDocument.create();
  let pagesAdded = 0;

  for (const entry of list) {
    let resolved = typeof entry === 'function' ? await entry() : entry;
    let canvasToClear = null;

    if (
      resolved &&
      typeof resolved === 'object' &&
      'canvas' in resolved &&
      resolved.canvas
    ) {
      if (resolved.clearAfterEmbed) {
        canvasToClear = resolved.canvas;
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

    if (!pngBytes || pngBytes.byteLength === 0) {
      continue;
    }

    const embeddedPng = await pdfDoc.embedPng(pngBytes);
    const page = pdfDoc.addPage([LABEL_PDF_WIDTH_PT, LABEL_PDF_HEIGHT_PT]);
    page.setMediaBox(0, 0, LABEL_PDF_WIDTH_PT, LABEL_PDF_HEIGHT_PT);
    page.setCropBox(0, 0, LABEL_PDF_WIDTH_PT, LABEL_PDF_HEIGHT_PT);
    page.drawImage(embeddedPng, {
      x: 0,
      y: 0,
      width: LABEL_PDF_WIDTH_PT,
      height: LABEL_PDF_HEIGHT_PT
    });
    pagesAdded += 1;
  }

  if (pagesAdded === 0) {
    throw new Error('No valid labels were available to export as PDF.');
  }

  return pdfDoc.save();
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
