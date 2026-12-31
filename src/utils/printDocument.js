function escapeHtmlAttr(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function escapeHtmlText(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function sanitizeStyleValue(value, fallback) {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (!raw) return fallback;
  const cleaned = raw.replace(/[<>{};]/g, '').trim();
  return cleaned || fallback;
}

export function buildPrintDocumentHtml({
  lang = 'en',
  title = 'Crop This Label · 4×6 Thermal Print Stage',
  bg = 'white',
  ink = 'black',
  shadow = 'none'
} = {}) {
  const normalizedLang =
    typeof lang === 'string' && lang.trim() ? lang.trim() : 'en';
  const safeLang = escapeHtmlAttr(normalizedLang);
  const safeTitle = escapeHtmlText(title);
  const safeBg = sanitizeStyleValue(bg, 'white');
  const safeInk = sanitizeStyleValue(ink, 'black');
  const safeShadow = sanitizeStyleValue(shadow, 'none');

  const css =
    `@media print{@page{size:4in 6in;margin:0}body{margin:0;padding:0;background:transparent}.print-page{width:4in;height:6in;margin:0;padding:0;page-break-after:always;break-after:page;display:flex;align-items:center;justify-content:center}.print-page:last-child{page-break-after:auto;break-after:auto}img{width:100%;height:100%;object-fit:contain;display:block;border:0;box-shadow:none}}` +
    `@media screen{body{margin:0;padding:24px;background:${safeBg};color:${safeInk};display:flex;flex-direction:column;justify-content:center;align-items:center;gap:24px;min-height:100vh;box-sizing:border-box}.print-page{display:flex;justify-content:center;align-items:center}img{max-height:88vh;width:auto;border:2px solid ${safeInk};box-shadow:${safeShadow};display:block}}`;

  return `<!doctype html><html lang="${safeLang}"><head><meta charset="utf-8"><title>${safeTitle}</title><style>${css}</style></head><body></body></html>`;
}
