import { collectReadyLabels } from './intakeQueue.js';
import { packDetectionsIntoSheets } from './sheetImposition.js';

/**
 * Flattens ready queue entries (from collectReadyLabels) into detection objects
 * with each detection's owning queueItemId attached for cross-file imposition.
 */
export function flattenReadySheetDetections(readyEntries) {
  if (!Array.isArray(readyEntries) || readyEntries.length === 0) {
    return [];
  }

  const flattened = [];
  for (const entry of readyEntries) {
    if (!entry?.detection) continue;
    const queueItemId =
      entry.queueItem?.id ?? entry.detection.queueItemId ?? null;
    flattened.push({
      ...entry.detection,
      queueItemId
    });
  }
  return flattened;
}

/**
 * Collects all ready detections across the entire queue in queue order with
 * each detection's owning queueItemId attached.
 */
export function flattenQueueReadyDetections(queue) {
  return flattenReadySheetDetections(collectReadyLabels(queue));
}

/**
 * Finds the active label's global index and 0-based / 1-based sheet position
 * within a flattened queue-wide detection list.
 */
export function findActiveQueueSheetPosition(
  flatDetections,
  {
    activeQueueId = null,
    activeLabelId = null,
    fallbackIndex = 0,
    slotsPerSheet = 1
  } = {}
) {
  const list = Array.isArray(flatDetections) ? flatDetections : [];
  const perSheet = Math.max(1, Math.floor(Number(slotsPerSheet) || 1));
  const totalLabels = list.length;
  const totalSheets = Math.max(1, Math.ceil(totalLabels / perSheet));

  if (totalLabels === 0) {
    return {
      globalIndex: 0,
      sheetIndex: 0,
      sheetPageNum: 1,
      totalSheets: 1,
      totalLabels: 0
    };
  }

  let matchedIndex = -1;
  if (activeLabelId) {
    if (activeQueueId) {
      matchedIndex = list.findIndex(
        (cand) =>
          cand?.id === activeLabelId && cand?.queueItemId === activeQueueId
      );
    }
    if (matchedIndex < 0) {
      matchedIndex = list.findIndex((cand) => cand?.id === activeLabelId);
    }
  }

  if (matchedIndex < 0 && activeQueueId) {
    const safeFallback = Math.max(0, Math.floor(Number(fallbackIndex) || 0));
    let withinQueueCount = 0;
    for (let i = 0; i < list.length; i += 1) {
      if (list[i]?.queueItemId === activeQueueId) {
        if (withinQueueCount === safeFallback) {
          matchedIndex = i;
          break;
        }
        withinQueueCount += 1;
      }
    }
  }

  const globalIndex =
    matchedIndex >= 0
      ? matchedIndex
      : Math.min(
          totalLabels - 1,
          Math.max(0, Math.floor(Number(fallbackIndex) || 0))
        );
  const sheetIndex = Math.min(
    totalSheets - 1,
    Math.floor(globalIndex / perSheet)
  );

  return {
    globalIndex,
    sheetIndex,
    sheetPageNum: sheetIndex + 1,
    totalSheets,
    totalLabels
  };
}

/**
 * Builds the queue-wide Auto-pack sheet chunks and resolves the active sheet
 * chunk for preview rendering.
 */
export function resolveAutoPackSheet(
  queue,
  {
    activeQueueId = null,
    activeLabelId = null,
    fallbackIndex = 0,
    slotsPerSheet = 1
  } = {}
) {
  const flatDetections = flattenQueueReadyDetections(queue);
  const sheets = packDetectionsIntoSheets(flatDetections, slotsPerSheet);
  const position = findActiveQueueSheetPosition(flatDetections, {
    activeQueueId,
    activeLabelId,
    fallbackIndex,
    slotsPerSheet
  });
  const chunk = sheets[position.sheetIndex] || [];

  return {
    flatDetections,
    sheets,
    chunk,
    ...position
  };
}
