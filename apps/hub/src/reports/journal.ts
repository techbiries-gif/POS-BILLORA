import type { JournalEvent } from '@pos-base/core';
import type { Db } from '../db/open.js';

const parse = (rows: Array<{ body: string }>): JournalEvent[] =>
  rows.map((r) => JSON.parse(r.body) as JournalEvent);

/** All of one till's events in seq order. */
export const allTillEvents = (db: Db, tillId: string): JournalEvent[] =>
  parse(
    db.prepare('SELECT body FROM events WHERE till_id = ? ORDER BY seq').all(tillId) as Array<{
      body: string;
    }>,
  );

/** One till's events whose business date is in [from, to] (YYYY-MM-DD, inclusive), seq order. */
export const tillEventsInRange = (
  db: Db,
  tillId: string,
  from: string,
  to: string,
): JournalEvent[] =>
  parse(
    db
      .prepare(
        `SELECT body FROM events
          WHERE till_id = ? AND business_date >= ? AND business_date <= ?
          ORDER BY seq`,
      )
      .all(tillId, from, to) as Array<{ body: string }>,
  );

/** Live (non-training) voids and refunds of every till in the date range, by till then seq. */
export const voidEventsInRange = (db: Db, from: string, to: string): JournalEvent[] =>
  parse(
    db
      .prepare(
        `SELECT body FROM events
          WHERE type IN ('invoice.voided', 'line.voided', 'refund.issued')
            AND training = 0 AND business_date >= ? AND business_date <= ?
          ORDER BY till_id, seq`,
      )
      .all(from, to) as Array<{ body: string }>,
  );
