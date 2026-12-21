import { describe, it, expect } from 'vitest';
import { centavos, formatPesos } from '../../src/money/centavos.js';
import { buildInvoice } from '../../src/invoice/build.js';
import { sealEvent } from '../../src/journal/chain.js';
import { makeEvent, type EnvelopeArgs } from '../../src/journal/factories.js';
import { foldTillState } from '../../src/journal/till-state.js';
import { type Invoice, type InvoiceTotals } from '../../src/invoice/types.js';
import { type JournalEvent, type UnsealedEvent } from '../../src/journal/events.js';
import { computeZReading } from '../../src/readings/compute.js';
import { fixedClock, sampleMaster, sealAll } from '../../src/testing/index.js';

const c = centavos;
const master = sampleMaster();
const clock = fixedClock('2026-12-05T09:00:00.000+08:00');
let n = 0;
const env = (training = false): EnvelopeArgs => ({
  eventId: `ev-${String((n += 1))}`,
  businessId: 'biz-1',
  storeId: 'store-1',
  tillId: 'till-1',
  occurredAt: clock(),
  businessDate: '2026-12-05',
  actorId: 'user-1001',
  training,
});
const TO = '2026-12-05T23:59:00.000+08:00';

const base = (id: string, serialNo: number, training = false): Invoice =>
  buildInvoice({
    cart: {
      cartId: id,
      salesCategoryId: 'cat-take-out',
      diners: 1,
      lines: [{ lineId: 'L0', pluId: 'plu-adobo', qty: 1 }],
    },
    master,
    payments: [{ tenderTypeId: 'tender-cash', kind: 'cash', amount: c(100000) }],
    id,
    serialNo,
    businessDate: '2026-12-05',
    issuedAt: '2026-12-05T12:00:00.000+08:00',
    cashierId: 'user-1001',
    training,
  });

// The Z maths only sums per-invoice totals, so these invoices carry hand-written literal totals
// (not recomputed by buildInvoice). They exist to replay the permit scans' printed figures.
const withTotals = (id: string, serialNo: number, t: Partial<InvoiceTotals>): Invoice => {
  const inv = base(id, serialNo);
  const zero = c(0);
  const totals: InvoiceTotals = {
    grossSales: zero,
    scPwdVatRemoved: zero,
    scDiscount: zero,
    pwdDiscount: zero,
    serviceCharge: zero,
    serviceChargeVat: zero,
    vatableSales: zero,
    vatAmount: zero,
    vatExemptSales: zero,
    zeroRatedSales: zero,
    totalDue: zero,
    ...t,
  };
  return { ...inv, totals };
};

const init = (gt: number, z = 0, reset = 1): UnsealedEvent =>
  makeEvent(
    'till.initialized',
    {
      gtCarriedForward: c(gt),
      zCounterCarriedForward: z,
      gtResetCounter: reset,
      nextSerials: { invoice: 1, void: 1, refund: 1, training: 1 },
    },
    env(),
  );
const saleEv = (inv: Invoice, training = false): UnsealedEvent =>
  makeEvent('sale.completed', { invoice: inv }, env(training));

const applyZ = (
  events: JournalEvent[],
): { events: JournalEvent[]; z: ReturnType<typeof computeZReading> } => {
  const z = computeZReading(events, { businessDate: '2026-12-05', to: TO });
  const sealed = sealEvent(
    events[events.length - 1] ?? null,
    makeEvent('reading.z', { reading: z }, env()),
  );
  return { events: [...events, sealed], z };
};

describe('computeZReading', () => {
  it('scan 13 replay: GT 292,991,896.60 + gross 207,938.00 = 293,199,834.60', () => {
    const events = sealAll([
      init(29299189660, 4, 1),
      saleEv(withTotals('s13-1', 1, { grossSales: c(10000000), totalDue: c(10000000) })),
      saleEv(withTotals('s13-2', 2, { grossSales: c(7000000), totalDue: c(7000000) })),
      saleEv(withTotals('s13-3', 3, { grossSales: c(3793800), totalDue: c(3793800) })),
    ]);
    const z = computeZReading(events, { businessDate: '2026-12-05', to: TO });
    expect(z.totals.grossSales).toBe(20793800);
    expect(z.oldGrandTotal).toBe(29299189660);
    expect(z.newGrandTotal).toBe(29319983460);
    expect(z.zCounter).toBe(5); // carried 4 + 1
    expect(z.gtResetCounter).toBe(1); // copied from state
    expect(z.businessDate).toBe('2026-12-05');
    expect('shiftId' in z).toBe(false);
  });

  it('scan 14 replay: GT and net identity 198,587.00 - 1,857.00 - 7,648.00 - 0 = 189,082.00', () => {
    // Scan 14 lines: "Senior Citizen 1,857.00" -> scDiscount; "Total of Other Discount (Excluding
    // Senior Citizen) 7,648.00" (PWD 1,908.00 + cup/promo/reward discounts) -> pwdDiscount, the only
    // non-SC discount field R1 has (promotions are release 3); "Refund Amount -" -> 0.
    const events = sealAll([
      init(28729465381, 0, 0),
      saleEv(
        withTotals('s14-1', 1, {
          grossSales: c(15000000),
          scDiscount: c(185700),
          pwdDiscount: c(764800),
          totalDue: c(14049500),
        }),
      ),
      saleEv(withTotals('s14-2', 2, { grossSales: c(4858700), totalDue: c(4858700) })),
    ]);
    const z = computeZReading(events, { businessDate: '2026-12-05', to: TO });
    expect(z.totals.grossSales).toBe(19858700);
    expect(z.oldGrandTotal).toBe(28729465381);
    expect(z.newGrandTotal).toBe(28749324081);
    expect(z.totals.scDiscount).toBe(185700);
    expect(z.totals.pwdDiscount).toBe(764800);
    expect(z.totals.voidAmount).toBe(0);
    expect(z.totals.netSales).toBe(18908200);
  });

  it('two consecutive Zs chain GT and counters', () => {
    const day1 = sealAll([
      init(1000000, 0, 1),
      saleEv(withTotals('a', 1, { grossSales: c(50000), totalDue: c(50000) })),
    ]);
    const first = applyZ(day1);
    const afterFirst = foldTillState(first.events);
    expect(afterFirst.grandTotal).toBe(first.z.newGrandTotal);
    expect(afterFirst.zCounter).toBe(1);
    expect(afterFirst.openBusinessDate).toBeNull();

    const more = [
      ...first.events,
      sealEvent(
        first.events[first.events.length - 1] ?? null,
        saleEv(withTotals('b', 2, { grossSales: c(70000), totalDue: c(70000) })),
      ),
    ];
    const second = applyZ(more);
    expect(first.z.zCounter).toBe(1);
    expect(second.z.zCounter).toBe(2);
    expect(second.z.oldGrandTotal).toBe(first.z.newGrandTotal);
    expect(second.z.newGrandTotal).toBe(1000000 + 50000 + 70000);
    expect(second.z.totals.grossSales).toBe(70000); // only since the previous Z
    expect(second.z.gtResetCounter).toBe(1);
  });

  it('counts events stamped before the previous Z`s `to` (clock stepped back): window is by position', () => {
    const day1 = sealAll([
      init(0, 0, 1),
      saleEv(withTotals('a', 1, { grossSales: c(50000), totalDue: c(50000) })),
    ]);
    const first = applyZ(day1); // its `to` is TO (23:59)
    const late = makeEvent(
      'sale.completed',
      { invoice: withTotals('b', 2, { grossSales: c(70000), totalDue: c(70000) }) },
      { ...env(), occurredAt: '2026-12-05T08:00:00.000+08:00' as never },
    );
    const more = [...first.events, sealEvent(first.events[first.events.length - 1] ?? null, late)];
    // Even a `to` earlier than the event must not drop it.
    const second = computeZReading(more, {
      businessDate: '2026-12-05',
      to: '2026-12-05T07:00:00.000+08:00',
    });
    expect(second.totals.grossSales).toBe(70000);
    expect(second.totals.counts.invoices).toBe(1);
    expect(second.from).toBe('2026-12-05T08:00:00.000+08:00');
    expect(second.newGrandTotal).toBe(50000 + 70000);
  });

  it('zero sales still increments zCounter and keeps GT', () => {
    const events = sealAll([init(5000, 2, 0)]);
    const z = computeZReading(events, { businessDate: '2026-12-05', to: TO });
    expect(z.zCounter).toBe(3);
    expect(z.oldGrandTotal).toBe(5000);
    expect(z.newGrandTotal).toBe(5000);
    expect(z.totals.grossSales).toBe(0);
  });

  it('training sales do not change GT', () => {
    const events = sealAll([
      init(5000),
      saleEv(withTotals('l', 1, { grossSales: c(2000), totalDue: c(2000) })),
      makeEvent('training.started', { supervisorId: 'user-2001' }, env(true)),
      saleEv(base('t1', 1, true), true),
      makeEvent('training.ended', { supervisorId: 'user-2001' }, env(true)),
    ]);
    const z = computeZReading(events, { businessDate: '2026-12-05', to: TO });
    expect(z.totals.grossSales).toBe(2000);
    expect(z.newGrandTotal).toBe(7000);
    expect(z.totals.counts.trainingEvents).toBe(3);
  });

  it('refuses to run while in training', () => {
    const events = sealAll([
      init(0),
      makeEvent('training.started', { supervisorId: 'user-2001' }, env(true)),
    ]);
    expect(() => computeZReading(events, { businessDate: '2026-12-05', to: TO })).toThrow(
      expect.objectContaining({ code: 'TRAINING_ONLY' }) as Error,
    );
  });

  it('GT prints with 12+ digits incl. decimals (C7)', () => {
    expect(formatPesos(c(99999999999999))).toBe('999,999,999,999.99');
  });
});
