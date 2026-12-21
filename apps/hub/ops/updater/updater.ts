/**
 * Hub self-updater (runs as root from a systemd timer; `pos-hub-updater check|apply|rollback`).
 *
 * Layout under `paths.root` (/opt/pos-hub in production):
 *   releases/<ver>/        unpacked, verified releases
 *   releases/.incoming/    scratch for the download + unpack in progress
 *   releases/.failed/<ver> marker: this version was rolled back, do not retry it
 *   current -> releases/<ver>   (relative symlink, swapped atomically)
 *
 * Failure policy (acceptance: every failure path leaves the previous release running):
 *  - Cloud unreachable / download error: the error propagates, nothing changed.
 *  - Bad signature or manifest (SignatureError / ManifestError from verify-release): `.incoming`
 *    is deleted, nothing else is touched, the error PROPAGATES (not one of the four outcomes).
 *    The CLI logs it and raises the `update_verify_failed` alert.
 *  - Crash/throw before or during the symlink swap: `current` is only ever changed by one atomic
 *    rename, so it still points at the old release; stale `current.tmp-*` files are cleaned on
 *    the next run.
 *  - New release does not become ready (restart throws, or /readyz not OK within 60 s): swap
 *    back, restart, alert `update_rolled_back`, mark the version failed, return 'rolled_back'.
 *    The new version has already migrated the DB. If it accepted NO events, the pre-swap snapshot
 *    is restored (service stopped first, file replaced, restarted). If it accepted events, the live DB
 *    is KEPT (BIR: never lose an invoice) and alert `update_rollback_db_kept` is raised; that is
 *    safe because hub migrations are additive only (see src/db/migrate.ts).
 */
import * as fsp from 'node:fs/promises';
import * as path from 'node:path';
import { execFile } from 'node:child_process';
import * as https from 'node:https';
import { fileURLToPath } from 'node:url';
import type { KeyObject } from 'node:crypto';
import { verifyRelease, ManifestError, type ReleaseManifest } from '../verify-release.js';
import { RELEASE_PUBLIC_KEY_PEM } from '../release-key.js';
import { openDb, type Db } from '../../src/db/open.js';
import {
  takeSnapshot,
  journalStats,
  snapshotJournalStats,
  restoreSnapshotFile,
  type JournalStats,
} from '../../src/backup/snapshot.js';
import { loadConfig, type HubConfig } from '../../src/config.js';
import { createSupabaseCloud } from '../../src/cloud/supabase.js';
import type { CloudClient } from '../../src/cloud/client.js';

export type UpdateOutcome = 'up_to_date' | 'applied' | 'deferred' | 'rolled_back';

export type UpdaterFs = Pick<
  typeof fsp,
  'mkdir' | 'rm' | 'rename' | 'symlink' | 'readlink' | 'readdir' | 'readFile' | 'writeFile'
>;

export interface UpdaterDeps {
  cloud: Pick<CloudClient, 'latestRelease' | 'downloadRelease'>;
  /** node:fs/promises by default; injectable so tests can make `rename` throw (simulated crash). */
  fs: UpdaterFs;
  service: { restart(): Promise<void>; stop(): Promise<void> };
  http: { readyz(): Promise<boolean> };
  now: () => Date;
  config: Pick<HubConfig, 'updateWindow' | 'releaseChannel'>;
  paths: { root: string; dataDir: string };
  /** Hub DB (activity gate, open-shift gate, snapshot, alerts). */
  db: Db;
  publicKey?: KeyObject | string;
  sleep?: (ms: number) => Promise<void>;
  /** Total readyz wait, default 60 000. */
  timeoutMs?: number;
  /** Interval between readyz polls, default 2 000. */
  pollMs?: number;
  log?: { info(m: string): void; warn(m: string): void };
}

export interface ApplyOptions {
  /** Skip the window / activity / open-shift gate (still verifies and rolls back). */
  force?: boolean;
}

const QUIET_MS = 10 * 60_000;
const VERSION_RE = /^\d+\.\d+\.\d+$/;

// ---- helpers ----

const parseVersion = (v: string): [number, number, number] => {
  if (!VERSION_RE.test(v)) throw new ManifestError(`bad version string: ${v}`);
  const [a, b, c] = v.split('.').map(Number);
  return [a ?? 0, b ?? 0, c ?? 0];
};

/** Numeric x.y.z compare: negative, 0, positive. */
export const compareVersions = (a: string, b: string): number => {
  const x = parseVersion(a);
  const y = parseVersion(b);
  return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
};

const minutes = (hhmm: string): number => {
  const [h, m] = hhmm.split(':').map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
};

/** Local-time 'HH:MM' window [start, end); may cross midnight. start === end means always open. */
export const inWindow = (now: Date, win: { start: string; end: string }): boolean => {
  const t = now.getHours() * 60 + now.getMinutes();
  const s = minutes(win.start);
  const e = minutes(win.end);
  if (s === e) return true;
  return s < e ? t >= s && t < e : t >= s || t < e;
};

const recentActivity = (db: Db, now: Date): boolean => {
  const cutoff = now.getTime() - QUIET_MS;
  const latest = (sql: string): number => {
    const row = db.prepare(sql).get() as { m: string | null } | undefined;
    const t = row?.m ? Date.parse(row.m) : NaN;
    return Number.isNaN(t) ? 0 : t;
  };
  return (
    latest('SELECT MAX(received_at) AS m FROM events') > cutoff ||
    latest('SELECT MAX(updated_at) AS m FROM print_jobs') > cutoff
  );
};

/** A till is in an open shift when its last shift.opened has no later shift.closed for that shiftId. */
const anyOpenShift = (db: Db): boolean => {
  const rows = db
    .prepare(
      `SELECT till_id, type, json_extract(body, '$.payload.shiftId') AS shift_id
         FROM events WHERE type IN ('shift.opened', 'shift.closed') ORDER BY till_id, seq`,
    )
    .all() as Array<{ till_id: string; type: string; shift_id: string | null }>;
  const open = new Map<string, string | null>();
  for (const r of rows) {
    if (r.type === 'shift.opened') open.set(r.till_id, r.shift_id);
    else if (open.get(r.till_id) === r.shift_id) open.set(r.till_id, null);
  }
  return [...open.values()].some((v) => v !== null);
};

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

const exists = async (fs: UpdaterFs, p: string): Promise<boolean> =>
  fs.readFile(p).then(
    () => true,
    () => false,
  );

const currentVersion = async (fs: UpdaterFs, root: string): Promise<string> => {
  const raw = await fs.readFile(path.join(root, 'current', 'manifest.json'), 'utf8');
  return (JSON.parse(raw) as ReleaseManifest).version;
};

/** Atomically point `current` at `releases/<ver>` (temp symlink + rename). */
const swapTo = async (fs: UpdaterFs, root: string, ver: string): Promise<void> => {
  const tmp = path.join(root, `current.tmp-${process.pid}`);
  await fs.rm(tmp, { force: true });
  try {
    await fs.symlink(path.join('releases', ver), tmp);
    await fs.rename(tmp, path.join(root, 'current'));
  } catch (e) {
    await fs.rm(tmp, { force: true });
    throw e;
  }
};

const cleanStaleTemps = async (fs: UpdaterFs, root: string): Promise<void> => {
  for (const n of await fs.readdir(root)) {
    if (n.startsWith('current.tmp-')) await fs.rm(path.join(root, n), { force: true });
  }
};

const releaseDirs = async (fs: UpdaterFs, root: string): Promise<string[]> =>
  (await fs.readdir(path.join(root, 'releases')))
    .filter((n) => VERSION_RE.test(n))
    .sort((a, b) => compareVersions(b, a)); // newest first

/** Keep the 3 newest releases plus `current` and `previous`; delete the rest. */
const prune = async (fs: UpdaterFs, root: string, keepExtra: string[]): Promise<void> => {
  const all = await releaseDirs(fs, root);
  const keep = new Set([...all.slice(0, 3), ...keepExtra]);
  for (const v of all) {
    if (!keep.has(v)) await fs.rm(path.join(root, 'releases', v), { recursive: true, force: true });
  }
};

const prepare = async (
  deps: UpdaterDeps,
  info: { version: string; path: string; signature: string },
): Promise<void> => {
  const { fs, paths } = deps;
  const releases = path.join(paths.root, 'releases');
  const incoming = path.join(releases, '.incoming');
  await fs.rm(incoming, { recursive: true, force: true });
  await fs.mkdir(incoming, { recursive: true });
  try {
    const tarball = path.join(incoming, `pos-hub-${info.version}-linux-x64.tar.zst`);
    await deps.cloud.downloadRelease(info.path, tarball);
    await fs.writeFile(`${tarball}.sig`, `${info.signature}\n`);
    const v = await verifyRelease(
      tarball,
      `${tarball}.sig`,
      deps.publicKey ?? RELEASE_PUBLIC_KEY_PEM,
      path.join(incoming, 'unpacked'),
    );
    if (v.manifest.version !== info.version) {
      throw new ManifestError(
        `version mismatch: cloud advertised ${info.version}, bundle is ${v.manifest.version}`,
      );
    }
    await fs.rename(v.dir, path.join(releases, info.version));
  } finally {
    await fs.rm(incoming, { recursive: true, force: true });
  }
};

export type RollbackDbDecision = 'restore_snapshot' | 'keep_live';

/**
 * Pure rule: restore the pre-swap snapshot only when the journal did not grow. Anything else
 * (events added, journal shrank, live DB unreadable) keeps the live DB.
 */
export const decideRollbackDb = (
  snapshot: JournalStats,
  live: JournalStats | null,
): RollbackDbDecision =>
  live !== null && live.count === snapshot.count && live.maxHubSeq === snapshot.maxHubSeq
    ? 'restore_snapshot'
    : 'keep_live';

const waitReady = async (deps: UpdaterDeps): Promise<boolean> => {
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const total = deps.timeoutMs ?? 60_000;
  const step = deps.pollMs ?? 2_000;
  for (let waited = 0; ; waited += step) {
    if (await deps.http.readyz().catch(() => false)) return true;
    if (waited + step > total) return false;
    await sleep(step);
  }
};

// ---- main entry ----

export const checkAndApply = async (
  deps: UpdaterDeps,
  opts: ApplyOptions = {},
): Promise<UpdateOutcome> => {
  const { fs, paths, db } = deps;
  const root = paths.root;
  const log = deps.log ?? { info: () => {}, warn: () => {} };
  await cleanStaleTemps(fs, root);

  const info = await deps.cloud.latestRelease(deps.config.releaseChannel);
  if (info === null) return 'up_to_date';
  parseVersion(info.version); // also guards the path we build from it
  const oldVer = await currentVersion(fs, root);
  if (compareVersions(info.version, oldVer) <= 0) return 'up_to_date';
  if (await exists(fs, path.join(root, 'releases', '.failed', info.version))) return 'up_to_date';

  // Prepare (download + verify + unpack) is safe at any time; keep the result for the next run.
  const dir = path.join(root, 'releases', info.version);
  if (!(await exists(fs, path.join(dir, 'manifest.json')))) {
    await fs.mkdir(path.join(root, 'releases'), { recursive: true });
    await prepare(deps, info);
    log.info(`release ${info.version} downloaded, verified and unpacked`);
  }

  if (opts.force !== true) {
    const now = deps.now();
    if (!inWindow(now, deps.config.updateWindow) || recentActivity(db, now) || anyOpenShift(db)) {
      return 'deferred';
    }
  }

  const snapFile = takeSnapshot(db, paths.dataDir, deps.now());
  const snapStats = snapshotJournalStats(snapFile);
  await swapTo(fs, root, info.version);

  let ready = false;
  let why = 'readyz did not return OK within the timeout';
  try {
    await deps.service.restart();
    ready = await waitReady(deps);
  } catch (e) {
    why = `restart failed: ${(e as Error).message}`;
  }

  if (ready) {
    await prune(fs, root, [info.version, oldVer]);
    log.info(`updated ${oldVer} -> ${info.version}`);
    return 'applied';
  }

  log.warn(`update to ${info.version} failed (${why}); rolling back to ${oldVer}`);
  await swapTo(fs, root, oldVer);
  await fs.mkdir(path.join(root, 'releases', '.failed'), { recursive: true });
  await fs.writeFile(path.join(root, 'releases', '.failed', info.version), `${why}\n`);

  // Stop the new release FIRST so no sale can land after we measure the journal.
  let stopError: string | null = null;
  try {
    await deps.service.stop();
  } catch (e) {
    stopError = (e as Error).message;
    log.warn(`stop before rollback decision failed: ${stopError}`);
  }
  let live: JournalStats | null = null;
  try {
    live = journalStats(db);
  } catch (e) {
    log.warn(`cannot read the live journal after the failed update: ${(e as Error).message}`);
  }
  let alertDb = db;
  let dbNote: string;
  if (stopError === null && decideRollbackDb(snapStats, live) === 'restore_snapshot') {
    const liveFile = path.join(paths.dataDir, 'hub.sqlite');
    db.close();
    restoreSnapshotFile(snapFile, liveFile);
    alertDb = openDb(liveFile);
    dbNote = 'hub DB restored from the pre-swap snapshot (no events were accepted)';
    log.warn(dbNote);
  } else {
    const gained = live === null ? 'unknown' : String(live.count - snapStats.count);
    dbNote =
      stopError === null
        ? `newer hub DB kept: events accepted by ${info.version}: ${gained}`
        : `newer hub DB kept: could not stop the service (${stopError}), so no restore`;
    log.warn(`${dbNote}; not restoring the snapshot, previous release runs on the additive schema`);
    raiseAlert(
      db,
      'update_rollback_db_kept',
      `${info.version} -> ${oldVer}: ${dbNote}`,
      deps.now(),
    );
  }
  await deps.service.restart().catch((e: unknown) => {
    log.warn(`restart after rollback failed: ${(e as Error).message}`);
  });
  raiseAlert(
    alertDb,
    'update_rolled_back',
    `${info.version} -> ${oldVer}: ${why}; ${dbNote}`,
    deps.now(),
  );
  if (alertDb !== db) alertDb.close();
  return 'rolled_back';
};

/** Manual rollback: point `current` at the newest release directory that is not current. */
export const rollback = async (deps: UpdaterDeps): Promise<string> => {
  const { fs, paths } = deps;
  const cur = await currentVersion(fs, paths.root);
  const prev = (await releaseDirs(fs, paths.root)).find((v) => v !== cur);
  if (prev === undefined) throw new Error('no previous release to roll back to');
  await swapTo(fs, paths.root, prev);
  await deps.service.restart();
  return prev;
};

// ---- real adapters (production only; not exercised on macOS) ----

/**
 * Health probe: HTTPS GET https://127.0.0.1:<httpsPort>/readyz. The hub's certificate is issued
 * for the LAN hostname, not 127.0.0.1, so certificate verification is disabled. This is a
 * loopback-only liveness probe whose response is only compared to 200 - nothing sensitive is sent.
 */
export const httpReadyz = (httpsPort: number): UpdaterDeps['http'] => ({
  readyz: () =>
    new Promise<boolean>((resolve) => {
      const req = https.get(
        {
          host: '127.0.0.1',
          port: httpsPort,
          path: '/readyz',
          rejectUnauthorized: false,
          timeout: 3000,
        },
        (res) => {
          res.resume();
          resolve(res.statusCode === 200);
        },
      );
      req.on('timeout', () => req.destroy());
      req.on('error', () => resolve(false));
    }),
});

/** `systemctl restart pos-hub` (needs root + systemd; not runnable on this Mac). */
export const systemctlService = (): UpdaterDeps['service'] => ({
  stop: () =>
    new Promise<void>((resolve, reject) => {
      execFile('systemctl', ['stop', 'pos-hub'], (err) => (err ? reject(err) : resolve()));
    }),
  restart: () =>
    new Promise<void>((resolve, reject) => {
      execFile('systemctl', ['restart', 'pos-hub'], (err) => (err ? reject(err) : resolve()));
    }),
});

export const main = async (argv: string[], env: NodeJS.ProcessEnv): Promise<number> => {
  const cmd = argv[0];
  if (cmd !== 'check' && cmd !== 'apply' && cmd !== 'rollback') {
    console.error('usage: pos-hub-updater check|apply [--force]|rollback');
    return 2;
  }
  const config = loadConfig(env);
  const root = env.POS_HUB_ROOT ?? '/opt/pos-hub';
  const db = openDb(path.join(config.dataDir, 'hub.sqlite'));
  const log = {
    info: (m: string) => console.log(m),
    warn: (m: string) => console.error(m),
  };
  const deps: UpdaterDeps = {
    cloud: createSupabaseCloud({ dataDir: config.dataDir }),
    fs: fsp,
    service: systemctlService(),
    http: httpReadyz(config.httpsPort),
    now: () => new Date(),
    config,
    paths: { root, dataDir: config.dataDir },
    db,
    log,
  };
  try {
    if (cmd === 'rollback') {
      log.info(`rolled back to ${await rollback(deps)}`);
      return 0;
    }
    log.info(await checkAndApply(deps, { force: cmd === 'apply' && argv.includes('--force') }));
    return 0;
  } catch (e) {
    const name = (e as Error).name;
    if (name === 'SignatureError' || name === 'ManifestError') {
      raiseAlert(db, 'update_verify_failed', (e as Error).message, new Date());
    }
    log.warn((e as Error).message);
    return 1;
  } finally {
    db.close();
  }
};

if (
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main(process.argv.slice(2), process.env).then(
    (code) => process.exit(code),
    (e: unknown) => {
      console.error(e);
      process.exit(1);
    },
  );
}
