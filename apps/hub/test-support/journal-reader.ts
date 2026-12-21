/**
 * Read-only view of the hub's SQLite journal for the whole-system e2e. Opens the database file
 * `readonly` (the hub may still be running) and maps rows back to core `JournalEvent`s the same way
 * `src/journal/query.ts` does: the `body` column holds the whole sealed event as JSON.
 */
import * as path from 'node:path';
import Database from 'better-sqlite3';
import type { JournalEvent } from '@pos-base/core';

const DB_FILE = 'hub.sqlite';

/** Every journal event of `tillId` in seq order, read straight from `<dataDir>/hub.db`. */
export const readHubJournal = (dataDir: string, tillId: string): JournalEvent[] => {
  const db = new Database(path.join(dataDir, DB_FILE), { readonly: true, fileMustExist: true });
  try {
    const rows = db
      .prepare('SELECT body FROM events WHERE till_id = ? ORDER BY seq')
      .all(tillId) as Array<{ body: string }>;
    return rows.map((r) => JSON.parse(r.body) as JournalEvent);
  } finally {
    db.close();
  }
};
