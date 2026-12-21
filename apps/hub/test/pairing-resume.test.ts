import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fastify from 'fastify';
import type { FastifyInstance } from 'fastify';
import { pairingCodeHash } from '@pos-base/core';
import type { JournalEvent, StoreMasterData } from '@pos-base/core';
import { sampleStoreMaster } from '@pos-base/core/testing';
import { authFor, chainFor, freshDb } from '../test-support/fixtures.js';
import type { FreshDb } from '../test-support/fixtures.js';
import { saveStoreMaster } from '../src/master/store.js';
import { ingestEvents } from '../src/journal/ingest.js';
import { makeRequireTill } from '../src/api/auth.js';
import { registerPairRoute } from '../src/api/routes/pair.js';
import { registerTillRoutes } from '../src/api/routes/tills.js';

const HUB = { hubId: 'hub-1', hostname: 'hub.example.test' };
const NOW = new Date('2026-12-06T01:00:00.000Z');
const now = (): Date => NOW;
const EXP = '2026-12-06T12:00:00.000+08:00';
const T1_A = '7K3M-9QXA';
const T1_B = '4H2N-8WZB';
const T1_C = '5J6P-3RTC';
const T2_A = '2B3C-4DEF';

const master = (): StoreMasterData => {
  const m = sampleStoreMaster();
  m.version = 7;
  const t1 = m.tills.find((t) => t.id === 'till-1');
  if (!t1) throw new Error('sample has no till-1');
  m.tills = [...m.tills, { ...t1, id: 'till-2' as typeof t1.id, name: 'Till 2', min: 'MIN-2' }];
  m.tillPairing = [
    { tillId: 'till-1', codeHash: pairingCodeHash(T1_A), expiresAt: EXP },
    { tillId: 'till-1', codeHash: pairingCodeHash(T1_B), expiresAt: EXP },
    { tillId: 'till-1', codeHash: pairingCodeHash(T1_C), expiresAt: EXP },
    { tillId: 'till-2', codeHash: pairingCodeHash(T2_A), expiresAt: EXP },
  ] as typeof m.tillPairing;
  return m;
};

let f: FreshDb;
let app: FastifyInstance;
let chain: JournalEvent[];

beforeEach(async () => {
  f = freshDb();
  expect(saveStoreMaster(f.db, master(), NOW).ok).toBe(true);
  app = fastify();
  registerPairRoute(app, { db: f.db, now, hub: HUB });
  registerTillRoutes(app, { db: f.db, requireTill: makeRequireTill(f.db) });
  await app.ready();
  chain = chainFor('till-1', 10);
});
afterEach(async () => {
  await app.close();
  f.cleanup();
});

/** The hub holds till-1 events 1..n. */
const hubHas = (n: number): void => {
  const r = ingestEvents(f.db, authFor('till-1'), chain.slice(0, n), now);
  expect(r.ok).toBe(true);
};
const slice = (from: number, to: number): Array<{ seq: number; hash: string }> =>
  chain.filter((e) => e.seq >= from && e.seq <= to).map((e) => ({ seq: e.seq, hash: e.hash }));
const pair = (code: string, resume?: { tillId: string; chain: unknown[] }) =>
  app.inject({
    method: 'POST',
    url: '/v1/pair',
    remoteAddress: '10.0.0.5',
    payload: { pairingCode: code, deviceLabel: 'Till', ...(resume ? { resume } : {}) },
  });
const cursor = (token: string) =>
  app.inject({
    method: 'GET',
    url: '/v1/tills/me/cursor',
    headers: { authorization: `Bearer ${token}` },
  });
const codeUsed = (code: string): boolean =>
  f.db
    .prepare('SELECT 1 FROM used_pairing_codes WHERE code_hash = ?')
    .get(pairingCodeHash(code)) !== undefined;
const attempts = (): number =>
  (f.db.prepare('SELECT COUNT(*) AS n FROM pair_attempts').get() as { n: number }).n;

describe('pairing with resume (re-pair)', () => {
  it('same till, hub is a prefix of the till: pairs and revokes the old token', async () => {
    const old = (await pair(T1_A)).json().tillToken as string;
    hubHas(6);
    const res = await pair(T1_B, { tillId: 'till-1', chain: slice(6, 10) });
    expect(res.statusCode).toBe(200);
    const fresh = res.json().tillToken as string;
    expect((await cursor(old)).statusCode).toBe(401);
    expect((await cursor(fresh)).json().hubContiguousSeq).toBe(6);
    expect(codeUsed(T1_B)).toBe(true);
  });

  it('nothing ever acknowledged: chain from seq 1, hub empty', async () => {
    const res = await pair(T1_A, { tillId: 'till-1', chain: slice(1, 10) });
    expect(res.statusCode).toBe(200);
  });

  it('empty local journal is allowed (restores from the hub)', async () => {
    hubHas(4);
    expect((await pair(T1_A, { tillId: 'till-1', chain: [] })).statusCode).toBe(200);
  });

  it('hub holds everything the till has (single-event chain at the till last seq)', async () => {
    hubHas(10);
    expect((await pair(T1_A, { tillId: 'till-1', chain: slice(10, 10) })).statusCode).toBe(200);
  });

  it("a code for another till -> 403 pairing_code_wrong_till; code kept, other till's token kept", async () => {
    const other = (await pair(T2_A)).json().tillToken as string;
    const before = attempts();
    const res = await pair(T1_A, { tillId: 'till-2', chain: [] });
    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual({ error: 'pairing_code_wrong_till' });
    expect(codeUsed(T1_A)).toBe(false);
    expect(attempts()).toBe(before);
    expect((await cursor(other)).statusCode).toBe(200);
  });

  it('wrong-till refusal does not revoke the live token of the till the code was for', async () => {
    const t1 = (await pair(T1_A)).json().tillToken as string;
    const res = await pair(T1_B, { tillId: 'till-2', chain: [] });
    expect(res.statusCode).toBe(403);
    expect((await cursor(t1)).statusCode).toBe(200);
  });

  it('hub ahead of the till -> 409 journal_mismatch; nothing consumed or revoked', async () => {
    const old = (await pair(T1_A)).json().tillToken as string;
    hubHas(8);
    const before = attempts();
    const res = await pair(T1_B, { tillId: 'till-1', chain: slice(3, 6) });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({ error: 'journal_mismatch' });
    expect(codeUsed(T1_B)).toBe(false);
    expect(attempts()).toBe(before);
    expect((await cursor(old)).statusCode).toBe(200);
  });

  it('hash differs at the hub seq -> 409 journal_mismatch', async () => {
    const old = (await pair(T1_A)).json().tillToken as string;
    hubHas(6);
    const bad = slice(6, 10).map((c) => (c.seq === 6 ? { ...c, hash: 'f'.repeat(64) } : c));
    const res = await pair(T1_B, { tillId: 'till-1', chain: bad });
    expect(res.statusCode).toBe(409);
    expect(codeUsed(T1_B)).toBe(false);
    expect((await cursor(old)).statusCode).toBe(200);
  });

  it('hub lacks records the till believes were acknowledged -> 409', async () => {
    hubHas(3);
    expect((await pair(T1_A, { tillId: 'till-1', chain: slice(6, 10) })).statusCode).toBe(409);
  });

  it('hub empty but chain does not start at seq 1 -> 409', async () => {
    expect((await pair(T1_A, { tillId: 'till-1', chain: slice(4, 10) })).statusCode).toBe(409);
  });

  it('a chain with a gap -> 409', async () => {
    hubHas(5);
    const gappy = [...slice(5, 6), ...slice(8, 10)];
    expect((await pair(T1_A, { tillId: 'till-1', chain: gappy })).statusCode).toBe(409);
  });

  it('an expired code is still reported as expired, before the resume check', async () => {
    const m = master();
    m.version = 8;
    m.tillPairing = [
      {
        tillId: 'till-1',
        codeHash: pairingCodeHash(T1_C),
        expiresAt: '2026-12-05T09:00:00.000+08:00',
      },
    ] as typeof m.tillPairing;
    saveStoreMaster(f.db, m, NOW);
    const res = await pair(T1_C, { tillId: 'till-2', chain: [] });
    expect(res.json()).toEqual({ error: 'pairing_code_expired' });
  });

  it('without resume and with no live token the old behaviour is unchanged', async () => {
    hubHas(8);
    expect((await pair(T1_A)).statusCode).toBe(200);
  });

  it('rejects an oversized chain with 400', async () => {
    const big = Array.from({ length: 5001 }, (_, i) => ({ seq: i + 1, hash: 'a' }));
    expect((await pair(T1_A, { tillId: 'till-1', chain: big })).statusCode).toBe(400);
  });

  it.each([
    ['pairing_code_wrong_till', 403, { tillId: 'till-2', chain: [] as unknown[] }],
    ['journal_mismatch', 409, { tillId: 'till-1', chain: [{ seq: 1, hash: 'f'.repeat(64) }] }],
  ])(
    '%s never revokes a token, consumes the code or counts an attempt',
    async (error, status, resume) => {
      const old = (await pair(T1_A)).json().tillToken as string;
      hubHas(1);
      const before = attempts();
      const res = await pair(T1_B, resume);
      expect(res.statusCode).toBe(status);
      expect(res.json()).toEqual({ error });
      expect((await cursor(old)).statusCode).toBe(200);
      expect(codeUsed(T1_B)).toBe(false);
      expect(attempts()).toBe(before);
    },
  );
});
