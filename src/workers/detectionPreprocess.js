export const TARGET_SIZE = 640;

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
