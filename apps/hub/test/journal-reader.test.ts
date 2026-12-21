import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { migrate } from '../src/db/migrate.js';
import { MIGRATIONS_DIR, openDb } from '../src/db/open.js';
import { chainFor } from '../test-support/fixtures.js';
import { readHubJournal } from '../test-support/journal-reader.js';

let dir = '';
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('readHubJournal', () => {
  it('returns one till events in seq order, read-only', () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'journal-reader-'));
    const db = openDb(path.join(dir, 'hub.sqlite'));
    migrate(db, MIGRATIONS_DIR);
    const chain = chainFor('till-1', 3);
    const ins = db.prepare(
      `INSERT INTO events (event_id, business_id, store_id, till_id, seq, type, business_date, occurred_at,
         actor_id, training, schema_version, prev_hash, hash, body, received_at, source)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, 'till')`,
    );
    for (const e of [...chain].reverse()) {
      ins.run(
        e.eventId,
        e.businessId,
        e.storeId,
        e.tillId,
        e.seq,
        e.type,
        e.businessDate,
        e.occurredAt,
        e.actorId,
        e.schemaVersion,
        e.prevHash,
        e.hash,
        JSON.stringify(e),
        '2026-12-07T00:00:00.000Z',
      );
    }
    db.close();
    expect(readHubJournal(dir, 'till-1')).toEqual(chain);
    expect(readHubJournal(dir, 'till-2')).toEqual([]);
  });
});
