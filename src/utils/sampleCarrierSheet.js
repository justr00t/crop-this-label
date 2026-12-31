export const SAMPLE_SHEET_WIDTH = 1700;
export const SAMPLE_SHEET_HEIGHT = 2200;
export const SAMPLE_SHEET_FILENAME = 'sample-carrier-sheet.png';

export const SAMPLE_SHEET_COPY = Object.freeze({
  serviceCode: 'P',
  indiciaLines: Object.freeze([
    'SAMPLE POSTAGE',
    'PAID · TEST ONLY',
    'NOT FOR MAILING'
  ]),
  routingTitle: 'SAMPLE PRIORITY PARCEL',
  routingSubtitle: 'SYNTHETIC TEST LABEL · NOT VALID FOR POSTAGE',
  senderLines: Object.freeze([
    'FROM:',
    'SAMPLE SENDER STUDIO',
    '100 EXAMPLE WAY, SUITE 200',
    'SAMPLEVILLE, XX 00000'
  ]),
  recipientHeader: 'SHIP TO:',
  recipientLines: Object.freeze([
    'JORDAN SAMPLE',
    '404 DEMO AVENUE, APT 4B',
    'TESTBURG, XX 00001'
  ]),
  routeTag: 'C000',
  barcodeHeader: 'SAMPLE TRACKING # (FICTIONAL)',
  trackingNumber: '0000 0000 0000 0000 0000 00',
  labelFooter: 'SYNTHETIC SAMPLE · GENERATED LOCALLY IN BROWSER',
  cutLineText: 'CUT OR FOLD ALONG THIS LINE · SAMPLE CARRIER SHEET',
  receiptLines: Object.freeze([
    'SAMPLE PACKING RECEIPT (SYNTHETIC DEMO)',
    'Reference: SAMPLE-0000 · Sheet: 8.5" x 11" · Target: 4" x 6" Thermal Label',
    'Generated 100% client-side in your browser with fictional data only.'
  ])
});

// Deterministic Code-128-style bar/space module widths (alternating bar, space)
const BARCODE_PATTERN = [
  2, 1, 2, 2, 2, 2, 1, 2, 1, 1, 3, 2, 2, 1, 1, 3, 1, 2, 2, 2, 1, 1, 2, 3,
  1, 1, 2, 2, 3, 1, 1, 2, 2, 1, 2, 2, 1, 3, 1, 1, 2, 2, 1, 2, 3, 1, 1, 2,
  2, 1, 1, 2, 3, 2, 1, 1, 2, 2, 1, 3, 2, 1, 1, 2, 2, 2, 1, 2, 1, 2, 3, 1,
  2, 1, 2, 2, 1, 1, 3, 2, 1, 2, 2, 1, 1, 3, 2, 1, 2, 2, 1, 1, 2, 3, 1, 2,
  2, 1, 3, 1, 1, 2, 2, 2, 1, 1, 2, 2, 2, 1, 3, 1, 1, 2, 1, 2, 2, 3, 1, 1,
  2, 1, 2, 2, 2, 1, 1, 2, 3, 1, 2, 1, 1, 2, 2, 2, 1, 3, 1, 1, 2, 2, 2, 1,
  1, 2, 2, 1, 3, 1, 2, 1, 1, 2, 3, 1, 1, 2, 2, 2, 1, 2, 1, 1, 3, 2, 2, 1,
  2, 3, 3, 1, 1, 1, 2
];

function drawBarcode(ctx, x, y, width, height) {
  const totalModules = BARCODE_PATTERN.reduce((sum, units) => sum + units, 0);
  const moduleWidth = width / totalModules;

  ctx.fillStyle = '#000000';
  let cursorX = x;
  for (let i = 0; i < BARCODE_PATTERN.length; i++) {
    const segWidth = BARCODE_PATTERN[i] * moduleWidth;
    if (i % 2 === 0) {
      ctx.fillRect(cursorX, y, Math.max(1, Math.ceil(segWidth)), height);
    }
    cursorX += segWidth;
  }
}

/**
 * Draws a synthetic 8.5" x 11" carrier sheet (1700 x 2200 px) containing a
 * high-contrast fictional 4" x 6" shipping label onto a 2D canvas context.
 */
export function drawSampleCarrierSheet(
  ctx,
  width = SAMPLE_SHEET_WIDTH,
  height = SAMPLE_SHEET_HEIGHT
) {
  // 1. Full 8.5" x 11" white sheet background
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, width, height);

  // 2. 4" x 6" portrait shipping label region (exact 2:3 ratio: 800 x 1200 px)
  const labelW = Math.round(width * (800 / SAMPLE_SHEET_WIDTH));
  const labelH = Math.round(height * (1200 / SAMPLE_SHEET_HEIGHT));
  const labelX = Math.round((width - labelW) / 2);
  const labelY = Math.round(height * (140 / SAMPLE_SHEET_HEIGHT));

  ctx.fillStyle = '#ffffff';
  ctx.fillRect(labelX, labelY, labelW, labelH);

  // Outer label border box
  ctx.strokeStyle = '#000000';
  ctx.lineWidth = 6;
  ctx.strokeRect(labelX, labelY, labelW, labelH);

  // Top service header band (height: 200px)
  const topBandH = 200;
  const serviceBoxW = 200;

  ctx.beginPath();
  ctx.moveTo(labelX + serviceBoxW, labelY);
  ctx.lineTo(labelX + serviceBoxW, labelY + topBandH);
  ctx.stroke();

  // Bold service class indicator ("P")
  ctx.fillStyle = '#000000';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = 'bold 148px Arial, Helvetica, sans-serif';
  ctx.fillText(
    SAMPLE_SHEET_COPY.serviceCode,
    labelX + serviceBoxW / 2,
    labelY + topBandH / 2 + 6
  );

  // Postage indicia box in top-right corner
  const indiciaW = 250;
  const indiciaH = 128;
  const indiciaX = labelX + labelW - indiciaW - 28;
  const indiciaY = labelY + 26;
  ctx.lineWidth = 4;
  ctx.strokeRect(indiciaX, indiciaY, indiciaW, indiciaH);

  ctx.font = 'bold 20px Arial, Helvetica, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  SAMPLE_SHEET_COPY.indiciaLines.forEach((line, idx) => {
    ctx.fillText(line, indiciaX + indiciaW / 2, indiciaY + 20 + idx * 32);
  });

  // Left-side weight & zone metadata in top band
  ctx.textAlign = 'left';
  ctx.font = 'bold 22px Arial, Helvetica, sans-serif';
  ctx.fillText('WT: 1 LB 4 OZ', labelX + serviceBoxW + 24, labelY + 42);
  ctx.font = '20px Arial, Helvetica, sans-serif';
  ctx.fillText('ZONE 0 · SAMPLE', labelX + serviceBoxW + 24, labelY + 80);
  ctx.fillText('00/00/0000', labelX + serviceBoxW + 24, labelY + 114);

  // Thick divider below top band
  ctx.fillStyle = '#000000';
  ctx.fillRect(labelX, labelY + topBandH, labelW, 10);

  // Routing header bar
  const routingY = labelY + topBandH + 10;
  const routingH = 114;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  ctx.font = 'bold 42px Arial, Helvetica, sans-serif';
  ctx.fillText(
    SAMPLE_SHEET_COPY.routingTitle,
    labelX + labelW / 2,
    routingY + 18
  );
  ctx.font = 'bold 20px Arial, Helvetica, sans-serif';
  ctx.fillText(
    SAMPLE_SHEET_COPY.routingSubtitle,
    labelX + labelW / 2,
    routingY + 72
  );

  // Divider below routing bar
  const afterRoutingY = routingY + routingH;
  ctx.fillRect(labelX, afterRoutingY, labelW, 6);

  // Fictional sender block (FROM)
  const senderY = afterRoutingY + 28;
  ctx.textAlign = 'left';
  ctx.font = 'bold 20px Arial, Helvetica, sans-serif';
  ctx.fillText(SAMPLE_SHEET_COPY.senderLines[0], labelX + 34, senderY);
  ctx.font = 'bold 22px Arial, Helvetica, sans-serif';
  ctx.fillText(SAMPLE_SHEET_COPY.senderLines[1], labelX + 34, senderY + 30);
  ctx.font = '22px Arial, Helvetica, sans-serif';
  ctx.fillText(SAMPLE_SHEET_COPY.senderLines[2], labelX + 34, senderY + 60);
  ctx.fillText(SAMPLE_SHEET_COPY.senderLines[3], labelX + 34, senderY + 90);

  // Small routing code box on right side
  const routeBoxW = 128;
  const routeBoxH = 62;
  const routeBoxX = labelX + labelW - routeBoxW - 34;
  const routeBoxY = senderY + 10;
  ctx.lineWidth = 4;
  ctx.strokeRect(routeBoxX, routeBoxY, routeBoxW, routeBoxH);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = 'bold 34px Arial, Helvetica, sans-serif';
  ctx.fillText(
    SAMPLE_SHEET_COPY.routeTag,
    routeBoxX + routeBoxW / 2,
    routeBoxY + routeBoxH / 2 + 2
  );

  // Fictional recipient block (SHIP TO)
  const recipientY = senderY + 178;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.font = 'bold 24px Arial, Helvetica, sans-serif';
  ctx.fillText(SAMPLE_SHEET_COPY.recipientHeader, labelX + 34, recipientY);

  ctx.font = 'bold 36px Arial, Helvetica, sans-serif';
  ctx.fillText(
    SAMPLE_SHEET_COPY.recipientLines[0],
    labelX + 86,
    recipientY + 42
  );
  ctx.font = '30px Arial, Helvetica, sans-serif';
  ctx.fillText(
    SAMPLE_SHEET_COPY.recipientLines[1],
    labelX + 86,
    recipientY + 92
  );
  ctx.font = 'bold 32px Arial, Helvetica, sans-serif';
  ctx.fillText(
    SAMPLE_SHEET_COPY.recipientLines[2],
    labelX + 86,
    recipientY + 136
  );

  // Thick divider above barcode section
  const barcodeTopY = labelY + 800;
  ctx.fillStyle = '#000000';
  ctx.fillRect(labelX, barcodeTopY, labelW, 12);

  // Barcode header
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  ctx.font = 'bold 26px Arial, Helvetica, sans-serif';
  ctx.fillText(
    SAMPLE_SHEET_COPY.barcodeHeader,
    labelX + labelW / 2,
    barcodeTopY + 26
  );

  // High-contrast vertical barcode bars with generous quiet zones
  const barcodeMarginX = 68;
  drawBarcode(
    ctx,
    labelX + barcodeMarginX,
    barcodeTopY + 72,
    labelW - barcodeMarginX * 2,
    186
  );

  // Fictional tracking number below barcode
  ctx.fillStyle = '#000000';
  ctx.font = 'bold 30px monospace';
  ctx.fillText(
    SAMPLE_SHEET_COPY.trackingNumber,
    labelX + labelW / 2,
    barcodeTopY + 276
  );

  // Thick bottom divider above footer strip
  const footerLineY = labelY + labelH - 64;
  ctx.fillRect(labelX, footerLineY, labelW, 8);

  ctx.font = 'bold 18px Arial, Helvetica, sans-serif';
  ctx.fillText(
    SAMPLE_SHEET_COPY.labelFooter,
    labelX + labelW / 2,
    footerLineY + 22
  );

  // 3. Faint cut line and fictional receipt stub below the 4x6 label
  const cutLineY = labelY + labelH + 140;
  ctx.save();
  ctx.strokeStyle = '#9a9a9a';
  ctx.lineWidth = 3;
  ctx.setLineDash([16, 12]);
  ctx.beginPath();
  ctx.moveTo(110, cutLineY);
  ctx.lineTo(width - 110, cutLineY);
  ctx.stroke();
  ctx.restore();

  ctx.fillStyle = '#707070';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  ctx.font = 'bold 22px Arial, Helvetica, sans-serif';
  ctx.fillText(SAMPLE_SHEET_COPY.cutLineText, width / 2, cutLineY + 22);

  // Receipt notes in lower sheet area
  const receiptY = cutLineY + 110;
  ctx.textAlign = 'left';
  ctx.fillStyle = '#555555';
  ctx.font = 'bold 26px Arial, Helvetica, sans-serif';
  ctx.fillText(SAMPLE_SHEET_COPY.receiptLines[0], 160, receiptY);
  ctx.font = '22px Arial, Helvetica, sans-serif';
  ctx.fillText(SAMPLE_SHEET_COPY.receiptLines[1], 160, receiptY + 46);
  ctx.fillText(SAMPLE_SHEET_COPY.receiptLines[2], 160, receiptY + 86);
}

/**
 * Generates a synthetic 8.5" x 11" carrier sheet PNG File entirely in the browser
 * via an offscreen canvas and releases canvas dimensions after encoding.
 */
export async function generateSampleCarrierSheetFile({
  createCanvas = () => document.createElement('canvas')
} = {}) {
  const canvas = createCanvas();
  try {
    canvas.width = SAMPLE_SHEET_WIDTH;
    canvas.height = SAMPLE_SHEET_HEIGHT;

    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Could not acquire 2D canvas context for sample sheet.');
    }

    drawSampleCarrierSheet(ctx, SAMPLE_SHEET_WIDTH, SAMPLE_SHEET_HEIGHT);

    const blob = await new Promise((resolve, reject) => {
      canvas.toBlob((result) => {
        if (!result) {
          reject(new Error('Could not encode sample carrier sheet PNG.'));
          return;
        }
        resolve(result);
      }, 'image/png');
    });

    return new File([blob], SAMPLE_SHEET_FILENAME, {
      type: 'image/png',
      lastModified: Date.now()
    });
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}
