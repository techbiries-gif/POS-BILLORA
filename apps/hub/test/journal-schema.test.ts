import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { canonicalJson } from '@pos-base/core';
import { KNOWN_EVENT } from '@pos-base/core/testing';
import { MIGRATIONS_DIR, openDb } from '../src/db/open.js';
import type { Db } from '../src/db/open.js';
import { migrate } from '../src/db/migrate.js';

let tmp: string;
let db: Db;
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-journal-'));
  db = openDb(path.join(tmp, 'hub.sqlite'));
  migrate(db, MIGRATIONS_DIR);
});
afterEach(() => {
  db.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

const INSERT = `INSERT INTO events (event_id, business_id, store_id, till_id, seq, type, business_date,
  occurred_at, actor_id, training, schema_version, prev_hash, hash, body, received_at, source)
  VALUES (@event_id, @business_id, @store_id, @till_id, @seq, @type, @business_date,
  @occurred_at, @actor_id, @training, @schema_version, @prev_hash, @hash, @body, @received_at, @source)`;

const row = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  event_id: KNOWN_EVENT.eventId,
  business_id: KNOWN_EVENT.businessId,
  store_id: KNOWN_EVENT.storeId,
  till_id: KNOWN_EVENT.tillId,
  seq: KNOWN_EVENT.seq,
  type: KNOWN_EVENT.type,
  business_date: KNOWN_EVENT.businessDate,
  occurred_at: KNOWN_EVENT.occurredAt,
  actor_id: KNOWN_EVENT.actorId,
  training: KNOWN_EVENT.training ? 1 : 0,
  schema_version: KNOWN_EVENT.schemaVersion,
  prev_hash: KNOWN_EVENT.prevHash,
  hash: KNOWN_EVENT.hash,
  body: canonicalJson(KNOWN_EVENT),
  received_at: '2026-12-07T00:00:00.000Z',
  source: 'till',
  ...over,
});

describe('journal schema', () => {
  it('inserts an event and assigns hub_seq', () => {
    const info = db.prepare(INSERT).run(row());
    expect(Number(info.lastInsertRowid)).toBe(1);
    const got = db.prepare('SELECT body FROM events').get() as { body: string };
    expect(got.body).toBe(canonicalJson(KNOWN_EVENT));
  });

  it('rejects UPDATE', () => {
    db.prepare(INSERT).run(row());
    expect(() => db.prepare("UPDATE events SET actor_id = 'x'").run()).toThrow(
      /journal is append-only/,
    );
  });

  it('rejects DELETE', () => {
    db.prepare(INSERT).run(row());
    expect(() => db.prepare('DELETE FROM events').run()).toThrow(/journal is append-only/);
  });

  it('rejects duplicate (till_id, seq) and duplicate event_id', () => {
    db.prepare(INSERT).run(row());
    expect(() => db.prepare(INSERT).run(row({ event_id: 'other' }))).toThrow(/UNIQUE/);
    expect(() => db.prepare(INSERT).run(row({ seq: 99 }))).toThrow(/UNIQUE/);
  });

  it('enforces CHECK constraints', () => {
    expect(() => db.prepare(INSERT).run(row({ training: 2 }))).toThrow(/CHECK/);
    expect(() => db.prepare(INSERT).run(row({ source: 'x' }))).toThrow(/CHECK/);
    expect(() => db.prepare(INSERT).run(row({ seq: 0 }))).toThrow(/CHECK/);
  });

  it('event_cloud_ack requires an existing event', () => {
    const ack = db.prepare('INSERT INTO event_cloud_ack (hub_seq, acked_at) VALUES (?, ?)');
    expect(() => ack.run(42, 'now')).toThrow(/FOREIGN KEY/);
    db.prepare(INSERT).run(row());
    expect(() => ack.run(1, 'now')).not.toThrow();
  });

  it('creates till_gaps and alerts', () => {
    db.prepare('INSERT INTO till_gaps VALUES (?, ?, ?)').run('till-1', 3, 'now');
    db.prepare('INSERT INTO alerts (kind, detail, created_at) VALUES (?, ?, ?)').run(
      'k',
      'd',
      'now',
    );
    expect(db.prepare('SELECT cleared_at FROM alerts').get()).toEqual({ cleared_at: null });
  });

  it('migrations never use till_seq or business_day', () => {
    for (const f of fs.readdirSync(MIGRATIONS_DIR).filter((n) => n.endsWith('.sql'))) {
      const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, f), 'utf8');
      expect(sql, f).not.toMatch(/\b(till_seq|business_day)\b/);
    }
  });
});
