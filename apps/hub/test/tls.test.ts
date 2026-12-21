import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MIGRATIONS_DIR, openDb, type Db } from '../src/db/open.js';
import { migrate } from '../src/db/migrate.js';
import { FakeCloud } from '../test-support/fake-cloud.js';
import {
  loadOrRequestCert,
  scheduleRenewal,
  type AcmeClient,
  type CertBundle,
} from '../src/tls/cert.js';
import { startLanIpWatch } from '../src/tls/lan-ip.js';
import { buildRedirectServer } from '../src/tls/redirect.js';

const HOST = 'h-abc.hub.example.ph';
const DAY = 86_400_000;

let tmp: string;
let db: Db;
let cloud: FakeCloud;

const selfSigned = (days: number): { key: string; cert: string } => {
  const k = path.join(tmp, `k${days}.pem`);
  const c = path.join(tmp, `c${days}.pem`);
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'ec',
      '-pkeyopt',
      'ec_paramgen_curve:P-256',
      '-nodes',
      '-days',
      String(days),
      '-subj',
      `/CN=${HOST}`,
      '-addext',
      `subjectAltName=DNS:${HOST}`,
      '-keyout',
      k,
      '-out',
      c,
    ],
    { stdio: 'ignore' },
  );
  return { key: fs.readFileSync(k, 'utf8'), cert: fs.readFileSync(c, 'utf8') };
};

const putOnDisk = (days: number): void => {
  const { key, cert } = selfSigned(days);
  fs.mkdirSync(path.join(tmp, 'tls'), { recursive: true });
  fs.writeFileSync(path.join(tmp, 'tls', 'hub.key'), key);
  fs.writeFileSync(path.join(tmp, 'tls', 'hub.crt'), cert);
};

/** Fake ACME server: publishes+clears a TXT via the callbacks, returns a 90-day cert. */
class FakeAcme implements AcmeClient {
  calls = 0;
  csrs: string[] = [];
  fail = false;
  async issue(o: Parameters<AcmeClient['issue']>[0]): Promise<{ cert: string }> {
    this.calls++;
    this.csrs.push(o.csr);
    await o.setTxt('txt-value-1');
    try {
      if (this.fail) throw new Error('acme failure');
      return { cert: selfSigned(90).cert };
    } finally {
      await o.clearTxt('txt-value-1');
    }
  }
}

const openAlerts = (): number =>
  (
    db
      .prepare("SELECT COUNT(*) AS n FROM alerts WHERE kind='cert_expiring' AND cleared_at IS NULL")
      .get() as { n: number }
  ).n;

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-tls-'));
  db = openDb(path.join(tmp, 'hub.sqlite'));
  migrate(db, MIGRATIONS_DIR);
  cloud = new FakeCloud();
});
afterEach(() => {
  db.close();
});

describe('loadOrRequestCert', () => {
  it('requests a cert when none is on disk, publishing and clearing the TXT', async () => {
    const acme = new FakeAcme();
    const c = await loadOrRequestCert(cloud, acme, tmp, { hostname: HOST });
    expect(c.hostname).toBe(HOST);
    expect(c.notAfter.getTime()).toBeGreaterThan(Date.now() + 80 * DAY);
    expect(cloud.acmeTxt).toEqual([
      { op: 'set', value: 'txt-value-1' },
      { op: 'clear', value: 'txt-value-1' },
    ]);
    expect(acme.csrs[0]).toContain('CERTIFICATE REQUEST');
    expect(fs.existsSync(path.join(tmp, 'tls', 'hub.crt'))).toBe(true);
    expect(fs.statSync(path.join(tmp, 'tls', 'hub.key')).mode & 0o777).toBe(0o600);
  });

  it('returns a valid on-disk cert (>= 30 days) without calling ACME', async () => {
    putOnDisk(60);
    const acme = new FakeAcme();
    const c = await loadOrRequestCert(cloud, acme, tmp, { hostname: HOST });
    expect(acme.calls).toBe(0);
    expect(c.hostname).toBe(HOST);
  });

  it('renews a cert with 29 days left', async () => {
    putOnDisk(29);
    const acme = new FakeAcme();
    const c = await loadOrRequestCert(cloud, acme, tmp, { hostname: HOST });
    expect(acme.calls).toBe(1);
    expect(c.notAfter.getTime()).toBeGreaterThan(Date.now() + 80 * DAY);
  });

  it('expired cert + cloud unreachable keeps serving the old cert and raises cert_expiring', async () => {
    putOnDisk(1);
    const before = fs.readFileSync(path.join(tmp, 'tls', 'hub.crt'), 'utf8');
    cloud.setOnline(false);
    const acme = new FakeAcme();
    const now = () => new Date(Date.now() + 40 * DAY);
    const c = await loadOrRequestCert(cloud, acme, tmp, { hostname: HOST, now, db });
    expect(c.cert).toBe(before);
    expect(fs.readFileSync(path.join(tmp, 'tls', 'hub.crt'), 'utf8')).toBe(before);
    expect(openAlerts()).toBe(1);
    await loadOrRequestCert(cloud, acme, tmp, { hostname: HOST, now, db });
    expect(openAlerts()).toBe(1);
  });

  it('throws when there is no cert at all and ACME fails', async () => {
    const acme = new FakeAcme();
    acme.fail = true;
    await expect(loadOrRequestCert(cloud, acme, tmp, { hostname: HOST })).rejects.toThrow();
    expect(cloud.acmeTxt.at(-1)).toEqual({ op: 'clear', value: 'txt-value-1' });
  });
});

describe('scheduleRenewal', () => {
  it('ok when >= 30 days left; no ACME call', async () => {
    putOnDisk(60);
    const acme = new FakeAcme();
    const h = scheduleRenewal({ cloud, acme, dataDir: tmp, hostname: HOST, db });
    expect(await h.checkNow()).toBe('ok');
    expect(acme.calls).toBe(0);
    h.stop();
  });

  it('renews at 29 days, calls onRenewed, and clears an open alert', async () => {
    putOnDisk(29);
    db.prepare(
      "INSERT INTO alerts (kind, detail, created_at) VALUES ('cert_expiring','x','t')",
    ).run();
    const acme = new FakeAcme();
    const got: CertBundle[] = [];
    const h = scheduleRenewal({
      cloud,
      acme,
      dataDir: tmp,
      hostname: HOST,
      db,
      onRenewed: (c) => got.push(c),
    });
    expect(await h.checkNow()).toBe('renewed');
    expect(got).toHaveLength(1);
    expect(openAlerts()).toBe(0);
    h.stop();
  });

  it('failure at 29 days: no alert yet; at 10 days: one alert; retries with backoff', async () => {
    putOnDisk(29);
    const acme = new FakeAcme();
    acme.fail = true;
    const h = scheduleRenewal({
      cloud,
      acme,
      dataDir: tmp,
      hostname: HOST,
      db,
      rand: () => 0,
      checkEveryMs: 3_600_000,
    });
    expect(await h.checkNow()).toBe('failed');
    expect(openAlerts()).toBe(0);
    const later = scheduleRenewal({
      cloud,
      acme,
      dataDir: tmp,
      hostname: HOST,
      db,
      rand: () => 0.5,
      now: () => new Date(Date.now() + 20 * DAY),
    });
    expect(await later.checkNow()).toBe('failed');
    expect(await later.checkNow()).toBe('failed');
    expect(openAlerts()).toBe(1);
    // backoff retry fires on its own (rand=0 -> zero delay)
    const calls = acme.calls;
    await vi.waitFor(() => expect(acme.calls).toBeGreaterThan(calls));
    h.stop();
    later.stop();
  });
});

describe('startLanIpWatch', () => {
  it('calls setLanIp once for an unchanged IP, again when it changes', async () => {
    let ip: string | undefined = '192.168.1.10';
    const w = startLanIpWatch({ cloud, getIp: () => ip, intervalMs: 1_000_000 });
    await w.tick();
    await w.tick();
    expect(cloud.lanIps).toEqual(['192.168.1.10']);
    ip = '192.168.1.11';
    await w.tick();
    expect(cloud.lanIps).toEqual(['192.168.1.10', '192.168.1.11']);
    w.stop();
  });

  it('retries at the next tick when the cloud is unreachable', async () => {
    cloud.setOnline(false);
    const w = startLanIpWatch({ cloud, getIp: () => '10.0.0.5', intervalMs: 1_000_000 });
    await w.tick();
    expect(cloud.lanIps).toEqual([]);
    cloud.setOnline(true);
    await w.tick();
    expect(cloud.lanIps).toEqual(['10.0.0.5']);
    w.stop();
  });
});

describe('buildRedirectServer', () => {
  it('301s every request to https://<hostname><url>', async () => {
    const app = buildRedirectServer(HOST);
    const r = await app.inject({ method: 'GET', url: '/till?x=1' });
    expect(r.statusCode).toBe(301);
    expect(r.headers.location).toBe(`https://${HOST}/till?x=1`);
    const p = await app.inject({ method: 'POST', url: '/v1/x' });
    expect(p.statusCode).toBe(301);
    await app.close();
  });
});
