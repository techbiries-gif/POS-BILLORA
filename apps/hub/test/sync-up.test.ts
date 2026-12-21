import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { JournalEvent } from '@pos-base/core';
import { ingestEvents } from '../src/journal/ingest.js';
import { tillCursor } from '../src/journal/cursor.js';
import { startSyncUp } from '../src/sync/up.js';
import type { SyncUp, SyncUpOpts } from '../src/sync/up.js';
import { FakeCloud } from '../test-support/fake-cloud.js';
import { authFor, chainFor, freshDb } from '../test-support/fixtures.js';
import type { FreshDb } from '../test-support/fixtures.js';

let t: FreshDb;
let cloud: FakeCloud;
let workers: SyncUp[];
beforeEach(() => {
  t = freshDb();
  cloud = new FakeCloud();
  workers = [];
});
afterEach(async () => {
  await Promise.all(workers.map((w) => w.stop()));
  t.cleanup();
});

const now = (): Date => new Date('2026-12-05T10:00:00.000Z');
const ingest = (tillId: string, events: JournalEvent[]): void => {
  for (let i = 0; i < events.length; i += 200) {
    const r = ingestEvents(t.db, authFor(tillId), events.slice(i, i + 200), now);
    if (!r.ok) throw new Error(r.error);
  }
};
const start = (opts: SyncUpOpts = {}): SyncUp => {
  // idleMs is long so only kick()/stop() move the loop once drained; backoff sleeps are instant.
  const w = startSyncUp(t.db, cloud, {
    idleMs: 60_000,
    now,
    rand: () => 1,
    sleep: () => new Promise<void>((r) => setTimeout(r, 1)),
    ...opts,
  });
  workers.push(w);
  return w;
};
const count = (sql: string): number => (t.db.prepare(sql).get() as { c: number }).c;
const acked = (): number => count('SELECT COUNT(*) AS c FROM event_cloud_ack');
const parked = (): number => count('SELECT COUNT(*) AS c FROM cloud_parked');
const alerts = (kind: string): number =>
  count(`SELECT COUNT(*) AS c FROM alerts WHERE kind = '${kind}'`);

describe('startSyncUp', () => {
  it('pushes 1200 events in 3 calls of (till_id, seq) order and acks all', async () => {
    const a = chainFor('till-a', 700);
    const b = chainFor('till-b', 500);
    ingest('till-b', b);
    ingest('till-a', a);
    const sizes: JournalEvent[][] = [];
    const orig = cloud.pushEvents.bind(cloud);
    vi.spyOn(cloud, 'pushEvents').mockImplementation((evs) => {
      sizes.push(evs);
      return orig(evs);
    });
    const w = start();
    await vi.waitFor(() => expect(acked()).toBe(1200));
    expect(cloud.calls.pushEvents).toBe(3);
    expect(sizes.map((s) => s.length)).toEqual([500, 500, 200]);
    const sent = sizes.flat();
    const keys = sent.map((e) => `${e.tillId}:${String(e.seq).padStart(5, '0')}`);
    expect(keys).toEqual([...keys].sort());
    expect(cloud.events()).toHaveLength(1200);
    expect(w.state().pending).toBe(0);
    expect(w.state().lastOkAt).toBe(now().toISOString());
  });

  it('retries through an outage with growing backoff; every event lands once', async () => {
    ingest('till-a', chainFor('till-a', 20));
    cloud.failNext(5);
    const delays: number[] = [];
    const w = start({ onDelay: (ms) => delays.push(ms) });
    await vi.waitFor(() => expect(acked()).toBe(20));
    expect(delays).toEqual([1000, 2000, 4000, 8000, 16000]);
    expect(cloud.events()).toHaveLength(20);
    expect(w.state().lastError).toBeUndefined();
  });

  it('parks a rejected event, acks the rest, raises cloud_rejected', async () => {
    const chain = chainFor('till-a', 5);
    ingest('till-a', chain);
    cloud.rejectEvent((chain[2] as JournalEvent).eventId, 'invalid');
    const w = start();
    await vi.waitFor(() => expect(w.state().pending).toBe(0));
    expect(acked()).toBe(4);
    expect(parked()).toBe(1);
    expect(alerts('cloud_rejected')).toBe(1);
    const row = t.db.prepare('SELECT reason FROM cloud_parked').get() as { reason: string };
    expect(row.reason).toBe('invalid');
    // cursor stops before the parked seq 3
    expect(tillCursor(t.db, 'till-a').cloudAckedSeq).toBe(2);
  });

  it('cloudAckedSeq advances only over contiguous acked seqs', () => {
    ingest('till-a', chainFor('till-a', 6));
    const ack = (seq: number): void => {
      t.db
        .prepare(
          `INSERT INTO event_cloud_ack (hub_seq, acked_at)
           SELECT hub_seq, 'x' FROM events WHERE till_id = 'till-a' AND seq = ?`,
        )
        .run(seq);
    };
    for (const s of [1, 2, 4, 5]) ack(s);
    expect(tillCursor(t.db, 'till-a').cloudAckedSeq).toBe(2);
    ack(3);
    expect(tillCursor(t.db, 'till-a').cloudAckedSeq).toBe(5);
    ack(6);
    expect(tillCursor(t.db, 'till-a').cloudAckedSeq).toBe(6);
  });

  it('a restarted worker resends only unacked events', async () => {
    const chain = chainFor('till-a', 15);
    ingest('till-a', chain.slice(0, 10));
    const w1 = start();
    await vi.waitFor(() => expect(acked()).toBe(10));
    await w1.stop();
    ingest('till-a', chain.slice(10));
    const pushed: number[] = [];
    const orig = cloud.pushEvents.bind(cloud);
    vi.spyOn(cloud, 'pushEvents').mockImplementation((evs) => {
      pushed.push(evs.length);
      return orig(evs);
    });
    start();
    await vi.waitFor(() => expect(acked()).toBe(15));
    expect(pushed).toEqual([5]);
  });

  it('kick() wakes an idle worker', async () => {
    const chain = chainFor('till-a', 3);
    ingest('till-a', chain.slice(0, 1));
    const w = start();
    await vi.waitFor(() => expect(acked()).toBe(1));
    ingest('till-a', chain.slice(1));
    w.kick();
    await vi.waitFor(() => expect(acked()).toBe(3));
  });

  it('on revocation raises one alert, stops, and ingest still works', async () => {
    ingest('till-a', chainFor('till-a', 3));
    cloud.revoke();
    const w = start();
    await vi.waitFor(() => expect(alerts('cloud_auth_revoked')).toBe(1));
    expect(w.state().lastError).toMatch(/revoked/);
    expect(acked()).toBe(0);
    const r = ingestEvents(t.db, authFor('till-b'), chainFor('till-b', 2), now);
    expect(r.ok).toBe(true);
    await w.stop();
    const w2 = start();
    await vi.waitFor(() => expect(cloud.calls.pushEvents).toBe(2));
    await w2.stop();
    expect(alerts('cloud_auth_revoked')).toBe(1);
  });

  it.each([401, 403] as const)(
    'a %i revocation (403 is the cloud not_a_hub) stops syncing and raises the same alert',
    async (code) => {
      ingest('till-a', chainFor('till-a', 3));
      cloud.revoke(code);
      const w = start();
      await vi.waitFor(() => expect(alerts('cloud_auth_revoked')).toBe(1));
      expect(w.state().lastError).toMatch(/^cloud_auth_revoked/);
      expect(acked()).toBe(0);
      expect(alerts('cloud_rejected')).toBe(0);
      const r = ingestEvents(t.db, authFor('till-b'), chainFor('till-b', 2), now);
      expect(r.ok).toBe(true);
      await w.stop();
    },
  );

  it('a whole-batch 4xx raises cloud_rejected, backs off, parks nothing', async () => {
    ingest('till-a', chainFor('till-a', 2));
    const { CloudRejectedError } = await import('../src/cloud/client.js');
    vi.spyOn(cloud, 'pushEvents').mockRejectedValue(new CloudRejectedError('nope', 400));
    const delays: number[] = [];
    const w = start({ onDelay: (ms) => delays.push(ms) });
    await vi.waitFor(() => expect(delays.length).toBeGreaterThanOrEqual(2));
    expect(alerts('cloud_rejected')).toBeGreaterThanOrEqual(1);
    expect(parked()).toBe(0);
    expect(acked()).toBe(0);
    expect(w.state().lastError).toBe('nope');
  });

  describe('chain_break', () => {
    it('is retried after an unacked predecessor instead of parked', async () => {
      const chain = chainFor('till-a', 3);
      ingest('till-a', chain);
      cloud.rejectEventOnce((chain[1] as JournalEvent).eventId, 'chain_break');
      const orig = cloud.pushEvents.bind(cloud);
      // First push: the cloud "loses" seq 1 (no result), so seq 2's predecessor is unacked.
      vi.spyOn(cloud, 'pushEvents').mockImplementationOnce((evs) =>
        orig(evs.filter((e) => e.seq !== 1)),
      );
      const w = start({ idleMs: 5 });
      await vi.waitFor(() => expect(acked()).toBe(3));
      expect(parked()).toBe(0);
      expect(alerts('cloud_rejected')).toBe(0);
      expect(cloud.events()).toHaveLength(3);
      expect(w.state().pending).toBe(0);
    });

    it('is parked when its predecessor is acked, and a stuck one backs off', async () => {
      const chain = chainFor('till-a', 3);
      ingest('till-a', chain);
      cloud.rejectEvent((chain[0] as JournalEvent).eventId, 'invalid');
      cloud.rejectEvent((chain[1] as JournalEvent).eventId, 'chain_break');
      const delays: number[] = [];
      const w = start({ idleMs: 5, onDelay: (ms) => delays.push(ms) });
      await vi.waitFor(() => expect(delays.length).toBeGreaterThanOrEqual(2));
      // seq 1 parked, seq 3 acked, seq 2 stays pending behind a parked predecessor
      expect(parked()).toBe(1);
      expect(acked()).toBe(1);
      expect(w.state().pending).toBe(1);
      expect(delays.slice(0, 2)).toEqual([1000, 2000]);
    });

    it('is parked at once when the predecessor was acked earlier', async () => {
      const chain = chainFor('till-a', 2);
      ingest('till-a', chain);
      cloud.rejectEvent((chain[1] as JournalEvent).eventId, 'chain_break');
      const w = start();
      await vi.waitFor(() => expect(w.state().pending).toBe(0));
      expect(acked()).toBe(1);
      expect(parked()).toBe(1);
    });
  });

  it('hash_mismatch is parked with an alert and never retried', async () => {
    const chain = chainFor('till-a', 2);
    ingest('till-a', chain);
    cloud.rejectEvent((chain[0] as JournalEvent).eventId, 'hash_mismatch');
    const w = start({ idleMs: 5 });
    await vi.waitFor(() => expect(parked()).toBe(1));
    expect(alerts('cloud_rejected')).toBe(1);
    expect(count(`SELECT COUNT(*) AS c FROM cloud_parked WHERE reason = 'hash_mismatch'`)).toBe(1);
    const pushes = cloud.calls.pushEvents;
    await new Promise((r) => setTimeout(r, 30));
    expect(cloud.calls.pushEvents - pushes).toBeLessThanOrEqual(2);
    expect(w.state().lastError).toBeUndefined();
  });

  it('stop() resolves promptly mid-backoff', async () => {
    ingest('till-a', chainFor('till-a', 2));
    cloud.setOnline(false);
    const w = startSyncUp(t.db, cloud, { now, rand: () => 1 });
    workers.push(w);
    await vi.waitFor(() => expect(cloud.calls.pushEvents).toBe(1));
    await w.stop();
  });
});
