import { describe, it, expect, beforeEach, vi } from 'vitest';
import { sampleCarts, sampleMaster } from '@pos-base/core/testing';
import {
  buildInvoice,
  centavos,
  computeZReading,
  foldTillState,
  printDocFor,
  renderText,
  type BusinessDate,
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
import { closeShift, openShift } from '../../src/shift/shift';
import { sellingGate } from '../../src/shift/businessDay';
import { ReadingError, runZReading, runZReadingFull } from '../../src/readings/readings';

const ana = '1001' as UserId;
const ben = '2001' as UserId;
const DAY = '2026-12-05' as BusinessDate;
const master = sampleMaster();
let db: TillDb;
let journal: Journal;
let clock = new Date('2026-12-05T10:00:00.000Z');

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
const sale = (cart: 'takeOutAdoboRice' | 'dineInAdoboRice') => {
  n += 1;
  return {
    type: 'sale.completed' as const,
    actorId: ana,
    payload: (s: { next: (k: SeriesKind) => number }): { invoice: Invoice } => ({
      invoice: buildInvoice({
        cart: sampleCarts()[cart],
        master,
        payments: [{ tenderTypeId: 'tender-cash', kind: 'cash', amount: centavos(100000) }],
        id: `inv-${String(n)}` as InvoiceId,
        serialNo: s.next('invoice'),
        businessDate: DAY,
        issuedAt: '2026-12-05T10:00:00.000Z' as never,
        cashierId: ana,
        training: false,
      }),
    }),
  };
};

const rows = (): Promise<JournalEvent[]> => db.journal.orderBy('seq').toArray();
const supervisor = vi.fn();
const baseDeps = () => ({
  actorId: ana,
  journal,
  db,
  now: () => clock,
  requireSupervisor: supervisor,
});

/** One day of sales with the shift closed, ready for Z. */
const sellAndClose = async (): Promise<void> => {
  await openShift(centavos(200000), ana, { journal, db });
  await journal.appendEvents([sale('takeOutAdoboRice'), sale('dineInAdoboRice')]);
  await closeShift(centavos(200000), ana, { journal, db });
};

beforeEach(async () => {
  db = createTillDb(`till-${uuidv7()}`);
  clearBlockingError();
  clock = new Date('2026-12-05T10:00:00.000Z');
  supervisor.mockReset();
  supervisor.mockResolvedValue({ supervisorId: ben });
  journal = mk();
  await journal.load();
});

describe('runZReading', () => {
  it('Z counter = prev + 1, reset counter carried, new GT = old GT + gross, all from core', async () => {
    await journal.appendEvents([
      {
        type: 'till.initialized',
        actorId: ben,
        payload: () => ({
          gtCarriedForward: centavos(5000000),
          zCounterCarriedForward: 4,
          gtResetCounter: 1,
          nextSerials: { invoice: 1, void: 1, refund: 1, training: 1 },
        }),
      },
    ]);
    await sellAndClose();
    const printed: JournalEvent[] = [];
    const { reading, event } = await runZReadingFull(DAY, {
      ...baseDeps(),
      printEvent: async (e) => {
        printed.push(e);
      },
    });
    const before = (await rows()).filter((e) => e.type !== 'reading.z');
    const expected = computeZReading(before, { businessDate: DAY, to: reading.to });
    expect(reading).toEqual(expected);
    expect(reading.zCounter).toBe(5);
    expect(reading.gtResetCounter).toBe(1);
    expect(reading.oldGrandTotal).toBe(5000000);
    expect(reading.newGrandTotal).toBe(expected.newGrandTotal);
    expect(reading.totals.grossSales).toBeGreaterThan(0);
    expect(printed).toEqual([event]);
    expect((await rows()).at(-1)).toEqual(event);
    const state = journal.getState();
    expect([state.zCounter, state.grandTotal, state.lastZBusinessDate]).toEqual([
      5,
      reading.newGrandTotal,
      DAY,
    ]);
    // both counters are printed
    const doc = printDocFor(event, { master, invoiceById: () => undefined }, { reprint: false });
    const text = renderText(doc, { width: 48 }).join('\n');
    expect(text).toContain('Z Counter 5');
    expect(text).toContain('Reset Counter 1');
    expect(text).toContain('Old Grand Total');
    expect(text).toContain('New Grand Total');
  });

  it('refuses a second Z for the same business day', async () => {
    await sellAndClose();
    await runZReading(DAY, baseDeps());
    const count = (await rows()).length;
    const err = await runZReading(DAY, baseDeps()).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ReadingError);
    expect((err as ReadingError).code).toBe('Z_DONE');
    expect((err as ReadingError).message).toBe('The Z reading for 2026-12-05 is already done');
    expect((await rows()).length).toBe(count);
  });

  it('refuses while a shift is open', async () => {
    await openShift(centavos(200000), ana, { journal, db });
    await journal.appendEvents([sale('takeOutAdoboRice')]);
    const before = (await rows()).length;
    const err = await runZReading(DAY, baseDeps()).catch((e: unknown) => e);
    expect((err as ReadingError).code).toBe('SHIFT_OPEN');
    expect((err as ReadingError).message).toBe('Close the open shift first');
    expect((await rows()).length).toBe(before);
    expect(supervisor).not.toHaveBeenCalled();
  });

  it('refuses while the till clock is behind the last journal event, and writes nothing', async () => {
    await sellAndClose(); // last event stamped 10:00Z
    clock = new Date('2026-12-05T09:00:00.000Z'); // clock stepped back an hour
    const before = (await rows()).length;
    const err = await runZReading(DAY, baseDeps()).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ReadingError);
    expect((err as ReadingError).code).toBe('CLOCK_BEHIND');
    expect((err as ReadingError).message).toContain('The till clock is behind the last sale');
    expect((err as ReadingError).message).toContain('Fix the date and time before the Z reading.');
    expect((await rows()).length).toBe(before);
    expect(supervisor).not.toHaveBeenCalled();
  });

  it('refuses in training mode', async () => {
    await journal.appendEvents([
      { type: 'training.started', actorId: ben, payload: () => ({ supervisorId: ben }) },
    ]);
    const before = (await rows()).length;
    const err = await runZReading(DAY, baseDeps()).catch((e: unknown) => e);
    expect((err as ReadingError).code).toBe('TRAINING_MODE');
    expect((await rows()).length).toBe(before);
  });

  it('writes nothing and prints nothing when the supervisor cancels', async () => {
    await sellAndClose();
    supervisor.mockResolvedValue(null);
    const printEvent = vi.fn();
    const before = (await rows()).length;
    const err = await runZReading(DAY, { ...baseDeps(), printEvent }).catch((e: unknown) => e);
    expect((err as ReadingError).code).toBe('CANCELLED');
    expect((await rows()).length).toBe(before);
    expect(printEvent).not.toHaveBeenCalled();
    expect(supervisor).toHaveBeenCalledWith('Run the Z reading for 2026-12-05');
  });

  it('counts an event journaled while the PIN dialog is open (the Z is computed after approval)', async () => {
    await sellAndClose();
    const baseline = computeZReading(await rows(), {
      businessDate: DAY,
      to: '2026-12-05T10:00:00.000Z' as never,
    });
    supervisor.mockImplementation(async () => {
      await journal.appendEvents([sale('takeOutAdoboRice')]); // a late sale lands during the prompt
      return { supervisorId: ben };
    });
    const { reading } = await runZReadingFull(DAY, baseDeps());
    const all = await rows();
    const before = all.filter((e) => e.type !== 'reading.z');
    expect(reading).toEqual(computeZReading(before, { businessDate: DAY, to: reading.to }));
    expect(reading.totals.grossSales).toBeGreaterThan(baseline.totals.grossSales);
    expect(all.at(-1)?.type).toBe('reading.z');
  });

  it('refuses after approval, journaling nothing, when a shift was opened during the prompt', async () => {
    await sellAndClose();
    supervisor.mockImplementation(async () => {
      await openShift(centavos(200000), ana, { journal, db });
      return { supervisorId: ben };
    });
    const err = await runZReading(DAY, baseDeps()).catch((e: unknown) => e);
    expect((err as ReadingError).code).toBe('SHIFT_OPEN');
    expect((await rows()).some((e) => e.type === 'reading.z')).toBe(false);
  });

  it('standalone: the Z is journaled with an outbox row (to be forwarded) even if printing fails', async () => {
    await sellAndClose();
    const printEvent = vi.fn().mockRejectedValue(new Error('hub down'));
    const { event } = await runZReadingFull(DAY, { ...baseDeps(), printEvent });
    expect(printEvent).toHaveBeenCalledWith(event, { actorId: ana });
    const outbox = await db.outbox.toArray();
    expect(outbox.some((o) => o.eventId === event.eventId)).toBe(true);
  });

  it('the gate stays z-pending the next morning until the Z, then opens the new day', async () => {
    await sellAndClose();
    const now = new Date('2026-12-06T06:00:00.000+08:00');
    const gate = (): ReturnType<typeof sellingGate> =>
      sellingGate(now, {
        state: journal.getState(),
        master,
        lastAt: journal.lastOccurredAt(),
      });
    expect(gate()).toEqual({ ok: false, reason: 'z-pending', day: DAY });
    await runZReading(DAY, baseDeps());
    expect(gate()).toEqual({ ok: true, businessDate: '2026-12-06' });
    expect(foldTillState(await rows()).zCounter).toBe(1);
  });
});
