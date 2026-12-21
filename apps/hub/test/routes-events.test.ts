import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { pino } from 'pino';
import type { FastifyInstance } from 'fastify';
import { makeEvent, pairingCodeHash } from '@pos-base/core';
import type { Invoice, JournalEvent, StoreMasterData } from '@pos-base/core';
import { sampleStoreMaster, sealAll } from '@pos-base/core/testing';
import { buildServer } from '../src/api/server.js';
import { saveStoreMaster } from '../src/master/store.js';
import { tillSeen } from '../src/journal/seen.js';
import { makeClockProbe } from '../src/time/clock.js';
import { chainFor, freshDb } from '../test-support/fixtures.js';
import type { FreshDb } from '../test-support/fixtures.js';
import {
  EventsErrorSchema,
  EventsResponseSchema,
  InvoiceLookupResponseSchema,
  TillCursorSchema,
  TillEventsPageSchema,
  TimeResponseSchema,
} from '../contract/index.js';

const HUB = { hubId: 'hub-1', hostname: 'hub.example.test' };
const NOW = new Date('2026-12-05T09:30:00.000Z');
const CODE_1 = '7K3M-9QXA';
const CODE_2 = '4H2N-8WZB';

const master = (): StoreMasterData => {
  const m = sampleStoreMaster();
  m.version = 3;
  const t1 = m.tills[0];
  if (!t1) throw new Error('fixture has no till');
  m.tills.push({ ...t1, id: 'till-2' as typeof t1.id, min: 'MIN-0002' });
  const exp = '2026-12-06T12:00:00.000+08:00';
  m.tillPairing = [
    { tillId: 'till-1', codeHash: pairingCodeHash(CODE_1), expiresAt: exp },
    { tillId: 'till-2', codeHash: pairingCodeHash(CODE_2), expiresAt: exp },
  ];
  return m;
};

let f: FreshDb;
let app: FastifyInstance;
let sync = true;

beforeEach(async () => {
  f = freshDb();
  expect(saveStoreMaster(f.db, master(), NOW).ok).toBe(true);
  sync = true;
  app = buildServer({
    log: pino({ level: 'silent' }),
    db: f.db,
    now: () => NOW,
    hub: HUB,
    clockSynced: async () => sync,
  });
  await app.ready();
});
afterEach(async () => {
  await app.close();
  f.cleanup();
});

const pairToken = async (code: string): Promise<string> => {
  const res = await app.inject({
    method: 'POST',
    url: '/v1/pair',
    payload: { pairingCode: code, deviceLabel: 'tablet' },
  });
  expect(res.statusCode).toBe(200);
  return (res.json() as { tillToken: string }).tillToken;
};
const auth = (t: string) => ({ authorization: `Bearer ${t}` });
const post = (t: string, events: unknown[]) =>
  app.inject({ method: 'POST', url: '/v1/events', headers: auth(t), payload: { events } });

describe('GET /v1/time', () => {
  it('works without auth and parses the contract', async () => {
    const res = await app.inject({ method: 'GET', url: '/v1/time' });
    expect(res.statusCode).toBe(200);
    const body = TimeResponseSchema.parse(res.json());
    expect(body).toMatchObject({
      now: NOW.toISOString(),
      clockSynced: true,
      hubId: 'hub-1',
      apiVersion: 1,
      minHelperVersion: '0.0.0',
    });
  });

  it('returns clockSynced:false when the probe says no', async () => {
    const probe = makeClockProbe(async () => 'no\n');
    const a = buildServer({
      log: pino({ level: 'silent' }),
      db: f.db,
      now: () => NOW,
      hub: HUB,
      clockSynced: probe,
    });
    const res = await a.inject({ method: 'GET', url: '/v1/time' });
    expect(TimeResponseSchema.parse(res.json()).clockSynced).toBe(false);
    await a.close();
  });

  it('probe: yes, error, and 60 s caching', async () => {
    let calls = 0;
    let t = 0;
    let out: () => Promise<string> = async () => 'yes\n';
    const probe = makeClockProbe(
      async () => {
        calls++;
        return out();
      },
      60_000,
      () => t,
    );
    expect(await probe()).toBe(true);
    out = async () => 'no';
    t = 59_000;
    expect(await probe()).toBe(true);
    expect(calls).toBe(1);
    t = 61_000;
    expect(await probe()).toBe(false);
    t = 200_000;
    out = async () => {
      throw new Error('ENOENT');
    };
    expect(await probe()).toBe(false);
  });

  it('works with no db and no hub', async () => {
    const a = buildServer({ log: pino({ level: 'silent' }) });
    const res = await a.inject({ method: 'GET', url: '/v1/time' });
    expect(res.statusCode).toBe(200);
    expect(res.json().hubId).toBe('');
    const nf = await a.inject({ method: 'GET', url: '/v1/nope' });
    expect(nf.statusCode).toBe(404);
    expect(nf.headers['content-type']).toMatch(/json/);
    await a.close();
  });
});

describe('POST /v1/events', () => {
  it('rejects unauthenticated requests with 401', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/v1/events',
      payload: { events: chainFor('till-1', 1) },
    });
    expect(res.statusCode).toBe(401);
  });

  it('stores a batch, returns results and cursor, and records last-seen', async () => {
    const t = await pairToken(CODE_1);
    const events = chainFor('till-1', 3);
    const res = await post(t, events);
    expect(res.statusCode).toBe(200);
    const body = EventsResponseSchema.parse(res.json());
    expect(body.results.map((r) => r.status)).toEqual(['stored', 'stored', 'stored']);
    expect(body.cursor.hubContiguousSeq).toBe(3);
    const dup = await post(t, events);
    expect(EventsResponseSchema.parse(dup.json()).results.map((r) => r.status)).toEqual([
      'duplicate',
      'duplicate',
      'duplicate',
    ]);
    const seen = tillSeen(f.db).find((s) => s.tillId === 'till-1');
    expect(seen?.lastSeenAt).toBe(NOW.toISOString());
  });

  it('calls onEventsStored with the stored count', async () => {
    const counts: number[] = [];
    const a = buildServer({
      log: pino({ level: 'silent' }),
      db: f.db,
      now: () => NOW,
      hub: HUB,
      onEventsStored: (n) => counts.push(n),
    });
    const p = await a.inject({
      method: 'POST',
      url: '/v1/pair',
      payload: { pairingCode: CODE_1, deviceLabel: 'x' },
    });
    const t = (p.json() as { tillToken: string }).tillToken;
    await a.inject({
      method: 'POST',
      url: '/v1/events',
      headers: auth(t),
      payload: { events: chainFor('till-1', 2) },
    });
    expect(counts).toEqual([2]);
    await a.close();
  });

  it('rejects malformed bodies with 400', async () => {
    const t = await pairToken(CODE_1);
    for (const payload of [
      {},
      { events: [] },
      { events: 'x' },
      { events: new Array(501).fill({}) },
    ]) {
      const res = await app.inject({
        method: 'POST',
        url: '/v1/events',
        headers: auth(t),
        payload,
      });
      expect(res.statusCode).toBe(400);
    }
  });

  it('409 with event id on a conflicting event, body parses', async () => {
    const t = await pairToken(CODE_1);
    const a = chainFor('till-1', 2);
    expect((await post(t, a)).statusCode).toBe(200);
    // Same seq 2, different content.
    const b = chainFor('till-1', 2);
    const res = await post(t, [b[0], b[1]]);
    expect(res.statusCode).toBe(409);
    const body = EventsErrorSchema.parse(res.json());
    expect(body).toMatchObject({ error: expect.stringMatching(/conflict/) });
    expect((body as { eventId: string }).eventId).toBeTruthy();
  });

  it('422 for a tampered event, 403 for another till', async () => {
    const t = await pairToken(CODE_1);
    const [e] = chainFor('till-1', 1);
    const bad = { ...e, actorId: 'someone-else' };
    const r422 = await post(t, [bad]);
    expect(r422.statusCode).toBe(422);
    const b422 = EventsErrorSchema.parse(r422.json());
    expect(b422).toMatchObject({ error: 'invalid_event' });
    const [other] = chainFor('till-2', 1);
    const r403 = await post(t, [other]);
    expect(r403.statusCode).toBe(403);
    expect(EventsErrorSchema.parse(r403.json())).toEqual({ error: 'wrong_till' });
  });

  it('records +300 s skew from the newest event in the batch', async () => {
    const t = await pairToken(CODE_1);
    // NOW = 09:30Z; newest event (seq 2) occurred 17:25+08:00 = 09:25Z.
    const events = chainFor('till-1', 2, { startAt: '2026-12-05T17:24:00.000+08:00' });
    expect((await post(t, [events[1], events[0]])).statusCode).toBe(200);
    expect(tillSeen(f.db).find((s) => s.tillId === 'till-1')?.lastSkewSeconds).toBe(300);
  });
});

describe('till cursor, events page', () => {
  it('cursor works and bumps last-seen', async () => {
    const t = await pairToken(CODE_1);
    const res = await app.inject({ method: 'GET', url: '/v1/tills/me/cursor', headers: auth(t) });
    expect(res.statusCode).toBe(200);
    TillCursorSchema.parse(res.json());
    expect(tillSeen(f.db)).toHaveLength(1);
  });

  it('pages 1000 then the rest with nextAfterSeq', async () => {
    const t = await pairToken(CODE_1);
    const all = chainFor('till-1', 1200);
    for (let i = 0; i < all.length; i += 500) {
      expect((await post(t, all.slice(i, i + 500))).statusCode).toBe(200);
    }
    const p1 = await app.inject({ method: 'GET', url: '/v1/tills/me/events', headers: auth(t) });
    expect(p1.statusCode).toBe(200);
    const page1 = TillEventsPageSchema.parse(p1.json());
    expect(page1.events).toHaveLength(1000);
    expect(page1.events[0]?.seq).toBe(1);
    expect(page1.nextAfterSeq).toBe(1000);
    const p2 = await app.inject({
      method: 'GET',
      url: '/v1/tills/me/events?afterSeq=1000&limit=1000',
      headers: auth(t),
    });
    const page2 = TillEventsPageSchema.parse(p2.json());
    expect(page2.events).toHaveLength(200);
    expect(page2.nextAfterSeq).toBeNull();
    // exact full page with nothing after -> null
    const p3 = await app.inject({
      method: 'GET',
      url: '/v1/tills/me/events?afterSeq=1100&limit=100',
      headers: auth(t),
    });
    expect(TillEventsPageSchema.parse(p3.json()).nextAfterSeq).toBeNull();
  });

  it('400 for bad paging params; 401 without token', async () => {
    const t = await pairToken(CODE_1);
    for (const q of ['limit=1001', 'limit=0', 'limit=abc', 'afterSeq=-1']) {
      const res = await app.inject({
        method: 'GET',
        url: `/v1/tills/me/events?${q}`,
        headers: auth(t),
      });
      expect(res.statusCode).toBe(400);
    }
    expect((await app.inject({ method: 'GET', url: '/v1/tills/me/events' })).statusCode).toBe(401);
  });
});

describe('GET /v1/invoices', () => {
  const refundFrom = (sale: JournalEvent): JournalEvent => {
    if (sale.type !== 'sale.completed') throw new Error('not a sale');
    const inv: Invoice = sale.payload.invoice;
    const unsealed = makeEvent(
      'refund.issued',
      {
        originalInvoiceId: inv.id,
        originalDocumentNo: inv.documentNo,
        slipNo: 1,
        slipDocumentNo: 'R-0000000001',
        reasonId: 'reason-1',
        supervisorId: 'user-2001',
        lines: [],
        refunded: (inv as unknown as { totals: never }).totals,
        payments: (inv as unknown as { payments: never }).payments,
      } as never,
      {
        eventId: crypto.randomUUID() as JournalEvent['eventId'],
        businessId: 'biz-1' as JournalEvent['businessId'],
        storeId: 'store-1' as JournalEvent['storeId'],
        tillId: 'till-2' as JournalEvent['tillId'],
        occurredAt: '2026-12-05T17:20:00.000+08:00' as JournalEvent['occurredAt'],
        businessDate: '2026-12-05' as JournalEvent['businessDate'],
        actorId: sale.actorId,
        training: false,
      },
    );
    const [sealed] = sealAll([unsealed]);
    if (!sealed) throw new Error('seal failed');
    return sealed;
  };

  it('finds another till invoice and its refund', async () => {
    const t1 = await pairToken(CODE_1);
    const t2 = await pairToken(CODE_2);
    const sales = chainFor('till-1', 2);
    expect((await post(t1, sales)).statusCode).toBe(200);
    const sale = sales[0] as JournalEvent;
    const refund = refundFrom(sale);
    expect((await post(t2, [refund])).statusCode).toBe(200);

    const res = await app.inject({
      method: 'GET',
      url: '/v1/invoices?tillId=till-1&documentNo=0000000001',
      headers: auth(t2),
    });
    expect(res.statusCode).toBe(200);
    const body = InvoiceLookupResponseSchema.parse(res.json());
    expect(body.sale.eventId).toBe(sale.eventId);
    expect(body.adjustments.map((a) => a.eventId)).toEqual([refund.eventId]);

    const other = await app.inject({
      method: 'GET',
      url: '/v1/invoices?tillId=till-1&documentNo=0000000002',
      headers: auth(t2),
    });
    expect(InvoiceLookupResponseSchema.parse(other.json()).adjustments).toEqual([]);
  });

  it('404 for unknown document, unknown till; 400 when params missing', async () => {
    const t1 = await pairToken(CODE_1);
    await post(t1, chainFor('till-1', 1));
    const get = (q: string) =>
      app.inject({ method: 'GET', url: `/v1/invoices?${q}`, headers: auth(t1) });
    expect((await get('tillId=till-1&documentNo=9999999999')).statusCode).toBe(404);
    expect((await get('tillId=till-9&documentNo=0000000001')).statusCode).toBe(404);
    expect((await get('tillId=till-1')).statusCode).toBe(400);
  });
});

describe('GET /v1/master', () => {
  it('returns the snapshot and 304 on a matching since', async () => {
    const t = await pairToken(CODE_1);
    const res = await app.inject({ method: 'GET', url: '/v1/master', headers: auth(t) });
    expect(res.statusCode).toBe(200);
    expect(res.json().version).toBe(3);
    const same = await app.inject({ method: 'GET', url: '/v1/master?since=3', headers: auth(t) });
    expect(same.statusCode).toBe(304);
  });
});
