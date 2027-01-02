import { LABEL_DPI } from './labelRenderer.js';

const PNG_SIGNATURE = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a
]);

const CHUNK_TYPE_IHDR = 0x49484452; // 'IHDR'
const CHUNK_TYPE_PHYS = 0x70485973; // 'pHYs'
const CHUNK_TYPE_IEND = 0x49454e44; // 'IEND'

const PHYS_DATA_LENGTH = 9;
const PHYS_CHUNK_TOTAL_LENGTH = 12 + PHYS_DATA_LENGTH; // 21 bytes
const PHYS_UNIT_METER = 1;
const METERS_PER_INCH = 0.0254;

// Pure JavaScript IEEE 802.3 CRC32 lookup table (polynomial 0xedb88320).
const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? (0xedb88320 ^ (c >>> 1)) >>> 0 : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function readUint32BE(bytes, offset) {
  return (
    ((bytes[offset] << 24) |
      (bytes[offset + 1] << 16) |
      (bytes[offset + 2] << 8) |
      bytes[offset + 3]) >>>
    0
  );
}

function writeUint32BE(bytes, offset, value) {
  bytes[offset] = (value >>> 24) & 0xff;
  bytes[offset + 1] = (value >>> 16) & 0xff;
  bytes[offset + 2] = (value >>> 8) & 0xff;
  bytes[offset + 3] = value & 0xff;
}

/**
 * Computes IEEE 802.3 CRC32 over `bytes[start..end)`.
 */
export function computePngCrc32(bytes, start = 0, end = bytes.length) {
  let crc = 0xffffffff;
  for (let i = start; i < end; i += 1) {
    crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function hasPngSignature(bytes) {
  if (bytes.length < PNG_SIGNATURE.length) return false;
  for (let i = 0; i < PNG_SIGNATURE.length; i += 1) {
    if (bytes[i] !== PNG_SIGNATURE[i]) return false;
  }
  return true;
}

function buildPhysChunk(dpi) {
  const safeDpi = Number.isFinite(dpi) && dpi > 0 ? dpi : LABEL_DPI;
  const ppm = Math.max(1, Math.round(safeDpi / METERS_PER_INCH));
  const chunk = new Uint8Array(PHYS_CHUNK_TOTAL_LENGTH);

  writeUint32BE(chunk, 0, PHYS_DATA_LENGTH);
  writeUint32BE(chunk, 4, CHUNK_TYPE_PHYS);
  writeUint32BE(chunk, 8, ppm);
  writeUint32BE(chunk, 12, ppm);
  chunk[16] = PHYS_UNIT_METER;

  const crc = computePngCrc32(chunk, 4, 17);
  writeUint32BE(chunk, 17, crc);

  return chunk;
}

/**
 * Embeds a 21-byte PNG `pHYs` physical pixel dimensions chunk (default 300 DPI =
 * 11811 px/m, unit = meter) immediately after `IHDR`, replacing any existing `pHYs`
 * chunk(s). Non-PNG or truncated byte arrays are returned unchanged without throwing.
 */
export function injectPngDpiChunk(pngBytes, dpi = LABEL_DPI) {
  if (!(pngBytes instanceof Uint8Array) || !hasPngSignature(pngBytes)) {
    return pngBytes;
  }

  const totalLen = pngBytes.length;
  // Minimum valid PNG has 8-byte signature + 12-byte IHDR envelope.
  if (totalLen < PNG_SIGNATURE.length + 12) {
    return pngBytes;
  }

  const ihdrOffset = PNG_SIGNATURE.length;
  const ihdrDataLen = readUint32BE(pngBytes, ihdrOffset);
  const ihdrType = readUint32BE(pngBytes, ihdrOffset + 4);
  if (ihdrType !== CHUNK_TYPE_IHDR || ihdrDataLen > totalLen - ihdrOffset - 12) {
    return pngBytes;
  }

  const afterIhdrOffset = ihdrOffset + 12 + ihdrDataLen;
  const keptSlices = [];
  let keptBytesLength = 0;
  let offset = afterIhdrOffset;

  while (offset < totalLen) {
    if (offset + 12 > totalLen) {
      return pngBytes;
    }
    const chunkDataLen = readUint32BE(pngBytes, offset);
    if (chunkDataLen > totalLen - offset - 12) {
      return pngBytes;
    }
    const chunkType = readUint32BE(pngBytes, offset + 4);
    const chunkEnd = offset + 12 + chunkDataLen;

    if (chunkType !== CHUNK_TYPE_PHYS) {
      keptSlices.push([offset, chunkEnd]);
      keptBytesLength += chunkEnd - offset;
    }

    offset = chunkEnd;
    if (chunkType === CHUNK_TYPE_IEND) {
      if (offset < totalLen) {
        keptSlices.push([offset, totalLen]);
        keptBytesLength += totalLen - offset;
      }
      break;
    }
  }

  const physChunk = buildPhysChunk(dpi);
  const output = new Uint8Array(afterIhdrOffset + physChunk.length + keptBytesLength);
  output.set(pngBytes.subarray(0, afterIhdrOffset), 0);
  output.set(physChunk, afterIhdrOffset);

  let writeOffset = afterIhdrOffset + physChunk.length;
  for (let i = 0; i < keptSlices.length; i += 1) {
    const [sliceStart, sliceEnd] = keptSlices[i];
    output.set(pngBytes.subarray(sliceStart, sliceEnd), writeOffset);
    writeOffset += sliceEnd - sliceStart;
  }

  return output;
}

/**
 * Convenience wrapper that embeds a PNG `pHYs` chunk into a PNG Blob.
 * Returns the original blob unchanged if it is missing or unreadable.
 */
export async function injectPngDpiBlob(blob, dpi = LABEL_DPI) {
  if (!blob || typeof blob.arrayBuffer !== 'function') {
    return blob;
  }
  const rawBytes = new Uint8Array(await blob.arrayBuffer());
  const patchedBytes = injectPngDpiChunk(rawBytes, dpi);
  if (patchedBytes === rawBytes) {
    return blob;
  }
  return new Blob([patchedBytes], { type: blob.type || 'image/png' });
}
