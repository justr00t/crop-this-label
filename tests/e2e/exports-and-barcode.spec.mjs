import { expect, test } from '@playwright/test';

import { LABEL_PRESETS, PRESET_GROUPS } from '../../src/utils/labelPresets.js';
import {
  installPrintStub,
  loadSampleSheet,
  measureBarcodeSharpness,
  parsePdfMetrics,
  parsePngDimensions,
  readDownloadBuffer,
  selectPreset,
  trackExternalRequests,
} from './helpers.mjs';

const PDF_PT_TOLERANCE = 0.05;

test.describe('Cross-browser PNG/PDF export dimensions & thermal barcode sharpness', () => {
  test('verifies downloaded PNG pixel dimensions, downloaded PDF point dimensions, and thermal barcode sharpness across all 8 presets', async ({
    page,
  }) => {
    const externalRequests = await trackExternalRequests(page);
    await installPrintStub(page);
    await loadSampleSheet(page);

    for (const preset of LABEL_PRESETS) {
      await test.step(`Exports & barcode audit for ${preset.id}`, async () => {
        await selectPreset(page, preset);

        // 1. Download PNG and verify exact 300 DPI pixel dimensions from IHDR
        const pngDownloadPromise = page.waitForEvent('download');
        const pngBtn = page.getByRole('button', {
          name: new RegExp(`^Download ${preset.shortLabel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} PNG$`),
        });
        await expect(pngBtn).toBeEnabled({ timeout: 15_000 });
        await pngBtn.click();

        const pngDownload = await pngDownloadPromise;
        const pngBuffer = await readDownloadBuffer(pngDownload);
        const pngDims = parsePngDimensions(pngBuffer);

        expect(pngDims.width, `${preset.id} PNG width`).toBe(preset.widthPx);
        expect(pngDims.height, `${preset.id} PNG height`).toBe(preset.heightPx);

        // 2. For thermal presets, measure barcode edge sharpness in the 300 DPI output
        if (preset.group === PRESET_GROUPS.THERMAL) {
          const sharpness = await measureBarcodeSharpness(page, pngBuffer);
          expect(
            sharpness.transitions,
            `${preset.id} barcode bar/space transitions (${sharpness.transitions})`
          ).toBeGreaterThanOrEqual(20);
          expect(
            sharpness.minLuma,
            `${preset.id} barcode dark bar luminance (${sharpness.minLuma})`
          ).toBeLessThanOrEqual(35);
          expect(
            sharpness.maxLuma,
            `${preset.id} barcode light space luminance (${sharpness.maxLuma})`
          ).toBeGreaterThanOrEqual(220);
          expect(
            sharpness.meanPeakGradient,
            `${preset.id} barcode edge gradient (${sharpness.meanPeakGradient.toFixed(1)})`
          ).toBeGreaterThanOrEqual(110);
          expect(
            sharpness.sharpEdgeRatio,
            `${preset.id} sharp bar edge ratio (${sharpness.sharpEdgeRatio.toFixed(2)})`
          ).toBeGreaterThanOrEqual(0.7);
        }

        // 3. Download PDF and verify exact physical MediaBox & CropBox in points
        const pdfDownloadPromise = page.waitForEvent('download');
        const pdfBtn = page.getByRole('button', { name: /^Download 4×6 PDF$/i });
        await expect(pdfBtn).toBeEnabled({ timeout: 15_000 });
        await pdfBtn.click();

        const pdfDownload = await pdfDownloadPromise;
        const pdfBuffer = await readDownloadBuffer(pdfDownload);
        const pdfMetrics = await parsePdfMetrics(pdfBuffer);

        expect(pdfMetrics.pageCount, `${preset.id} PDF page count`).toBe(1);
        const [{ mediaBox, cropBox }] = pdfMetrics.pages;
        expect(
          Math.abs(mediaBox.width - preset.widthPt),
          `${preset.id} PDF MediaBox width (${mediaBox.width} vs ${preset.widthPt})`
        ).toBeLessThanOrEqual(PDF_PT_TOLERANCE);
        expect(
          Math.abs(mediaBox.height - preset.heightPt),
          `${preset.id} PDF MediaBox height (${mediaBox.height} vs ${preset.heightPt})`
        ).toBeLessThanOrEqual(PDF_PT_TOLERANCE);
        expect(
          Math.abs(cropBox.width - preset.widthPt),
          `${preset.id} PDF CropBox width (${cropBox.width} vs ${preset.widthPt})`
        ).toBeLessThanOrEqual(PDF_PT_TOLERANCE);
        expect(
          Math.abs(cropBox.height - preset.heightPt),
          `${preset.id} PDF CropBox height (${cropBox.height} vs ${preset.heightPt})`
        ).toBeLessThanOrEqual(PDF_PT_TOLERANCE);
      });
    }

    expect(externalRequests).toEqual([]);
  });
});
