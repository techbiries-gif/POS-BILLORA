import { describe, it, expect } from 'vitest';
import * as api from '../src/index.js';
import { EVENT_TYPES } from '../src/index.js';
import {
  KNOWN_EVENT_HASH,
  KNOWN_PIN_HASH,
  sampleCarts,
  sampleMaster,
} from '../src/testing/index.js';
import { quoteCart } from '../src/index.js';

// Every runtime value named in the plan's "Interfaces I provide" block.
const REQUIRED = [
  'DEFAULT_PH_TAX_SETTINGS',
  'centavos',
  'bp',
  'parsePesos',
  'formatPesos',
  'validateStoreMasterData',
  'validateMasterData',
  'tillSnapshot',
  'quoteCart',
  'buildInvoice',
  'settlePayments',
  'suggestCash',
  'formatSerial',
  'formatDocumentNo',
  'formatManila',
  'EVENT_TYPES',
  'GENESIS_HASH',
  'canonicalJson',
  'hashEvent',
  'sealEvent',
  'verifyChain',
  'validateEvent',
  'makeEvent',
  'initialTillState',
  'applyEvent',
  'foldTillState',
  'nextSerial',
  'computeXReading',
  'computeZReading',
  'computeShiftCash',
  'businessDateFor',
  'assertCanSell',
  'canVoidLine',
  'voidInvoice',
  'computeRefund',
  'PIN_HASH_ITERATIONS',
  'hashPin',
  'verifyPin',
  'parsePinHash',
  'normalizePairingCode',
  'pairingCodeHash',
  'renderBytes',
  'renderText',
  'salesInvoiceDoc',
  'adjustmentSlipDoc',
  'readingReportDoc',
  'printDocFor',
  'drawerKickBytes',
  'renderJournalText',
  'CoreError',
];

describe('public API surface', () => {
  it('exports every value named in the interfaces block', () => {
    const exported = new Set(Object.keys(api));
    expect(REQUIRED.filter((n) => !exported.has(n))).toEqual([]);
  });

  it('exports exactly the pinned runtime list', () => {
    expect(Object.keys(api).sort()).toEqual([...PINNED].sort());
  });

  it('keeps the low-level ESC/POS layout helpers private', () => {
    for (const n of ['wrapText', 'padRow', 'center', 'rightAlign', 'mapToCodepage']) {
      expect(Object.keys(api)).not.toContain(n);
    }
  });

  it('EVENT_TYPES is a frozen tuple of 15', () => {
    expect(Object.isFrozen(EVENT_TYPES)).toBe(true);
    expect(EVENT_TYPES).toHaveLength(15);
  });
});

describe('testing fixtures', () => {
  it('sampleCarts totals match their documented totalDue', () => {
    const m = sampleMaster();
    const c = sampleCarts();
    const due = (
      cart: ReturnType<typeof sampleCarts>[keyof ReturnType<typeof sampleCarts>],
    ): number => quoteCart(cart, m).totals.totalDue;
    expect(due(c.dineInAdoboRice)).toBe(65999);
    expect(due(c.takeOutAdoboRice)).toBe(53000);
    expect(due(c.noteOpen1000)).toBe(100000);
    expect(due(c.groupOpen1000)).toBe(100000);
    expect(due(c.beerTakeOut)).toBe(24000);
    const sc = {
      holders: [{ kind: 'SC' as const, idNo: 'SC-1', name: 'Lola' }],
      coverage: { mode: 'whole-bill' as const },
    };
    expect(quoteCart(c.noteOpen1000, m, sc).totals.totalDue).toBe(71428);
    const pwd = {
      holders: [{ kind: 'PWD' as const, idNo: 'P-1', name: 'Pedro' }],
      coverage: { mode: 'per-head' as const, diners: 4 },
    };
    expect(quoteCart(c.groupOpen1000, m, pwd).totals.totalDue).toBe(92857);
  });

  it('returns fresh carts each call', () => {
    const a = sampleCarts();
    a.dineInAdoboRice.lines.pop();
    expect(sampleCarts().dineInAdoboRice.lines).toHaveLength(2);
  });

  it('known vectors are well-formed', () => {
    expect(KNOWN_EVENT_HASH).toMatch(/^[0-9a-f]{64}$/);
    expect(KNOWN_PIN_HASH.startsWith('pbkdf2-sha256$210000$')).toBe(true);
  });
});

const PINNED = [
  'CoreError',
  'DEFAULT_PH_TAX_SETTINGS',
  'EVENT_TYPES',
  'GENESIS_HASH',
  'NO_SALE_NOT_OR',
  'NO_SALE_NOTE_MAX',
  'NO_SALE_REASONS',
  'NO_SALE_REASON_LABEL',
  'PIN_HASH_ITERATIONS',
  'PH_OFFSET_MS',
  'TERMINAL_EVENT_TYPE',
  'ZERO',
  'add',
  'adjustmentSlipDoc',
  'applyBp',
  'applyEvent',
  'applyScPwd',
  'assertCanSell',
  'bp',
  'buildInvoice',
  'businessDateFor',
  'canVoidLine',
  'canonicalJson',
  'centavos',
  'computeRefund',
  'computeShiftCash',
  'computeXReading',
  'computeZReading',
  'drawerKickBytes',
  'dueBeforeServiceCharge',
  'exclusiveOf',
  'foldTillState',
  'formatDocumentNo',
  'formatManila',
  'formatPesos',
  'formatSerial',
  'grossByClass',
  'hashEvent',
  'hashPin',
  'initialTillState',
  'isPrivateHost',
  'isTerminalEvent',
  'makeEvent',
  'mulQty',
  'neg',
  'nextSerial',
  'noSaleSlipDoc',
  'normalizePairingCode',
  'pairingCodeHash',
  'parsePesos',
  'parsePinHash',
  'printDocFor',
  'quoteCart',
  'readingReportDoc',
  'renderBytes',
  'renderJournalText',
  'renderText',
  'resolveLinePrice',
  'roundCentavos',
  'salesInvoiceDoc',
  'sealEvent',
  'serviceChargeBase',
  'serviceChargeFor',
  'settlePayments',
  'splitByTaxClass',
  'splitGrossByClass',
  'sub',
  'suggestCash',
  'sum',
  'tillSnapshot',
  'tillStatus',
  'totalsForLines',
  'validateEvent',
  'validateMasterData',
  'validateStoreMasterData',
  'validateTaxSettings',
  'verifyChain',
  'verifyPin',
  'voidInvoice',
  'windowEvents',
];
