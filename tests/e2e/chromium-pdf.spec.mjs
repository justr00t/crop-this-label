import { expect, test } from '@playwright/test';

import { LABEL_PRESETS } from '../../src/utils/labelPresets.js';
import {
  finishPrint,
  installPrintStub,
  loadBatchSampleSheets,
  loadSampleSheet,
  parsePdfMetrics,
  selectPreset,
  trackExternalRequests,
  triggerBatchPrint,
  triggerSinglePrint,
} from './helpers.mjs';

const PT_TOLERANCE = 1.0;

test.describe('Chromium page.pdf() print fidelity', () => {
  test.skip(({ browserName }) => browserName !== 'chromium', 'page.pdf() is only supported in Chromium');

  test('produces exactly 1 page with exact MediaBox/CropBox and zero blank pages across all 8 presets', async ({
    page,
  }) => {
    const externalRequests = await trackExternalRequests(page);
    await installPrintStub(page);
    await loadSampleSheet(page);

    for (const preset of LABEL_PRESETS) {
      await test.step(`Chromium page.pdf() for ${preset.id}`, async () => {
        await selectPreset(page, preset);
        await triggerSinglePrint(page, preset);

        const pdfBuffer = await page.pdf({
          preferCSSPageSize: true,
          printBackground: true,
        });
        const metrics = await parsePdfMetrics(pdfBuffer);

        expect(metrics.pageCount, `${preset.id} must produce exactly 1 PDF page`).toBe(1);

        const [{ mediaBox, cropBox }] = metrics.pages;
        expect(
          Math.abs(mediaBox.width - preset.widthPt),
          `${preset.id} MediaBox width (${mediaBox.width} vs ${preset.widthPt})`
        ).toBeLessThanOrEqual(PT_TOLERANCE);
        expect(
          Math.abs(mediaBox.height - preset.heightPt),
          `${preset.id} MediaBox height (${mediaBox.height} vs ${preset.heightPt})`
        ).toBeLessThanOrEqual(PT_TOLERANCE);

        expect(
          Math.abs(cropBox.width - preset.widthPt),
          `${preset.id} CropBox width (${cropBox.width} vs ${preset.widthPt})`
        ).toBeLessThanOrEqual(PT_TOLERANCE);
        expect(
          Math.abs(cropBox.height - preset.heightPt),
          `${preset.id} CropBox height (${cropBox.height} vs ${preset.heightPt})`
        ).toBeLessThanOrEqual(PT_TOLERANCE);

        await finishPrint(page);
      });
    }

    expect(externalRequests).toEqual([]);
  });

  test('produces exact N pages with zero blank trailing pages for 3-label batch print (thermal & multi-up)', async ({
    page,
  }) => {
    const externalRequests = await trackExternalRequests(page);
    await installPrintStub(page);
    await loadBatchSampleSheets(page, 3);

    // 1. Thermal 4x6 batch: 3 labels -> exactly 3 pages of 288 x 432 pt
    const preset4x6 = LABEL_PRESETS.find((p) => p.id === '4x6');
    await triggerBatchPrint(page, 3);
    const thermalPdf = await page.pdf({
      preferCSSPageSize: true,
      printBackground: true,
    });
    const thermalMetrics = await parsePdfMetrics(thermalPdf);

    expect(thermalMetrics.pageCount, '3-label 4x6 batch must produce exactly 3 pages').toBe(3);
    for (const [idx, pg] of thermalMetrics.pages.entries()) {
      expect(Math.abs(pg.mediaBox.width - preset4x6.widthPt), `page ${idx + 1} width`).toBeLessThanOrEqual(
        PT_TOLERANCE
      );
      expect(Math.abs(pg.mediaBox.height - preset4x6.heightPt), `page ${idx + 1} height`).toBeLessThanOrEqual(
        PT_TOLERANCE
      );
      expect(Math.abs(pg.cropBox.width - preset4x6.widthPt), `page ${idx + 1} crop width`).toBeLessThanOrEqual(
        PT_TOLERANCE
      );
      expect(Math.abs(pg.cropBox.height - preset4x6.heightPt), `page ${idx + 1} crop height`).toBeLessThanOrEqual(
        PT_TOLERANCE
      );
    }
    await finishPrint(page);

    // 2. Desktop Letter 2-up batch: 3 labels packed 2-per-sheet -> exactly 2 pages of 612 x 792 pt
    const letter2Up = LABEL_PRESETS.find((p) => p.id === 'letter-2up');
    await selectPreset(page, letter2Up);
    await triggerBatchPrint(page, 2);
    const sheetPdf = await page.pdf({
      preferCSSPageSize: true,
      printBackground: true,
    });
    const sheetMetrics = await parsePdfMetrics(sheetPdf);

    expect(sheetMetrics.pageCount, '3-label Letter 2-up batch must produce exactly 2 pages').toBe(2);
    for (const [idx, pg] of sheetMetrics.pages.entries()) {
      expect(Math.abs(pg.mediaBox.width - letter2Up.widthPt), `sheet ${idx + 1} width`).toBeLessThanOrEqual(
        PT_TOLERANCE
      );
      expect(Math.abs(pg.mediaBox.height - letter2Up.heightPt), `sheet ${idx + 1} height`).toBeLessThanOrEqual(
        PT_TOLERANCE
      );
      expect(Math.abs(pg.cropBox.width - letter2Up.widthPt), `sheet ${idx + 1} crop width`).toBeLessThanOrEqual(
        PT_TOLERANCE
      );
      expect(Math.abs(pg.cropBox.height - letter2Up.heightPt), `sheet ${idx + 1} crop height`).toBeLessThanOrEqual(
        PT_TOLERANCE
      );
    }
    await finishPrint(page);
    expect(externalRequests).toEqual([]);
  });

  test('produces exact 1-page 4x6 PDF with zero overflow when Dark Ink mode is enabled', async ({
    page,
  }) => {
    const externalRequests = await trackExternalRequests(page);
    await installPrintStub(page);
    await loadSampleSheet(page);

    await page.getByRole('button', { name: /Dark Ink/i }).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');

    const preset4x6 = LABEL_PRESETS.find((p) => p.id === '4x6');
    await triggerSinglePrint(page, preset4x6);

    const pdfBuffer = await page.pdf({
      preferCSSPageSize: true,
      printBackground: true,
    });
    const metrics = await parsePdfMetrics(pdfBuffer);

    expect(metrics.pageCount).toBe(1);
    expect(Math.abs(metrics.pages[0].mediaBox.width - preset4x6.widthPt)).toBeLessThanOrEqual(
      PT_TOLERANCE
    );
    expect(Math.abs(metrics.pages[0].mediaBox.height - preset4x6.heightPt)).toBeLessThanOrEqual(
      PT_TOLERANCE
    );

    await finishPrint(page);
    expect(externalRequests).toEqual([]);
  });
});
