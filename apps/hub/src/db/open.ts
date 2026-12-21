import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';

export type Db = Database.Database;

export const MIGRATIONS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'migrations');

export class DbCorruptError extends Error {
  constructor(file: string, detail: string) {
    super(`database ${file} is corrupt: ${detail}`);
    this.name = 'DbCorruptError';
  }
}

const CORRUPT_CODES = new Set(['SQLITE_NOTADB', 'SQLITE_CORRUPT']);

export const openDb = (file: string): Db => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  let db: Db | undefined;
  try {
    db = new Database(file);
    db.pragma('journal_mode = WAL');
    db.pragma('synchronous = FULL');
    db.pragma('foreign_keys = ON');
    db.pragma('busy_timeout = 5000');
    const check = db.pragma('quick_check', { simple: true });
    if (check !== 'ok') throw new DbCorruptError(file, String(check));
    return db;
  } catch (e) {
    db?.close();
    if (e instanceof DbCorruptError) throw e;
    const code = (e as { code?: unknown }).code;
    if (typeof code === 'string' && CORRUPT_CODES.has(code)) {
      throw new DbCorruptError(file, (e as Error).message);
    }
    throw e;
  }
};
