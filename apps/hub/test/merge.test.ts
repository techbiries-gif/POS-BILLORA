import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { pino } from 'pino';
import type { FastifyInstance } from 'fastify';
import {
  canonicalJson,
  computeZReading,
  makeEvent,
  pairingCodeHash,
  verifyChain,
} from '@pos-base/core';
import type {
  EventType,
  Invoice,
  JournalEvent,
  StoreMasterData,
  UnsealedEvent,
} from '@pos-base/core';
import { KNOWN_EVENT, sampleStoreMaster, sealAll } from '@pos-base/core/testing';
import { buildServer } from '../src/api/server.js';
import { saveStoreMaster } from '../src/master/store.js';
import { eventsByTill } from '../src/journal/query.js';
import { reconcileGapAlerts, scanGaps, startGapMonitor } from '../src/journal/gaps.js';
import { startSyncUp } from '../src/sync/up.js';
import type { SyncUp } from '../src/sync/up.js';
import { FakeCloud } from '../test-support/fake-cloud.js';
import { freshDb } from '../test-support/fixtures.js';
import type { FreshDb } from '../test-support/fixtures.js';
import { EventsResponseSchema } from '../contract/index.js';

const NOW = new Date('2026-12-05T09:30:00.000Z');
const CODE_1 = '7K3M-9QXA';
const CODE_2 = '4H2N-8WZB';

const master = (): StoreMasterData => {
  const m = sampleStoreMaster();
  m.version = 5;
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

const baseInvoice = (): Invoice => {
  if (KNOWN_EVENT.type !== 'sale.completed') throw new Error('KNOWN_EVENT must be a sale');
  return KNOWN_EVENT.payload.invoice;
};

const typeAt = (seq: number): EventType => {
  if (seq === 1) return 'till.initialized';
  if (seq === 2) return 'shift.opened';
  if (seq === 21) return 'training.started';
  if (seq === 26) return 'training.ended';
  if (seq === 40) return 'reading.z';
  if (seq >= 22 && seq <= 25) return 'sale.completed';
  return seq % 5 === 0 ? 'print.result' : 'sale.completed';
};

/** A realistic 60-event till: init, shift, sales, a training stretch, helper print results, Z at 40. */
const buildTill = (tillId: string): JournalEvent[] => {
  const start = Date.parse('2026-12-05T09:00:00.000Z');
  const iso = (seq: number): JournalEvent['occurredAt'] =>
    (new Date(start + seq * 60_000).toISOString().replace('Z', '') +
      '+08:00') as JournalEvent['occurredAt'];
  const env = (seq: number, training: boolean) => ({
    eventId: crypto.randomUUID() as JournalEvent['eventId'],
    businessId: 'biz-1' as JournalEvent['businessId'],
    storeId: 'store-1' as JournalEvent['storeId'],
    tillId: tillId as JournalEvent['tillId'],
    occurredAt: iso(seq),
    businessDate: '2026-12-05' as JournalEvent['businessDate'],
    actorId: KNOWN_EVENT.actorId,
    training,
  });
  const unsealed: UnsealedEvent[] = [];
  let lastSaleId: JournalEvent['eventId'] | undefined;
  for (let seq = 1; seq <= 60; seq++) {
    const t = typeAt(seq);
    switch (t) {
      case 'till.initialized':
        unsealed.push(
          makeEvent(
            t,
            {
              gtCarriedForward: 0 as never,
              zCounterCarriedForward: 0,
              gtResetCounter: 0,
              nextSerials: { invoice: 1, void: 1, refund: 1, training: 1 },
            },
            env(seq, false),
          ),
        );
        break;
      case 'shift.opened':
        unsealed.push(
          makeEvent(t, { shiftId: `${tillId}-shift-1`, openingFloat: 0 as never }, env(seq, false)),
        );
        break;
      case 'training.started':
      case 'training.ended':
        unsealed.push(makeEvent(t, { supervisorId: 'user-2001' as never }, env(seq, false)));
        break;
      case 'print.result':
        unsealed.push(
          makeEvent(
            t,
            {
              sourceEventId: lastSaleId as JournalEvent['eventId'],
              jobId: `job-${seq}`,
              via: 'helper',
              status: 'printed',
            },
            env(seq, false),
          ),
        );
        break;
      case 'reading.z':
        unsealed.push(
          makeEvent(
            t,
            {
              reading: computeZReading(sealAll(unsealed), {
                businessDate: '2026-12-05' as never,
                to: iso(seq),
              }),
            },
            env(seq, false),
          ),
        );
        break;
      default: {
        const training = seq >= 22 && seq <= 25;
        const invoice = structuredClone(baseInvoice());
        invoice.id = `${tillId}-inv-${seq}` as Invoice['id'];
        invoice.documentNo = String(seq).padStart(10, '0');
        invoice.serialNo = seq;
        invoice.tillId = tillId as Invoice['tillId'];
        const e = makeEvent('sale.completed', { invoice }, env(seq, training));
        lastSaleId = e.eventId;
        unsealed.push(e);
      }
    }
  }
  return sealAll(unsealed);
};

let f: FreshDb;
let app: FastifyInstance;
let cloud: FakeCloud;
let syncUp: SyncUp;
let nowMs = NOW.getTime();
const now = (): Date => new Date(nowMs);

beforeEach(async () => {
  f = freshDb();
  nowMs = NOW.getTime();
  expect(saveStoreMaster(f.db, master(), NOW).ok).toBe(true);
  cloud = new FakeCloud();
  syncUp = startSyncUp(f.db, cloud, { idleMs: 20, now });
  app = buildServer({
    log: pino({ level: 'silent' }),
    db: f.db,
    now,
    hub: { hubId: 'hub-1', hostname: 'hub.example.test' },
    clockSynced: async () => true,
    onEventsStored: () => syncUp.kick(),
  });
  await app.ready();
});
afterEach(async () => {
  await syncUp.stop();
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
const post = (t: string, events: unknown[]) =>
  app.inject({
    method: 'POST',
    url: '/v1/events',
    headers: { authorization: `Bearer ${t}` },
    payload: { events },
  });
const chunks = <T>(xs: T[], n: number): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n));
  return out;
};
const waitFor = async (cond: () => boolean): Promise<void> => {
  for (let i = 0; i < 300 && !cond(); i++) await new Promise((r) => setTimeout(r, 10));
  expect(cond()).toBe(true);
};

describe('standalone merge', () => {
  it('fixture is a valid 60-event chain with the intended shape', () => {
    const evs = buildTill('till-1');
    expect(evs).toHaveLength(60);
    expect(verifyChain(evs).ok).toBe(true);
    expect(evs[39]?.type).toBe('reading.z');
    expect(evs.some((e) => e.training)).toBe(true);
    expect(evs.filter((e) => e.type === 'print.result').length).toBeGreaterThan(3);
  });

  it('till pushes 1-10, goes standalone, then merges 11-60 in reverse chunks of 7', async () => {
    const t = await pairToken(CODE_1);
    const evs = buildTill('till-1');
    expect((await post(t, evs.slice(0, 10))).statusCode).toBe(200);
    // Hub down: seq 11-60 exist only on the till. Hub back: the till pushes everything above its cursor.
    let last: ReturnType<typeof EventsResponseSchema.parse> | undefined;
    for (const c of chunks(evs.slice(10), 7).reverse()) {
      const res = await post(t, c);
      expect(res.statusCode).toBe(200);
      last = EventsResponseSchema.parse(res.json());
    }
    expect(last?.cursor.hubContiguousSeq).toBe(60);
    expect(last?.cursor.missing).toEqual([]);
    const again = EventsResponseSchema.parse((await post(t, evs)).json());
    expect(again.results.every((r) => r.status === 'duplicate')).toBe(true);

    const stored = eventsByTill(f.db, 'till-1');
    expect(stored).toHaveLength(60);
    expect(new Set(stored.map((e) => e.eventId)).size).toBe(60);
    expect(verifyChain(stored)).toEqual({ ok: true });
    const prints = stored.filter((e) => e.type === 'print.result');
    expect(prints.every((e) => e.type === 'print.result' && e.payload.via === 'helper')).toBe(true);
    expect(stored.find((e) => e.seq === 40)?.type).toBe('reading.z');
    expect(f.db.prepare('SELECT COUNT(*) AS c FROM till_gaps').get()).toEqual({ c: 0 });

    await waitFor(() => cloud.events().length === 60);
    await syncUp.stop();
    const sent = cloud.events();
    expect(sent).toHaveLength(60);
    expect(new Set(sent.map((e) => e.eventId)).size).toBe(60);
    expect(sent.map((e) => e.seq).sort((a, b) => a - b)).toEqual(
      Array.from({ length: 60 }, (_, i) => i + 1),
    );
  });

  it('two tills merging interleaved both end contiguous without errors', async () => {
    // better-sqlite3 is synchronous in one process, so this proves interleaving correctness
    // (each batch is one transaction), not true parallel lock contention.
    const t1 = await pairToken(CODE_1);
    const t2 = await pairToken(CODE_2);
    const a = chunks(buildTill('till-1'), 7).reverse();
    const b = chunks(buildTill('till-2'), 7).reverse();
    const reqs: Array<Promise<{ statusCode: number }>> = [];
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
      const ca = a[i];
      const cb = b[i];
      if (ca) reqs.push(post(t1, ca));
      if (cb) reqs.push(post(t2, cb));
    }
    const res = await Promise.all(reqs);
    expect(res.every((r) => r.statusCode === 200)).toBe(true);
    for (const id of ['till-1', 'till-2']) {
      const stored = eventsByTill(f.db, id);
      expect(stored).toHaveLength(60);
      expect(verifyChain(stored)).toEqual({ ok: true });
    }
    expect(f.db.prepare('SELECT COUNT(*) AS c FROM till_gaps').get()).toEqual({ c: 0 });
  });

  it('accepts events unchanged when the hub master data is newer than the till', async () => {
    const t = await pairToken(CODE_1);
    const m = master();
    m.version = 9;
    m.plus = [];
    expect(saveStoreMaster(f.db, m, NOW).ok).toBe(true);
    const evs = buildTill('till-1').slice(0, 12);
    expect((await post(t, evs)).statusCode).toBe(200);
    const rows = f.db.prepare('SELECT body FROM events ORDER BY seq').all() as Array<{
      body: string;
    }>;
    expect(rows.map((r) => r.body)).toEqual(evs.map((e) => canonicalJson(e)));
  });
});

describe('gap monitoring', () => {
  const alerts = () =>
    f.db
      .prepare("SELECT detail, cleared_at FROM alerts WHERE kind = 'till_gap' ORDER BY id")
      .all() as Array<{ detail: string; cleared_at: string | null }>;
  const withGap = async (): Promise<{ t: string; evs: JournalEvent[] }> => {
    const t = await pairToken(CODE_1);
    const evs = buildTill('till-1');
    expect((await post(t, [...evs.slice(0, 3), ...evs.slice(5, 8)])).statusCode).toBe(200);
    return { t, evs }; // seq 4 and 5 are missing
  };

  it('alerts once per till after 10 minutes', async () => {
    await withGap();
    expect(scanGaps(f.db, now())).toEqual([]);
    nowMs += 9 * 60_000;
    expect(scanGaps(f.db, now())).toEqual([]);
    nowMs += 2 * 60_000;
    const gaps = scanGaps(f.db, now());
    expect(gaps.map((g) => [g.tillId, g.seq])).toEqual([
      ['till-1', 4],
      ['till-1', 5],
    ]);
    expect(gaps[0]?.ageMs).toBe(11 * 60_000);
    reconcileGapAlerts(f.db, now());
    reconcileGapAlerts(f.db, now());
    const rows = alerts();
    expect(rows).toHaveLength(1);
    expect(JSON.parse(rows[0]?.detail ?? '{}')).toEqual({
      tillId: 'till-1',
      seqs: [4, 5],
      count: 2,
    });
    expect(rows[0]?.cleared_at).toBeNull();
  });

  it('clears the alert once the gap is filled', async () => {
    const { t, evs } = await withGap();
    nowMs += 11 * 60_000;
    reconcileGapAlerts(f.db, now());
    expect(alerts()).toHaveLength(1);
    expect((await post(t, evs.slice(3, 5))).statusCode).toBe(200);
    reconcileGapAlerts(f.db, now());
    const rows = alerts();
    expect(rows).toHaveLength(1);
    expect(rows[0]?.cleared_at).toBe(now().toISOString());
  });

  it('startGapMonitor runs on an interval and can be stopped', async () => {
    await withGap();
    nowMs += 11 * 60_000;
    const mon = startGapMonitor(f.db, { intervalMs: 10, now });
    await waitFor(() => alerts().length === 1);
    mon.stop();
  });
});
