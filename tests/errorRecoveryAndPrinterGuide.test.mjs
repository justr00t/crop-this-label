import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  ERROR_CATEGORIES,
  GITHUB_ISSUES_URL,
  getRecoveryTips,
  detectBrowserFamily,
  classifyFileFormat,
  buildGitHubIssueUrl
} from '../src/utils/errorRecovery.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

test('getRecoveryTips returns tailored non-empty tips for all five error categories', () => {
  const categories = [
    ERROR_CATEGORIES.VALIDATION,
    ERROR_CATEGORIES.FILE_SIZE,
    ERROR_CATEGORIES.DECODE_FAILURE,
    ERROR_CATEGORIES.ZERO_DETECTION,
    ERROR_CATEGORIES.WORKER_INIT
  ];

  const seenFirstTips = new Set();
  for (const cat of categories) {
    const tips = getRecoveryTips(cat);
    assert.ok(Array.isArray(tips) && tips.length > 0, `Expected tips for ${cat}`);
    seenFirstTips.add(tips[0]);
  }
  assert.equal(seenFirstTips.size, categories.length, 'Each category must have distinct guidance');
});

test('detectBrowserFamily extracts only coarse browser family strings', () => {
  assert.equal(
    detectBrowserFamily(
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36 Edg/120.0.0.0'
    ),
    'Edge'
  );
  assert.equal(
    detectBrowserFamily(
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36'
    ),
    'Chrome'
  );
  assert.equal(
    detectBrowserFamily(
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:121.0) Gecko/20100101 Firefox/121.0'
    ),
    'Firefox'
  );
  assert.equal(
    detectBrowserFamily(
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/17.0 Safari/605.1.15'
    ),
    'Safari'
  );
  assert.equal(detectBrowserFamily(''), 'Unknown');
});

test('classifyFileFormat extracts safe non-PII format class without leaking filenames', () => {
  assert.equal(
    classifyFileFormat({ name: 'John_Doe_123_Main_St.pdf', type: 'application/pdf' }),
    'pdf'
  );
  assert.equal(
    classifyFileFormat({ name: 'customer-label.PNG', type: 'image/png' }),
    'png'
  );
  assert.equal(
    classifyFileFormat({ name: 'order-9999.jpeg', type: '' }),
    'jpg'
  );
  assert.equal(
    classifyFileFormat({ name: 'john.doe-123-main-st', type: '' }),
    'other'
  );
  assert.equal(classifyFileFormat(null), 'unknown');
});

test('buildGitHubIssueUrl creates pre-filled non-PII GitHub Issue URLs', () => {
  const urlStr = buildGitHubIssueUrl({
    category: ERROR_CATEGORIES.ZERO_DETECTION,
    fileType: 'pdf',
    pageCount: 4,
    browserFamily: 'Chrome'
  });

  assert.ok(urlStr.startsWith(GITHUB_ISSUES_URL));
  const parsed = new URL(urlStr);
  assert.equal(parsed.origin, 'https://github.com');
  assert.equal(parsed.pathname, '/justr00t/crop-this-label/issues/new');

  const title = parsed.searchParams.get('title') || '';
  const body = parsed.searchParams.get('body') || '';
  const labels = parsed.searchParams.get('labels') || '';

  assert.match(title, /Missed Label/i);
  assert.equal(labels, 'missed-label');
  assert.match(body, /zero_detection/);
  assert.match(body, /pdf/);
  assert.match(body, /PDF page count:\*\* 4/);
  assert.match(body, /Browser family:\*\* Chrome/);
  assert.match(body, /Privacy reminder/i);
});

test('buildGitHubIssueUrl strips arbitrary unsafe/PII inputs and omits page count when not applicable', () => {
  const urlStr = buildGitHubIssueUrl({
    category: 'validation',
    fileType: 'Jane_Doe_742_Evergreen_Terrace.pdf',
    pageCount: 0,
    browserFamily: 'Mozilla/5.0 SecretUserAgent/99',
    fileName: 'Jane_Doe_742_Evergreen_Terrace.pdf'
  });

  assert.doesNotMatch(urlStr, /Jane_Doe/i);
  assert.doesNotMatch(urlStr, /Evergreen/i);
  assert.doesNotMatch(urlStr, /SecretUserAgent/i);

  const parsed = new URL(urlStr);
  const body = parsed.searchParams.get('body') || '';
  assert.match(body, /File format:\*\* `unknown`/);
  assert.doesNotMatch(body, /PDF page count/);
});

test('PrinterGuideDrawer implements ARIA dialog, Escape/focus trap, and 4x6 thermal checklist', () => {
  const drawerSource = fs.readFileSync(
    path.join(repoRoot, 'src/components/PrinterGuideDrawer.jsx'),
    'utf8'
  );

  assert.match(drawerSource, /role="dialog"/);
  assert.match(drawerSource, /aria-modal="true"/);
  assert.match(drawerSource, /aria-labelledby="printer-guide-title"/);
  assert.match(drawerSource, /event\.key === 'Escape'/);
  assert.match(drawerSource, /event\.key === 'Tab'/);
  assert.match(drawerSource, /e\.target === e\.currentTarget/);
  assert.match(drawerSource, /4 × 6 in/);
  assert.match(drawerSource, /100%/);
  assert.match(drawerSource, /Margins: None/);
  assert.match(drawerSource, /Headers and footers: Off/);
  assert.match(drawerSource, /Rollo/);
  assert.match(drawerSource, /Dymo/);
  assert.match(drawerSource, /Zebra/);
  assert.match(drawerSource, /Munbyn/);
  assert.match(drawerSource, /target="_blank"/);
  assert.match(drawerSource, /rel="noopener noreferrer"/);
});

test('App.jsx exposes PrinterGuideDrawer from masthead, export-group, and error-callout with Report a missed label link', () => {
  const appSource = fs.readFileSync(path.join(repoRoot, 'src/App.jsx'), 'utf8');

  assert.match(
    appSource,
    /const PrinterGuideDrawer = lazy\(\(\) =>[\s\S]*?import\('\.\/components\/PrinterGuideDrawer'\)/
  );
  assert.match(appSource, /<span>Report a missed label<\/span>/);
  assert.match(appSource, /className="error-recovery-tips"/);
  assert.match(appSource, /openPrinterGuide\(e\.currentTarget\)/);
  assert.match(appSource, /className="kraft-btn export-setup-btn"/);
  assert.match(
    appSource,
    /printerGuideOpen && \(\s*<Suspense fallback=\{null\}>\s*<PrinterGuideDrawer onClose=\{closePrinterGuide\} \/>\s*<\/Suspense>\s*\)/
  );
  assert.match(appSource, /printerGuideTriggerRef\.current/);
});

test('index.html static FAQ documents 4x6 calibration steps and app-footer links to GitHub Issues', () => {
  const html = fs.readFileSync(path.join(repoRoot, 'index.html'), 'utf8');

  assert.match(html, /Scale to 100%/);
  assert.match(html, /4×6 in/);
  assert.match(html, /Margins to None/);
  assert.match(html, /Headers and footers/);
  assert.match(
    html,
    /<footer class="app-footer">[\s\S]*?href="https:\/\/github\.com\/justr00t\/crop-this-label\/issues\/new"[\s\S]*?target="_blank"[\s\S]*?rel="noopener noreferrer"[\s\S]*?Report an Issue[\s\S]*?<\/footer>/
  );
});
