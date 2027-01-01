export const DETECTION_SIZE = 640;

/**
 * Computes a PDF render scale whose resulting viewport fits within
 * DETECTION_SIZE x DETECTION_SIZE while preserving aspect ratio.
 */
export function computeDetectionScale(
  baseWidth,
  baseHeight,
  targetSize = DETECTION_SIZE
) {
  if (!baseWidth || !baseHeight || !targetSize) return 1.0;
  return Math.max(0.05, Math.min(targetSize / baseWidth, targetSize / baseHeight));
}

/**
 * Maps a bounding box [x, y, w, h] from detection/source dimensions to
 * full-resolution canvas/image dimensions.
 */
export function mapBoundingBoxToFullRes(
  boundingBox,
  sourceWidth,
  sourceHeight,
  fullWidth,
  fullHeight
) {
  const [x, y, w, h] = boundingBox;
  const scaleX = sourceWidth > 0 ? fullWidth / sourceWidth : 1;
  const scaleY = sourceHeight > 0 ? fullHeight / sourceHeight : 1;
  return [x * scaleX, y * scaleY, w * scaleX, h * scaleY];
}

/**
 * Draws an HTMLCanvasElement or HTMLImageElement onto a DETECTION_SIZE x DETECTION_SIZE
 * canvas and extracts its RGBA ImageData (1,638,400 bytes at 640x640).
 */
export function extractDetectionImageData(source, targetSize = DETECTION_SIZE) {
  const canvas = document.createElement('canvas');
  try {
    canvas.width = targetSize;
    canvas.height = targetSize;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Could not acquire 2D canvas context.');
    }
    ctx.fillStyle = 'white';
    ctx.fillRect(0, 0, targetSize, targetSize);
    ctx.drawImage(source, 0, 0, targetSize, targetSize);
    return ctx.getImageData(0, 0, targetSize, targetSize);
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}

/**
 * Encodes a canvas to a Blob via asynchronous canvas.toBlob (no synchronous toDataURL).
 */
export function canvasToBlob(canvas, mimeType = 'image/jpeg', quality = 0.85) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (!blob) {
          reject(new Error('Could not generate page preview thumbnail.'));
          return;
        }
        resolve(blob);
      },
      mimeType,
      quality
    );
  });
}

/**
 * Encodes a canvas to an object URL via asynchronous canvas.toBlob (no synchronous toDataURL).
 */
export async function canvasToObjectUrl(
  canvas,
  mimeType = 'image/jpeg',
  quality = 0.85
) {
  const blob = await canvasToBlob(canvas, mimeType, quality);
  return URL.createObjectURL(blob);
}
