import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import {
  buildInvoice,
  centavos,
  quoteCart,
  CoreError,
  type Cart,
  type Payment,
  type ScPwdDetails,
} from '../../src/index.js';
import { sampleMaster } from '../../src/testing/index.js';

const c = centavos;
const master = sampleMaster();
const cart = (cat: string, lines: Array<[string, number]>, diners = 1): Cart => ({
  cartId: 'cart-1',
  salesCategoryId: cat,
  diners,
  lines: lines.map(([pluId, qty], i) => ({ lineId: `L${String(i)}`, pluId, qty })),
});
const meal = cart('cat-dine-in', [
  ['plu-adobo', 2],
  ['plu-rice', 2],
]);
const pay = (id: string, amount: number, reference?: string): Payment => {
  const t = master.tenderTypes.find((x) => x.id === id);
  if (t === undefined) throw new Error('fixture tender missing');
  return { tenderTypeId: id, kind: t.kind, amount: c(amount), ...(reference ? { reference } : {}) };
};
const base = {
  master,
  id: 'inv-1',
  serialNo: 12,
  businessDate: '2026-12-07',
  issuedAt: '2026-12-07T12:00:00.000+08:00',
  cashierId: 'user-1001',
  training: false,
};
const code = (f: () => unknown): string | undefined => {
  try {
    f();
  } catch (e) {
    return e instanceof CoreError ? e.code : 'OTHER';
  }
  return undefined;
};

describe('quoteCart', () => {
  // Round 5: service charge is VATable (serviceChargeVat 642), so totalDue is 65999, not 65357.
  it('ADOBO x2 + RICE x2 DINE IN', () => {
    const { totals, lines } = quoteCart(meal, master);
    expect(lines).toHaveLength(2);
    expect(totals).toMatchObject({
      grossSales: 60000,
      vatableSales: 53571,
      vatAmount: 6429,
      serviceCharge: 5357,
      serviceChargeVat: 642,
      totalDue: 65999,
    });
    expect(Object.keys(totals)).not.toContain('regularByClass');
  });
  it('excludes voided lines', () => {
    const k = cart('cat-take-out', [['plu-adobo', 1]]);
    k.lines.push({ lineId: 'LX', pluId: 'plu-rice', qty: 3, voided: true });
    expect(quoteCart(k, master).totals.grossSales).toBe(24000);
  });
  it('rejects unknown PLU, bad qty and unknown category', () => {
    expect(code(() => quoteCart(cart('cat-dine-in', [['nope', 1]]), master))).toBe('UNKNOWN_PLU');
    expect(code(() => quoteCart(cart('cat-dine-in', [['plu-adobo', 0]]), master))).toBe(
      'INVALID_MONEY',
    );
    expect(code(() => quoteCart(cart('nope', [['plu-adobo', 1]]), master))).toBe(
      'INVALID_MASTER_DATA',
    );
  });
});

describe('buildInvoice', () => {
  it('cash 700 -> change 4001', () => {
    const inv = buildInvoice({ ...base, cart: meal, payments: [pay('tender-cash', 70000)] });
    expect(inv.totals.totalDue).toBe(65999);
    expect(inv.change).toBe(4001);
    expect(inv.documentNo).toBe('0000000012');
    expect(inv.salesCategoryName).toBe('DINE IN');
    expect(inv.training).toBe(false);
  });
  it('payment 500 -> PAYMENT_SHORT', () => {
    expect(
      code(() => buildInvoice({ ...base, cart: meal, payments: [pay('tender-cash', 50000)] })),
    ).toBe('PAYMENT_SHORT');
  });
  it('split CARD 300 + CASH 400 -> change 4001 from cash', () => {
    const inv = buildInvoice({
      ...base,
      cart: meal,
      payments: [pay('tender-card', 30000, 'R1'), pay('tender-cash', 40000)],
    });
    expect(inv.change).toBe(4001);
  });
  it('CARD 700 alone -> OVERPAY_NON_CASH', () => {
    expect(
      code(() =>
        buildInvoice({ ...base, cart: meal, payments: [pay('tender-card', 70000, 'R1')] }),
      ),
    ).toBe('OVERPAY_NON_CASH');
  });
  it('CARD without reference -> REFERENCE_REQUIRED', () => {
    expect(
      code(() => buildInvoice({ ...base, cart: meal, payments: [pay('tender-card', 65999)] })),
    ).toBe('REFERENCE_REQUIRED');
  });
  it('training invoice: flag, T- series, identical maths', () => {
    const real = buildInvoice({ ...base, cart: meal, payments: [pay('tender-cash', 70000)] });
    const tr = buildInvoice({
      ...base,
      training: true,
      cart: meal,
      payments: [pay('tender-cash', 70000)],
    });
    expect(tr.training).toBe(true);
    expect(tr.documentNo).toBe('T-000012');
    expect(tr.totals).toEqual(real.totals);
  });
  it('copies SC/PWD details with share/base/discount', () => {
    const scPwd: ScPwdDetails = {
      holders: [{ kind: 'SC', idNo: '123', name: 'Lola' }],
      coverage: { mode: 'whole-bill' },
    };
    const inv = buildInvoice({
      ...base,
      cart: meal,
      scPwd,
      payments: [pay('tender-cash', 100000)],
    });
    expect(inv.scPwd?.holders).toHaveLength(1);
    expect(inv.scPwd?.share).toBe(60000);
    expect(inv.scPwd?.discount).toBe(inv.totals.scDiscount + inv.totals.pwdDiscount);
  });
});

describe('identity property', () => {
  const plu = fc.constantFrom('plu-adobo', 'plu-rice', 'plu-mineral', 'plu-open', 'plu-beer');
  const holder = fc.record({
    kind: fc.constantFrom('SC' as const, 'PWD' as const),
    idNo: fc.constant('ID-1'),
    name: fc.constant('Holder'),
  });
  it('vatable + vat + exempt + zero − discounts + sc + scVat === totalDue', () => {
    fc.assert(
      fc.property(
        fc.constantFrom('cat-dine-in', 'cat-take-out'),
        fc.array(
          fc.record({
            pluId: plu,
            qty: fc.integer({ min: 1, max: 5 }),
            openPrice: fc.integer({ min: 0, max: 1_000_000 }),
          }),
          { minLength: 1, maxLength: 6 },
        ),
        fc.integer({ min: 1, max: 6 }),
        fc.option(fc.boolean(), { nil: undefined }),
        fc.array(holder, { minLength: 1, maxLength: 6 }),
        (cat, ls, diners, mode, holders) => {
          const k: Cart = {
            cartId: 'c',
            salesCategoryId: cat,
            diners,
            lines: ls.map((l, i) => ({
              lineId: `L${String(i)}`,
              pluId: l.pluId,
              qty: l.qty,
              openPrice: c(l.openPrice),
            })),
          };
          let scPwd: ScPwdDetails | undefined;
          if (mode === true) {
            const h = holders[0];
            if (h !== undefined) scPwd = { holders: [h], coverage: { mode: 'whole-bill' } };
          } else if (mode === false) {
            scPwd = {
              holders: holders.slice(0, diners),
              coverage: { mode: 'per-head', diners },
            };
          }
          const { totals: t } = quoteCart(k, master, scPwd);
          expect(
            t.vatableSales +
              t.vatAmount +
              t.vatExemptSales +
              t.zeroRatedSales -
              t.scDiscount -
              t.pwdDiscount +
              t.serviceCharge +
              t.serviceChargeVat,
          ).toBe(t.totalDue);
          expect(t.totalDue).toBeGreaterThanOrEqual(0);
        },
      ),
      { numRuns: 1000 },
    );
  });
});
