import { tillStatus } from '@pos-base/core';
import type { StatusResponse } from '../../contract/index.js';
import type { Db } from '../db/open.js';
import { tillCursor } from '../journal/cursor.js';
import { tillSeen } from '../journal/seen.js';
import { isTillRetired, latestStoreMaster } from '../master/store.js';

/** A till whose clock differs from the hub by more than this is flagged. */
export const SKEW_WARNING_SECONDS = 120;
const MAX_ALERTS = 50;

export type PrinterState = StatusResponse['printers'][number];

export interface StatusDeps {
  db: Db;
  now: () => Date;
  hub?: { hubId: string; hostname: string };
  version: string;
  cert?: () => { notAfter: Date } | null;
  clockSynced: () => Promise<boolean>;
  syncUp?: { state(): { pending: number; lastOkAt?: string; lastError?: string } };
  printerStates?: () => PrinterState[];
}

const countPending = (db: Db): number =>
  (
    db
      .prepare(
        `SELECT COUNT(*) AS n FROM events e
          WHERE NOT EXISTS (SELECT 1 FROM event_cloud_ack a WHERE a.hub_seq = e.hub_seq)
            AND NOT EXISTS (SELECT 1 FROM cloud_parked p WHERE p.hub_seq = e.hub_seq)`,
      )
      .get() as { n: number }
  ).n;

const openGapCount = (db: Db, tillId: string): number =>
  (db.prepare('SELECT COUNT(*) AS n FROM till_gaps WHERE till_id = ?').get(tillId) as { n: number })
    .n;

/** The status snapshot served at GET /v1/status and rendered at /hub. Holds no secrets. */
export const buildStatus = async (deps: StatusDeps): Promise<StatusResponse> => {
  const { db } = deps;
  const seen = new Map(tillSeen(db).map((s) => [s.tillId, s]));
  const master = latestStoreMaster(db);
  const tillIds = master
    ? master.tills.filter((t) => !isTillRetired(t)).map((t) => t.id as string)
    : [...seen.keys()];

  const retiring = new Set(
    (master?.tills ?? []).filter((t) => tillStatus(t) === 'retiring').map((t) => t.id as string),
  );

  const sync = deps.syncUp?.state();
  const cert = deps.cert?.() ?? null;

  const alerts = (
    db
      .prepare(
        `SELECT kind, detail, created_at FROM alerts WHERE cleared_at IS NULL
          ORDER BY created_at DESC, id DESC LIMIT ?`,
      )
      .all(MAX_ALERTS) as Array<{ kind: string; detail: string; created_at: string }>
  ).map((a) => ({ kind: a.kind, detail: a.detail, createdAt: a.created_at }));

  return {
    hubId: deps.hub?.hubId ?? '',
    version: deps.version,
    hostname: deps.hub?.hostname ?? '',
    certNotAfter: cert ? cert.notAfter.toISOString() : null,
    clockSynced: await deps.clockSynced(),
    cloud: {
      lastOkAt: sync?.lastOkAt ?? null,
      pendingEvents: sync ? sync.pending : countPending(db),
      lastError: sync?.lastError ?? null,
    },
    printers: deps.printerStates?.() ?? [],
    tills: tillIds.map((id) => {
      const s = seen.get(id);
      const skewSeconds = s?.lastSkewSeconds ?? null;
      return {
        id,
        lastSeenAt: s?.lastSeenAt ?? null,
        cursor: tillCursor(db, id),
        openGaps: openGapCount(db, id),
        skewSeconds,
        skewWarning: skewSeconds !== null && Math.abs(skewSeconds) > SKEW_WARNING_SECONDS,
        ...(retiring.has(id) ? { status: 'retiring' as const } : {}),
      };
    }),
    alerts,
  };
};
