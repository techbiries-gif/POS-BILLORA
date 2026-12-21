import type { Db } from '../db/open.js';

import type { TillCursor } from '../../contract/index.js';

export type { TillCursor };

/** Max gap rows recorded per till, so a wild seq jump (1 then 1,000,000) cannot bloat till_gaps. */
export const MAX_GAP_ROWS = 10_000;
const MISSING_REPORT_LIMIT = 100;

/** Missing seqs below the highest seen, ascending, stopping once `limit` are collected. */
export const missingSeqs = (db: Db, tillId: string, limit: number): number[] => {
  const out: number[] = [];
  const first = db.prepare('SELECT MIN(seq) AS m FROM events WHERE till_id = ?').get(tillId) as {
    m: number | null;
  };
  if (first.m === null) return out;
  for (let s = 1; s < first.m && out.length < limit; s++) out.push(s);
  const stmt = db.prepare(
    `SELECT after, nxt FROM (
       SELECT e.seq AS after,
              (SELECT MIN(x.seq) FROM events x WHERE x.till_id = e.till_id AND x.seq > e.seq) AS nxt
         FROM events e WHERE e.till_id = ?
     ) WHERE nxt IS NOT NULL AND nxt > after + 1 ORDER BY after`,
  );
  for (const r of stmt.iterate(tillId) as Iterable<{ after: number; nxt: number }>) {
    for (let s = r.after + 1; s < r.nxt && out.length < limit; s++) out.push(s);
    if (out.length >= limit) break;
  }
  return out;
};

export const hubContiguous = (db: Db, tillId: string): number => {
  const has1 = db.prepare('SELECT 1 FROM events WHERE till_id = ? AND seq = 1').get(tillId);
  if (!has1) return 0;
  const r = db
    .prepare(
      `SELECT e.seq AS s FROM events e
        WHERE e.till_id = ?
          AND NOT EXISTS (SELECT 1 FROM events n WHERE n.till_id = e.till_id AND n.seq = e.seq + 1)
        ORDER BY e.seq LIMIT 1`,
    )
    .get(tillId) as { s: number } | undefined;
  return r?.s ?? 0;
};

export const tillCursor = (db: Db, tillId: string): TillCursor => {
  const hub = hubContiguous(db, tillId);
  const unacked = db
    .prepare(
      `SELECT MIN(e.seq) AS s FROM events e
         LEFT JOIN event_cloud_ack a ON a.hub_seq = e.hub_seq
        WHERE e.till_id = ? AND a.hub_seq IS NULL`,
    )
    .get(tillId) as { s: number | null };
  const cloud = unacked.s === null ? hub : Math.min(hub, unacked.s - 1);
  return {
    hubContiguousSeq: hub,
    cloudAckedSeq: cloud,
    missing: missingSeqs(db, tillId, MISSING_REPORT_LIMIT),
  };
};

/** Syncs till_gaps with events: adds newly missing seqs (earliest first-seen kept), drops filled ones. */
export const refreshGaps = (db: Db, tillId: string, now: () => Date): void => {
  db.prepare(
    'DELETE FROM till_gaps WHERE till_id = ? AND seq IN (SELECT seq FROM events WHERE till_id = ?)',
  ).run(tillId, tillId);
  const at = now().toISOString();
  const ins = db.prepare(
    'INSERT OR IGNORE INTO till_gaps (till_id, seq, first_seen_missing_at) VALUES (?, ?, ?)',
  );
  for (const s of missingSeqs(db, tillId, MAX_GAP_ROWS)) ins.run(tillId, s, at);
};
