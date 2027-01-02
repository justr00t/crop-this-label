import { DEFAULT_NUM_ANCHORS as NUM_ANCHORS } from '../../src/utils/detectionPostProcess.js';
import { TARGET_SIZE } from '../../src/workers/detectionPreprocess.js';

/**
 * Builds a deterministic raw YOLO [5 x 8400] Float32Array output tensor from
 * source-space candidate definitions `{ anchorIndex, box: [x, y, w, h], confidence }`.
 */
export function buildSyntheticYoloOutput(fixture) {
  const output = new Float32Array(5 * NUM_ANCHORS);
  const xRatio = fixture.sheetWidth / TARGET_SIZE;
  const yRatio = fixture.sheetHeight / TARGET_SIZE;

  for (const det of fixture.syntheticDetections) {
    const [x, y, w, h] = det.box;
    const idx = det.anchorIndex;
    const xc = (x + w / 2) / xRatio;
    const yc = (y + h / 2) / yRatio;
    const scaledW = w / xRatio;
    const scaledH = h / yRatio;

    output[0 * NUM_ANCHORS + idx] = xc;
    output[1 * NUM_ANCHORS + idx] = yc;
    output[2 * NUM_ANCHORS + idx] = scaledW;
    output[3 * NUM_ANCHORS + idx] = scaledH;
    output[4 * NUM_ANCHORS + idx] = det.confidence;
  }

  return output;
}

const RAW_CARRIER_FIXTURES = [
  {
    id: 'usps',
    carrier: 'USPS Priority Parcel',
    sheetWidth: 1700,
    sheetHeight: 2200,
    orientation: 'portrait',
    expectedAutoRotationDeg: 0,
    copy: Object.freeze({
      serviceTitle: 'SAMPLE USPS PRIORITY PARCEL',
      notice: 'SYNTHETIC TEST LABEL · NOT VALID FOR POSTAGE',
      sender: 'SAMPLE SENDER STUDIO · 100 EXAMPLE WAY · SAMPLEVILLE, XX 00000',
      recipient: 'JORDAN SAMPLE · 404 DEMO AVENUE · TESTBURG, XX 00001',
      trackingNumber: '0000 0000 0000 0000 0000 00',
      orderRef: 'SAMPLE-USPS-0001'
    }),
    groundTruthBox: Object.freeze([450, 140, 800, 1200]),
    barcodeQuietZones: Object.freeze([
      Object.freeze({
        id: 'usps-impb-code128',
        type: 'code128',
        rect: Object.freeze([474, 960, 752, 230])
      })
    ]),
    targetPresetIds: Object.freeze(['4x6', 'letter-2up']),
    syntheticDetections: Object.freeze([
      Object.freeze({ anchorIndex: 101, box: Object.freeze([454, 144, 792, 1192]), confidence: 0.94 }),
      Object.freeze({ anchorIndex: 102, box: Object.freeze([462, 152, 784, 1184]), confidence: 0.77 }),
      Object.freeze({ anchorIndex: 103, box: Object.freeze([100, 1600, 1500, 420]), confidence: 0.12 })
    ])
  },
  {
    id: 'ups',
    carrier: 'UPS Ground Half-Sheet',
    sheetWidth: 1700,
    sheetHeight: 2200,
    orientation: 'landscape',
    expectedAutoRotationDeg: 90,
    copy: Object.freeze({
      serviceTitle: 'SAMPLE UPS GROUND PARCEL',
      notice: 'SYNTHETIC TEST LABEL · NOT VALID FOR POSTAGE',
      sender: 'DEMO FULFILLMENT LAB · 102 EXAMPLE WAY · SAMPLEVILLE, XX 00000',
      recipient: 'ALEX PLACEHOLDER · 502 MOCK STREET · TESTBURG, XX 00002',
      trackingNumber: '0000-0000-0000-0000',
      orderRef: 'SAMPLE-UPS-0002'
    }),
    groundTruthBox: Object.freeze([250, 160, 1200, 800]),
    barcodeQuietZones: Object.freeze([
      Object.freeze({
        id: 'ups-maxicode',
        type: 'maxicode',
        rect: Object.freeze([286, 460, 210, 210])
      }),
      Object.freeze({
        id: 'ups-routing-code128',
        type: 'code128',
        rect: Object.freeze([530, 500, 884, 190])
      }),
      Object.freeze({
        id: 'ups-tracking-code128',
        type: 'code128',
        rect: Object.freeze([286, 730, 1128, 196])
      })
    ]),
    targetPresetIds: Object.freeze(['4x6', 'letter-2up']),
    syntheticDetections: Object.freeze([
      Object.freeze({ anchorIndex: 211, box: Object.freeze([256, 164, 1188, 792]), confidence: 0.92 }),
      Object.freeze({ anchorIndex: 212, box: Object.freeze([264, 172, 1176, 780]), confidence: 0.71 }),
      Object.freeze({ anchorIndex: 213, box: Object.freeze([250, 1240, 1200, 740]), confidence: 0.31 })
    ])
  },
  {
    id: 'fedex-doctab',
    carrier: 'FedEx DocTab 4x6.75',
    sheetWidth: 2550,
    sheetHeight: 3300,
    orientation: 'portrait',
    expectedAutoRotationDeg: 0,
    copy: Object.freeze({
      serviceTitle: 'SAMPLE FEDEX DOCTAB PARCEL',
      notice: 'SYNTHETIC TEST LABEL · NOT VALID FOR POSTAGE',
      sender: 'FICTIONAL DISPATCH HUB · 103 EXAMPLE WAY · SAMPLEVILLE, XX 00000',
      recipient: 'TAYLOR EXAMPLE · 603 DEMO ROAD · MOCKTON, XX 00003',
      trackingNumber: '0000 0000 0000',
      orderRef: 'SAMPLE-FDX-0003'
    }),
    groundTruthBox: Object.freeze([675, 225, 1200, 2025]),
    barcodeQuietZones: Object.freeze([
      Object.freeze({
        id: 'fedex-pdf417',
        type: 'pdf417',
        rect: Object.freeze([720, 1120, 1110, 240])
      }),
      Object.freeze({
        id: 'fedex-express-code128',
        type: 'code128',
        rect: Object.freeze([720, 1460, 1110, 320])
      }),
      Object.freeze({
        id: 'fedex-doctab-code128',
        type: 'code128',
        rect: Object.freeze([740, 1960, 1070, 210])
      })
    ]),
    targetPresetIds: Object.freeze(['4x6.75', '4x6']),
    syntheticDetections: Object.freeze([
      Object.freeze({ anchorIndex: 321, box: Object.freeze([680, 232, 1190, 2011]), confidence: 0.95 }),
      Object.freeze({ anchorIndex: 322, box: Object.freeze([690, 245, 1176, 1995]), confidence: 0.81 }),
      Object.freeze({ anchorIndex: 323, box: Object.freeze([670, 220, 1210, 2030]), confidence: 0.64 })
    ])
  },
  {
    id: 'pirate-ship',
    carrier: 'Pirate Ship Sheet',
    sheetWidth: 1700,
    sheetHeight: 2200,
    orientation: 'portrait',
    expectedAutoRotationDeg: 0,
    copy: Object.freeze({
      serviceTitle: 'SAMPLE PIRATE SHIP PARCEL',
      notice: 'SYNTHETIC TEST LABEL · NOT VALID FOR POSTAGE',
      sender: 'SAMPLE STUDIO COVE · 104 EXAMPLE WAY · SAMPLEVILLE, XX 00000',
      recipient: 'MORGAN TESTER · 704 PLACEHOLDER LN · DEMOPORT, XX 00004',
      trackingNumber: '0000 0000 0000 0000 0000 00',
      orderRef: 'SAMPLE-PSH-0004'
    }),
    groundTruthBox: Object.freeze([120, 120, 800, 1200]),
    barcodeQuietZones: Object.freeze([
      Object.freeze({
        id: 'pirateship-impb-code128',
        type: 'code128',
        rect: Object.freeze([148, 930, 744, 240])
      })
    ]),
    targetPresetIds: Object.freeze(['4x6', 'letter-2up']),
    syntheticDetections: Object.freeze([
      Object.freeze({ anchorIndex: 431, box: Object.freeze([124, 125, 792, 1190]), confidence: 0.93 }),
      Object.freeze({ anchorIndex: 432, box: Object.freeze([130, 132, 780, 1180]), confidence: 0.74 }),
      Object.freeze({ anchorIndex: 433, box: Object.freeze([960, 120, 620, 1200]), confidence: 0.14 })
    ])
  },
  {
    id: 'ebay',
    carrier: 'eBay Labels Landscape Sheet',
    sheetWidth: 2550,
    sheetHeight: 3300,
    orientation: 'landscape',
    expectedAutoRotationDeg: 90,
    copy: Object.freeze({
      serviceTitle: 'SAMPLE EBAY SHIPPING LABEL',
      notice: 'SYNTHETIC TEST LABEL · NOT VALID FOR POSTAGE',
      sender: 'MOCK MARKET SELLER · 105 EXAMPLE WAY · SAMPLEVILLE, XX 00000',
      recipient: 'CASEY DEMO · 805 TEST BOULEVARD · MOCKTON, XX 00005',
      trackingNumber: '0000 0000 0000 0000 0000 00',
      orderRef: 'SAMPLE-EBAY-0005'
    }),
    groundTruthBox: Object.freeze([375, 210, 1800, 1200]),
    barcodeQuietZones: Object.freeze([
      Object.freeze({
        id: 'ebay-routing-code128',
        type: 'code128',
        rect: Object.freeze([435, 1020, 1680, 320])
      })
    ]),
    targetPresetIds: Object.freeze(['4x6', 'letter-2up']),
    syntheticDetections: Object.freeze([
      Object.freeze({ anchorIndex: 541, box: Object.freeze([382, 216, 1786, 1188]), confidence: 0.91 }),
      Object.freeze({ anchorIndex: 542, box: Object.freeze([390, 224, 1770, 1175]), confidence: 0.76 }),
      Object.freeze({ anchorIndex: 543, box: Object.freeze([375, 1720, 1800, 1280]), confidence: 0.28 })
    ])
  },
  {
    id: 'poshmark',
    carrier: 'Poshmark QR + Label',
    sheetWidth: 1700,
    sheetHeight: 2200,
    orientation: 'portrait',
    expectedAutoRotationDeg: 0,
    copy: Object.freeze({
      serviceTitle: 'SAMPLE POSHMARK PRIORITY LABEL',
      notice: 'SYNTHETIC TEST LABEL · NOT VALID FOR POSTAGE',
      sender: 'SAMPLE CLOSET SHOP · 106 EXAMPLE WAY · SAMPLEVILLE, XX 00000',
      recipient: 'RILEY MOCK · 906 SAMPLE COURT · TESTBURG, XX 00006',
      trackingNumber: '0000 0000 0000 0000 0000 00',
      orderRef: 'SAMPLE-POSH-0006'
    }),
    groundTruthBox: Object.freeze([450, 150, 800, 1200]),
    barcodeQuietZones: Object.freeze([
      Object.freeze({
        id: 'poshmark-order-qr',
        type: 'qr',
        rect: Object.freeze([1010, 210, 200, 200])
      }),
      Object.freeze({
        id: 'poshmark-tracking-code128',
        type: 'code128',
        rect: Object.freeze([480, 960, 740, 220])
      })
    ]),
    targetPresetIds: Object.freeze(['4x6', 'letter-4up']),
    syntheticDetections: Object.freeze([
      Object.freeze({ anchorIndex: 651, box: Object.freeze([454, 154, 792, 1192]), confidence: 0.94 }),
      Object.freeze({ anchorIndex: 652, box: Object.freeze([460, 160, 780, 1180]), confidence: 0.79 }),
      Object.freeze({ anchorIndex: 653, box: Object.freeze([450, 1480, 800, 560]), confidence: 0.34 })
    ])
  },
  {
    id: 'mercari',
    carrier: 'Mercari Marketplace Label',
    sheetWidth: 1700,
    sheetHeight: 2200,
    orientation: 'portrait',
    expectedAutoRotationDeg: 0,
    copy: Object.freeze({
      serviceTitle: 'SAMPLE MERCARI PARCEL LABEL',
      notice: 'SYNTHETIC TEST LABEL · NOT VALID FOR POSTAGE',
      sender: 'DEMO RESALE DESK · 107 EXAMPLE WAY · SAMPLEVILLE, XX 00000',
      recipient: 'QUINN SAMPLE · 1070 MOCK AVENUE · DEMOPORT, XX 00007',
      trackingNumber: '0000 0000 0000 0000 0000 00',
      orderRef: 'SAMPLE-MERC-0007'
    }),
    groundTruthBox: Object.freeze([440, 180, 820, 1230]),
    barcodeQuietZones: Object.freeze([
      Object.freeze({
        id: 'mercari-dropoff-qr',
        type: 'qr',
        rect: Object.freeze([475, 220, 180, 180])
      }),
      Object.freeze({
        id: 'mercari-tracking-code128',
        type: 'code128',
        rect: Object.freeze([472, 1020, 756, 230])
      })
    ]),
    targetPresetIds: Object.freeze(['4x6', '4x4']),
    syntheticDetections: Object.freeze([
      Object.freeze({ anchorIndex: 761, box: Object.freeze([444, 185, 812, 1220]), confidence: 0.9 }),
      Object.freeze({ anchorIndex: 762, box: Object.freeze([450, 192, 800, 1210]), confidence: 0.69 })
    ])
  },
  {
    id: 'depop',
    carrier: 'Depop Compact 4x4 Label',
    sheetWidth: 1700,
    sheetHeight: 2200,
    orientation: 'portrait',
    expectedAutoRotationDeg: 0,
    copy: Object.freeze({
      serviceTitle: 'SAMPLE DEPOP PARCEL LABEL',
      notice: 'SYNTHETIC TEST LABEL · NOT VALID FOR POSTAGE',
      sender: 'SAMPLE VINTAGE STUDIO · 108 EXAMPLE WAY · SAMPLEVILLE, XX 00000',
      recipient: 'AVERY PLACEHOLDER · 1180 TEST CIRCLE · MOCKTON, XX 00008',
      trackingNumber: '0000 0000 0000 0000',
      orderRef: 'SAMPLE-DEPOP-0008'
    }),
    groundTruthBox: Object.freeze([450, 260, 800, 800]),
    barcodeQuietZones: Object.freeze([
      Object.freeze({
        id: 'depop-qr',
        type: 'qr',
        rect: Object.freeze([1020, 300, 190, 190])
      }),
      Object.freeze({
        id: 'depop-code128',
        type: 'code128',
        rect: Object.freeze([482, 760, 736, 220])
      })
    ]),
    targetPresetIds: Object.freeze(['4x4', '4x6']),
    syntheticDetections: Object.freeze([
      Object.freeze({ anchorIndex: 871, box: Object.freeze([454, 264, 792, 792]), confidence: 0.89 }),
      Object.freeze({ anchorIndex: 872, box: Object.freeze([460, 270, 780, 780]), confidence: 0.72 })
    ])
  },
  {
    id: 'international-waybill',
    carrier: 'International Multi-Barcode Waybill',
    sheetWidth: 2480,
    sheetHeight: 3508,
    orientation: 'portrait',
    expectedAutoRotationDeg: 0,
    copy: Object.freeze({
      serviceTitle: 'SAMPLE INTERNATIONAL EXPRESS WAYBILL',
      notice: 'SYNTHETIC TEST LABEL · NOT VALID FOR POSTAGE',
      sender: 'SAMPLE EXPORT DEPOT · 109 EXAMPLE WAY · SAMPLEVILLE, XX 00000',
      recipient: 'SKYLER DEMO · 1290 EXAMPLE STRASSE · TESTBURG, XX 00009',
      trackingNumber: '0000 0000 00',
      orderRef: 'SAMPLE-INTL-0009'
    }),
    groundTruthBox: Object.freeze([640, 280, 1181, 1772]),
    barcodeQuietZones: Object.freeze([
      Object.freeze({
        id: 'intl-waybill-code128',
        type: 'code128',
        rect: Object.freeze([680, 1080, 1100, 220])
      }),
      Object.freeze({
        id: 'intl-routing-code128',
        type: 'code128',
        rect: Object.freeze([680, 1380, 1100, 220])
      }),
      Object.freeze({
        id: 'intl-customs-datamatrix',
        type: 'datamatrix',
        rect: Object.freeze([680, 1680, 260, 260])
      })
    ]),
    targetPresetIds: Object.freeze(['a6', '4x6', 'a4-2up']),
    syntheticDetections: Object.freeze([
      Object.freeze({ anchorIndex: 981, box: Object.freeze([646, 288, 1169, 1756]), confidence: 0.96 }),
      Object.freeze({ anchorIndex: 982, box: Object.freeze([652, 296, 1158, 1742]), confidence: 0.83 }),
      Object.freeze({ anchorIndex: 983, box: Object.freeze([640, 2240, 1181, 980]), confidence: 0.41 })
    ])
  },
  {
    id: 'half-sheet-receipt',
    carrier: 'Half-Sheet Label + Receipt',
    sheetWidth: 2550,
    sheetHeight: 3300,
    orientation: 'landscape',
    expectedAutoRotationDeg: 90,
    copy: Object.freeze({
      serviceTitle: 'SAMPLE HALF-SHEET PARCEL & PACKING RECEIPT',
      notice: 'SYNTHETIC TEST LABEL · NOT VALID FOR POSTAGE',
      sender: 'SAMPLE PACKING HOUSE · 110 EXAMPLE WAY · SAMPLEVILLE, XX 00000',
      recipient: 'JAMIE EXAMPLE · 1310 DEMO LANE · DEMOPORT, XX 00001',
      trackingNumber: '0000 0000 0000 0000 0000 00',
      orderRef: 'SAMPLE-HALF-0010'
    }),
    groundTruthBox: Object.freeze([375, 180, 1800, 1200]),
    barcodeQuietZones: Object.freeze([
      Object.freeze({
        id: 'halfsheet-primary-code128',
        type: 'code128',
        rect: Object.freeze([430, 960, 1690, 340])
      })
    ]),
    targetPresetIds: Object.freeze(['4x6', 'letter-2up', 'a4-4up']),
    syntheticDetections: Object.freeze([
      Object.freeze({ anchorIndex: 1091, box: Object.freeze([382, 186, 1786, 1188]), confidence: 0.93 }),
      Object.freeze({ anchorIndex: 1092, box: Object.freeze([392, 195, 1768, 1170]), confidence: 0.75 }),
      Object.freeze({ anchorIndex: 1093, box: Object.freeze([375, 1750, 1800, 1300]), confidence: 0.36 }),
      Object.freeze({ anchorIndex: 1094, box: Object.freeze([100, 3100, 400, 140]), confidence: 0.22 }),
      Object.freeze({ anchorIndex: 1095, box: Object.freeze([2000, 3100, 400, 140]), confidence: 0.19 })
    ])
  }
];

export const CARRIER_LAYOUT_FIXTURES = Object.freeze(
  RAW_CARRIER_FIXTURES.map((fixture) =>
    Object.freeze({
      ...fixture,
      yoloOutput: buildSyntheticYoloOutput(fixture)
    })
  )
);
