import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import {
  applyEvent,
  buildInvoice,
  canVoidLine,
  centavos,
  computeRefund,
  CoreError,
  initialTillState,
  makeEvent,
  voidInvoice,
  type Cart,
  type Invoice,
  type InvoiceTotals,
  type ScPwdDetails,
  type TillState,
} from '../../src/index.js';
import { sampleMaster, sealAll } from '../../src/testing/index.js';

const c = centavos;
const master = sampleMaster();
let n = 0;
const make = (
  cat: string,
  lines: Array<[string, number, number?]>,
  opts: { scPwd?: ScPwdDetails; diners?: number; training?: boolean } = {},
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
    training: opts.training ?? false,
  });
};
const sc = (mode: ScPwdDetails['coverage'], kinds: Array<'SC' | 'PWD'> = ['SC']): ScPwdDetails => ({
  holders: kinds.map((kind, i) => ({ kind, idNo: `ID${String(i)}`, name: `Holder ${String(i)}` })),
  coverage: mode,
});
const code = (f: () => unknown): string | undefined => {
  try {
    f();
  } catch (e) {
    return e instanceof CoreError ? e.code : 'other';
  }
  return undefined;
};
const sealedState = (
  inv: Invoice,
  more: Array<(e: Parameters<typeof makeEvent>[2]) => ReturnType<typeof makeEvent>> = [],
  base: TillState = initialTillState(),
): TillState => {
  const env = (i: number): Parameters<typeof makeEvent>[2] => ({
    eventId: `e${String(i)}`,
    businessId: 'biz-1',
    storeId: 'store-1',
    tillId: 'till-1',
    occurredAt: inv.issuedAt,
    businessDate: inv.businessDate,
    actorId: 'user-1001',
    training: inv.training,
  });
  const evs = sealAll([
    makeEvent('sale.completed', { invoice: inv }, env(1)),
    ...more.map((f, i) => f(env(i + 2))),
  ]);
  return evs.reduce(applyEvent, base);
};
const voided =
  (inv: Invoice): ((e: Parameters<typeof makeEvent>[2]) => ReturnType<typeof makeEvent>) =>
  (e) =>
    makeEvent(
      'invoice.voided',
      {
        invoiceId: inv.id,
        invoiceDocumentNo: inv.documentNo,
        slipNo: 1,
        slipDocumentNo: 'V1',
        reasonId: 'void-customer-changed',
        supervisorId: 'user-2001',
        reversed: inv.totals,
        payments: inv.payments,
      },
      e,
    );

const scInvoice = (): Invoice =>
  make('cat-take-out', [['plu-open', 1, 100000]], { scPwd: sc({ mode: 'whole-bill' }) });

describe('canVoidLine', () => {
  it('needs supervisor only when sent to kitchen', () => {
    expect(canVoidLine({})).toEqual({ ok: true, needsSupervisor: false });
    expect(canVoidLine({ sentToKitchen: true })).toEqual({ ok: false, needsSupervisor: true });
    expect(canVoidLine({ sentToKitchen: true }, '')).toEqual({ ok: false, needsSupervisor: true });
    expect(canVoidLine({ sentToKitchen: true }, 'user-2001')).toEqual({
      ok: true,
      needsSupervisor: true,
    });
  });
});

describe('voidInvoice', () => {
  it('reverses the SC invoice: 71428 due, 17857 SC discount', () => {
    const inv = scInvoice();
    const { reversed } = voidInvoice(sealedState(inv), inv, 'r', 'user-2001');
    expect(reversed.totalDue).toBe(71428);
    expect(reversed.scDiscount).toBe(17857);
    expect(reversed).toEqual(inv.totals);
    expect(reversed).not.toBe(inv.totals);
  });
  it('second void -> ALREADY_VOIDED', () => {
    const inv = scInvoice();
    const st = sealedState(inv, [voided(inv)]);
    expect(code(() => voidInvoice(st, inv, 'r', 'user-2001'))).toBe('ALREADY_VOIDED');
  });
  it('needs a supervisor', () => {
    const inv = scInvoice();
    expect(code(() => voidInvoice(sealedState(inv), inv, 'r', ''))).toBe('SUPERVISOR_REQUIRED');
  });
  it('VOID_AFTER_Z when the business date is already Z-read', () => {
    const inv = scInvoice();
    const st = { ...sealedState(inv), lastZBusinessDate: '2026-12-05' };
    expect(code(() => voidInvoice(st, inv, 'r', 'user-2001'))).toBe('VOID_AFTER_Z');
    const later = { ...st, lastZBusinessDate: '2026-12-04' };
    expect(code(() => voidInvoice(later, inv, 'r', 'user-2001'))).toBeUndefined();
  });
  it('training invoice vs live state and the reverse', () => {
    const tr = make('cat-take-out', [['plu-adobo', 1]], { training: true });
    const live = initialTillState();
    expect(code(() => voidInvoice(live, tr, 'r', 'user-2001'))).toBe('TRAINING_ONLY');
    const trainingState = sealedState(tr, [], { ...initialTillState(), inTraining: true });
    expect(voidInvoice(trainingState, tr, 'r', 'user-2001').reversed).toEqual(tr.totals);
    const real = make('cat-take-out', [['plu-adobo', 1]]);
    expect(
      code(() => voidInvoice({ ...initialTillState(), inTraining: true }, real, 'r', 'user-2001')),
    ).toBe('NOT_IN_TRAINING');
  });
  it('an invoice with refunds cannot be voided', () => {
    const inv = make('cat-take-out', [['plu-adobo', 2]]);
    const st = sealedState(inv, [
      (e) =>
        makeEvent(
          'refund.issued',
          {
            originalInvoiceId: inv.id,
            originalDocumentNo: inv.documentNo,
            slipNo: 1,
            slipDocumentNo: 'R1',
            reasonId: 'void-damaged',
            supervisorId: 'user-2001',
            lines: [{ lineId: 'L0', qty: 1 }],
            refunded: inv.totals,
          } as never,
          e,
        ),
    ]);
    expect(code(() => voidInvoice(st, inv, 'r', 'user-2001'))).toBe('ALREADY_VOIDED');
  });
});

describe('computeRefund', () => {
  const takeOut = (): Invoice =>
    make('cat-take-out', [
      ['plu-adobo', 2],
      ['plu-rice', 1],
    ]);
  it('refund 1 of 2 ADOBO from TAKE OUT P530', () => {
    const inv = takeOut();
    expect(inv.totals.totalDue).toBe(53000);
    expect(inv.totals.vatableSales).toBe(47321);
    expect(inv.totals.vatAmount).toBe(5679);
    const r = computeRefund(inv, [{ lineId: 'L0', qty: 1 }], {});
    expect(r.totalDue).toBe(24000);
    expect(r.vatableSales).toBe(21429);
    expect(r.vatAmount).toBe(2571);
    expect(r.grossSales).toBe(24000);
  });
  it('DINE IN refund includes the matching service charge', () => {
    const inv = make('cat-dine-in', [
      ['plu-adobo', 2],
      ['plu-rice', 2],
    ]);
    expect(inv.totals.totalDue).toBe(65999);
    const r = computeRefund(inv, [{ lineId: 'L0', qty: 1 }], {});
    expect(r.totalDue).toBe(27499);
    expect(r.serviceCharge).toBe(2232);
    expect(r.serviceChargeVat).toBe(267);
  });
  it('REFUND_EXCEEDS_SOLD', () => {
    const inv = takeOut();
    expect(code(() => computeRefund(inv, [{ lineId: 'L0', qty: 3 }], {}))).toBe(
      'REFUND_EXCEEDS_SOLD',
    );
    expect(code(() => computeRefund(inv, [{ lineId: 'L0', qty: 2 }], { L0: 1 }))).toBe(
      'REFUND_EXCEEDS_SOLD',
    );
    expect(code(() => computeRefund(inv, [{ lineId: 'nope', qty: 1 }], {}))).toBe(
      'REFUND_EXCEEDS_SOLD',
    );
  });
  it('two partial refunds sum to the full refund', () => {
    const inv = takeOut();
    const a = computeRefund(inv, [{ lineId: 'L0', qty: 1 }], {});
    const b = computeRefund(
      inv,
      [
        { lineId: 'L0', qty: 1 },
        { lineId: 'L1', qty: 1 },
      ],
      { L0: 1 },
    );
    const full = computeRefund(
      inv,
      [
        { lineId: 'L0', qty: 2 },
        { lineId: 'L1', qty: 1 },
      ],
      {},
    );
    for (const k of Object.keys(full) as Array<keyof InvoiceTotals>) {
      expect(a[k] + b[k]).toBe(full[k]);
    }
    expect(full).toEqual(inv.totals);
  });
  it('full refund of per-head SC invoice (P1,000, 4 diners, 1 SC, TAKE OUT) = 92857', () => {
    const inv = make('cat-take-out', [['plu-open', 1, 100000]], {
      diners: 4,
      scPwd: sc({ mode: 'per-head', diners: 4 }),
    });
    const r = computeRefund(inv, [{ lineId: 'L0', qty: 1 }], {});
    expect(r.totalDue).toBe(92857);
    expect(r).toEqual(inv.totals);
  });
  it('property: full refund equals void amounts', () => {
    const pluIds = ['plu-adobo', 'plu-rice', 'plu-mineral', 'plu-beer'];
    fc.assert(
      fc.property(
        fc.array(fc.tuple(fc.constantFrom(...pluIds), fc.integer({ min: 1, max: 5 })), {
          minLength: 1,
          maxLength: 4,
        }),
        fc.constantFrom('cat-dine-in', 'cat-take-out'),
        fc.constantFrom('none', 'whole', 'head-sc', 'head-pwd'),
        (lines, cat, mode) => {
          const scPwd =
            mode === 'whole'
              ? sc({ mode: 'whole-bill' })
              : mode === 'head-sc'
                ? sc({ mode: 'per-head', diners: 3 })
                : mode === 'head-pwd'
                  ? sc({ mode: 'per-head', diners: 3 }, ['PWD'])
                  : undefined;
          const inv = make(cat, lines, { diners: 3, ...(scPwd !== undefined ? { scPwd } : {}) });
          const full = inv.lines.map((l) => ({ lineId: l.lineId, qty: l.qty }));
          const refund = computeRefund(inv, full, {});
          const { reversed } = voidInvoice(sealedState(inv), inv, 'r', 'user-2001');
          expect(refund).toEqual(reversed);
        },
      ),
      { numRuns: 300 },
    );
  });
});
