import { describe, it, expect, beforeEach } from 'vitest';
import {
  buildInvoice,
  centavos,
  validateEvent,
  verifyChain,
  type BusinessId,
  type EventId,
  type JournalEvent,
  type SeriesKind,
  type StoreId,
  type TillId,
  type UserId,
} from '../../src/core';
import { sampleMaster, sampleCarts } from '@pos-base/core/testing';
import { createTillDb, type TillDb } from '../../src/db/schema';
import { createJournal, JournalWriteError, type Journal } from '../../src/db/journal';
import { uuidv7 } from '../../src/ids';
import { clearBlockingError, getBlockingError } from '../../src/screens/blockingError';

const ana = '1001' as UserId;
let db: TillDb;
let journal: Journal;
let n = 0;

const deps = () => ({
  identity: () => ({
    businessId: 'biz-1' as BusinessId,
    storeId: 'store-1' as StoreId,
    tillId: 'till-1' as TillId,
  }),
  cutoff: () => '05:00',
  now: () => new Date('2026-12-07T10:00:00.000Z'),
  newEventId: () => uuidv7() as EventId,
});

const saleDraft = () => ({
  type: 'sale.completed' as const,
  actorId: ana,
  payload: (s: { next: (k: SeriesKind) => number }) => ({
    invoice: buildInvoice({
      cart: sampleCarts().takeOutAdoboRice,
      master: sampleMaster(),
      payments: [{ tenderTypeId: 'tender-cash', kind: 'cash', amount: centavos(60000) }],
      id: `inv-${String(++n)}` as never,
      serialNo: s.next('invoice'),
      businessDate: '2026-12-07' as never,
      issuedAt: '2026-12-07T10:00:00.000Z' as never,
      cashierId: ana,
      training: false,
    }),
  }),
});

const serialOf = (e: JournalEvent | undefined): number =>
  e?.type === 'sale.completed' ? e.payload.invoice.serialNo : 0;

const allRows = (): Promise<JournalEvent[]> => db.journal.orderBy('seq').toArray();

beforeEach(async () => {
  db = createTillDb(`till-${uuidv7()}`);
  clearBlockingError();
  n = 0;
  journal = createJournal(db, deps());
  await journal.load();
});

describe('appendEvents', () => {
  it('allocates consecutive serials and chains hashes', async () => {
    const [a] = await journal.appendEvents([saleDraft()]);
    const [b] = await journal.appendEvents([saleDraft()]);
    if (a === undefined || b === undefined) throw new Error('missing');
    expect([serialOf(a), serialOf(b)]).toEqual([1, 2]);
    expect([a.seq, b.seq]).toEqual([1, 2]);
    expect(b.prevHash).toBe(a.hash);
    expect(journal.getState().lastSeq).toBe(2);
    expect(journal.getState().nextSerial.invoice).toBe(3);
  });

  it('gives consecutive serials to several drafts in one call', async () => {
    const evs = await journal.appendEvents([saleDraft(), saleDraft()]);
    expect(evs.map(serialOf)).toEqual([1, 2]);
  });

  it('20 concurrent calls give serials 1..20 without gaps or duplicates', async () => {
    const results = await Promise.all(
      Array.from({ length: 20 }, () => journal.appendEvents([saleDraft()])),
    );
    const serials = results.map((r) => serialOf(r[0])).sort((x, y) => x - y);
    expect(serials).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
    expect(verifyChain(await allRows())).toEqual({ ok: true });
  });

  it('shift.opened consumes a seq but no serial', async () => {
    const [e] = await journal.appendEvents([
      {
        type: 'shift.opened',
        actorId: ana,
        payload: () => ({ shiftId: 's1', openingFloat: centavos(500000) }),
      },
    ]);
    expect(e?.seq).toBe(1);
    expect(journal.getState().nextSerial.invoice).toBe(1);
    expect(journal.getState().openShiftId).toBe('s1');
  });

  it('every stored event passes validateEvent and the chain verifies', async () => {
    await journal.appendEvents([saleDraft()]);
    await journal.appendEvents([saleDraft()]);
    const rows = await allRows();
    for (const r of rows) expect(validateEvent(r).ok).toBe(true);
    expect(verifyChain(rows)).toEqual({ ok: true });
    expect(await db.outbox.count()).toBe(2);
    const ob = await db.outbox.toArray();
    expect(ob[0]).toMatchObject({ seq: 1, attempts: 0, lastError: null });
  });

  it('accepts training toggle events', async () => {
    const [t] = await journal.appendEvents([
      { type: 'training.started', actorId: ana, payload: () => ({}) as never },
    ]);
    expect(t?.type).toBe('training.started');
    expect(journal.getState().inTraining).toBe(true);
  });

  it('a core rejection aborts the whole call and writes nothing', async () => {
    await expect(
      journal.appendEvents([
        saleDraft(),
        { type: 'training.ended', actorId: ana, payload: () => ({}) as never },
      ]),
    ).rejects.toMatchObject({ code: 'NOT_IN_TRAINING' });
    expect(await db.journal.count()).toBe(0);
    expect(journal.getState().lastSeq).toBe(0);
  });

  it('write failure: nothing partial, state unchanged, JournalWriteError, blocking error raised', async () => {
    await journal.appendEvents([saleDraft()]);
    const before = journal.getState();
    db.journal.hook('creating', () => {
      throw new Error('QuotaExceededError');
    });
    await expect(journal.appendEvents([saleDraft()])).rejects.toBeInstanceOf(JournalWriteError);
    expect(await db.journal.count()).toBe(1);
    expect(await db.outbox.count()).toBe(1);
    expect(journal.getState()).toBe(before);
    expect(getBlockingError()?.message).toMatch(/NOT completed/);
  });

  it('write failure on outbox rolls back the journal row too', async () => {
    db.outbox.hook('creating', () => {
      throw new Error('boom');
    });
    await expect(journal.appendEvents([saleDraft()])).rejects.toBeInstanceOf(JournalWriteError);
    expect(await db.journal.count()).toBe(0);
    expect(journal.getState().lastSeq).toBe(0);
  });

  it('refolds when the stored journal moved ahead of memory', async () => {
    const other = createJournal(db, deps());
    await other.load();
    await other.appendEvents([saleDraft()]);
    const [e] = await journal.appendEvents([saleDraft()]);
    expect(e?.seq).toBe(2);
    expect(serialOf(e)).toBe(2);
  });
});

describe('verifyJournalAtBoot', () => {
  it('passes on a clean journal', async () => {
    await journal.appendEvents([saleDraft()]);
    await expect(journal.verifyJournalAtBoot()).resolves.toBeUndefined();
    expect(getBlockingError()).toBeNull();
  });
  it('raises the blocking error on a tampered journal', async () => {
    await journal.appendEvents([saleDraft(), saleDraft()]);
    await db.journal.update(1, { actorId: 'x' });
    await expect(journal.verifyJournalAtBoot()).rejects.toThrow();
    expect(getBlockingError()?.message).toBe('Journal integrity check failed — call support');
  });
});

describe('schema', () => {
  it('has no counters table', () => {
    expect(db.tables.map((t) => t.name).sort()).toEqual(
      ['device', 'drafts', 'journal', 'master', 'outbox', 'printQueue'].sort(),
    );
  });
});
