(function () {
  var PREFS_STORAGE_KEY = 'crop-this-label-preferences';
  var LEGACY_STORAGE_KEY = 'crop-this-label-theme';
  var THEME_COLORS = {
    light: '#f9f8f7',
    dark: '#1a1919',
  };

  var theme = null;
  try {
    var rawPrefs = window.localStorage.getItem(PREFS_STORAGE_KEY);
    if (rawPrefs) {
      var parsed = JSON.parse(rawPrefs);
      if (
        parsed &&
        parsed.version === 1 &&
        (parsed.theme === 'light' || parsed.theme === 'dark')
      ) {
        theme = parsed.theme;
      }
    }
    if (!theme) {
      var saved = window.localStorage.getItem(LEGACY_STORAGE_KEY);
      if (saved === 'light' || saved === 'dark') {
        theme = saved;
      }
    }
  } catch {
    // Ignore storage access errors in restricted browsing contexts.
  }

  if (!theme) {
    try {
      if (
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-color-scheme: dark)').matches
      ) {
        theme = 'dark';
      }
    } catch {
      // Ignore matchMedia errors if unavailable.
    }
  }

  if (theme !== 'dark') {
    theme = 'light';
  }

  document.documentElement.setAttribute('data-theme', theme);
  var metaThemeColor = document.querySelector('meta[name="theme-color"]');
  if (metaThemeColor) {
    metaThemeColor.setAttribute('content', THEME_COLORS[theme]);
  }
})();
