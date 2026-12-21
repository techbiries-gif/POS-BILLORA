import { describe, it, expect } from 'vitest';
import {
  buildInvoice,
  centavos,
  computeRefund,
  CoreError,
  type Cart,
  type Invoice,
  type InvoiceTotals,
  type ScPwdDetails,
} from '../../src/index.js';
import { sampleMaster } from '../../src/testing/index.js';

const c = centavos;
const master = sampleMaster();
let n = 0;
const make = (
  cat: string,
  lines: Array<[string, number, number?]>,
  opts: { scPwd?: ScPwdDetails; diners?: number } = {},
): Invoice => {
  const cart: Cart = {
    cartId: 'cart-1',
    salesCategoryId: cat,
    diners: opts.diners ?? 1,
    lines: lines.map(([pluId, qty, openPrice], i) => ({
      lineId: `L${String(i)}`,
      pluId,
      qty,
      ...(openPrice !== undefined ? { openPrice: c(openPrice) } : {}),
    })),
  };
  return buildInvoice({
    cart,
    master,
    ...(opts.scPwd !== undefined ? { scPwd: opts.scPwd } : {}),
    payments: [{ tenderTypeId: 'tender-cash', kind: 'cash', amount: c(1000000) }],
    id: `inv-${String((n += 1))}`,
    serialNo: n,
    businessDate: '2026-12-05',
    issuedAt: '2026-12-05T12:00:00.000+08:00',
    cashierId: 'user-1001',
    training: false,
  });
};
const sc = (mode: ScPwdDetails['coverage'], kinds: Array<'SC' | 'PWD'> = ['SC']): ScPwdDetails => ({
  holders: kinds.map((kind, i) => ({ kind, idNo: `ID${String(i)}`, name: `Holder ${String(i)}` })),
  coverage: mode,
});
const fullOf = (inv: Invoice): Array<{ lineId: string; qty: number }> =>
  inv.lines.map((l) => ({ lineId: l.lineId, qty: l.qty }));
const keys = (t: InvoiceTotals): Array<keyof InvoiceTotals> =>
  Object.keys(t) as Array<keyof InvoiceTotals>;

describe('refunds use the sale snapshot, not current settings', () => {
  const dineIn = (): Invoice =>
    make('cat-dine-in', [
      ['plu-adobo', 2],
      ['plu-rice', 2],
    ]);

  it('P659.99 dine-in sale still refunds P659.99 after service charge goes to 0 and tax settings change', () => {
    const inv = dineIn();
    expect(inv.totals.totalDue).toBe(65999);
    // Master data changes after the sale. computeRefund takes no master data or settings, so none of
    // this can reach it; the sale's own snapshot is all it has.
    const changed = {
      ...master,
      taxSettings: { ...master.taxSettings, vatRateBp: 0, rounding: 'half-up' as const },
      salesCategories: master.salesCategories.map((x) => ({ ...x, serviceChargeBp: 0 })),
    };
    expect(changed.salesCategories.every((x) => x.serviceChargeBp === 0)).toBe(true);
    const r = computeRefund(inv, fullOf(inv), {});
    expect(r.totalDue).toBe(65999);
    expect(r).toEqual(inv.totals);
  });

  it('works when the sales category was deleted from master data', () => {
    const inv = dineIn();
    const withoutCategory = { ...master, salesCategories: [] };
    expect(withoutCategory.salesCategories).toHaveLength(0);
    expect(computeRefund(inv, fullOf(inv), {}).totalDue).toBe(65999);
  });

  it('rejects an invoice without a refund snapshot with a clear error', () => {
    const { pricingBasis: _drop, ...bare } = dineIn();
    void _drop;
    let err: unknown;
    try {
      computeRefund(bare as Invoice, [{ lineId: 'L0', qty: 1 }], {});
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(CoreError);
    expect((err as CoreError).code).toBe('INVALID_MASTER_DATA');
  });

  const scenarios: Array<[string, () => Invoice]> = [
    ['dine-in with service charge', dineIn],
    [
      'take-out plain',
      () =>
        make('cat-take-out', [
          ['plu-adobo', 2],
          ['plu-rice', 1],
        ]),
    ],
    [
      'dine-in whole-bill SC',
      () =>
        make(
          'cat-dine-in',
          [
            ['plu-adobo', 2],
            ['plu-rice', 2],
          ],
          { diners: 2, scPwd: sc({ mode: 'whole-bill' }) },
        ),
    ],
    [
      'dine-in per-head SC + PWD',
      () =>
        make(
          'cat-dine-in',
          [
            ['plu-adobo', 3],
            ['plu-rice', 3],
            ['plu-beer', 1],
          ],
          { diners: 3, scPwd: sc({ mode: 'per-head', diners: 3 }, ['SC', 'PWD']) },
        ),
    ],
    [
      'take-out per-head SC, open price',
      () =>
        make('cat-take-out', [['plu-open', 1, 100000]], {
          diners: 4,
          scPwd: sc({ mode: 'per-head', diners: 4 }),
        }),
    ],
  ];
  for (const [name, build] of scenarios) {
    it(`full refund equals invoice.totals field by field, and partials add up: ${name}`, () => {
      const inv = build();
      const full = computeRefund(inv, fullOf(inv), {});
      for (const k of keys(inv.totals)) expect(full[k], k).toBe(inv.totals[k]);
      // refund one unit at a time, always against the quantities already refunded
      const sum: InvoiceTotals = { ...inv.totals };
      for (const k of keys(sum)) sum[k] = c(0);
      const already: Record<string, number> = {};
      for (const l of inv.lines) {
        for (let i = 0; i < l.qty; i += 1) {
          const part = computeRefund(inv, [{ lineId: l.lineId, qty: 1 }], { ...already });
          for (const k of keys(sum)) sum[k] = c(sum[k] + part[k]);
          already[l.lineId] = (already[l.lineId] ?? 0) + 1;
        }
      }
      expect(sum).toEqual(inv.totals);
    });
  }
});
