export const BUSY_DROP_NOTICE =
  'A scan is already in progress. Wait for it to finish or click Cancel before dropping another file.';

/**
 * Returns true when a DragEvent's DataTransfer carries file payloads rather
 * than plain text or in-page selections.
 *
 * @param {DataTransfer | null | undefined} dataTransfer
 * @returns {boolean}
 */
export function hasFileDragPayload(dataTransfer) {
  const types = dataTransfer?.types;
  if (!types) return false;
  if (typeof types.includes === 'function') {
    return types.includes('Files');
  }
  if (typeof types.contains === 'function') {
    return types.contains('Files');
  }
  return Array.from(types).includes('Files');
}

/**
 * Extracts dropped File objects as a plain array.
 *
 * @param {DataTransfer | null | undefined} dataTransfer
 * @returns {File[]}
 */
export function extractDroppedFiles(dataTransfer) {
  const files = dataTransfer?.files;
  if (!files || files.length === 0) return [];
  return Array.from(files);
}

/**
 * Builds the inline notice shown in Step 1 when a drop includes more than one file.
 *
 * @param {number} totalFiles
 * @param {{ queued?: boolean }} [options]
 * @returns {string}
 */
export function buildMultiFileNotice(totalFiles, { queued = false } = {}) {
  const extraCount = Math.max(0, totalFiles - 1);
  if (extraCount === 0) return '';
  const extraLabel = extraCount === 1 ? '1 extra file was' : `${extraCount} extra files were`;
  const action = queued ? 'Queued the first file' : 'Cropping the first file';
  return `One file runs at a time. ${action}; ${extraLabel} skipped.`;
}

/**
 * Returns state-specific copy for the full-viewport drop overlay.
 *
 * @param {string} status
 * @returns {{ heading: string, description: string, footer: string }}
 */
export function getDropOverlayCopy(status) {
  switch (status) {
    case 'success':
      return {
        heading: 'Drop to replace current label',
        description:
          'Release a PDF, PNG, JPG, or WEBP anywhere in this window.',
        footer: 'One file processed at a time · Press Esc to cancel'
      };
    case 'loading':
      return {
        heading: 'Drop to queue your shipping label',
        description:
          'Your file will start cropping automatically as soon as the label detector finishes loading.',
        footer: 'One file queued at a time · Press Esc to cancel'
      };
    case 'processing':
      return {
        heading: 'A scan is already in progress',
        description:
          'Wait for the current scan to finish or click Cancel before dropping another label.',
        footer: 'Drop will be ignored while scanning · Press Esc to cancel'
      };
    case 'error':
      return {
        heading: 'Drop a new shipping label to try again',
        description:
          'Release a PDF, PNG, JPG, or WEBP anywhere in this window.',
        footer: 'One file processed at a time · Press Esc to cancel'
      };
    default:
      return {
        heading: 'Drop a shipping label anywhere',
        description:
          'Release a PDF, PNG, JPG, or WEBP anywhere in this window.',
        footer: 'One file processed at a time · Press Esc to cancel'
      };
  }
}
