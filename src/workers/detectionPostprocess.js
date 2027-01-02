export const TARGET_SIZE = 640;
export const NUM_ANCHORS = 8400;
export const CONFIDENCE_THRESHOLD = 0.15;
export const BOX_PADDING_RATIO = 0.01;
export const NMS_IOU_THRESHOLD = 0.5;
export const MAX_DETECTIONS = 3;

/**
 * Converts RGBA pixel data into a normalized [1, 3, 640, 640] CHW Float32Array
 * suitable for the ONNX YOLO label detector, returning [tensorData, xRatio, yRatio].
 */
export function preprocess(data, width, height) {
  const pixelCount = TARGET_SIZE * TARGET_SIZE;
  const tensorData = new Float32Array(3 * pixelCount);
  const xRatio = width / TARGET_SIZE;
  const yRatio = height / TARGET_SIZE;

  if (width === TARGET_SIZE && height === TARGET_SIZE) {
    const gOffset = pixelCount;
    const bOffset = pixelCount * 2;
    for (let i = 0, src = 0; i < pixelCount; i++, src += 4) {
      tensorData[i] = data[src] / 255.0;
      tensorData[gOffset + i] = data[src + 1] / 255.0;
      tensorData[bOffset + i] = data[src + 2] / 255.0;
    }
    return [tensorData, xRatio, yRatio];
  }

  for (let y = 0; y < TARGET_SIZE; y++) {
    for (let x = 0; x < TARGET_SIZE; x++) {
      const srcX = Math.floor(x * xRatio);
      const srcY = Math.floor(y * yRatio);
      const srcIndex = (srcY * width + srcX) * 4;

      const dR = 0 * pixelCount + y * TARGET_SIZE + x;
      const dG = 1 * pixelCount + y * TARGET_SIZE + x;
      const dB = 2 * pixelCount + y * TARGET_SIZE + x;

      tensorData[dR] = data[srcIndex] / 255.0;
      tensorData[dG] = data[srcIndex + 1] / 255.0;
      tensorData[dB] = data[srcIndex + 2] / 255.0;
    }
  }
  return [tensorData, xRatio, yRatio];
}

/**
 * Decodes raw YOLO [5 x 8400] output tensor data into up to 3 NMS-deduplicated
 * shipping label detections in source page pixel coordinates, padded by 1% on each edge
 * to protect barcode quiet zones.
 */
export function getTopDetections(output, xRatio, yRatio, imgWidth, imgHeight) {
  const numAnchors = NUM_ANCHORS;
  const candidates = [];

  for (let i = 0; i < numAnchors; i++) {
    const conf = output[4 * numAnchors + i];
    if (conf > CONFIDENCE_THRESHOLD) {
      const xc = output[0 * numAnchors + i];
      const yc = output[1 * numAnchors + i];
      const w = output[2 * numAnchors + i];
      const h = output[3 * numAnchors + i];

      let x1 = (xc - w / 2) * xRatio;
      let y1 = (yc - h / 2) * yRatio;
      let finalW = w * xRatio;
      let finalH = h * yRatio;

      const px = finalW * BOX_PADDING_RATIO;
      const py = finalH * BOX_PADDING_RATIO;
      x1 = Math.max(0, x1 - px);
      y1 = Math.max(0, y1 - py);
      finalW = Math.min(imgWidth - x1, finalW + px * 2);
      finalH = Math.min(imgHeight - y1, finalH + py * 2);

      candidates.push({
        boundingBox: [
          Math.floor(x1),
          Math.floor(y1),
          Math.floor(finalW),
          Math.floor(finalH)
        ],
        confidence: conf,
        pageWidth: imgWidth,
        pageHeight: imgHeight
      });
    }
  }

  candidates.sort((a, b) => b.confidence - a.confidence);

  const uniqueResults = [];
  for (const cand of candidates) {
    const isDuplicate = uniqueResults.some((res) => {
      const xA = Math.max(cand.boundingBox[0], res.boundingBox[0]);
      const yA = Math.max(cand.boundingBox[1], res.boundingBox[1]);
      const xB = Math.min(
        cand.boundingBox[0] + cand.boundingBox[2],
        res.boundingBox[0] + res.boundingBox[2]
      );
      const yB = Math.min(
        cand.boundingBox[1] + cand.boundingBox[3],
        res.boundingBox[1] + res.boundingBox[3]
      );
      const interArea = Math.max(0, xB - xA) * Math.max(0, yB - yA);
      const boxAArea = cand.boundingBox[2] * cand.boundingBox[3];
      const boxBArea = res.boundingBox[2] * res.boundingBox[3];
      const intersection = interArea / (boxAArea + boxBArea - interArea);
      return intersection > NMS_IOU_THRESHOLD;
    });

    if (!isDuplicate) uniqueResults.push(cand);
    if (uniqueResults.length >= MAX_DETECTIONS) break;
  }

  return uniqueResults;
}
