import { describe, it, expect, beforeEach, vi } from 'vitest';
import { sampleCarts, sampleMaster } from '@pos-base/core/testing';
import {
  buildInvoice,
  centavos,
  computeXReading,
  formatDocumentNo,
  voidInvoice,
  type BusinessId,
  type EventId,
  type Invoice,
  type InvoiceId,
  type JournalEvent,
  type SeriesKind,
  type StoreId,
  type TillId,
  type UserId,
} from '../../src/core';
import { createTillDb, type TillDb } from '../../src/db/schema';
import { createJournal, type Journal } from '../../src/db/journal';
import { uuidv7 } from '../../src/ids';
import { clearBlockingError } from '../../src/screens/blockingError';
import { openShift } from '../../src/shift/shift';
import { ReadingError, runXReading, runXReadingFull } from '../../src/readings/readings';

const ana = '1001' as UserId;
const ben = '2001' as UserId;
let db: TillDb;
let journal: Journal;
let clock = new Date('2026-12-07T10:00:00.000Z');

const mk = (): Journal =>
  createJournal(db, {
    identity: () => ({
      businessId: 'biz-1' as BusinessId,
      storeId: 'store-1' as StoreId,
      tillId: 'till-1' as TillId,
    }),
    cutoff: () => '05:00',
    now: () => clock,
    newEventId: () => uuidv7() as EventId,
  });

let n = 0;
const sale = (cart: 'takeOutAdoboRice' | 'dineInAdoboRice', training = false) => {
  n += 1;
  return {
    type: 'sale.completed' as const,
    actorId: ana,
    payload: (s: { next: (k: SeriesKind) => number }): { invoice: Invoice } => ({
      invoice: buildInvoice({
        cart: sampleCarts()[cart],
        master: sampleMaster(),
        payments: [{ tenderTypeId: 'tender-cash', kind: 'cash', amount: centavos(100000) }],
        id: `inv-${String(n)}` as InvoiceId,
        serialNo: s.next(training ? 'training' : 'invoice'),
        businessDate: '2026-12-07' as never,
        issuedAt: '2026-12-07T10:00:00.000Z' as never,
        cashierId: ana,
        training,
      }),
    }),
  };
};

const rows = (): Promise<JournalEvent[]> => db.journal.orderBy('seq').toArray();

beforeEach(async () => {
  db = createTillDb(`till-${uuidv7()}`);
  clearBlockingError();
  clock = new Date('2026-12-07T10:00:00.000Z');
  journal = mk();
  await journal.load();
});

describe('runXReading', () => {
  it('after 2 sales and 1 void: totals are exactly core computeXReading over the same events', async () => {
    await openShift(centavos(200000), ana, { journal, db });
    await journal.appendEvents([sale('takeOutAdoboRice'), sale('dineInAdoboRice')]);
    const first = (await rows()).find((e) => e.type === 'sale.completed');
    if (first?.type !== 'sale.completed') throw new Error('no sale');
    const inv = first.payload.invoice;
    const { reversed } = voidInvoice(journal.getState(), inv, 'void-wrong-item', ben);
    await journal.appendEvents([
      {
        type: 'invoice.voided',
        actorId: ben,
        payload: (s) => {
          const slipNo = s.next('void');
          return {
            invoiceId: inv.id,
            invoiceDocumentNo: inv.documentNo,
            slipNo,
            slipDocumentNo: formatDocumentNo(
              'void',
              slipNo,
              sampleMaster().till.invoiceSerialWidth,
            ),
            reasonId: 'void-wrong-item',
            supervisorId: ben,
            reversed,
            payments: inv.payments,
          };
        },
      },
    ]);

    clock = new Date('2026-12-07T11:00:00.000Z');
    const printed: JournalEvent[] = [];
    const { reading, event } = await runXReadingFull(
      {},
      {
        actorId: ana,
        journal,
        db,
        now: () => clock,
        printEvent: async (e) => {
          printed.push(e);
        },
      },
    );
    const before = (await rows()).filter((e) => e.type !== 'reading.x');
    const expected = computeXReading(before, {
      readingNo: 1,
      to: '2026-12-07T11:00:00.000Z' as never,
    });
    expect(reading).toEqual(expected);
    expect(reading.totals.counts.invoices).toBe(2);
    expect(reading.totals.counts.voidedInvoices).toBe(1);
    expect(reading.totals.grossSales).toBeGreaterThan(0);
    // what is printed is exactly the journaled event carrying core's reading
    expect(printed).toEqual([event]);
    expect(event.type === 'reading.x' && event.payload.reading).toEqual(expected);
    expect((await rows()).at(-1)).toEqual(event);
  });

  it('running X twice gives reading numbers 1 and 2 with identical totals', async () => {
    await openShift(centavos(200000), ana, { journal, db });
    await journal.appendEvents([sale('takeOutAdoboRice')]);
    const a = await runXReading({}, { actorId: ana, journal, db, now: () => clock });
    const b = await runXReading({}, { actorId: ana, journal, db, now: () => clock });
    expect([a.readingNo, b.readingNo]).toEqual([1, 2]);
    expect(b.totals).toEqual(a.totals);
    expect(journal.getState().xCounter).toBe(2);
  });

  it('scopes to a shift when a shiftId is given', async () => {
    const shiftId = await openShift(centavos(200000), ana, { journal, db });
    await journal.appendEvents([sale('takeOutAdoboRice')]);
    const r = await runXReading({ shiftId }, { actorId: ana, journal, db, now: () => clock });
    expect(r.shiftId).toBe(shiftId);
    expect(r.totals.counts.invoices).toBe(1);
  });

  it('training sales are absent from the totals', async () => {
    await openShift(centavos(200000), ana, { journal, db });
    await journal.appendEvents([sale('takeOutAdoboRice')]);
    const live = await runXReading({}, { actorId: ana, journal, db, now: () => clock });
    await journal.appendEvents([
      { type: 'training.started', actorId: ben, payload: () => ({ supervisorId: ben }) },
      sale('dineInAdoboRice', true),
      { type: 'training.ended', actorId: ben, payload: () => ({ supervisorId: ben }) },
    ]);
    const after = await runXReading({}, { actorId: ana, journal, db, now: () => clock });
    expect(after.totals.grossSales).toBe(live.totals.grossSales);
    expect(after.totals.counts.invoices).toBe(1);
    expect(after.totals.counts.trainingEvents).toBeGreaterThan(0);
  });

  it('refuses in training mode and writes nothing', async () => {
    await journal.appendEvents([
      { type: 'training.started', actorId: ben, payload: () => ({ supervisorId: ben }) },
    ]);
    const before = (await rows()).length;
    const printEvent = vi.fn();
    await expect(runXReading({}, { actorId: ana, journal, db, printEvent })).rejects.toBeInstanceOf(
      ReadingError,
    );
    expect((await rows()).length).toBe(before);
    expect(printEvent).not.toHaveBeenCalled();
  });

  it('a print failure does not undo the reading', async () => {
    await openShift(centavos(1000), ana, { journal, db });
    const printEvent = vi.fn().mockRejectedValue(new Error('printer off'));
    const r = await runXReading({}, { actorId: ana, journal, db, printEvent });
    expect(r.readingNo).toBe(1);
    expect(journal.getState().xCounter).toBe(1);
  });
});
