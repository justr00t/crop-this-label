export const PDF_PAGE_BATCH_SIZE = 20;

/**
 * Sorts detected label candidates either by ascending page order
 * (pageNum -> top-to-bottom y -> left-to-right x -> descending confidence)
 * or by descending confidence (confidence -> ascending pageNum -> top-to-bottom y).
 */
export function sortDetections(detections, sortMode = 'page') {
  const list = Array.isArray(detections) ? [...detections] : [];
  if (sortMode === 'confidence') {
    return list.sort((a, b) => {
      const confDiff = (b.confidence || 0) - (a.confidence || 0);
      if (Math.abs(confDiff) > 1e-9) return confDiff;
      const pageDiff = (a.pageNum || 1) - (b.pageNum || 1);
      if (pageDiff !== 0) return pageDiff;
      const yA = a.boundingBox?.[1] ?? 0;
      const yB = b.boundingBox?.[1] ?? 0;
      if (yA !== yB) return yA - yB;
      const xA = a.boundingBox?.[0] ?? 0;
      const xB = b.boundingBox?.[0] ?? 0;
      return xA - xB;
    });
  }

  return list.sort((a, b) => {
    const pageDiff = (a.pageNum || 1) - (b.pageNum || 1);
    if (pageDiff !== 0) return pageDiff;
    const yA = a.boundingBox?.[1] ?? 0;
    const yB = b.boundingBox?.[1] ?? 0;
    if (yA !== yB) return yA - yB;
    const xA = a.boundingBox?.[0] ?? 0;
    const xB = b.boundingBox?.[0] ?? 0;
    if (xA !== xB) return xA - xB;
    return (b.confidence || 0) - (a.confidence || 0);
  });
}

/**
 * Finds the ID of the highest-confidence detection in a list.
 */
export function findBestMatchId(detections) {
  if (!Array.isArray(detections) || detections.length === 0) return null;
  let best = detections[0];
  for (let i = 1; i < detections.length; i++) {
    if ((detections[i].confidence || 0) > (best.confidence || 0)) {
      best = detections[i];
    }
  }
  return best?.id ?? null;
}

/**
 * Sanitizes a source file name into a safe filename stem without extension.
 */
export function sanitizeBaseFilename(sourceFileName) {
  const raw = typeof sourceFileName === 'string' ? sourceFileName.trim() : '';
  if (!raw || raw.toLowerCase() === 'waiting for file') {
    return 'label';
  }
  const withoutPath = raw.split(/[/\\]/).pop() || '';
  const stripped = withoutPath.replace(/\.(pdf|png|jpe?g|webp)$/i, '');
  const sanitized = stripped
    .replace(/[^a-zA-Z0-9_-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[-_]+|[-_]+$/g, '');
  return sanitized || 'label';
}

/**
 * Builds a descriptive PNG filename: <source-base>_p<pageNum>_label<index>.png
 */
export function buildLabelFilename(sourceFileName, pageNum = 1, labelIndex = 1) {
  const base = sanitizeBaseFilename(sourceFileName);
  const safePage = Math.max(1, Math.floor(Number(pageNum) || 1));
  const safeIndex = Math.max(1, Math.floor(Number(labelIndex) || 1));
  return `${base}_p${safePage}_label${safeIndex}.png`;
}

/**
 * Builds a descriptive single-label 4x6 PDF filename: <source-base>_p<pageNum>_label<index>.pdf
 */
export function buildLabelPdfFilename(
  sourceFileName,
  pageNum = 1,
  labelIndex = 1
) {
  const base = sanitizeBaseFilename(sourceFileName);
  const safePage = Math.max(1, Math.floor(Number(pageNum) || 1));
  const safeIndex = Math.max(1, Math.floor(Number(labelIndex) || 1));
  return `${base}_p${safePage}_label${safeIndex}.pdf`;
}

/**
 * Builds a descriptive multi-label 4x6 PDF filename: <source-base>_<count>_labels_4x6.pdf
 */
export function buildBatchPdfFilename(sourceFileName, labelCount = 1) {
  const base = sanitizeBaseFilename(sourceFileName);
  const safeCount = Math.max(1, Math.floor(Number(labelCount) || 1));
  return `${base}_${safeCount}_labels_4x6.pdf`;
}

/**
 * Computes printed and saved progress counts for the current detection batch.
 */
export function getBatchProgressSummary(detections, labelStateById = {}) {
  const list = Array.isArray(detections) ? detections : [];
  let printedCount = 0;
  let savedCount = 0;
  for (const item of list) {
    const state = item?.id ? labelStateById[item.id] : null;
    if (state?.printed) printedCount += 1;
    if (state?.downloaded) savedCount += 1;
  }
  return {
    total: list.length,
    printedCount,
    savedCount
  };
}
