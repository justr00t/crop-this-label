import { useState, useEffect, useRef, useCallback } from 'react';

/**
 * Determines which focus target (if any) should receive programmatic focus
 * when the workbench transitions between workflow states.
 *
 * @param {object} params
 * @param {string | null} params.prevStatus
 * @param {string} params.nextStatus
 * @param {boolean} params.userInitiatedReset
 * @returns {'dropzone' | 'processingHeading' | 'successHeading' | 'errorHeading' | null}
 */
export function resolveFocusTargetKey({
  prevStatus,
  nextStatus,
  userInitiatedReset = false
}) {
  if (!prevStatus || prevStatus === nextStatus) {
    return null;
  }

  if (nextStatus === 'processing') {
    if (
      prevStatus === 'ready' ||
      prevStatus === 'success' ||
      prevStatus === 'error'
    ) {
      return 'processingHeading';
    }
    return null;
  }

  if (nextStatus === 'success') {
    if (prevStatus === 'processing') {
      return 'successHeading';
    }
    return null;
  }

  if (nextStatus === 'error' || nextStatus === 'model-error') {
    if (
      prevStatus === 'processing' ||
      prevStatus === 'ready' ||
      prevStatus === 'success'
    ) {
      return 'errorHeading';
    }
    return null;
  }

  if (nextStatus === 'ready') {
    if (
      userInitiatedReset &&
      (prevStatus === 'success' ||
        prevStatus === 'error' ||
        prevStatus === 'model-error' ||
        prevStatus === 'processing')
    ) {
      return 'dropzone';
    }
    return null;
  }

  return null;
}

/**
 * Returns true if programmatic focus should be skipped to avoid stealing focus
 * while the user is actively interacting with masthead controls.
 *
 * @param {Element | null | undefined} activeElement
 * @returns {boolean}
 */
export function shouldSkipFocusMove(activeElement) {
  if (!activeElement || typeof activeElement.closest !== 'function') {
    return false;
  }
  return Boolean(activeElement.closest('header.app-masthead'));
}

function scheduleNextFrame(callback) {
  if (typeof requestAnimationFrame === 'function') {
    const id = requestAnimationFrame(callback);
    return () => cancelAnimationFrame(id);
  }
  const id = setTimeout(callback, 0);
  return () => clearTimeout(id);
}

/**
 * Central workbench screen reader announcer and programmatic focus manager.
 *
 * - Exposes `announcement` for a single persistent polite live region
 *   (`role="status"`, `aria-live="polite"`, `aria-atomic="true"`).
 * - Exposes `announce(message)` which clears and reapplies identical
 *   consecutive messages on the next animation frame so repeated actions
 *   (such as repeated rotations or resets) are still spoken.
 * - Tracks previous workflow status and moves focus programmatically across
 *   state transitions without dropping focus to `document.body` or stealing
 *   focus on initial load / masthead interaction.
 *
 * @param {string} status
 */
export function useWorkbenchAccessibility(status) {
  const [announcement, setAnnouncement] = useState('');

  const dropzoneRef = useRef(null);
  const processingHeadingRef = useRef(null);
  const successHeadingRef = useRef(null);
  const errorHeadingRef = useRef(null);

  const prevStatusRef = useRef(status);
  const userInitiatedResetRef = useRef(false);
  const currentAnnouncementRef = useRef('');
  const cancelScheduledFrameRef = useRef(null);

  const cancelPendingAnnouncement = useCallback(() => {
    if (cancelScheduledFrameRef.current) {
      cancelScheduledFrameRef.current();
      cancelScheduledFrameRef.current = null;
    }
  }, []);

  const announce = useCallback(
    (message) => {
      cancelPendingAnnouncement();

      const normalized = typeof message === 'string' ? message.trim() : '';
      if (!normalized) {
        currentAnnouncementRef.current = '';
        setAnnouncement('');
        return;
      }

      if (currentAnnouncementRef.current === normalized) {
        setAnnouncement('');
        cancelScheduledFrameRef.current = scheduleNextFrame(() => {
          cancelScheduledFrameRef.current = null;
          currentAnnouncementRef.current = normalized;
          setAnnouncement(normalized);
        });
      } else {
        currentAnnouncementRef.current = normalized;
        setAnnouncement(normalized);
      }
    },
    [cancelPendingAnnouncement]
  );

  const markUserReset = useCallback(() => {
    userInitiatedResetRef.current = true;
  }, []);

  useEffect(() => {
    return () => {
      cancelPendingAnnouncement();
    };
  }, [cancelPendingAnnouncement]);

  useEffect(() => {
    const prevStatus = prevStatusRef.current;
    prevStatusRef.current = status;

    const userInitiatedReset = userInitiatedResetRef.current;
    userInitiatedResetRef.current = false;

    if (prevStatus === 'loading' && status === 'ready') {
      cancelPendingAnnouncement();
      cancelScheduledFrameRef.current = scheduleNextFrame(() => {
        cancelScheduledFrameRef.current = null;
        const readyMsg =
          'Label cropper ready. Drop or select a shipping label file.';
        currentAnnouncementRef.current = readyMsg;
        setAnnouncement(readyMsg);
      });
      return;
    }

    const targetKey = resolveFocusTargetKey({
      prevStatus,
      nextStatus: status,
      userInitiatedReset
    });

    if (!targetKey) {
      return;
    }

    if (
      typeof document !== 'undefined' &&
      shouldSkipFocusMove(document.activeElement)
    ) {
      return;
    }

    const targetMap = {
      dropzone: dropzoneRef.current,
      processingHeading: processingHeadingRef.current,
      successHeading: successHeadingRef.current,
      errorHeading: errorHeadingRef.current
    };

    const targetEl = targetMap[targetKey];
    if (targetEl && typeof targetEl.focus === 'function') {
      targetEl.focus();
    }
  }, [status, cancelPendingAnnouncement]);

  return {
    announcement,
    announce,
    markUserReset,
    dropzoneRef,
    processingHeadingRef,
    successHeadingRef,
    errorHeadingRef
  };
}
