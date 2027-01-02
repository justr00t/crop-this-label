import { LABEL_TARGET_WIDTH, LABEL_TARGET_HEIGHT } from './labelRenderer.js';

export const PRESET_GROUPS = {
  THERMAL: 'thermal',
  SHEET: 'sheet'
};

export const DEFAULT_PRESET_ID = '4x6';

export const MAX_PRESET_CANVAS_EDGE = 4096;
export const MAX_PRESET_CANVAS_PIXELS = 16 * 1024 * 1024; // 16 MP

/**
 * Calibrated 300 DPI thermal roll and multi-up desktop sheet presets.
 * Every preset stays within browser canvas bounds (<= 4096px edge, <= 16 MP).
 */
export const LABEL_PRESETS = Object.freeze([
  Object.freeze({
    id: '4x6',
    fileSlug: '4x6',
    group: PRESET_GROUPS.THERMAL,
    label: '4×6"',
    shortLabel: '4×6',
    fullName: '4×6" Thermal',
    widthPx: LABEL_TARGET_WIDTH, // 1200 (4.00 in @ 300 DPI)
    heightPx: LABEL_TARGET_HEIGHT, // 1800 (6.00 in @ 300 DPI)
    widthPt: 288, // 4.00 in @ 72 pt/in
    heightPt: 432, // 6.00 in @ 72 pt/in
    pageCssSize: '4in 6in',
    pageCssWidth: '4in',
    pageCssHeight: '6in',
    widthDimensionText: '← 4 INCHES →',
    heightDimensionText: '6 INCHES TALL',
    aspectRatio: '2 / 3',
    printTitle: '4×6 Thermal Label',
    slots: 1,
    cols: 1,
    rows: 1,
    slotOrientation: 'portrait'
  }),
  Object.freeze({
    id: '4x6.75',
    fileSlug: '4x6-75-doctab',
    group: PRESET_GROUPS.THERMAL,
    label: '4×6.75" DocTab',
    shortLabel: '4×6.75',
    fullName: '4×6.75" DocTab',
    widthPx: 1200, // 4.00 in @ 300 DPI
    heightPx: 2025, // 6.75 in @ 300 DPI
    widthPt: 288, // 4.00 in @ 72 pt/in
    heightPt: 486, // 6.75 in @ 72 pt/in
    pageCssSize: '4in 6.75in',
    pageCssWidth: '4in',
    pageCssHeight: '6.75in',
    widthDimensionText: '← 4 INCHES →',
    heightDimensionText: '6.75 INCHES TALL',
    aspectRatio: '16 / 27',
    printTitle: '4×6.75 DocTab Label',
    slots: 1,
    cols: 1,
    rows: 1,
    slotOrientation: 'portrait'
  }),
  Object.freeze({
    id: '4x4',
    fileSlug: '4x4',
    group: PRESET_GROUPS.THERMAL,
    label: '4×4"',
    shortLabel: '4×4',
    fullName: '4×4" Thermal',
    widthPx: 1200, // 4.00 in @ 300 DPI
    heightPx: 1200, // 4.00 in @ 300 DPI
    widthPt: 288, // 4.00 in @ 72 pt/in
    heightPt: 288, // 4.00 in @ 72 pt/in
    pageCssSize: '4in 4in',
    pageCssWidth: '4in',
    pageCssHeight: '4in',
    widthDimensionText: '← 4 INCHES →',
    heightDimensionText: '4 INCHES TALL',
    aspectRatio: '1 / 1',
    printTitle: '4×4 Thermal Label',
    slots: 1,
    cols: 1,
    rows: 1,
    slotOrientation: 'portrait'
  }),
  Object.freeze({
    id: 'a6',
    fileSlug: 'a6',
    group: PRESET_GROUPS.THERMAL,
    label: 'A6 (100×150mm)',
    shortLabel: 'A6',
    fullName: 'A6 (100×150mm)',
    widthPx: 1181, // 100 mm @ 300 DPI
    heightPx: 1772, // 150 mm @ 300 DPI
    widthPt: 283.46, // 100 mm @ 72/25.4 pt/mm
    heightPt: 425.2, // 150 mm @ 72/25.4 pt/mm
    pageCssSize: '100mm 150mm',
    pageCssWidth: '100mm',
    pageCssHeight: '150mm',
    widthDimensionText: '← 100 MM →',
    heightDimensionText: '150 MM TALL',
    aspectRatio: '2 / 3',
    printTitle: 'A6 (100×150mm) Thermal Label',
    slots: 1,
    cols: 1,
    rows: 1,
    slotOrientation: 'portrait'
  }),
  Object.freeze({
    id: 'letter-2up',
    fileSlug: 'letter-2up',
    group: PRESET_GROUPS.SHEET,
    label: 'Letter 2-up',
    shortLabel: 'Letter 2-up',
    fullName: 'Letter 2-up (8.5×11")',
    widthPx: 2550, // 8.50 in @ 300 DPI
    heightPx: 3300, // 11.00 in @ 300 DPI
    widthPt: 612, // 8.50 in @ 72 pt/in
    heightPt: 792, // 11.00 in @ 72 pt/in
    pageCssSize: 'letter',
    pageCssWidth: '8.5in',
    pageCssHeight: '11in',
    widthDimensionText: '← 8.5 INCHES →',
    heightDimensionText: '11 INCHES · 2-UP',
    aspectRatio: '8.5 / 11',
    printTitle: 'Letter 2-up Label Sheet',
    slots: 2,
    cols: 1,
    rows: 2,
    outerMarginPx: 90,
    innerGutterHalfPx: 60,
    slotOrientation: 'landscape',
    slotLabels: Object.freeze(['Top', 'Bottom']),
    slotAriaLabels: Object.freeze(['Top half slot', 'Bottom half slot'])
  }),
  Object.freeze({
    id: 'letter-4up',
    fileSlug: 'letter-4up',
    group: PRESET_GROUPS.SHEET,
    label: 'Letter 4-up',
    shortLabel: 'Letter 4-up',
    fullName: 'Letter 4-up (8.5×11")',
    widthPx: 2550, // 8.50 in @ 300 DPI
    heightPx: 3300, // 11.00 in @ 300 DPI
    widthPt: 612, // 8.50 in @ 72 pt/in
    heightPt: 792, // 11.00 in @ 72 pt/in
    pageCssSize: 'letter',
    pageCssWidth: '8.5in',
    pageCssHeight: '11in',
    widthDimensionText: '← 8.5 INCHES →',
    heightDimensionText: '11 INCHES · 4-UP',
    aspectRatio: '8.5 / 11',
    printTitle: 'Letter 4-up Label Sheet',
    slots: 4,
    cols: 2,
    rows: 2,
    outerMarginPx: 75,
    innerGutterHalfPx: 50,
    slotOrientation: 'portrait',
    slotLabels: Object.freeze(['Q1', 'Q2', 'Q3', 'Q4']),
    slotAriaLabels: Object.freeze([
      'Quadrant 1: Top-Left',
      'Quadrant 2: Top-Right',
      'Quadrant 3: Bottom-Left',
      'Quadrant 4: Bottom-Right'
    ])
  }),
  Object.freeze({
    id: 'a4-2up',
    fileSlug: 'a4-2up',
    group: PRESET_GROUPS.SHEET,
    label: 'A4 2-up',
    shortLabel: 'A4 2-up',
    fullName: 'A4 2-up (210×297mm)',
    widthPx: 2480, // 210 mm @ 300 DPI
    heightPx: 3508, // 297 mm @ 300 DPI
    widthPt: 595.28, // 210 mm @ 72/25.4 pt/mm
    heightPt: 841.89, // 297 mm @ 72/25.4 pt/mm
    pageCssSize: 'A4',
    pageCssWidth: '210mm',
    pageCssHeight: '297mm',
    widthDimensionText: '← 210 MM →',
    heightDimensionText: '297 MM · 2-UP',
    aspectRatio: '210 / 297',
    printTitle: 'A4 2-up Label Sheet',
    slots: 2,
    cols: 1,
    rows: 2,
    outerMarginPx: 90,
    innerGutterHalfPx: 60,
    slotOrientation: 'landscape',
    slotLabels: Object.freeze(['Top', 'Bottom']),
    slotAriaLabels: Object.freeze(['Top half slot', 'Bottom half slot'])
  }),
  Object.freeze({
    id: 'a4-4up',
    fileSlug: 'a4-4up',
    group: PRESET_GROUPS.SHEET,
    label: 'A4 4-up',
    shortLabel: 'A4 4-up',
    fullName: 'A4 4-up (210×297mm)',
    widthPx: 2480, // 210 mm @ 300 DPI
    heightPx: 3508, // 297 mm @ 300 DPI
    widthPt: 595.28, // 210 mm @ 72/25.4 pt/mm
    heightPt: 841.89, // 297 mm @ 72/25.4 pt/mm
    pageCssSize: 'A4',
    pageCssWidth: '210mm',
    pageCssHeight: '297mm',
    widthDimensionText: '← 210 MM →',
    heightDimensionText: '297 MM · 4-UP',
    aspectRatio: '210 / 297',
    printTitle: 'A4 4-up Label Sheet',
    slots: 4,
    cols: 2,
    rows: 2,
    outerMarginPx: 75,
    innerGutterHalfPx: 50,
    slotOrientation: 'portrait',
    slotLabels: Object.freeze(['Q1', 'Q2', 'Q3', 'Q4']),
    slotAriaLabels: Object.freeze([
      'Quadrant 1: Top-Left',
      'Quadrant 2: Top-Right',
      'Quadrant 3: Bottom-Left',
      'Quadrant 4: Bottom-Right'
    ])
  })
]);

const PRESET_BY_ID = new Map(LABEL_PRESETS.map((preset) => [preset.id, preset]));

export function getPresetById(presetId) {
  return PRESET_BY_ID.get(presetId) || PRESET_BY_ID.get(DEFAULT_PRESET_ID);
}

export function getPresetsByGroup(group) {
  return LABEL_PRESETS.filter((preset) => preset.group === group);
}

export function isSheetPreset(preset) {
  return preset?.group === PRESET_GROUPS.SHEET;
}

/**
 * Formats download filenames as `label_{preset}_{timestamp}.png`
 * (or `label_{preset}_sheet{n}_{timestamp}.png` for multi-sheet batch exports).
 */
export function buildPresetExportFilename(
  presetOrId,
  timestamp = Date.now(),
  sheetIndex = null
) {
  const preset =
    typeof presetOrId === 'string'
      ? getPresetById(presetOrId)
      : presetOrId || getPresetById(DEFAULT_PRESET_ID);
  const slug = preset?.fileSlug || '4x6';
  const safeTs = Math.max(0, Math.floor(Number(timestamp) || Date.now()));
  if (typeof sheetIndex === 'number' && Number.isFinite(sheetIndex) && sheetIndex >= 0) {
    return `label_${slug}_sheet${Math.floor(sheetIndex) + 1}_${safeTs}.png`;
  }
  return `label_${slug}_${safeTs}.png`;
}
