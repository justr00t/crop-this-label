import assert from 'node:assert/strict';
import test from 'node:test';
import {
  WASM_SIMD_PROBE_BYTES,
  configureOrtWasmEnv,
  createSessionWithSimdFallback,
  supportsWasmSimd
} from './wasmConfig.js';

test('supportsWasmSimd validates WebAssembly SIMD probe bytes', () => {
  let receivedBytes = null;
  const supported = supportsWasmSimd({
    validate(bytes) {
      receivedBytes = bytes;
      return true;
    }
  });
  assert.equal(supported, true);
  assert.equal(receivedBytes, WASM_SIMD_PROBE_BYTES);

  assert.equal(supportsWasmSimd({ validate: () => false }), false);
  assert.equal(
    supportsWasmSimd({
      validate() {
        throw new Error('WASM blocked');
      }
    }),
    false
  );
  assert.equal(supportsWasmSimd(null), false);
  assert.equal(supportsWasmSimd({}), false);
});

test('configureOrtWasmEnv enables SIMD when supported and preserves single-threaded config', () => {
  const wasmEnv = {};
  configureOrtWasmEnv(wasmEnv, {
    wasmPaths: 'https://example.com/ort/',
    webAssembly: { validate: () => true }
  });

  assert.equal(wasmEnv.wasmPaths, 'https://example.com/ort/');
  assert.equal(wasmEnv.numThreads, 1);
  assert.equal(wasmEnv.proxy, false);
  assert.equal(wasmEnv.simd, true);
});

test('configureOrtWasmEnv falls back to scalar when SIMD is unsupported or disabled', () => {
  const unsupportedEnv = {};
  configureOrtWasmEnv(unsupportedEnv, {
    wasmPaths: 'https://example.com/ort/',
    webAssembly: { validate: () => false }
  });
  assert.equal(unsupportedEnv.simd, false);
  assert.equal(unsupportedEnv.numThreads, 1);
  assert.equal(unsupportedEnv.proxy, false);

  const disabledEnv = {};
  configureOrtWasmEnv(disabledEnv, {
    wasmPaths: 'https://example.com/ort/',
    disableSimd: true,
    webAssembly: { validate: () => true }
  });
  assert.equal(disabledEnv.simd, false);
  assert.equal(disabledEnv.numThreads, 1);
  assert.equal(disabledEnv.proxy, false);
});

test('createSessionWithSimdFallback retries once with simd = false on SIMD init failure', async () => {
  const observedSimdValues = [];
  const fakeSession = { id: 'scalar-session' };
  const ortApi = {
    env: { wasm: { simd: true, numThreads: 1, proxy: false } },
    InferenceSession: {
      async create() {
        observedSimdValues.push(ortApi.env.wasm.simd);
        if (ortApi.env.wasm.simd) {
          throw new Error('Failed to load ort-wasm-simd.wasm');
        }
        return fakeSession;
      }
    }
  };

  const created = await createSessionWithSimdFallback(
    ortApi,
    new Uint8Array([1, 2, 3]),
    { executionProviders: ['wasm'] }
  );

  assert.equal(created, fakeSession);
  assert.deepEqual(observedSimdValues, [true, false]);
  assert.equal(ortApi.env.wasm.simd, false);
  assert.equal(ortApi.env.wasm.numThreads, 1);
});

test('createSessionWithSimdFallback marks error with simdFailed when retry also fails', async () => {
  let attempts = 0;
  const ortApi = {
    env: { wasm: { simd: true, numThreads: 1, proxy: false } },
    InferenceSession: {
      async create() {
        attempts += 1;
        throw new Error(`init failure #${attempts}`);
      }
    }
  };

  await assert.rejects(
    () =>
      createSessionWithSimdFallback(ortApi, new Uint8Array([1, 2, 3]), {
        executionProviders: ['wasm']
      }),
    (err) => {
      assert.equal(err.message, 'init failure #2');
      assert.equal(err.simdFailed, true);
      return true;
    }
  );
  assert.equal(attempts, 2);
  assert.equal(ortApi.env.wasm.simd, false);
});

test('createSessionWithSimdFallback does not retry when SIMD was already disabled', async () => {
  let attempts = 0;
  const ortApi = {
    env: { wasm: { simd: false, numThreads: 1, proxy: false } },
    InferenceSession: {
      async create() {
        attempts += 1;
        throw new Error('scalar failure');
      }
    }
  };

  await assert.rejects(
    () =>
      createSessionWithSimdFallback(ortApi, new Uint8Array([1, 2, 3]), {
        executionProviders: ['wasm']
      }),
    /scalar failure/
  );
  assert.equal(attempts, 1);
});
