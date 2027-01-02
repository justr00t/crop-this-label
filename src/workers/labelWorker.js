import * as ort from 'onnxruntime-web/wasm';
import { createInferenceQueue } from './inferenceQueue.js';
import {
  configureOrtWasmEnv,
  createSessionWithSimdFallback,
  resolveWasmPaths,
  selectWasmBinaryUrl
} from './wasmConfig.js';

/* global __ORT_WASM_PATHS__ */
const RAW_WASM_PATHS =
  typeof __ORT_WASM_PATHS__ !== 'undefined'
    ? __ORT_WASM_PATHS__
    : {
        'ort-wasm.wasm': '/ort/ort-wasm.wasm',
        'ort-wasm-simd.wasm': '/ort/ort-wasm-simd.wasm'
      };

const WASM_PATHS = resolveWasmPaths(RAW_WASM_PATHS, self.location.origin);
configureOrtWasmEnv(ort.env.wasm, { wasmPaths: WASM_PATHS });

const TARGET_SIZE = 640;
let session = null;
let sessionPromise = null;

async function initSession(input, options = {}) {
  if (session) return session;
  if (!sessionPromise) {
    const isLegacyBuffer =
      input instanceof ArrayBuffer || ArrayBuffer.isView(input);
    const modelBuffer = isLegacyBuffer ? input : input?.modelBuffer;
    const modelUrl = isLegacyBuffer ? undefined : input?.modelUrl;
    const disableSimd = Boolean(
      isLegacyBuffer ? options.disableSimd : (input?.disableSimd ?? options.disableSimd)
    );

    if (!modelBuffer && !modelUrl) {
      throw new Error('AI session not initialized.');
    }
    if (disableSimd) {
      ort.env.wasm.simd = false;
    }

    sessionPromise = (async () => {
      let modelUint8;

      if (modelBuffer) {
        modelUint8 =
          modelBuffer instanceof Uint8Array
            ? modelBuffer
            : new Uint8Array(modelBuffer);
      } else {
        const resolvedModelUrl = new URL(modelUrl, self.location.origin).href;
        const selectedWasmUrl = selectWasmBinaryUrl(WASM_PATHS, { disableSimd });

        const modelFetchPromise = fetch(resolvedModelUrl, {
          credentials: 'same-origin'
        }).then((response) => {
          if (!response.ok) {
            throw new Error(
              `Failed to load label detection model (HTTP ${response.status}).`
            );
          }
          return response.arrayBuffer();
        });

        const wasmWarmPromise = selectedWasmUrl
          ? fetch(selectedWasmUrl, { credentials: 'same-origin' })
              .then((response) => (response.ok ? response.arrayBuffer() : null))
              .catch(() => null)
          : Promise.resolve(null);

        const [fetchedModelBuffer] = await Promise.all([
          modelFetchPromise,
          wasmWarmPromise
        ]);
        modelUint8 = new Uint8Array(fetchedModelBuffer);
      }

      const created = await createSessionWithSimdFallback(ort, modelUint8, {
        executionProviders: ['wasm'],
        graphOptimizationLevel: 'all'
      });
      session = created;
      return created;
    })().catch((err) => {
      sessionPromise = null;
      throw err;
    });
  }
  return sessionPromise;
}

const inferenceQueue = createInferenceQueue({
  async executeJob(job, { isCancelled, yieldToEventLoop }) {
    let tensor = null;
    try {
      if (isCancelled(job.runId)) {
        return;
      }

      if (!session && job.modelBuffer) {
        await initSession(job.modelBuffer);
      } else if (sessionPromise) {
        await sessionPromise;
      }

      if (isCancelled(job.runId)) {
        return;
      }

      if (!session) throw new Error('AI session not initialized.');

      const [tensorData] = preprocess(job.imageData, job.width, job.height);
      job.imageData = null;
      tensor = new ort.Tensor('float32', tensorData, [
        1,
        3,
        TARGET_SIZE,
        TARGET_SIZE
      ]);

      const results = await session.run({ images: tensor });

      await yieldToEventLoop();

      if (isCancelled(job.runId)) {
        return;
      }

      const output = results[Object.keys(results)[0]].data;

      const outWidth = job.sourceWidth || job.width;
      const outHeight = job.sourceHeight || job.height;
      const boxXRatio = outWidth / TARGET_SIZE;
      const boxYRatio = outHeight / TARGET_SIZE;

      const candidates = getTopDetections(
        output,
        boxXRatio,
        boxYRatio,
        outWidth,
        outHeight
      );

      self.postMessage({
        type: 'success',
        requestId: job.requestId,
        payload: { candidates, pageIndex: job.pageIndex }
      });
    } catch (error) {
      if (isCancelled(job.runId)) {
        return;
      }
      self.postMessage({
        type: 'error',
        requestId: job.requestId,
        message: error?.message || 'Detection Error',
        pageIndex: job.pageIndex
      });
    } finally {
      if (tensor) {
        tensor.dispose();
      }
    }
  }
});

self.onmessage = function (e) {
  const {
    type,
    requestId,
    runId,
    minValidRunId,
    imageData,
    width,
    height,
    sourceWidth,
    sourceHeight,
    modelUrl,
    modelBuffer,
    pageIndex,
    disableSimd
  } = e.data;

  if (type === 'cancel') {
    inferenceQueue.cancel(minValidRunId);
    return;
  }

  if (type === 'init') {
    initSession({
      modelUrl,
      modelBuffer,
      disableSimd: Boolean(disableSimd)
    })
      .then(() => {
        self.postMessage({ type: 'init-success', requestId });
      })
      .catch((error) => {
        self.postMessage({
          type: 'init-error',
          requestId,
          message: error?.message || 'Model Initialization Error',
          simdFailed: Boolean(error?.simdFailed)
        });
      });
    return;
  }

  inferenceQueue.enqueue({
    requestId,
    runId,
    imageData,
    width,
    height,
    sourceWidth,
    sourceHeight,
    modelBuffer,
    pageIndex
  });
};

function preprocess(data, width, height) {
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

function getTopDetections(output, xRatio, yRatio, imgWidth, imgHeight) {
  const numAnchors = 8400;
  const candidates = [];

  for (let i = 0; i < numAnchors; i++) {
    const conf = output[4 * numAnchors + i];
    if (conf > 0.15) {
      const xc = output[0 * numAnchors + i];
      const yc = output[1 * numAnchors + i];
      const w = output[2 * numAnchors + i];
      const h = output[3 * numAnchors + i];

      let x1 = (xc - w / 2) * xRatio;
      let y1 = (yc - h / 2) * yRatio;
      let finalW = w * xRatio;
      let finalH = h * yRatio;

      const px = finalW * 0.01;
      const py = finalH * 0.01;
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
      return intersection > 0.5;
    });

    if (!isDuplicate) uniqueResults.push(cand);
    if (uniqueResults.length >= 3) break;
  }

  return uniqueResults;
}
