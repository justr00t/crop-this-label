import assert from 'node:assert/strict';
import test from 'node:test';

import {
  computePngCrc32,
  injectPngDpiChunk,
  injectPngDpiBlob
} from '../src/utils/pngDpi.js';
import {
  PDF_RENDER_SCALE,
  MAX_PDF_CANVAS_EDGE,
  MAX_PDF_CANVAS_PIXELS,
  computeBoundedPdfScale,
  canvasToBlob,
  canvasToObjectUrl
} from '../src/utils/pdfPipeline.js';
import { createActivePngExportCache } from '../src/utils/stagePreview.js';

// Valid 1x1 white PNG without a pHYs chunk
const BASE_PNG_BYTES = Uint8Array.from(
  Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==',
    'base64'
  )
);

function readUint32BE(bytes, offset) {
  return (
    ((bytes[offset] << 24) |
      (bytes[offset + 1] << 16) |
      (bytes[offset + 2] << 8) |
      bytes[offset + 3]) >>>
    0
  );
}

function parsePngChunks(bytes) {
  const chunks = [];
  let offset = 8;
  while (offset + 12 <= bytes.length) {
    const length = readUint32BE(bytes, offset);
    const type = String.fromCharCode(
      bytes[offset + 4],
      bytes[offset + 5],
      bytes[offset + 6],
      bytes[offset + 7]
    );
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    const crcOffset = dataEnd;
    const crc = readUint32BE(bytes, crcOffset);
    const expectedCrc = computePngCrc32(bytes, offset + 4, dataEnd);
    chunks.push({
      offset,
      length,
      type,
      data: bytes.subarray(dataStart, dataEnd),
      crc,
      expectedCrc
    });
    offset = crcOffset + 4;
    if (type === 'IEND') break;
  }
  return chunks;
}

test('injectPngDpiChunk inserts a 21-byte 300 DPI pHYs chunk (11811 px/m) with valid CRC32 right after IHDR', () => {
  const patched = injectPngDpiChunk(BASE_PNG_BYTES);
  assert.equal(patched.length, BASE_PNG_BYTES.length + 21);

  const chunks = parsePngChunks(patched);
  assert.equal(chunks[0].type, 'IHDR');
  assert.equal(chunks[1].type, 'pHYs');
  assert.equal(chunks[1].length, 9);
  assert.equal(chunks[1].crc, chunks[1].expectedCrc);

  const xPpm = readUint32BE(chunks[1].data, 0);
  const yPpm = readUint32BE(chunks[1].data, 4);
  const unit = chunks[1].data[8];
  assert.equal(xPpm, 11811);
  assert.equal(yPpm, 11811);
  assert.equal(unit, 1);

  // Every chunk in the output must retain a valid CRC32 and end with IEND
  for (const chunk of chunks) {
    assert.equal(chunk.crc, chunk.expectedCrc, `CRC mismatch in ${chunk.type}`);
  }
  assert.equal(chunks[chunks.length - 1].type, 'IEND');
});

test('injectPngDpiChunk replaces existing pHYs chunks without creating duplicates', () => {
  // First inject 203 DPI (7992 px/m), then overwrite with 300 DPI (11811 px/m)
  const at203 = injectPngDpiChunk(BASE_PNG_BYTES, 203);
  const chunks203 = parsePngChunks(at203);
  const phys203 = chunks203.filter((c) => c.type === 'pHYs');
  assert.equal(phys203.length, 1);
  assert.equal(readUint32BE(phys203[0].data, 0), Math.round(203 / 0.0254));
  assert.equal(phys203[0].crc, phys203[0].expectedCrc);

  const at300 = injectPngDpiChunk(at203, 300);
  assert.equal(at300.length, at203.length);

  const chunks300 = parsePngChunks(at300);
  const phys300 = chunks300.filter((c) => c.type === 'pHYs');
  assert.equal(phys300.length, 1);
  assert.equal(chunks300[1].type, 'pHYs');
  assert.equal(readUint32BE(phys300[0].data, 0), 11811);
  assert.equal(readUint32BE(phys300[0].data, 4), 11811);
  assert.equal(phys300[0].data[8], 1);
  assert.equal(phys300[0].crc, phys300[0].expectedCrc);
});

test('injectPngDpiChunk returns non-PNG, empty, null, or truncated inputs unchanged without throwing', () => {
  assert.equal(injectPngDpiChunk(null), null);
  assert.equal(injectPngDpiChunk(undefined), undefined);

  const empty = new Uint8Array(0);
  assert.equal(injectPngDpiChunk(empty), empty);

  const jpegBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
  assert.equal(injectPngDpiChunk(jpegBytes), jpegBytes);

  const truncatedHeader = BASE_PNG_BYTES.subarray(0, 20);
  assert.equal(injectPngDpiChunk(truncatedHeader), truncatedHeader);

  const truncatedBody = BASE_PNG_BYTES.subarray(0, BASE_PNG_BYTES.length - 5);
  assert.equal(injectPngDpiChunk(truncatedBody), truncatedBody);
});

test('injectPngDpiBlob, canvasToBlob, canvasToObjectUrl, and stagePreview default encoder inject pHYs only for PNG', async () => {
  const rawPngBlob = new Blob([BASE_PNG_BYTES], { type: 'image/png' });
  const patchedBlob = await injectPngDpiBlob(rawPngBlob, 300);
  const patchedBytes = new Uint8Array(await patchedBlob.arrayBuffer());
  const chunks = parsePngChunks(patchedBytes);
  assert.equal(chunks[1].type, 'pHYs');
  assert.equal(readUint32BE(chunks[1].data, 0), 11811);

  const jpegRaw = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
  const mockCanvas = {
    width: 1200,
    height: 1800,
    toBlob(cb, mimeType) {
      if (mimeType === 'image/png') {
        cb(new Blob([BASE_PNG_BYTES], { type: 'image/png' }));
      } else {
        cb(new Blob([jpegRaw], { type: mimeType || 'image/jpeg' }));
      }
    }
  };

  // PNG path embeds pHYs
  const pngBlob = await canvasToBlob(mockCanvas, 'image/png');
  const pngChunks = parsePngChunks(new Uint8Array(await pngBlob.arrayBuffer()));
  assert.equal(pngChunks[1].type, 'pHYs');
  assert.equal(readUint32BE(pngChunks[1].data, 0), 11811);

  // JPEG preview path stays untouched
  const jpegBlob = await canvasToBlob(mockCanvas, 'image/jpeg', 0.85);
  assert.deepEqual(new Uint8Array(await jpegBlob.arrayBuffer()), jpegRaw);

  // stagePreview default encoder embeds pHYs
  const createdBlobs = [];
  const cache = createActivePngExportCache({
    createObjectURL: (blob) => {
      createdBlobs.push(blob);
      return 'blob:test-default-phys';
    },
    revokeObjectURL: () => {}
  });
  const exported = await cache.ensure(mockCanvas, 1);
  assert.ok(exported);
  assert.equal(createdBlobs.length, 1);
  const stageChunks = parsePngChunks(new Uint8Array(await createdBlobs[0].arrayBuffer()));
  assert.equal(stageChunks[1].type, 'pHYs');
  assert.equal(readUint32BE(stageChunks[1].data, 0), 11811);

  // canvasToObjectUrl inherits PNG pHYs injection
  const origCreate = URL.createObjectURL;
  let capturedUrlBlob = null;
  URL.createObjectURL = (blob) => {
    capturedUrlBlob = blob;
    return 'blob:url-phys';
  };
  try {
    const url = await canvasToObjectUrl(mockCanvas, 'image/png');
    assert.equal(url, 'blob:url-phys');
    assert.ok(capturedUrlBlob);
    const urlChunks = parsePngChunks(new Uint8Array(await capturedUrlBlob.arrayBuffer()));
    assert.equal(urlChunks[1].type, 'pHYs');
    assert.equal(readUint32BE(urlChunks[1].data, 0), 11811);
  } finally {
    URL.createObjectURL = origCreate;
  }
});

test('300 DPI PDF_RENDER_SCALE and computeBoundedPdfScale yield exact 4x6, Letter, and A4 dimensions and clamp oversized pages', () => {
  assert.equal(PDF_RENDER_SCALE, 300 / 72);

  // 4x6 thermal PDF (288 x 432 pt) -> exact 1200 x 1800 px
  const scale4x6 = computeBoundedPdfScale(288, 432);
  assert.equal(scale4x6, 300 / 72);
  assert.equal(Math.min(MAX_PDF_CANVAS_EDGE, Math.round(288 * scale4x6)), 1200);
  assert.equal(Math.min(MAX_PDF_CANVAS_EDGE, Math.round(432 * scale4x6)), 1800);

  // US Letter PDF (612 x 792 pt) -> exact 2550 x 3300 px
  const scaleLetter = computeBoundedPdfScale(612, 792);
  assert.equal(scaleLetter, 300 / 72);
  assert.equal(Math.min(MAX_PDF_CANVAS_EDGE, Math.round(612 * scaleLetter)), 2550);
  assert.equal(Math.min(MAX_PDF_CANVAS_EDGE, Math.round(792 * scaleLetter)), 3300);

  // A4 PDF (595.28 x 841.89 pt) -> exact 2480 x 3508 px
  const scaleA4 = computeBoundedPdfScale(595.28, 841.89);
  assert.equal(scaleA4, 300 / 72);
  assert.equal(Math.min(MAX_PDF_CANVAS_EDGE, Math.round(595.28 * scaleA4)), 2480);
  assert.equal(Math.min(MAX_PDF_CANVAS_EDGE, Math.round(841.89 * scaleA4)), 3508);

  // Oversized architectural sheet (1200 x 1800 pt) clamps cleanly within 4096px edge & 16 MP
  const scaleOversized = computeBoundedPdfScale(1200, 1800);
  assert.ok(scaleOversized < PDF_RENDER_SCALE);
  const wOversized = Math.min(MAX_PDF_CANVAS_EDGE, Math.round(1200 * scaleOversized));
  const hOversized = Math.min(MAX_PDF_CANVAS_EDGE, Math.round(1800 * scaleOversized));
  assert.ok(wOversized <= MAX_PDF_CANVAS_EDGE);
  assert.ok(hOversized <= MAX_PDF_CANVAS_EDGE);
  assert.ok(wOversized * hOversized <= MAX_PDF_CANVAS_PIXELS);
});
