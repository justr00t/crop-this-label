import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

const themeInitScript = fs.readFileSync(
  path.join(repoRoot, 'public/theme-init.js'),
  'utf8'
);

function runThemeInit({ savedTheme = null, storageThrows = false, darkOs = false, hasMatchMedia = true } = {}) {
  const htmlAttrs = { 'data-theme': 'light' };
  const metaAttrs = { content: '#f9f8f7' };

  const localStorage = {
    getItem(key) {
      if (storageThrows) {
        throw new Error('SecurityError');
      }
      return key === 'crop-this-label-theme' ? savedTheme : null;
    },
  };

  const windowObj = {
    localStorage,
    ...(hasMatchMedia
      ? {
          matchMedia(query) {
            return {
              media: query,
              matches: query === '(prefers-color-scheme: dark)' ? darkOs : false,
            };
          },
        }
      : {}),
  };

  const documentObj = {
    documentElement: {
      setAttribute(name, value) {
        htmlAttrs[name] = value;
      },
      getAttribute(name) {
        return htmlAttrs[name] ?? null;
      },
    },
    querySelector(selector) {
      if (selector === 'meta[name="theme-color"]') {
        return {
          setAttribute(name, value) {
            metaAttrs[name] = value;
          },
          getAttribute(name) {
            return metaAttrs[name] ?? null;
          },
        };
      }
      return null;
    },
  };

  const sandbox = { window: windowObj, document: documentObj };
  vm.runInNewContext(themeInitScript, sandbox);

  return {
    dataTheme: htmlAttrs['data-theme'],
    themeColor: metaAttrs.content,
  };
}

test('theme-init.js applies saved theme over OS preference', () => {
  assert.deepEqual(runThemeInit({ savedTheme: 'dark', darkOs: false }), {
    dataTheme: 'dark',
    themeColor: '#1a1919',
  });

  assert.deepEqual(runThemeInit({ savedTheme: 'light', darkOs: true }), {
    dataTheme: 'light',
    themeColor: '#f9f8f7',
  });
});

test('theme-init.js falls back to OS prefers-color-scheme when no saved preference exists', () => {
  assert.deepEqual(runThemeInit({ savedTheme: null, darkOs: true }), {
    dataTheme: 'dark',
    themeColor: '#1a1919',
  });

  assert.deepEqual(runThemeInit({ savedTheme: null, darkOs: false }), {
    dataTheme: 'light',
    themeColor: '#f9f8f7',
  });
});

test('theme-init.js ignores corrupt storage values and handles restricted storage gracefully', () => {
  assert.deepEqual(runThemeInit({ savedTheme: 'sepia', darkOs: true }), {
    dataTheme: 'dark',
    themeColor: '#1a1919',
  });

  assert.deepEqual(runThemeInit({ storageThrows: true, darkOs: true }), {
    dataTheme: 'dark',
    themeColor: '#1a1919',
  });

  assert.deepEqual(runThemeInit({ storageThrows: true, hasMatchMedia: false }), {
    dataTheme: 'light',
    themeColor: '#f9f8f7',
  });
});

test('index.html sets #f9f8f7 theme-color, keeps light no-JS fallback, and loads external theme-init.js', () => {
  const indexHtml = fs.readFileSync(path.join(repoRoot, 'index.html'), 'utf8');

  assert.match(indexHtml, /<html[^>]*data-theme="light"/);
  assert.match(
    indexHtml,
    /<meta name="theme-color" content="#f9f8f7" \/>\s*<script src="\/theme-init\.js"><\/script>/
  );
  // Ensure no inline executable JS scripts were introduced (CSP forbids unsafe-inline)
  const inlineScriptMatches = [...indexHtml.matchAll(/<script(?![^>]*\bsrc=)(?![^>]*type="application\/ld\+json")[^>]*>/gi)];
  assert.equal(inlineScriptMatches.length, 0, 'index.html must not contain inline executable scripts');
});
