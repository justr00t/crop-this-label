import { Upload } from 'lucide-react';
import { getDropOverlayCopy } from '../utils/dragDrop';

const SUPPORTED_FORMAT_TAGS = ['PDF MULTI-PAGE', 'PNG', 'JPG', 'WEBP'];

export function GlobalDropOverlay({ isOpen, status }) {
  if (!isOpen) return null;

  const { heading, description, footer } = getDropOverlayCopy(status);

  return (
    <div
      className="global-drop-overlay"
      role="dialog"
      aria-modal="true"
      aria-labelledby="drop-overlay-heading"
      data-status={status}
    >
      <div className="global-drop-frame" aria-hidden="true" />
      <div className="global-drop-card">
        <div className="global-drop-badge" aria-hidden="true">
          <Upload size={24} strokeWidth={2.2} />
        </div>
        <h2 id="drop-overlay-heading" className="global-drop-heading">
          {heading}
        </h2>
        <p className="global-drop-subcopy">{description}</p>
        <ul className="global-drop-tags" aria-label="Supported formats">
          {SUPPORTED_FORMAT_TAGS.map((tag) => (
            <li key={tag}>{tag}</li>
          ))}
        </ul>
        <p className="global-drop-footer">{footer}</p>
      </div>
    </div>
  );
}

export default GlobalDropOverlay;
