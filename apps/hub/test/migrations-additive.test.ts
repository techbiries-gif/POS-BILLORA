import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { findNonAdditive } from '../src/db/migration-lint.js';
import { MIGRATIONS_DIR, openDb } from '../src/db/open.js';
import { migrate } from '../src/db/migrate.js';

/**
 * Applied migrations are immutable. A file listed here is a known non-additive migration that was
 * judged safe for updater rollback; give the file name and the reason. Empty today.
 */
const ALLOWED: Record<string, string> = {};

describe('hub migrations are additive only (updater rollback safety)', () => {
  it('every migration file passes the additive-only check', () => {
    const files = fs.readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql'));
    expect(files.length).toBeGreaterThan(0);
    const bad: string[] = [];
    for (const f of files) {
      if (f in ALLOWED) continue;
      const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, f), 'utf8');
      for (const v of findNonAdditive(sql)) bad.push(`${f}: ${v}`);
    }
    expect(bad).toEqual([]);
  });

  it('flags DROP, RENAME and ALTER ... DROP/RENAME', () => {
    expect(findNonAdditive('DROP TABLE events;')).not.toEqual([]);
    expect(findNonAdditive('drop index if exists i;')).not.toEqual([]);
    expect(findNonAdditive('DROP VIEW v;')).not.toEqual([]);
    expect(findNonAdditive('DROP TRIGGER t;')).not.toEqual([]);
    expect(findNonAdditive('ALTER TABLE t RENAME TO u;')).not.toEqual([]);
    expect(findNonAdditive('ALTER TABLE t RENAME COLUMN a TO b;')).not.toEqual([]);
    expect(findNonAdditive('ALTER TABLE t DROP COLUMN c;')).not.toEqual([]);
  });

  it('flags a table rebuild, a NOT NULL column with no default, and data deletes', () => {
    const rebuild = 'CREATE TABLE x_new (a); INSERT INTO x_new SELECT a FROM x; DROP TABLE x;';
    expect(findNonAdditive(rebuild).length).toBeGreaterThan(0);
    expect(findNonAdditive('ALTER TABLE t ADD COLUMN c TEXT NOT NULL;')).not.toEqual([]);
    expect(findNonAdditive('DELETE FROM t;')).not.toEqual([]);
  });

  it('allows additive changes and ignores comments and string literals', () => {
    const ok = `-- never DROP anything here
      CREATE TABLE a (id INTEGER PRIMARY KEY, note TEXT DEFAULT 'DROP TABLE');
      CREATE INDEX a_idx ON a (id);
      ALTER TABLE a ADD COLUMN c INTEGER;
      ALTER TABLE a ADD COLUMN d INTEGER NOT NULL DEFAULT 0;
      CREATE TRIGGER a_no_update BEFORE UPDATE ON a BEGIN SELECT RAISE(ABORT, 'x'); END;`;
    expect(findNonAdditive(ok)).toEqual([]);
  });
});

describe('previous schema keeps working on the latest schema (rollback safety)', () => {
  it('journal and print-job statements written against the first schema still run', () => {
    const db = openDb(':memory:');
    migrate(db, MIGRATIONS_DIR);
    // Statements as the earlier hub issued them: only the original columns are named.
    db.prepare(
      `INSERT INTO events (event_id, business_id, store_id, till_id, seq, type, business_date,
         occurred_at, actor_id, training, schema_version, prev_hash, hash, body, received_at, source)
       VALUES ('e1','b','s','t',1,'sale.completed','2026-12-01','2026-12-01T00:00:00Z','a',0,1,'p','h','{}','2026-12-01T00:00:00Z','till')`,
    ).run();
    expect(db.prepare('SELECT COUNT(*) AS n FROM events WHERE till_id = ?').get('t')).toEqual({
      n: 1,
    });
    db.prepare(
      `INSERT INTO print_jobs (job_id, till_id, printer_id, doc, kick_drawer, state, created_at, updated_at)
       VALUES ('j1','t','p','[]',0,'queued','2026-12-01T00:00:00Z','2026-12-01T00:00:00Z')`,
    ).run();
    expect(db.prepare('SELECT state FROM print_jobs WHERE job_id = ?').get('j1')).toEqual({
      state: 'queued',
    });
    db.close();
  });
});
