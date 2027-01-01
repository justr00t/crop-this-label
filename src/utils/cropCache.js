/**
 * Pure helpers for crop cache fingerprinting, cache entry matching, and
 * Blob-backed single-PDF export source resolution.
 */

/**
 * Builds a canonical geometry fingerprint string for a detection using its
 * pageIndex and normalized boundingBox coordinates. Any change to the page
 * or crop box (for example via Manual Crop) yields a distinct fingerprint.
 */
export function buildCropGeometryFingerprint(detection) {
  if (!detection || typeof detection !== 'object') return '';
  const pageIndex = Number.isFinite(detection.pageIndex)
    ? detection.pageIndex
    : 0;
  const bbox = Array.isArray(detection.boundingBox) ? detection.boundingBox : [];
  if (bbox.length < 4) {
    return `${pageIndex}:`;
  }
  const pageWidth =
    Number.isFinite(detection.pageWidth) && detection.pageWidth > 0
      ? detection.pageWidth
      : 1;
  const pageHeight =
    Number.isFinite(detection.pageHeight) && detection.pageHeight > 0
      ? detection.pageHeight
      : 1;
  const [x, y, w, h] = bbox;
  const nx = (Number(x) || 0) / pageWidth;
  const ny = (Number(y) || 0) / pageHeight;
  const nw = (Number(w) || 0) / pageWidth;
  const nh = (Number(h) || 0) / pageHeight;
  return `${pageIndex}:${nx.toFixed(6)},${ny.toFixed(6)},${nw.toFixed(6)},${nh.toFixed(6)}`;
}

/**
 * Creates a standardized croppedCache entry storing both the object URL and
 * encoded PNG Blob alongside render settings and crop geometry fingerprint.
 */
export function createCropCacheEntry({
  url,
  blob = null,
  rotationDeg = 0,
  fitMode,
  thermalPreset,
  marginMm,
  presetId,
  geometryFingerprint = ''
}) {
  return {
    url,
    blob,
    rotationDeg,
    fitMode,
    thermalPreset,
    marginMm,
    presetId,
    geometryFingerprint
  };
}

/**
 * Returns true when a cached crop entry matches all active render settings
 * and the detection's crop geometry fingerprint.
 */
export function isCropCacheEntryMatch(entry, target) {
  if (!entry || !entry.url || !target) return false;
  return (
    entry.rotationDeg === target.rotationDeg &&
    entry.fitMode === target.fitMode &&
    entry.thermalPreset === target.thermalPreset &&
    entry.marginMm === target.marginMm &&
    entry.presetId === target.presetId &&
    entry.geometryFingerprint === target.geometryFingerprint
  );
}

/**
 * Resolves the source to pass to create4x6PdfFromSources for single-PDF export.
 * Uses the cached PNG Blob directly for matching single-label presets so cached
 * revisits never export a stale canvas buffer or trigger redundant PNG encodes,
 * falling back to processedCanvas when no matching cached Blob exists (e.g.
 * sheet presets).
 */
export function resolveSinglePdfExportSource({
  cachedEntry,
  processedCanvas,
  isSheet = false,
  settings
}) {
  if (
    !isSheet &&
    cachedEntry &&
    cachedEntry.blob &&
    isCropCacheEntryMatch(cachedEntry, settings)
  ) {
    return cachedEntry.blob;
  }
  return processedCanvas || null;
}
