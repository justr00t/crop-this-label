import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { getDropzoneSubcopy } from '../src/utils/platformCopy.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

test('getDropzoneSubcopy returns touch copy on coarse/no-hover devices', () => {
  const result = getDropzoneSubcopy({
    matchMedia: (query) => ({
      matches: query === '(hover: none) and (pointer: coarse)'
    }),
    navigator: {
      userAgentData: { platform: 'macOS' },
      platform: 'MacIntel'
    }
  });
  assert.equal(result, 'Tap to choose a file');
});

test('getDropzoneSubcopy returns Cmd+V copy on macOS desktops', () => {
  const noTouch = { matchMedia: () => ({ matches: false }) };

  assert.equal(
    getDropzoneSubcopy({
      ...noTouch,
      navigator: { userAgentData: { platform: 'macOS' } }
    }),
    'Click to browse or press Cmd+V to paste'
  );

  assert.equal(
    getDropzoneSubcopy({
      ...noTouch,
      navigator: { platform: 'MacIntel' }
    }),
    'Click to browse or press Cmd+V to paste'
  );

  assert.equal(
    getDropzoneSubcopy({
      ...noTouch,
      navigator: {
        userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)'
      }
    }),
    'Click to browse or press Cmd+V to paste'
  );
});

test('getDropzoneSubcopy returns Ctrl+V copy on Windows/Linux and when browser APIs are unavailable', () => {
  const noTouch = { matchMedia: () => ({ matches: false }) };

  assert.equal(
    getDropzoneSubcopy({
      ...noTouch,
      navigator: { userAgentData: { platform: 'Windows' } }
    }),
    'Click to browse or press Ctrl+V to paste'
  );

  assert.equal(
    getDropzoneSubcopy({
      ...noTouch,
      navigator: { platform: 'Linux x86_64' }
    }),
    'Click to browse or press Ctrl+V to paste'
  );

  assert.equal(
    getDropzoneSubcopy({ matchMedia: undefined, navigator: undefined }),
    'Click to browse or press Ctrl+V to paste'
  );
});

test('App.jsx renders upfront privacy badge, accurate auto-oriented summary, and top confidence score', () => {
  const appSource = fs.readFileSync(path.join(repoRoot, 'src/App.jsx'), 'utf8');

  assert.match(appSource, /<span className="wasm-pill">/);
  assert.match(appSource, /<ShieldCheck[^>]*aria-hidden="true"[^>]*\/>/);
  assert.match(
    appSource,
    /Local Processing · Files never leave your browser/
  );
  assert.match(
    appSource,
    /Cropped, auto-oriented, and sized for a 4×6 thermal printer\./
  );
  assert.doesNotMatch(
    appSource,
    /Cropped, straightened, and sized for a 4×6 thermal printer\./
  );
  assert.match(
    appSource,
    /`Best Match · \$\{Math\.round\(cand\.confidence \* 100\)\}%`/
  );
});

test('FileDropzone.jsx deduplicates format tags and removes [CTRL+V PASTE]', () => {
  const dropzoneSource = fs.readFileSync(
    path.join(repoRoot, 'src/components/FileDropzone.jsx'),
    'utf8'
  );

  assert.match(dropzoneSource, /getDropzoneSubcopy\(\)/);
  assert.match(dropzoneSource, /<li>\[PDF MULTI-PAGE\]<\/li>/);
  assert.match(dropzoneSource, /<li>\[PNG\]<\/li>/);
  assert.match(dropzoneSource, /<li>\[JPG\]<\/li>/);
  assert.match(dropzoneSource, /<li>\[WEBP\]<\/li>/);
  assert.doesNotMatch(dropzoneSource, /\[CTRL\+V PASTE\]/);
});
