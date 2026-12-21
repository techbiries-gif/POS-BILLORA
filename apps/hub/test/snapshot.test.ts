import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { openDb, MIGRATIONS_DIR, type Db } from '../src/db/open.js';
import { migrate } from '../src/db/migrate.js';
import {
  takeSnapshot,
  pruneSnapshots,
  uploadWithRetry,
  runSnapshotCommand,
} from '../src/backup/snapshot.js';
import { runCli } from '../src/cli.js';
import { FakeCloud } from '../test-support/fake-cloud.js';

let dir: string;
let db: Db;
const quiet = { info: () => {}, warn: () => {}, error: () => {} };
const noSleep = async (): Promise<void> => {};
const at = (s: string): Date => new Date(s); // local-time string, no zone suffix
const HERE = path.dirname(fileURLToPath(import.meta.url));

const addEvent = (d: Db, n: number): void => {
  d.prepare(
    `INSERT INTO events (event_id, business_id, store_id, till_id, seq, type, business_date,
       occurred_at, actor_id, training, schema_version, prev_hash, hash, body, received_at, source)
     VALUES (?, 'b', 's', 't', ?, 'sale.completed', '2026-12-07', 'x', 'a', 0, 1, 'p', 'h', '{}', 'x', 'till')`,
  ).run(`e${n}`, n);
};

const countEvents = (d: { prepare: Db['prepare'] }): number =>
  (d.prepare('SELECT count(*) AS c FROM events').get() as { c: number }).c;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'snap-'));
  db = openDb(path.join(dir, 'hub.sqlite'));
  migrate(db, MIGRATIONS_DIR);
});
afterEach(() => {
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('takeSnapshot', () => {
  it('writes a local-time named, consistent snapshot while the main DB keeps taking writes', () => {
    for (let i = 1; i <= 5; i++) addEvent(db, i);
    const file = takeSnapshot(db, dir, at('2026-12-07T04:00:00'));
    expect(file).toBe(path.join(dir, 'snapshots', 'hub-20261207-0400.sqlite'));

    // writes continue on a second connection after the snapshot
    const other = openDb(path.join(dir, 'hub.sqlite'));
    for (let i = 6; i <= 8; i++) addEvent(other, i);
    other.close();

    const snap = new Database(file, { readonly: true });
    expect(snap.pragma('quick_check', { simple: true })).toBe('ok');
    expect(countEvents(snap)).toBe(5);
    snap.close();
    expect(countEvents(db)).toBe(8);
  });

  it('adds -2, -3 when the name exists', () => {
    const now = at('2026-12-07T04:00:00');
    expect(path.basename(takeSnapshot(db, dir, now))).toBe('hub-20261207-0400.sqlite');
    expect(path.basename(takeSnapshot(db, dir, now))).toBe('hub-20261207-0400-2.sqlite');
    expect(path.basename(takeSnapshot(db, dir, now))).toBe('hub-20261207-0400-3.sqlite');
  });

  it('handles a data dir containing a single quote', () => {
    const odd = path.join(dir, "it's");
    const file = takeSnapshot(db, odd, at('2026-12-07T04:00:00'));
    expect(fs.existsSync(file)).toBe(true);
  });
});

describe('pruneSnapshots', () => {
  it('keeps the newest 7 matching files and ignores others', () => {
    const snaps = path.join(dir, 'snapshots');
    fs.mkdirSync(snaps);
    const names: string[] = [];
    for (let d = 1; d <= 10; d++) names.push(`hub-202612${String(d).padStart(2, '0')}-0400.sqlite`);
    names.push('hub-20261210-0400-2.sqlite');
    for (const n of names) fs.writeFileSync(path.join(snaps, n), 'x');
    fs.writeFileSync(path.join(snaps, 'notes.txt'), 'x');
    fs.writeFileSync(path.join(snaps, 'hub-1.sqlite'), 'x');
    const deleted = pruneSnapshots(snaps);
    expect([...deleted].sort()).toEqual(names.slice(0, 4).sort());
    const left = fs.readdirSync(snaps).sort();
    expect(left).toContain('notes.txt');
    expect(left).toContain('hub-1.sqlite');
    expect(left.filter((n) => /^hub-\d{8}/.test(n))).toHaveLength(7);
    expect(left).toContain('hub-20261210-0400-2.sqlite');
  });
  it('prunes by stamp then numeric suffix: -2 is newer than the plain name, -10 newer than -9', () => {
    const snaps = path.join(dir, 'snapshots');
    fs.mkdirSync(snaps);
    const names = [
      'hub-20261201-0300.sqlite',
      'hub-20261202-0300.sqlite',
      'hub-20261203-0300.sqlite',
      'hub-20261204-0300.sqlite',
      'hub-20261205-0300.sqlite',
      'hub-20261206-0300.sqlite',
      'hub-20261207-0300.sqlite',
      'hub-20261207-0300-2.sqlite',
      'hub-20261207-0300-9.sqlite',
      'hub-20261207-0300-10.sqlite',
    ];
    for (const n of names) fs.writeFileSync(path.join(snaps, n), 'x');
    const deleted = pruneSnapshots(snaps);
    expect([...deleted].sort()).toEqual(names.slice(0, 3).sort());
    expect(fs.readdirSync(snaps)).toContain('hub-20261207-0300-10.sqlite');
  });
  it('returns [] when the dir is missing', () => {
    expect(pruneSnapshots(path.join(dir, 'nope'))).toEqual([]);
  });
});

describe('uploadWithRetry', () => {
  const mk = (): string => {
    const f = path.join(dir, 'hub-20261207-0400.sqlite');
    fs.writeFileSync(f, 'data');
    return f;
  };
  const alerts = (): Array<{ kind: string; detail: string; cleared_at: string | null }> =>
    db.prepare('SELECT kind, detail, cleared_at FROM alerts').all() as never;

  it('retries unavailable with backoff then succeeds and clears open alerts', async () => {
    const f = mk();
    db.prepare(
      "INSERT INTO alerts (kind, detail, created_at) VALUES ('snapshot_upload_failed','{}','t')",
    ).run();
    const cloud = new FakeCloud();
    cloud.failNext(2);
    const sleeps: number[] = [];
    const ok = await uploadWithRetry(cloud, db, 'a.sqlite', f, {
      sleep: async (ms) => void sleeps.push(ms),
      rand: () => 0.5,
    });
    expect(ok).toBe(true);
    expect(sleeps).toEqual([500, 1000]);
    expect(cloud.uploads).toHaveLength(1);
    expect(alerts()[0]?.cleared_at).not.toBeNull();
  });

  it('gives up after attempts, raises alert, keeps file', async () => {
    const f = mk();
    const cloud = new FakeCloud();
    cloud.setOnline(false);
    const ok = await uploadWithRetry(cloud, db, 'a.sqlite', f, { attempts: 3, sleep: noSleep });
    expect(ok).toBe(false);
    expect(cloud.calls.uploadSnapshot).toBe(3);
    expect(fs.existsSync(f)).toBe(true);
    const a = alerts();
    expect(a).toHaveLength(1);
    expect(a[0]?.kind).toBe('snapshot_upload_failed');
    expect(JSON.parse(a[0]?.detail ?? '{}')).toMatchObject({ name: 'a.sqlite' });
  });

  it('does not retry a revoked credential', async () => {
    const f = mk();
    const cloud = new FakeCloud();
    cloud.revoke();
    const ok = await uploadWithRetry(cloud, db, 'a.sqlite', f, { sleep: noSleep });
    expect(ok).toBe(false);
    expect(cloud.calls.uploadSnapshot).toBe(1);
    expect(alerts()).toHaveLength(1);
  });
});

describe('runSnapshotCommand / runCli', () => {
  const mkDeps = (cloud: FakeCloud | null) => ({
    db,
    dataDir: dir,
    cloud,
    now: () => at('2026-12-07T04:00:00'),
    sleep: noSleep,
    log: quiet,
  });

  it('snapshots, prunes and uploads', async () => {
    const cloud = new FakeCloud();
    expect(await runSnapshotCommand(mkDeps(cloud))).toBe(0);
    expect(cloud.uploads.map((u) => u.name)).toEqual(['hub-20261207-0400.sqlite']);
  });

  it('skips upload when cloud is null', async () => {
    expect(await runSnapshotCommand(mkDeps(null))).toBe(0);
    expect(fs.existsSync(path.join(dir, 'snapshots', 'hub-20261207-0400.sqlite'))).toBe(true);
  });

  it('upload failure keeps local file, raises alert, exits non-zero', async () => {
    const cloud = new FakeCloud();
    cloud.setOnline(false);
    expect(await runSnapshotCommand(mkDeps(cloud))).toBe(1);
    expect(fs.existsSync(path.join(dir, 'snapshots', 'hub-20261207-0400.sqlite'))).toBe(true);
    expect(
      db.prepare("SELECT count(*) AS c FROM alerts WHERE kind='snapshot_upload_failed'").get(),
    ).toEqual({ c: 1 });
  });

  it('runCli dispatches snapshot and rejects unknown commands', async () => {
    const deps = mkDeps(new FakeCloud());
    expect(await runCli(['snapshot'], deps)).toBe(0);
    expect(await runCli(['bogus'], deps)).toBe(2);
    expect(await runCli([], deps)).toBe(2);
  });
});

describe('systemd units', () => {
  const read = (f: string): string =>
    fs.readFileSync(path.join(HERE, '..', 'ops', 'systemd', f), 'utf8');
  const kv = (text: string): Record<string, string> => {
    const out: Record<string, string> = {};
    for (const l of text.split('\n')) {
      const t = l.trim();
      const i = t.indexOf('=');
      if (t && !t.startsWith('#') && !t.startsWith('[') && i > 0) {
        out[t.slice(0, i)] = t.slice(i + 1);
      }
    }
    return out;
  };
  it('service is a hardened oneshot', () => {
    const s = kv(read('pos-hub-snapshot.service'));
    expect(s['Type']).toBe('oneshot');
    expect(s['User']).toBe('poshub');
    expect(s['ExecStart']).toBe('/opt/pos-hub/current/bin/pos-hub snapshot');
    expect(s['ProtectSystem']).toBe('strict');
    expect(s['ReadWritePaths']).toContain('/var/lib/pos-hub');
    expect(s['NoNewPrivileges']).toBe('yes');
  });
  it('timer fires daily at 04:00', () => {
    const t = kv(read('pos-hub-snapshot.timer'));
    expect(t['OnCalendar']).toBe('*-*-* 04:00:00');
    expect(t['Persistent']).toBe('true');
    expect(t['WantedBy']).toBe('timers.target');
  });
});
