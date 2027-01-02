import {
  FIT_MODES,
  THERMAL_PRESETS,
  applyThermalEnhancementToRegion,
  marginMmToPixels,
  normalizeRotationDeg,
  renderCroppedLabelToCanvas,
  resolveAutoOrientation
} from './labelRenderer.js';
import {
  MAX_PRESET_CANVAS_EDGE,
  MAX_PRESET_CANVAS_PIXELS,
  isSheetPreset
} from './labelPresets.js';

const CUT_GUIDE_STROKE = '#9b958e';
const CUT_GUIDE_LINE_WIDTH = 2;
const CUT_GUIDE_DASH = [16, 12];

/**
 * Computes cell geometry and calibrated safe margins for each slot in a sheet preset.
 * Safe margins guarantee that drawn labels never touch sheet edges or dashed cut lines.
 */
export function computeSheetSlotRects(preset) {
  if (!preset || !isSheetPreset(preset)) {
    return [];
  }

  const cols = Math.max(1, preset.cols || 1);
  const rows = Math.max(1, preset.rows || 1);
  const cellW = preset.widthPx / cols;
  const cellH = preset.heightPx / rows;
  const outerMargin = preset.outerMarginPx ?? 75;
  const innerGutter = preset.innerGutterHalfPx ?? 50;

  const rects = [];
  for (let row = 0; row < rows; row += 1) {
    for (let col = 0; col < cols; col += 1) {
      const index = row * cols + col;
      const cellX = col * cellW;
      const cellY = row * cellH;

      const marginLeft = col === 0 ? outerMargin : innerGutter;
      const marginRight = col === cols - 1 ? outerMargin : innerGutter;
      const marginTop = row === 0 ? outerMargin : innerGutter;
      const marginBottom = row === rows - 1 ? outerMargin : innerGutter;

      const safeX = cellX + marginLeft;
      const safeY = cellY + marginTop;
      const safeW = Math.max(1, cellW - marginLeft - marginRight);
      const safeH = Math.max(1, cellH - marginTop - marginBottom);

      rects.push({
        index,
        label: preset.slotLabels?.[index] || `Slot ${index + 1}`,
        ariaLabel: preset.slotAriaLabels?.[index] || `Slot ${index + 1}`,
        cellX,
        cellY,
        cellW,
        cellH,
        safeX,
        safeY,
        safeW,
        safeH,
        centerX: safeX + safeW / 2,
        centerY: safeY + safeH / 2
      });
    }
  }

  return rects;
}

/**
 * Computes dashed cut-line segments strictly along inter-slot boundaries.
 * Returns an empty array for thermal presets.
 */
export function computeCutLines(preset) {
  if (!preset || !isSheetPreset(preset)) {
    return [];
  }

  const cols = Math.max(1, preset.cols || 1);
  const rows = Math.max(1, preset.rows || 1);
  const lines = [];

  for (let row = 1; row < rows; row += 1) {
    const y = Math.round((preset.heightPx * row) / rows);
    lines.push({ x1: 0, y1: y, x2: preset.widthPx, y2: y });
  }

  for (let col = 1; col < cols; col += 1) {
    const x = Math.round((preset.widthPx * col) / cols);
    lines.push({ x1: x, y1: 0, x2: x, y2: preset.heightPx });
  }

  return lines;
}

/**
 * Computes aspect-preserving draw dimensions and rotation for placing a cropped label
 * inside a target sheet slot.
 *
 * Orientation is resolved directly against the slot's safe bounding box using
 * `resolveAutoOrientation` (skipping rotation inside the aspect-ratio deadband)
 * before applying any user `rotationDeg`.
 */
export function computeSlotLabelPlacement(
  { sw, sh, rotationDeg = 0 },
  slotRect
) {
  const safeSw = Math.max(1, Number.isFinite(sw) ? sw : 1);
  const safeSh = Math.max(1, Number.isFinite(sh) ? sh : 1);
  const safeBoxW = Math.max(1, Number.isFinite(slotRect?.safeW) ? slotRect.safeW : 1);
  const safeBoxH = Math.max(1, Number.isFinite(slotRect?.safeH) ? slotRect.safeH : 1);

  const baseRotation = resolveAutoOrientation(safeSw, safeSh, safeBoxW, safeBoxH);
  const labelRotation = normalizeRotationDeg(baseRotation + rotationDeg);
  const slotRotation = 0;
  const totalRotation = normalizeRotationDeg(labelRotation + slotRotation);
  const isQuarterTurn = totalRotation % 180 !== 0;

  const orientedWidth = isQuarterTurn ? safeSh : safeSw;
  const orientedHeight = isQuarterTurn ? safeSw : safeSh;

  const scale = Math.min(safeBoxW / orientedWidth, safeBoxH / orientedHeight);
  const drawW = safeSw * scale;
  const drawH = safeSh * scale;

  return {
    baseRotation,
    labelRotation,
    slotRotation,
    totalRotation,
    isQuarterTurn,
    drawW,
    drawH,
    scale,
    centerX: slotRect.centerX,
    centerY: slotRect.centerY
  };
}

/**
 * Packs a list of detected labels into sheet groups of size `slotsPerSheet`.
 */
export function packDetectionsIntoSheets(detections, slotsPerSheet = 1) {
  const list = Array.isArray(detections) ? detections : [];
  const perSheet = Math.max(1, Math.floor(Number(slotsPerSheet) || 1));
  const sheets = [];

  for (let i = 0; i < list.length; i += perSheet) {
    sheets.push(list.slice(i, i + perSheet));
  }

  return sheets;
}

/**
 * Packs flattened ready queue entries (from `collectReadyLabels`) or already-flattened
 * detection objects into sheet chunks of size `slotsPerSheet` and resolves the active
 * sheet index, chunk, total sheet count, and filled slot count for the active sheet.
 */
export function packQueueLabelsIntoSheets(
  readyEntries,
  slotsPerSheet = 1,
  { activeQueueId = null, activeLabelId = null, fallbackIndex = 0 } = {}
) {
  const list = Array.isArray(readyEntries) ? readyEntries : [];
  const perSheet = Math.max(1, Math.floor(Number(slotsPerSheet) || 1));

  const flatDetections = [];
  for (const entry of list) {
    if (!entry) continue;
    if (entry.detection) {
      const queueItemId =
        entry.queueItem?.id ?? entry.detection.queueItemId ?? null;
      flatDetections.push({
        ...entry.detection,
        queueItemId
      });
    } else {
      flatDetections.push(entry);
    }
  }

  const totalLabels = flatDetections.length;
  const sheets = packDetectionsIntoSheets(flatDetections, perSheet);
  const totalSheets = Math.max(1, sheets.length);

  if (totalLabels === 0) {
    return {
      flatDetections,
      sheets,
      globalIndex: 0,
      activeSheetIndex: 0,
      activeSheetPageNum: 1,
      activeSheetChunk: [],
      totalSheets: 1,
      totalLabels: 0,
      filledSlotCount: 0
    };
  }

  let matchedIndex = -1;
  if (activeLabelId) {
    if (activeQueueId) {
      matchedIndex = flatDetections.findIndex(
        (cand) =>
          cand?.id === activeLabelId && cand?.queueItemId === activeQueueId
      );
    }
    if (matchedIndex < 0) {
      matchedIndex = flatDetections.findIndex(
        (cand) => cand?.id === activeLabelId
      );
    }
  }

  if (matchedIndex < 0 && activeQueueId) {
    const safeFallback = Math.max(0, Math.floor(Number(fallbackIndex) || 0));
    let withinQueueCount = 0;
    for (let i = 0; i < totalLabels; i += 1) {
      if (flatDetections[i]?.queueItemId === activeQueueId) {
        if (withinQueueCount === safeFallback) {
          matchedIndex = i;
          break;
        }
        withinQueueCount += 1;
      }
    }
  }

  const globalIndex =
    matchedIndex >= 0
      ? matchedIndex
      : Math.min(
          totalLabels - 1,
          Math.max(0, Math.floor(Number(fallbackIndex) || 0))
        );
  const activeSheetIndex = Math.min(
    totalSheets - 1,
    Math.floor(globalIndex / perSheet)
  );
  const activeSheetChunk = sheets[activeSheetIndex] || [];

  return {
    flatDetections,
    sheets,
    globalIndex,
    activeSheetIndex,
    activeSheetPageNum: activeSheetIndex + 1,
    activeSheetChunk,
    totalSheets,
    totalLabels,
    filledSlotCount: activeSheetChunk.length
  };
}

/**
 * Validates that a preset's pixel dimensions obey browser canvas guardrails.
 */
export function isWithinCanvasGuardrails(widthPx, heightPx) {
  return (
    widthPx > 0 &&
    heightPx > 0 &&
    widthPx <= MAX_PRESET_CANVAS_EDGE &&
    heightPx <= MAX_PRESET_CANVAS_EDGE &&
    widthPx * heightPx <= MAX_PRESET_CANVAS_PIXELS
  );
}

/**
 * Initializes a canvas to the preset's 300 DPI dimensions with a solid white background.
 */
export function initPresetSheetCanvas(canvas, preset) {
  if (!canvas || !preset) return null;
  if (!isWithinCanvasGuardrails(preset.widthPx, preset.heightPx)) {
    return null;
  }
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;

  canvas.width = preset.widthPx;
  canvas.height = preset.heightPx;
  ctx.fillStyle = 'white';
  ctx.fillRect(0, 0, preset.widthPx, preset.heightPx);
  return ctx;
}

/**
 * Insets a sheet slot's safe rectangle by a quiet-zone margin in millimeters (at 300 DPI),
 * clamped to at most 1/4 of the smaller slot dimension so the printable box never collapses.
 */
export function insetSlotRectByMargin(slotRect, marginMm = 0) {
  if (!slotRect) return null;
  const rawMarginPx = marginMmToPixels(marginMm);
  const maxMarginPx = Math.floor(Math.min(slotRect.safeW, slotRect.safeH) / 4);
  const marginPx = Math.min(rawMarginPx, Math.max(0, maxMarginPx));
  const safeX = slotRect.safeX + marginPx;
  const safeY = slotRect.safeY + marginPx;
  const safeW = Math.max(1, slotRect.safeW - marginPx * 2);
  const safeH = Math.max(1, slotRect.safeH - marginPx * 2);

  return {
    ...slotRect,
    safeX,
    safeY,
    safeW,
    safeH,
    marginPx,
    centerX: safeX + safeW / 2,
    centerY: safeY + safeH / 2
  };
}

/**
 * Draws a single cropped label into a specific slot of an initialized sheet canvas,
 * applying optional quiet-zone margin padding and slot-scoped thermal enhancement
 * strictly inside the slot safe rect before cut guides are drawn.
 */
export function drawLabelInSheetSlot(
  ctx,
  preset,
  slotIndex,
  cropSpec,
  rotationDeg = 0,
  {
    marginMm = 0,
    thermalPreset = THERMAL_PRESETS.ORIGINAL
  } = {}
) {
  if (!ctx || !preset || !cropSpec || !cropSpec.source) return null;
  const slots = computeSheetSlotRects(preset);
  const clampedIdx = Math.max(0, Math.min(slots.length - 1, Math.floor(slotIndex || 0)));
  const slot = slots[clampedIdx];
  if (!slot) return null;

  const insetSlot = insetSlotRectByMargin(slot, marginMm);
  const { source, sx, sy, sw, sh } = cropSpec;
  const placement = computeSlotLabelPlacement(
    { sw, sh, rotationDeg },
    insetSlot
  );

  ctx.save();
  if (typeof ctx.beginPath === 'function' && typeof ctx.rect === 'function' && typeof ctx.clip === 'function') {
    ctx.beginPath();
    ctx.rect(insetSlot.safeX, insetSlot.safeY, insetSlot.safeW, insetSlot.safeH);
    ctx.clip();
  }
  ctx.translate(placement.centerX, placement.centerY);
  if (placement.totalRotation !== 0) {
    ctx.rotate((placement.totalRotation * Math.PI) / 180);
  }
  ctx.drawImage(
    source,
    sx,
    sy,
    sw,
    sh,
    -placement.drawW / 2,
    -placement.drawH / 2,
    placement.drawW,
    placement.drawH
  );
  ctx.restore();

  applyThermalEnhancementToRegion(ctx, thermalPreset, {
    drawW: placement.drawW,
    drawH: placement.drawH,
    totalRotation: placement.totalRotation,
    centerX: placement.centerX,
    centerY: placement.centerY,
    boundsX: insetSlot.safeX,
    boundsY: insetSlot.safeY,
    boundsWidth: insetSlot.safeW,
    boundsHeight: insetSlot.safeH
  });

  return {
    ...placement,
    marginPx: insetSlot.marginPx
  };
}

/**
 * Draws light dashed cut lines along inter-slot boundaries on an initialized sheet canvas.
 */
export function drawSheetCutGuides(ctx, preset) {
  if (!ctx || !preset || !isSheetPreset(preset)) return 0;
  const lines = computeCutLines(preset);
  if (lines.length === 0) return 0;

  ctx.save();
  ctx.strokeStyle = CUT_GUIDE_STROKE;
  ctx.lineWidth = CUT_GUIDE_LINE_WIDTH;
  if (typeof ctx.setLineDash === 'function') {
    ctx.setLineDash(CUT_GUIDE_DASH);
  }
  for (const line of lines) {
    ctx.beginPath();
    ctx.moveTo(line.x1, line.y1);
    ctx.lineTo(line.x2, line.y2);
    ctx.stroke();
  }
  ctx.restore();
  return lines.length;
}

/**
 * Renders either a single thermal label or a composed multi-up sheet onto `canvas`.
 */
export function renderPresetToCanvas(
  canvas,
  preset,
  entries,
  {
    fitMode = FIT_MODES.FIT,
    marginMm = 0,
    thermalPreset = THERMAL_PRESETS.ORIGINAL,
    showCutGuides = true
  } = {}
) {
  if (!canvas || !preset || !Array.isArray(entries) || entries.length === 0) {
    return null;
  }
  if (!isWithinCanvasGuardrails(preset.widthPx, preset.heightPx)) {
    return null;
  }

  if (!isSheetPreset(preset)) {
    const primary = entries[0];
    if (!primary?.cropSpec) return null;
    return renderCroppedLabelToCanvas(canvas, primary.cropSpec, {
      rotationDeg: primary.rotationDeg || 0,
      fitMode,
      marginMm,
      thermalPreset,
      targetWidth: preset.widthPx,
      targetHeight: preset.heightPx
    });
  }

  const ctx = initPresetSheetCanvas(canvas, preset);
  if (!ctx) return null;

  const placements = [];
  for (const entry of entries) {
    if (!entry?.cropSpec) continue;
    const placement = drawLabelInSheetSlot(
      ctx,
      preset,
      entry.slotIndex ?? 0,
      entry.cropSpec,
      entry.rotationDeg || 0,
      { marginMm, thermalPreset }
    );
    if (placement) {
      placements.push(placement);
    }
  }

  if (showCutGuides) {
    drawSheetCutGuides(ctx, preset);
  }

  return {
    canvasWidth: preset.widthPx,
    canvasHeight: preset.heightPx,
    placements
  };
}
