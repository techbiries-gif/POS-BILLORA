import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DbCorruptError, MIGRATIONS_DIR, openDb } from '../src/db/open.js';
import { currentMigrations, migrate } from '../src/db/migrate.js';

let tmp: string;
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-db-'));
});
afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('openDb', () => {
  it('sets durability pragmas', () => {
    const db = openDb(path.join(tmp, 'nested', 'hub.sqlite'));
    expect(db.pragma('journal_mode', { simple: true })).toBe('wal');
    expect(db.pragma('synchronous', { simple: true })).toBe(2);
    expect(db.pragma('foreign_keys', { simple: true })).toBe(1);
    expect(db.pragma('busy_timeout', { simple: true })).toBe(5000);
    db.close();
  });

  it('throws DbCorruptError on a garbage file', () => {
    const file = path.join(tmp, 'bad.sqlite');
    fs.writeFileSync(file, Buffer.alloc(4096, 0xab));
    expect(() => openDb(file)).toThrow(DbCorruptError);
  });
});

describe('migrate', () => {
  it('applies once when run twice', () => {
    const db = openDb(path.join(tmp, 'hub.sqlite'));
    const first = migrate(db, MIGRATIONS_DIR);
    expect(first.applied).toContain('001_init.sql');
    expect(migrate(db, MIGRATIONS_DIR).applied).toEqual([]);
    expect(currentMigrations(db, MIGRATIONS_DIR).pending).toEqual([]);
    db.close();
  });

  it('runs sorted, transactional migrations and reports pending', () => {
    const dir = path.join(tmp, 'mig');
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, '002_b.sql'), 'CREATE TABLE b (id INTEGER);');
    fs.writeFileSync(path.join(dir, '001_a.sql'), 'CREATE TABLE a (id INTEGER);');
    fs.writeFileSync(
      path.join(dir, '003_bad.sql'),
      'CREATE TABLE c (id INTEGER); SELECT * FROM nope;',
    );
    const db = openDb(path.join(tmp, 'hub.sqlite'));
    expect(currentMigrations(db, dir).pending).toEqual(['001_a.sql', '002_b.sql', '003_bad.sql']);
    expect(() => migrate(db, dir)).toThrow();
    const names = db.prepare('SELECT name FROM schema_migrations ORDER BY name').all();
    expect(names).toEqual([{ name: '001_a.sql' }, { name: '002_b.sql' }]);
    const c = db.prepare("SELECT name FROM sqlite_master WHERE name = 'c'").all();
    expect(c).toEqual([]);
    db.close();
  });
});

describe('migrations are expand-only', () => {
  it('contain no DROP or RENAME', () => {
    const files = fs.readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql'));
    expect(files.length).toBeGreaterThan(0);
    for (const f of files) {
      const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, f), 'utf8').replace(/--[^\n]*/g, '');
      expect(sql, `${f} must be expand-only`).not.toMatch(/\b(DROP|RENAME)\b/i);
    }
  });
});
