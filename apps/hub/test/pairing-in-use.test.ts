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
import { recordTillHead } from '../src/journal/seen.js';
import { makeRequireTill } from '../src/api/auth.js';
import { registerPairRoute } from '../src/api/routes/pair.js';
import { registerTillRoutes } from '../src/api/routes/tills.js';

const HUB = { hubId: 'hub-1', hostname: 'hub.example.test' };
const NOW = new Date('2026-12-06T01:00:00.000Z');
const now = (): Date => NOW;
const EXP = '2026-12-06T12:00:00.000+08:00';
const A = '7K3M-9QXA';
const B = '4H2N-8WZB';

const master = (): StoreMasterData => {
  const m = sampleStoreMaster();
  m.version = 7;
  m.tillPairing = [
    { tillId: 'till-1', codeHash: pairingCodeHash(A), expiresAt: EXP },
    { tillId: 'till-1', codeHash: pairingCodeHash(B), expiresAt: EXP },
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

const hubHas = (n: number): void => {
  expect(ingestEvents(f.db, authFor('till-1'), chain.slice(0, n), now).ok).toBe(true);
};
const head = (seq: number, at: Date = NOW): void =>
  recordTillHead(f.db, 'till-1', { seq, unsentSales: 0 }, at);
const pair = (code: string) =>
  app.inject({
    method: 'POST',
    url: '/v1/pair',
    remoteAddress: '10.0.0.5',
    payload: { pairingCode: code, deviceLabel: 'Till' },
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

/** Asserts a refusal that used up nothing. */
const expectRefusedUntouched = async (code: string, oldToken: string): Promise<void> => {
  const before = attempts();
  const res = await pair(code);
  expect(res.statusCode).toBe(409);
  expect(res.json()).toEqual({ error: 'till_in_use' });
  expect(codeUsed(code)).toBe(false);
  expect(attempts()).toBe(before);
  expect((await cursor(oldToken)).statusCode).toBe(200);
};

describe('fresh pairing (no resume) of a till that is in use', () => {
  it('head_seq ahead of what the hub holds -> 409 till_in_use, nothing used up', async () => {
    const old = (await pair(A)).json().tillToken as string;
    hubHas(6);
    head(10);
    await expectRefusedUntouched(B, old);
  });

  it('paired but never sent anything (no head report) -> 409 till_in_use', async () => {
    const old = (await pair(A)).json().tillToken as string;
    await expectRefusedUntouched(B, old);
  });

  it('hub has events but no head report at all -> 409 till_in_use', async () => {
    const old = (await pair(A)).json().tillToken as string;
    hubHas(6);
    await expectRefusedUntouched(B, old);
  });

  it('head report older than the last stored event -> 409 till_in_use', async () => {
    const old = (await pair(A)).json().tillToken as string;
    hubHas(6);
    head(6, new Date(NOW.getTime() - 60_000));
    await expectRefusedUntouched(B, old);
  });

  it('head equals what the hub holds, reported after the last event -> pairs as before', async () => {
    const old = (await pair(A)).json().tillToken as string;
    hubHas(6);
    head(6);
    const res = await pair(B);
    expect(res.statusCode).toBe(200);
    expect((await cursor(old)).statusCode).toBe(401);
    expect(codeUsed(B)).toBe(true);
  });

  it('all tokens already revoked -> pairs whatever the head says', async () => {
    await pair(A);
    hubHas(6);
    head(10);
    f.db.prepare('UPDATE till_tokens SET revoked_at = ?').run(NOW.toISOString());
    expect((await pair(B)).statusCode).toBe(200);
  });
});
