import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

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

test('App.jsx uses WorkbenchSection, FileDropzone, and h3 state headings', () => {
  const appSource = fs.readFileSync(path.join(repoRoot, 'src/App.jsx'), 'utf8');
  assert.match(appSource, /<WorkbenchSection[\s\S]*titleId="zoneIntakeTitle"/);
  assert.match(appSource, /<WorkbenchSection[\s\S]*titleId="zoneStageTitle"/);
  assert.match(appSource, /<FileDropzone[\s\S]*status=\{status\}/);
  assert.doesNotMatch(appSource, /<h2[\s>]/);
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
