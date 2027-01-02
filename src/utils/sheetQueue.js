import { collectReadyLabels } from './intakeQueue.js';
import { packQueueLabelsIntoSheets } from './sheetImposition.js';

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
  const plan = packQueueLabelsIntoSheets(flatDetections, slotsPerSheet, {
    activeQueueId,
    activeLabelId,
    fallbackIndex
  });

  return {
    globalIndex: plan.globalIndex,
    sheetIndex: plan.activeSheetIndex,
    sheetPageNum: plan.activeSheetPageNum,
    totalSheets: plan.totalSheets,
    totalLabels: plan.totalLabels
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
  const plan = packQueueLabelsIntoSheets(
    collectReadyLabels(queue),
    slotsPerSheet,
    {
      activeQueueId,
      activeLabelId,
      fallbackIndex
    }
  );

  return {
    flatDetections: plan.flatDetections,
    sheets: plan.sheets,
    chunk: plan.activeSheetChunk,
    globalIndex: plan.globalIndex,
    sheetIndex: plan.activeSheetIndex,
    sheetPageNum: plan.activeSheetPageNum,
    totalSheets: plan.totalSheets,
    totalLabels: plan.totalLabels,
    filledSlotCount: plan.filledSlotCount
  };
}
