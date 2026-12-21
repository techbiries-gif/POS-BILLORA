import { describe, it, expect, beforeAll, beforeEach, afterAll, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as fsp from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { createHash, generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { buildRelease, type BuildReleaseOpts } from '../ops/build-release.js';
import { SignatureError, verifyRelease } from '../ops/verify-release.js';
import {
  checkAndApply,
  decideRollbackDb,
  inWindow,
  type UpdaterDeps,
} from '../ops/updater/updater.js';
import { openDb, MIGRATIONS_DIR, type Db } from '../src/db/open.js';
import { migrate } from '../src/db/migrate.js';
import { FakeCloud } from '../test-support/fake-cloud.js';
import { loadConfig } from '../src/config.js';

const migrationsDir = path.join(import.meta.dirname, '..', 'src', 'db', 'migrations');
const w = (p: string, c: string, mode?: number): void => {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, c, mode === undefined ? {} : { mode });
};

let tmp: string;
let pub: KeyObject;
let priv: KeyObject;
let baseOpts: BuildReleaseOpts;
const bundles = new Map<string, { bytes: Buffer; sig: string }>();

const build = async (version: string): Promise<{ bytes: Buffer; sig: string }> => {
  const hit = bundles.get(version);
  if (hit) return hit;
  const r = await buildRelease({
    ...baseOpts,
    version,
    outDir: path.join(tmp, `out-${version}`),
  });
  const b = {
    bytes: fs.readFileSync(r.tarball),
    sig: fs.readFileSync(r.sigFile, 'utf8').trim(),
  };
  bundles.set(version, b);
  return b;
};

beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'updater-test-'));
  ({ publicKey: pub, privateKey: priv } = generateKeyPairSync('ed25519'));
  const i = path.join(tmp, 'in');
  w(path.join(i, 'app/src/main.js'), 'console.log("hub")');
  w(path.join(i, 'node/bin/node'), '#!/bin/sh\necho fake', 0o755);
  w(path.join(i, 'till/index.html'), '<html></html>');
  w(path.join(i, 'dl/pos-print-helper-windows-x64.exe'), 'win');
  w(path.join(i, 'dl/pos-print-helper-linux-x64'), 'lin');
  w(path.join(i, 'dl/pos-print-helper.apk'), 'apk');
  baseOpts = {
    version: '0.0.0',
    outDir: path.join(tmp, 'out'),
    inputs: {
      appDir: path.join(i, 'app'),
      nodeDir: path.join(i, 'node'),
      tillDistDir: path.join(i, 'till'),
      downloadsDir: path.join(i, 'dl'),
      migrationsDir,
      helpers: [
        { platform: 'windows', version: '0.3.0', file: 'pos-print-helper-windows-x64.exe' },
        { platform: 'linux', version: '0.3.0', file: 'pos-print-helper-linux-x64' },
        { platform: 'android', version: '0.3.0', file: 'pos-print-helper.apk' },
      ],
    },
    minHelperVersion: '0.2.0',
    nodeVersion: '22.11.0',
    signingKey: priv,
  };
});
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

let root: string;
let dataDir: string;
let db: Db;
let cloud: FakeCloud;
let restarts: number;
let readyz: () => boolean;
let nowDate: Date;
let renameImpl: typeof fsp.rename;

const inside = (): Date => new Date(2026, 11, 7, 3, 0, 0); // 03:00 local, inside 02:00-05:00
const rel = (v: string): string => path.join('releases', v);

/** Install a release as the running one (as the installer would). */
const install = async (version: string): Promise<void> => {
  const b = await build(version);
  const f = path.join(tmp, `inst-${version}.tar.zst`);
  fs.writeFileSync(f, b.bytes);
  fs.writeFileSync(`${f}.sig`, b.sig);
  await verifyRelease(f, `${f}.sig`, pub, path.join(root, 'releases', version));
  fs.symlinkSync(rel(version), path.join(root, 'current'));
};

const publish = async (version: string, channel = 'stable'): Promise<void> => {
  const b = await build(version);
  cloud.setRelease(
    channel,
    { version, path: `releases/${version}.tar.zst`, sha256: 'unused', signature: b.sig },
    b.bytes,
  );
};

const current = (): string => fs.readlinkSync(path.join(root, 'current'));

const deps = (over: Partial<UpdaterDeps> = {}): UpdaterDeps => ({
  cloud,
  fs: { ...fsp, rename: (a, b) => renameImpl(a, b) },
  service: {
    restart: async () => {
      restarts++;
    },
    stop: async () => {},
  },
  http: { readyz: async () => readyz() },
  now: () => nowDate,
  config: loadConfig({}, '/nonexistent/hub.json'),
  paths: { root, dataDir },
  db,
  publicKey: pub,
  sleep: async () => {},
  timeoutMs: 60_000,
  pollMs: 2_000,
  ...over,
});

const addEvent = (n: number, type: string, tillId: string, shiftId: string, at: string): void => {
  db.prepare(
    `INSERT INTO events (event_id, business_id, store_id, till_id, seq, type, business_date,
       occurred_at, actor_id, training, schema_version, prev_hash, hash, body, received_at, source)
     VALUES (?, 'b', 's', ?, ?, ?, '2026-12-07', ?, 'a', 0, 1, 'p', 'h', ?, ?, 'till')`,
  ).run(`e${n}-${tillId}`, tillId, n, type, at, JSON.stringify({ payload: { shiftId } }), at);
};

beforeEach(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'updater-root-'));
  dataDir = path.join(root, 'data');
  fs.mkdirSync(dataDir);
  db = openDb(path.join(dataDir, 'hub.sqlite'));
  migrate(db, MIGRATIONS_DIR);
  cloud = new FakeCloud();
  restarts = 0;
  readyz = () => true;
  nowDate = inside();
  renameImpl = fsp.rename;
  await install('1.0.0');
});
afterEach(() => {
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
});

describe('inWindow', () => {
  it('handles plain and midnight-crossing windows', () => {
    const at = (h: number, m: number): Date => new Date(2026, 11, 7, h, m);
    expect(inWindow(at(3, 0), { start: '02:00', end: '05:00' })).toBe(true);
    expect(inWindow(at(5, 0), { start: '02:00', end: '05:00' })).toBe(false);
    expect(inWindow(at(23, 30), { start: '22:00', end: '04:00' })).toBe(true);
    expect(inWindow(at(3, 59), { start: '22:00', end: '04:00' })).toBe(true);
    expect(inWindow(at(12, 0), { start: '22:00', end: '04:00' })).toBe(false);
  });
});

describe('checkAndApply', () => {
  it('no release / same version -> up_to_date, nothing downloaded', async () => {
    expect(await checkAndApply(deps())).toBe('up_to_date');
    await publish('1.0.0');
    expect(await checkAndApply(deps())).toBe('up_to_date');
    expect(cloud.calls.downloadRelease).toBe(0);
  });

  it('compares versions numerically (1.10.0 > 1.9.0)', async () => {
    fs.rmSync(path.join(root, 'current'));
    fs.rmSync(path.join(root, 'releases'), { recursive: true });
    await install('1.9.0');
    await publish('1.10.0');
    expect(await checkAndApply(deps())).toBe('applied');
    expect(current()).toBe(rel('1.10.0'));
  });

  it('outside the window -> deferred, release prepared and not re-downloaded', async () => {
    await publish('1.1.0');
    nowDate = new Date(2026, 11, 7, 12, 0);
    expect(await checkAndApply(deps())).toBe('deferred');
    expect(current()).toBe(rel('1.0.0'));
    expect(fs.existsSync(path.join(root, 'releases', '1.1.0', 'manifest.json'))).toBe(true);
    expect(restarts).toBe(0);
    expect(cloud.calls.downloadRelease).toBe(1);
    nowDate = inside();
    expect(await checkAndApply(deps())).toBe('applied');
    expect(cloud.calls.downloadRelease).toBe(1);
  });

  it('open shift (any till) -> deferred; closed shift does not block', async () => {
    await publish('1.1.0');
    addEvent(1, 'shift.opened', 'till-1', 's1', '2026-12-01T10:00:00Z');
    addEvent(2, 'shift.closed', 'till-1', 's1', '2026-12-01T18:00:00Z');
    addEvent(1, 'shift.opened', 'till-2', 's9', '2026-12-01T10:00:00Z');
    expect(await checkAndApply(deps())).toBe('deferred');
    expect(current()).toBe(rel('1.0.0'));
    addEvent(2, 'shift.closed', 'till-2', 's9', '2026-12-01T19:00:00Z');
    expect(await checkAndApply(deps())).toBe('applied');
  });

  it('recent ingest or print job (< 10 min) -> deferred', async () => {
    await publish('1.1.0');
    const recent = new Date(nowDate.getTime() - 5 * 60_000).toISOString();
    addEvent(1, 'sale.completed', 'till-1', 's1', recent);
    expect(await checkAndApply(deps())).toBe('deferred');
    nowDate = new Date(nowDate.getTime() + 30 * 60_000); // the ingest is now stale
    const recentJob = new Date(nowDate.getTime() - 5 * 60_000).toISOString();
    db.prepare(
      `INSERT INTO print_jobs (job_id, till_id, printer_id, doc, kick_drawer, state, created_at, updated_at)
       VALUES ('j1','t','p','[]',0,'printed',?,?)`,
    ).run(recentJob, recentJob);
    expect(await checkAndApply(deps())).toBe('deferred');
    const old = new Date(nowDate.getTime() - 11 * 60_000).toISOString();
    db.prepare('UPDATE print_jobs SET updated_at = ?').run(old);
    expect(await checkAndApply(deps())).toBe('applied');
  });

  it('good release -> applied: symlink flipped, snapshot taken, restarted once', async () => {
    await publish('1.1.0');
    expect(await checkAndApply(deps())).toBe('applied');
    expect(current()).toBe(rel('1.1.0'));
    expect(restarts).toBe(1);
    expect(fs.readdirSync(path.join(dataDir, 'snapshots')).length).toBe(1);
    expect(fs.existsSync(path.join(root, 'releases', '.incoming'))).toBe(false);
    expect(fs.readdirSync(root).filter((n) => n.startsWith('current.tmp'))).toEqual([]);
  });

  it('readyz never ok -> rolled_back, old symlink, restarted twice, alert raised', async () => {
    await publish('1.1.0');
    readyz = () => false;
    let slept = 0;
    const r = await checkAndApply(
      deps({
        sleep: async (ms) => {
          slept += ms;
        },
      }),
    );
    expect(r).toBe('rolled_back');
    expect(current()).toBe(rel('1.0.0'));
    expect(restarts).toBe(2);
    expect(slept).toBeGreaterThanOrEqual(58_000);
    expect(slept).toBeLessThanOrEqual(62_000);
    // no events accepted -> the snapshot was restored (DB handle reopened by the updater)
    const d2 = openDb(path.join(dataDir, 'hub.sqlite'));
    const a = d2.prepare("SELECT kind FROM alerts WHERE kind = 'update_rolled_back'").all();
    d2.close();
    expect(a.length).toBe(1);
    db = openDb(path.join(dataDir, 'hub.sqlite'));
    // the bad version is not retried on every run
    expect(await checkAndApply(deps())).toBe('up_to_date');
    expect(cloud.calls.downloadRelease).toBe(1);
  });

  it('restart throwing counts as a failed update -> rolled_back', async () => {
    await publish('1.1.0');
    let n = 0;
    const r = await checkAndApply(
      deps({
        service: {
          restart: async () => {
            if (n++ === 0) throw new Error('systemctl failed');
          },
          stop: async () => {},
        },
      }),
    );
    expect(r).toBe('rolled_back');
    expect(current()).toBe(rel('1.0.0'));
    expect(n).toBe(2);
  });

  it('readyz becomes ok partway -> applied', async () => {
    await publish('1.1.0');
    let calls = 0;
    readyz = () => ++calls >= 5;
    expect(await checkAndApply(deps())).toBe('applied');
    expect(current()).toBe(rel('1.1.0'));
  });

  it('bad signature -> SignatureError, no files changed', async () => {
    const b = await build('1.1.0');
    const other = generateKeyPairSync('ed25519').privateKey;
    const badSig = sign(null, createHash('sha256').update(b.bytes).digest(), other).toString(
      'base64',
    );
    cloud.setRelease(
      'stable',
      { version: '1.1.0', path: 'r/1.1.0', sha256: 'x', signature: badSig },
      b.bytes,
    );
    const before = fs.readdirSync(path.join(root, 'releases')).sort();
    await expect(checkAndApply(deps())).rejects.toBeInstanceOf(SignatureError);
    expect(fs.readdirSync(path.join(root, 'releases')).sort()).toEqual(before);
    expect(current()).toBe(rel('1.0.0'));
    expect(restarts).toBe(0);
  });

  it('manifest version differing from the advertised version is rejected', async () => {
    const b = await build('1.1.0');
    cloud.setRelease(
      'stable',
      { version: '1.2.0', path: 'r/x', sha256: 'x', signature: b.sig },
      b.bytes,
    );
    await expect(checkAndApply(deps())).rejects.toThrow(/version/);
    expect(fs.existsSync(path.join(root, 'releases', '1.2.0'))).toBe(false);
    expect(current()).toBe(rel('1.0.0'));
  });

  it('crash at the symlink swap -> old release still current; re-run applies cleanly', async () => {
    await publish('1.1.0');
    renameImpl = async (a, b) => {
      if (String(b) === path.join(root, 'current')) throw new Error('simulated crash');
      return fsp.rename(a, b);
    };
    await expect(checkAndApply(deps())).rejects.toThrow('simulated crash');
    expect(current()).toBe(rel('1.0.0'));
    expect(restarts).toBe(0);
    // leftover temp symlink (as after a real kill -9) is cleaned by the next run
    fs.symlinkSync('releases/1.1.0', path.join(root, 'current.tmp-99999'));
    renameImpl = fsp.rename;
    expect(await checkAndApply(deps())).toBe('applied');
    expect(current()).toBe(rel('1.1.0'));
    expect(fs.readdirSync(root).filter((n) => n.startsWith('current.tmp'))).toEqual([]);
  });

  it('keeps the 3 newest releases, never current or previous', async () => {
    for (const v of ['0.9.0', '0.9.5']) {
      fs.cpSync(path.join(root, 'releases', '1.0.0'), path.join(root, 'releases', v), {
        recursive: true,
      });
    }
    await publish('1.1.0');
    expect(await checkAndApply(deps())).toBe('applied');
    expect(fs.readdirSync(path.join(root, 'releases')).sort()).toEqual(['0.9.5', '1.0.0', '1.1.0']);
  });
});

describe('rollback and the hub database', () => {
  const dbFile = (): string => path.join(dataDir, 'hub.sqlite');
  const readLive = <T>(fn: (d: Db) => T): T => {
    const d = openDb(dbFile());
    try {
      return fn(d);
    } finally {
      d.close();
    }
  };
  const eventIds = (): string[] =>
    readLive((d) =>
      (
        d.prepare('SELECT event_id FROM events ORDER BY hub_seq').all() as { event_id: string }[]
      ).map((r) => r.event_id),
    );

  it('never healthy and no events accepted -> pre-swap snapshot restored', async () => {
    addEvent(1, 'sale.completed', 'till-1', 's1', '2026-12-01T10:00:00Z');
    await publish('1.1.0');
    readyz = () => false;
    let stopped = 0;
    const r = await checkAndApply(
      deps({
        service: {
          restart: async () => {
            restarts++;
            // the new version migrates the schema (additively) while starting
            if (restarts === 1) db.exec('ALTER TABLE till_seen ADD COLUMN new_col TEXT');
          },
          stop: async () => {
            stopped++;
          },
        },
      }),
    );
    expect(r).toBe('rolled_back');
    expect(stopped).toBe(1);
    const cols = readLive((d) =>
      (d.prepare('PRAGMA table_info(till_seen)').all() as { name: string }[]).map((c) => c.name),
    );
    expect(cols).not.toContain('new_col'); // DB content equals the pre-swap snapshot
    expect(eventIds()).toEqual(['e1-till-1']);
    const n = readLive((d) =>
      d.prepare("SELECT COUNT(*) AS n FROM alerts WHERE kind = 'update_rolled_back'").get(),
    );
    expect(n).toEqual({ n: 1 });
  });

  it('new version accepted an event before failing health -> newer DB kept', async () => {
    addEvent(1, 'sale.completed', 'till-1', 's1', '2026-12-01T10:00:00Z');
    await publish('1.1.0');
    readyz = () => false;
    let stopped = 0;
    const r = await checkAndApply(
      deps({
        service: {
          restart: async () => {
            restarts++;
            if (restarts === 1)
              addEvent(2, 'sale.completed', 'till-1', 's1', '2026-12-07T03:00:30Z');
          },
          stop: async () => {
            stopped++;
          },
        },
      }),
    );
    expect(r).toBe('rolled_back');
    expect(current()).toBe(rel('1.0.0'));
    expect(stopped).toBe(1); // always stopped before the decision
    expect(eventIds()).toEqual(['e1-till-1', 'e2-till-1']);
    const kept = db.prepare("SELECT kind FROM alerts WHERE kind = 'update_rollback_db_kept'").all();
    expect(kept.length).toBe(1);
  });

  it('stops the service BEFORE reading the live journal: a last-moment sale keeps the DB', async () => {
    addEvent(1, 'sale.completed', 'till-1', 's1', '2026-12-01T10:00:00Z');
    await publish('1.1.0');
    readyz = () => false;
    const r = await checkAndApply(
      deps({
        service: {
          restart: async () => {
            restarts++;
          },
          // the dying new version accepts one more sale just before it stops
          stop: async () => addEvent(2, 'sale.completed', 'till-1', 's1', '2026-12-07T03:01:00Z'),
        },
      }),
    );
    expect(r).toBe('rolled_back');
    expect(eventIds()).toEqual(['e1-till-1', 'e2-till-1']);
    const kept = readLive((d) =>
      d.prepare("SELECT COUNT(*) AS n FROM alerts WHERE kind = 'update_rollback_db_kept'").get(),
    );
    expect(kept).toEqual({ n: 1 });
  });

  it('stop() throwing -> never restore, keep the live DB', async () => {
    addEvent(1, 'sale.completed', 'till-1', 's1', '2026-12-01T10:00:00Z');
    await publish('1.1.0');
    readyz = () => false;
    const r = await checkAndApply(
      deps({
        service: {
          restart: async () => {
            restarts++;
            if (restarts === 1) db.exec('ALTER TABLE till_seen ADD COLUMN new_col TEXT');
          },
          stop: async () => {
            throw new Error('systemctl stop failed');
          },
        },
      }),
    );
    expect(r).toBe('rolled_back');
    const cols = readLive((d) =>
      (d.prepare('PRAGMA table_info(till_seen)').all() as { name: string }[]).map((c) => c.name),
    );
    expect(cols).toContain('new_col'); // live DB untouched
    const kept = db.prepare("SELECT kind FROM alerts WHERE kind = 'update_rollback_db_kept'").all();
    expect(kept.length).toBe(1);
  });
});

describe('decideRollbackDb', () => {
  it('restores only when the journal did not grow', () => {
    const s = { count: 3, maxHubSeq: 3 };
    expect(decideRollbackDb(s, { count: 3, maxHubSeq: 3 })).toBe('restore_snapshot');
    expect(decideRollbackDb(s, { count: 4, maxHubSeq: 4 })).toBe('keep_live');
    expect(decideRollbackDb(s, { count: 3, maxHubSeq: 5 })).toBe('keep_live');
    expect(decideRollbackDb(s, null)).toBe('keep_live'); // live DB unreadable: never overwrite
  });
});
