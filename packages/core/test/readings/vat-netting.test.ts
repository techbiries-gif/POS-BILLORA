import { describe, it, expect } from 'vitest';
import { makeEvent } from '../../src/journal/factories.js';
import { type Invoice, type InvoiceTotals } from '../../src/invoice/types.js';
import { type JournalEvent } from '../../src/journal/events.js';
import { computeXReading, computeZReading } from '../../src/readings/compute.js';
import { sealAll } from '../../src/testing/index.js';
import { fixtureDay } from '../fixtures/fixture-day.js';

const TO = '2026-12-05T23:00:00.000+08:00';
const VAT_FIELDS = ['vatableSales', 'vatAmount', 'vatExemptSales', 'zeroRatedSales'] as const;

const day = fixtureDay();
const { env } = day;
const inv = (k: string): Invoice => day.invoices[k] as Invoice;

const refundOf = (invoice: Invoice, refunded: InvoiceTotals, training = false) =>
  makeEvent(
    'refund.issued',
    {
      originalInvoiceId: invoice.id,
      originalDocumentNo: invoice.documentNo,
      slipNo: 1,
      slipDocumentNo: '0000000001',
      reasonId: 'void-damaged',
      supervisorId: 'user-2001',
      lines: [{ lineId: 'L1', qty: 1 }],
      refunded,
      payments: [],
    },
    env(training),
  );
const voidOf = (invoice: Invoice, training = false) =>
  makeEvent(
    'invoice.voided',
    {
      invoiceId: invoice.id,
      invoiceDocumentNo: invoice.documentNo,
      slipNo: 1,
      slipDocumentNo: '0000000001',
      reasonId: 'void-customer-changed',
      supervisorId: 'user-2001',
      reversed: invoice.totals,
      payments: invoice.payments,
    },
    env(training),
  );
const saleOf = (invoice: Invoice) => makeEvent('sale.completed', { invoice }, env());
const head = (): JournalEvent[] =>
  fixtureDay().events.filter((e) => e.type === 'till.initialized' || e.type === 'shift.opened');
const build = (...tail: ReturnType<typeof makeEvent>[]): JournalEvent[] =>
  sealAll([...head(), ...tail]);

describe('X/Z VAT breakdown nets voids and refunds', () => {
  it('fixture day: each VAT field = sales - void - refund', () => {
    const events = fixtureDay().events;
    const refund = events.find((e) => e.type === 'refund.issued');
    if (refund?.type !== 'refund.issued') throw new Error('fixture has a refund');
    const x = computeXReading(events, { shiftId: 'sh-1', readingNo: 1, to: TO });
    for (const f of VAT_FIELDS) {
      const expected =
        inv('inv-1').totals[f] +
        inv('inv-2').totals[f] +
        inv('inv-3').totals[f] -
        inv('inv-3').totals[f] -
        refund.payload.refunded[f];
      expect(x.totals[f], f).toBe(expected);
    }
  });

  it('a full refund makes the sale contribute 0 to every VAT field', () => {
    const a = inv('inv-1');
    const events = build(saleOf(a), refundOf(a, a.totals));
    const x = computeXReading(events, { shiftId: 'sh-1', readingNo: 1, to: TO });
    for (const f of VAT_FIELDS) expect(x.totals[f], f).toBe(0);
  });

  it('a void removes the whole invoice from the VAT fields', () => {
    const a = inv('inv-1');
    const b = inv('inv-2');
    const events = build(saleOf(a), saleOf(b), voidOf(a));
    const x = computeXReading(events, { shiftId: 'sh-1', readingNo: 1, to: TO });
    for (const f of VAT_FIELDS) expect(x.totals[f], f).toBe(b.totals[f]);
  });

  it('training voids and refunds are ignored', () => {
    const a = inv('inv-1');
    const events = build(saleOf(a), voidOf(a, true), refundOf(a, a.totals, true));
    const x = computeXReading(events, { shiftId: 'sh-1', readingNo: 1, to: TO });
    for (const f of VAT_FIELDS) expect(x.totals[f], f).toBe(a.totals[f]);
  });

  it('X and Z agree, and the grand total still grows by gross sales', () => {
    const events = fixtureDay().events;
    const x = computeXReading(events, { readingNo: 1, to: TO });
    const z = computeZReading(events, { businessDate: '2026-12-05', to: TO });
    for (const f of VAT_FIELDS) expect(z.totals[f], f).toBe(x.totals[f]);
    expect(z.newGrandTotal - z.oldGrandTotal).toBe(x.totals.grossSales);
  });
});
