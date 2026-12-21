import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { sealEvent, type JournalEvent } from '@pos-base/core';
import { KNOWN_EVENT, sampleStoreMaster } from '@pos-base/core/testing';
import {
  classifyCloudError,
  CloudAuthRevokedError,
  CloudRejectedError,
  CloudUnavailableError,
} from '../src/cloud/client.js';
import {
  createSupabaseCloud,
  readHubSecrets,
  secretsPath,
  writeHubSecrets,
} from '../src/cloud/supabase.js';
import type { HubCredentials } from '@pos-base/cloud-contract';
import { FakeCloud } from '../test-support/fake-cloud.js';

/** Event `seq` of a validly sealed chain for the till (the FakeCloud verifies hashes and links like the real cloud). */
const ev = (tillId: string, seq: number, variant = ''): JournalEvent => {
  let prev: JournalEvent | null = null;
  for (let n = 1; n <= seq; n++) {
    prev = sealEvent(prev, {
      ...(KNOWN_EVENT as JournalEvent),
      eventId: `e-${tillId}-${n}`,
      tillId,
      ...(n === seq && variant !== '' ? { actorId: variant } : {}),
    } as never);
  }
  return prev as JournalEvent;
};

const creds: HubCredentials = {
  supabaseUrl: 'https://x.supabase.co',
  anonKey: 'anon',
  hubId: 'hub-1',
  storeId: 'store-1',
  businessId: 'biz-1',
  hubEmail: 'hub-1@hubs.example',
  secret: 's3cret',
  hostname: 'h-hub1.hub.example',
};

describe('FakeCloud', () => {
  it('push is idempotent by eventId', async () => {
    const c = new FakeCloud();
    const e = ev('t1', 1);
    expect((await c.pushEvents([e]))[0]?.status).toBe('accepted');
    expect((await c.pushEvents([e]))[0]?.status).toBe('duplicate');
    expect(c.events()).toHaveLength(1);
  });

  it('reports conflict for same id with different hash', async () => {
    const c = new FakeCloud();
    await c.pushEvents([ev('t1', 1)]);
    const r = await c.pushEvents([ev('t1', 1, 'other')]);
    expect(r[0]?.status).toBe('conflict');
    expect(c.events()[0]?.hash).toBe(ev('t1', 1).hash);
  });

  it('verifies the hash and the chain link like the real cloud, and stores nothing it rejects', async () => {
    const c = new FakeCloud();
    const e1 = ev('t1', 1);
    const tampered = {
      ...e1,
      payload: { ...(e1.payload as object), x: 1 },
    } as unknown as JournalEvent;
    expect(await c.pushEvents([tampered])).toEqual([
      { eventId: e1.eventId, status: 'rejected', reason: 'hash_mismatch' },
    ]);
    const badPrev = { ...ev('t1', 2), prevHash: 'f'.repeat(64) } as JournalEvent;
    expect(
      (await c.pushEvents([e1, badPrev])).map((r) => r.status + ':' + (r.reason ?? '')),
    ).toEqual(['accepted:', 'rejected:chain_break']);
    const nonGenesis = { ...ev('t2', 1), prevHash: 'a'.repeat(64) } as JournalEvent;
    expect((await c.pushEvents([nonGenesis]))[0]?.reason).toBe('chain_break');
    expect(c.events()).toHaveLength(1);
    // a gap fill must also match the stored successor
    await c.pushEvents([ev('t3', 1), ev('t3', 3)]);
    const other2 = ev('t3', 2, 'someone-else');
    expect((await c.pushEvents([other2]))[0]?.reason).toBe('chain_break');
    expect((await c.pushEvents([ev('t3', 2)]))[0]?.status).toBe('accepted');
  });

  it('supports injected per-event rejection and the 500 cap', async () => {
    const c = new FakeCloud();
    c.rejectEvent('e-t1-1', 'invalid');
    expect(await c.pushEvents([ev('t1', 1)])).toEqual([
      { eventId: 'e-t1-1', status: 'rejected', reason: 'invalid' },
    ]);
    const many = Array.from({ length: 501 }, (_, i) => ev('t2', i + 1));
    await expect(c.pushEvents(many)).rejects.toBeInstanceOf(CloudRejectedError);
  });

  it('offline, failNext and revoke map to the right errors', async () => {
    const c = new FakeCloud();
    c.setOnline(false);
    await expect(c.tillCursors()).rejects.toBeInstanceOf(CloudUnavailableError);
    c.setOnline(true);
    c.failNext(2);
    await expect(c.setLanIp('1.2.3.4')).rejects.toBeInstanceOf(CloudUnavailableError);
    await expect(c.setLanIp('1.2.3.4')).rejects.toBeInstanceOf(CloudUnavailableError);
    await c.setLanIp('1.2.3.4');
    expect(c.lanIps).toEqual(['1.2.3.4']);
    c.revoke();
    await expect(c.pushEvents([ev('t1', 1)])).rejects.toBeInstanceOf(CloudAuthRevokedError);
    c.revoke(401);
    await expect(c.pushEvents([ev('t1', 1)])).rejects.toBeInstanceOf(CloudAuthRevokedError);
    expect(c.calls.pushEvents).toBe(2);
  });

  it('fetchEvents pages in cloud-seq order', async () => {
    const c = new FakeCloud();
    await c.pushEvents([1, 2, 3, 4, 5].map((n) => ev('t1', n)));
    const p1 = await c.fetchEvents(0, 2);
    expect(p1.events.map((e) => e.seq)).toEqual([1, 2]);
    expect(p1.next).toBe(2);
    const p3 = await c.fetchEvents(4, 2);
    expect(p3.events.map((e) => e.seq)).toEqual([5]);
    expect(p3.next).toBeNull();
  });

  it('tillCursors gives highest contiguous seq per till', async () => {
    const c = new FakeCloud();
    await c.pushEvents([ev('t1', 1), ev('t1', 2), ev('t1', 4), ev('t2', 2)]);
    const cur = await c.tillCursors();
    expect(cur).toContainEqual({ tillId: 't1', contiguousSeq: 2 });
    expect(cur).toContainEqual({ tillId: 't2', contiguousSeq: 0 });
  });

  it('pullMaster returns unchanged when version matches', async () => {
    const c = new FakeCloud();
    const m = sampleStoreMaster();
    c.setMaster(m);
    expect(await c.pullMaster(m.version)).toEqual({ unchanged: true, version: m.version });
    expect(await c.pullMaster(m.version - 1)).toEqual(m);
  });

  it('claim consumes a one-time code; unknown code is rejected', async () => {
    const c = new FakeCloud();
    c.setClaim('CODE', creds);
    expect(await c.claim('CODE')).toEqual(creds);
    await expect(c.claim('CODE')).rejects.toBeInstanceOf(CloudRejectedError);
  });

  it('records acme, uploads and release downloads', async () => {
    const c = new FakeCloud();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fc-'));
    const snap = path.join(dir, 's.db');
    fs.writeFileSync(snap, 'abc');
    await c.uploadSnapshot('s.db', snap);
    expect(c.uploads[0]).toMatchObject({ name: 's.db', size: 3 });
    await c.setAcmeTxt('v1');
    await c.clearAcmeTxt('v1');
    expect(c.acmeTxt).toEqual([
      { op: 'set', value: 'v1' },
      { op: 'clear', value: 'v1' },
    ]);
    expect(await c.latestRelease('stable')).toBeNull();
    c.setRelease(
      'stable',
      { version: '1.0.0', path: 'hub/1.0.0.tgz', sha256: 'x', signature: 'y' },
      Buffer.from('zip'),
    );
    expect((await c.latestRelease('stable'))?.version).toBe('1.0.0');
    const out = path.join(dir, 'out', 'r.tgz');
    await c.downloadRelease('hub/1.0.0.tgz', out);
    expect(fs.readFileSync(out, 'utf8')).toBe('zip');
  });
});

describe('classifyCloudError', () => {
  it('maps network errors and 5xx to unavailable', () => {
    expect(classifyCloudError(new TypeError('fetch failed'))).toBeInstanceOf(CloudUnavailableError);
    expect(classifyCloudError({ status: 503, message: 'x' })).toBeInstanceOf(CloudUnavailableError);
    expect(classifyCloudError({ status: 0, message: 'x' })).toBeInstanceOf(CloudUnavailableError);
    expect(classifyCloudError({ name: 'AbortError', message: 'timeout' })).toBeInstanceOf(
      CloudUnavailableError,
    );
    expect(classifyCloudError({ status: 429, message: 'slow down' })).toBeInstanceOf(
      CloudUnavailableError,
    );
  });
  it('maps 401 / invalid_grant / refresh token errors to revoked', () => {
    expect(classifyCloudError({ status: 401, message: 'jwt' })).toBeInstanceOf(
      CloudAuthRevokedError,
    );
    expect(classifyCloudError({ status: 400, code: 'invalid_grant', message: 'x' })).toBeInstanceOf(
      CloudAuthRevokedError,
    );
    expect(
      classifyCloudError({
        status: 400,
        message: 'Invalid Refresh Token: Refresh Token Not Found',
      }),
    ).toBeInstanceOf(CloudAuthRevokedError);
    expect(classifyCloudError({ context: { status: 401 }, message: 'x' })).toBeInstanceOf(
      CloudAuthRevokedError,
    );
  });
  it('maps 403 not_a_hub (revoked or replaced hub) to revoked, like 401', () => {
    expect(classifyCloudError({ status: 403, code: '42501', message: 'not_a_hub' })).toBeInstanceOf(
      CloudAuthRevokedError,
    );
    expect(classifyCloudError({ context: { status: 403 }, message: 'not_a_hub' })).toBeInstanceOf(
      CloudAuthRevokedError,
    );
  });
  it('keeps any other 403 a plain rejection', () => {
    const r = classifyCloudError({ status: 403, code: '42501', message: 'permission denied' });
    expect(r).toBeInstanceOf(CloudRejectedError);
    expect((r as CloudRejectedError).status).toBe(403);
  });
  it('maps other 4xx to rejected, and passes typed errors through', () => {
    const r = classifyCloudError({ status: 422, message: 'bad' });
    expect(r).toBeInstanceOf(CloudRejectedError);
    expect((r as CloudRejectedError).status).toBe(422);
    expect(classifyCloudError({ status: 404, message: 'nf' })).toBeInstanceOf(CloudRejectedError);
    const u = new CloudUnavailableError();
    expect(classifyCloudError(u)).toBe(u);
  });
});

describe('hub secrets file', () => {
  const tmp = (): string => fs.mkdtempSync(path.join(os.tmpdir(), 'hubsec-'));
  it('round-trips a 0600 file', () => {
    const d = tmp();
    writeHubSecrets(d, creds);
    expect(fs.statSync(secretsPath(d)).mode & 0o777).toBe(0o600);
    expect(readHubSecrets(d)).toEqual(creds);
  });
  it('refuses a group/world readable file without leaking the secret', () => {
    const d = tmp();
    writeHubSecrets(d, creds);
    fs.chmodSync(secretsPath(d), 0o644);
    let msg = '';
    try {
      readHubSecrets(d);
    } catch (e) {
      msg = (e as Error).message;
    }
    expect(msg).toMatch(/0600/);
    expect(msg).not.toContain('s3cret');
  });
  it('rejects a file with missing fields', () => {
    const d = tmp();
    writeHubSecrets(d, { ...creds, secret: '' });
    expect(() => readHubSecrets(d)).toThrow(/missing field secret/);
  });
});

describe.skipIf(!process.env['SUPABASE_TEST_URL'])('Supabase contract (live)', () => {
  it('signs in and pulls master data', async () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'hubsb-'));
    writeHubSecrets(d, {
      ...creds,
      supabaseUrl: process.env['SUPABASE_TEST_URL'] ?? '',
      anonKey: process.env['SUPABASE_TEST_ANON_KEY'] ?? '',
      hubEmail: process.env['SUPABASE_TEST_HUB_EMAIL'] ?? '',
      secret: process.env['SUPABASE_TEST_HUB_SECRET'] ?? '',
    });
    const cloud = createSupabaseCloud({ dataDir: d });
    const r = await cloud.pullMaster(0);
    expect(r).toBeTruthy();
  });
});
