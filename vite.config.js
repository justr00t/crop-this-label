import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ORT_DIST_DIR = path.resolve(__dirname, 'node_modules/onnxruntime-web/dist')
const ORT_WASM_FILES = ['ort-wasm.wasm', 'ort-wasm-simd.wasm']
const IMMUTABLE_CACHE_CONTROL = 'public, max-age=31536000, immutable'

function loadOrtWasmAssets() {
  const entries = []
  const wasmFileMap = {}
  const hashedToOriginal = new Map()

  for (const fileName of ORT_WASM_FILES) {
    const source = fs.readFileSync(path.join(ORT_DIST_DIR, fileName))
    const hash = crypto.createHash('sha256').update(source).digest('hex').slice(0, 8)
    const hashedFileName = fileName.replace(/\.wasm$/, `-${hash}.wasm`)

    entries.push({ fileName, hashedFileName, source })
    wasmFileMap[fileName] = `/ort/${hashedFileName}`
    hashedToOriginal.set(hashedFileName, fileName)
    hashedToOriginal.set(fileName, fileName)
  }

  return { entries, wasmFileMap, hashedToOriginal }
}

function onnxRuntimeWasmPlugin() {
  const { entries, wasmFileMap, hashedToOriginal } = loadOrtWasmAssets()

  return {
    name: 'onnx-runtime-wasm-assets',
    config() {
      return {
        define: {
          __ORT_WASM_PATHS__: JSON.stringify(wasmFileMap),
        },
      }
    },
    configureServer(server) {
      server.middlewares.use('/ort', (req, res, next) => {
        const cleanPath = (req.url || '').split('?')[0].replace(/^\/+/, '')
        const originalFileName = hashedToOriginal.get(cleanPath)
        if (!originalFileName) {
          next()
          return
        }
        const filePath = path.join(ORT_DIST_DIR, originalFileName)
        res.setHeader('Content-Type', 'application/wasm')
        if (cleanPath !== originalFileName) {
          res.setHeader('Cache-Control', IMMUTABLE_CACHE_CONTROL)
        }
        fs.createReadStream(filePath).pipe(res)
      })
    },
    configurePreviewServer(server) {
      server.middlewares.use((req, res, next) => {
        const cleanPath = (req.url || '').split('?')[0]
        if (cleanPath.startsWith('/ort/') && cleanPath.endsWith('.wasm')) {
          res.setHeader('Content-Type', 'application/wasm')
          res.setHeader('Cache-Control', IMMUTABLE_CACHE_CONTROL)
        } else if (cleanPath.startsWith('/assets/') && cleanPath.endsWith('.onnx')) {
          res.setHeader('Cache-Control', IMMUTABLE_CACHE_CONTROL)
        }
        next()
      })
    },
    generateBundle() {
      for (const { hashedFileName, source } of entries) {
        this.emitFile({
          type: 'asset',
          fileName: `ort/${hashedFileName}`,
          source,
        })
      }
    },
    transformIndexHtml: {
      order: 'post',
      handler(_html, ctx) {
        if (!ctx.bundle) return
        const modelAsset = Object.keys(ctx.bundle).find((fileName) =>
          /^assets\/label-model-.*\.onnx$/.test(fileName)
        )
        if (!modelAsset) return
        return [
          {
            tag: 'link',
            attrs: {
              rel: 'preload',
              as: 'fetch',
              href: `/${modelAsset}`,
              crossorigin: true,
            },
            injectTo: 'head',
          },
        ]
      },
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
