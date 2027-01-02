export const LABEL_TARGET_WIDTH = 1200;
export const LABEL_TARGET_HEIGHT = 1800;
export const LABEL_DPI = 300;
export const AUTO_ORIENT_DEADBAND_RATIO = 1.08;

export const FIT_MODES = {
  FIT: 'fit',
  FILL: 'fill'
};

export const THERMAL_PRESETS = {
  ORIGINAL: 'original',
  CRISP: 'crisp',
  THRESHOLD: 'threshold'
};

export const MARGIN_OPTIONS_MM = [0, 2, 4];
export const MIN_QUIET_ZONE_MM = 2;
export const INTEGER_SCALE_SMOOTHING_TOLERANCE = 0.02;

/**
 * Configures deterministic Canvas 2D image smoothing for sharp thermal barcodes.
 * Disables smoothing for 1-bit B&W threshold output or when `scale` is within
 * 0.02 of an integer >= 1. Otherwise enables high-quality resampling.
 */
export function configureCanvasSmoothing(
  ctx,
  { scale = 1, thermalPreset = THERMAL_PRESETS.ORIGINAL } = {}
) {
  if (!ctx) return false;

  const isThreshold = thermalPreset === THERMAL_PRESETS.THRESHOLD;
  const numericScale = Number(scale);
  const nearestInt = Math.round(numericScale);
  const isNearIntegerScale =
    Number.isFinite(numericScale) &&
    nearestInt >= 1 &&
    Math.abs(numericScale - nearestInt) <= INTEGER_SCALE_SMOOTHING_TOLERANCE + 1e-9;

  if (isThreshold || isNearIntegerScale) {
    ctx.imageSmoothingEnabled = false;
    return false;
  }

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  return true;
}

const IS_LITTLE_ENDIAN = (() => {
  const buffer = new ArrayBuffer(4);
  new Uint32Array(buffer)[0] = 0x0a0b0c0d;
  return new Uint8Array(buffer)[0] === 0x0d;
})();

const THRESHOLD_CUTOFF = 172;
const CRISP_BLACK_POINT = 85;
const CRISP_WHITE_POINT = 210;
const CRISP_SPAN = CRISP_WHITE_POINT - CRISP_BLACK_POINT;

const THRESHOLD_LUT_U8 = new Uint8Array(256);
const THRESHOLD_LUT_U32 = new Uint32Array(256);
const CRISP_LUT_U8 = new Uint8Array(256);
const CRISP_LUT_U32 = new Uint32Array(256);

function packGrayscaleRgba32(v) {
  return IS_LITTLE_ENDIAN
    ? (0xff000000 | (v << 16) | (v << 8) | v) >>> 0
    : ((v << 24) | (v << 16) | (v << 8) | 0xff) >>> 0;
}

for (let lum = 0; lum < 256; lum += 1) {
  const thresholdOut = lum < THRESHOLD_CUTOFF ? 0 : 255;
  THRESHOLD_LUT_U8[lum] = thresholdOut;
  THRESHOLD_LUT_U32[lum] = packGrayscaleRgba32(thresholdOut);

  let crispOut;
  if (lum <= CRISP_BLACK_POINT) {
    crispOut = 0;
  } else if (lum >= CRISP_WHITE_POINT) {
    crispOut = 255;
  } else {
    const t = (lum - CRISP_BLACK_POINT) / CRISP_SPAN;
    // Mild S-curve for sharp barcode edges while keeping anti-aliasing smooth
    const curved = t < 0.5 ? 2 * t * t : 1 - 2 * (1 - t) * (1 - t);
    crispOut = Math.round(curved * 255);
  }
  CRISP_LUT_U8[lum] = crispOut;
  CRISP_LUT_U32[lum] = packGrayscaleRgba32(crispOut);
}

/**
 * Converts a quiet-zone margin in millimeters to pixels at the given DPI (300 DPI for 4x6 @ 1200x1800).
 */
export function marginMmToPixels(marginMm = 0, dpi = LABEL_DPI) {
  const numeric = Number(marginMm);
  if (!Number.isFinite(numeric) || numeric <= 0) return 0;
  return Math.max(0, Math.round((numeric / 25.4) * dpi));
}

/**
 * Normalizes an angle in degrees to [0, 360).
 */
export function normalizeRotationDeg(deg = 0) {
  const numeric = Number.isFinite(deg) ? deg : 0;
  return ((numeric % 360) + 360) % 360;
}

/**
 * Resolves automatic 90° clockwise rotation by matching source and target orientations.
 * Skips rotation when either source or target aspect ratio is within the deadband
 * (such as near-square detections or square presets like 4x4).
 */
export function resolveAutoOrientation(
  srcW,
  srcH,
  targetW,
  targetH,
  deadbandRatio = AUTO_ORIENT_DEADBAND_RATIO
) {
  const safeSrcW = Number.isFinite(srcW) && srcW > 0 ? srcW : 1;
  const safeSrcH = Number.isFinite(srcH) && srcH > 0 ? srcH : 1;
  const safeTargetW = Number.isFinite(targetW) && targetW > 0 ? targetW : 1;
  const safeTargetH = Number.isFinite(targetH) && targetH > 0 ? targetH : 1;
  const safeDeadband =
    Number.isFinite(deadbandRatio) && deadbandRatio >= 1
      ? deadbandRatio
      : AUTO_ORIENT_DEADBAND_RATIO;

  const srcAspect = Math.max(safeSrcW, safeSrcH) / Math.min(safeSrcW, safeSrcH);
  const targetAspect =
    Math.max(safeTargetW, safeTargetH) / Math.min(safeTargetW, safeTargetH);

  if (srcAspect <= safeDeadband || targetAspect <= safeDeadband) {
    return 0;
  }

  const srcIsLandscape = safeSrcW > safeSrcH;
  const targetIsLandscape = safeTargetW > safeTargetH;
  return srcIsLandscape !== targetIsLandscape ? 90 : 0;
}

function applyThermalLut32Rounded(pixels32, lut32) {
  const pixelCount = pixels32.length;
  const pairEnd = pixelCount & ~1;
  let p = 0;
  for (; p < pairEnd; p += 2) {
    const px0 = pixels32[p];
    const px1 = pixels32[p + 1];
    pixels32[p] =
      lut32[
        (77 * (px0 & 0xff) +
          150 * ((px0 >>> 8) & 0xff) +
          29 * ((px0 >>> 16) & 0xff) +
          128) >>
          8
      ];
    pixels32[p + 1] =
      lut32[
        (77 * (px1 & 0xff) +
          150 * ((px1 >>> 8) & 0xff) +
          29 * ((px1 >>> 16) & 0xff) +
          128) >>
          8
      ];
  }
  if (p < pixelCount) {
    const px = pixels32[p];
    pixels32[p] =
      lut32[
        (77 * (px & 0xff) +
          150 * ((px >>> 8) & 0xff) +
          29 * ((px >>> 16) & 0xff) +
          128) >>
          8
      ];
  }
}

function applyThermalLut32Floored(pixels32, lut32) {
  const pixelCount = pixels32.length;
  const pairEnd = pixelCount & ~1;
  let p = 0;
  for (; p < pairEnd; p += 2) {
    const px0 = pixels32[p];
    const px1 = pixels32[p + 1];
    pixels32[p] =
      lut32[
        (77 * (px0 & 0xff) +
          150 * ((px0 >>> 8) & 0xff) +
          29 * ((px0 >>> 16) & 0xff)) >>
          8
      ];
    pixels32[p + 1] =
      lut32[
        (77 * (px1 & 0xff) +
          150 * ((px1 >>> 8) & 0xff) +
          29 * ((px1 >>> 16) & 0xff)) >>
          8
      ];
  }
  if (p < pixelCount) {
    const px = pixels32[p];
    pixels32[p] =
      lut32[
        (77 * (px & 0xff) +
          150 * ((px >>> 8) & 0xff) +
          29 * ((px >>> 16) & 0xff)) >>
          8
      ];
  }
}

/**
 * Applies a local Canvas 2D thermal enhancement pass to RGBA ImageData in place.
 * - 'original': leaves pixels unchanged
 * - 'crisp': grayscale + steep high-contrast curve for crisp thermal barcodes
 * - 'threshold': 1-bit monochrome thermal binarization (black/white only)
 */
export function applyThermalEnhancement(
  imageData,
  thermalPreset = THERMAL_PRESETS.ORIGINAL
) {
  if (
    !imageData ||
    !imageData.data ||
    thermalPreset === THERMAL_PRESETS.ORIGINAL
  ) {
    return imageData;
  }

  let lut32;
  let lut8;
  let lumBias;
  if (thermalPreset === THERMAL_PRESETS.THRESHOLD) {
    lut32 = THRESHOLD_LUT_U32;
    lut8 = THRESHOLD_LUT_U8;
    lumBias = 0;
  } else if (thermalPreset === THERMAL_PRESETS.CRISP) {
    lut32 = CRISP_LUT_U32;
    lut8 = CRISP_LUT_U8;
    lumBias = 128;
  } else {
    return imageData;
  }

  const data = imageData.data;

  if (
    data.buffer &&
    (data.byteOffset & 3) === 0 &&
    (data.byteLength & 3) === 0
  ) {
    const pixels32 = new Uint32Array(
      data.buffer,
      data.byteOffset,
      data.byteLength >>> 2
    );
    if (IS_LITTLE_ENDIAN) {
      if (lumBias !== 0) {
        applyThermalLut32Rounded(pixels32, lut32);
      } else {
        applyThermalLut32Floored(pixels32, lut32);
      }
    } else {
      const pixelCount = pixels32.length;
      for (let p = 0; p < pixelCount; p += 1) {
        const px = pixels32[p];
        const lum =
          (77 * ((px >>> 24) & 0xff) +
            150 * ((px >>> 16) & 0xff) +
            29 * ((px >>> 8) & 0xff) +
            lumBias) >>
          8;
        pixels32[p] = lut32[lum];
      }
    }
    return imageData;
  }

  const len = data.length;
  for (let i = 0; i + 3 < len; i += 4) {
    const lum =
      (77 * data[i] + 150 * data[i + 1] + 29 * data[i + 2] + lumBias) >> 8;
    const out = lut8[lum];
    data[i] = out;
    data[i + 1] = out;
    data[i + 2] = out;
    data[i + 3] = 255;
  }
  return imageData;
}

/**
 * Computes draw dimensions and rotation for rendering a cropped region [sx, sy, sw, sh]
 * onto a target canvas (default 1200x1800) with enforced quiet-zone padding.
 *
 * Source crops are automatically oriented 90° clockwise to match the target printable
 * orientation when both source and target fall outside the aspect-ratio deadband,
 * before applying any user rotationDeg.
 * - 'fit' (default): uniform contain scaling preserving exact source aspect ratio with
 *   at least MIN_QUIET_ZONE_MM (2 mm / 24 px at 300 DPI) of white quiet-zone padding,
 *   honoring larger user-selected margins.
 * - 'fill': uniform aspect-preserving contain scaling inside the minimum 2 mm quiet-zone
 *   floor so label size is maximized without distorting barcodes or clipping quiet zones.
 */
export function computeLabelDrawLayout({
  sw,
  sh,
  rotationDeg = 0,
  fitMode = FIT_MODES.FIT,
  marginMm = 0,
  targetWidth = LABEL_TARGET_WIDTH,
  targetHeight = LABEL_TARGET_HEIGHT
}) {
  const safeSw = Math.max(1, Number.isFinite(sw) ? sw : 1);
  const safeSh = Math.max(1, Number.isFinite(sh) ? sh : 1);
  const safeTargetW = Math.max(1, Number.isFinite(targetWidth) ? targetWidth : LABEL_TARGET_WIDTH);
  const safeTargetH = Math.max(1, Number.isFinite(targetHeight) ? targetHeight : LABEL_TARGET_HEIGHT);

  const maxMarginPx = Math.floor(Math.min(safeTargetW, safeTargetH) / 4);
  const minQuietZonePx = marginMmToPixels(MIN_QUIET_ZONE_MM);
  const requestedMarginPx = marginMmToPixels(marginMm);
  const effectiveMarginPx =
    fitMode === FIT_MODES.FILL
      ? Math.min(minQuietZonePx, maxMarginPx)
      : Math.min(Math.max(requestedMarginPx, minQuietZonePx), maxMarginPx);

  const printableW = Math.max(1, safeTargetW - effectiveMarginPx * 2);
  const printableH = Math.max(1, safeTargetH - effectiveMarginPx * 2);

  const baseRotation = resolveAutoOrientation(safeSw, safeSh, printableW, printableH);
  const totalRotation = normalizeRotationDeg(baseRotation + rotationDeg);
  const isQuarterTurn = totalRotation % 180 !== 0;

  const orientedWidth = isQuarterTurn ? safeSh : safeSw;
  const orientedHeight = isQuarterTurn ? safeSw : safeSh;

  const scale = Math.min(printableW / orientedWidth, printableH / orientedHeight);
  const scaleX = scale;
  const scaleY = scale;
  const drawW = safeSw * scaleX;
  const drawH = safeSh * scaleY;

  return {
    canvasWidth: safeTargetW,
    canvasHeight: safeTargetH,
    marginPx: effectiveMarginPx,
    effectiveMarginPx,
    printableWidth: printableW,
    printableHeight: printableH,
    baseRotation,
    totalRotation,
    isQuarterTurn,
    drawW,
    drawH,
    scale,
    scaleX,
    scaleY
  };
}

/**
 * Computes the clamped integer bounding box of rotated drawn label content within
 * the provided clip bounds. Floors the origin and ceils the opposite edge so
 * anti-aliased edge pixels are never clipped.
 */
export function computeDrawnContentRect({
  drawW,
  drawH,
  totalRotation = 0,
  centerX,
  centerY,
  boundsX = 0,
  boundsY = 0,
  boundsWidth,
  boundsHeight,
  canvasWidth,
  canvasHeight
}) {
  const safeBoundsW = Number.isFinite(boundsWidth) ? boundsWidth : canvasWidth || 0;
  const safeBoundsH = Number.isFinite(boundsHeight) ? boundsHeight : canvasHeight || 0;
  const cx = Number.isFinite(centerX) ? centerX : boundsX + safeBoundsW / 2;
  const cy = Number.isFinite(centerY) ? centerY : boundsY + safeBoundsH / 2;

  let bboxW;
  let bboxH;
  if (totalRotation % 180 === 0) {
    bboxW = drawW;
    bboxH = drawH;
  } else if (totalRotation % 90 === 0) {
    bboxW = drawH;
    bboxH = drawW;
  } else {
    const rad = (totalRotation * Math.PI) / 180;
    const absCos = Math.abs(Math.cos(rad));
    const absSin = Math.abs(Math.sin(rad));
    bboxW = drawW * absCos + drawH * absSin;
    bboxH = drawW * absSin + drawH * absCos;
  }

  const halfW = bboxW / 2;
  const halfH = bboxH / 2;

  const minX = Math.max(0, Math.floor(boundsX));
  const minY = Math.max(0, Math.floor(boundsY));
  const maxX = Math.max(minX, Math.ceil(boundsX + safeBoundsW));
  const maxY = Math.max(minY, Math.ceil(boundsY + safeBoundsH));

  const x0 = Math.max(minX, Math.min(maxX, Math.floor(cx - halfW)));
  const y0 = Math.max(minY, Math.min(maxY, Math.floor(cy - halfH)));
  const x1 = Math.max(minX, Math.min(maxX, Math.ceil(cx + halfW)));
  const y1 = Math.max(minY, Math.min(maxY, Math.ceil(cy + halfH)));

  return {
    x: x0,
    y: y0,
    width: Math.max(0, x1 - x0),
    height: Math.max(0, y1 - y0)
  };
}

/**
 * Applies thermal enhancement strictly within the rotated drawn label bounds
 * clamped to the provided region, leaving surrounding pixels (such as cut guides) untouched.
 */
export function applyThermalEnhancementToRegion(
  ctx,
  thermalPreset = THERMAL_PRESETS.ORIGINAL,
  region
) {
  if (
    !ctx ||
    !region ||
    thermalPreset === THERMAL_PRESETS.ORIGINAL ||
    typeof ctx.getImageData !== 'function' ||
    typeof ctx.putImageData !== 'function'
  ) {
    return null;
  }

  const rect = computeDrawnContentRect(region);
  if (rect.width <= 0 || rect.height <= 0) {
    return null;
  }

  const imageData = ctx.getImageData(rect.x, rect.y, rect.width, rect.height);
  applyThermalEnhancement(imageData, thermalPreset);
  ctx.putImageData(imageData, rect.x, rect.y);
  return rect;
}

/**
 * Synchronously renders a source crop onto a canonical portrait 4x6 canvas.
 * Always produces a targetWidth x targetHeight (1200x1800) white-backed canvas
 * with optional quiet-zone margin padding and thermal enhancement preset.
 */
export function renderCroppedLabelToCanvas(
  canvas,
  cropSpec,
  {
    rotationDeg = 0,
    fitMode = FIT_MODES.FIT,
    marginMm = 0,
    thermalPreset = THERMAL_PRESETS.ORIGINAL,
    targetWidth = LABEL_TARGET_WIDTH,
    targetHeight = LABEL_TARGET_HEIGHT
  } = {}
) {
  if (!canvas || !cropSpec || !cropSpec.source) return null;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;

  const { source, sx, sy, sw, sh } = cropSpec;
  const layout = computeLabelDrawLayout({
    sw,
    sh,
    rotationDeg,
    fitMode,
    marginMm,
    targetWidth,
    targetHeight
  });

  canvas.width = layout.canvasWidth;
  canvas.height = layout.canvasHeight;
  ctx.fillStyle = 'white';
  ctx.fillRect(0, 0, layout.canvasWidth, layout.canvasHeight);

  ctx.save();
  configureCanvasSmoothing(ctx, { scale: layout.scale, thermalPreset });
  ctx.translate(layout.canvasWidth / 2, layout.canvasHeight / 2);
  if (layout.totalRotation !== 0) {
    ctx.rotate((layout.totalRotation * Math.PI) / 180);
  }
  ctx.drawImage(
    source,
    sx,
    sy,
    sw,
    sh,
    -layout.drawW / 2,
    -layout.drawH / 2,
    layout.drawW,
    layout.drawH
  );
  ctx.restore();

  applyThermalEnhancementToRegion(ctx, thermalPreset, layout);

  return layout;
}
