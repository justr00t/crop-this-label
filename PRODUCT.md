# PRODUCT.md — Crop This Label

> **Living Product Context & Autonomous Agent Guardrails**  
> Read this file alongside [`DESIGN.md`](./DESIGN.md) and [`JOURNEY.md`](./JOURNEY.md) before proposing features, refactors, or optimizations (including via Google Stitch Loops or other coding agents).

---

## 1. Product Identity & Core Promise

**Crop This Label** ([cropthislabel.com](https://cropthislabel.com)) is a **100% client-side shipping label extractor and 300 DPI print workbench** for e-commerce sellers (Poshmark, eBay, Mercari, Depop, Etsy, Pirate Ship, Shopify) and small warehouse or home-office shippers.

- **Core Job-To-Be-Done:** Drop or paste a full-page carrier PDF or screenshot (USPS, UPS, FedEx, DHL, marketplace sheets) and get an accurately cropped, auto-oriented, `300 DPI` thermal or multi-up sheet label ready to print or download in **under 5 seconds** — without ever uploading customer names, addresses, or tracking numbers to a server.
- **Product Register:** Focused, single-screen utility workbench (`/`). The tool itself is the landing experience.

---

## 2. Non-Negotiable Privacy & Security Invariants

1. **100% Local In-Browser Execution:** All PDF rasterization (`pdfjs-dist`), object detection (`onnxruntime-web` + `src/assets/label-model.onnx`), cropping, rotation, sheet imposition, and PDF generation (`pdf-lib`) MUST run locally on the user's device.
2. **Zero Telemetry, Analytics, or Outbound Data:**
   - **NEVER** add analytics SDKs, crash telemetry services, tracking pixels, session recorders, A/B testing beacons, or cookies.
   - **NEVER** transmit uploaded files, filenames, page dimensions of private documents, tracking numbers, or customer PII over the network.
   - Diagnostic / GitHub Issue links (`src/utils/errorRecovery.js`) MUST strip filenames and arbitrary strings, emitting only coarse non-PII enums (format class, preset ID, coarse browser family).
3. **Strict Content Security Policy (`public/_headers`):**
   - Preserve `default-src 'self'; connect-src 'self'; object-src 'none'; frame-ancestors 'none'`, `X-Frame-Options: DENY`, and `X-Content-Type-Options: nosniff`.
   - Do not introduce new third-party CDNs or runtime external requests (prefer self-hosting static assets such as fonts, WASM binaries, and workers).
4. **Decompression & Memory Bounds:**
   - Enforce the `25 MB` maximum upload size (`MAX_FILE_SIZE_BYTES`), `<= 4096 px` maximum canvas edge (`MAX_CANVAS_EDGE`), and `<= 16 MP` maximum canvas area (`MAX_CANVAS_PIXELS`) across PDF rendering and label presets.

---

## 3. Explicit Anti-Goals (What NEVER to Build)

Autonomous product, UX, and competitor-parity loops MUST NOT propose or add:

- **No accounts, authentication, cloud storage, or label history databases.** (`localStorage` is reserved strictly for lightweight UI preferences like theme, default rotation, and toast cooldown via `src/utils/preferences.js`.)
- **No carrier/marketplace API integrations or OAuth flows** (no Shopify, eBay, Amazon, or USPS API backends).
- **No paywalls, pricing tiers, subscription prompts, or watermark gates.** (The header's optional "Buy Me a Coffee" link and subtle post-export 24h-cooldown tip toast are the only support nudges.)
- **No multi-page marketing funnels, hero splash screens, or promotional popups** pushing the workbench below the fold.
- **No unverified ONNX model replacements:** Do NOT swap, retrain, or re-quantize `src/assets/label-model.onnx` without deterministic multi-carrier regression benchmarks proving zero accuracy loss.
- **No speculative toolbar bloat** (e.g., general-purpose photo filters, freehand drawing tools, QR/barcode generators, or extra onboarding wizards) that slows down the drop → print loop.

---

## 4. Canonical Workbench Architecture & Baseline Capabilities

Preserve the **Option C: Progressive Focus (`stage-progressive`)** single-screen architecture and existing user workflows:

- **Progressive Two-Station Layout:**
  - **Step 1 · Source Document (`section.zone-intake`):** Centered `620px` single card when idle/error (`loading`, `ready`, `model-error`, `error`); transitions to a `38fr` left card once a document is active (`processing`, `success`).
  - **Step 2 · Thermal / Sheet Output Stage (`section.zone-stage`):** Hidden when idle/error to avoid empty-stage clutter; opens automatically as a separated `62fr` right card (`order: -1` on `<= 900px` mobile viewports during `processing` and `success`).
- **Established Baseline Capabilities (Keep Intact & Regression-Tested):**
  - Window-wide drag-and-drop (`GlobalDropOverlay`), file picker (`FileDropzone`), `Ctrl+V` / `Cmd+V` clipboard paste, and synthetic PII-free **Load Sample Carrier Sheet** (`src/utils/sampleCarrierSheet.js`) in `ready` state.
  - Chunked 20-page multi-page PDF scanning (`PDF_PAGE_BATCH_SIZE = 20`) with on-demand full-resolution page rendering, candidate sorting/switching, and batch progress tracking (`src/utils/batchWorkflow.js`).
  - Interactive **Manual Crop / Adjust Crop** modal (`src/components/ManualCropModal.jsx`) with locked `4:6` / `6:4` and freeform aspect controls.
  - **Fit Ratio** vs. **Fill** scaling (`src/utils/labelRenderer.js`), `90° CW` / `90° CCW` / `Flip 180°` / `Reset 0°` transforms, and persisted default rotation.
  - **8 Calibrated 300 DPI Presets (`src/utils/labelPresets.js`):**
    - *Thermal Roll:* `4×6"`, `4×6.75" DocTab`, `4×4"`, `A6 (100×150mm)`.
    - *Desktop Multi-Up Sheets:* `Letter 2-up`, `Letter 4-up`, `A4 2-up`, `A4 4-up` with slot selection, multi-label batch packing, and optional cut guides (`src/utils/sheetImposition.js`).
  - Same-document `@media print` / dynamic `@page` printing (`src/utils/printSheet.js`), `300 DPI` PNG download, client-side `pdf-lib` PDF export (`src/utils/pdfExport.js`), and **Printer Setup Guide** drawer (`src/components/PrinterGuideDrawer.jsx`).
  - Static crawlable how-to, supported carriers, and FAQ section outside `#root` in `index.html`.

---

## 5. Visual Design, Accessibility & Copy Guardrails (`Kraft Press`)

All UI changes MUST adhere strictly to [`DESIGN.md`](./DESIGN.md):

- **Locked Visual Direction:** `Direction 5: "Kraft Press"` (`data-direction="kraft-press"`) + **Mark B: "The Peeled Thermal Corner"** (`src/components/BrandLogo.jsx`, `public/favicon.svg`), supporting both Light and Dark Ink (`data-theme="light" | "dark"`).
- **Zero Raw Color Literals in Component CSS (Test-Enforced):**
  - **NEVER** use raw `#hex`, `rgb()`, or `rgba()` literals in `src/App.css` or below the token boundary comment in `src/index.css`. Always reference `:root` semantic CSS custom properties (`var(--surface)`, `var(--text)`, `var(--accent-solid)`, `var(--border-subtle)`, etc.).
  - Print surfaces and label sheet previews must use light-locked paper/ink tokens so Dark Ink mode never leaks dark backgrounds onto thermal print output.
- **Tactile Geometry & Typography:**
  - Fonts: `Bricolage Grotesque` (display), `DM Sans` (body/UI), `IBM Plex Mono` (specs/telemetry). Never introduce `Inter`, `Roboto`, `Arial`, or default Tailwind indigo/slate palettes.
  - Signature surface elevation: crisp `2px solid` ink borders with `4px 4px 0px` hard offset shadows that depress on `:active` (guarded by `:not(:disabled)`). Never nest rounded cards inside rounded cards or add generic blurred drop shadows.
  - Numeric telemetry (dimensions, DPI, confidence %, page counts) MUST use `font-variant-numeric: tabular-nums`.
- **Accessibility & Motion:**
  - Maintain WCAG AA/AAA contrast, keyboard navigation, dialog focus trapping (`ManualCropModal`, `PrinterGuideDrawer`), polite live-region announcements, and focus management (`src/hooks/useWorkbenchAccessibility.js`).
  - Respect `@media (prefers-reduced-motion: reduce)` for all spinners and transitions.
- **Voice & Microcopy:**
  - Utilitarian, plain, and trustworthy — like a precision postal scale or thermal printer manual.
  - Zero AI-slop clichés (*"seamlessly"*, *"unleash"*, *"supercharge"*, *"AI-powered magic"*). Do not claim labels are deskewed/"straightened" unless geometric deskew is actually performed (use *"auto-oriented"* for 90° rotation).

---

## 6. Technical & Code Health Guardrails

1. **Modularize — Do NOT Grow `src/App.jsx`:**
   - `src/App.jsx` is already ~4,000 lines. **Do not dump new state machines, helpers, or large JSX subtrees inline into `src/App.jsx`.**
   - Extract pure logic into `src/utils/`, stateful lifecycles into `src/hooks/`, and UI views into `src/components/`.
   - *Note:* Several tests in `tests/*.test.mjs` inspect source files via `fs.readFileSync`. When extracting hooks or components out of `src/App.jsx`, update those structural tests in the same PR so coverage stays meaningful and green.
2. **Canvas, Worker & Object URL Hygiene:**
   - Always release temporary `<canvas>` memory in a `finally` block (`canvas.width = 0; canvas.height = 0`).
   - Never use synchronous `canvas.toDataURL()` in rendering or batch pipelines; use async `canvas.toBlob()` / `OffscreenCanvas.convertToBlob()` and revoke `blob:` URLs cleanly once consumed.
   - Use transferable `ArrayBuffer` payloads with `labelWorker.js` and preserve WebAssembly SIMD detection with automatic scalar fallback (`src/workers/wasmConfig.js`).
3. **Print Pipeline Integrity:**
   - Never use `window.open()` print popups, `alert()`, `<object>`/`<embed>` PDF embeds, or arbitrary `setTimeout` print hacks. Always print via the in-document `.print-sheet` container after awaiting `img.decode()` (`waitForImageReady`) and syncing `@page` dimensions (`syncDynamicPrintStyle`).

---

## 7. Verification & Definition of Done for Every PR

Before opening or updating any PR:

1. **Lint:** `npm run lint` passes with `0` errors or warnings.
2. **Tests:** `npm test` passes all unit and structural regression suites (and adds deterministic Node or browser tests for any new logic or bug fix).
3. **Production Build:** `npm run build` succeeds cleanly and emits self-hosted ONNX/WASM assets under `dist/`.
4. **Living Documentation Sync:** If user-facing workflows, supported formats, or presets change, update `README.md`, `JOURNEY.md`, and the static guide/JSON-LD in `index.html` in the same PR.
