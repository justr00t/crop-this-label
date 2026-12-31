export const PRINT_ACTIVE_ATTR = 'data-printing';
export const DYNAMIC_PRINT_STYLE_ID = 'dynamic-print-page-style';

/**
 * Generates dynamic @media print rules matching the active thermal or sheet preset
 * with exact physical @page dimensions and zero page margin.
 */
export function buildDynamicPrintCss(preset) {
  const pageCssSize = preset?.pageCssSize || '4in 6in';
  const pageCssWidth = preset?.pageCssWidth || '4in';
  const pageCssHeight = preset?.pageCssHeight || '6in';

  return [
    '@media print {',
    `  @page { size: ${pageCssSize}; margin: 0; }`,
    `  html, body, #root { width: ${pageCssWidth}; height: ${pageCssHeight}; }`,
    `  .print-sheet, .print-page { width: ${pageCssWidth}; height: ${pageCssHeight}; }`,
    '}'
  ].join('\n');
}

/**
 * Injects or updates a <style> tag in document.head so window.print() uses exact
 * physical dimensions for the active preset.
 */
export function syncDynamicPrintStyle(preset, doc = typeof document !== 'undefined' ? document : null) {
  if (!doc || !doc.head) return null;
  let styleEl = doc.getElementById(DYNAMIC_PRINT_STYLE_ID);
  if (!styleEl) {
    styleEl = doc.createElement('style');
    styleEl.id = DYNAMIC_PRINT_STYLE_ID;
    doc.head.appendChild(styleEl);
  }
  const css = buildDynamicPrintCss(preset);
  styleEl.textContent = css;
  return css;
}

/**
 * Verifies that an HTMLImageElement has finished loading and decoding
 * before invoking window.print().
 *
 * @param {HTMLImageElement | null | undefined} imgEl
 * @returns {Promise<boolean>}
 */
export async function waitForImageReady(imgEl) {
  if (!imgEl || !imgEl.src) {
    return false;
  }

  if (!imgEl.complete) {
    const loaded = await new Promise((resolve) => {
      const onLoad = () => {
        cleanup();
        resolve(true);
      };
      const onError = () => {
        cleanup();
        resolve(false);
      };
      const cleanup = () => {
        imgEl.removeEventListener('load', onLoad);
        imgEl.removeEventListener('error', onError);
      };
      imgEl.addEventListener('load', onLoad, { once: true });
      imgEl.addEventListener('error', onError, { once: true });
    });

    if (!loaded) {
      return false;
    }
  }

  if (typeof imgEl.naturalWidth === 'number' && imgEl.naturalWidth === 0) {
    return false;
  }

  if (typeof imgEl.decode === 'function') {
    try {
      await imgEl.decode();
    } catch {
      // Some browsers reject decode() even when the image is already loaded and paintable.
      if (typeof imgEl.naturalWidth === 'number' && imgEl.naturalWidth === 0) {
        return false;
      }
    }
  }

  return true;
}
