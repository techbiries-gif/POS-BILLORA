// Test fixtures for @pos-base/core. Every call returns a fresh deep object so tests can mutate it.
import { type Centavos, bp, centavos } from '../money/centavos.js';
import { DEFAULT_PH_TAX_SETTINGS } from '../settings/tax-settings.js';
import { tillSnapshot } from '../catalog/master-data.js';
import { type Invoice } from '../invoice/types.js';
import { type JournalEvent, type UnsealedEvent } from '../journal/events.js';
import { sealEvent } from '../journal/chain.js';
import {
  type IsoTimestamp,
  type MasterDataSnapshot,
  type Plu,
  type StoreMasterData,
  type TaxClass,
  type Cart,
} from '../catalog/types.js';

const prices = (l1: number | null, l2: number | null): Array<Centavos | null> => [
  l1 === null ? null : centavos(l1),
  l2 === null ? null : centavos(l2),
  ...Array.from({ length: 8 }, () => null),
];

const plu = (
  id: string,
  code: string,
  name: string,
  p: Array<Centavos | null>,
  taxClass: TaxClass,
  extra: Partial<Plu> = {},
): Plu => ({
  id,
  code,
  name,
  nameAlt: null,
  departmentId: null,
  prices: p,
  taxClass,
  openPrice: false,
  scPwdEligible: true,
  active: true,
  ...extra,
});

export const sampleStoreMaster = (): StoreMasterData => ({
  version: 1,
  issuedAt: '2026-12-05T08:00:00.000+08:00',
  business: {
    id: 'biz-1',
    registeredName: 'Sample Kainan Inc.',
    tradeName: null,
    tin: '000123456',
    headOfficeBranchCode: '00000',
    registeredAddress: '1 Ayala Ave, Makati City',
    vatRegistered: true,
  },
  supplier: {
    name: 'pos-base Software Inc.',
    address: '10 Software St, Makati City',
    tin: '000987654',
    accreditationNo: 'ACC-0001',
    accreditationIssuedOn: '2026-12-01',
    accreditationValidUntil: null,
  },
  store: {
    id: 'store-1',
    name: 'Sample Kainan — Makati',
    address: '1 Ayala Ave, Makati City',
    branchCode: '00001',
    businessDayCutoff: '05:00',
    receiptFooterLines: ['Thank you!'],
  },
  tills: [
    {
      id: 'till-1',
      storeId: 'store-1',
      name: 'Till 1',
      min: 'MIN-0001',
      machineSerialNo: 'SN-0001',
      ptuNo: 'PTU-0001',
      ptuIssuedOn: '2026-12-01',
      invoiceSerialWidth: 10,
      receiptPrinterId: 'printer-1',
      active: true,
      status: 'active',
    },
  ],
  printers: [
    { id: 'printer-1', name: 'Receipt printer', host: '192.168.1.50', port: 9100, width: 48 },
  ],
  tillPairing: [
    { tillId: 'till-1', codeHash: 'hash-placeholder', expiresAt: '2026-12-06T08:00:00.000+08:00' },
  ],
  taxSettings: { ...DEFAULT_PH_TAX_SETTINGS },
  salesCategories: [
    {
      id: 'cat-dine-in',
      name: 'DINE IN',
      priceLevel: 1,
      taxClassOverride: null,
      serviceChargeBp: bp(1000),
      sortOrder: 1,
      active: true,
    },
    {
      id: 'cat-take-out',
      name: 'TAKE OUT',
      priceLevel: 2,
      taxClassOverride: null,
      serviceChargeBp: bp(0),
      sortOrder: 2,
      active: true,
    },
  ],
  departments: [],
  plus: [
    plu('plu-adobo', 'ADOBO', 'Chicken Adobo', prices(25000, 24000), 'vatable'),
    plu('plu-rice', 'RICE', 'Steamed Rice', prices(5000, 5000), 'vatable'),
    // test-only vat-exempt class
    plu('plu-mineral', 'MINERAL', 'Mineral Water', prices(3000, 3000), 'vat-exempt'),
    plu('plu-open', 'OPEN', 'Open Item', prices(null, null), 'vatable', { openPrice: true }),
    plu('plu-beer', 'BEER', 'Beer', prices(12000, 12000), 'vatable', { scPwdEligible: false }),
  ],
  tenderTypes: [
    {
      id: 'tender-cash',
      code: 'CASH',
      name: 'Cash',
      kind: 'cash',
      opensDrawer: true,
      allowsChange: true,
      requiresReference: false,
      active: true,
    },
    {
      id: 'tender-card',
      code: 'CARD',
      name: 'Card',
      kind: 'card',
      opensDrawer: false,
      allowsChange: false,
      requiresReference: true,
      active: true,
    },
    {
      id: 'tender-gcash',
      code: 'GCASH',
      name: 'GCash',
      kind: 'ewallet',
      opensDrawer: false,
      allowsChange: false,
      requiresReference: true,
      active: true,
    },
  ],
  voidReasons: [
    {
      id: 'void-wrong-item',
      code: 'WRONG-ITEM',
      label: 'Wrong item',
      kind: 'line-void',
      active: true,
    },
    {
      id: 'void-customer-changed',
      code: 'CUSTOMER-CHANGED',
      label: 'Customer changed order',
      kind: 'invoice-void',
      active: true,
    },
    { id: 'void-damaged', code: 'DAMAGED', label: 'Damaged', kind: 'refund', active: true },
  ],
  users: [
    // Frozen hashPin() outputs (210000 iterations): 1001 PIN 2580 salt 10..1f, 2001 PIN 1470
    // salt 20..2f, 3001 PIN 3690 salt 30..3f.
    {
      id: 'user-1001',
      employeeNo: '1001',
      name: 'Ana Cruz',
      role: 'cashier',
      pinHash:
        'pbkdf2-sha256$210000$EBESExQVFhcYGRobHB0eHw$QUWEu73gSW-s_VnWieYd3zL5mthl2bHVbl_Nkhbo_-g',
      active: true,
    },
    {
      id: 'user-2001',
      employeeNo: '2001',
      name: 'Ben Santos',
      role: 'supervisor',
      pinHash:
        'pbkdf2-sha256$210000$ICEiIyQlJicoKSorLC0uLw$dAqG2_ltIBXT5T_w59ZhDEhbMp1LrXb1onpfnAcLYyI',
      active: true,
    },
    {
      id: 'user-3001',
      employeeNo: '3001',
      name: 'Carla Reyes',
      role: 'manager',
      pinHash:
        'pbkdf2-sha256$210000$MDEyMzQ1Njc4OTo7PD0-Pw$eSReSmImJZ14E5CRxeg9JzAN1dTtGhC6cUO30wNK5fA',
      active: true,
    },
  ],
});

export const sampleMaster = (): MasterDataSnapshot => tillSnapshot(sampleStoreMaster(), 'till-1');

// ---- Frozen journal known-answer vector. Hub and cloud tests reuse it, so it is a literal:
// it must NOT be derived from buildInvoice or sealEvent, and its hash must never change.
const KNOWN_INVOICE = {
  id: 'inv-0001',
  tillId: 'till-1',
  storeId: 'store-1',
  businessId: 'biz-1',
  serialNo: 1,
  documentNo: '0000000001',
  businessDate: '2026-12-05',
  issuedAt: '2026-12-05T12:00:00.000+08:00',
  cashierId: 'user-1001',
  salesCategoryId: 'cat-dine-in',
  salesCategoryName: 'DINE IN',
  diners: 1,
  lines: [
    {
      lineId: 'L0',
      pluId: 'plu-adobo',
      pluCode: 'ADOBO',
      name: 'Chicken Adobo',
      qty: 2,
      unitPrice: 25000,
      gross: 50000,
      taxClass: 'vatable',
      scPwdEligible: true,
    },
    {
      lineId: 'L1',
      pluId: 'plu-rice',
      pluCode: 'RICE',
      name: 'Steamed Rice',
      qty: 2,
      unitPrice: 5000,
      gross: 10000,
      taxClass: 'vatable',
      scPwdEligible: true,
    },
  ],
  totals: {
    grossSales: 60000,
    vatableSales: 53571,
    vatAmount: 6429,
    vatExemptSales: 0,
    zeroRatedSales: 0,
    scPwdVatRemoved: 0,
    scDiscount: 0,
    pwdDiscount: 0,
    serviceCharge: 5357,
    serviceChargeVat: 642,
    totalDue: 65999,
  },
  payments: [{ tenderTypeId: 'tender-cash', kind: 'cash', amount: 70000 }],
  change: 4001,
  training: false,
} as unknown as Invoice; // plain numbers stand in for branded Centavos

export const KNOWN_EVENT_HASH = '375a09d043d9a0377fa8e74aff0b89e59e7fe150249343a2ba27e80b4a069365';

export const KNOWN_EVENT: JournalEvent = {
  eventId: '01890a5d-ac96-774b-bcce-b302099a8057',
  businessId: 'biz-1',
  storeId: 'store-1',
  tillId: 'till-1',
  seq: 1,
  type: 'sale.completed',
  schemaVersion: 1,
  occurredAt: '2026-12-05T12:00:00.000+08:00',
  businessDate: '2026-12-05',
  actorId: 'user-1001',
  training: false,
  payload: { invoice: KNOWN_INVOICE },
  prevHash: '0'.repeat(64),
  hash: KNOWN_EVENT_HASH,
};

/** hashPin('2580', bytes 0x00..0x0f, 210000) — known-answer vector shared with the cloud Edge Function. */
export const KNOWN_PIN_HASH =
  'pbkdf2-sha256$210000$AAECAwQFBgcICQoLDA0ODw$Et4Dgi7lh45EE_EDjfV56XXKi-9-BTVUvkhGMlvwPCk';

/** Seals unsealed events into one valid chain starting at seq 1 (GENESIS prevHash). */
export const sealAll = (events: readonly UnsealedEvent[]): JournalEvent[] => {
  const out: JournalEvent[] = [];
  for (const e of events) out.push(sealEvent(out[out.length - 1] ?? null, e));
  return out;
};

/** Deterministic clock: each call returns the next ISO +08:00 timestamp, one minute apart. No Date.now. */
export const fixedClock = (start: IsoTimestamp): (() => IsoTimestamp) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})/.exec(start);
  if (m === null) throw new Error(`fixedClock: bad start ${start}`);
  const p = (i: number): number => Number(m[i]);
  // Treat the wall-clock fields as UTC arithmetic only; the +08:00 offset is re-attached verbatim.
  let ms = Date.UTC(p(1), p(2) - 1, p(3), p(4), p(5), p(6));
  let first = true;
  return (): IsoTimestamp => {
    if (!first) ms += 60_000;
    first = false;
    return `${new Date(ms).toISOString().slice(0, 19)}.000+08:00`;
  };
};

/**
 * Named carts used across tests; every call returns fresh objects. Against `sampleMaster()`:
 * - dineInAdoboRice: DINE IN ADOBO x2 + RICE x2, 2 diners -> totalDue 65999 (10% service charge, round 5)
 * - takeOutAdoboRice: TAKE OUT ADOBO x2 + RICE x1 -> totalDue 53000
 * - noteOpen1000: TAKE OUT OPEN 1,000.00, 1 diner -> 100000 plain; whole-bill senior -> 71428
 * - groupOpen1000: TAKE OUT OPEN 1,000.00, 4 diners -> 100000 plain; per-head 1 PWD -> 92857
 * - beerTakeOut: TAKE OUT BEER x2 (not SC/PWD eligible) -> totalDue 24000
 */
export const sampleCarts = (): {
  dineInAdoboRice: Cart;
  takeOutAdoboRice: Cart;
  noteOpen1000: Cart;
  groupOpen1000: Cart;
  beerTakeOut: Cart;
} => ({
  dineInAdoboRice: {
    cartId: 'cart-dine-in',
    salesCategoryId: 'cat-dine-in',
    diners: 2,
    lines: [
      { lineId: 'L0', pluId: 'plu-adobo', qty: 2 },
      { lineId: 'L1', pluId: 'plu-rice', qty: 2 },
    ],
  },
  takeOutAdoboRice: {
    cartId: 'cart-take-out',
    salesCategoryId: 'cat-take-out',
    diners: 1,
    lines: [
      { lineId: 'L0', pluId: 'plu-adobo', qty: 2 },
      { lineId: 'L1', pluId: 'plu-rice', qty: 1 },
    ],
  },
  noteOpen1000: {
    cartId: 'cart-note',
    salesCategoryId: 'cat-take-out',
    diners: 1,
    lines: [{ lineId: 'L0', pluId: 'plu-open', qty: 1, openPrice: centavos(100000) }],
  },
  groupOpen1000: {
    cartId: 'cart-group',
    salesCategoryId: 'cat-take-out',
    diners: 4,
    lines: [{ lineId: 'L0', pluId: 'plu-open', qty: 1, openPrice: centavos(100000) }],
  },
  beerTakeOut: {
    cartId: 'cart-beer',
    salesCategoryId: 'cat-take-out',
    diners: 1,
    lines: [{ lineId: 'L0', pluId: 'plu-beer', qty: 2 }],
  },
});
