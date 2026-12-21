import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fastify from 'fastify';
import type { FastifyInstance } from 'fastify';
import { pairingCodeHash } from '@pos-base/core';
import type { StoreMasterData } from '@pos-base/core';
import { KNOWN_PIN_HASH, sampleStoreMaster } from '@pos-base/core/testing';
import { freshDb } from '../test-support/fixtures.js';
import type { FreshDb } from '../test-support/fixtures.js';
import { saveStoreMaster } from '../src/master/store.js';
import { recordTillHead } from '../src/journal/seen.js';
import { pairTill, verifySupervisorPin } from '../src/pairing/tills.js';
import { makeRequireTill } from '../src/api/auth.js';
import { registerPairRoute } from '../src/api/routes/pair.js';
import { registerTillRoutes } from '../src/api/routes/tills.js';

const HUB = { hubId: 'hub-1', hostname: 'hub.example.test' };
const NOW = new Date('2026-12-06T01:00:00.000Z');
const now = (): Date => NOW;
const CODE_A = '7K3M-9QXA';
const CODE_B = '4H2N-8WZB';
const CODE_C = '5J6P-3RTC';

const master = (): StoreMasterData => {
  const m = sampleStoreMaster();
  m.version = 7;
  m.tillPairing = [
    {
      tillId: 'till-1',
      codeHash: pairingCodeHash(CODE_A),
      expiresAt: '2026-12-06T12:00:00.000+08:00',
    },
    {
      tillId: 'till-1',
      codeHash: pairingCodeHash(CODE_B),
      expiresAt: '2026-12-06T12:00:00.000+08:00',
    },
    {
      tillId: 'till-1',
      codeHash: pairingCodeHash(CODE_C),
      expiresAt: '2026-12-05T09:00:00.000+08:00',
    },
  ];
  return m;
};

let f: FreshDb;
let app: FastifyInstance;

beforeEach(async () => {
  f = freshDb();
  expect(saveStoreMaster(f.db, master(), NOW).ok).toBe(true);
  app = fastify();
  const requireTill = makeRequireTill(f.db);
  registerPairRoute(app, { db: f.db, now, hub: HUB });
  registerTillRoutes(app, { db: f.db, requireTill });
  await app.ready();
});
afterEach(async () => {
  await app.close();
  f.cleanup();
});

const pair = (code: string, remoteAddress = '10.0.0.5') =>
  app.inject({
    method: 'POST',
    url: '/v1/pair',
    remoteAddress,
    payload: { pairingCode: code, deviceLabel: 'Till 1 tablet' },
  });
const cursor = (token?: string) =>
  app.inject({
    method: 'GET',
    url: '/v1/tills/me/cursor',
    ...(token ? { headers: { authorization: `Bearer ${token}` } } : {}),
  });

describe('pairing', () => {
  it('valid code issues a token that authenticates the till', async () => {
    const res = await pair(CODE_A);
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.identity).toEqual({
      tillId: 'till-1',
      storeId: 'store-1',
      businessId: 'biz-1',
      min: expect.any(String),
      hubId: 'hub-1',
      hubOrigin: 'https://hub.example.test',
    });
    const c = await cursor(body.tillToken);
    expect(c.statusCode).toBe(200);
    expect(c.json()).toEqual({ hubContiguousSeq: 0, cloudAckedSeq: 0, missing: [] });
  });

  it('accepts a lowercase / unhyphenated code', async () => {
    expect((await pair('7k3m9qxa')).statusCode).toBe(200);
  });

  it('same code twice -> pairing_code_invalid', async () => {
    expect((await pair(CODE_A)).statusCode).toBe(200);
    const again = await pair(CODE_A);
    expect(again.statusCode).toBe(403);
    expect(again.json()).toEqual({ error: 'pairing_code_invalid' });
  });

  it('expired code -> pairing_code_expired', async () => {
    const res = await pair(CODE_C);
    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual({ error: 'pairing_code_expired' });
  });

  it('unknown or malformed code -> pairing_code_invalid', async () => {
    expect((await pair('2222-2222')).json()).toEqual({ error: 'pairing_code_invalid' });
    expect((await pair('!!!')).json()).toEqual({ error: 'pairing_code_invalid' });
  });

  it('bad body -> 400', async () => {
    const res = await app.inject({ method: 'POST', url: '/v1/pair', payload: { nope: 1 } });
    expect(res.statusCode).toBe(400);
  });

  it('re-pairing a till revokes the old token', async () => {
    const t1 = (await pair(CODE_A)).json().tillToken as string;
    // the hub knows the old device has nothing it lacks (empty journal, head reported)
    recordTillHead(f.db, 'till-1', { seq: 0, unsentSales: 0 }, NOW);
    const t2 = (await pair(CODE_B)).json().tillToken as string;
    const old = await cursor(t1);
    expect(old.statusCode).toBe(401);
    expect(old.json()).toEqual({ error: 'till_revoked' });
    expect((await cursor(t2)).statusCode).toBe(200);
  });

  it('missing, malformed or unknown token -> 401 unauthorized', async () => {
    for (const h of [undefined, 'Basic abc', 'Bearer ', 'Bearer nope']) {
      const res = await app.inject({
        method: 'GET',
        url: '/v1/tills/me/cursor',
        ...(h ? { headers: { authorization: h } } : {}),
      });
      expect(res.statusCode).toBe(401);
      expect(res.json()).toEqual({ error: 'unauthorized' });
    }
  });

  it('token of a till deactivated in master -> till_revoked', async () => {
    const t = (await pair(CODE_A)).json().tillToken as string;
    const m = master();
    m.version = 8;
    m.tills = m.tills.map((x) => (x.id === 'till-1' ? { ...x, active: false } : x));
    expect(saveStoreMaster(f.db, m, NOW).ok).toBe(true);
    const res = await cursor(t);
    expect(res.statusCode).toBe(401);
    expect(res.json()).toEqual({ error: 'till_revoked' });
  });

  it('inactive till cannot pair', async () => {
    const m = master();
    m.version = 8;
    m.tills = m.tills.map((x) => (x.id === 'till-1' ? { ...x, active: false } : x));
    saveStoreMaster(f.db, m, NOW);
    expect((await pair(CODE_A)).json()).toEqual({ error: 'pairing_code_invalid' });
  });

  it('hub not claimed -> 503 hub_not_ready', async () => {
    const other = fastify();
    registerPairRoute(other, { db: f.db, now, hub: undefined });
    const res = await other.inject({
      method: 'POST',
      url: '/v1/pair',
      payload: { pairingCode: CODE_A, deviceLabel: 'x' },
    });
    expect(res.statusCode).toBe(503);
    expect(res.json()).toEqual({ error: 'hub_not_ready' });
    await other.close();
  });

  it('11th bad attempt from one IP -> 429; other IPs unaffected', async () => {
    for (let i = 0; i < 10; i++) {
      const r = await pair('2222-2222', '10.0.0.9');
      expect(r.statusCode).toBe(403);
    }
    const eleventh = await pair('2222-2222', '10.0.0.9');
    expect(eleventh.statusCode).toBe(429);
    expect(eleventh.json()).toEqual({ error: 'too_many_attempts' });
    expect((await pair(CODE_A, '10.0.0.9')).statusCode).toBe(429);
    expect((await pair(CODE_A, '10.0.0.10')).statusCode).toBe(200);
  });

  it('attempts older than 10 minutes do not count; rows older than 1 hour are pruned', () => {
    const t0 = new Date('2026-12-06T01:00:00.000Z');
    const req = { pairingCode: '2222-2222', deviceLabel: 'x' };
    for (let i = 0; i < 10; i++) pairTill(f.db, req, () => t0, HUB, 'ip');
    const later = new Date(t0.getTime() + 11 * 60_000);
    const r = pairTill(f.db, { pairingCode: CODE_A, deviceLabel: 'x' }, () => later, HUB, 'ip');
    expect('tillToken' in r).toBe(true);
    const muchLater = new Date(t0.getTime() + 2 * 3_600_000);
    pairTill(f.db, req, () => muchLater, HUB, 'ip');
    const n = f.db.prepare('SELECT COUNT(*) AS n FROM pair_attempts').get() as { n: number };
    expect(n.n).toBe(1);
  });

  it('database holds no plaintext token or code', async () => {
    const token = (await pair('7k3m-9qxa')).json().tillToken as string;
    const rows = [
      ...f.db.prepare('SELECT * FROM till_tokens').all(),
      ...f.db.prepare('SELECT * FROM used_pairing_codes').all(),
      ...f.db.prepare('SELECT * FROM pair_attempts').all(),
    ];
    const dump = JSON.stringify(rows);
    expect(dump).not.toContain(token);
    for (const c of ['7k3m-9qxa', '7K3M-9QXA', '7K3M9QXA', '7k3m9qxa']) {
      expect(dump).not.toContain(c);
    }
    expect(dump.length).toBeGreaterThan(10);
  });
});

describe('verifySupervisorPin', () => {
  const withUsers = (): void => {
    const m = master();
    m.version = 9;
    const cashier = m.users.find((u) => u.id === 'user-1001');
    if (!cashier) throw new Error('fixture');
    m.users = [
      cashier,
      {
        ...cashier,
        id: 'sup-x',
        employeeNo: 'E-9001',
        role: 'supervisor',
        pinHash: KNOWN_PIN_HASH,
      },
      { ...cashier, id: 'mgr-x', employeeNo: 'E-9002', role: 'manager', pinHash: KNOWN_PIN_HASH },
      {
        ...cashier,
        id: 'off-x',
        employeeNo: 'E-9003',
        role: 'supervisor',
        pinHash: KNOWN_PIN_HASH,
        active: false,
      },
      { ...cashier, id: 'nopin-x', employeeNo: 'E-9004', role: 'supervisor', pinHash: null },
    ];
    expect(saveStoreMaster(f.db, m, NOW).ok).toBe(true);
  };

  it('accepts supervisor and manager; rejects cashier, inactive, no pin, unknown, wrong', async () => {
    withUsers();
    expect(await verifySupervisorPin(f.db, 'sup-x', '2580', now)).toBe(true);
    expect(await verifySupervisorPin(f.db, 'mgr-x', '2580', now)).toBe(true);
    expect(await verifySupervisorPin(f.db, 'user-1001', '2580', now)).toBe(false);
    expect(await verifySupervisorPin(f.db, 'off-x', '2580', now)).toBe(false);
    expect(await verifySupervisorPin(f.db, 'nopin-x', '2580', now)).toBe(false);
    expect(await verifySupervisorPin(f.db, 'ghost', '2580', now)).toBe(false);
    expect(await verifySupervisorPin(f.db, 'sup-x', '0000', now)).toBe(false);
  });

  it('locks 5 minutes after 5 wrong PINs, even for the right PIN; success resets', async () => {
    withUsers();
    for (let i = 0; i < 4; i++) {
      expect(await verifySupervisorPin(f.db, 'sup-x', '1111', now)).toBe(false);
    }
    expect(await verifySupervisorPin(f.db, 'sup-x', '2580', now)).toBe(true);
    for (let i = 0; i < 5; i++) {
      expect(await verifySupervisorPin(f.db, 'sup-x', '1111', now)).toBe(false);
    }
    expect(await verifySupervisorPin(f.db, 'sup-x', '2580', now)).toBe(false);
    const t4 = (): Date => new Date(NOW.getTime() + 4 * 60_000);
    expect(await verifySupervisorPin(f.db, 'sup-x', '2580', t4)).toBe(false);
    const t6 = (): Date => new Date(NOW.getTime() + 5 * 60_000 + 1);
    expect(await verifySupervisorPin(f.db, 'sup-x', '2580', t6)).toBe(true);
    expect(await verifySupervisorPin(f.db, 'mgr-x', '2580', now)).toBe(true);
  });
});
