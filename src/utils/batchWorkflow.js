import {
  DEFAULT_PRESET_ID,
  getPresetById,
  isSheetPreset
} from './labelPresets.js';
import { packDetectionsIntoSheets } from './sheetImposition.js';

export const PDF_PAGE_BATCH_SIZE = 20;

function resolvePreset(presetOrId) {
  if (typeof presetOrId === 'string') {
    return getPresetById(presetOrId);
  }
  return presetOrId || getPresetById(DEFAULT_PRESET_ID);
}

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
 * Builds a descriptive PNG filename:
 * - without preset: <source-base>_p<pageNum>_label<index>.png
 * - with preset:    <source-base>_p<pageNum>_label<index>_<preset-slug>.png
 */
export function buildLabelFilename(
  sourceFileName,
  pageNum = 1,
  labelIndex = 1,
  presetOrId = null
) {
  const base = sanitizeBaseFilename(sourceFileName);
  const safePage = Math.max(1, Math.floor(Number(pageNum) || 1));
  const safeIndex = Math.max(1, Math.floor(Number(labelIndex) || 1));
  if (presetOrId) {
    const preset = resolvePreset(presetOrId);
    const slug = preset?.fileSlug || '4x6';
    return `${base}_p${safePage}_label${safeIndex}_${slug}.png`;
  }
  return `${base}_p${safePage}_label${safeIndex}.png`;
}

/**
 * Builds a descriptive single-label or single-sheet PDF filename:
 * <source-base>_p<pageNum>_label<index>_<preset-slug>.pdf
 */
export function buildLabelPdfFilename(
  sourceFileName,
  pageNum = 1,
  labelIndex = 1,
  presetOrId = DEFAULT_PRESET_ID
) {
  const base = sanitizeBaseFilename(sourceFileName);
  const safePage = Math.max(1, Math.floor(Number(pageNum) || 1));
  const safeIndex = Math.max(1, Math.floor(Number(labelIndex) || 1));
  const preset = resolvePreset(presetOrId);
  const slug = preset?.fileSlug || '4x6';
  return `${base}_p${safePage}_label${safeIndex}_${slug}.pdf`;
}

/**
 * Builds a descriptive multi-label PDF filename:
 * - Thermal presets: <source-base>_<count>_labels_<preset-slug>.pdf
 * - Sheet presets:   <source-base>_<sheetCount>_<sheet|sheets>_<preset-slug>.pdf
 */
export function buildBatchPdfFilename(
  sourceFileName,
  labelCount = 1,
  presetOrId = DEFAULT_PRESET_ID,
  sheetCount = null
) {
  const base = sanitizeBaseFilename(sourceFileName);
  const safeCount = Math.max(1, Math.floor(Number(labelCount) || 1));
  const preset = resolvePreset(presetOrId);
  const slug = preset?.fileSlug || '4x6';

  if (isSheetPreset(preset)) {
    const slotsPerSheet = Math.max(1, Math.floor(Number(preset?.slots) || 1));
    const safeSheets =
      typeof sheetCount === 'number' && Number.isFinite(sheetCount) && sheetCount >= 1
        ? Math.floor(sheetCount)
        : Math.max(1, Math.ceil(safeCount / slotsPerSheet));
    const sheetWord = safeSheets === 1 ? 'sheet' : 'sheets';
    return `${base}_${safeSheets}_${sheetWord}_${slug}.pdf`;
  }

  return `${base}_${safeCount}_labels_${slug}.pdf`;
}

/**
 * Plans a batch export across thermal roll or multi-up desktop sheet presets.
 * For sheet presets, packs entries into multi-up sheet chunks via `packDetectionsIntoSheets`.
 */
export function planBatchExport(entries, presetOrId = DEFAULT_PRESET_ID) {
  const preset = resolvePreset(presetOrId);
  const list = Array.isArray(entries) ? entries : [];
  const isSheet = isSheetPreset(preset);
  const slotsPerSheet = isSheet
    ? Math.max(1, Math.floor(Number(preset?.slots) || 1))
    : 1;
  const sheets = isSheet
    ? packDetectionsIntoSheets(list, slotsPerSheet)
    : list.map((item) => [item]);

  return {
    preset,
    isSheet,
    labelCount: list.length,
    pageCount: sheets.length,
    sheetCount: isSheet ? sheets.length : 0,
    slotsPerSheet,
    sheets
  };
}

/**
 * Formats preset-aware export button labels for single and multi-label toolbars.
 */
export function formatExportButtonLabels(
  presetOrId = DEFAULT_PRESET_ID,
  { totalReadyLabels = 1, totalPackedSheets = 1 } = {}
) {
  const preset = resolvePreset(presetOrId);
  const isSheet = isSheetPreset(preset);
  const shortLabel = preset?.shortLabel || '4×6';
  const safeLabels = Math.max(1, Math.floor(Number(totalReadyLabels) || 1));
  const safeSheets = Math.max(1, Math.floor(Number(totalPackedSheets) || 1));
  const sheetWord = safeSheets === 1 ? 'Sheet' : 'Sheets';

  return {
    singlePdf: `Download ${shortLabel} PDF`,
    singlePng: `Download ${shortLabel} PNG`,
    singlePrint: isSheet ? `Print ${shortLabel}` : `Print ${shortLabel} Label`,
    batchPdf: isSheet
      ? `Download All (PDF · ${safeSheets} ${sheetWord})`
      : 'Download All (PDF)',
    batchPng: isSheet
      ? `Download All PNGs (${safeSheets} ${sheetWord})`
      : 'Download All PNGs',
    batchPrint: isSheet
      ? `Print All (${safeSheets} ${sheetWord})`
      : `Print All (${safeLabels})`
  };
}

/**
 * Formats screen-reader live-region announcements for single-label / single-sheet PDF export.
 */
export function formatSinglePdfExportAnnouncement(
  presetOrId = DEFAULT_PRESET_ID,
  { isError = false } = {}
) {
  const preset = resolvePreset(presetOrId);
  const shortLabel = preset?.shortLabel || '4×6';
  const unit = isSheetPreset(preset) ? 'sheet' : 'label';
  return isError
    ? `Could not generate ${shortLabel} PDF ${unit}.`
    : `Downloaded ${shortLabel} PDF ${unit}.`;
}

/**
 * Formats screen-reader live-region announcements for multi-page batch PDF export.
 */
export function formatBatchPdfExportAnnouncement(
  presetOrId = DEFAULT_PRESET_ID,
  { labelCount = 1, sheetCount = null, isError = false } = {}
) {
  const preset = resolvePreset(presetOrId);
  const shortLabel = preset?.shortLabel || '4×6';
  if (isError) {
    return `Could not generate multi-page ${shortLabel} PDF.`;
  }

  const safeLabels = Math.max(1, Math.floor(Number(labelCount) || 1));
  if (isSheetPreset(preset)) {
    const slotsPerSheet = Math.max(1, Math.floor(Number(preset?.slots) || 1));
    const safeSheets =
      typeof sheetCount === 'number' && Number.isFinite(sheetCount) && sheetCount >= 1
        ? Math.floor(sheetCount)
        : Math.max(1, Math.ceil(safeLabels / slotsPerSheet));
    const sheetWord = safeSheets === 1 ? 'sheet' : 'sheets';
    return `Downloaded ${safeLabels} labels across ${safeSheets} ${shortLabel} ${sheetWord} in one PDF file.`;
  }

  return `Downloaded ${safeLabels} labels in one ${shortLabel} PDF file.`;
}

/**
 * Formats preset-aware export toast notification messages.
 */
export function formatExportToastMessage(
  kind,
  presetOrId = DEFAULT_PRESET_ID,
  count = 1
) {
  const preset = resolvePreset(presetOrId);
  const isSheet = isSheetPreset(preset);
  const shortLabel = preset?.shortLabel || '4×6';
  const safeCount = Math.max(1, Math.floor(Number(count) || 1));
  const singularUnit = isSheet ? 'sheet' : 'label';
  const pluralUnit = isSheet ? 'sheets' : 'labels';

  if (kind === 'print') {
    return safeCount > 1
      ? `${safeCount} ${shortLabel} ${pluralUnit} sent to printer.`
      : `${shortLabel} ${singularUnit} sent to printer.`;
  }

  return safeCount > 1
    ? `${safeCount} ${shortLabel} ${pluralUnit} downloaded.`
    : `${shortLabel} ${singularUnit} downloaded.`;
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
