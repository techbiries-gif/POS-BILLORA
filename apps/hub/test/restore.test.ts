import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { Writable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { sampleStoreMaster } from '@pos-base/core/testing';
import type { JournalEvent } from '@pos-base/core';
import { claimHub } from '../src/pairing/claim.js';
import { RestoreIntegrityError, restoreFromCloud } from '../src/backup/restore.js';
import { runCli } from '../src/cli.js';
import type { CliDeps } from '../src/cli.js';
import { ingestEvents } from '../src/journal/ingest.js';
import { tillCursor } from '../src/journal/cursor.js';
import { latestStoreMaster } from '../src/master/store.js';
import { loadConfig } from '../src/config.js';
import pino from 'pino';
import { secretsPath } from '../src/cloud/supabase.js';
import type { HubCredentials } from '@pos-base/cloud-contract';
import { FakeCloud } from '../test-support/fake-cloud.js';
import { authFor, chainFor, freshDb } from '../test-support/fixtures.js';
import type { FreshDb } from '../test-support/fixtures.js';

const SECRET = 'S3CRET-hub-password-xyz';
const ANON = 'ANON-key-abc-123';
const creds: HubCredentials = {
  supabaseUrl: 'https://example.supabase.co',
  anonKey: ANON,
  hubId: 'hub-1',
  storeId: 'store-1',
  businessId: 'biz-1',
  hubEmail: 'hub-1@hubs.example',
  secret: SECRET,
  hostname: 'store1.hub.example.com',
};
const now = (): Date => new Date('2026-12-05T10:00:00.000Z');
const count = (t: FreshDb, table: string): number =>
  (t.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;

let t: FreshDb;
let cloud: FakeCloud;
let tmp: string;
beforeEach(() => {
  t = freshDb();
  cloud = new FakeCloud();
  cloud.setMaster(sampleStoreMaster());
  cloud.setClaim('CODE-1', creds);
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-claim-'));
});
afterEach(() => {
  t.cleanup();
  fs.rmSync(tmp, { recursive: true, force: true });
});

/** Seeds the cloud with n events per till, interleaved in arrival order. */
const seed = (tills: string[], n: number): void => {
  const chains = tills.map((id) => chainFor(id, n));
  const mixed: JournalEvent[] = [];
  for (let i = 0; i < n; i++) for (const c of chains) mixed.push(c[i] as JournalEvent);
  cloud.seedEvents(mixed);
};

describe('claimHub', () => {
  const capture = (): {
    lines: string[];
    log: { info(m: string): void; warn(m: string): void; error(m: string): void };
  } => {
    const lines: string[] = [];
    const stream = new Writable({
      write(chunk, _enc, cb) {
        lines.push(String(chunk));
        cb();
      },
    });
    const p = pino({ level: 'debug' }, stream);
    return {
      lines,
      log: {
        info: (m) => p.info(m),
        warn: (m) => p.warn(m),
        error: (m) => p.error(m),
      },
    };
  };

  it('writes secrets 0600 and hub config; no secret in config or logs', async () => {
    const configFile = path.join(tmp, 'hub.json');
    const { lines, log } = capture();
    const signed: string[] = [];
    const out = await claimHub(cloud, tmp, 'CODE-1', {
      configFile,
      log,
      signIn: async (c) => {
        signed.push(c.hubEmail);
      },
    });
    expect(out.hubId).toBe('hub-1');
    expect(signed).toEqual(['hub-1@hubs.example']);
    const file = secretsPath(tmp);
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    expect((JSON.parse(fs.readFileSync(file, 'utf8')) as { secret: string }).secret).toBe(SECRET);
    const cfgText = fs.readFileSync(configFile, 'utf8');
    expect(cfgText).not.toContain(SECRET);
    expect(cfgText).not.toContain(ANON);
    expect(loadConfig({}, configFile).hub).toEqual({
      hubId: 'hub-1',
      storeId: 'store-1',
      businessId: 'biz-1',
      hostname: 'store1.hub.example.com',
    });
    const logged = lines.join('');
    expect(logged.length).toBeGreaterThan(0);
    expect(logged).not.toContain(SECRET);
    expect(logged).not.toContain(ANON);
  });

  it('writes nothing when sign-in fails', async () => {
    const configFile = path.join(tmp, 'hub.json');
    await expect(
      claimHub(cloud, tmp, 'CODE-1', {
        configFile,
        signIn: async () => {
          throw new Error('bad credential');
        },
      }),
    ).rejects.toThrow('bad credential');
    expect(fs.existsSync(secretsPath(tmp))).toBe(false);
    expect(fs.existsSync(configFile)).toBe(false);
  });

  it('rejects an unknown claim code', async () => {
    await expect(
      claimHub(cloud, tmp, 'NOPE', {
        configFile: path.join(tmp, 'hub.json'),
        signIn: async () => {},
      }),
    ).rejects.toThrow();
    expect(fs.existsSync(secretsPath(tmp))).toBe(false);
  });
});

describe('restoreFromCloud', () => {
  it('restores 3 tills x 4000 events with cursors and acks (timed)', async () => {
    seed(['till-1', 'till-2', 'till-3'], 4000);
    const t0 = Date.now();
    const res = await restoreFromCloud(t.db, cloud, { pageSize: 1000, storeId: 'store-1', now });
    const ms = Date.now() - t0;
    console.log(`restore 12000 events: ${ms} ms`);
    expect(res.events).toBe(12000);
    expect(res.tills).toBe(3);
    for (const id of ['till-1', 'till-2', 'till-3']) {
      const c = tillCursor(t.db, id);
      expect(c.hubContiguousSeq).toBe(4000);
      expect(c.cloudAckedSeq).toBe(4000);
      expect(c.missing).toEqual([]);
    }
    expect(count(t, "events WHERE source = 'restore'")).toBe(12000);
    expect(latestStoreMaster(t.db)?.version).toBe(sampleStoreMaster().version);
  }, 120_000);

  it('refuses a non-empty DB and writes nothing', async () => {
    seed(['till-1'], 5);
    ingestEvents(t.db, authFor('till-9'), chainFor('till-9', 2), now);
    await expect(restoreFromCloud(t.db, cloud, { pageSize: 2 })).rejects.toThrow(/not empty/);
    expect(count(t, 'events')).toBe(2);
    expect(cloud.calls.fetchEvents).toBe(0);
  });

  it('aborts with RestoreIntegrityError on a chain break and rolls back to empty', async () => {
    const bad = chainFor('till-1', 30);
    (bad[19] as { prevHash: string }).prevHash = 'f'.repeat(64);
    cloud.seedEvents(bad);
    await expect(restoreFromCloud(t.db, cloud, { pageSize: 8 })).rejects.toBeInstanceOf(
      RestoreIntegrityError,
    );
    expect(count(t, 'events')).toBe(0);
    expect(count(t, 'event_cloud_ack')).toBe(0);
    expect(t.db.inTransaction).toBe(false);
  });

  it('aborts on a missing seq, and on events from another store', async () => {
    cloud.seedEvents(chainFor('till-1', 10).filter((e) => e.seq !== 5));
    await expect(restoreFromCloud(t.db, cloud, { pageSize: 100 })).rejects.toBeInstanceOf(
      RestoreIntegrityError,
    );
    expect(count(t, 'events')).toBe(0);

    const c2 = new FakeCloud();
    c2.setMaster(sampleStoreMaster());
    c2.seedEvents(chainFor('till-1', 3, { storeId: 'other-store' }));
    await expect(
      restoreFromCloud(t.db, c2, { pageSize: 100, storeId: 'store-1' }),
    ).rejects.toBeInstanceOf(RestoreIntegrityError);
    expect(count(t, 'events')).toBe(0);
  });

  it('keeps the journal when the master pull fails afterwards', async () => {
    const c = new FakeCloud(); // no master set -> pullMaster rejects
    c.seedEvents(chainFor('till-1', 10));
    const res = await restoreFromCloud(t.db, c, { pageSize: 4 });
    expect(res.events).toBe(10);
    expect(res.master).toBe('failed');
    expect(count(t, 'events')).toBe(10);
  });

  it('a till pushing seq 3990-4010 afterwards gets 11 duplicate + 10 stored', async () => {
    const full = chainFor('till-1', 4010);
    cloud.seedEvents(full.slice(0, 4000));
    await restoreFromCloud(t.db, cloud, { pageSize: 1000 });
    const r = ingestEvents(t.db, authFor('till-1'), full.slice(3989, 4010), now);
    if (!r.ok) throw new Error(r.error);
    expect(r.results.filter((x) => x.status === 'duplicate')).toHaveLength(11);
    expect(r.results.filter((x) => x.status === 'stored')).toHaveLength(10);
    expect(r.cursor.hubContiguousSeq).toBe(4010);
    expect(r.cursor.cloudAckedSeq).toBe(4000);
  }, 120_000);
});

describe('CLI pair / restore / status', () => {
  const mk = (extra: Partial<CliDeps> = {}): { deps: CliDeps; out: string[]; logs: string[] } => {
    const out: string[] = [];
    const logs: string[] = [];
    const push = (m: string): number => logs.push(m);
    const deps: CliDeps = {
      db: t.db,
      dataDir: tmp,
      cloud: null,
      now,
      log: { info: push, warn: push, error: push },
      configFile: path.join(tmp, 'hub.json'),
      bootstrapCloud: () => cloud,
      cloudFor: () => cloud,
      signIn: async () => {},
      out: (s) => out.push(s),
      ...extra,
    };
    return { deps, out, logs };
  };

  it('pair claims and prints hostname, never the secret', async () => {
    const { deps, out, logs } = mk();
    expect(await runCli(['pair', 'CODE-1'], deps)).toBe(0);
    expect(out.join('')).toContain('store1.hub.example.com');
    expect(out.join('') + logs.join('')).not.toContain(SECRET);
    expect(fs.statSync(secretsPath(tmp)).mode & 0o777).toBe(0o600);
  });

  it('pair without a code exits 2; without bootstrap env exits 1 with a clear error', async () => {
    const a = mk();
    expect(await runCli(['pair'], a.deps)).toBe(2);
    const b = mk({ bootstrapCloud: () => null });
    expect(await runCli(['pair', 'CODE-1'], b.deps)).toBe(1);
    expect(b.logs.join('')).toMatch(/POS_HUB_SUPABASE_URL/);
  });

  it('restore refuses a non-empty DB without burning the code, then restores', async () => {
    seed(['till-1', 'till-2'], 20);
    ingestEvents(t.db, authFor('till-9'), chainFor('till-9', 1), now);
    const bad = mk();
    expect(await runCli(['restore', 'CODE-1'], bad.deps)).toBe(1);
    expect(bad.logs.join('')).toMatch(/not empty/);
    expect(cloud.calls.claim).toBe(0);

    const t2 = freshDb();
    try {
      const { deps, out } = mk({ db: t2.db });
      expect(await runCli(['restore', 'CODE-1'], deps)).toBe(0);
      expect(out.join('')).toMatch(/40 events/);
      expect(tillCursor(t2.db, 'till-2').hubContiguousSeq).toBe(20);
    } finally {
      t2.cleanup();
    }
  });

  it('status prints JSON with event and pending counts', async () => {
    ingestEvents(t.db, authFor('till-1'), chainFor('till-1', 3), now);
    const { deps, out } = mk();
    expect(await runCli(['status'], deps)).toBe(0);
    const j = JSON.parse(out.join('')) as { events: number; pendingUnacked: number };
    expect(j.events).toBe(3);
    expect(j.pendingUnacked).toBe(3);
  });
});
