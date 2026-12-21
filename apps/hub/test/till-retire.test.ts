import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { pino } from 'pino';
import type { FastifyInstance } from 'fastify';
import { makeEvent, pairingCodeHash, sealEvent } from '@pos-base/core';
import type { JournalEvent, StoreMasterData, TillStatus, UnsealedEvent } from '@pos-base/core';
import { sampleStoreMaster } from '@pos-base/core/testing';
import { buildServer } from '../src/api/server.js';
import { ingestEvents } from '../src/journal/ingest.js';
import { hubContiguous } from '../src/journal/cursor.js';
import { recordTillHead, tillHeads } from '../src/journal/seen.js';
import { saveStoreMaster } from '../src/master/store.js';
import { buildStatus } from '../src/status/status.js';
import { startSyncUp } from '../src/sync/up.js';
import type { SyncUp } from '../src/sync/up.js';
import { authFor, chainFor, freshDb } from '../test-support/fixtures.js';
import type { FreshDb } from '../test-support/fixtures.js';
import { FakeCloud } from '../test-support/fake-cloud.js';
import { EventsErrorSchema, StatusResponseSchema } from '../contract/index.js';

const HUB = { hubId: 'hub-1', hostname: 'hub.example.test' };
const NOW = new Date('2026-12-10T01:00:00.000Z');
const now = (): Date => NOW;
const EXP = '2026-12-11T12:00:00.000+08:00';
const CODES = ['7K3M-9QXA', '4H2N-8WZB', '5J6P-3RTC'] as const;

const master = (status: TillStatus | undefined, version: number): StoreMasterData => {
  const m = sampleStoreMaster();
  m.version = version;
  m.tills = m.tills.map((t) =>
    t.id === 'till-1' ? { ...t, ...(status ? { status } : {}), active: status !== 'retired' } : t,
  );
  m.tillPairing = CODES.map((c) => ({
    tillId: 'till-1',
    codeHash: pairingCodeHash(c),
    expiresAt: EXP,
  })) as StoreMasterData['tillPairing'];
  return m;
};

/** Seals `template` (an existing sale) as the next event after `prev`, with a fresh event id. */
const nextSale = (prev: JournalEvent, template: JournalEvent): JournalEvent => {
  const { hash: _h, seq: _s, prevHash: _p, ...rest } = template;
  void _h;
  void _s;
  void _p;
  return sealEvent(prev, { ...rest, eventId: crypto.randomUUID() } as unknown as UnsealedEvent);
};

/** Sales 1..n, then till.retired at n+1, then one more sale at n+2 (which must never be accepted). */
const retiredChain = (
  n: number,
): { sales: JournalEvent[]; retired: JournalEvent; after: JournalEvent } => {
  const sales = chainFor('till-1', n + 1);
  const last = sales[n - 1] as JournalEvent;
  const extra = sales[n] as JournalEvent;
  const retired = sealEvent(
    last,
    makeEvent(
      'till.retired',
      { lastInvoiceDocumentNo: '0000000001' },
      {
        eventId: crypto.randomUUID() as JournalEvent['eventId'],
        businessId: last.businessId,
        storeId: last.storeId,
        tillId: last.tillId,
        occurredAt: last.occurredAt,
        businessDate: last.businessDate,
        actorId: last.actorId,
        training: false,
      },
    ),
  );
  return { sales: sales.slice(0, n), retired, after: nextSale(retired, extra) };
};

let f: FreshDb;
beforeEach(() => {
  f = freshDb();
});
afterEach(() => f.cleanup());

const build = async (m: StoreMasterData): Promise<FastifyInstance> => {
  expect(saveStoreMaster(f.db, m, NOW).ok).toBe(true);
  const app = buildServer({
    log: pino({ level: 'silent' }),
    db: f.db,
    now,
    hub: HUB,
    clockSynced: async () => true,
  });
  await app.ready();
  return app;
};
const pair = (app: FastifyInstance, code: string) =>
  app.inject({
    method: 'POST',
    url: '/v1/pair',
    payload: { pairingCode: code, deviceLabel: 'tablet' },
  });
const tokenOf = async (app: FastifyInstance, code: string): Promise<string> =>
  ((await pair(app, code)).json() as { tillToken: string }).tillToken;
const post = (app: FastifyInstance, token: string, body: object) =>
  app.inject({
    method: 'POST',
    url: '/v1/events',
    headers: { authorization: `Bearer ${token}` },
    payload: body,
  });

describe('retiring till: master data status', () => {
  it('a retiring till can push events and report its head; a fresh pair is refused while it holds unsent records', async () => {
    let app = await build(master('active', 1));
    const token = await tokenOf(app, CODES[0]);
    await app.close();

    app = await build(master('retiring', 2));
    const res = await post(app, token, {
      events: chainFor('till-1', 3),
      head: { seq: 5, unsentSales: 2 },
    });
    expect(res.statusCode).toBe(200);
    // head 5 > the 3 events the hub holds: the old device may hold sales the hub lacks
    expect((await pair(app, CODES[1])).json()).toEqual({ error: 'till_in_use' });
    expect(tillHeads(f.db)).toEqual([
      expect.objectContaining({ tillId: 'till-1', headSeq: 5, unsentSales: 2 }),
    ]);
    await app.close();
  });

  it('a retired till is refused: 401 till_revoked and pairing_code_invalid', async () => {
    let app = await build(master('active', 1));
    const token = await tokenOf(app, CODES[0]);
    await app.close();

    app = await build(master('retired', 2));
    const res = await post(app, token, { events: chainFor('till-1', 1) });
    expect(res.statusCode).toBe(401);
    expect(res.json()).toEqual({ error: 'till_revoked' });
    expect((await pair(app, CODES[1])).json()).toEqual({ error: 'pairing_code_invalid' });
    await app.close();
  });

  it('an older snapshot without status still reads from active', async () => {
    const app = await build(master(undefined, 1));
    expect((await pair(app, CODES[0])).statusCode).toBe(200);
    await app.close();
  });
});

describe('till.retired in the hub ingest', () => {
  const auth = authFor('till-1');

  it('stores till.retired as a normal chained event', () => {
    const { sales, retired } = retiredChain(3);
    expect(ingestEvents(f.db, auth, [...sales, retired], now).ok).toBe(true);
    expect(hubContiguous(f.db, 'till-1')).toBe(4);
  });

  it('refuses an event after a stored till.retired with till_retired and its event id', () => {
    const { sales, retired, after } = retiredChain(3);
    expect(ingestEvents(f.db, auth, [...sales, retired], now).ok).toBe(true);
    const r = ingestEvents(f.db, auth, [after], now);
    expect(r).toEqual({
      ok: false,
      error: 'till_retired',
      eventId: after.eventId,
      head: { seq: retired.seq, hash: retired.hash },
    });
    expect(hubContiguous(f.db, 'till-1')).toBe(4);
  });

  it('refuses an event after till.retired in the same batch and rolls the batch back', () => {
    const { sales, retired, after } = retiredChain(3);
    const r = ingestEvents(f.db, auth, [...sales, retired, after], now);
    expect(r).toEqual({ ok: false, error: 'till_retired', eventId: after.eventId });
    expect(hubContiguous(f.db, 'till-1')).toBe(0);
  });

  it('a resent till.retired is a duplicate, not an error', () => {
    const { sales, retired } = retiredChain(2);
    expect(ingestEvents(f.db, auth, [...sales, retired], now).ok).toBe(true);
    const r = ingestEvents(f.db, auth, [retired], now);
    expect(r.ok && r.results[0]?.status).toBe('duplicate');
  });

  it('does not refuse chained sales from a retiring till (the till enforces no new sales)', async () => {
    const app = await build(master('retiring', 1));
    const token = await tokenOf(app, CODES[0]);
    const res = await post(app, token, { events: chainFor('till-1', 4) });
    expect(res.statusCode).toBe(200);
    await app.close();
  });

  it('POST /v1/events answers 409 till_retired matching the contract', async () => {
    const app = await build(master('retiring', 1));
    const token = await tokenOf(app, CODES[0]);
    const { sales, retired, after } = retiredChain(2);
    expect((await post(app, token, { events: [...sales, retired] })).statusCode).toBe(200);
    const res = await post(app, token, { events: [after], head: { seq: 4, unsentSales: 0 } });
    expect(res.statusCode).toBe(409);
    expect(EventsErrorSchema.parse(res.json())).toEqual({
      error: 'till_retired',
      eventId: after.eventId,
      head: { seq: retired.seq, hash: retired.hash },
    });
    // A refused batch does not store its head.
    expect(tillHeads(f.db)).toEqual([expect.objectContaining({ headSeq: null })]);
    await app.close();
  });
});

describe('till head storage', () => {
  it('keeps the latest head and ignores a malformed one', async () => {
    const app = await build(master('active', 1));
    const token = await tokenOf(app, CODES[0]);
    const chain = chainFor('till-1', 2);
    await post(app, token, { events: chain.slice(0, 1), head: { seq: 9, unsentSales: 4 } });
    await post(app, token, { events: chain.slice(1), head: { seq: -1, unsentSales: 'x' } });
    expect(tillHeads(f.db)[0]).toMatchObject({ headSeq: 9, unsentSales: 4 });
    await app.close();
  });
});

describe('status', () => {
  it('lists a retiring till as retiring and hides a retired one', async () => {
    saveStoreMaster(f.db, master('retiring', 1), NOW);
    const deps = { db: f.db, now, hub: HUB, version: '1', clockSynced: async () => true };
    const s = StatusResponseSchema.parse(await buildStatus(deps));
    expect(s.tills.find((t) => t.id === 'till-1')?.status).toBe('retiring');
    saveStoreMaster(f.db, master('retired', 2), NOW);
    const s2 = await buildStatus(deps);
    expect(s2.tills.find((t) => t.id === 'till-1')).toBeUndefined();
  });
});

describe('till reports to the cloud', () => {
  let cloud: FakeCloud;
  let workers: SyncUp[];
  let clock: number;
  beforeEach(() => {
    cloud = new FakeCloud();
    workers = [];
    clock = NOW.getTime();
    expect(saveStoreMaster(f.db, master('retiring', 1), NOW).ok).toBe(true);
  });
  afterEach(async () => {
    await Promise.all(workers.map((w) => w.stop()));
  });
  const start = (extra: object = {}): SyncUp => {
    const w = startSyncUp(f.db, cloud, {
      idleMs: 20,
      now: () => new Date(clock),
      rand: () => 1,
      sleep: () => new Promise<void>((r) => setTimeout(r, 1)),
      ...extra,
    });
    workers.push(w);
    return w;
  };

  it('reports each seen till with head = max(reported, contiguous) and does not repeat unchanged', async () => {
    expect(ingestEvents(f.db, authFor('till-1'), chainFor('till-1', 3), now).ok).toBe(true);
    recordTillHead(f.db, 'till-1', { seq: 7, unsentSales: 2 }, NOW);
    start();
    await expect.poll(() => cloud.tillReports.length).toBe(1);
    expect(cloud.tillReports[0]).toEqual([
      {
        tillId: 'till-1',
        hubContiguousSeq: 3,
        headSeq: 7,
        unsentSales: 2,
        lastSeenAt: NOW.toISOString(),
      },
    ]);
    await new Promise((r) => setTimeout(r, 150));
    expect(cloud.tillReports).toHaveLength(1);
  });

  it('uses the hub contiguous seq when the reported head is behind', async () => {
    expect(ingestEvents(f.db, authFor('till-1'), chainFor('till-1', 5), now).ok).toBe(true);
    recordTillHead(f.db, 'till-1', { seq: 2, unsentSales: 0 }, NOW);
    start();
    await expect.poll(() => cloud.tillReports.length).toBe(1);
    expect(cloud.tillReports[0]?.[0]).toMatchObject({ hubContiguousSeq: 5, headSeq: 5 });
  });

  it('reports again when something changed, and again after the interval', async () => {
    recordTillHead(f.db, 'till-1', { seq: 1, unsentSales: 0 }, NOW);
    start({ reportEveryMs: 1000 });
    await expect.poll(() => cloud.tillReports.length).toBe(1);
    recordTillHead(f.db, 'till-1', { seq: 4, unsentSales: 1 }, NOW);
    await expect.poll(() => cloud.tillReports.length).toBe(2);
    clock += 2000;
    await expect.poll(() => cloud.tillReports.length).toBe(3);
  });

  it('a failing report never blocks pushing and is retried', async () => {
    expect(ingestEvents(f.db, authFor('till-1'), chainFor('till-1', 3), now).ok).toBe(true);
    const orig = cloud.reportTills.bind(cloud);
    let fails = 2;
    cloud.reportTills = async (r) => {
      if (fails-- > 0) throw new Error('boom');
      return orig(r);
    };
    start({ reportRetryMs: 0 });
    await expect.poll(() => cloud.events().length).toBe(3);
    await expect.poll(() => cloud.tillReports.length).toBe(1);
  });

  it('skips tills the hub has never seen', async () => {
    start();
    await new Promise((r) => setTimeout(r, 100));
    expect(cloud.tillReports).toHaveLength(0);
  });
});
