import type { Db } from '../db/open.js';

export const GAP_THRESHOLD_MS = 10 * 60_000;
const ALERT_SEQS_LIMIT = 20;

export interface GapInfo {
  tillId: string;
  seq: number;
  ageMs: number;
}

/** Missing seqs that have been missing for longer than `thresholdMs`, per till, ascending. */
export const scanGaps = (db: Db, now: Date, thresholdMs: number = GAP_THRESHOLD_MS): GapInfo[] => {
  const rows = db
    .prepare('SELECT till_id, seq, first_seen_missing_at FROM till_gaps ORDER BY till_id, seq')
    .all() as Array<{ till_id: string; seq: number; first_seen_missing_at: string }>;
  const out: GapInfo[] = [];
  for (const r of rows) {
    const ageMs = now.getTime() - Date.parse(r.first_seen_missing_at);
    if (ageMs > thresholdMs) out.push({ tillId: r.till_id, seq: r.seq, ageMs });
  }
  return out;
};

/** Raises one open `till_gap` alert per till with old gaps; clears it once the till has none. */
export const reconcileGapAlerts = (
  db: Db,
  now: Date,
  thresholdMs: number = GAP_THRESHOLD_MS,
): GapInfo[] => {
  const gaps = scanGaps(db, now, thresholdMs);
  const byTill = new Map<string, number[]>();
  for (const g of gaps) {
    const list = byTill.get(g.tillId) ?? [];
    list.push(g.seq);
    byTill.set(g.tillId, list);
  }
  const at = now.toISOString();
  db.transaction(() => {
    const open = db
      .prepare(
        `SELECT id, json_extract(detail, '$.tillId') AS till_id FROM alerts
          WHERE kind = 'till_gap' AND cleared_at IS NULL`,
      )
      .all() as Array<{ id: number; till_id: string }>;
    const openTills = new Set(open.map((o) => o.till_id));
    const clear = db.prepare('UPDATE alerts SET cleared_at = ? WHERE id = ?');
    for (const o of open) if (!byTill.has(o.till_id)) clear.run(at, o.id);
    const ins = db.prepare(
      "INSERT INTO alerts (kind, detail, created_at) VALUES ('till_gap', ?, ?)",
    );
    for (const [tillId, seqs] of byTill) {
      if (openTills.has(tillId)) continue;
      ins.run(
        JSON.stringify({ tillId, seqs: seqs.slice(0, ALERT_SEQS_LIMIT), count: seqs.length }),
        at,
      );
    }
  })();
  return gaps;
};

export interface GapMonitorOpts {
  intervalMs?: number;
  now?: () => Date;
  thresholdMs?: number;
}

/** Runs reconcileGapAlerts on an interval (default every minute). */
export const startGapMonitor = (db: Db, opts: GapMonitorOpts = {}): { stop(): void } => {
  const now = opts.now ?? ((): Date => new Date());
  const timer = setInterval(() => {
    reconcileGapAlerts(db, now(), opts.thresholdMs ?? GAP_THRESHOLD_MS);
  }, opts.intervalMs ?? 60_000);
  timer.unref();
  return {
    stop(): void {
      clearInterval(timer);
    },
  };
};
