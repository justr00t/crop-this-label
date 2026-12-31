export const MIN_CROP_SIZE = 64;
export const ASPECT_PORTRAIT = 4 / 6;
export const ASPECT_LANDSCAPE = 6 / 4;

/**
 * Returns the target width/height aspect ratio for the given orientation.
 * @param {'portrait' | 'landscape'} orientation
 * @returns {number}
 */
export function getTargetAspect(orientation = 'portrait') {
  return orientation === 'landscape' ? ASPECT_LANDSCAPE : ASPECT_PORTRAIT;
}

/**
 * Clamps a crop box [x, y, w, h] to [0, pageWidth] x [0, pageHeight]
 * with a minimum box size of MIN_CROP_SIZE x MIN_CROP_SIZE (or page size if smaller).
 */
export function clampCropBox(box, pageWidth, pageHeight, minSize = MIN_CROP_SIZE) {
  const pw = Math.max(1, pageWidth);
  const ph = Math.max(1, pageHeight);
  const minW = Math.min(minSize, pw);
  const minH = Math.min(minSize, ph);

  let [x, y, w, h] = box;
  w = Math.max(minW, Math.min(pw, w));
  h = Math.max(minH, Math.min(ph, h));
  x = Math.max(0, Math.min(pw - w, x));
  y = Math.max(0, Math.min(ph - h, y));

  return [x, y, w, h];
}

/**
 * Creates a centered 4x6 (or 6x4) crop box on the given page dimensions.
 */
export function createCenteredCropBox(
  pageWidth,
  pageHeight,
  orientation = 'portrait',
  coverage = 0.72
) {
  const pw = Math.max(1, pageWidth);
  const ph = Math.max(1, pageHeight);
  const aspect = getTargetAspect(orientation);

  let w = pw * coverage;
  let h = w / aspect;

  if (h > ph * coverage) {
    h = ph * coverage;
    w = h * aspect;
  }

  const minW = Math.min(MIN_CROP_SIZE, pw);
  const minH = Math.min(MIN_CROP_SIZE, ph);
  if (w < minW) {
    w = minW;
    h = Math.min(ph, w / aspect);
  }
  if (h < minH) {
    h = minH;
    w = Math.min(pw, h * aspect);
  }

  const x = (pw - w) / 2;
  const y = (ph - h) / 2;
  return clampCropBox([x, y, w, h], pw, ph);
}

/**
 * Moves a crop box by (dx, dy) in natural page pixels without resizing it.
 */
export function moveCropBox(box, dx, dy, pageWidth, pageHeight) {
  const [x, y, w, h] = box;
  const nextX = Math.max(0, Math.min(pageWidth - w, x + dx));
  const nextY = Math.max(0, Math.min(pageHeight - h, y + dy));
  return [nextX, nextY, w, h];
}

/**
 * Snaps an existing crop box around its center to match targetAspect,
 * clamped to page bounds and minimum size.
 */
export function snapBoxToAspect(
  box,
  targetAspect,
  pageWidth,
  pageHeight,
  minSize = MIN_CROP_SIZE
) {
  const pw = Math.max(1, pageWidth);
  const ph = Math.max(1, pageHeight);
  const minW = Math.min(minSize, pw);
  const minH = Math.min(minSize, ph);

  const [x, y, w, h] = box;
  const cx = x + w / 2;
  const cy = y + h / 2;

  // Preserve area approximately when snapping to aspect
  const area = Math.max(minW * minH, w * h);
  let nextW = Math.sqrt(area * targetAspect);

  const maxW = Math.min(pw, ph * targetAspect);
  const effMinW = Math.min(maxW, Math.max(minW, minH * targetAspect));
  nextW = Math.max(effMinW, Math.min(maxW, nextW));
  const nextH = nextW / targetAspect;

  const nextX = Math.max(0, Math.min(pw - nextW, cx - nextW / 2));
  const nextY = Math.max(0, Math.min(ph - nextH, cy - nextH / 2));

  return clampCropBox([nextX, nextY, nextW, nextH], pw, ph, minSize);
}

/**
 * Converts a pointer delta in displayed CSS pixels to natural page pixels.
 */
export function displayDeltaToSourceDelta(
  dxDisplay,
  dyDisplay,
  displayWidth,
  displayHeight,
  pageWidth,
  pageHeight
) {
  const scaleX = displayWidth > 0 ? pageWidth / displayWidth : 1;
  const scaleY = displayHeight > 0 ? pageHeight / displayHeight : 1;
  return [dxDisplay * scaleX, dyDisplay * scaleY];
}

/**
 * Resizes a crop box from one of the 8 handles:
 * 'nw' | 'n' | 'ne' | 'w' | 'e' | 'sw' | 's' | 'se'
 */
export function resizeCropBox(
  startBox,
  handle,
  dx,
  dy,
  pageWidth,
  pageHeight,
  {
    lockAspect = true,
    targetAspect = ASPECT_PORTRAIT,
    minSize = MIN_CROP_SIZE
  } = {}
) {
  const pw = Math.max(1, pageWidth);
  const ph = Math.max(1, pageHeight);
  const minW = Math.min(minSize, pw);
  const minH = Math.min(minSize, ph);

  const [sx, sy, sw, sh] = startBox;
  const right = sx + sw;
  const bottom = sy + sh;

  if (!lockAspect) {
    let nextLeft = sx;
    let nextTop = sy;
    let nextRight = right;
    let nextBottom = bottom;

    if (handle.includes('w')) {
      nextLeft = Math.max(0, Math.min(right - minW, sx + dx));
    }
    if (handle.includes('e')) {
      nextRight = Math.min(pw, Math.max(sx + minW, right + dx));
    }
    if (handle.includes('n')) {
      nextTop = Math.max(0, Math.min(bottom - minH, sy + dy));
    }
    if (handle.includes('s')) {
      nextBottom = Math.min(ph, Math.max(sy + minH, bottom + dy));
    }

    return clampCropBox(
      [nextLeft, nextTop, nextRight - nextLeft, nextBottom - nextTop],
      pw,
      ph,
      minSize
    );
  }

  // Aspect-locked resizing
  const aspect = targetAspect > 0 ? targetAspect : ASPECT_PORTRAIT;
  const isCorner = handle.length === 2;

  if (isCorner) {
    const anchorX = handle.includes('w') ? right : sx;
    const anchorY = handle.includes('n') ? bottom : sy;

    const availW = handle.includes('w') ? anchorX : pw - anchorX;
    const availH = handle.includes('n') ? anchorY : ph - anchorY;

    const rawW = handle.includes('w') ? sw - dx : sw + dx;
    const rawH = handle.includes('n') ? sh - dy : sh + dy;

    const maxW = Math.min(availW, availH * aspect);
    const effMinW = Math.min(maxW, Math.max(minW, minH * aspect));

    // Choose whichever axis changed more proportionally
    const dwRatio = Math.abs(rawW - sw) / Math.max(1, sw);
    const dhRatio = Math.abs(rawH - sh) / Math.max(1, sh);
    let nextW = dwRatio >= dhRatio ? rawW : rawH * aspect;

    nextW = Math.max(effMinW, Math.min(maxW, nextW));
    const nextH = nextW / aspect;

    const nextX = handle.includes('w') ? anchorX - nextW : anchorX;
    const nextY = handle.includes('n') ? anchorY - nextH : anchorY;

    return clampCropBox([nextX, nextY, nextW, nextH], pw, ph, minSize);
  }

  // Edge handles ('n', 's', 'e', 'w') with aspect lock
  if (handle === 'n' || handle === 's') {
    const anchorY = handle === 'n' ? bottom : sy;
    const availH = handle === 'n' ? anchorY : ph - anchorY;
    const cx = sx + sw / 2;

    const rawH = handle === 'n' ? sh - dy : sh + dy;
    const maxH = Math.min(availH, pw / aspect);
    const effMinH = Math.min(maxH, Math.max(minH, minW / aspect));

    const nextH = Math.max(effMinH, Math.min(maxH, rawH));
    const nextW = nextH * aspect;

    const nextX = Math.max(0, Math.min(pw - nextW, cx - nextW / 2));
    const nextY = handle === 'n' ? anchorY - nextH : anchorY;

    return clampCropBox([nextX, nextY, nextW, nextH], pw, ph, minSize);
  }

  // 'e' or 'w'
  const anchorX = handle === 'w' ? right : sx;
  const availW = handle === 'w' ? anchorX : pw - anchorX;
  const cy = sy + sh / 2;

  const rawW = handle === 'w' ? sw - dx : sw + dx;
  const maxW = Math.min(availW, ph * aspect);
  const effMinW = Math.min(maxW, Math.max(minW, minH * aspect));

  const nextW = Math.max(effMinW, Math.min(maxW, rawW));
  const nextH = nextW / aspect;

  const nextX = handle === 'w' ? anchorX - nextW : anchorX;
  const nextY = Math.max(0, Math.min(ph - nextH, cy - nextH / 2));

  return clampCropBox([nextX, nextY, nextW, nextH], pw, ph, minSize);
}
