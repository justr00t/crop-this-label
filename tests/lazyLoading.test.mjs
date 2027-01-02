import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

test('src/App.jsx has no static top-level imports of pdfjs-dist, secondary modals, or sampleCarrierSheet', () => {
  const appSource = fs.readFileSync(path.join(repoRoot, 'src/App.jsx'), 'utf8');

  assert.doesNotMatch(
    appSource,
    /^\s*import\s+[\s\S]*?from\s+['"]pdfjs-dist[^'"]*['"]/m,
    'src/App.jsx must not statically import pdfjs-dist at top level'
  );
  assert.doesNotMatch(
    appSource,
    /^\s*import\s+[\s\S]*?from\s+['"]\.\/components\/ManualCropModal['"]/m,
    'src/App.jsx must lazy-load ManualCropModal'
  );
  assert.doesNotMatch(
    appSource,
    /^\s*import\s+[\s\S]*?from\s+['"]\.\/components\/PrinterGuideDrawer['"]/m,
    'src/App.jsx must lazy-load PrinterGuideDrawer'
  );
  assert.doesNotMatch(
    appSource,
    /^\s*import\s+[\s\S]*?from\s+['"]\.\/utils\/sampleCarrierSheet['"]/m,
    'src/App.jsx must dynamically import sampleCarrierSheet on demand'
  );

  assert.match(
    appSource,
    /import\('pdfjs-dist\/build\/pdf\.mjs'\)/,
    'src/App.jsx must dynamically import pdfjs-dist/build/pdf.mjs'
  );
  assert.match(
    appSource,
    /import\('pdfjs-dist\/build\/pdf\.worker\.min\.mjs\?url'\)/,
    'src/App.jsx must dynamically import pdfjs-dist worker URL'
  );
  assert.match(
    appSource,
    /if\s*\(status !== 'ready'\)\s*return undefined;[\s\S]*?requestIdleCallback\(prefetchPdfJs/,
    'src/App.jsx must gate pdfjs-dist idle prefetching on status === ready'
  );
});

test('src/utils/pdfExport.js has no static top-level import of pdf-lib and loads it dynamically', () => {
  const pdfExportSource = fs.readFileSync(
    path.join(repoRoot, 'src/utils/pdfExport.js'),
    'utf8'
  );

  assert.doesNotMatch(
    pdfExportSource,
    /^\s*import\s+[\s\S]*?from\s+['"]pdf-lib['"]/m,
    'src/utils/pdfExport.js must not statically import pdf-lib at top level'
  );
  assert.match(
    pdfExportSource,
    /import\('pdf-lib'\)/,
    'src/utils/pdfExport.js must dynamically import pdf-lib'
  );
});
