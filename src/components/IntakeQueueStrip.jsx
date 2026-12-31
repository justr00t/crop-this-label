import { Trash2, X } from 'lucide-react';
import { MAX_QUEUE_FILES, QUEUE_STATUS } from '../utils/intakeQueue';

function getStatusLabel(item) {
  switch (item.status) {
    case QUEUE_STATUS.SCANNING:
      return 'Scanning…';
    case QUEUE_STATUS.READY: {
      const count = item.detections?.length || 0;
      return count === 1 ? '1 label' : `${count} labels`;
    }
    case QUEUE_STATUS.ERROR:
      return item.error?.title || 'Error';
    default:
      return 'Queued';
  }
}

export function IntakeQueueStrip({
  queue,
  activeQueueId,
  totalReadyLabels,
  onSelectItem,
  onRemoveItem,
  onClearQueue
}) {
  if (!Array.isArray(queue) || queue.length === 0) {
    return null;
  }

  return (
    <div className="intake-queue-strip" aria-label="File intake queue">
      <div className="intake-queue-header">
        <div className="intake-queue-title-group">
          <span className="strip-heading">
            Queue ({queue.length}/{MAX_QUEUE_FILES})
          </span>
          {totalReadyLabels > 0 && (
            <span className="intake-queue-count-meta">
              {totalReadyLabels}{' '}
              {totalReadyLabels === 1 ? 'label ready' : 'labels ready'}
            </span>
          )}
        </div>
        <button
          type="button"
          className="kraft-btn intake-queue-clear-btn"
          onClick={onClearQueue}
        >
          <Trash2 size={12} aria-hidden="true" />
          <span>Clear Queue</span>
        </button>
      </div>

      <ul className="intake-queue-list">
        {queue.map((item) => {
          const isActive = item.id === activeQueueId;
          const statusLabel = getStatusLabel(item);
          return (
            <li
              key={item.id}
              className="intake-queue-item"
              data-status={item.status}
              data-active={isActive ? 'true' : undefined}
            >
              <button
                type="button"
                className="intake-queue-select-btn"
                aria-current={isActive ? 'true' : undefined}
                onClick={() => onSelectItem(item.id)}
                title={
                  item.status === QUEUE_STATUS.ERROR && item.error?.detail
                    ? `${item.name} — ${item.error.detail}`
                    : item.name
                }
              >
                <span className="intake-queue-filename">{item.name}</span>
                <span
                  className="intake-queue-badge"
                  data-status={item.status}
                >
                  {statusLabel}
                </span>
              </button>
              <button
                type="button"
                className="intake-queue-remove-btn"
                aria-label={`Remove ${item.name} from queue`}
                onClick={() => onRemoveItem(item.id)}
              >
                <X size={13} aria-hidden="true" />
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export default IntakeQueueStrip;
