import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import fastify from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { pairingCodeHash } from '@pos-base/core';
import { sampleStoreMaster } from '@pos-base/core/testing';
import { MIGRATIONS_DIR, openDb, type Db } from '../src/db/open.js';
import { migrate } from '../src/db/migrate.js';
import { FakeCloud } from '../test-support/fake-cloud.js';
import { startSyncDown } from '../src/sync/down.js';
import {
  getTill,
  getUser,
  latestStoreMaster,
  pairingEntries,
  printerForTill,
  saveStoreMaster,
} from '../src/master/store.js';
import { registerMasterRoute } from '../src/api/routes/master.js';

let tmp: string;
let db: Db;
let cloud: FakeCloud;
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-master-'));
  db = openDb(path.join(tmp, 'hub.sqlite'));
  migrate(db, MIGRATIONS_DIR);
  cloud = new FakeCloud();
});
afterEach(() => {
  vi.useRealTimers();
  db.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

const v = (version: number) => ({ ...sampleStoreMaster(), version });
const alerts = (kind: string) =>
  db.prepare('SELECT * FROM alerts WHERE kind = ? AND cleared_at IS NULL').all(kind);

describe('sync-down pull', () => {
  it('full pull populates readers', async () => {
    cloud.setMaster(sampleStoreMaster());
    const s = startSyncDown(db, cloud, { intervalMs: 60_000 });
    expect(await s.pullNow()).toBe('updated');
    await s.stop();
    const m = sampleStoreMaster();
    expect(latestStoreMaster(db)?.version).toBe(m.version);
    expect(getTill(db, 'till-1')?.id).toBe('till-1');
    expect(getTill(db, 'nope')).toBeUndefined();
    expect(printerForTill(db, 'till-1')?.id).toBe('printer-1');
    expect(getUser(db, 'user-1001')?.role).toBe('cashier');
    expect(pairingEntries(db).length).toBe(m.tillPairing.length);
    expect(s.state().version).toBe(m.version);
  });

  it('unchanged response is a no-op', async () => {
    cloud.setMaster(sampleStoreMaster());
    const s = startSyncDown(db, cloud);
    await s.pullNow();
    expect(await s.pullNow()).toBe('unchanged');
    await s.stop();
    expect((db.prepare('SELECT COUNT(*) c FROM master_snapshots').get() as { c: number }).c).toBe(
      1,
    );
  });

  it('invalid snapshot leaves the old version serving and raises an alert', async () => {
    cloud.setMaster(v(1));
    const s = startSyncDown(db, cloud);
    await s.pullNow();
    const bad = { ...v(2), tills: [] as never[], users: 'x' as never };
    cloud.setMaster(bad);
    expect(await s.pullNow()).toBe('invalid');
    expect(await s.pullNow()).toBe('invalid');
    await s.stop();
    expect(latestStoreMaster(db)?.version).toBe(1);
    expect(alerts('master_invalid').length).toBe(1);
    cloud.setMaster(v(3));
    const s2 = startSyncDown(db, cloud);
    expect(await s2.pullNow()).toBe('updated');
    await s2.stop();
    expect(alerts('master_invalid').length).toBe(0);
  });

  it('offline keeps serving the last version', async () => {
    cloud.setMaster(v(1));
    const s = startSyncDown(db, cloud);
    await s.pullNow();
    cloud.setOnline(false);
    expect(await s.pullNow()).toBe('offline');
    await s.stop();
    expect(latestStoreMaster(db)?.version).toBe(1);
    expect(s.state().lastError).toBeDefined();
  });

  it('revoked credentials stop pulling and raise one alert', async () => {
    cloud.setMaster(v(1));
    cloud.revoke();
    const s = startSyncDown(db, cloud);
    expect(await s.pullNow()).toBe('revoked');
    expect(await s.pullNow()).toBe('revoked');
    await s.stop();
    expect(alerts('cloud_auth_revoked').length).toBe(1);
  });

  it('a 401 revocation behaves exactly like the 403 not_a_hub one', async () => {
    cloud.setMaster(v(1));
    cloud.revoke(401);
    const s = startSyncDown(db, cloud);
    expect(await s.pullNow()).toBe('revoked');
    await s.stop();
    expect(alerts('cloud_auth_revoked').length).toBe(1);
  });

  it('never goes backwards and keeps the last 10', () => {
    for (let i = 1; i <= 12; i++) saveStoreMaster(db, v(i), new Date());
    expect(saveStoreMaster(db, v(5), new Date())).toEqual({ ok: true, applied: false });
    const rows = db.prepare('SELECT version FROM master_snapshots ORDER BY version').all();
    expect(rows.length).toBe(10);
    expect(latestStoreMaster(db)?.version).toBe(12);
  });

  it('a new pairing code is visible after one pull', async () => {
    cloud.setMaster(v(1));
    const s = startSyncDown(db, cloud);
    await s.pullNow();
    const m2 = v(2);
    const entry = {
      tillId: 'till-1',
      codeHash: pairingCodeHash('ABCD-1234'),
      expiresAt: '2030-01-01T00:00:00+08:00',
    };
    m2.tillPairing = [entry];
    cloud.setMaster(m2);
    await s.pullNow();
    await s.stop();
    expect(pairingEntries(db)).toContainEqual(entry);
  });
});

describe('sync-down timers', () => {
  it('pulls at start and every interval, backs off when offline, stop ends the loop', async () => {
    vi.useFakeTimers();
    cloud.setMaster(v(1));
    const s = startSyncDown(db, cloud, { intervalMs: 60_000, rand: () => 0.5 });
    await vi.advanceTimersByTimeAsync(0);
    expect(cloud.calls.pullMaster).toBe(1);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(cloud.calls.pullMaster).toBe(2);
    cloud.setOnline(false);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(cloud.calls.pullMaster).toBe(3);
    await vi.advanceTimersByTimeAsync(600); // attempt 0: 0.5 * 1000ms = 500ms backoff
    expect(cloud.calls.pullMaster).toBe(4);
    await s.stop();
    const n = cloud.calls.pullMaster;
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(cloud.calls.pullMaster).toBe(n);
  });
});

describe('/v1/master', () => {
  const build = (tillId: string | undefined) => {
    const app = fastify();
    registerMasterRoute(app, {
      db,
      requireTill: async (req) => {
        if (tillId) req.till = { tillId, storeId: 'store-1', businessId: 'biz-1' };
      },
    });
    return app;
  };

  it('503 before any master', async () => {
    const r = await build('till-1').inject({ url: '/v1/master' });
    expect(r.statusCode).toBe(503);
    expect(r.json()).toEqual({ error: 'master_not_ready' });
  });

  it('serves the till snapshot, 304 when current, 403 for unknown till', async () => {
    saveStoreMaster(db, v(3), new Date());
    const r = await build('till-1').inject({ url: '/v1/master?since=0' });
    expect(r.statusCode).toBe(200);
    const body = r.json<{ version: number; snapshot: { till: { id: string } } }>();
    expect(body.version).toBe(3);
    expect(body.snapshot.till.id).toBe('till-1');
    expect((await build('till-1').inject({ url: '/v1/master?since=3' })).statusCode).toBe(304);
    const bad = await build('till-9').inject({ url: '/v1/master' });
    expect(bad.statusCode).toBe(403);
    expect(bad.json()).toEqual({ error: 'wrong_till' });
  });
});
