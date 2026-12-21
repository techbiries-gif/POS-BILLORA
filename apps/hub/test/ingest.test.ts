import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { canonicalJson, sealEvent } from '@pos-base/core';
import type { JournalEvent } from '@pos-base/core';
import { KNOWN_EVENT, KNOWN_EVENT_HASH } from '@pos-base/core/testing';
import { ingestEvents } from '../src/journal/ingest.js';
import type { IngestOutcome } from '../src/journal/ingest.js';
import { refreshGaps, tillCursor } from '../src/journal/cursor.js';
import { authFor, chainFor, freshDb } from '../test-support/fixtures.js';
import type { FreshDb } from '../test-support/fixtures.js';

let t: FreshDb;
beforeEach(() => {
  t = freshDb();
});
afterEach(() => t.cleanup());

const now = (): Date => new Date('2026-12-05T10:00:00.000Z');
const auth = authFor('till-1');
const count = (): number =>
  (t.db.prepare('SELECT COUNT(*) AS c FROM events').get() as { c: number }).c;
const alerts = (): Array<{ kind: string; detail: string }> =>
  t.db.prepare('SELECT kind, detail FROM alerts').all() as Array<{ kind: string; detail: string }>;
const pick = (chain: JournalEvent[], seqs: number[]): JournalEvent[] =>
  seqs.map((s) => chain.find((e) => e.seq === s) as JournalEvent);
const ok = (o: IngestOutcome): Extract<IngestOutcome, { ok: true }> => {
  if (!o.ok) throw new Error(`expected ok, got ${o.error}`);
  return o;
};

describe('ingestEvents', () => {
  it('stores 3 events in order', () => {
    const c = chainFor('till-1', 3);
    const o = ok(ingestEvents(t.db, auth, c, now));
    expect(o.results.map((r) => r.status)).toEqual(['stored', 'stored', 'stored']);
    expect(o.cursor).toEqual({ hubContiguousSeq: 3, cloudAckedSeq: 0, missing: [] });
    expect(count()).toBe(3);
    const row = t.db
      .prepare('SELECT body, received_at, source FROM events WHERE seq = 1')
      .get() as {
      body: string;
      received_at: string;
      source: string;
    };
    expect(row.body).toBe(canonicalJson(c[0] as JournalEvent));
    expect(row.received_at).toBe(now().toISOString());
    expect(row.source).toBe('till');
  });

  it('re-sending the same events is all duplicate and changes nothing', () => {
    const c = chainFor('till-1', 3);
    ingestEvents(t.db, auth, c, now);
    const o = ok(ingestEvents(t.db, auth, c, now));
    expect(o.results.map((r) => r.status)).toEqual(['duplicate', 'duplicate', 'duplicate']);
    expect(count()).toBe(3);
  });

  it('accepts reordered events and reaches contiguous 5', () => {
    const c = chainFor('till-1', 5);
    const o = ok(ingestEvents(t.db, auth, pick(c, [5, 3, 4, 1, 2]), now));
    expect(o.cursor.hubContiguousSeq).toBe(5);
    expect(o.cursor.missing).toEqual([]);
    expect(o.results.map((r) => r.eventId)).toEqual(pick(c, [5, 3, 4, 1, 2]).map((e) => e.eventId));
  });

  it('reports gaps for 1,2,5 and fills them later', () => {
    const c = chainFor('till-1', 5);
    const o = ok(ingestEvents(t.db, auth, pick(c, [1, 2, 5]), now));
    expect(o.cursor.hubContiguousSeq).toBe(2);
    expect(o.cursor.missing).toEqual([3, 4]);
    const gaps = (): number[] =>
      (t.db.prepare('SELECT seq FROM till_gaps ORDER BY seq').all() as { seq: number }[]).map(
        (r) => r.seq,
      );
    expect(gaps()).toEqual([3, 4]);
    const o2 = ok(ingestEvents(t.db, auth, pick(c, [4]), now));
    expect(o2.cursor).toMatchObject({ hubContiguousSeq: 2, missing: [3] });
    expect(gaps()).toEqual([3]);
    ok(ingestEvents(t.db, auth, pick(c, [3]), now));
    expect(gaps()).toEqual([]);
    expect(tillCursor(t.db, 'till-1').hubContiguousSeq).toBe(5);
  });

  it('keeps the earliest first_seen_missing_at', () => {
    const c = chainFor('till-1', 4);
    ingestEvents(t.db, auth, pick(c, [1, 4]), now);
    refreshGaps(t.db, 'till-1', () => new Date('2027-01-01T00:00:00.000Z'));
    const r = t.db
      .prepare('SELECT first_seen_missing_at AS f FROM till_gaps WHERE seq = 2')
      .get() as {
      f: string;
    };
    expect(r.f).toBe(now().toISOString());
  });

  it('flags event_conflict for same id with a different body, keeps original, writes one alert', () => {
    const [orig] = chainFor('till-1', 1);
    const o0 = orig as JournalEvent;
    ingestEvents(t.db, auth, [o0], now);
    const before = (t.db.prepare('SELECT body FROM events').get() as { body: string }).body;
    const unsealed: Record<string, unknown> = { ...o0, actorId: 'someone-else' };
    for (const k of ['seq', 'prevHash', 'hash']) delete unsealed[k];
    const altered = sealEvent(null, unsealed as never);
    const o = ingestEvents(t.db, auth, [altered], now);
    expect(o).toMatchObject({ ok: false, error: 'event_conflict', eventId: o0.eventId });
    expect((t.db.prepare('SELECT body FROM events').get() as { body: string }).body).toBe(before);
    const a = alerts();
    expect(a).toHaveLength(1);
    expect(a[0]?.kind).toBe('event_conflict');
    expect(JSON.parse(a[0]?.detail ?? '{}')).toEqual({
      tillId: 'till-1',
      eventId: o0.eventId,
      seq: 1,
    });
  });

  it('flags seq_conflict for a different id at an existing seq, alert survives rollback', () => {
    const a = chainFor('till-1', 2);
    const b = chainFor('till-1', 2);
    ingestEvents(t.db, auth, [a[0] as JournalEvent], now);
    const o = ingestEvents(t.db, auth, [a[1] as JournalEvent, b[0] as JournalEvent], now);
    expect(o).toMatchObject({
      ok: false,
      error: 'seq_conflict',
      eventId: (b[0] as JournalEvent).eventId,
    });
    expect(count()).toBe(1);
    expect(alerts().map((x) => x.kind)).toEqual(['seq_conflict']);
  });

  it('rejects a tampered hash as invalid_event', () => {
    const [e] = chainFor('till-1', 1);
    const bad = { ...(e as JournalEvent), hash: 'f'.repeat(64) };
    const o = ingestEvents(t.db, auth, [bad], now);
    expect(o).toMatchObject({ ok: false, error: 'invalid_event', eventId: bad.eventId });
    expect(count()).toBe(0);
  });

  it('rejects non-object input as invalid_event', () => {
    expect(ingestEvents(t.db, auth, ['nope'], now)).toMatchObject({
      ok: false,
      error: 'invalid_event',
      eventId: '',
    });
  });

  it('rejects another till as wrong_till', () => {
    const c = chainFor('till-2', 1);
    const o = ingestEvents(t.db, auth, c, now);
    expect(o).toMatchObject({
      ok: false,
      error: 'wrong_till',
      eventId: (c[0] as JournalEvent).eventId,
    });
    expect(count()).toBe(0);
  });

  it('stores training events with training=1', () => {
    const c = chainFor('till-1', 2, { training: (s) => s === 2 });
    ingestEvents(t.db, auth, c, now);
    const rows = t.db.prepare('SELECT training FROM events ORDER BY seq').all();
    expect(rows).toEqual([{ training: 0 }, { training: 1 }]);
  });

  it('stores nothing when the 3rd event of a batch is invalid', () => {
    const c = chainFor('till-1', 3);
    const bad = { ...(c[2] as JournalEvent), hash: 'a'.repeat(64) };
    const o = ingestEvents(t.db, auth, [c[0], c[1], bad], now);
    expect(o).toMatchObject({ ok: false, error: 'invalid_event' });
    expect(count()).toBe(0);
  });

  it('rolls back earlier inserts when a later event conflicts', () => {
    const c = chainFor('till-1', 2);
    const other = chainFor('till-1', 2);
    ingestEvents(t.db, auth, [c[1] as JournalEvent], now);
    // seq 1 is new and fine; seq 2 conflicts -> whole batch rolled back
    const o = ingestEvents(t.db, auth, [c[0] as JournalEvent, other[1] as JournalEvent], now);
    expect(o).toMatchObject({ ok: false, error: 'seq_conflict' });
    expect(count()).toBe(1);
  });

  it('detects a chain break against the previous stored event', () => {
    const a = chainFor('till-1', 2);
    const b = chainFor('till-1', 2);
    ingestEvents(t.db, auth, [a[0] as JournalEvent], now);
    const o = ingestEvents(t.db, auth, [b[1] as JournalEvent], now);
    expect(o).toMatchObject({ ok: false, error: 'invalid_event' });
    expect(!o.ok && o.issues?.[0]).toMatch(/^chain_break/);
    expect(count()).toBe(1);
  });

  it('detects a chain break against the next stored event', () => {
    const a = chainFor('till-1', 3);
    const b = chainFor('till-1', 3);
    ingestEvents(t.db, auth, [a[2] as JournalEvent], now);
    const o = ingestEvents(t.db, auth, [b[1] as JournalEvent], now);
    expect(o).toMatchObject({ ok: false, error: 'invalid_event' });
    expect(!o.ok && o.issues?.[0]).toMatch(/^chain_break/);
  });

  it('treats the same eventId twice in a batch as duplicate / conflict', () => {
    const [e] = chainFor('till-1', 1);
    const o = ok(ingestEvents(t.db, auth, [e, e], now));
    expect(o.results.map((r) => r.status)).toEqual(['stored', 'duplicate']);
    expect(count()).toBe(1);
  });

  it('calls onStored once with the count, only when something was stored; source restore', () => {
    const c = chainFor('till-1', 2);
    const onStored = vi.fn();
    ingestEvents(t.db, auth, c, now, { source: 'restore', onStored });
    expect(onStored).toHaveBeenCalledWith(2);
    ingestEvents(t.db, auth, c, now, { onStored });
    expect(onStored).toHaveBeenCalledTimes(1);
    expect(
      (t.db.prepare('SELECT DISTINCT source FROM events').get() as { source: string }).source,
    ).toBe('restore');
  });

  it('stores core KNOWN_EVENT with hash KNOWN_EVENT_HASH', () => {
    ok(ingestEvents(t.db, authFor('till-1'), [KNOWN_EVENT], now));
    const r = t.db.prepare('SELECT hash FROM events').get() as { hash: string };
    expect(r.hash).toBe(KNOWN_EVENT_HASH);
  });

  it('computes cloudAckedSeq from event_cloud_ack', () => {
    const c = chainFor('till-1', 4);
    ingestEvents(t.db, auth, c, now);
    const ack = t.db.prepare(
      "INSERT INTO event_cloud_ack (hub_seq, acked_at) SELECT hub_seq, '2026-12-05T00:00:00Z' FROM events WHERE seq = ?",
    );
    ack.run(1);
    ack.run(2);
    ack.run(4);
    expect(tillCursor(t.db, 'till-1').cloudAckedSeq).toBe(2);
    ack.run(3);
    expect(tillCursor(t.db, 'till-1').cloudAckedSeq).toBe(4);
  });

  it('caps gap rows for an absurd seq jump', () => {
    const c = chainFor('till-1', 1);
    ingestEvents(t.db, auth, c, now);
    t.db.exec('DROP TRIGGER events_no_update'); // simulate a far seq without 50k inserts
    t.db.prepare('UPDATE events SET seq = 50000 WHERE seq = 1').run();
    refreshGaps(t.db, 'till-1', now);
    const n = (t.db.prepare('SELECT COUNT(*) AS c FROM till_gaps').get() as { c: number }).c;
    expect(n).toBe(10_000);
  });
});
