import { describe, it, expect, beforeEach, vi } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'fs';
import { join } from 'path';
import {
  buildInvoice,
  centavos,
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
import { createJournal, type Journal } from '../../src/db/journal';
import { uuidv7 } from '../../src/ids';
import { createConnectivity, type Connectivity } from '../../src/sync/connectivity';
import { HubError, HubUnreachable, type HubClient } from '../../src/sync/hubClient';
import { createOutbox, type Outbox } from '../../src/sync/outbox';
import type { EventsResponse, TillCursor } from '../../src/contracts';
import { clearBlockingError, getBlockingError } from '../../src/screens/blockingError';

const ana = '1001' as UserId;
let db: TillDb;
let journal: Journal;
let n = 0;
let dbN = 0;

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

const cursor = (missing: number[] = []): TillCursor => ({
  hubContiguousSeq: 0,
  cloudAckedSeq: 0,
  missing,
});

interface FakeClient {
  sent: JournalEvent[][];
}

function fakeClient(
  handler: (events: JournalEvent[]) => EventsResponse | Error,
): HubClient & FakeClient {
  const sent: JournalEvent[][] = [];
  const c = {
    origin: 'http://hub',
    sent,
    postEvents: (events: JournalEvent[]) => {
      sent.push(events);
      const r = handler(events);
      return r instanceof Error ? Promise.reject(r) : Promise.resolve(r);
    },
  };
  return c as unknown as HubClient & FakeClient;
}

const ackAll = (events: JournalEvent[], missing: number[] = []): EventsResponse => ({
  results: events.map((e) => ({ eventId: e.eventId, status: 'stored' as const })),
  cursor: cursor(missing),
});

let conn: Connectivity;
const make = (client: HubClient | null): Outbox =>
  createOutbox({
    db,
    client: () => client,
    connectivity: conn,
    journalSubscribe: journal.subscribe,
  });
const rows = () => db.outbox.orderBy('seq').toArray();
const journalRows = () => db.journal.orderBy('seq').toArray();

beforeEach(async () => {
  dbN += 1;
  db = createTillDb(`outbox-test-${String(dbN)}`);
  journal = createJournal(db, {
    identity: () => ({
      businessId: 'biz-1' as BusinessId,
      storeId: 'store-1' as StoreId,
      tillId: 'till-1' as TillId,
    }),
    cutoff: () => '05:00',
    now: () => new Date('2026-12-07T10:00:00.000Z'),
    newEventId: () => uuidv7() as EventId,
  });
  await journal.load();
  conn = createConnectivity();
  clearBlockingError();
  await journal.appendEvents([saleDraft(), saleDraft(), saleDraft()]);
});

describe('outbox runOnce', () => {
  it('hub acks 2 of 3: one row remains and is resent next cycle', async () => {
    let first = true;
    const client = fakeClient((evs) => {
      if (first) {
        first = false;
        return {
          results: evs.slice(0, 2).map((e) => ({ eventId: e.eventId, status: 'stored' as const })),
          cursor: cursor(),
        };
      }
      return ackAll(evs);
    });
    const ob = make(client);
    const r1 = await ob.runOnce();
    expect(r1.status).toBe('partial');
    expect((await rows()).map((r) => r.seq)).toEqual([3]);
    await ob.runOnce();
    expect(client.sent[1]?.map((e) => e.seq)).toEqual([3]);
    expect(await ob.count()).toBe(0);
    expect(await db.journal.count()).toBe(3);
  });

  it('duplicate ack for already-deleted eventIds is a no-op', async () => {
    const client = fakeClient((evs) => ({
      results: [
        ...evs.map((e) => ({ eventId: e.eventId, status: 'duplicate' as const })),
        { eventId: 'ghost-event' as EventId, status: 'stored' as const },
      ],
      cursor: cursor(),
    }));
    const ob = make(client);
    await db.outbox.delete(2);
    const r = await ob.runOnce();
    expect(r.status).toBe('drained');
    expect(await ob.count()).toBe(0);
    expect(await db.journal.count()).toBe(3);
  });

  it('hub unreachable: rows remain, attempts increment', async () => {
    const ob = make(fakeClient(() => new HubUnreachable()));
    const r = await ob.runOnce();
    expect(r.status).toBe('failed');
    const rs = await rows();
    expect(rs).toHaveLength(3);
    expect(rs.every((x) => x.attempts === 1 && x.lastError !== null)).toBe(true);
    await ob.runOnce();
    expect((await rows()).every((x) => x.attempts === 2)).toBe(true);
  });

  it('sends rows in seq order', async () => {
    const client = fakeClient((evs) => ackAll(evs));
    const real = await journalRows();
    await db.outbox.clear();
    await db.outbox.bulkAdd(
      [real[2], real[0], real[1]].flatMap((e) =>
        e === undefined ? [] : [{ seq: e.seq, eventId: e.eventId, attempts: 0, lastError: null }],
      ),
    );
    await make(client).runOnce();
    expect(client.sent[0]?.map((e) => e.seq)).toEqual([1, 2, 3]);
  });

  it('cursor.missing = [3]: seq 3 is re-read from the journal and resent', async () => {
    let call = 0;
    const client = fakeClient((evs) => {
      call += 1;
      return ackAll(evs, call === 1 ? [3] : []);
    });
    const ob = make(client);
    await ob.runOnce();
    expect(await ob.count()).toBe(0);
    const r2 = await ob.runOnce();
    expect(client.sent[1]?.map((e) => e.seq)).toEqual([3]);
    expect(client.sent[1]?.[0]).toEqual(await db.journal.get(3));
    expect(r2.status).toBe('drained');
    expect(await ob.count()).toBe(0);
    expect(await db.journal.count()).toBe(3);
  });

  it('409 seq_conflict stops, raises the blocking error, never deletes', async () => {
    const all = await journalRows();
    const client = fakeClient(
      () => new HubError(409, { error: 'seq_conflict', eventId: all[1]?.eventId }),
    );
    const ob = make(client);
    const r = await ob.runOnce();
    expect(r.status).toBe('blocked');
    expect(getBlockingError()?.message).toBe(
      'Hub has a different record for event 2 — call support',
    );
    expect(await ob.count()).toBe(3);
    await ob.runOnce();
    expect(client.sent).toHaveLength(1);
  });

  describe('409 till_retired on a sealed till (lost reply)', () => {
    const sealedOutbox = (client: HubClient): Outbox =>
      createOutbox({
        db,
        client: () => client,
        connectivity: conn,
        journalSubscribe: journal.subscribe,
        isSealed: () => true,
      });

    it('hub head equals the own till.retired: rows are delivered, no error', async () => {
      await db.journal.update(3, { type: 'till.retired' });
      const own = (await db.journal.get(3)) as JournalEvent;
      const client = fakeClient(
        () =>
          new HubError(409, {
            error: 'till_retired',
            eventId: own.eventId,
            head: { seq: own.seq, hash: own.hash },
          }),
      );
      const r = await sealedOutbox(client).runOnce();
      expect(r.status).toBe('drained');
      expect(await db.outbox.count()).toBe(0);
      expect(await db.journal.count()).toBe(3);
      expect(getBlockingError()).toBeNull();
    });

    it('hub head differs: keeps the rows and raises the blocking error', async () => {
      await db.journal.update(3, { type: 'till.retired' });
      const own = (await db.journal.get(3)) as JournalEvent;
      const client = fakeClient(
        () =>
          new HubError(409, {
            error: 'till_retired',
            eventId: own.eventId,
            head: { seq: own.seq, hash: 'f'.repeat(64) },
          }),
      );
      const r = await sealedOutbox(client).runOnce();
      expect(r.status).toBe('blocked');
      expect(await db.outbox.count()).toBe(3);
      expect(getBlockingError()?.message).toBe('Hub says this till was retired — call support');
    });

    it('no head in the refusal: keeps the rows and raises the blocking error', async () => {
      await db.journal.update(3, { type: 'till.retired' });
      const own = (await db.journal.get(3)) as JournalEvent;
      const client = fakeClient(
        () => new HubError(409, { error: 'till_retired', eventId: own.eventId }),
      );
      const r = await sealedOutbox(client).runOnce();
      expect(r.status).toBe('blocked');
      expect(await db.outbox.count()).toBe(3);
      expect(getBlockingError()).not.toBeNull();
    });
  });

  it('422 invalid_event blocks and keeps the row', async () => {
    const all = await journalRows();
    const client = fakeClient(
      () =>
        new HubError(422, { error: 'invalid_event', eventId: all[0]?.eventId, issues: ['bad'] }),
    );
    const r = await make(client).runOnce();
    expect(r.status).toBe('blocked');
    expect(getBlockingError()?.message).toContain('event 1');
    expect(await db.outbox.count()).toBe(3);
  });

  it('no client configured: nothing happens', async () => {
    const r = await make(null).runOnce();
    expect(r.status).toBe('idle');
    expect(await db.outbox.count()).toBe(3);
  });

  it('standalone connectivity: skips sending', async () => {
    const client = fakeClient((evs) => ackAll(evs));
    conn.reportFailure();
    conn.reportFailure();
    const r = await make(client).runOnce();
    expect(r.status).toBe('idle');
    expect(client.sent).toHaveLength(0);
  });
});

describe('outbox loop', () => {
  it('backs off 1 s, 2 s, 4 s on failure, resets on success, and wakes after appendEvents', async () => {
    const timers: Array<{ fn: () => void; ms: number }> = [];
    const delays: number[] = [];
    let fail = true;
    const client = fakeClient((evs) => (fail ? new HubUnreachable() : ackAll(evs)));
    const ob = createOutbox({
      db,
      client: () => client,
      connectivity: conn,
      journalSubscribe: journal.subscribe,
      setTimeout: (fn, ms) => {
        const t = { fn, ms };
        timers.push(t);
        delays.push(ms);
        return t;
      },
      clearTimeout: (h) => {
        const i = timers.indexOf(h as { fn: () => void; ms: number });
        if (i >= 0) timers.splice(i, 1);
      },
    });
    // Fire the next timer, then wait (no fixed sleeps) until the run it started has finished: the client
    // saw the expected number of posts and, when the run failed, the next retry timer has been scheduled.
    const fire = async (expectedSent: number, retryScheduled: boolean): Promise<void> => {
      const t = timers.shift();
      expect(t).toBeDefined();
      t?.fn();
      await vi.waitFor(() => expect(client.sent).toHaveLength(expectedSent));
      if (retryScheduled) await vi.waitFor(() => expect(timers.length).toBeGreaterThan(0));
      else await vi.waitFor(async () => expect(await ob.count()).toBe(0));
    };
    const stop = ob.start();
    await fire(1, true); // wake(0)
    await fire(2, true);
    await fire(3, true);
    expect(delays.slice(1)).toEqual([1_000, 2_000, 4_000]);
    fail = false;
    await fire(4, false);
    expect(await ob.count()).toBe(0);
    const before = client.sent.length;
    await journal.appendEvents([saleDraft()]); // subscriber -> wake
    await fire(before + 1, false);
    expect(await ob.count()).toBe(0);
    stop();
    await journal.appendEvents([saleDraft()]);
    expect(timers).toHaveLength(0);
  });

  it('standalone: no retry timer; coming back online drains immediately', async () => {
    const timers: Array<() => void> = [];
    const client = fakeClient((evs) => ackAll(evs));
    conn.reportFailure();
    conn.reportFailure();
    const ob = createOutbox({
      db,
      client: () => client,
      connectivity: conn,
      setTimeout: (fn) => {
        timers.push(fn);
        return fn;
      },
    });
    ob.start();
    timers.shift()?.();
    await new Promise((r) => setTimeout(r, 30));
    expect(client.sent).toHaveLength(0);
    expect(timers).toHaveLength(0);
    conn.reportSeen(); // flips to online -> onChange -> wake
    expect(timers).toHaveLength(1);
    timers.shift()?.();
    await vi.waitFor(async () => expect(await ob.count()).toBe(0));
  });
});

describe('journal rows are never deleted', () => {
  const walk = (dir: string): string[] =>
    readdirSync(dir).flatMap((f) => {
      const p = join(dir, f);
      return statSync(p).isDirectory() ? walk(p) : /\.tsx?$/.test(f) ? [p] : [];
    });

  it('no file in src/ deletes from the journal table', () => {
    const src = join(__dirname, '..', '..', 'src');
    const bad = /\bjournal\b.*\.(delete|clear|bulkDelete)\s*\(/;
    const offenders = walk(src).filter((f) =>
      readFileSync(f, 'utf8')
        .split('\n')
        .some((l) => bad.test(l)),
    );
    expect(offenders).toEqual([]);
  });
});
