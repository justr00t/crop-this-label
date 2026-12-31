import { useEffect, useRef } from 'react';
import { Printer, X, ExternalLink, CheckSquare } from 'lucide-react';
import {
  ERROR_CATEGORIES,
  buildGitHubIssueUrl,
  detectBrowserFamily
} from '../utils/errorRecovery';

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

const PRINT_CHECKLIST = [
  {
    id: 'stock',
    label: 'Paper size: 4 × 6 in (100 × 150 mm)',
    detail:
      'Choose 4×6 thermal stock in the system or browser print dialog so the driver does not tile onto Letter/A4.'
  },
  {
    id: 'scale',
    label: 'Scale: 100% (Actual Size)',
    detail:
      'Turn off "Fit to page" and "Shrink to fit". Scaling below 100% shrinks barcodes and can cause carrier scan failures.'
  },
  {
    id: 'margins',
    label: 'Margins: None (0 in / 0 mm)',
    detail:
      'Set Margins to None so the 4×6 label fills the thermal sheet without clipping the edges.'
  },
  {
    id: 'headers',
    label: 'Headers and footers: Off',
    detail:
      'Uncheck "Headers and footers" in More Settings so the page title, URL, and date are not printed across the label.'
  }
];

const PRINTER_PRESETS = [
  {
    brand: 'Rollo',
    models: 'X1038 / X1040 Wireless',
    tip: 'Select "4x6" under Paper Size, set Scale to 100%, and run automatic label identification (hold feed button until 1 beep) if labels drift.'
  },
  {
    brand: 'Dymo',
    models: 'LabelWriter 4XL / 5XL',
    tip: 'Choose paper size "1744907 4 in x 6 in" (Shipping Label), disable Fit to Page, and use 300 DPI / Graphics print quality for crisp barcodes.'
  },
  {
    brand: 'Zebra',
    models: 'ZP450 / GK420d / ZD420',
    tip: 'In Printer Preferences, set Stock to 4.00 × 6.00 in, Unprintable Area to 0, and Dithering to None for sharp thermal lines.'
  },
  {
    brand: 'Munbyn',
    models: 'ITPP941 / RW402B',
    tip: 'Select 4×6 in (100×150 mm), set Margins to None and Scale to 100%, and adjust Density to 8–10 if barcodes appear faint.'
  }
];

export function PrinterGuideDrawer({ onClose }) {
  const dialogRef = useRef(null);
  const closeButtonRef = useRef(null);

  useEffect(() => {
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const frameId = requestAnimationFrame(() => {
      if (closeButtonRef.current) {
        closeButtonRef.current.focus();
      } else if (dialogRef.current) {
        dialogRef.current.focus();
      }
    });

    return () => {
      cancelAnimationFrame(frameId);
      document.body.style.overflow = prevOverflow;
    };
  }, []);

  useEffect(() => {
    const handleKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onClose();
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
  }, [onClose]);

  const issueUrl = buildGitHubIssueUrl({
    category: ERROR_CATEGORIES.DECODE_FAILURE,
    fileType: 'unknown',
    browserFamily: detectBrowserFamily()
  });

  return (
    <div
      className="printer-guide-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <div
        ref={dialogRef}
        className="printer-guide-drawer"
        role="dialog"
        aria-modal="true"
        aria-labelledby="printer-guide-title"
        aria-describedby="printer-guide-intro"
        tabIndex={-1}
      >
        <div className="printer-guide-header">
          <div className="printer-guide-heading-group">
            <Printer size={16} aria-hidden="true" />
            <h2 id="printer-guide-title" className="printer-guide-title">
              4×6 Thermal Print Setup
            </h2>
          </div>
          <button
            ref={closeButtonRef}
            type="button"
            className="crop-icon-btn"
            onClick={onClose}
            aria-label="Close printer setup guide"
          >
            <X size={15} aria-hidden="true" />
          </button>
        </div>

        <div className="printer-guide-body">
          <p id="printer-guide-intro" className="printer-guide-intro">
            Use these browser and driver settings so your cropped 4×6 label
            prints edge-to-edge without shrinking or clipping. Opening this
            guide keeps your current label ready.
          </p>

          <section
            className="printer-guide-section"
            aria-labelledby="printer-checklist-heading"
          >
            <h3 id="printer-checklist-heading" className="printer-guide-section-title">
              Browser Print Dialog Checklist
            </h3>
            <ul className="printer-checklist">
              {PRINT_CHECKLIST.map((item) => (
                <li key={item.id} className="printer-checklist-item">
                  <CheckSquare
                    size={16}
                    className="printer-checklist-icon"
                    aria-hidden="true"
                  />
                  <div>
                    <strong className="printer-checklist-label">
                      {item.label}
                    </strong>
                    <p className="printer-checklist-detail">{item.detail}</p>
                  </div>
                </li>
              ))}
            </ul>
          </section>

          <section
            className="printer-guide-section"
            aria-labelledby="printer-presets-heading"
          >
            <h3 id="printer-presets-heading" className="printer-guide-section-title">
              Common Thermal Printer Settings
            </h3>
            <div className="printer-preset-list">
              {PRINTER_PRESETS.map((preset) => (
                <div key={preset.brand} className="printer-preset-card">
                  <div className="printer-preset-header">
                    <strong>{preset.brand}</strong>
                    <span className="printer-preset-models">
                      {preset.models}
                    </span>
                  </div>
                  <p className="printer-preset-tip">{preset.tip}</p>
                </div>
              ))}
            </div>
          </section>
        </div>

        <div className="printer-guide-footer">
          <a
            href={issueUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="kraft-btn"
          >
            <ExternalLink size={14} aria-hidden="true" />
            <span>Report an Issue</span>
          </a>
          <button
            type="button"
            className="kraft-btn-primary"
            onClick={onClose}
          >
            <span>Done</span>
          </button>
        </div>
      </div>
    </div>
  );
}
