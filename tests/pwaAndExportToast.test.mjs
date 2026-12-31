import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

function readPngDimensions(filePath) {
  const buf = fs.readFileSync(filePath);
  const pngSignature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  assert.equal(
    buf.subarray(0, 8).equals(pngSignature),
    true,
    `${path.basename(filePath)} must be a valid PNG file`
  );
  return {
    width: buf.readUInt32BE(16),
    height: buf.readUInt32BE(20)
  };
}

test('public/manifest.webmanifest contains valid Kraft Press PWA fields and PNG icons', () => {
  const manifestPath = path.join(repoRoot, 'public/manifest.webmanifest');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));

  assert.equal(manifest.name, 'Crop This Label');
  assert.ok(typeof manifest.short_name === 'string' && manifest.short_name.length > 0);
  assert.equal(manifest.display, 'standalone');
  assert.equal(manifest.start_url, '/');
  assert.equal(manifest.theme_color, '#f4f2ef');
  assert.equal(manifest.background_color, '#fdfdfc');

  assert.ok(Array.isArray(manifest.icons), 'manifest.icons must be an array');
  const sizes = new Set(manifest.icons.map((icon) => icon.sizes));
  assert.ok(sizes.has('192x192'), 'manifest must include a 192x192 PNG icon');
  assert.ok(sizes.has('512x512'), 'manifest must include a 512x512 PNG icon');

  for (const icon of manifest.icons) {
    assert.equal(icon.type, 'image/png');
    const relPath = icon.src.replace(/^\/+/, '');
    const iconFile = path.join(repoRoot, 'public', relPath);
    assert.ok(fs.existsSync(iconFile), `Icon file ${relPath} must exist in public/`);
    const [expectedW, expectedH] = icon.sizes.split('x').map(Number);
    const dims = readPngDimensions(iconFile);
    assert.deepEqual(dims, { width: expectedW, height: expectedH });
  }
});

test('public/apple-touch-icon.png is a valid 180x180 PNG and index.html links manifest and icon', () => {
  const appleIconPath = path.join(repoRoot, 'public/apple-touch-icon.png');
  assert.ok(fs.existsSync(appleIconPath), 'public/apple-touch-icon.png must exist');
  assert.deepEqual(readPngDimensions(appleIconPath), { width: 180, height: 180 });

  const indexHtml = fs.readFileSync(path.join(repoRoot, 'index.html'), 'utf8');
  assert.match(indexHtml, /<link rel="manifest" href="\/manifest\.webmanifest" \/>/);
  assert.match(
    indexHtml,
    /<link rel="apple-touch-icon" sizes="180x180" href="\/apple-touch-icon\.png" \/>/
  );
});

test('src/main.jsx hydrates theme preferences before first render', () => {
  const mainJsx = fs.readFileSync(path.join(repoRoot, 'src/main.jsx'), 'utf8');
  const hydrateIdx = mainJsx.indexOf('hydrateThemeFromPreferences()');
  const renderIdx = mainJsx.indexOf('createRoot(');
  assert.ok(hydrateIdx !== -1, 'src/main.jsx must call hydrateThemeFromPreferences()');
  assert.ok(renderIdx !== -1 && hydrateIdx < renderIdx, 'Theme hydration must occur before createRoot()');
});

test('ExportToast component meets accessibility and Kraft Press requirements', () => {
  const toastJsx = fs.readFileSync(
    path.join(repoRoot, 'src/components/ExportToast.jsx'),
    'utf8'
  );
  assert.match(toastJsx, /role="status"/);
  assert.match(toastJsx, /aria-live="polite"/);
  assert.match(toastJsx, /target="_blank"/);
  assert.match(toastJsx, /rel="noopener noreferrer"/);
  assert.match(toastJsx, /<button[\s\S]*type="button"[\s\S]*onClick=\{onDismiss\}/);

  const appCss = fs.readFileSync(path.join(repoRoot, 'src/App.css'), 'utf8');
  assert.match(appCss, /\.export-toast\s*\{[\s\S]*?var\(--surface\)/);
  assert.match(appCss, /\.export-toast\s*\{[\s\S]*?var\(--neutral-12\)/);
  assert.match(appCss, /\.export-toast\s*\{[\s\S]*?var\(--accent-9\)/);
  assert.match(appCss, /\.export-toast\s*\{[\s\S]*?var\(--radius-ui\)/);
  assert.match(appCss, /\.export-toast\s*\{[\s\S]*?var\(--shadow-ui\)/);
});

test('App.jsx wires ExportToast after print and download and persists default rotation', () => {
  const appJsx = fs.readFileSync(path.join(repoRoot, 'src/App.jsx'), 'utf8');
  assert.match(appJsx, /<ExportToast[\s\S]*coffeeUrl=\{COFFEE_URL\}[\s\S]*onDismiss=\{dismissExportToast\}/);
  assert.match(appJsx, /triggerExportToast\('print'/);
  assert.match(appJsx, /triggerExportToast\('download'/);
  assert.match(appJsx, /writePreferences\(\{\s*defaultRotationDeg:\s*nextRotation\s*\}\)/);
  assert.match(appJsx, /writePreferences\(\{\s*defaultRotationDeg:\s*0\s*\}\)/);
});
