import { expect, test } from '@playwright/test';

import { LABEL_PRESETS } from '../../src/utils/labelPresets.js';
import {
  cssLengthToPx,
  finishPrint,
  installPrintStub,
  loadBatchSampleSheets,
  loadSampleSheet,
  measurePaperLuminance,
  readDownloadBuffer,
  selectPreset,
  trackExternalRequests,
  triggerBatchPrint,
  triggerSinglePrint,
} from './helpers.mjs';

function parseCssRgb(colorStr) {
  const match = /rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[\s,/]+([\d.]+))?\s*\)/i.exec(
    colorStr || ''
  );
  if (!match) return null;
  return {
    r: Number(match[1]),
    g: Number(match[2]),
    b: Number(match[3]),
    a: match[4] === undefined ? 1 : Number(match[4]),
  };
}

function relativeLuminance(rgb) {
  return 0.299 * rgb.r + 0.587 * rgb.g + 0.114 * rgb.b;
}

test.describe('Cross-browser @media print emulation', () => {
  test('verifies .print-sheet geometry, image visibility, and hidden chrome for all 8 presets', async ({
    page,
  }) => {
    const externalRequests = await trackExternalRequests(page);
    await installPrintStub(page);
    await loadSampleSheet(page);

    for (const preset of LABEL_PRESETS) {
      await test.step(`Preset ${preset.id} (${preset.fullName})`, async () => {
        await selectPreset(page, preset);
        await triggerSinglePrint(page, preset);
        await page.emulateMedia({ media: 'print' });

        const expectedWidthPx = cssLengthToPx(preset.pageCssWidth);
        const expectedHeightPx = cssLengthToPx(preset.pageCssHeight);

        const metrics = await page.evaluate(() => {
          const sheet = document.querySelector('.print-sheet');
          const img = document.querySelector('.print-sheet-img');
          const workbench = document.querySelector('.workbench-page');
          const seoGuide = document.querySelector('section.seo-guide');
          const footer = document.querySelector('footer.app-footer');

          const sheetStyle = sheet ? getComputedStyle(sheet) : null;
          const sheetRect = sheet ? sheet.getBoundingClientRect() : null;
          const imgStyle = img ? getComputedStyle(img) : null;
          const imgRect = img ? img.getBoundingClientRect() : null;

          return {
            sheetDisplay: sheetStyle?.display,
            sheetWidth: sheetRect?.width ?? 0,
            sheetHeight: sheetRect?.height ?? 0,
            imgDisplay: imgStyle?.display,
            imgWidth: imgRect?.width ?? 0,
            imgHeight: imgRect?.height ?? 0,
            imgNaturalWidth: img?.naturalWidth ?? 0,
            imgNaturalHeight: img?.naturalHeight ?? 0,
            workbenchDisplay: workbench ? getComputedStyle(workbench).display : 'missing',
            seoGuideDisplay: seoGuide ? getComputedStyle(seoGuide).display : 'missing',
            footerDisplay: footer ? getComputedStyle(footer).display : 'missing',
          };
        });

        expect(metrics.sheetDisplay, `${preset.id} .print-sheet display`).toBe('flex');
        expect(
          Math.abs(metrics.sheetWidth - expectedWidthPx),
          `${preset.id} .print-sheet width (${metrics.sheetWidth} vs ${expectedWidthPx})`
        ).toBeLessThanOrEqual(2);
        expect(
          Math.abs(metrics.sheetHeight - expectedHeightPx),
          `${preset.id} .print-sheet height (${metrics.sheetHeight} vs ${expectedHeightPx})`
        ).toBeLessThanOrEqual(2);

        expect(metrics.imgDisplay, `${preset.id} .print-sheet-img display`).toBe('block');
        expect(metrics.imgNaturalWidth, `${preset.id} naturalWidth`).toBe(preset.widthPx);
        expect(metrics.imgNaturalHeight, `${preset.id} naturalHeight`).toBe(preset.heightPx);
        expect(metrics.imgWidth, `${preset.id} rendered img width`).toBeGreaterThan(0);
        expect(metrics.imgHeight, `${preset.id} rendered img height`).toBeGreaterThan(0);

        expect(metrics.workbenchDisplay, `${preset.id} .workbench-page hidden`).toBe('none');
        expect(metrics.seoGuideDisplay, `${preset.id} section.seo-guide hidden`).toBe('none');
        expect(metrics.footerDisplay, `${preset.id} footer.app-footer hidden`).toBe('none');

        await finishPrint(page);
      });
    }

    expect(externalRequests, 'Zero external runtime network requests').toEqual([]);
  });

  test('verifies multi-label batch .print-page geometry and hidden chrome', async ({ page }) => {
    const externalRequests = await trackExternalRequests(page);
    await installPrintStub(page);
    await loadBatchSampleSheets(page, 3);

    const preset4x6 = LABEL_PRESETS.find((p) => p.id === '4x6');
    const expectedWidthPx = cssLengthToPx(preset4x6.pageCssWidth);
    const expectedHeightPx = cssLengthToPx(preset4x6.pageCssHeight);

    await triggerBatchPrint(page, 3);
    await page.emulateMedia({ media: 'print' });

    const pageMetrics = await page.evaluate(() => {
      const sheet = document.querySelector('.print-sheet');
      const pages = Array.from(document.querySelectorAll('.print-page')).map((el) => {
        const rect = el.getBoundingClientRect();
        const style = getComputedStyle(el);
        const img = el.querySelector('.print-sheet-img');
        return {
          display: style.display,
          width: rect.width,
          height: rect.height,
          naturalWidth: img?.naturalWidth ?? 0,
          naturalHeight: img?.naturalHeight ?? 0,
        };
      });
      const workbench = document.querySelector('.workbench-page');
      return {
        sheetDisplay: sheet ? getComputedStyle(sheet).display : null,
        pages,
        workbenchDisplay: workbench ? getComputedStyle(workbench).display : 'missing',
      };
    });

    expect(pageMetrics.sheetDisplay).toBe('block');
    expect(pageMetrics.workbenchDisplay).toBe('none');
    expect(pageMetrics.pages).toHaveLength(3);

    for (const [idx, pg] of pageMetrics.pages.entries()) {
      expect(pg.display, `batch page ${idx + 1} display`).toBe('flex');
      expect(Math.abs(pg.width - expectedWidthPx)).toBeLessThanOrEqual(2);
      expect(Math.abs(pg.height - expectedHeightPx)).toBeLessThanOrEqual(2);
      expect(pg.naturalWidth).toBe(preset4x6.widthPx);
      expect(pg.naturalHeight).toBe(preset4x6.heightPx);
    }

    await finishPrint(page);
    expect(externalRequests).toEqual([]);
  });

  test('keeps paper backgrounds white and ink tokens dark in @media print when Dark Ink mode is active', async ({
    page,
  }) => {
    const externalRequests = await trackExternalRequests(page);
    await installPrintStub(page);
    await loadSampleSheet(page);

    const themeBtn = page.getByRole('button', { name: /Dark Ink/i });
    await expect(themeBtn).toBeVisible();
    await themeBtn.click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');

    const preset4x6 = LABEL_PRESETS.find((p) => p.id === '4x6');
    await triggerSinglePrint(page, preset4x6);
    await page.emulateMedia({ media: 'print' });

    const colorAudit = await page.evaluate(() => {
      const rootStyle = getComputedStyle(document.documentElement);
      const probe = document.createElement('div');
      probe.style.backgroundColor = 'var(--label-paper)';
      probe.style.color = 'var(--label-ink)';
      document.body.appendChild(probe);
      const probeStyle = getComputedStyle(probe);
      const labelPaper = probeStyle.backgroundColor;
      const labelInk = probeStyle.color;
      probe.remove();

      const sheet = document.querySelector('.print-sheet');
      const img = document.querySelector('.print-sheet-img');

      return {
        theme: document.documentElement.getAttribute('data-theme'),
        htmlBg: rootStyle.backgroundColor,
        bodyBg: getComputedStyle(document.body).backgroundColor,
        sheetBg: sheet ? getComputedStyle(sheet).backgroundColor : null,
        imgBg: img ? getComputedStyle(img).backgroundColor : null,
        labelPaper,
        labelInk,
      };
    });

    expect(colorAudit.theme).toBe('dark');

    // In @media print, html/body/.print-sheet/.print-sheet-img must have transparent (alpha === 0)
    // or pure white backgrounds — never dark ink bleed.
    for (const [label, bgStr] of [
      ['html', colorAudit.htmlBg],
      ['body', colorAudit.bodyBg],
      ['.print-sheet', colorAudit.sheetBg],
      ['.print-sheet-img', colorAudit.imgBg],
    ]) {
      const parsed = parseCssRgb(bgStr);
      expect(parsed, `${label} computed background (${bgStr})`).not.toBeNull();
      const isTransparentOrWhite = parsed.a === 0 || relativeLuminance(parsed) >= 245;
      expect(
        isTransparentOrWhite,
        `${label} background must not bleed dark ink in print mode (got ${bgStr})`
      ).toBe(true);
    }

    const paperRgb = parseCssRgb(colorAudit.labelPaper);
    const inkRgb = parseCssRgb(colorAudit.labelInk);
    expect(paperRgb).not.toBeNull();
    expect(inkRgb).not.toBeNull();
    expect(
      relativeLuminance(paperRgb),
      `--label-paper must stay light in Dark Ink mode (got ${colorAudit.labelPaper})`
    ).toBeGreaterThanOrEqual(240);
    expect(
      relativeLuminance(inkRgb),
      `--label-ink must stay dark in Dark Ink mode (got ${colorAudit.labelInk})`
    ).toBeLessThanOrEqual(45);

    await finishPrint(page);

    // Also verify the actual exported PNG rendered in Dark Ink mode has white paper & crisp black ink.
    const downloadPromise = page.waitForEvent('download');
    await page.getByRole('button', { name: /^Download 4×6 PNG$/i }).click();
    const download = await downloadPromise;
    const pngBuffer = await readDownloadBuffer(download);
    const luma = await measurePaperLuminance(page, pngBuffer);

    expect(luma.minCornerLuma, 'Rendered label corners must stay pure white in Dark Ink mode').toBeGreaterThanOrEqual(245);
    expect(luma.minLuma, 'Rendered label ink must stay dark in Dark Ink mode').toBeLessThanOrEqual(35);
    expect(externalRequests).toEqual([]);
  });
});
