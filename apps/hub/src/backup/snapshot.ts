import * as fs from 'node:fs';
import * as path from 'node:path';
import Database from 'better-sqlite3';
import type { Db } from '../db/open.js';
import { CloudUnavailableError, type CloudClient } from '../cloud/client.js';
import { nextDelayMs } from '../sync/backoff.js';

export const SNAPSHOT_RE = /^hub-\d{8}-\d{4}(-\d+)?\.sqlite$/;
const ALERT_KIND = 'snapshot_upload_failed';

export interface SnapshotLog {
  info(msg: string): void;
  warn(msg: string): void;
  error(msg: string): void;
}

const pad = (n: number, w = 2): string => String(n).padStart(w, '0');

/** hub-YYYYMMDD-HHmm from the Date's local fields (box runs Asia/Manila). */
const stamp = (d: Date): string =>
  `${pad(d.getFullYear(), 4)}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}`;

/**
 * Consistent online copy of the live DB (VACUUM INTO runs inside a read
 * transaction, so concurrent writers in WAL mode are not blocked).
 */
export const takeSnapshot = (db: Db, dataDir: string, now: Date): string => {
  const dir = path.join(dataDir, 'snapshots');
  fs.mkdirSync(dir, { recursive: true });
  const base = `hub-${stamp(now)}`;
  let file = path.join(dir, `${base}.sqlite`);
  for (let n = 2; fs.existsSync(file); n++) file = path.join(dir, `${base}-${n}.sqlite`);
  // VACUUM INTO accepts a bound parameter; no quote escaping needed.
  db.prepare('VACUUM INTO ?').run(file);
  return file;
};

/** Oldest first: by stamp, then by the numeric collision suffix (`-2` is newer than none, `-10` than `-9`). */
const snapshotOrder = (a: string, b: string): number => {
  const parse = (n: string): [string, number] => {
    const m = /^(hub-.*?)(?:-(\d+))?\.sqlite$/.exec(n);
    return [m?.[1] ?? n, m?.[2] === undefined ? 1 : Number(m[2])];
  };
  const [sa, na] = parse(a);
  const [sb, nb] = parse(b);
  return sa < sb ? -1 : sa > sb ? 1 : na - nb;
};

/** Deletes all but the `keep` newest snapshot files; returns deleted names. */
export const pruneSnapshots = (dir: string, keep = 7): string[] => {
  if (!fs.existsSync(dir)) return [];
  const names = fs
    .readdirSync(dir)
    .filter((n) => SNAPSHOT_RE.test(n))
    .sort(snapshotOrder);
  const doomed = names.slice(0, Math.max(0, names.length - keep));
  for (const n of doomed) fs.rmSync(path.join(dir, n), { force: true });
  return doomed;
};

export interface UploadOptions {
  attempts?: number;
  sleep?: (ms: number) => Promise<void>;
  rand?: () => number;
}

const defaultSleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** Returns true on success. Never deletes the local file. */
export const uploadWithRetry = async (
  cloud: CloudClient,
  db: Db,
  name: string,
  file: string,
  opts: UploadOptions = {},
): Promise<boolean> => {
  const attempts = opts.attempts ?? 5;
  const sleep = opts.sleep ?? defaultSleep;
  const rand = opts.rand ?? Math.random;
  let lastErr: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      await cloud.uploadSnapshot(name, file);
      db.prepare('UPDATE alerts SET cleared_at = ? WHERE kind = ? AND cleared_at IS NULL').run(
        new Date().toISOString(),
        ALERT_KIND,
      );
      return true;
    } catch (err) {
      lastErr = err;
      if (!(err instanceof CloudUnavailableError)) break;
      if (i < attempts - 1) await sleep(nextDelayMs(i, rand));
    }
  }
  db.prepare('INSERT INTO alerts (kind, detail, created_at) VALUES (?, ?, ?)').run(
    ALERT_KIND,
    JSON.stringify({
      name,
      error: lastErr instanceof Error ? lastErr.message : String(lastErr),
    }),
    new Date().toISOString(),
  );
  return false;
};

export interface SnapshotDeps {
  db: Db;
  dataDir: string;
  cloud: CloudClient | null;
  now: () => Date;
  sleep?: (ms: number) => Promise<void>;
  log: SnapshotLog;
}

/** Exit code: 0 ok (or upload skipped), 1 upload failed. */
export const runSnapshotCommand = async (deps: SnapshotDeps): Promise<number> => {
  const file = takeSnapshot(deps.db, deps.dataDir, deps.now());
  const name = path.basename(file);
  deps.log.info(`snapshot written: ${name}`);
  const deleted = pruneSnapshots(path.dirname(file));
  if (deleted.length > 0) deps.log.info(`pruned ${deleted.length} old snapshot(s)`);
  if (deps.cloud === null) {
    deps.log.info('hub not claimed; skipping snapshot upload');
    return 0;
  }
  const opts: UploadOptions = deps.sleep ? { sleep: deps.sleep } : {};
  const ok = await uploadWithRetry(deps.cloud, deps.db, name, file, opts);
  if (!ok) {
    deps.log.error(`snapshot upload failed for ${name}; local copy kept`);
    return 1;
  }
  deps.log.info(`snapshot uploaded: ${name}`);
  return 0;
};

export interface JournalStats {
  count: number;
  maxHubSeq: number;
}

/** Size of the event journal; hub_seq is AUTOINCREMENT and rows are never deleted. */
export const journalStats = (db: Db): JournalStats => {
  const r = db
    .prepare('SELECT COUNT(*) AS n, COALESCE(MAX(hub_seq), 0) AS m FROM events')
    .get() as {
    n: number;
    m: number;
  };
  return { count: r.n, maxHubSeq: r.m };
};

/** Journal stats of a snapshot file, read-only. */
export const snapshotJournalStats = (file: string): JournalStats => {
  const db = new Database(file, { readonly: true });
  try {
    return journalStats(db);
  } finally {
    db.close();
  }
};

/**
 * Replaces the live DB file with a snapshot. The hub service must be stopped and every connection
 * to the live file closed first. Stale -wal/-shm files are removed so they cannot replay old
 * pages over the restored file.
 */
export const restoreSnapshotFile = (snapshot: string, liveFile: string): void => {
  const tmp = `${liveFile}.restore-${process.pid}`;
  fs.copyFileSync(snapshot, tmp);
  for (const ext of ['-wal', '-shm']) fs.rmSync(`${liveFile}${ext}`, { force: true });
  fs.renameSync(tmp, liveFile);
};
