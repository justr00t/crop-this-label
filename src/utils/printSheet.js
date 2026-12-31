export const PRINT_ACTIVE_ATTR = 'data-printing';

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
