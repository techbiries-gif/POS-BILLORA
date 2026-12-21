import { describe, it, expect } from 'vitest';
import {
  CoreError,
  computeXReading,
  computeZReading,
  makeEvent,
  renderBytes,
  type Invoice,
  type JournalEvent,
} from '../../src/index.js';
import { sealEvent } from '../../src/journal/chain.js';
import { salesInvoiceDoc } from '../../src/receipts/sales-invoice.js';
import { adjustmentSlipDoc } from '../../src/receipts/adjustment-slip.js';
import { readingReportDoc } from '../../src/receipts/reading-report.js';
import { printDocFor } from '../../src/receipts/print-doc-for.js';
import { sampleMaster } from '../../src/testing/index.js';
import { fixtureDay } from '../fixtures/fixture-day.js';

const master = sampleMaster();
const { events, invoices, env } = fixtureDay();
const ctx = { master, invoiceById: (id: string): Invoice | undefined => invoices[id] };
const at = (seq: number): JournalEvent => events[seq - 1] as JournalEvent;
const TO = '2026-12-05T23:00:00.000+08:00';

// The fixture day plus an X and a Z reading.
const xr = computeXReading(events, { readingNo: 1, to: TO });
const withX = sealEvent(events[events.length - 1] as JournalEvent, {
  ...makeEvent('reading.x', { reading: xr }, env()),
});
const zr = computeZReading([...events, withX], { businessDate: '2026-12-05', to: TO });
const withZ = sealEvent(withX, { ...makeEvent('reading.z', { reading: zr }, env()) });

describe('printDocFor', () => {
  it('sale.completed equals salesInvoiceDoc', () => {
    const e = at(3);
    if (e.type !== 'sale.completed') throw new Error('fixture');
    expect(printDocFor(e, ctx, { reprint: true })).toEqual(
      salesInvoiceDoc(e.payload.invoice, master, { reprint: true }),
    );
  });

  it('invoice.voided and refund.issued equal adjustmentSlipDoc with the original', () => {
    const v = at(6);
    const r = at(7);
    if (v.type !== 'invoice.voided' || r.type !== 'refund.issued') throw new Error('fixture');
    expect(printDocFor(v, ctx, { reprint: false })).toEqual(
      adjustmentSlipDoc(v, invoices['inv-3'] as Invoice, master, { reprint: false }),
    );
    expect(printDocFor(r, ctx, { reprint: true })).toEqual(
      adjustmentSlipDoc(r, invoices['inv-1'] as Invoice, master, { reprint: true }),
    );
  });

  it('reading.x and reading.z equal readingReportDoc', () => {
    expect(printDocFor(withX, ctx, { reprint: false })).toEqual(
      readingReportDoc(xr, master, { reprint: false }),
    );
    expect(printDocFor(withZ, ctx, { reprint: true })).toEqual(
      readingReportDoc(zr, master, { reprint: true }),
    );
  });

  it('drawer.opened is a single drawer block, also with kickDrawer', () => {
    const e = at(9);
    expect(printDocFor(e, ctx, { reprint: false })).toEqual([{ kind: 'drawer' }]);
    expect(printDocFor(e, ctx, { reprint: false, kickDrawer: true })).toEqual([{ kind: 'drawer' }]);
  });

  it('kickDrawer adds exactly one drawer block after the cut', () => {
    const e = at(3);
    const plain = printDocFor(e, ctx, { reprint: false });
    const kick = printDocFor(e, ctx, { reprint: false, kickDrawer: true });
    expect(plain.some((b) => b.kind === 'drawer')).toBe(false);
    expect(kick).toEqual([...plain, { kind: 'drawer' }]);
    expect(kick[kick.length - 2]).toEqual({ kind: 'cut' });
  });

  it('shift.opened throws NOT_PRINTABLE', () => {
    expect(() => printDocFor(at(2), ctx, { reprint: false })).toThrowError(CoreError);
    try {
      printDocFor(at(2), ctx, { reprint: false });
    } catch (err) {
      expect((err as CoreError).code).toBe('NOT_PRINTABLE');
    }
  });

  it('missing original invoice throws NOT_PRINTABLE', () => {
    const none = { master, invoiceById: (): Invoice | undefined => undefined };
    try {
      printDocFor(at(6), none, { reprint: false });
      throw new Error('should throw');
    } catch (err) {
      expect((err as CoreError).code).toBe('NOT_PRINTABLE');
      expect((err as CoreError).message).toBe('original invoice not found');
    }
  });

  it('every printable fixture event renders to bytes at 48 columns', () => {
    const printable = [...events, withX, withZ].filter((e) =>
      [
        'sale.completed',
        'invoice.voided',
        'refund.issued',
        'reading.x',
        'reading.z',
        'drawer.opened',
      ].includes(e.type),
    );
    expect(printable.length).toBe(10);
    for (const e of printable) {
      const bytes = renderBytes(printDocFor(e, ctx, { reprint: false }), { width: 48 });
      expect(bytes.length).toBeGreaterThan(0);
    }
  });
});
