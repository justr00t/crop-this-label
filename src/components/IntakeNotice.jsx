import { X } from 'lucide-react';

export function IntakeNotice({ notice, onDismiss }) {
  if (!notice?.message) return null;

  return (
    <div
      className="intake-notice"
      role="status"
      data-kind={notice.kind || 'info'}
    >
      <p className="intake-notice-message">{notice.message}</p>
      <button
        type="button"
        className="intake-notice-dismiss"
        onClick={onDismiss}
        aria-label="Dismiss notice"
      >
        <X size={14} aria-hidden="true" />
      </button>
    </div>
  );
}

export default IntakeNotice;
