import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ORT_DIST_DIR = path.resolve(__dirname, 'node_modules/onnxruntime-web/dist')
const ORT_WASM_FILES = ['ort-wasm.wasm', 'ort-wasm-simd.wasm']

function onnxRuntimeWasmPlugin() {
  return {
    name: 'onnx-runtime-wasm-assets',
    configureServer(server) {
      server.middlewares.use('/ort', (req, res, next) => {
        const cleanPath = (req.url || '').split('?')[0].replace(/^\/+/, '')
        if (!ORT_WASM_FILES.includes(cleanPath)) {
          next()
          return
        }
        const filePath = path.join(ORT_DIST_DIR, cleanPath)
        res.setHeader('Content-Type', 'application/wasm')
        fs.createReadStream(filePath).pipe(res)
      })
    },
    generateBundle() {
      for (const fileName of ORT_WASM_FILES) {
        const source = fs.readFileSync(path.join(ORT_DIST_DIR, fileName))
        this.emitFile({
          type: 'asset',
          fileName: `ort/${fileName}`,
          source,
        })
      }
    },
  }
}

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), onnxRuntimeWasmPlugin()],
  assetsInclude: ['**/*.onnx'],
  worker: {
    format: 'es',
  },
})
