import assert from 'node:assert/strict';
import test from 'node:test';

import {
  PRINT_PREFS_STORAGE_KEY,
  DEFAULT_PRINT_PREFS,
  readPrintPreferences,
  writePrintPreferences,
  sanitizePrintPreferences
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
