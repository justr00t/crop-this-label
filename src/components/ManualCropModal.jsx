import { useState, useEffect, useRef, useCallback } from 'react';
import { ChevronLeft, ChevronRight, ArrowLeftRight, X } from 'lucide-react';
import {
  MIN_CROP_SIZE,
  getPresetBaseAspect,
  getPresetCropLabels,
  detectCropOrientation,
  getTargetAspect,
  createCenteredCropBox,
  clampCropBox,
  roundAndClampCropBox,
  moveCropBox,
  resizeCropBox,
  snapBoxToAspect,
  displayDeltaToSourceDelta
} from '../utils/cropMath';
import { mapBoundingBoxToFullRes } from '../utils/pdfPipeline';

const HANDLES = [
  { id: 'nw', label: 'Resize top-left corner', cursor: 'nwse-resize' },
  { id: 'n', label: 'Resize top edge', cursor: 'ns-resize' },
  { id: 'ne', label: 'Resize top-right corner', cursor: 'nesw-resize' },
  { id: 'w', label: 'Resize left edge', cursor: 'ew-resize' },
  { id: 'e', label: 'Resize right edge', cursor: 'ew-resize' },
  { id: 'sw', label: 'Resize bottom-left corner', cursor: 'nesw-resize' },
  { id: 's', label: 'Resize bottom edge', cursor: 'ns-resize' },
  { id: 'se', label: 'Resize bottom-right corner', cursor: 'nwse-resize' }
];

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function ManualCropModal({
  activePreset = null,
  pageTotal,
  initialPageIndex = 0,
  initialDetection = null,
  loadPage,
  onCancel,
  onApply
}) {
  const baseAspect = getPresetBaseAspect(activePreset);
  const cropLabels = getPresetCropLabels(activePreset);

  const [pageIndex, setPageIndex] = useState(initialPageIndex);
  const [loadedState, setLoadedState] = useState({
    pageIndex: -1,
    data: null,
    error: null
  });
  const [cropBox, setCropBox] = useState(null);
  const [lockAspect, setLockAspect] = useState(true);
  const [orientation, setOrientation] = useState(() =>
    detectCropOrientation(initialDetection?.boundingBox, 'portrait')
  );

  const isLoadingPage = loadedState.pageIndex !== pageIndex;
  const pageData = isLoadingPage ? null : loadedState.data;
  const pageError = isLoadingPage ? null : loadedState.error;

  const dialogRef = useRef(null);
  const stageRef = useRef(null);
  const cropBoxRef = useRef(null);
  const latestCropBoxRef = useRef(cropBox);
  const dragStateRef = useRef(null);
  const dragRafIdRef = useRef(null);
  const pendingPointerRef = useRef(null);
  const loadSeqRef = useRef(0);

  useEffect(() => {
    latestCropBoxRef.current = cropBox;
  }, [cropBox]);

  useEffect(() => {
    return () => {
      if (dragRafIdRef.current !== null) {
        cancelAnimationFrame(dragRafIdRef.current);
        dragRafIdRef.current = null;
      }
      pendingPointerRef.current = null;
    };
  }, []);

  // Load the active page image & dimensions whenever pageIndex changes
  useEffect(() => {
    if (!loadPage) return;
    const seq = ++loadSeqRef.current;

    Promise.resolve(loadPage(pageIndex))
      .then((data) => {
        if (loadSeqRef.current !== seq) return;
        if (!data || !data.src || !data.width || !data.height) {
          setLoadedState({
            pageIndex,
            data: null,
            error: 'Could not load this page for cropping.'
          });
          setCropBox(null);
          return;
        }
        setLoadedState({ pageIndex, data, error: null });

        const matchesInitial =
          initialDetection &&
          (initialDetection.pageIndex ?? 0) === pageIndex &&
          Array.isArray(initialDetection.boundingBox) &&
          initialDetection.boundingBox.length === 4;

        if (matchesInitial) {
          const mapped = mapBoundingBoxToFullRes(
            initialDetection.boundingBox,
            initialDetection.pageWidth || data.width,
            initialDetection.pageHeight || data.height,
            data.width,
            data.height
          );
          setCropBox(clampCropBox(mapped, data.width, data.height, MIN_CROP_SIZE));
        } else {
          const defaultOrient = detectCropOrientation(
            initialDetection?.boundingBox,
            'portrait'
          );
          setCropBox(
            createCenteredCropBox(
              data.width,
              data.height,
              defaultOrient,
              0.72,
              baseAspect
            )
          );
        }
      })
      .catch(() => {
        if (loadSeqRef.current !== seq) return;
        setLoadedState({
          pageIndex,
          data: null,
          error: 'Could not render this page for manual cropping.'
        });
        setCropBox(null);
      });
  }, [pageIndex, loadPage, initialDetection, baseAspect]);

  // Lock body scroll and focus dialog on mount
  useEffect(() => {
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const frameId = requestAnimationFrame(() => {
      if (cropBoxRef.current) {
        cropBoxRef.current.focus();
      } else if (dialogRef.current) {
        dialogRef.current.focus();
      }
    });

    return () => {
      cancelAnimationFrame(frameId);
      document.body.style.overflow = prevOverflow;
    };
  }, []);

  // Escape key & Tab focus trap
  useEffect(() => {
    const handleKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onCancel();
        return;
      }

      if (event.key === 'Tab' && dialogRef.current) {
        const focusables = Array.from(
          dialogRef.current.querySelectorAll(FOCUSABLE_SELECTOR)
        );
        if (focusables.length === 0) return;

        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (event.shiftKey) {
          if (
            document.activeElement === first ||
            !dialogRef.current.contains(document.activeElement)
          ) {
            event.preventDefault();
            last.focus();
          }
        } else if (
          document.activeElement === last ||
          !dialogRef.current.contains(document.activeElement)
        ) {
          event.preventDefault();
          first.focus();
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onCancel]);

  const commitDragPointer = useCallback(
    (clientX, clientY) => {
      const drag = dragStateRef.current;
      if (!drag || !pageData) return;

      const [dx, dy] = displayDeltaToSourceDelta(
        clientX - drag.startX,
        clientY - drag.startY,
        drag.displayWidth,
        drag.displayHeight,
        pageData.width,
        pageData.height
      );

      let nextBox = null;
      if (drag.mode === 'move') {
        nextBox = moveCropBox(
          drag.startBox,
          dx,
          dy,
          pageData.width,
          pageData.height
        );
      } else if (drag.mode === 'resize' && drag.handle) {
        nextBox = resizeCropBox(
          drag.startBox,
          drag.handle,
          dx,
          dy,
          pageData.width,
          pageData.height,
          {
            lockAspect,
            targetAspect: getTargetAspect(orientation, baseAspect),
            minSize: MIN_CROP_SIZE
          }
        );
      }

      if (nextBox) {
        latestCropBoxRef.current = nextBox;
        setCropBox(nextBox);
      }
    },
    [pageData, lockAspect, orientation, baseAspect]
  );

  const handlePointerDown = useCallback(
    (event, mode, handle = null) => {
      const currentBox = latestCropBoxRef.current;
      if (!currentBox || !pageData || !stageRef.current) return;
      if (event.button !== undefined && event.button !== 0) return;

      event.preventDefault();
      event.stopPropagation();

      const rect = stageRef.current.getBoundingClientRect();
      if (!rect.width || !rect.height) return;

      if (dragRafIdRef.current !== null) {
        cancelAnimationFrame(dragRafIdRef.current);
        dragRafIdRef.current = null;
      }
      pendingPointerRef.current = null;

      dragStateRef.current = {
        mode,
        handle,
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        startBox: currentBox,
        displayWidth: rect.width,
        displayHeight: rect.height
      };

      if (typeof event.currentTarget.setPointerCapture === 'function') {
        try {
          event.currentTarget.setPointerCapture(event.pointerId);
        } catch {
          // Ignore synthetic events without active pointer
        }
      }
    },
    [pageData]
  );

  const handlePointerMove = useCallback(
    (event) => {
      const drag = dragStateRef.current;
      if (!drag || !pageData) return;
      if (drag.pointerId !== undefined && event.pointerId !== drag.pointerId) {
        return;
      }

      event.preventDefault();
      pendingPointerRef.current = {
        clientX: event.clientX,
        clientY: event.clientY
      };

      if (dragRafIdRef.current === null) {
        dragRafIdRef.current = requestAnimationFrame(() => {
          dragRafIdRef.current = null;
          const pending = pendingPointerRef.current;
          pendingPointerRef.current = null;
          if (!pending) return;
          commitDragPointer(pending.clientX, pending.clientY);
        });
      }
    },
    [pageData, commitDragPointer]
  );

  const handlePointerUp = useCallback(
    (event) => {
      const drag = dragStateRef.current;
      if (!drag) return;
      if (drag.pointerId !== undefined && event.pointerId !== drag.pointerId) {
        return;
      }

      if (dragRafIdRef.current !== null) {
        cancelAnimationFrame(dragRafIdRef.current);
        dragRafIdRef.current = null;
      }

      const pending = pendingPointerRef.current;
      pendingPointerRef.current = null;
      if (pending) {
        commitDragPointer(pending.clientX, pending.clientY);
      }

      dragStateRef.current = null;
      if (
        typeof event.currentTarget.releasePointerCapture === 'function' &&
        event.pointerId !== undefined
      ) {
        try {
          event.currentTarget.releasePointerCapture(event.pointerId);
        } catch {
          // Ignore if capture already released
        }
      }
    },
    [commitDragPointer]
  );

  const handleCropBoxKeyDown = useCallback(
    (event) => {
      const currentBox = latestCropBoxRef.current;
      if (!currentBox || !pageData) return;
      const step = event.shiftKey ? 20 : 4;
      let dx = 0;
      let dy = 0;

      switch (event.key) {
        case 'ArrowLeft':
          dx = -step;
          break;
        case 'ArrowRight':
          dx = step;
          break;
        case 'ArrowUp':
          dy = -step;
          break;
        case 'ArrowDown':
          dy = step;
          break;
        default:
          return;
      }

      event.preventDefault();
      const nextBox = moveCropBox(
        currentBox,
        dx,
        dy,
        pageData.width,
        pageData.height
      );
      latestCropBoxRef.current = nextBox;
      setCropBox(nextBox);
    },
    [pageData]
  );

  const handleResizeHandleKeyDown = useCallback(
    (event, handleId) => {
      const currentBox = latestCropBoxRef.current;
      if (!currentBox || !pageData) return;
      const step = event.shiftKey ? 20 : 4;
      let dx = 0;
      let dy = 0;

      switch (event.key) {
        case 'ArrowLeft':
          dx = -step;
          break;
        case 'ArrowRight':
          dx = step;
          break;
        case 'ArrowUp':
          dy = -step;
          break;
        case 'ArrowDown':
          dy = step;
          break;
        default:
          return;
      }

      event.preventDefault();
      event.stopPropagation();
      const nextBox = resizeCropBox(
        currentBox,
        handleId,
        dx,
        dy,
        pageData.width,
        pageData.height,
        {
          lockAspect,
          targetAspect: getTargetAspect(orientation, baseAspect),
          minSize: MIN_CROP_SIZE
        }
      );
      latestCropBoxRef.current = nextBox;
      setCropBox(nextBox);
    },
    [pageData, lockAspect, orientation, baseAspect]
  );

  const handleSelectLocked = () => {
    setLockAspect(true);
    if (cropBox && pageData) {
      const nextOrientation = detectCropOrientation(cropBox, orientation);
      setOrientation(nextOrientation);
      setCropBox(
        snapBoxToAspect(
          cropBox,
          getTargetAspect(nextOrientation, baseAspect),
          pageData.width,
          pageData.height,
          MIN_CROP_SIZE
        )
      );
    }
  };

  const handleSelectFreeform = () => {
    setLockAspect(false);
  };

  const handleToggleOrientation = () => {
    const nextOrientation = orientation === 'portrait' ? 'landscape' : 'portrait';
    setOrientation(nextOrientation);
    setLockAspect(true);
    if (cropBox && pageData) {
      setCropBox(
        snapBoxToAspect(
          cropBox,
          getTargetAspect(nextOrientation, baseAspect),
          pageData.width,
          pageData.height,
          MIN_CROP_SIZE
        )
      );
    }
  };

  const handleApplyClick = () => {
    if (!cropBox || !pageData) return;
    const finalBox = roundAndClampCropBox(
      cropBox,
      pageData.width,
      pageData.height,
      MIN_CROP_SIZE
    );
    onApply({
      boundingBox: finalBox,
      pageSrc: pageData.src,
      pageIndex,
      pageNum: pageIndex + 1,
      pageTotal,
      pageWidth: pageData.width,
      pageHeight: pageData.height
    });
  };

  const boxStyle =
    cropBox && pageData
      ? {
          left: `${(cropBox[0] / pageData.width) * 100}%`,
          top: `${(cropBox[1] / pageData.height) * 100}%`,
          width: `${(cropBox[2] / pageData.width) * 100}%`,
          height: `${(cropBox[3] / pageData.height) * 100}%`
        }
      : null;

  return (
    <div
      className="crop-modal-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          onCancel();
        }
      }}
    >
      <div
        ref={dialogRef}
        className="crop-modal-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="modal-crop-title"
        tabIndex={-1}
      >
        {/* Header Strip */}
        <div className="crop-modal-header">
          <h2 id="modal-crop-title" className="crop-modal-title">
            {cropLabels.title}
          </h2>
          <div className="crop-modal-header-right">
            {pageTotal > 1 && (
              <div
                className="crop-page-nav"
                role="group"
                aria-label="Page navigation"
              >
                <button
                  type="button"
                  className="crop-icon-btn"
                  onClick={() => setPageIndex((p) => Math.max(0, p - 1))}
                  disabled={pageIndex <= 0 || isLoadingPage}
                  aria-label="Previous Page"
                  title="Previous Page"
                >
                  <ChevronLeft size={14} aria-hidden="true" />
                </button>
                <span className="crop-page-counter">
                  Page {pageIndex + 1} of {pageTotal}
                </span>
                <button
                  type="button"
                  className="crop-icon-btn"
                  onClick={() =>
                    setPageIndex((p) => Math.min(pageTotal - 1, p + 1))
                  }
                  disabled={pageIndex >= pageTotal - 1 || isLoadingPage}
                  aria-label="Next Page"
                  title="Next Page"
                >
                  <ChevronRight size={14} aria-hidden="true" />
                </button>
              </div>
            )}
            {pageTotal <= 1 && (
              <span className="crop-page-counter">Page 1 of 1</span>
            )}
            <button
              type="button"
              className="crop-icon-btn"
              onClick={onCancel}
              aria-label="Close crop dialog"
              title="Close (Esc)"
            >
              <X size={14} aria-hidden="true" />
            </button>
          </div>
        </div>

        {/* Body Mat & Source Page */}
        <div className="crop-modal-mat">
          {isLoadingPage && (
            <div className="crop-modal-status" role="status">
              Loading page {pageIndex + 1}...
            </div>
          )}
          {!isLoadingPage && pageError && (
            <div className="crop-modal-status" role="alert">
              {pageError}
            </div>
          )}
          {!isLoadingPage && pageData && (
            <div
              ref={stageRef}
              className="crop-stage-frame"
              style={{
                aspectRatio: `${pageData.width} / ${pageData.height}`
              }}
            >
              <img
                src={pageData.src}
                alt={`Source document page ${pageIndex + 1} of ${pageTotal}`}
                className="crop-stage-img"
                draggable={false}
              />

              {boxStyle && (
                <div
                  ref={cropBoxRef}
                  className="crop-selection-box"
                  style={boxStyle}
                  tabIndex={0}
                  role="application"
                  aria-label="Crop selection box. Drag to move or use arrow keys to nudge. Hold Shift for larger steps."
                  onPointerDown={(e) => handlePointerDown(e, 'move')}
                  onPointerMove={handlePointerMove}
                  onPointerUp={handlePointerUp}
                  onPointerCancel={handlePointerUp}
                  onKeyDown={handleCropBoxKeyDown}
                >
                  {/* Subtle inner corner guide marks */}
                  <span className="crop-corner-mark crop-corner-nw" aria-hidden="true" />
                  <span className="crop-corner-mark crop-corner-ne" aria-hidden="true" />
                  <span className="crop-corner-mark crop-corner-sw" aria-hidden="true" />
                  <span className="crop-corner-mark crop-corner-se" aria-hidden="true" />

                  {/* Eight corner & edge resize handles */}
                  {HANDLES.map((h) => (
                    <div
                      key={h.id}
                      className={`crop-handle crop-handle-${h.id}`}
                      style={{ cursor: h.cursor }}
                      role="slider"
                      tabIndex={0}
                      aria-label={h.label}
                      aria-valuemin={MIN_CROP_SIZE}
                      aria-valuemax={Math.max(pageData.width, pageData.height)}
                      aria-valuenow={Math.round(
                        h.id === 'n' || h.id === 's' ? cropBox[3] : cropBox[2]
                      )}
                      onPointerDown={(e) => handlePointerDown(e, 'resize', h.id)}
                      onPointerMove={handlePointerMove}
                      onPointerUp={handlePointerUp}
                      onPointerCancel={handlePointerUp}
                      onKeyDown={(e) => handleResizeHandleKeyDown(e, h.id)}
                    />
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Footer Controls */}
        <footer className="crop-modal-footer">
          <div className="crop-footer-left">
            <div
              className="crop-ratio-group"
              role="group"
              aria-label="Crop aspect ratio mode"
            >
              <button
                type="button"
                className="crop-ratio-btn"
                aria-pressed={lockAspect}
                onClick={handleSelectLocked}
              >
                {cropLabels.lockButton}
              </button>
              <button
                type="button"
                className="crop-ratio-btn"
                aria-pressed={!lockAspect}
                onClick={handleSelectFreeform}
              >
                Freeform
              </button>
            </div>
            {lockAspect && !cropLabels.isSquare && (
              <button
                type="button"
                className="kraft-btn crop-orient-btn"
                onClick={handleToggleOrientation}
                aria-label={`Switch locked aspect ratio orientation. Currently ${
                  orientation === 'portrait'
                    ? cropLabels.portraitAria
                    : cropLabels.landscapeAria
                }`}
                title={cropLabels.swapTitle}
              >
                <ArrowLeftRight size={13} aria-hidden="true" />
                <span>
                  {orientation === 'portrait'
                    ? cropLabels.portraitChip
                    : cropLabels.landscapeChip}
                </span>
              </button>
            )}
          </div>

          <div className="crop-footer-actions">
            <button
              type="button"
              className="kraft-btn"
              onClick={onCancel}
            >
              Cancel
            </button>
            <button
              type="button"
              className="kraft-btn-primary"
              onClick={handleApplyClick}
              disabled={!cropBox || !pageData || isLoadingPage}
            >
              Apply Crop
            </button>
          </div>
        </footer>
      </div>
    </div>
  );
}
