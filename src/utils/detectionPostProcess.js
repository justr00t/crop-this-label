export const DETECTION_TARGET_SIZE = 640;
export const DEFAULT_NUM_ANCHORS = 8400;
export const DEFAULT_CONFIDENCE_THRESHOLD = 0.15;
export const DEFAULT_IOU_THRESHOLD = 0.5;
export const DEFAULT_CONTAINMENT_THRESHOLD = 0.85;
export const DEFAULT_MAX_DETECTIONS = 8;
export const DEFAULT_PADDING_RATIO = 0.015;
export const DEFAULT_MIN_PADDING_PX = 2;
export const DEFAULT_MIN_BOX_SIZE_PX = 4;

/**
 * Converts RGBA pixel data into a normalized [1, 3, targetSize, targetSize] CHW
 * Float32Array suitable for the ONNX YOLOv8 label detector.
 */
export function preprocessRgbaToNchw(
  data,
  width,
  height,
  targetSize = DETECTION_TARGET_SIZE
) {
  const pixelCount = targetSize * targetSize;
  const tensorData = new Float32Array(3 * pixelCount);
  const xRatio = width / targetSize;
  const yRatio = height / targetSize;

  if (width === targetSize && height === targetSize) {
    const gOffset = pixelCount;
    const bOffset = pixelCount * 2;
    for (let i = 0, src = 0; i < pixelCount; i++, src += 4) {
      tensorData[i] = data[src] / 255.0;
      tensorData[gOffset + i] = data[src + 1] / 255.0;
      tensorData[bOffset + i] = data[src + 2] / 255.0;
    }
    return [tensorData, xRatio, yRatio];
  }

  for (let y = 0; y < targetSize; y++) {
    for (let x = 0; x < targetSize; x++) {
      const srcX = Math.floor(x * xRatio);
      const srcY = Math.floor(y * yRatio);
      const srcIndex = (srcY * width + srcX) * 4;

      const dR = 0 * pixelCount + y * targetSize + x;
      const dG = 1 * pixelCount + y * targetSize + x;
      const dB = 2 * pixelCount + y * targetSize + x;

      tensorData[dR] = data[srcIndex] / 255.0;
      tensorData[dG] = data[srcIndex + 1] / 255.0;
      tensorData[dB] = data[srcIndex + 2] / 255.0;
    }
  }
  return [tensorData, xRatio, yRatio];
}

function hasValidLetterbox(letterbox) {
  return Boolean(
    letterbox &&
      Number.isFinite(letterbox.scale) &&
      letterbox.scale > 0 &&
      Number.isFinite(letterbox.padX) &&
      Number.isFinite(letterbox.padY)
  );
}

/**
 * Computes the area of a bounding box [x, y, w, h], returning 0 for invalid or
 * non-positive dimensions.
 */
export function computeBoxArea(box) {
  if (!box || box.length < 4) return 0;
  const w = box[2];
  const h = box[3];
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) {
    return 0;
  }
  return w * h;
}

/**
 * Computes the axis-aligned intersection area of two [x, y, w, h] boxes.
 */
export function computeIntersectionArea(boxA, boxB) {
  if (!boxA || !boxB || boxA.length < 4 || boxB.length < 4) return 0;
  const [ax, ay, aw, ah] = boxA;
  const [bx, by, bw, bh] = boxB;
  if (
    !Number.isFinite(ax) ||
    !Number.isFinite(ay) ||
    !Number.isFinite(aw) ||
    !Number.isFinite(ah) ||
    !Number.isFinite(bx) ||
    !Number.isFinite(by) ||
    !Number.isFinite(bw) ||
    !Number.isFinite(bh) ||
    aw <= 0 ||
    ah <= 0 ||
    bw <= 0 ||
    bh <= 0
  ) {
    return 0;
  }

  const xA = Math.max(ax, bx);
  const yA = Math.max(ay, by);
  const xB = Math.min(ax + aw, bx + bw);
  const yB = Math.min(ay + ah, by + bh);
  const interW = Math.max(0, xB - xA);
  const interH = Math.max(0, yB - yA);
  return interW * interH;
}

/**
 * Computes Intersection-over-Union for two [x, y, w, h] boxes, guarded against
 * zero-area boxes and zero union denominators (never returns NaN).
 */
export function computeBoxIoU(boxA, boxB) {
  const areaA = computeBoxArea(boxA);
  const areaB = computeBoxArea(boxB);
  if (areaA <= 0 || areaB <= 0) return 0;

  const interArea = computeIntersectionArea(boxA, boxB);
  const unionArea = areaA + areaB - interArea;
  if (!Number.isFinite(unionArea) || unionArea <= 0) return 0;

  return Math.min(1, interArea / unionArea);
}

/**
 * Computes intersection over candidate box area (how much of candidateBox is
 * contained within referenceBox), guarded against zero-area candidates.
 */
export function computeBoxContainment(candidateBox, referenceBox) {
  const candArea = computeBoxArea(candidateBox);
  if (candArea <= 0) return 0;

  const interArea = computeIntersectionArea(candidateBox, referenceBox);
  return Math.min(1, interArea / candArea);
}

/**
 * Applies adaptive symmetric padding to a raw [x, y, w, h] box in detection
 * space, rounds origins outward with Math.floor and extents outward with
 * Math.ceil, and clamps the result to [0, imgWidth] x [0, imgHeight].
 */
export function padAndClampBoundingBox(
  rawBox,
  imgWidth,
  imgHeight,
  {
    paddingRatio = DEFAULT_PADDING_RATIO,
    minPaddingPx = DEFAULT_MIN_PADDING_PX
  } = {}
) {
  const [rawX, rawY, rawW, rawH] = rawBox;
  const effectiveRatio =
    Number.isFinite(paddingRatio) && paddingRatio >= 0
      ? paddingRatio
      : DEFAULT_PADDING_RATIO;
  const effectiveMinPad =
    Number.isFinite(minPaddingPx) && minPaddingPx >= 0
      ? minPaddingPx
      : DEFAULT_MIN_PADDING_PX;

  const padX = Math.max(effectiveMinPad, rawW * effectiveRatio);
  const padY = Math.max(effectiveMinPad, rawH * effectiveRatio);

  const paddedX1 = Math.max(0, rawX - padX);
  const paddedY1 = Math.max(0, rawY - padY);
  const paddedX2 = Math.min(imgWidth, rawX + rawW + padX);
  const paddedY2 = Math.min(imgHeight, rawY + rawH + padY);

  const x1 = Math.min(imgWidth, Math.max(0, Math.floor(paddedX1)));
  const y1 = Math.min(imgHeight, Math.max(0, Math.floor(paddedY1)));
  const x2 = Math.min(imgWidth, Math.max(x1, Math.ceil(paddedX2)));
  const y2 = Math.min(imgHeight, Math.max(y1, Math.ceil(paddedY2)));

  return [x1, y1, x2 - x1, y2 - y1];
}

/**
 * Post-processes raw YOLOv8 [1, 5, numAnchors] output tensor into ranked,
 * deduplicated, adaptively padded shipping-label candidates.
 *
 * Pure, DOM-free function safe to import directly in Node and Web Workers.
 */
export function getTopDetections(
  output,
  xRatio,
  yRatio,
  imgWidth,
  imgHeight,
  {
    numAnchors = DEFAULT_NUM_ANCHORS,
    confidenceThreshold = DEFAULT_CONFIDENCE_THRESHOLD,
    iouThreshold = DEFAULT_IOU_THRESHOLD,
    containmentThreshold = DEFAULT_CONTAINMENT_THRESHOLD,
    maxDetections = DEFAULT_MAX_DETECTIONS,
    paddingRatio = DEFAULT_PADDING_RATIO,
    minPaddingPx = DEFAULT_MIN_PADDING_PX,
    minBoxSize = DEFAULT_MIN_BOX_SIZE_PX,
    letterbox = null
  } = {}
) {
  const useLetterbox = hasValidLetterbox(letterbox);
  if (
    !output ||
    typeof output.length !== 'number' ||
    !Number.isFinite(numAnchors) ||
    numAnchors <= 0 ||
    output.length < numAnchors * 5 ||
    (!useLetterbox &&
      (!Number.isFinite(xRatio) ||
        !Number.isFinite(yRatio) ||
        xRatio <= 0 ||
        yRatio <= 0)) ||
    !Number.isFinite(imgWidth) ||
    !Number.isFinite(imgHeight) ||
    imgWidth <= 0 ||
    imgHeight <= 0 ||
    !Number.isFinite(maxDetections) ||
    maxDetections <= 0
  ) {
    return [];
  }

  const effectiveMinBoxSize =
    Number.isFinite(minBoxSize) && minBoxSize > 0 ? minBoxSize : 0;
  const candidates = [];

  for (let i = 0; i < numAnchors; i++) {
    const conf = output[4 * numAnchors + i];
    if (!Number.isFinite(conf) || conf <= confidenceThreshold) continue;

    const xc = output[0 * numAnchors + i];
    const yc = output[1 * numAnchors + i];
    const w = output[2 * numAnchors + i];
    const h = output[3 * numAnchors + i];

    if (
      !Number.isFinite(xc) ||
      !Number.isFinite(yc) ||
      !Number.isFinite(w) ||
      !Number.isFinite(h) ||
      w <= 0 ||
      h <= 0
    ) {
      continue;
    }

    let rawX1;
    let rawY1;
    let rawW;
    let rawH;
    if (useLetterbox) {
      const { scale, padX, padY } = letterbox;
      rawX1 = (xc - w / 2 - padX) / scale;
      rawY1 = (yc - h / 2 - padY) / scale;
      rawW = w / scale;
      rawH = h / scale;
    } else {
      rawX1 = (xc - w / 2) * xRatio;
      rawY1 = (yc - h / 2) * yRatio;
      rawW = w * xRatio;
      rawH = h * yRatio;
    }

    if (
      !Number.isFinite(rawW) ||
      !Number.isFinite(rawH) ||
      rawW <= 0 ||
      rawH <= 0 ||
      rawW < effectiveMinBoxSize ||
      rawH < effectiveMinBoxSize
    ) {
      continue;
    }

    const rawX2 = rawX1 + rawW;
    const rawY2 = rawY1 + rawH;

    // Reject boxes completely outside the page bounds (including gray letterbox bars)
    if (
      rawX2 <= 0 ||
      rawY2 <= 0 ||
      rawX1 >= imgWidth ||
      rawY1 >= imgHeight
    ) {
      continue;
    }

    const boundingBox = padAndClampBoundingBox(
      [rawX1, rawY1, rawW, rawH],
      imgWidth,
      imgHeight,
      { paddingRatio, minPaddingPx }
    );

    if (boundingBox[2] <= 0 || boundingBox[3] <= 0) {
      continue;
    }

    candidates.push({
      boundingBox,
      confidence: conf,
      pageWidth: imgWidth,
      pageHeight: imgHeight
    });
  }

  candidates.sort((a, b) => b.confidence - a.confidence);

  const uniqueResults = [];
  for (const cand of candidates) {
    const isDuplicate = uniqueResults.some((kept) => {
      const iou = computeBoxIoU(cand.boundingBox, kept.boundingBox);
      if (iou > iouThreshold) return true;

      const containment = computeBoxContainment(
        cand.boundingBox,
        kept.boundingBox
      );
      return containment >= containmentThreshold;
    });

    if (!isDuplicate) {
      uniqueResults.push(cand);
      if (uniqueResults.length >= maxDetections) break;
    }
  }

  return uniqueResults;
}
