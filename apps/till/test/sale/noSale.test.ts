import { describe, it, expect, beforeEach } from 'vitest';
import {
  centavos,
  type BusinessId,
  type EventId,
  type StoreId,
  type TillId,
  type UserId,
} from '../../src/core';
import { createTillDb, type TillDb } from '../../src/db/schema';
import { createJournal, type Journal } from '../../src/db/journal';
import { uuidv7 } from '../../src/ids';
import { clearBlockingError } from '../../src/screens/blockingError';
import type { PendingNoSale, PrintOutcome } from '../../src/print/printer';
import { noSale, NoSaleRefused, type NoSaleDeps } from '../../src/sale/noSale';

const ana = 'user-1001' as UserId;
const ben = 'user-2001' as UserId;
const NOW = new Date('2026-12-07T10:00:00.000Z');

let db: TillDb;
let journal: Journal;
let asked: string[];
let printed: PendingNoSale[];
let outcome: PrintOutcome;
let supervisor: UserId | null;

const deps = (over: Partial<NoSaleDeps> = {}): NoSaleDeps => ({
  actorId: ana,
  journal,
  now: () => NOW,
  newEventId: () => 'ev-fixed' as EventId,
  requireSupervisor: (r) => {
    asked.push(r);
    return Promise.resolve(supervisor === null ? null : { supervisorId: supervisor });
  },
  printNoSale: (p) => {
    printed.push(p);
    return Promise.resolve(outcome);
  },
  ...over,
});

const codeOf = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
  } catch (e) {
    if (e instanceof NoSaleRefused) return e.code;
    throw e;
  }
  return 'none';
};

const openShift = (): Promise<unknown> =>
  journal.appendEvents([
    {
      type: 'shift.opened',
      actorId: ana,
      payload: () => ({ shiftId: 'sh-1', openingFloat: centavos(100000) }),
    },
  ]);

beforeEach(async () => {
  db = createTillDb(`nosale-${uuidv7()}`);
  clearBlockingError();
  asked = [];
  printed = [];
  outcome = 'printed';
  supervisor = ben;
  journal = createJournal(db, {
    identity: () => ({
      businessId: 'biz-1' as BusinessId,
      storeId: 'store-1' as StoreId,
      tillId: 'till-1' as TillId,
    }),
    cutoff: () => '05:00',
    now: () => NOW,
    newEventId: () => uuidv7() as EventId,
  });
  await journal.load();
});

describe('noSale', () => {
  it('asks for a supervisor, fixes the payload, prints from it and reports opened', async () => {
    await openShift();
    expect(await noSale({ reason: 'count' }, deps())).toBe('opened');
    expect(asked).toHaveLength(1);
    expect(printed).toEqual([
      {
        eventId: 'ev-fixed',
        actorId: ana,
        payload: {
          reason: 'no-sale',
          supervisorId: ben,
          noSaleReason: 'count',
          slipAt: NOW.toISOString(),
        },
      },
    ]);
  });

  it('"other" carries the trimmed note and needs one (max 60 characters)', async () => {
    await openShift();
    expect(await noSale({ reason: 'other', note: '  petty cash  ' }, deps())).toBe('opened');
    expect(printed[0]?.payload.note).toBe('petty cash');
    expect(await codeOf(noSale({ reason: 'other' }, deps()))).toBe('NOTE_REQUIRED');
    expect(await codeOf(noSale({ reason: 'other', note: '   ' }, deps()))).toBe('NOTE_REQUIRED');
    expect(await codeOf(noSale({ reason: 'other', note: 'x'.repeat(61) }, deps()))).toBe(
      'NOTE_TOO_LONG',
    );
    expect(printed).toHaveLength(1);
  });

  it('a note is ignored for change and count', async () => {
    await openShift();
    await noSale({ reason: 'change', note: 'ignored' }, deps());
    expect(printed[0]?.payload).not.toHaveProperty('note');
  });

  it('is refused without an open shift, before any PIN is asked', async () => {
    expect(await codeOf(noSale({ reason: 'change' }, deps()))).toBe('NO_SHIFT');
    expect(asked).toHaveLength(0);
    expect(printed).toHaveLength(0);
  });

  it('a refused PIN / cancelled prompt prints nothing and journals nothing', async () => {
    await openShift();
    supervisor = null;
    expect(await noSale({ reason: 'change' }, deps())).toBe('cancelled');
    expect(printed).toHaveLength(0);
    expect(await db.journal.where('type').equals('drawer.opened').count()).toBe(0);
  });

  for (const o of ['failed', 'uncertain', 'queued'] as const) {
    it(`a print that ends ${o} is not-opened (the printer journals nothing)`, async () => {
      await openShift();
      outcome = o;
      expect(await noSale({ reason: 'change' }, deps())).toBe('not-opened');
      expect(await db.journal.where('type').equals('drawer.opened').count()).toBe(0);
    });
  }

  it('training: no PIN, no slip, no drawer, nothing journaled', async () => {
    await openShift();
    await journal.appendEvents([
      { type: 'training.started', actorId: ana, payload: () => ({ supervisorId: ben }) },
    ]);
    expect(await codeOf(noSale({ reason: 'change' }, deps()))).toBe('TRAINING');
    expect(asked).toHaveLength(0);
    expect(printed).toHaveLength(0);
    expect(await db.journal.where('type').equals('drawer.opened').count()).toBe(0);
  });
});
