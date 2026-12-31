import { Coffee, X } from 'lucide-react';

export function ExportToast({ toast, coffeeUrl, onDismiss }) {
  if (!toast?.message) return null;

  return (
    <div
      className="export-toast"
      role="status"
      aria-live="polite"
      aria-atomic="true"
    >
      <div className="export-toast-body">
        <p className="export-toast-title">{toast.message}</p>
        <p className="export-toast-copy">
          Saved you a step?{' '}
          <a
            href={coffeeUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="export-toast-link"
          >
            <Coffee size={13} aria-hidden="true" />
            <span>Buy Me a Coffee</span>
          </a>
        </p>
      </div>
      <button
        type="button"
        className="export-toast-dismiss"
        onClick={onDismiss}
        aria-label="Dismiss export notification"
      >
        <X size={14} aria-hidden="true" />
      </button>
    </div>
  );
}

export default ExportToast;
