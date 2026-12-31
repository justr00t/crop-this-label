import { useId } from 'react';
import { Loader2, Upload } from 'lucide-react';

export function FileDropzone({
  status = 'ready',
  isDragging = false,
  triggerRef,
  onBrowse,
  onDragOver,
  onDragLeave,
  onDrop
}) {
  const descriptionId = useId();
  const isLoading = status === 'loading';
  const isDisabled = isLoading || status === 'processing';

  const handleContainerClick = (e) => {
    if (isDisabled) return;
    if (e.target instanceof Element && e.target.closest('button, a, input')) {
      return;
    }
    onBrowse?.();
  };

  const handleContainerDragOver = (e) => {
    if (isDisabled) {
      e.preventDefault();
      return;
    }
    onDragOver?.(e);
  };

  const handleContainerDrop = (e) => {
    if (isDisabled) {
      e.preventDefault();
      return;
    }
    onDrop?.(e);
  };

  return (
    <div
      className="dropzone-well"
      aria-busy={isLoading}
      data-dragging={isDragging}
      data-disabled={isDisabled || undefined}
      onClick={handleContainerClick}
      onDragOver={handleContainerDragOver}
      onDragLeave={onDragLeave}
      onDrop={handleContainerDrop}
    >
      <div style={{ marginBottom: 'var(--space-3)' }}>
        {isLoading ? (
          <Loader2 size={28} className="icon-spin" aria-hidden="true" />
        ) : (
          <Upload size={28} aria-hidden="true" />
        )}
      </div>
      <h3 className="dropzone-headline">
        {isLoading
          ? 'Preparing label detector...'
          : 'Drop a shipping label PDF or screenshot'}
      </h3>
      <p id={descriptionId} className="dropzone-subcopy">
        {isLoading
          ? 'Loading the on-device label detection model · Upload will unlock automatically'
          : 'Or click to browse · Press Ctrl+V to paste from clipboard · Multi-page PDF, PNG, JPG, WEBP'}
      </p>
      <button
        ref={triggerRef}
        type="button"
        className="kraft-btn dropzone-trigger"
        disabled={isDisabled}
        aria-describedby={descriptionId}
        onClick={() => {
          if (!isDisabled) {
            onBrowse?.();
          }
        }}
      >
        <Upload size={14} aria-hidden="true" />
        <span>{isLoading ? 'Loading label detector...' : 'Choose Label File'}</span>
      </button>
      <ul className="format-tags" aria-label="Supported formats">
        <li>[PDF MULTI-PAGE]</li>
        <li>[PNG]</li>
        <li>[JPG]</li>
        <li>[WEBP]</li>
        <li>[CTRL+V PASTE]</li>
      </ul>
    </div>
  );
}

export default FileDropzone;
