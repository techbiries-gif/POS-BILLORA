import type { JournalEvent } from '@pos-base/core';
import type { Db } from '../db/open.js';
import {
  CloudAuthRevokedError,
  CloudRejectedError,
  CloudUnavailableError,
} from '../cloud/client.js';
import type { CloudClient, PushResult, TillReport } from '../cloud/client.js';
import { hubContiguous } from '../journal/cursor.js';
import { tillHeads } from '../journal/seen.js';
import { latestStoreMaster } from '../master/store.js';
import { nextDelayMs } from './backoff.js';
import { MAX_TILL_REPORTS } from '@pos-base/cloud-contract';

export interface SyncUpOpts {
  batchSize?: number;
  idleMs?: number;
  now?: () => Date;
  rand?: () => number;
  /** Backoff sleep (test seam). Defaults to setTimeout. stop() cuts either short. */
  sleep?: (ms: number) => Promise<void>;
  /** Called with every backoff delay chosen. */
  onDelay?: (ms: number) => void;
  log?: (msg: string, detail?: object) => void;
  /** Longest gap between till reports to the cloud when nothing changed. Default 5 minutes. */
  reportEveryMs?: number;
  /** Wait after a failed till report before trying again. Default 30 seconds. */
  reportRetryMs?: number;
}

export interface SyncUpState {
  pending: number;
  lastOkAt?: string;
  lastError?: string;
}

export interface SyncUp {
  stop(): Promise<void>;
  kick(): void;
  state(): SyncUpState;
}

interface Row {
  hub_seq: number;
  till_id: string;
  seq: number;
  body: string;
}

const REPORT_MAX = MAX_TILL_REPORTS;

/** Report content without lastSeenAt, which changes on every request and is not worth a call. */
const reportKey = (r: TillReport[]): string =>
  JSON.stringify(r.map((x) => [x.tillId, x.hubContiguousSeq, x.headSeq, x.unsentSales]));

const message = (err: unknown): string => (err instanceof Error ? err.message : String(err));

export const startSyncUp = (db: Db, cloud: CloudClient, opts: SyncUpOpts = {}): SyncUp => {
  const batchSize = opts.batchSize ?? 500;
  const idleMs = opts.idleMs ?? 2000;
  const now = opts.now ?? ((): Date => new Date());
  const rand = opts.rand ?? Math.random;
  const log = opts.log ?? ((): void => undefined);

  const reportEveryMs = opts.reportEveryMs ?? 5 * 60_000;
  const reportRetryMs = opts.reportRetryMs ?? 30_000;
  let lastReportKey: string | undefined;
  let lastReportAt = 0;
  let lastReportTry = 0;

  /**
   * The hub's view of every known till: seen or holding events. headSeq = max(the till's reported head,
   * the hub's contiguous seq), so it is never behind what the hub itself holds.
   */
  const buildReports = (): TillReport[] => {
    const master = latestStoreMaster(db);
    if (!master) return [];
    const heads = new Map(tillHeads(db).map((h) => [h.tillId as string, h]));
    const out: TillReport[] = [];
    for (const t of master.tills) {
      const contiguous = hubContiguous(db, t.id);
      const seen = heads.get(t.id);
      const hasEvents = db.prepare('SELECT 1 FROM events WHERE till_id = ? LIMIT 1').get(t.id);
      if (!seen && !hasEvents) continue;
      out.push({
        tillId: t.id,
        hubContiguousSeq: contiguous,
        headSeq: Math.max(seen?.headSeq ?? 0, contiguous),
        // Unknown until the till has reported to this hub (e.g. after a restore): null, never "now".
        unsentSales: seen?.unsentSales ?? null,
        lastSeenAt: seen?.lastSeenAt ?? null,
      });
    }
    return out;
  };

  /** Sends the till reports when they changed (or every reportEveryMs). Never throws, never blocks pushing. */
  const maybeReport = async (): Promise<void> => {
    const at = now().getTime();
    if (at - lastReportTry < reportRetryMs && lastReportTry > lastReportAt) return;
    let reports: TillReport[];
    try {
      reports = buildReports();
    } catch (err) {
      log('till report build failed', { message: message(err) });
      return;
    }
    if (reports.length === 0) return;
    const key = reportKey(reports);
    if (key === lastReportKey && at - lastReportAt < reportEveryMs) return;
    lastReportTry = at;
    try {
      for (let i = 0; i < reports.length; i += REPORT_MAX) {
        await cloud.reportTills(reports.slice(i, i + REPORT_MAX));
      }
      lastReportKey = key;
      lastReportAt = at;
    } catch (err) {
      log('till report failed, will retry', { message: message(err) });
    }
  };

  let stopped = false;
  let kicked = false;
  let attempt = 0;
  let lastOkAt: string | undefined;
  let lastError: string | undefined;
  const stopWakers = new Set<() => void>();
  let idleWaker: (() => void) | undefined;

  const unparked = `NOT EXISTS (SELECT 1 FROM event_cloud_ack a WHERE a.hub_seq = e.hub_seq)
        AND NOT EXISTS (SELECT 1 FROM cloud_parked p WHERE p.hub_seq = e.hub_seq)`;
  const select = db.prepare(
    `SELECT e.hub_seq, e.till_id, e.seq, e.body FROM events e
      WHERE ${unparked} ORDER BY e.till_id, e.seq LIMIT ?`,
  );
  const countPending = db.prepare(`SELECT COUNT(*) AS c FROM events e WHERE ${unparked}`);
  const insAck = db.prepare(
    'INSERT OR IGNORE INTO event_cloud_ack (hub_seq, acked_at) VALUES (?, ?)',
  );
  const insPark = db.prepare(
    'INSERT OR IGNORE INTO cloud_parked (hub_seq, reason, parked_at) VALUES (?, ?, ?)',
  );
  const predAcked = db.prepare(
    `SELECT 1 FROM events p JOIN event_cloud_ack a ON a.hub_seq = p.hub_seq
      WHERE p.till_id = ? AND p.seq = ?`,
  );
  const insAlert = db.prepare('INSERT INTO alerts (kind, detail, created_at) VALUES (?, ?, ?)');
  const openAlert = db.prepare('SELECT 1 FROM alerts WHERE kind = ? AND cleared_at IS NULL');

  const alert = (kind: string, detail: object): void => {
    insAlert.run(kind, JSON.stringify(detail), now().toISOString());
  };

  /** Persist the results of one batch atomically. */
  const record = db.transaction(
    (rows: Row[], results: PushResult[]): { acked: number; parked: number } => {
      const byId = new Map(results.map((r) => [r.eventId, r]));
      const at = now().toISOString();
      const resultFor = (r: Row): PushResult | undefined =>
        byId.get((JSON.parse(r.body) as JournalEvent).eventId);
      let acked = 0;
      for (const r of rows) {
        const res = resultFor(r);
        if (res && (res.status === 'accepted' || res.status === 'duplicate')) {
          insAck.run(r.hub_seq, at);
          acked++;
        }
      }
      let parked = 0;
      for (const r of rows) {
        const res = resultFor(r);
        if (!res || (res.status !== 'conflict' && res.status !== 'rejected')) continue;
        const reason = res.reason ?? res.status;
        // chain_break while the predecessor is unacked: leave it, it is resent after the predecessor.
        if (/chain_break/.test(reason) && r.seq > 1 && !predAcked.get(r.till_id, r.seq - 1)) {
          continue;
        }
        insPark.run(r.hub_seq, reason, at);
        alert('cloud_rejected', {
          eventId: res.eventId,
          hubSeq: r.hub_seq,
          tillId: r.till_id,
          seq: r.seq,
          status: res.status,
          reason,
        });
        parked++;
      }
      return { acked, parked };
    },
  );

  const wait = (ms: number, idle: boolean): Promise<void> =>
    new Promise<void>((resolve) => {
      let timer: NodeJS.Timeout | undefined;
      const done = (): void => {
        if (timer) clearTimeout(timer);
        stopWakers.delete(done);
        if (idleWaker === done) idleWaker = undefined;
        resolve();
      };
      stopWakers.add(done);
      if (idle) idleWaker = done;
      if (opts.sleep && !idle) void opts.sleep(ms).then(done);
      else timer = setTimeout(done, ms);
    });

  const backoff = async (): Promise<void> => {
    const ms = nextDelayMs(attempt, rand);
    attempt++;
    opts.onDelay?.(ms);
    if (!stopped) await wait(ms, false);
  };

  const loop = async (): Promise<void> => {
    while (!stopped) {
      const rows = select.all(batchSize) as Row[];
      if (rows.length > 0) {
        let progressed: boolean;
        try {
          const results = await cloud.pushEvents(
            rows.map((r) => JSON.parse(r.body) as JournalEvent),
          );
          lastOkAt = now().toISOString();
          const { acked, parked } = record(rows, results);
          progressed = acked + parked > 0;
        } catch (err) {
          if (err instanceof CloudAuthRevokedError) {
            lastError = `cloud_auth_revoked: ${err.message}`;
            if (!openAlert.get('cloud_auth_revoked')) {
              alert('cloud_auth_revoked', { message: err.message });
            }
            log('sync-up stopped: credential revoked');
            return;
          }
          lastError = message(err);
          if (err instanceof CloudRejectedError) {
            alert('cloud_rejected', { batch: true, status: err.status, message: err.message });
          } else if (!(err instanceof CloudUnavailableError)) {
            log('sync-up unexpected error', { message: lastError });
          }
          await backoff();
          continue;
        }
        if (!progressed) {
          lastError = 'no progress: waiting on unacked predecessor';
          await backoff();
          continue;
        }
        attempt = 0;
        lastError = undefined;
        if (rows.length >= batchSize) continue;
      }
      if (stopped) break;
      await maybeReport();
      if (stopped) break;
      if (kicked) {
        kicked = false;
        continue;
      }
      await wait(idleMs, true);
      kicked = false;
    }
  };

  const running = loop().catch((err: unknown) => {
    lastError = message(err);
    log('sync-up crashed', { message: lastError });
  });

  return {
    kick(): void {
      kicked = true;
      idleWaker?.();
    },
    async stop(): Promise<void> {
      stopped = true;
      for (const w of [...stopWakers]) w();
      await running;
    },
    state(): SyncUpState {
      const pending = (countPending.get() as { c: number }).c;
      return {
        pending,
        ...(lastOkAt !== undefined ? { lastOkAt } : {}),
        ...(lastError !== undefined ? { lastError } : {}),
      };
    },
  };
};
