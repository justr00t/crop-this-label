import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { PRINT_ACTIVE_ATTR, waitForImageReady } from '../src/utils/printSheet.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

test('waitForImageReady returns false when image element or src is missing', async () => {
  assert.equal(await waitForImageReady(null), false);
  assert.equal(await waitForImageReady(undefined), false);
  assert.equal(await waitForImageReady({ src: '' }), false);
});

test('waitForImageReady awaits decode() for an already-complete image', async () => {
  let decoded = false;
  const img = {
    src: 'blob:https://cropthislabel.com/label-1',
    complete: true,
    naturalWidth: 1200,
    async decode() {
      decoded = true;
    }
  };

  assert.equal(await waitForImageReady(img), true);
  assert.equal(decoded, true);
});

test('waitForImageReady waits for load event then decodes when image is not yet complete', async () => {
  const listeners = new Map();
  let decoded = false;
  const img = {
    src: 'blob:https://cropthislabel.com/label-2',
    complete: false,
    naturalWidth: 0,
    addEventListener(type, fn) {
      listeners.set(type, fn);
    },
    removeEventListener(type) {
      listeners.delete(type);
    },
    async decode() {
      decoded = true;
    }
  };

  const pending = waitForImageReady(img);
  assert.ok(listeners.has('load'), 'Should attach load listener');
  assert.ok(listeners.has('error'), 'Should attach error listener');

  img.complete = true;
  img.naturalWidth = 1200;
  listeners.get('load')();

  assert.equal(await pending, true);
  assert.equal(decoded, true);
  assert.equal(listeners.size, 0, 'Should clean up listeners after load');
});

test('waitForImageReady returns false when image errors or has naturalWidth === 0', async () => {
  const listeners = new Map();
  const erroredImg = {
    src: 'blob:https://cropthislabel.com/broken',
    complete: false,
    naturalWidth: 0,
    addEventListener(type, fn) {
      listeners.set(type, fn);
    },
    removeEventListener(type) {
      listeners.delete(type);
    }
  };

  const pending = waitForImageReady(erroredImg);
  listeners.get('error')();
  assert.equal(await pending, false);

  const emptyImg = {
    src: 'blob:https://cropthislabel.com/empty',
    complete: true,
    naturalWidth: 0
  };
  assert.equal(await waitForImageReady(emptyImg), false);
});

test('waitForImageReady tolerates decode() rejection when image already has naturalWidth > 0', async () => {
  const img = {
    src: 'blob:https://cropthislabel.com/label-3',
    complete: true,
    naturalWidth: 1200,
    async decode() {
      throw new Error('EncodingError');
    }
  };

  assert.equal(await waitForImageReady(img), true);
});

test('App.jsx prints in the same document without window.open, alert, or popup timers', () => {
  const appSource = fs.readFileSync(path.join(repoRoot, 'src/App.jsx'), 'utf8');

  assert.doesNotMatch(appSource, /window\.open\s*\(/);
  assert.doesNotMatch(appSource, /alert\s*\(/);
  assert.doesNotMatch(appSource, /buildPrintDocumentHtml/);
  assert.doesNotMatch(appSource, /pw\.close\s*\(/);

  assert.match(appSource, /window\.print\s*\(\s*\)/);
  assert.match(appSource, /addEventListener\(\s*'afterprint'/);
  assert.match(appSource, /removeAttribute\(\s*PRINT_ACTIVE_ATTR\s*\)/);
  assert.match(appSource, /setAttribute\(\s*PRINT_ACTIVE_ATTR,\s*'true'\s*\)/);
  assert.match(appSource, /className="print-sheet"/);
  assert.match(appSource, /className="print-sheet-img"/);
  assert.equal(PRINT_ACTIVE_ATTR, 'data-printing');
});

test('App.css hides .print-sheet on screen and configures 4in x 6in @media print sheet', () => {
  const appCss = fs.readFileSync(path.join(repoRoot, 'src/App.css'), 'utf8');

  assert.match(appCss, /\.print-sheet\s*\{\s*display:\s*none;\s*\}/);
  assert.match(appCss, /@media print\s*\{/);

  const printBlock = appCss.slice(appCss.indexOf('@media print'));
  assert.match(printBlock, /@page\s*\{[\s\S]*?size:\s*4in 6in;[\s\S]*?margin:\s*0;/);
  assert.match(
    printBlock,
    /html,\s*body,\s*#root\s*\{[\s\S]*?color-scheme:\s*light;[\s\S]*?background:\s*var\(--label-paper\);[\s\S]*?background-color:\s*var\(--label-paper\);[\s\S]*?color:\s*var\(--label-ink\);[\s\S]*?print-color-adjust:\s*exact;[\s\S]*?-webkit-print-color-adjust:\s*exact;/
  );
  assert.match(printBlock, /\.workbench-page/);
  assert.match(printBlock, /\.crop-modal-backdrop/);
  assert.match(printBlock, /\.global-drop-overlay/);
  assert.match(printBlock, /section\.seo-guide/);
  assert.match(printBlock, /footer\.app-footer/);
  assert.match(printBlock, /\.print-sheet\s*\{[\s\S]*?background:\s*var\(--label-paper\);/);
  assert.match(printBlock, /\.print-page\s*\{[\s\S]*?background:\s*var\(--label-paper\);/);
  assert.doesNotMatch(printBlock, /background(?:-color)?:\s*transparent/);
  assert.match(printBlock, /\.print-sheet-img\s*\{[\s\S]*?object-fit:\s*contain;/);
  assert.match(printBlock, /\.print-sheet-img\s*\{[\s\S]*?image-rendering:\s*crisp-edges;/);
  assert.match(printBlock, /\.print-sheet-img\s*\{[\s\S]*?print-color-adjust:\s*exact;/);
  assert.match(printBlock, /\.print-sheet-img\s*\{[\s\S]*?-webkit-print-color-adjust:\s*exact;/);
  assert.match(printBlock, /\.print-sheet-img\s*\{[\s\S]*?background:\s*var\(--label-paper\);/);
  assert.match(printBlock, /\.print-sheet-img\s*\{[\s\S]*?border:\s*0;/);
  assert.match(printBlock, /\.print-sheet-img\s*\{[\s\S]*?box-shadow:\s*none;/);

  // Respect zero raw hex/rgb literal convention in src/App.css
  assert.doesNotMatch(printBlock, /#[0-9a-fA-F]{3,8}\b|rgb\(|rgba\(/);
});
