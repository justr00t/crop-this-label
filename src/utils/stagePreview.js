import { LABEL_DPI, THERMAL_PRESETS, normalizeRotationDeg } from './labelRenderer.js';
import { injectPngDpiBlob } from './pngDpi.js';

const DEFAULT_FALLBACK_PREVIEW_WIDTH = 340;

/**
 * Builds a deterministic composition key for a desktop sheet render.
 * Covers preset ID, placement mode, cut-guide visibility, quiet-zone margin,
 * thermal enhancement preset, and each slot's slotIndex, queueItemId,
 * detectionId, and normalized rotation.
 */
export function buildSheetCompositionSignature({
  presetId = '',
  placement = 'single',
  showCutGuides = false,
  marginMm = 0,
  thermalPreset = THERMAL_PRESETS.ORIGINAL,
  slots = []
} = {}) {
  const normalizedSlots = Array.isArray(slots)
    ? slots
        .filter(Boolean)
        .map((slot, idx) => {
          const slotIndex = Number.isInteger(slot.slotIndex) ? slot.slotIndex : idx;
          const queueItemId = slot.queueItemId ?? '';
          const detectionId = slot.detectionId ?? '';
          const rotationDeg = normalizeRotationDeg(slot.rotationDeg ?? 0);
          return `${slotIndex}:${queueItemId}:${detectionId}:${rotationDeg}`;
        })
    : [];

  const normalizedMargin = Number.isFinite(Number(marginMm)) ? Number(marginMm) : 0;
  const normalizedThermal = String(thermalPreset || THERMAL_PRESETS.ORIGINAL);

  return [
    String(presetId || ''),
    String(placement || 'single'),
    showCutGuides ? 'guides:1' : 'guides:0',
    `margin:${normalizedMargin}`,
    `thermal:${normalizedThermal}`,
    normalizedSlots.join('|')
  ].join('::');
}

/**
 * Computes display-sized backing dimensions for the visible preview <canvas>,
 * multiplied by devicePixelRatio, preserving the source aspect ratio, and
 * capped to the 300 DPI source canvas dimensions.
 */
export function computePreviewCanvasSize({
  sourceWidth,
  sourceHeight,
  containerWidth = 0,
  containerHeight = 0,
  devicePixelRatio = 1
} = {}) {
  const srcW = Math.max(0, Math.floor(Number(sourceWidth) || 0));
  const srcH = Math.max(0, Math.floor(Number(sourceHeight) || 0));
  if (srcW <= 0 || srcH <= 0) {
    return { width: 0, height: 0 };
  }

  const dpr =
    Number.isFinite(devicePixelRatio) && devicePixelRatio > 0
      ? devicePixelRatio
      : 1;

  const hasContainer =
    Number.isFinite(containerWidth) &&
    containerWidth > 0 &&
    Number.isFinite(containerHeight) &&
    containerHeight > 0;

  let scale;
  if (hasContainer) {
    const targetMaxW = containerWidth * dpr;
    const targetMaxH = containerHeight * dpr;
    scale = Math.min(1, targetMaxW / srcW, targetMaxH / srcH);
  } else {
    scale = Math.min(1, (DEFAULT_FALLBACK_PREVIEW_WIDTH * dpr) / srcW);
  }

  const width = Math.max(1, Math.min(srcW, Math.round(srcW * scale)));
  const height = Math.max(1, Math.min(srcH, Math.round(srcH * scale)));
  return { width, height };
}

/**
 * Copies pixels directly from the 300 DPI source canvas onto the visible
 * display-sized preview canvas via ctx.drawImage without encoding a PNG.
 */
export function paintCanvasToPreview(
  sourceCanvas,
  previewCanvas,
  {
    containerWidth = 0,
    containerHeight = 0,
    devicePixelRatio = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1
  } = {}
) {
  if (!sourceCanvas || !previewCanvas) return null;
  const srcW = sourceCanvas.width || 0;
  const srcH = sourceCanvas.height || 0;
  if (srcW <= 0 || srcH <= 0) return null;

  const { width, height } = computePreviewCanvasSize({
    sourceWidth: srcW,
    sourceHeight: srcH,
    containerWidth,
    containerHeight,
    devicePixelRatio
  });
  if (width <= 0 || height <= 0) return null;

  if (previewCanvas.width !== width) {
    previewCanvas.width = width;
  }
  if (previewCanvas.height !== height) {
    previewCanvas.height = height;
  }

  const ctx = previewCanvas.getContext('2d');
  if (!ctx) return null;

  ctx.imageSmoothingEnabled = true;
  if ('imageSmoothingQuality' in ctx) {
    ctx.imageSmoothingQuality = 'high';
  }
  if (typeof ctx.clearRect === 'function') {
    ctx.clearRect(0, 0, width, height);
  }
  ctx.drawImage(sourceCanvas, 0, 0, srcW, srcH, 0, 0, width, height);
  return { width, height };
}

async function defaultEncodeCanvasToBlob(canvas) {
  const blob = await new Promise((resolve) => {
    if (!canvas || typeof canvas.toBlob !== 'function') {
      resolve(null);
      return;
    }
    canvas.toBlob((result) => resolve(result || null), 'image/png');
  });
  if (!blob) return null;
  return injectPngDpiBlob(blob, LABEL_DPI);
}

/**
 * Manages lazy on-demand 300 DPI PNG encoding for the active rendered canvas.
 * Encodes at most once per render version and revokes previous object URLs
 * whenever the version advances or the cache is cleared.
 */
export function createActivePngExportCache({
  encodeCanvasToBlob = defaultEncodeCanvasToBlob,
  createObjectURL = (blob) => URL.createObjectURL(blob),
  revokeObjectURL = (url) => URL.revokeObjectURL(url)
} = {}) {
  let cached = null;
  let inFlight = null;
  let generation = 0;

  const clear = () => {
    generation += 1;
    inFlight = null;
    if (cached) {
      const prevUrl = cached.url;
      cached = null;
      if (prevUrl) {
        revokeObjectURL(prevUrl);
      }
    }
  };

  const ensure = async (canvas, version, isStale = () => false) => {
    if (!canvas || !canvas.width || !canvas.height) {
      return null;
    }

    if (cached && cached.version === version) {
      return isStale() ? null : cached;
    }

    if (inFlight && inFlight.version === version) {
      const shared = await inFlight.promise;
      if (!shared || isStale() || !cached || cached.version !== version) {
        return null;
      }
      return shared;
    }

    const encodeGeneration = generation;
    const promise = (async () => {
      const blob = await encodeCanvasToBlob(canvas);
      if (!blob) return null;

      if (generation !== encodeGeneration || isStale()) {
        return null;
      }

      const url = createObjectURL(blob);
      if (generation !== encodeGeneration || isStale()) {
        revokeObjectURL(url);
        return null;
      }

      const prevUrl = cached?.url || null;
      const entry = { version, blob, url };
      cached = entry;
      if (prevUrl && prevUrl !== url) {
        revokeObjectURL(prevUrl);
      }
      return entry;
    })();

    inFlight = { version, promise };
    try {
      const result = await promise;
      if (!result || isStale() || !cached || cached.version !== version) {
        return null;
      }
      return result;
    } finally {
      if (inFlight && inFlight.promise === promise) {
        inFlight = null;
      }
    }
  };

  const getCached = () => cached;

  return {
    ensure,
    clear,
    getCached
  };
}
