export const GITHUB_REPO = 'justr00t/crop-this-label';
export const GITHUB_ISSUES_URL = `https://github.com/${GITHUB_REPO}/issues/new`;

export const ERROR_CATEGORIES = Object.freeze({
  VALIDATION: 'validation',
  FILE_SIZE: 'file_size',
  DECODE_FAILURE: 'decode_failure',
  ZERO_DETECTION: 'zero_detection',
  WORKER_INIT: 'worker_init'
});

const CATEGORY_LABELS = Object.freeze({
  [ERROR_CATEGORIES.VALIDATION]: 'Unsupported or empty file',
  [ERROR_CATEGORIES.FILE_SIZE]: 'File exceeds 25 MB limit',
  [ERROR_CATEGORIES.DECODE_FAILURE]: 'File decode or render failure',
  [ERROR_CATEGORIES.ZERO_DETECTION]: 'No shipping label detected',
  [ERROR_CATEGORIES.WORKER_INIT]: 'Local detector initialization failure'
});

const RECOVERY_TIPS = Object.freeze({
  [ERROR_CATEGORIES.VALIDATION]: Object.freeze([
    'Upload a PDF, PNG, JPG, or WEBP file exported directly from your carrier or marketplace.',
    'If your label is in another format, take a screenshot and paste it directly with Ctrl+V / Cmd+V.'
  ]),
  [ERROR_CATEGORIES.FILE_SIZE]: Object.freeze([
    'Files must be 25 MB or smaller for local in-browser processing.',
    'Split large batch PDFs into smaller chunks or export a compressed PDF before uploading.'
  ]),
  [ERROR_CATEGORIES.DECODE_FAILURE]: Object.freeze([
    'Re-download the original label PDF or image from your carrier — corrupted or password-protected PDFs cannot be decoded locally.',
    'If the PDF still fails to open, take a crisp screenshot of the label and paste it directly.'
  ]),
  [ERROR_CATEGORIES.ZERO_DETECTION]: Object.freeze([
    'Click Crop Manually to draw a 4×6 crop box directly on the page without leaving your browser.',
    'For better automatic detection, upload the original full-page carrier PDF instead of a tightly cropped photo.',
    'If this is a standard carrier format that should be auto-detected, report the missed label format below.'
  ]),
  [ERROR_CATEGORIES.WORKER_INIT]: Object.freeze([
    'Check your internet connection so the local vision model can finish downloading, then click Retry Loading Model.',
    'Ensure WebAssembly and Web Workers are allowed for this site (strict privacy extensions can block local WASM workers).'
  ])
});

const SAFE_EXTENSIONS = new Set([
  'pdf',
  'png',
  'jpg',
  'jpeg',
  'webp',
  'gif',
  'bmp',
  'svg',
  'tif',
  'tiff',
  'heic',
  'heif',
  'txt',
  'doc',
  'docx',
  'xls',
  'xlsx',
  'csv',
  'html',
  'zip'
]);

const MIME_TO_CLASS = Object.freeze({
  'application/pdf': 'pdf',
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/bmp': 'bmp',
  'image/svg+xml': 'svg',
  'image/tiff': 'tiff',
  'image/heic': 'heic',
  'image/heif': 'heif'
});

const SAFE_BROWSER_FAMILIES = new Set([
  'Chrome',
  'Edge',
  'Firefox',
  'Safari',
  'Opera',
  'Other',
  'Unknown'
]);

export function normalizeErrorCategory(category) {
  if (
    typeof category === 'string' &&
    Object.values(ERROR_CATEGORIES).includes(category)
  ) {
    return category;
  }
  return ERROR_CATEGORIES.ZERO_DETECTION;
}

export function getRecoveryTips(category) {
  const normalized = normalizeErrorCategory(category);
  return RECOVERY_TIPS[normalized] || RECOVERY_TIPS[ERROR_CATEGORIES.ZERO_DETECTION];
}

export function detectBrowserFamily(
  userAgent = typeof navigator !== 'undefined' ? navigator.userAgent : ''
) {
  const ua = typeof userAgent === 'string' ? userAgent : '';
  if (!ua) return 'Unknown';
  if (/Edg\//i.test(ua)) return 'Edge';
  if (/OPR\//i.test(ua) || /Opera/i.test(ua)) return 'Opera';
  if (/Firefox\//i.test(ua) || /FxiOS\//i.test(ua)) return 'Firefox';
  if (/Chrome\//i.test(ua) || /CriOS\//i.test(ua)) return 'Chrome';
  if (/Safari\//i.test(ua)) return 'Safari';
  return 'Other';
}

/**
 * Extracts a strictly non-PII file format class (never the filename or contents).
 *
 * @param {{ type?: string, name?: string } | null | undefined} file
 * @returns {string}
 */
export function classifyFileFormat(file) {
  if (!file || typeof file !== 'object') {
    return 'unknown';
  }

  const mime = typeof file.type === 'string' ? file.type.trim().toLowerCase() : '';
  if (mime) {
    if (MIME_TO_CLASS[mime]) {
      return MIME_TO_CLASS[mime];
    }
    if (mime.startsWith('image/')) return 'image';
    if (mime.startsWith('text/')) return 'text';
    if (mime.startsWith('application/')) return 'application';
    return 'other';
  }

  const name = typeof file.name === 'string' ? file.name.trim().toLowerCase() : '';
  const dotIdx = name.lastIndexOf('.');
  if (dotIdx >= 0 && dotIdx < name.length - 1) {
    const ext = name.slice(dotIdx + 1);
    if (SAFE_EXTENSIONS.has(ext)) {
      return ext === 'jpeg' ? 'jpg' : ext === 'tif' ? 'tiff' : ext;
    }
    return 'other';
  }

  return 'unknown';
}

function sanitizeFileType(fileType) {
  if (typeof fileType !== 'string') return 'unknown';
  const normalized = fileType.trim().toLowerCase();
  if (
    SAFE_EXTENSIONS.has(normalized) ||
    normalized === 'image' ||
    normalized === 'text' ||
    normalized === 'application' ||
    normalized === 'other' ||
    normalized === 'unknown'
  ) {
    return normalized === 'jpeg' ? 'jpg' : normalized;
  }
  return 'unknown';
}

function sanitizeBrowserFamily(browserFamily) {
  if (typeof browserFamily === 'string' && SAFE_BROWSER_FAMILIES.has(browserFamily)) {
    return browserFamily;
  }
  return detectBrowserFamily();
}

/**
 * Builds a pre-filled GitHub Issue URL containing strictly non-PII diagnostic
 * metadata (error category, file format class, optional PDF page count, and
 * coarse browser family). Never includes filenames, addresses, or document text.
 *
 * @param {object} [params]
 * @param {string} [params.category]
 * @param {string} [params.fileType]
 * @param {number|null} [params.pageCount]
 * @param {string} [params.browserFamily]
 * @returns {string}
 */
export function buildGitHubIssueUrl({
  category = ERROR_CATEGORIES.ZERO_DETECTION,
  fileType = 'unknown',
  pageCount = null,
  browserFamily
} = {}) {
  const safeCategory = normalizeErrorCategory(category);
  const safeFileType = sanitizeFileType(fileType);
  const safeBrowser = sanitizeBrowserFamily(browserFamily);
  const safePageCount =
    Number.isInteger(pageCount) && pageCount > 0 ? pageCount : null;

  const isMissedLabel = safeCategory === ERROR_CATEGORIES.ZERO_DETECTION;
  const title = isMissedLabel
    ? `[Missed Label] Carrier format not detected (${safeFileType})`
    : `[Issue] ${CATEGORY_LABELS[safeCategory]} (${safeFileType})`;

  const lines = [
    '### Diagnostics (Non-PII)',
    `- **Error category:** \`${safeCategory}\``,
    `- **File format:** \`${safeFileType}\``
  ];

  if (safePageCount !== null) {
    lines.push(`- **PDF page count:** ${safePageCount}`);
  }

  lines.push(`- **Browser family:** ${safeBrowser}`);
  lines.push('');
  lines.push('### Carrier / Marketplace Format');
  lines.push(
    '<!-- Example: USPS Click-N-Ship, UPS WorldShip, FedEx, Pirate Ship, eBay, Poshmark, Mercari -->'
  );
  lines.push('- Carrier / platform: ');
  lines.push('- What happened: ');
  lines.push('');
  lines.push(
    '> **Privacy reminder:** Please do not attach shipping labels with customer names, addresses, or tracking numbers.'
  );

  const params = new URLSearchParams({
    title,
    labels: isMissedLabel ? 'missed-label' : 'bug',
    body: lines.join('\n')
  });

  return `${GITHUB_ISSUES_URL}?${params.toString()}`;
}
