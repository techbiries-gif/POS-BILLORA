import type { Db } from '../db/open.js';
import type { Logger } from '../log.js';
import {
  CloudAuthRevokedError,
  CloudRejectedError,
  CloudUnavailableError,
  type CloudClient,
} from '../cloud/client.js';
import { latestStoreMaster, saveStoreMaster } from '../master/store.js';
import { nextDelayMs } from './backoff.js';

export type PullOutcome = 'updated' | 'unchanged' | 'invalid' | 'offline' | 'revoked';

export interface SyncDownOptions {
  intervalMs?: number;
  now?: () => Date;
  rand?: () => number;
  log?: Logger;
}

export interface SyncDown {
  stop(): Promise<void>;
  pullNow(): Promise<PullOutcome>;
  state(): { version: number | null; lastOkAt?: string; lastError?: string };
}

const raiseAlert = (db: Db, kind: string, detail: string, now: Date): void => {
  const dup = db
    .prepare('SELECT 1 FROM alerts WHERE kind = ? AND detail = ? AND cleared_at IS NULL')
    .get(kind, detail);
  if (dup) return;
  db.prepare('INSERT INTO alerts (kind, detail, created_at) VALUES (?, ?, ?)').run(
    kind,
    detail,
    now.toISOString(),
  );
};

const clearAlerts = (db: Db, kind: string, now: Date): void => {
  db.prepare('UPDATE alerts SET cleared_at = ? WHERE kind = ? AND cleared_at IS NULL').run(
    now.toISOString(),
    kind,
  );
};

export const startSyncDown = (db: Db, cloud: CloudClient, opts: SyncDownOptions = {}): SyncDown => {
  const intervalMs = opts.intervalMs ?? 60_000;
  const now = opts.now ?? ((): Date => new Date());
  const rand = opts.rand ?? Math.random;
  const log = opts.log;

  let stopped = false;
  let revoked = false;
  let attempt = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let inFlight: Promise<PullOutcome> | undefined;
  let lastOkAt: string | undefined;
  let lastError: string | undefined;

  const pullOnce = async (): Promise<PullOutcome> => {
    if (revoked) return 'revoked';
    const known = latestStoreMaster(db)?.version ?? 0;
    try {
      const res = await cloud.pullMaster(known);
      if ('unchanged' in res) {
        attempt = 0;
        lastOkAt = now().toISOString();
        return 'unchanged';
      }
      const saved = saveStoreMaster(db, res, now());
      if (!saved.ok) {
        const detail = JSON.stringify({ version: res.version, errors: saved.errors });
        raiseAlert(db, 'master_invalid', detail, now());
        lastError = `invalid master v${res.version}`;
        log?.warn({ errors: saved.errors }, 'pulled master data rejected');
        attempt = 0;
        return 'invalid';
      }
      attempt = 0;
      lastOkAt = now().toISOString();
      lastError = undefined;
      clearAlerts(db, 'master_invalid', now());
      return saved.applied ? 'updated' : 'unchanged';
    } catch (e) {
      if (e instanceof CloudAuthRevokedError) {
        revoked = true;
        lastError = e.message;
        raiseAlert(db, 'cloud_auth_revoked', e.message, now());
        return 'revoked';
      }
      if (e instanceof CloudUnavailableError || e instanceof CloudRejectedError) {
        lastError = e.message;
        attempt++;
        return 'offline';
      }
      throw e;
    }
  };

  /** Pulls are serialised: a call waits for any pull already running. */
  const pullNow = (): Promise<PullOutcome> => {
    const prev = inFlight ?? Promise.resolve<PullOutcome>('unchanged');
    const tracked: Promise<PullOutcome> = prev
      .then(
        () => pullOnce(),
        () => pullOnce(),
      )
      .finally(() => {
        if (inFlight === tracked) inFlight = undefined;
      });
    inFlight = tracked;
    return tracked;
  };

  const schedule = (delay: number): void => {
    if (stopped || revoked) return;
    timer = setTimeout(() => {
      timer = undefined;
      pullNow()
        .then((outcome) => {
          schedule(
            outcome === 'offline'
              ? Math.min(nextDelayMs(attempt - 1, rand), intervalMs)
              : intervalMs,
          );
        })
        .catch((e: unknown) => {
          lastError = e instanceof Error ? e.message : String(e);
          log?.error({ err: e }, 'sync-down pull crashed');
          schedule(intervalMs);
        });
    }, delay);
  };

  schedule(0);

  return {
    pullNow,
    async stop(): Promise<void> {
      stopped = true;
      if (timer) clearTimeout(timer);
      timer = undefined;
      try {
        await inFlight;
      } catch {
        /* already reported */
      }
    },
    state() {
      const s: { version: number | null; lastOkAt?: string; lastError?: string } = {
        version: latestStoreMaster(db)?.version ?? null,
      };
      if (lastOkAt !== undefined) s.lastOkAt = lastOkAt;
      if (lastError !== undefined) s.lastError = lastError;
      return s;
    },
  };
};
