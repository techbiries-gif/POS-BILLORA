import type { Db } from '../db/open.js';

export interface TillSeen {
  tillId: string;
  lastSeenAt: string;
  lastSkewSeconds: number | null;
}

export const touchTillSeen = (db: Db, tillId: string, now: Date): void => {
  db.prepare(
    `INSERT INTO till_seen (till_id, last_seen_at) VALUES (?, ?)
     ON CONFLICT (till_id) DO UPDATE SET last_seen_at = excluded.last_seen_at`,
  ).run(tillId, now.toISOString());
};

/** Records last-seen and the signed skew (received - occurred), seconds rounded to 0.1. */
export const recordTillSkew = (db: Db, tillId: string, now: Date, occurredAt: string): void => {
  const ms = Date.parse(occurredAt);
  if (Number.isNaN(ms)) return touchTillSeen(db, tillId, now);
  const skew = Math.round(((now.getTime() - ms) / 1000) * 10) / 10;
  db.prepare(
    `INSERT INTO till_seen (till_id, last_seen_at, last_skew_seconds) VALUES (?, ?, ?)
     ON CONFLICT (till_id) DO UPDATE SET
       last_seen_at = excluded.last_seen_at, last_skew_seconds = excluded.last_skew_seconds`,
  ).run(tillId, now.toISOString(), skew);
};

export const tillSeen = (db: Db): TillSeen[] =>
  (
    db
      .prepare('SELECT till_id, last_seen_at, last_skew_seconds FROM till_seen ORDER BY till_id')
      .all() as Array<{ till_id: string; last_seen_at: string; last_skew_seconds: number | null }>
  ).map((r) => ({
    tillId: r.till_id,
    lastSeenAt: r.last_seen_at,
    lastSkewSeconds: r.last_skew_seconds,
  }));

export interface TillHeadReport {
  seq: number;
  unsentSales: number;
}

/** Stores the till's reported journal head (call only after a successful ingest). */
export const recordTillHead = (db: Db, tillId: string, head: TillHeadReport, now: Date): void => {
  const at = now.toISOString();
  db.prepare(
    `INSERT INTO till_seen (till_id, last_seen_at, head_seq, unsent_sales, head_reported_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (till_id) DO UPDATE SET
       head_seq = excluded.head_seq, unsent_sales = excluded.unsent_sales,
       head_reported_at = excluded.head_reported_at`,
  ).run(tillId, at, head.seq, head.unsentSales, at);
};

export interface TillHeadRow {
  tillId: string;
  lastSeenAt: string;
  headSeq: number | null;
  /** Null until the till has sent a head with its events. */
  unsentSales: number | null;
}

export const tillHeads = (db: Db): TillHeadRow[] =>
  (
    db
      .prepare(
        'SELECT till_id, last_seen_at, head_seq, unsent_sales FROM till_seen ORDER BY till_id',
      )
      .all() as Array<{
      till_id: string;
      last_seen_at: string;
      head_seq: number | null;
      unsent_sales: number | null;
    }>
  ).map((r) => ({
    tillId: r.till_id,
    lastSeenAt: r.last_seen_at,
    headSeq: r.head_seq,
    unsentSales: r.unsent_sales,
  }));
