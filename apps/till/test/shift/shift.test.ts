import { describe, it, expect, beforeEach, vi } from 'vitest';
import { sampleCarts, sampleMaster } from '@pos-base/core/testing';
import {
  buildInvoice,
  centavos,
  verifyChain,
  type BusinessId,
  type EventId,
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
import { closeShift, openShift, ShiftError } from '../../src/shift/shift';
import { computeZReading, type BusinessDate, type IsoTimestamp } from '../../src/core';

const ana = '1001' as UserId;
let db: TillDb;
let journal: Journal;

const mk = (): Journal =>
  createJournal(db, {
    identity: () => ({
      businessId: 'biz-1' as BusinessId,
      storeId: 'store-1' as StoreId,
      tillId: 'till-1' as TillId,
    }),
    cutoff: () => '05:00',
    now: () => new Date('2026-12-07T10:00:00.000Z'),
    newEventId: () => uuidv7() as EventId,
  });

const cashSale = (amount: number) => ({
  type: 'sale.completed' as const,
  actorId: ana,
  payload: (s: { next: (k: SeriesKind) => number }) => ({
    invoice: buildInvoice({
      cart: sampleCarts().takeOutAdoboRice,
      master: sampleMaster(),
      payments: [{ tenderTypeId: 'tender-cash', kind: 'cash', amount: centavos(amount) }],
      id: 'inv-1' as never,
      serialNo: s.next('invoice'),
      businessDate: '2026-12-07' as never,
      issuedAt: '2026-12-07T10:00:00.000Z' as never,
      cashierId: ana,
      training: false,
    }),
  }),
});

beforeEach(async () => {
  db = createTillDb(`till-${uuidv7()}`);
  clearBlockingError();
  journal = mk();
  await journal.load();
});

const rows = (): Promise<JournalEvent[]> => db.journal.orderBy('seq').toArray();

describe('openShift', () => {
  it('appends shift.opened and returns the shift id', async () => {
    const id = await openShift(centavos(200000), ana, { journal, db });
    const all = await rows();
    expect(all).toHaveLength(1);
    expect(all[0]?.type).toBe('shift.opened');
    expect(all[0]?.payload).toEqual({ shiftId: id, openingFloat: 200000 });
    expect(journal.getState().openShiftId).toBe(id);
  });

  it('refuses when a shift is already open', async () => {
    await openShift(centavos(200000), ana, { journal, db });
    await expect(openShift(centavos(100), ana, { journal, db })).rejects.toBeInstanceOf(ShiftError);
    expect(await rows()).toHaveLength(1);
  });
});

describe("openShift after the day's Z", () => {
  const NOW = new Date('2026-12-07T10:00:00.000Z'); // business date 2026-12-07
  const zDone = async (): Promise<void> => {
    await openShift(centavos(200000), ana, { journal, db });
    await closeShift(centavos(200000), ana, { journal, db });
    const z = computeZReading(await rows(), {
      businessDate: '2026-12-07' as BusinessDate,
      to: NOW.toISOString() as IsoTimestamp,
    });
    await journal.appendEvents([
      { type: 'reading.z', actorId: ana, payload: () => ({ reading: z }) },
    ]);
  };

  it('is refused for the same business date, naming the configured cut-off', async () => {
    await zDone();
    const before = (await rows()).length;
    const p = openShift(centavos(100), ana, { journal, db, now: () => NOW, cutoff: () => '05:30' });
    await expect(p).rejects.toMatchObject({
      code: 'Z_DONE_FOR_DAY',
      message: expect.stringContaining('05:30') as unknown,
    });
    expect(await rows()).toHaveLength(before);
  });

  it('is allowed the next business day', async () => {
    await zDone();
    const next = new Date('2026-12-08T10:00:00.000Z');
    await openShift(centavos(100), ana, { journal, db, now: () => next, cutoff: () => '05:30' });
    expect(journal.getState().openShiftId).not.toBeNull();
  });
});

describe('closeShift', () => {
  it('records declared vs expected and the shift X reading in one append', async () => {
    const id = await openShift(centavos(200000), ana, { journal, db });
    await journal.appendEvents([cashSale(60000)]);
    const printed: JournalEvent[] = [];
    const res = await closeShift(centavos(200000), ana, {
      journal,
      db,
      printEvent: (e) => {
        printed.push(e);
        return Promise.resolve();
      },
    });
    // expected = 2,000.00 float + 530.00 sale (core; change is netted out)
    expect(res.shiftId).toBe(id);
    expect(res.expectedCash).toBe(253000);
    expect(res.variance).toBe(-53000);
    const all = await rows();
    expect(all.map((e) => e.type)).toEqual([
      'shift.opened',
      'sale.completed',
      'shift.closed',
      'reading.x',
    ]);
    expect(all[2]?.payload).toEqual({ shiftId: id, declaredCash: 200000, expectedCash: 253000 });
    expect(res.xReadingEvent?.type).toBe('reading.x');
    expect(printed).toHaveLength(1);
    expect(journal.getState().openShiftId).toBeNull();
    expect(journal.getState().xCounter).toBe(1);
    expect(verifyChain(all)).toEqual({ ok: true });
  });

  it('variance is zero when the count matches and positive when over', async () => {
    await openShift(centavos(200000), ana, { journal, db });
    const r = await closeShift(centavos(200500), ana, { journal, db });
    expect(r.expectedCash).toBe(200000);
    expect(r.variance).toBe(500);
  });

  it('refuses when no shift is open', async () => {
    await expect(closeShift(centavos(0), ana, { journal, db })).rejects.toBeInstanceOf(ShiftError);
  });

  it('a print failure does not undo the close', async () => {
    await openShift(centavos(1000), ana, { journal, db });
    const printEvent = vi.fn().mockRejectedValue(new Error('printer off'));
    await closeShift(centavos(1000), ana, { journal, db, printEvent });
    expect(printEvent).toHaveBeenCalledOnce();
    expect(journal.getState().openShiftId).toBeNull();
  });
});

describe('journal.lastOccurredAt', () => {
  it('is null when empty, then tracks appends and load()', async () => {
    expect(journal.lastOccurredAt()).toBeNull();
    await openShift(centavos(1), ana, { journal, db });
    expect(journal.lastOccurredAt()).toBe('2026-12-07T10:00:00.000Z');
    const j2 = mk();
    await j2.load();
    expect(j2.lastOccurredAt()).toBe('2026-12-07T10:00:00.000Z');
  });
});
