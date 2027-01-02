import { LABEL_DPI } from './labelRenderer.js';
import { injectPngDpiBlob } from './pngDpi.js';

export const DETECTION_SIZE = 640;
export const PDF_RENDER_SCALE = LABEL_DPI / 72;
export const MAX_PDF_CANVAS_EDGE = 4096;
export const MAX_PDF_CANVAS_PIXELS = 16 * 1024 * 1024; // 16 MP
export const LETTERBOX_FILL_COLOR = 'rgb(114, 114, 114)';
export const MODAL_STAGE_MAX_HEIGHT = 520;
export const MODAL_PREVIEW_MIN_SCALE = 1.5;
export const MODAL_PREVIEW_MAX_SCALE = 2.0;
export const MODAL_PAGE_CACHE_LIMIT = 3;

/**
 * Computes a bounded PDF rasterization scale that targets `desiredScale` (default 300 DPI)
 * while enforcing MAX_PDF_CANVAS_EDGE (4096 px) and MAX_PDF_CANVAS_PIXELS (16 MP).
 */
export function computeBoundedPdfScale(
  baseWidth,
  baseHeight,
  desiredScale = PDF_RENDER_SCALE
) {
  if (!baseWidth || !baseHeight || baseWidth <= 0 || baseHeight <= 0) return 1.0;
  const maxEdgeScale = Math.min(
    MAX_PDF_CANVAS_EDGE / baseWidth,
    MAX_PDF_CANVAS_EDGE / baseHeight
  );
  const maxPixelScale = Math.sqrt(
    MAX_PDF_CANVAS_PIXELS / (baseWidth * baseHeight)
  );
  return Math.max(0.1, Math.min(desiredScale, maxEdgeScale, maxPixelScale));
}

/**
 * Computes a PDF render scale whose resulting viewport fits within
 * DETECTION_SIZE x DETECTION_SIZE while preserving aspect ratio.
 */
export function computeDetectionScale(
  baseWidth,
  baseHeight,
  targetSize = DETECTION_SIZE
) {
  if (!baseWidth || !baseHeight || !targetSize) return 1.0;
  return Math.max(0.05, Math.min(targetSize / baseWidth, targetSize / baseHeight));
}

/**
 * Computes a display-sized PDF render scale for the Manual Crop Modal,
 * capped to modal stage height * devicePixelRatio and clamped to [1.5, 2.0].
 */
export function computeModalPreviewScale(
  baseWidth,
  baseHeight,
  {
    stageMaxHeight = MODAL_STAGE_MAX_HEIGHT,
    devicePixelRatio = typeof window !== 'undefined' &&
    Number.isFinite(window.devicePixelRatio)
      ? window.devicePixelRatio
      : 1,
    minScale = MODAL_PREVIEW_MIN_SCALE,
    maxScale = MODAL_PREVIEW_MAX_SCALE
  } = {}
) {
  if (!baseWidth || !baseHeight || baseWidth <= 0 || baseHeight <= 0) {
    return minScale;
  }
  const dpr = Math.max(1, Number.isFinite(devicePixelRatio) ? devicePixelRatio : 1);
  const effectiveHeight = Math.max(1, stageMaxHeight) * dpr;
  const targetScale = effectiveHeight / baseHeight;
  return Math.min(maxScale, Math.max(minScale, targetScale));
}

/**
 * Retrieves an entry from a modal page LRU cache and refreshes its recency.
 */
export function getModalPageCacheEntry(cache, pageIndex) {
  if (!cache || !cache.has(pageIndex)) return null;
  const entry = cache.get(pageIndex);
  cache.delete(pageIndex);
  cache.set(pageIndex, entry);
  return entry;
}

/**
 * Stores an entry in a bounded modal page LRU cache and revokes any evicted
 * or replaced blob URLs.
 */
export function setModalPageCacheEntry(
  cache,
  pageIndex,
  entry,
  {
    maxEntries = MODAL_PAGE_CACHE_LIMIT,
    revokeUrl = (url) => URL.revokeObjectURL(url)
  } = {}
) {
  if (!cache) return;
  if (cache.has(pageIndex)) {
    const prev = cache.get(pageIndex);
    const prevUrl = typeof prev === 'string' ? prev : prev?.src;
    const nextUrl = typeof entry === 'string' ? entry : entry?.src;
    if (prevUrl && prevUrl !== nextUrl && prevUrl.startsWith('blob:')) {
      revokeUrl(prevUrl);
    }
    cache.delete(pageIndex);
  }
  cache.set(pageIndex, entry);

  const limit = Math.max(1, maxEntries);
  while (cache.size > limit) {
    const oldestKey = cache.keys().next().value;
    const oldest = cache.get(oldestKey);
    cache.delete(oldestKey);
    const oldestUrl = typeof oldest === 'string' ? oldest : oldest?.src;
    if (oldestUrl && oldestUrl.startsWith('blob:')) {
      revokeUrl(oldestUrl);
    }
  }
}

/**
 * Revokes all blob URLs in a modal page cache and clears it.
 */
export function clearModalPageCache(
  cache,
  { revokeUrl = (url) => URL.revokeObjectURL(url) } = {}
) {
  if (!cache) return;
  for (const entry of cache.values()) {
    const url = typeof entry === 'string' ? entry : entry?.src;
    if (url && url.startsWith('blob:')) {
      revokeUrl(url);
    }
  }
  cache.clear();
}

/**
 * Maps a bounding box [x, y, w, h] from detection/source dimensions to
 * full-resolution canvas/image dimensions.
 */
export function mapBoundingBoxToFullRes(
  boundingBox,
  sourceWidth,
  sourceHeight,
  fullWidth,
  fullHeight
) {
  const [x, y, w, h] = boundingBox;
  const scaleX = sourceWidth > 0 ? fullWidth / sourceWidth : 1;
  const scaleY = sourceHeight > 0 ? fullHeight / sourceHeight : 1;
  return [x * scaleX, y * scaleY, w * scaleX, h * scaleY];
}

/**
 * Computes aspect-preserving Ultralytics letterbox parameters to center a
 * sourceWidth x sourceHeight image inside a targetSize x targetSize canvas.
 */
export function computeLetterboxTransform(
  sourceWidth,
  sourceHeight,
  targetSize = DETECTION_SIZE
) {
  const safeTarget = targetSize > 0 ? targetSize : DETECTION_SIZE;
  if (!sourceWidth || !sourceHeight || sourceWidth <= 0 || sourceHeight <= 0) {
    return {
      scale: 1,
      drawWidth: safeTarget,
      drawHeight: safeTarget,
      padX: 0,
      padY: 0,
      targetSize: safeTarget
    };
  }
  const scale = Math.min(safeTarget / sourceWidth, safeTarget / sourceHeight);
  const drawWidth = sourceWidth * scale;
  const drawHeight = sourceHeight * scale;
  const padX = (safeTarget - drawWidth) / 2;
  const padY = (safeTarget - drawHeight) / 2;
  return {
    scale,
    drawWidth,
    drawHeight,
    padX,
    padY,
    targetSize: safeTarget
  };
}

/**
 * Draws an HTMLCanvasElement or HTMLImageElement onto a DETECTION_SIZE x DETECTION_SIZE
 * canvas with Ultralytics aspect-preserving letterbox padding (rgb(114, 114, 114))
 * and extracts its RGBA ImageData (1,638,400 bytes at 640x640) alongside letterbox metadata.
 */
export function extractDetectionImageData(source, targetSize = DETECTION_SIZE) {
  const canvas = document.createElement('canvas');
  try {
    canvas.width = targetSize;
    canvas.height = targetSize;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Could not acquire 2D canvas context.');
    }
    const sourceWidth = source?.naturalWidth || source?.width || targetSize;
    const sourceHeight = source?.naturalHeight || source?.height || targetSize;
    const { scale, drawWidth, drawHeight, padX, padY } = computeLetterboxTransform(
      sourceWidth,
      sourceHeight,
      targetSize
    );
    ctx.fillStyle = LETTERBOX_FILL_COLOR;
    ctx.fillRect(0, 0, targetSize, targetSize);
    ctx.drawImage(source, padX, padY, drawWidth, drawHeight);
    const imageData = ctx.getImageData(0, 0, targetSize, targetSize);
    return {
      imageData,
      letterbox: { scale, padX, padY, targetSize }
    };
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}

/**
 * Encodes a canvas to a Blob via asynchronous canvas.toBlob (no synchronous toDataURL).
 * Embeds a 300 DPI PNG `pHYs` chunk when `mimeType === 'image/png'`.
 */
export async function canvasToBlob(canvas, mimeType = 'image/jpeg', quality = 0.85) {
  const blob = await new Promise((resolve, reject) => {
    canvas.toBlob(
      (result) => {
        if (!result) {
          reject(new Error('Could not generate page preview thumbnail.'));
          return;
        }
        resolve(result);
      },
      mimeType,
      quality
    );
  });
  if (mimeType === 'image/png') {
    return injectPngDpiBlob(blob, LABEL_DPI);
  }
  return blob;
}

/**
 * Encodes a canvas to an object URL via asynchronous canvas.toBlob (no synchronous toDataURL).
 */
export async function canvasToObjectUrl(
  canvas,
  mimeType = 'image/jpeg',
  quality = 0.85
) {
  const blob = await canvasToBlob(canvas, mimeType, quality);
  return URL.createObjectURL(blob);
}
