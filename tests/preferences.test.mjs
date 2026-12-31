import assert from 'node:assert/strict';
import test from 'node:test';

import {
  PRINT_PREFS_STORAGE_KEY,
  DEFAULT_PRINT_PREFS,
  readPrintPreferences,
  writePrintPreferences,
  sanitizePrintPreferences,
  DEFAULT_PREFERENCES,
  LEGACY_THEME_STORAGE_KEY,
  PREFERENCES_STORAGE_KEY,
  PREFERENCES_VERSION,
  THEME_COLORS,
  TOAST_COOLDOWN_MS,
  applyThemeToDocument,
  createToastDismissalTimestamp,
  hydrateThemeFromPreferences,
  isExportToastSuppressed,
  normalizePreferenceRotation,
  readPreferences,
  writePreferences
} from '../src/utils/preferences.js';
import { FIT_MODES, THERMAL_PRESETS } from '../src/utils/labelRenderer.js';

function createMemoryStorage(initial = {}) {
  const store = new Map(Object.entries(initial));
  return {
    getItem(key) {
      return store.has(key) ? store.get(key) : null;
    },
    setItem(key, value) {
      store.set(key, String(value));
    },
    _dump() {
      return Object.fromEntries(store.entries());
    }
  };
}

function createThrowingStorage(errorMessage = 'SecurityError') {
  return {
    getItem() {
      throw new Error(errorMessage);
    },
    setItem() {
      throw new Error(errorMessage);
    }
  };
}

test('readPrintPreferences returns defaults when storage is empty or unavailable', () => {
  assert.deepEqual(readPrintPreferences(null), DEFAULT_PRINT_PREFS);
  assert.deepEqual(readPrintPreferences(createMemoryStorage()), DEFAULT_PRINT_PREFS);
});

test('writePrintPreferences and readPrintPreferences round-trip valid thermal preferences', () => {
  const storage = createMemoryStorage();
  const saved = writePrintPreferences(
    {
      fitMode: FIT_MODES.FILL,
      thermalPreset: THERMAL_PRESETS.THRESHOLD,
      marginMm: 4
    },
    storage
  );
  assert.equal(saved, true);
  assert.deepEqual(readPrintPreferences(storage), {
    fitMode: FIT_MODES.FILL,
    thermalPreset: THERMAL_PRESETS.THRESHOLD,
    marginMm: 4
  });
});

test('sanitizePrintPreferences falls back to defaults for corrupt or unknown values', () => {
  const storage = createMemoryStorage({
    [PRINT_PREFS_STORAGE_KEY]: JSON.stringify({
      fitMode: 'stretch',
      thermalPreset: 'sepia',
      marginMm: 99
    })
  });
  assert.deepEqual(readPrintPreferences(storage), DEFAULT_PRINT_PREFS);

  const corruptStorage = createMemoryStorage({
    [PRINT_PREFS_STORAGE_KEY]: '{not-valid-json'
  });
  assert.deepEqual(readPrintPreferences(corruptStorage), DEFAULT_PRINT_PREFS);

  assert.deepEqual(sanitizePrintPreferences(null), DEFAULT_PRINT_PREFS);
});

test('readPrintPreferences and writePrintPreferences handle throwing storage gracefully', () => {
  const throwingStorage = {
    getItem() {
      throw new Error('SecurityError');
    },
    setItem() {
      throw new Error('QuotaExceededError');
    }
  };

  assert.deepEqual(readPrintPreferences(throwingStorage), DEFAULT_PRINT_PREFS);
  assert.equal(
    writePrintPreferences(
      {
        fitMode: FIT_MODES.FIT,
        thermalPreset: THERMAL_PRESETS.CRISP,
        marginMm: 2
      },
      throwingStorage
    ),
    false
  );
});

test('readPreferences returns defaults when storage is missing or throws', () => {
  assert.deepEqual(readPreferences(null), DEFAULT_PREFERENCES);
  assert.deepEqual(readPreferences(undefined), DEFAULT_PREFERENCES);
  assert.deepEqual(readPreferences(createThrowingStorage()), DEFAULT_PREFERENCES);
});

test('readPreferences handles corrupted JSON, invalid types, and wrong schema versions', () => {
  const badJson = createMemoryStorage({
    [PREFERENCES_STORAGE_KEY]: '{not valid json'
  });
  assert.deepEqual(readPreferences(badJson), DEFAULT_PREFERENCES);

  const wrongVersion = createMemoryStorage({
    [PREFERENCES_STORAGE_KEY]: JSON.stringify({
      version: 99,
      theme: 'dark',
      defaultRotationDeg: 90,
      toastDismissedUntil: 999999
    })
  });
  assert.deepEqual(readPreferences(wrongVersion), DEFAULT_PREFERENCES);

  const invalidFields = createMemoryStorage({
    [PREFERENCES_STORAGE_KEY]: JSON.stringify({
      version: PREFERENCES_VERSION,
      theme: 'sepia',
      defaultRotationDeg: 45,
      toastDismissedUntil: -10
    })
  });
  assert.deepEqual(readPreferences(invalidFields), DEFAULT_PREFERENCES);
});

test('readPreferences falls back to legacy theme key when versioned theme is absent', () => {
  const legacyOnly = createMemoryStorage({
    [LEGACY_THEME_STORAGE_KEY]: 'dark'
  });
  assert.deepEqual(readPreferences(legacyOnly), {
    ...DEFAULT_PREFERENCES,
    theme: 'dark'
  });
});

test('writePreferences persists versioned JSON and round-trips cleanly', () => {
  const storage = createMemoryStorage();
  const dismissedUntil = createToastDismissalTimestamp(1_000_000);

  const first = writePreferences({ theme: 'dark' }, storage);
  assert.equal(first.ok, true);
  assert.equal(first.preferences.theme, 'dark');
  assert.equal(storage.getItem(LEGACY_THEME_STORAGE_KEY), 'dark');

  const second = writePreferences(
    { defaultRotationDeg: 90, toastDismissedUntil: dismissedUntil },
    storage
  );
  assert.equal(second.ok, true);
  assert.deepEqual(second.preferences, {
    version: PREFERENCES_VERSION,
    theme: 'dark',
    defaultRotationDeg: 90,
    toastDismissedUntil: dismissedUntil
  });

  assert.deepEqual(readPreferences(storage), second.preferences);
});

test('writePreferences fails gracefully when storage throws (e.g. private browsing / quota full)', () => {
  const result = writePreferences(
    { theme: 'dark', defaultRotationDeg: 180 },
    createThrowingStorage('QuotaExceededError')
  );
  assert.equal(result.ok, false);
  assert.deepEqual(result.preferences, {
    version: PREFERENCES_VERSION,
    theme: 'dark',
    defaultRotationDeg: 180,
    toastDismissedUntil: 0
  });
});

test('normalizePreferenceRotation accepts quarter turns and rejects non-quarter angles', () => {
  assert.equal(normalizePreferenceRotation(0), 0);
  assert.equal(normalizePreferenceRotation(90), 90);
  assert.equal(normalizePreferenceRotation(180), 180);
  assert.equal(normalizePreferenceRotation(270), 270);
  assert.equal(normalizePreferenceRotation(-90), 270);
  assert.equal(normalizePreferenceRotation(450), 90);
  assert.equal(normalizePreferenceRotation(45), 0);
  assert.equal(normalizePreferenceRotation('90'), 0);
  assert.equal(normalizePreferenceRotation(NaN), 0);
  assert.equal(normalizePreferenceRotation(null), 0);
});

test('isExportToastSuppressed enforces 24-hour cooldown window', () => {
  const now = 1_700_000_000_000;
  const dismissedUntil = createToastDismissalTimestamp(now);
  assert.equal(dismissedUntil - now, TOAST_COOLDOWN_MS);

  const prefs = { ...DEFAULT_PREFERENCES, toastDismissedUntil: dismissedUntil };
  assert.equal(isExportToastSuppressed(prefs, now + 1000), true);
  assert.equal(isExportToastSuppressed(prefs, dismissedUntil - 1), true);
  assert.equal(isExportToastSuppressed(prefs, dismissedUntil), false);
  assert.equal(isExportToastSuppressed(DEFAULT_PREFERENCES, now), false);
});

test('applyThemeToDocument and hydrateThemeFromPreferences update data-theme and theme-color', () => {
  const htmlAttrs = { 'data-theme': 'light' };
  const metaAttrs = { content: THEME_COLORS.light };
  const doc = {
    documentElement: {
      setAttribute(name, value) {
        htmlAttrs[name] = value;
      }
    },
    querySelector(selector) {
      if (selector === 'meta[name="theme-color"]') {
        return {
          setAttribute(name, value) {
            metaAttrs[name] = value;
          }
        };
      }
      return null;
    }
  };

  applyThemeToDocument('dark', doc);
  assert.equal(htmlAttrs['data-theme'], 'dark');
  assert.equal(metaAttrs.content, THEME_COLORS.dark);

  const storage = createMemoryStorage();
  writePreferences({ theme: 'light' }, storage);
  const hydrated = hydrateThemeFromPreferences(storage, doc, {
    matchMedia: () => ({ matches: true })
  });
  assert.equal(hydrated, 'light');
  assert.equal(htmlAttrs['data-theme'], 'light');
  assert.equal(metaAttrs.content, THEME_COLORS.light);
});
