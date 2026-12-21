/**
 * Hub SQLite migrations.
 *
 * RULE: migrations are ADDITIVE ONLY (expand only): new tables, new nullable or defaulted columns,
 * new indexes/triggers. Never DROP, RENAME, rebuild a table, delete rows, or add a NOT NULL column
 * without a DEFAULT.
 * WHY: the self-updater (ops/updater/updater.ts) rolls a failed update back to the previous
 * version after the new version has already migrated the DB. If the new version also accepted
 * sales, the DB cannot be restored from the pre-swap snapshot (BIR: never lose an invoice), so
 * the previous version must be able to run on the newer schema. Only additive changes allow that.
 * Enforced by test/migrations-additive.test.ts (src/db/migration-lint.ts). Applied migrations are
 * immutable; to change a column, add a new one and stop using the old one.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { Db } from './open.js';

const bootstrap = (db: Db): void => {
  db.exec(
    'CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL)',
  );
};

const listFiles = (dir: string): string[] =>
  fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.sql'))
    .sort();

const appliedSet = (db: Db): Set<string> => {
  const rows = db.prepare('SELECT name FROM schema_migrations').all() as { name: string }[];
  return new Set(rows.map((r) => r.name));
};

export const currentMigrations = (db: Db, dir: string): { pending: string[] } => {
  bootstrap(db);
  const done = appliedSet(db);
  return { pending: listFiles(dir).filter((f) => !done.has(f)) };
};

export const migrate = (db: Db, dir: string): { applied: string[] } => {
  const { pending } = currentMigrations(db, dir);
  const applied: string[] = [];
  const record = db.prepare('INSERT INTO schema_migrations (name, applied_at) VALUES (?, ?)');
  for (const name of pending) {
    const sql = fs.readFileSync(path.join(dir, name), 'utf8');
    db.transaction(() => {
      db.exec(sql);
      record.run(name, new Date().toISOString());
    })();
    applied.push(name);
  }
  return { applied };
};
