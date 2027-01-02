import { expect } from '@playwright/test';
import { PDFDocument } from 'pdf-lib';

import { PRESET_GROUPS } from '../../src/utils/labelPresets.js';

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/**
 * Installs a non-blocking window.print() stub so tests can run the full
 * in-document print preparation pipeline (PNG export, image decode, dynamic
 * @page style sync, data-printing="true") without blocking on a native dialog.
 */
export async function installPrintStub(page) {
  await page.addInitScript(() => {
    window.__printCallCount = 0;
    window.print = () => {
      window.__printCallCount += 1;
    };
  });
}

/**
 * Keeps E2E execution 100% offline/hermetic by aborting optional Google Fonts
 * stylesheet/font requests from index.html while recording any unexpected
 * outbound network requests (analytics, telemetry, APIs, etc.).
 */
export async function trackExternalRequests(page) {
  const externalUrls = [];
  await page.route(/^https?:\/\/(fonts\.googleapis\.com|fonts\.gstatic\.com)\//i, (route) =>
    route.abort()
  );
  page.on('request', (req) => {
    const url = req.url();
    if (
      url.startsWith('http://127.0.0.1') ||
      url.startsWith('http://localhost') ||
      url.startsWith('blob:') ||
      url.startsWith('data:') ||
      /^https?:\/\/(fonts\.googleapis\.com|fonts\.gstatic\.com)\//i.test(url)
    ) {
      return;
    }
    externalUrls.push(url);
  });
  return externalUrls;
}

/**
 * Navigates to the workbench and loads the built-in synthetic PII-free
 * sample carrier sheet (src/utils/sampleCarrierSheet.js).
 */
export async function loadSampleSheet(page) {
  await page.goto('/');
  const sampleBtn = page.getByRole('button', { name: /Load Sample Carrier Sheet/i });
  await expect(sampleBtn).toBeVisible({ timeout: 30_000 });
  await expect(sampleBtn).toBeEnabled({ timeout: 30_000 });
  await sampleBtn.click();

  await expect(page.locator('canvas.cropped-label-img')).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('.workbench-page')).toHaveAttribute('data-state', 'success', {
    timeout: 30_000,
  });
  await expect(page.getByRole('button', { name: /Download .* PNG/i }).first()).toBeEnabled({
    timeout: 20_000,
  });
}

/**
 * Loads `count` synthetic sample carrier sheets into the batch queue by reusing
 * the exact PNG generated client-side by src/utils/sampleCarrierSheet.js.
 */
export async function loadBatchSampleSheets(page, count = 3) {
  await loadSampleSheet(page);

  const thumbImg = page.locator('img.sheet-thumb-img');
  await expect(thumbImg).toBeVisible({ timeout: 15_000 });

  const samplePngBytes = await page.evaluate(async () => {
    const img = document.querySelector('img.sheet-thumb-img');
    if (!img?.src) {
      throw new Error('Source sample sheet image is not mounted.');
    }
    const res = await fetch(img.src);
    const buf = await res.arrayBuffer();
    return Array.from(new Uint8Array(buf));
  });

  const buffer = Buffer.from(samplePngBytes);
  const additionalCount = Math.max(0, count - 1);
  if (additionalCount > 0) {
    const files = Array.from({ length: additionalCount }, (_, idx) => ({
      name: `sample-carrier-batch-${idx + 2}.png`,
      mimeType: 'image/png',
      buffer,
    }));
    await page.locator('input[type="file"]').setInputFiles(files);
  }

  const printAllBtn = page.getByRole('button', { name: new RegExp(`Print All \\(${count}\\)`, 'i') });
  await expect(printAllBtn).toBeVisible({ timeout: 45_000 });
  await expect(printAllBtn).toBeEnabled({ timeout: 45_000 });
}

/**
 * Selects any of the 8 thermal or desktop multi-up sheet presets in the stage UI.
 */
export async function selectPreset(page, preset) {
  const modeLabel =
    preset.group === PRESET_GROUPS.SHEET ? 'Desktop Sheet' : 'Thermal Roll';
  const modeBtn = page.locator('.preset-mode-btn', { hasText: modeLabel });
  if ((await modeBtn.getAttribute('aria-pressed')) !== 'true') {
    await modeBtn.click();
  }

  const presetBtn = page.locator('.preset-size-list .preset-chip-btn', {
    hasText: preset.label,
  });
  await expect(presetBtn).toBeVisible({ timeout: 10_000 });
  if ((await presetBtn.getAttribute('aria-pressed')) !== 'true') {
    await presetBtn.click();
  }

  await expect(page.locator('.stage-workspace')).toHaveAttribute('data-preset', preset.id, {
    timeout: 15_000,
  });
  await expect(page.locator('canvas.cropped-label-img')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole('button', { name: /Download .* PNG/i }).first()).toBeEnabled({
    timeout: 15_000,
  });
}

/**
 * Clicks the single-label Print button and waits for the app's print pipeline
 * to finish decoding the print image, syncing @page CSS, and invoking window.print().
 */
export async function triggerSinglePrint(page, preset) {
  const prevCalls = await page.evaluate(() => window.__printCallCount || 0);
  const printBtn = page.getByRole('button', {
    name: preset.group === PRESET_GROUPS.SHEET
      ? new RegExp(`^Print ${escapeRegExp(preset.shortLabel)}$`)
      : new RegExp(`^Print ${escapeRegExp(preset.shortLabel)} Label$`),
  });
  await expect(printBtn).toBeEnabled({ timeout: 15_000 });
  await printBtn.click();

  await page.waitForFunction(
    (expected) => (window.__printCallCount || 0) > expected,
    prevCalls,
    { timeout: 20_000 }
  );
  await expect(page.locator('html')).toHaveAttribute('data-printing', 'true');
  await waitForPrintImagesDecoded(page, 1);
}

/**
 * Clicks the batch Print All button and waits for all N `.print-page` images
 * to render, decode, and invoke window.print().
 */
export async function triggerBatchPrint(page, expectedPageCount) {
  const prevCalls = await page.evaluate(() => window.__printCallCount || 0);
  const printAllBtn = page.getByRole('button', { name: /^Print All \(/i });
  await expect(printAllBtn).toBeEnabled({ timeout: 20_000 });
  await printAllBtn.click();

  await page.waitForFunction(
    (expected) => (window.__printCallCount || 0) > expected,
    prevCalls,
    { timeout: 30_000 }
  );
  await expect(page.locator('html')).toHaveAttribute('data-printing', 'true');
  await expect(page.locator('.print-page')).toHaveCount(expectedPageCount);
  await waitForPrintImagesDecoded(page, expectedPageCount);
}

async function waitForPrintImagesDecoded(page, expectedCount) {
  await expect(page.locator('.print-sheet-img')).toHaveCount(expectedCount);
  await page.waitForFunction((count) => {
    const imgs = Array.from(document.querySelectorAll('.print-sheet-img'));
    return (
      imgs.length === count &&
      imgs.every((img) => img.complete && img.naturalWidth > 0 && img.naturalHeight > 0)
    );
  }, expectedCount, { timeout: 15_000 });
}

/**
 * Fires afterprint and resets emulated media back to screen so subsequent
 * assertions in the same test start cleanly.
 */
export async function finishPrint(page) {
  await page.emulateMedia({ media: null });
  await page.evaluate(() => {
    window.dispatchEvent(new Event('afterprint'));
  });
  await expect(page.locator('html')).not.toHaveAttribute('data-printing', 'true');
}

/**
 * Converts a CSS physical length (`4in`, `6.75in`, `100mm`, `210mm`, etc.)
 * into CSS reference pixels (96 px per inch).
 */
export function cssLengthToPx(cssLength) {
  const match = /^([\d.]+)(in|mm)$/.exec(String(cssLength).trim());
  if (!match) {
    throw new Error(`Unsupported CSS length: ${cssLength}`);
  }
  const value = Number(match[1]);
  const unit = match[2];
  return unit === 'in' ? value * 96 : (value * 96) / 25.4;
}

/**
 * Reads exact pixel width and height from a PNG IHDR chunk without extra deps.
 */
export function parsePngDimensions(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 24) {
    throw new Error('Invalid PNG buffer: too short.');
  }
  if (!buffer.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new Error('Invalid PNG signature.');
  }
  const chunkType = buffer.subarray(12, 16).toString('ascii');
  if (chunkType !== 'IHDR') {
    throw new Error(`Expected IHDR chunk, found ${chunkType}.`);
  }
  return {
    width: buffer.readUInt32BE(16),
    height: buffer.readUInt32BE(20),
  };
}

/**
 * Parses a PDF buffer with pdf-lib and extracts page count plus MediaBox and
 * CropBox dimensions for every page.
 */
export async function parsePdfMetrics(buffer) {
  const pdfDoc = await PDFDocument.load(buffer);
  const pages = pdfDoc.getPages().map((pdfPage) => ({
    mediaBox: pdfPage.getMediaBox(),
    cropBox: pdfPage.getCropBox(),
  }));
  return {
    pageCount: pdfDoc.getPageCount(),
    pages,
  };
}

/**
 * Reads a Playwright Download object into a Node Buffer.
 */
export async function readDownloadBuffer(download) {
  const stream = await download.createReadStream();
  if (!stream) {
    throw new Error('Download stream was not available.');
  }
  const chunks = [];
  for await (const chunk of stream) {
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

/**
 * Measures high-contrast edge sharpness in the barcode region of a rendered
 * 300 DPI thermal PNG by decoding it onto a canvas in the browser and locating
 * the horizontal scanline with the densest bar/space transitions.
 */
export async function measureBarcodeSharpness(page, pngBuffer) {
  const base64 = pngBuffer.toString('base64');
  return page.evaluate(async (b64) => {
    const img = new Image();
    img.src = `data:image/png;base64,${b64}`;
    await new Promise((resolve, reject) => {
      img.onload = resolve;
      img.onerror = () => reject(new Error('Failed to decode PNG for barcode audit.'));
    });

    const canvas = document.createElement('canvas');
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(img, 0, 0);

    const { width, height, data } = ctx.getImageData(0, 0, canvas.width, canvas.height);

    const getLuma = (x, y) => {
      const idx = (y * width + x) * 4;
      return 0.299 * data[idx] + 0.587 * data[idx + 1] + 0.114 * data[idx + 2];
    };

    // Scan the lower half (55%..90% of height) to locate the 1D vertical barcode band.
    // A true barcode band has both dense horizontal dark/light transitions AND strong
    // vertical consistency (identical bar pattern 24px lower), unlike text rows.
    const yStart = Math.floor(height * 0.55);
    const yEnd = Math.floor(height * 0.90) - 24;
    const xStart = Math.floor(width * 0.08);
    const xEnd = Math.floor(width * 0.92);

    let bestRow = {
      y: yStart,
      transitions: 0,
      minLuma: 255,
      maxLuma: 0,
      meanPeakGradient: 0,
      sharpEdgeRatio: 0,
    };

    for (let y = yStart; y < yEnd; y += 3) {
      let minLuma = 255;
      let maxLuma = 0;
      let transitions = 0;
      let vertDiffSum = 0;
      let sampleCount = 0;
      let inDark = getLuma(xStart, y) < 128;
      const peakGradients = [];

      for (let x = xStart + 1; x < xEnd; x += 1) {
        const luma = getLuma(x, y);
        if (luma < minLuma) minLuma = luma;
        if (luma > maxLuma) maxLuma = luma;

        if ((x - xStart) % 4 === 0) {
          vertDiffSum += Math.abs(luma - getLuma(x, y + 24));
          sampleCount += 1;
        }

        const nowDark = luma < 128;
        if (nowDark !== inDark) {
          transitions += 1;
          inDark = nowDark;

          // Measure peak 2-px horizontal gradient around the crossing.
          let localPeak = 0;
          for (let dx = -2; dx <= 2; dx += 1) {
            const lx = Math.max(xStart, Math.min(xEnd - 1, x + dx));
            const rx = Math.max(xStart, Math.min(xEnd - 1, lx + 2));
            const grad = Math.abs(getLuma(rx, y) - getLuma(lx, y));
            if (grad > localPeak) localPeak = grad;
          }
          peakGradients.push(localPeak);
        }
      }

      const avgVertDiff = sampleCount > 0 ? vertDiffSum / sampleCount : 255;
      if (avgVertDiff > 18) {
        continue;
      }

      if (transitions > bestRow.transitions) {
        const meanPeakGradient =
          peakGradients.length > 0
            ? peakGradients.reduce((sum, g) => sum + g, 0) / peakGradients.length
            : 0;
        const sharpCount = peakGradients.filter((g) => g >= 120).length;
        bestRow = {
          y,
          transitions,
          minLuma,
          maxLuma,
          meanPeakGradient,
          sharpEdgeRatio:
            peakGradients.length > 0 ? sharpCount / peakGradients.length : 0,
        };
      }
    }

    canvas.width = 0;
    canvas.height = 0;
    return bestRow;
  }, base64);
}

/**
 * Samples corner background pixels and overall ink contrast from a rendered PNG
 * to verify light-locked thermal paper output (no dark-mode background bleed).
 */
export async function measurePaperLuminance(page, pngBuffer) {
  const base64 = pngBuffer.toString('base64');
  return page.evaluate(async (b64) => {
    const img = new Image();
    img.src = `data:image/png;base64,${b64}`;
    await new Promise((resolve, reject) => {
      img.onload = resolve;
      img.onerror = () => reject(new Error('Failed to decode PNG for luminance check.'));
    });

    const canvas = document.createElement('canvas');
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(img, 0, 0);

    const { width, height, data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const getLuma = (x, y) => {
      const idx = (y * width + x) * 4;
      return 0.299 * data[idx] + 0.587 * data[idx + 1] + 0.114 * data[idx + 2];
    };

    const corners = [
      getLuma(4, 4),
      getLuma(width - 5, 4),
      getLuma(4, height - 5),
      getLuma(width - 5, height - 5),
    ];

    let minLuma = 255;
    let maxLuma = 0;
    for (let y = 0; y < height; y += 8) {
      for (let x = 0; x < width; x += 8) {
        const luma = getLuma(x, y);
        if (luma < minLuma) minLuma = luma;
        if (luma > maxLuma) maxLuma = luma;
      }
    }

    canvas.width = 0;
    canvas.height = 0;
    return {
      minCornerLuma: Math.min(...corners),
      minLuma,
      maxLuma,
    };
  }, base64);
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
