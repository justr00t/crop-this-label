export const LABEL_TARGET_WIDTH = 1200;
export const LABEL_TARGET_HEIGHT = 1800;

export const FIT_MODES = {
  FIT: 'fit',
  FILL: 'fill'
};

/**
 * Normalizes an angle in degrees to [0, 360).
 */
export function normalizeRotationDeg(deg = 0) {
  const numeric = Number.isFinite(deg) ? deg : 0;
  return ((numeric % 360) + 360) % 360;
}

/**
 * Computes draw dimensions and rotation for rendering a cropped region [sx, sy, sw, sh]
 * onto a canonical portrait 4x6 canvas (default 1200x1800).
 *
 * Wide detections (sw > sh) are automatically oriented 90° clockwise to portrait before
 * applying any user rotationDeg.
 * - 'fit' (default): uniform contain scaling preserving exact source aspect ratio with
 *   centered white margins so barcodes never stretch.
 * - 'fill': edge-to-edge scaling filling the full 4x6 canvas.
 */
export function computeLabelDrawLayout({
  sw,
  sh,
  rotationDeg = 0,
  fitMode = FIT_MODES.FIT,
  targetWidth = LABEL_TARGET_WIDTH,
  targetHeight = LABEL_TARGET_HEIGHT
}) {
  const safeSw = Math.max(1, Number.isFinite(sw) ? sw : 1);
  const safeSh = Math.max(1, Number.isFinite(sh) ? sh : 1);
  const safeTargetW = Math.max(1, Number.isFinite(targetWidth) ? targetWidth : LABEL_TARGET_WIDTH);
  const safeTargetH = Math.max(1, Number.isFinite(targetHeight) ? targetHeight : LABEL_TARGET_HEIGHT);

  const baseRotation = safeSw > safeSh ? 90 : 0;
  const totalRotation = normalizeRotationDeg(baseRotation + rotationDeg);
  const isQuarterTurn = totalRotation % 180 !== 0;

  const orientedWidth = isQuarterTurn ? safeSh : safeSw;
  const orientedHeight = isQuarterTurn ? safeSw : safeSh;

  let drawW;
  let drawH;
  let scale;

  if (fitMode === FIT_MODES.FILL) {
    drawW = isQuarterTurn ? safeTargetH : safeTargetW;
    drawH = isQuarterTurn ? safeTargetW : safeTargetH;
    scale = Math.min(safeTargetW / orientedWidth, safeTargetH / orientedHeight);
  } else {
    scale = Math.min(safeTargetW / orientedWidth, safeTargetH / orientedHeight);
    drawW = safeSw * scale;
    drawH = safeSh * scale;
  }

  return {
    canvasWidth: safeTargetW,
    canvasHeight: safeTargetH,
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
 * Always produces a targetWidth x targetHeight (1200x1800) white-backed canvas.
 */
export function renderCroppedLabelToCanvas(
  canvas,
  cropSpec,
  {
    rotationDeg = 0,
    fitMode = FIT_MODES.FIT,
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

  return layout;
}
