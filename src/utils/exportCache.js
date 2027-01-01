import { clearCanvas } from './pdfExport.js';

export const MAX_FULL_PAGE_CANVAS_CACHE = 4;

/**
 * Checks whether a croppedCache entry matches all 5 render parameters.
 */
export function matchesCroppedCacheEntry(entry, params) {
  if (!entry || !params) return false;
  return (
    entry.rotationDeg === params.rotationDeg &&
    entry.fitMode === params.fitMode &&
    entry.thermalPreset === params.thermalPreset &&
    entry.marginMm === params.marginMm &&
    entry.presetId === params.presetId
  );
}

/**
 * Returns the cached cropped entry for `labelId` when it matches all 5 render parameters.
 */
export function getMatchingCroppedCacheEntry(croppedCache, labelId, params) {
  if (!croppedCache || !labelId || !params) return null;
  const entry = croppedCache.get(labelId);
  return matchesCroppedCacheEntry(entry, params) ? entry : null;
}

/**
 * Reads a canvas from an LRU Map cache and refreshes its recency on hit.
 */
export function getLruCanvas(cache, key) {
  if (!cache || !cache.has(key)) return null;
  const canvas = cache.get(key);
  cache.delete(key);
  cache.set(key, canvas);
  return canvas;
}

/**
 * Inserts or updates a canvas in an LRU Map cache, evicting and zeroing the oldest
 * entries whenever cache.size exceeds maxEntries.
 */
export function setLruCanvas(
  cache,
  key,
  canvas,
  maxEntries = MAX_FULL_PAGE_CANVAS_CACHE
) {
  if (!cache) return;
  const limit = Math.max(1, Math.floor(Number(maxEntries) || MAX_FULL_PAGE_CANVAS_CACHE));

  if (cache.has(key)) {
    const existing = cache.get(key);
    if (existing && existing !== canvas) {
      clearCanvas(existing);
    }
    cache.delete(key);
  }
  cache.set(key, canvas);

  while (cache.size > limit) {
    const oldestKey = cache.keys().next().value;
    const oldestCanvas = cache.get(oldestKey);
    cache.delete(oldestKey);
    if (oldestCanvas && oldestCanvas !== canvas) {
      clearCanvas(oldestCanvas);
    }
  }
}

/**
 * Returns a cached full-resolution PDF page canvas from a resource bucket's bounded LRU
 * cache, deduplicating concurrent in-flight renders for the same pageIndex.
 */
export async function getOrRenderFullResPage({
  bucket,
  pageIndex,
  isStale = () => false,
  renderPage,
  maxEntries = MAX_FULL_PAGE_CANVAS_CACHE
}) {
  if (!bucket || bucket.released) {
    throw new Error('PDF document is no longer available.');
  }

  const cached = getLruCanvas(bucket.fullPageCanvasCache, pageIndex);
  if (cached) {
    return isStale() ? null : cached;
  }

  if (!bucket.fullPageRenderPromises) {
    bucket.fullPageRenderPromises = new Map();
  }

  const existingInFlight = bucket.fullPageRenderPromises.get(pageIndex);
  if (existingInFlight) {
    existingInFlight.staleChecks.push(isStale);
    const canvas = await existingInFlight.promise;
    if (!canvas || isStale() || bucket.released) {
      return null;
    }
    return getLruCanvas(bucket.fullPageCanvasCache, pageIndex) || canvas;
  }

  const staleChecks = [isStale];
  const isAllStale = () =>
    Boolean(bucket.released) || staleChecks.every((check) => check());

  const entry = { staleChecks, promise: null };
  const promise = (async () => {
    const canvas = await renderPage(isAllStale);
    if (!canvas || isAllStale()) {
      if (canvas) {
        clearCanvas(canvas);
      }
      return null;
    }
    setLruCanvas(bucket.fullPageCanvasCache, pageIndex, canvas, maxEntries);
    return canvas;
  })().finally(() => {
    if (bucket.fullPageRenderPromises.get(pageIndex) === entry) {
      bucket.fullPageRenderPromises.delete(pageIndex);
    }
  });

  entry.promise = promise;
  bucket.fullPageRenderPromises.set(pageIndex, entry);

  const canvas = await promise;
  if (!canvas || isStale() || bucket.released) {
    return null;
  }
  return canvas;
}

/**
 * Groups items by their PDF page key while preserving each item's original index
 * so callers can write outputs back to the exact requested slot or sort order.
 */
export function groupEntriesByPage(items, getPageKey) {
  if (!Array.isArray(items) || items.length === 0) return [];
  const groups = new Map();
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    const key = getPageKey(item, i);
    let bucket = groups.get(key);
    if (!bucket) {
      bucket = [];
      groups.set(key, bucket);
    }
    bucket.push({ item, originalIndex: i });
  }
  const ordered = [];
  for (const bucket of groups.values()) {
    for (const entry of bucket) {
      ordered.push(entry);
    }
  }
  return ordered;
}
