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

export const PREFERENCES_STORAGE_KEY = 'crop-this-label-preferences';
export const LEGACY_THEME_STORAGE_KEY = 'crop-this-label-theme';
export const PREFERENCES_VERSION = 1;
export const TOAST_COOLDOWN_MS = 24 * 60 * 60 * 1000;

export const VALID_ROTATIONS = Object.freeze([0, 90, 180, 270]);

export const THEME_COLORS = Object.freeze({
  light: '#f9f8f7',
  dark: '#1a1919'
});

export const DEFAULT_PREFERENCES = Object.freeze({
  version: PREFERENCES_VERSION,
  theme: null,
  defaultRotationDeg: 0,
  toastDismissedUntil: 0
});

function getDefaultStorage() {
  try {
    return typeof globalThis !== 'undefined' ? globalThis.localStorage : null;
  } catch {
    return null;
  }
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

export function normalizeThemePreference(value) {
  return value === 'light' || value === 'dark' ? value : null;
}

export function normalizePreferenceRotation(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return 0;
  }
  const normalized = ((Math.trunc(value) % 360) + 360) % 360;
  return VALID_ROTATIONS.includes(normalized) ? normalized : 0;
}

function normalizeTimestamp(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    return 0;
  }
  return Math.trunc(value);
}

function readLegacyTheme(storage) {
  if (!storage || typeof storage.getItem !== 'function') {
    return null;
  }
  try {
    return normalizeThemePreference(storage.getItem(LEGACY_THEME_STORAGE_KEY));
  } catch {
    return null;
  }
}

export function readPreferences(storage = getDefaultStorage()) {
  const base = { ...DEFAULT_PREFERENCES };
  if (!storage || typeof storage.getItem !== 'function') {
    return base;
  }

  let parsed = null;
  try {
    const raw = storage.getItem(PREFERENCES_STORAGE_KEY);
    if (typeof raw === 'string' && raw.length > 0) {
      parsed = JSON.parse(raw);
    }
  } catch {
    parsed = null;
  }

  if (
    parsed &&
    typeof parsed === 'object' &&
    !Array.isArray(parsed) &&
    parsed.version === PREFERENCES_VERSION
  ) {
    base.theme = normalizeThemePreference(parsed.theme);
    base.defaultRotationDeg = normalizePreferenceRotation(
      parsed.defaultRotationDeg
    );
    base.toastDismissedUntil = normalizeTimestamp(parsed.toastDismissedUntil);
  }

  if (base.theme === null) {
    base.theme = readLegacyTheme(storage);
  }

  return base;
}

export function writePreferences(patch = {}, storage = getDefaultStorage()) {
  const current = readPreferences(storage);
  const next = {
    version: PREFERENCES_VERSION,
    theme:
      patch && Object.prototype.hasOwnProperty.call(patch, 'theme')
        ? normalizeThemePreference(patch.theme)
        : current.theme,
    defaultRotationDeg:
      patch && Object.prototype.hasOwnProperty.call(patch, 'defaultRotationDeg')
        ? normalizePreferenceRotation(patch.defaultRotationDeg)
        : current.defaultRotationDeg,
    toastDismissedUntil:
      patch && Object.prototype.hasOwnProperty.call(patch, 'toastDismissedUntil')
        ? normalizeTimestamp(patch.toastDismissedUntil)
        : current.toastDismissedUntil
  };

  if (!storage || typeof storage.setItem !== 'function') {
    return { ok: false, preferences: next };
  }

  try {
    storage.setItem(PREFERENCES_STORAGE_KEY, JSON.stringify(next));
    if (next.theme === 'light' || next.theme === 'dark') {
      try {
        storage.setItem(LEGACY_THEME_STORAGE_KEY, next.theme);
      } catch {
        // Ignore legacy key mirror failure when primary payload succeeded.
      }
    }
    return { ok: true, preferences: next };
  } catch {
    return { ok: false, preferences: next };
  }
}

export function isExportToastSuppressed(preferences, now = Date.now()) {
  const dismissedUntil = normalizeTimestamp(preferences?.toastDismissedUntil);
  return dismissedUntil > now;
}

export function createToastDismissalTimestamp(now = Date.now()) {
  return Math.trunc(now) + TOAST_COOLDOWN_MS;
}

export function applyThemeToDocument(
  theme,
  doc = typeof document !== 'undefined' ? document : null
) {
  const resolved = theme === 'dark' ? 'dark' : 'light';
  if (!doc) return resolved;

  if (doc.documentElement && typeof doc.documentElement.setAttribute === 'function') {
    doc.documentElement.setAttribute('data-theme', resolved);
  }
  if (typeof doc.querySelector === 'function') {
    const metaThemeColor = doc.querySelector('meta[name="theme-color"]');
    if (metaThemeColor && typeof metaThemeColor.setAttribute === 'function') {
      metaThemeColor.setAttribute('content', THEME_COLORS[resolved]);
    }
  }
  return resolved;
}

export function hydrateThemeFromPreferences(
  storage = getDefaultStorage(),
  doc = typeof document !== 'undefined' ? document : null,
  win = typeof window !== 'undefined' ? window : null
) {
  const prefs = readPreferences(storage);
  let theme = prefs.theme;

  if (!theme && win && typeof win.matchMedia === 'function') {
    try {
      if (win.matchMedia('(prefers-color-scheme: dark)').matches) {
        theme = 'dark';
      }
    } catch {
      // Ignore matchMedia errors if unavailable.
    }
  }

  return applyThemeToDocument(theme === 'dark' ? 'dark' : 'light', doc);
}
