export const DETECTION_TARGET_SIZE = 640;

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
 * Decodes Ultralytics YOLO output0 ([1, 5, 8400]) into up to 3 NMS-filtered
 * label candidates in source image coordinates.
 *
 * When valid `letterbox` metadata ({ scale, padX, padY }) is supplied, boxes
 * are un-letterboxed with uniform scaling; otherwise falls back to independent
 * `xRatio` / `yRatio` scaling for backward compatibility.
 */
export function getTopDetections(
  output,
  xRatio,
  yRatio,
  imgWidth,
  imgHeight,
  letterbox = null
) {
  const numAnchors = 8400;
  const candidates = [];
  const useLetterbox = hasValidLetterbox(letterbox);

  for (let i = 0; i < numAnchors; i++) {
    const conf = output[4 * numAnchors + i];
    if (conf > 0.15) {
      const xc = output[0 * numAnchors + i];
      const yc = output[1 * numAnchors + i];
      const w = output[2 * numAnchors + i];
      const h = output[3 * numAnchors + i];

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

      const px = rawW * 0.01;
      const py = rawH * 0.01;
      const x1 = Math.max(0, Math.min(imgWidth, rawX1 - px));
      const y1 = Math.max(0, Math.min(imgHeight, rawY1 - py));
      const x2 = Math.max(0, Math.min(imgWidth, rawX1 + rawW + px));
      const y2 = Math.max(0, Math.min(imgHeight, rawY1 + rawH + py));
      const finalW = x2 - x1;
      const finalH = y2 - y1;

      if (finalW <= 0 || finalH <= 0) {
        continue;
      }

      const bx = Math.floor(x1);
      const by = Math.floor(y1);
      const bw = Math.min(imgWidth - bx, Math.floor(finalW));
      const bh = Math.min(imgHeight - by, Math.floor(finalH));

      if (bw <= 0 || bh <= 0) {
        continue;
      }

      candidates.push({
        boundingBox: [bx, by, bw, bh],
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
      return intersection > 0.5;
    });

    if (!isDuplicate) uniqueResults.push(cand);
    if (uniqueResults.length >= 3) break;
  }

  return uniqueResults;
}
