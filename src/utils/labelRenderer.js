export const LABEL_TARGET_WIDTH = 1200;
export const LABEL_TARGET_HEIGHT = 1800;
export const LABEL_DPI = 300;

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

  const data = imageData.data;
  const len = data.length;

  if (thermalPreset === THERMAL_PRESETS.THRESHOLD) {
    const cutoff = 172;
    for (let i = 0; i < len; i += 4) {
      const lum = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
      const out = lum < cutoff ? 0 : 255;
      data[i] = out;
      data[i + 1] = out;
      data[i + 2] = out;
      data[i + 3] = 255;
    }
    return imageData;
  }

  if (thermalPreset === THERMAL_PRESETS.CRISP) {
    // High-contrast barcode curve: crush darks <= 85 toward pure black,
    // clean near-white backgrounds >= 210 to pure white, steepen midtones.
    const blackPoint = 85;
    const whitePoint = 210;
    const span = whitePoint - blackPoint;
    for (let i = 0; i < len; i += 4) {
      const lum = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
      let out;
      if (lum <= blackPoint) {
        out = 0;
      } else if (lum >= whitePoint) {
        out = 255;
      } else {
        const t = (lum - blackPoint) / span;
        // Mild S-curve for sharp barcode edges while keeping anti-aliasing smooth
        const curved = t < 0.5 ? 2 * t * t : 1 - 2 * (1 - t) * (1 - t);
        out = Math.round(curved * 255);
      }
      data[i] = out;
      data[i + 1] = out;
      data[i + 2] = out;
      data[i + 3] = 255;
    }
    return imageData;
  }

  return imageData;
}

/**
 * Computes draw dimensions and rotation for rendering a cropped region [sx, sy, sw, sh]
 * onto a canonical portrait 4x6 canvas (default 1200x1800) with optional quiet-zone margin padding.
 *
 * Wide detections (sw > sh) are automatically oriented 90° clockwise to portrait before
 * applying any user rotationDeg.
 * - 'fit' (default): uniform contain scaling preserving exact source aspect ratio with
 *   centered white margins so barcodes never stretch.
 * - 'fill': edge-to-edge scaling filling the printable area inside the margin.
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

  const marginPx = Math.min(
    marginMmToPixels(marginMm),
    Math.floor(Math.min(safeTargetW, safeTargetH) / 4)
  );
  const printableW = Math.max(1, safeTargetW - marginPx * 2);
  const printableH = Math.max(1, safeTargetH - marginPx * 2);

  const baseRotation = safeSw > safeSh ? 90 : 0;
  const totalRotation = normalizeRotationDeg(baseRotation + rotationDeg);
  const isQuarterTurn = totalRotation % 180 !== 0;

  const orientedWidth = isQuarterTurn ? safeSh : safeSw;
  const orientedHeight = isQuarterTurn ? safeSw : safeSh;

  let drawW;
  let drawH;
  let scale;

  if (fitMode === FIT_MODES.FILL) {
    drawW = isQuarterTurn ? printableH : printableW;
    drawH = isQuarterTurn ? printableW : printableH;
    scale = Math.min(printableW / orientedWidth, printableH / orientedHeight);
  } else {
    scale = Math.min(printableW / orientedWidth, printableH / orientedHeight);
    drawW = safeSw * scale;
    drawH = safeSh * scale;
  }

  return {
    canvasWidth: safeTargetW,
    canvasHeight: safeTargetH,
    marginPx,
    printableWidth: printableW,
    printableHeight: printableH,
    baseRotation,
    totalRotation,
    isQuarterTurn,
    drawW,
    drawH,
    scale
  };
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
  const ctx = canvas.getContext('2d');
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

  if (
    thermalPreset !== THERMAL_PRESETS.ORIGINAL &&
    typeof ctx.getImageData === 'function' &&
    typeof ctx.putImageData === 'function'
  ) {
    const imageData = ctx.getImageData(
      0,
      0,
      layout.canvasWidth,
      layout.canvasHeight
    );
    applyThermalEnhancement(imageData, thermalPreset);
    ctx.putImageData(imageData, 0, 0);
  }

  return layout;
}
