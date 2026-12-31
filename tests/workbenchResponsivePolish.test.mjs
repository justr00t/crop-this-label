import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

const appCss = fs.readFileSync(path.join(repoRoot, 'src/App.css'), 'utf8');
const indexCss = fs.readFileSync(path.join(repoRoot, 'src/index.css'), 'utf8');
const appJsx = fs.readFileSync(path.join(repoRoot, 'src/App.jsx'), 'utf8');
const dropzoneJsx = fs.readFileSync(
  path.join(repoRoot, 'src/components/FileDropzone.jsx'),
  'utf8'
);
const sectionJsx = fs.readFileSync(
  path.join(repoRoot, 'src/components/WorkbenchSection.jsx'),
  'utf8'
);

test('stage preview uses fluid viewport-scaled 2/3 aspect-ratio frame capped at 340px', () => {
  assert.doesNotMatch(appCss, /\.label-sheet-frame\s*\{[^}]*width:\s*340px/);
  assert.doesNotMatch(appCss, /\.label-sheet-frame\s*\{[^}]*min-height:\s*500px/);
  assert.match(
    appCss,
    /--stage-frame-width:\s*min\(100%,\s*clamp\([^;]*340px\)\);/,
    'Stage workspace must compute a fluid viewport-scaled frame width capped at 340px'
  );
  assert.match(
    appCss,
    /\.label-sheet-frame\s*\{[^}]*aspect-ratio:\s*2\s*\/\s*3;/,
    '.label-sheet-frame must preserve 2 / 3 aspect ratio'
  );
});

test('mobile media query reorders Step 2 above Step 1 only during processing and success', () => {
  const mobileBlock = indexCss.match(/@media\s*\(max-width:\s*900px\)\s*\{[\s\S]*?\n\}/);
  assert.ok(mobileBlock, 'Expected @media (max-width: 900px) block in src/index.css');
  assert.match(
    mobileBlock[0],
    /\.workbench-page\[data-state="processing"\]\s+section\.zone-stage,\s*\.workbench-page\[data-state="success"\]\s+section\.zone-stage\s*\{\s*order:\s*-1;/,
    'Step 2 must reorder above Step 1 only in processing and success states at <= 900px'
  );
});

test('stage-controls-bar uses single-row desktop layout and two-row mobile grid', () => {
  assert.match(appCss, /\.stage-controls-bar\s*\{[^}]*flex-wrap:\s*nowrap;/);
  assert.match(appCss, /\.transform-group\s*\{[^}]*grid-template-columns:\s*repeat\(3,\s*minmax\(0,\s*1fr\)\);/);
  assert.match(appCss, /\.export-group\s*\{[^}]*grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\);/);
});

test('FileDropzone renders spinning Loader2 during loading and respects reduced motion', () => {
  assert.match(dropzoneJsx, /import\s*\{[^}]*\bLoader2\b[^}]*\}\s*from\s*'lucide-react'/);
  assert.match(dropzoneJsx, /<Loader2\s+size=\{28\}\s+className="icon-spin"\s+aria-hidden="true"\s*\/>/);
  assert.match(appCss, /\.icon-spin\s*\{[^}]*animation:/);
  assert.match(
    appCss,
    /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{[\s\S]*?\.icon-spin\s*\{[^}]*animation:\s*none;/
  );
});

test('button.kraft-btn-primary defines :disabled styling and guards hover/active states', () => {
  assert.match(indexCss, /button\.kraft-btn-primary:hover:not\(:disabled\)/);
  assert.match(indexCss, /button\.kraft-btn-primary:active:not\(:disabled\)/);
  assert.match(
    indexCss,
    /button\.kraft-btn-primary:disabled\s*\{[^}]*opacity:\s*0\.55;[^}]*cursor:\s*not-allowed;[^}]*transform:\s*none;[^}]*box-shadow:\s*none;/
  );
});

test('.sheet-bbox-rect uses non-scaling-stroke for consistent screen-space dashes', () => {
  assert.match(
    appCss,
    /\.sheet-bbox-rect\s*\{[^}]*vector-effect:\s*non-scaling-stroke;/
  );
});

test('Step 1 header metadata truncates long filenames with ellipsis and exposes title attribute', () => {
  assert.match(
    indexCss,
    /\.zone-header\s+\.zone-meta\s*\{[^}]*min-width:\s*0;[^}]*overflow:\s*hidden;[^}]*text-overflow:\s*ellipsis;[^}]*white-space:\s*nowrap;/
  );
  assert.match(sectionJsx, /<span className="zone-meta" title=\{metaTitle\}>/);
  assert.match(appJsx, /titleId="zoneIntakeTitle"[\s\S]*?meta=\{sourceFileName\}[\s\S]*?metaTitle=\{sourceFileName\}/);
});

test('CSS preserves Kraft Press token discipline with zero raw color literals in component styles', () => {
  const hexOrRgbPattern = /#[0-9a-fA-F]{3,8}\b|\brgba?\s*\(/;
  assert.doesNotMatch(appCss, hexOrRgbPattern, 'src/App.css must not contain raw color literals');

  const marker = 'Zero raw hex/rgb values below this line';
  const markerIdx = indexCss.indexOf(marker);
  assert.ok(markerIdx !== -1, 'Expected token discipline boundary comment in src/index.css');
  const indexBelowTokens = indexCss.slice(markerIdx);
  assert.doesNotMatch(
    indexBelowTokens,
    hexOrRgbPattern,
    'src/index.css must not contain raw color literals below the token definitions'
  );
});
