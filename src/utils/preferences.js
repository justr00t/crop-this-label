import {
  FIT_MODES,
  MARGIN_OPTIONS_MM,
  THERMAL_PRESETS
} from './labelRenderer.js';

export const PRINT_PREFS_STORAGE_KEY = 'crop-this-label-print-prefs';

export const DEFAULT_PRINT_PREFS = Object.freeze({
  fitMode: FIT_MODES.FIT,
  thermalPreset: THERMAL_PRESETS.ORIGINAL,
  marginMm: 0
});

const VALID_FIT_MODES = new Set(Object.values(FIT_MODES));
const VALID_THERMAL_PRESETS = new Set(Object.values(THERMAL_PRESETS));
const VALID_MARGINS = new Set(MARGIN_OPTIONS_MM);

function getDefaultStorage() {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    // Ignore restricted storage access.
  }
  return null;
}

export function sanitizePrintPreferences(raw) {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_PRINT_PREFS };
  }
  const fitMode = VALID_FIT_MODES.has(raw.fitMode)
    ? raw.fitMode
    : DEFAULT_PRINT_PREFS.fitMode;
  const thermalPreset = VALID_THERMAL_PRESETS.has(raw.thermalPreset)
    ? raw.thermalPreset
    : DEFAULT_PRINT_PREFS.thermalPreset;
  const parsedMargin = Number(raw.marginMm);
  const marginMm = VALID_MARGINS.has(parsedMargin)
    ? parsedMargin
    : DEFAULT_PRINT_PREFS.marginMm;

  return { fitMode, thermalPreset, marginMm };
}

export function readPrintPreferences(storage = getDefaultStorage()) {
  if (!storage || typeof storage.getItem !== 'function') {
    return { ...DEFAULT_PRINT_PREFS };
  }
  try {
    const raw = storage.getItem(PRINT_PREFS_STORAGE_KEY);
    if (!raw) {
      return { ...DEFAULT_PRINT_PREFS };
    }
    const parsed = JSON.parse(raw);
    return sanitizePrintPreferences(parsed);
  } catch {
    return { ...DEFAULT_PRINT_PREFS };
  }
}

export function writePrintPreferences(prefs, storage = getDefaultStorage()) {
  if (!storage || typeof storage.setItem !== 'function') {
    return false;
  }
  try {
    const sanitized = sanitizePrintPreferences(prefs);
    storage.setItem(PRINT_PREFS_STORAGE_KEY, JSON.stringify(sanitized));
    return true;
  } catch {
    return false;
  }
}
