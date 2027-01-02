// Minimal valid WebAssembly 128-bit SIMD module (v128.const + i8x16.swizzle),
// matching onnxruntime-web's runtime SIMD capability probe.
export const WASM_SIMD_PROBE_BYTES = new Uint8Array([
  0, 97, 115, 109, 1, 0, 0, 0, 1, 4, 1, 96, 0, 0, 3, 2, 1, 0, 10, 30, 1, 28,
  0, 65, 0, 253, 15, 253, 12, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
  253, 186, 1, 26, 11
]);

export function supportsWasmSimd(webAssembly = globalThis.WebAssembly) {
  try {
    return (
      typeof webAssembly?.validate === 'function' &&
      webAssembly.validate(WASM_SIMD_PROBE_BYTES)
    );
  } catch {
    return false;
  }
}

export function resolveWasmPaths(wasmPaths, origin) {
  if (typeof wasmPaths === 'string') {
    return new URL(wasmPaths, origin).href;
  }
  if (wasmPaths && typeof wasmPaths === 'object') {
    const resolved = {};
    for (const [key, value] of Object.entries(wasmPaths)) {
      resolved[key] = new URL(value, origin).href;
    }
    return resolved;
  }
  return wasmPaths;
}

export function selectWasmBinaryUrl(
  wasmPaths,
  { disableSimd = false, webAssembly = globalThis.WebAssembly } = {}
) {
  const useSimd = !disableSimd && supportsWasmSimd(webAssembly);
  const fileName = useSimd ? 'ort-wasm-simd.wasm' : 'ort-wasm.wasm';

  if (typeof wasmPaths === 'string') {
    return `${wasmPaths}${fileName}`;
  }
  if (wasmPaths && typeof wasmPaths === 'object') {
    return wasmPaths[fileName] || null;
  }
  return null;
}

export function configureOrtWasmEnv(
  wasmEnv,
  { wasmPaths, disableSimd = false, webAssembly = globalThis.WebAssembly } = {}
) {
  if (wasmPaths !== undefined) {
    wasmEnv.wasmPaths = wasmPaths;
  }
  wasmEnv.numThreads = 1;
  wasmEnv.proxy = false;
  wasmEnv.simd = !disableSimd && supportsWasmSimd(webAssembly);
  return wasmEnv;
}

export async function createSessionWithSimdFallback(
  ortApi,
  modelUint8,
  sessionOptions
) {
  const attemptedSimd = Boolean(ortApi.env.wasm.simd);
  try {
    return await ortApi.InferenceSession.create(modelUint8, sessionOptions);
  } catch (simdError) {
    if (!attemptedSimd) {
      throw simdError;
    }

    ortApi.env.wasm.simd = false;
    try {
      return await ortApi.InferenceSession.create(modelUint8, sessionOptions);
    } catch (fallbackError) {
      if (fallbackError && typeof fallbackError === 'object') {
        fallbackError.simdFailed = true;
      }
      throw fallbackError;
    }
  }
}
