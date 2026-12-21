import { describe, it, expect } from 'vitest';
import { centavos } from '../../src/money/centavos.js';
import { makeEvent } from '../../src/journal/factories.js';
import { foldTillState } from '../../src/journal/till-state.js';
import { type Invoice } from '../../src/invoice/types.js';
import { type JournalEvent } from '../../src/journal/events.js';
import { computeShiftCash, computeXReading, windowEvents } from '../../src/readings/compute.js';
import { sealAll } from '../../src/testing/index.js';
import { fixtureDay } from '../fixtures/fixture-day.js';

const c = centavos;
const day = fixtureDay();
const { env } = day;
const inv1 = day.invoices['inv-1'] as Invoice;
const build = (): JournalEvent[] => fixtureDay().events;

const TO = '2026-12-05T23:00:00.000+08:00';

describe('computeXReading fixture day', () => {
  const events = build();
  const r = computeXReading(events, { shiftId: 'sh-1', readingNo: 7, to: TO });

  it('header fields', () => {
    expect(r.readingNo).toBe(7);
    expect(r.tillId).toBe('till-1');
    expect(r.shiftId).toBe('sh-1');
    expect(r.to).toBe(TO);
    expect(r.businessDate).toBe('2026-12-05');
    expect(r.from).toBe(events[1]?.occurredAt);
  });

  it('exact totals; training sales never appear', () => {
    // net = 187000 - 10715 - 17857 - 0 - 27000 - 5500 + 5357 + 642 = 131927
    expect(r.totals).toEqual({
      grossSales: 187000, // 60000 + 100000 + 27000
      scPwdVatRemoved: 10715,
      scDiscount: 17857,
      pwdDiscount: 0,
      voidAmount: 27000,
      refundAmount: 5500,
      serviceCharge: 5357,
      serviceChargeVat: 642,
      netSales: 131927,
      // VAT lines net the void (sale 3) and the refund (5500 of sale 1):
      vatableSales: 49107, // 53571 + 0 + 21428 - 21428 (void) - 4464 (refund)
      vatAmount: 5893, // 6429 + 0 + 2572 - 2572 - 536
      vatExemptSales: 89285, // 89285 (SC base) + 3000 (MINERAL) - 3000 (void)
      zeroRatedSales: 0,
      byTender: [
        { tenderTypeId: 'tender-cash', name: 'tender-cash', count: 2, amount: 137427 }, // 65999 + 71428
        { tenderTypeId: 'tender-gcash', name: 'tender-gcash', count: 1, amount: 27000 },
      ],
      bySalesCategory: [
        { salesCategoryId: 'cat-dine-in', name: 'DINE IN', count: 1, amount: 65999 },
        { salesCategoryId: 'cat-take-out', name: 'TAKE OUT', count: 2, amount: 98428 }, // 71428 + 27000
      ],
      counts: {
        invoices: 3,
        voidedInvoices: 1,
        lineVoids: 0,
        refunds: 1,
        reprints: 1,
        drawerOpens: 1,
        diners: 4, // 2 + 1 + 1, training diners excluded
        scTxns: 1,
        pwdTxns: 0,
        trainingEvents: 4, // 2 sales + started + ended
      },
      firstInvoice: '0000000001',
      lastInvoice: '0000000003',
      firstVoidSlip: '0000000001',
      lastVoidSlip: '0000000001',
      firstRefundSlip: '0000000001',
      lastRefundSlip: '0000000001',
    });
  });

  it('invoice range excludes T- numbers', () => {
    expect(r.totals.lastInvoice?.startsWith('T-')).toBe(false);
  });

  it('breakdowns sum to net-of-change payments', () => {
    const byTender = r.totals.byTender.reduce((a, t) => a + t.amount, 0);
    const byCat = r.totals.bySalesCategory.reduce((a, t) => a + t.amount, 0);
    expect(byTender).toBe(164427); // 65999 + 71428 + 27000
    expect(byCat).toBe(byTender);
  });

  it('without a shift: window is everything since the last Z', () => {
    const all = computeXReading(events, { readingNo: 1, to: TO });
    expect(all.shiftId).toBeUndefined();
    expect('shiftId' in all).toBe(false);
    expect(all.totals).toEqual(r.totals);
  });

  it('is pure: TillState and events unchanged', () => {
    const snapshot = structuredClone(events);
    const before = foldTillState(events);
    computeXReading(events, { shiftId: 'sh-1', readingNo: 8, to: TO });
    expect(foldTillState(events)).toEqual(before);
    expect(events).toEqual(snapshot);
  });

  it('does not cut by time: `to` is printed metadata only', () => {
    const early = computeXReading(events, {
      readingNo: 1,
      to: events[2]?.occurredAt ?? TO,
    });
    expect(early.totals).toEqual(r.totals);
    expect(early.to).toBe(events[2]?.occurredAt ?? TO);
  });

  it('windowEvents honours shift close and last Z', () => {
    const w = windowEvents(events, { shiftId: 'sh-1' });
    expect(w.length).toBe(events.length - 1); // drops till.initialized only
    expect(windowEvents(events, { shiftId: 'nope' })).toEqual([]);
  });
});

describe('drawer opens', () => {
  it('counts every reason (sale, void, refund, no-sale)', () => {
    const events = sealAll([
      makeEvent('shift.opened', { shiftId: 'sh-9', openingFloat: c(200000) }, env()),
      makeEvent('drawer.opened', { reason: 'sale' }, env()),
      makeEvent('drawer.opened', { reason: 'void', supervisorId: 'user-2001' }, env()),
      makeEvent('drawer.opened', { reason: 'refund', supervisorId: 'user-2001' }, env()),
      makeEvent('drawer.opened', { reason: 'no-sale', supervisorId: 'user-2001' }, env()),
    ]);
    const r = computeXReading(events, { shiftId: 'sh-9', readingNo: 1, to: TO });
    expect(r.totals.counts.drawerOpens).toBe(4);
  });
  it('counts a cashier-confirmed open (evidence: cashier) like any other', () => {
    const events = sealAll([
      makeEvent('shift.opened', { shiftId: 'sh-9', openingFloat: c(200000) }, env()),
      makeEvent('drawer.opened', { reason: 'sale', evidence: 'cashier' }, env()),
      makeEvent('drawer.opened', { reason: 'sale', evidence: 'printer' }, env()),
      makeEvent('drawer.opened', { reason: 'sale' }, env()),
    ]);
    const r = computeXReading(events, { shiftId: 'sh-9', readingNo: 1, to: TO });
    expect(r.totals.counts.drawerOpens).toBe(3);
  });
});

describe('computeShiftCash', () => {
  it('float 2000 + one cash sale of 659.99 paid with 700 (change 40.01)', () => {
    // Round 5: service charge is VATable, so the DINE IN sale totals 659.99 and change is 40.01.
    expect(inv1.change).toBe(4001);
    const cashOnly = sealAll([
      makeEvent('shift.opened', { shiftId: 'sh-9', openingFloat: c(200000) }, env()),
      makeEvent('sale.completed', { invoice: inv1 }, env()),
    ]);
    expect(computeShiftCash(cashOnly, 'sh-9')).toEqual({
      openingFloat: 200000,
      cashIn: 65999, // 70000 - 4001
      cashOut: 0,
      expectedCash: 265999,
    });
  });

  it('fixture shift: refunds of cash go out, GCash void does not', () => {
    expect(computeShiftCash(build(), 'sh-1')).toEqual({
      openingFloat: 200000,
      cashIn: 137427, // 65999 + 71428
      cashOut: 5500, // cash refund; the void was GCash
      expectedCash: 331927, // 200000 + 137427 - 5500
    });
  });
});
