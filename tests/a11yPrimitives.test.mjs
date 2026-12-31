import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { buildPrintDocumentHtml } from '../src/utils/printDocument.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

test('buildPrintDocumentHtml emits doctype, html lang="en" fallback, and utf-8 charset', () => {
  const html = buildPrintDocumentHtml();
  assert.ok(
    html.startsWith('<!doctype html><html lang="en">'),
    `Expected html to start with doctype and lang="en", got: ${html.slice(0, 60)}`
  );
  assert.match(html, /<meta charset="utf-8">/i);
  assert.match(html, /<title>Crop This Label · 4×6 Thermal Print Stage<\/title>/);
  assert.match(html, /<body><\/body><\/html>$/);
});

test('buildPrintDocumentHtml inherits provided lang and falls back on blank lang', () => {
  const french = buildPrintDocumentHtml({ lang: 'fr-CA' });
  assert.ok(french.startsWith('<!doctype html><html lang="fr-CA">'));

  const blank = buildPrintDocumentHtml({ lang: '   ' });
  assert.ok(blank.startsWith('<!doctype html><html lang="en">'));
});

test('buildPrintDocumentHtml escapes lang/title and guards style tag termination', () => {
  const html = buildPrintDocumentHtml({
    lang: 'en" onclick="alert(1)',
    title: 'Label <script>alert(1)</script>',
    bg: 'white</style><script>alert(1)</script>'
  });
  assert.ok(
    html.startsWith('<!doctype html><html lang="en&quot; onclick=&quot;alert(1)">')
  );
  assert.doesNotMatch(html, /<script>/);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
});

test('FileDropzone decouples native button trigger from block content and exposes aria-busy', () => {
  const source = fs.readFileSync(
    path.join(repoRoot, 'src/components/FileDropzone.jsx'),
    'utf8'
  );
  assert.doesNotMatch(source, /role="button"/);
  assert.match(source, /aria-busy=\{isLoading\}/);
  assert.match(source, /<h3 className="dropzone-headline">/);
  assert.match(source, /<ul className="format-tags"/);
  assert.match(source, /<button[\s\S]*type="button"/);
  assert.match(source, /disabled=\{isDisabled\}/);
  assert.match(source, /aria-describedby=\{descriptionId\}/);
});

test('WorkbenchSection renders semantic section with aria-labelledby and h2 title', () => {
  const source = fs.readFileSync(
    path.join(repoRoot, 'src/components/WorkbenchSection.jsx'),
    'utf8'
  );
  assert.match(source, /<section className=\{className\} aria-labelledby=\{titleId\}>/);
  assert.match(source, /<h2 className="zone-title" id=\{titleId\}>/);
});

test('App.jsx uses WorkbenchSection, FileDropzone, h3 state headings, and buildPrintDocumentHtml', () => {
  const appSource = fs.readFileSync(path.join(repoRoot, 'src/App.jsx'), 'utf8');
  assert.match(appSource, /<WorkbenchSection[\s\S]*titleId="zoneIntakeTitle"/);
  assert.match(appSource, /<WorkbenchSection[\s\S]*titleId="zoneStageTitle"/);
  assert.match(appSource, /<FileDropzone[\s\S]*status=\{status\}/);
  assert.doesNotMatch(appSource, /<h2[\s>]/);
  assert.match(appSource, /buildPrintDocumentHtml\(/);
});

test('CSS uses element-agnostic .dropzone-well and h3 selectors for Zone A summaries and errors', () => {
  const indexCss = fs.readFileSync(path.join(repoRoot, 'src/index.css'), 'utf8');
  const appCss = fs.readFileSync(path.join(repoRoot, 'src/App.css'), 'utf8');

  assert.doesNotMatch(indexCss, /section\.zone-intake div\.dropzone-well/);
  assert.match(indexCss, /^\.dropzone-well\s*\{/m);
  assert.match(appCss, /\.source-summary h3\s*\{/);
  assert.match(appCss, /section\.zone-intake \.error-callout h3\s*\{/);
  assert.doesNotMatch(appCss, /\.source-summary h2\s*\{/);
  assert.doesNotMatch(appCss, /section\.zone-intake \.error-callout h2\s*\{/);
});
