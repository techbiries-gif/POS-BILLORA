import * as fs from 'node:fs';
import * as path from 'node:path';
import { X509Certificate } from 'node:crypto';
import * as acme from 'acme-client';
import type { CloudClient } from '../cloud/client.js';
import type { Db } from '../db/open.js';
import { nextDelayMs } from '../sync/backoff.js';

const DAY_MS = 86_400_000;
export const RENEW_BEFORE_DAYS = 30;
export const ALERT_BEFORE_DAYS = 14;
export const CERT_ALERT_KIND = 'cert_expiring';

/** Our small view of an ACME client: issue a cert for `csr`, publishing DNS-01 TXT through the callbacks. */
export interface AcmeClient {
  issue(opts: {
    csr: string;
    hostname: string;
    setTxt(value: string): Promise<void>;
    clearTxt(value: string): Promise<void>;
  }): Promise<{ cert: string }>;
}

export interface CertBundle {
  key: string;
  cert: string;
  hostname: string;
  notAfter: Date;
}

export interface CertOptions {
  hostname: string;
  now?: () => Date;
  /** When given, `cert_expiring` alerts are raised/cleared here. */
  db?: Db;
}

const tlsDir = (dataDir: string): string => path.join(dataDir, 'tls');

/** Real adapter over acme-client (Let's Encrypt, DNS-01). NOT exercised by tests. */
export const acmeClientAdapter = (opts: {
  directoryUrl?: string;
  accountKeyFile: string;
}): AcmeClient => ({
  async issue({ csr, setTxt, clearTxt }) {
    let accountKey: Buffer;
    if (fs.existsSync(opts.accountKeyFile)) {
      accountKey = fs.readFileSync(opts.accountKeyFile);
    } else {
      accountKey = await acme.crypto.createPrivateEcdsaKey('P-256');
      fs.mkdirSync(path.dirname(opts.accountKeyFile), { recursive: true });
      fs.writeFileSync(opts.accountKeyFile, accountKey, { mode: 0o600 });
    }
    const client = new acme.Client({
      directoryUrl: opts.directoryUrl ?? acme.directory.letsencrypt.production,
      accountKey,
    });
    // For dns-01 acme-client passes the final TXT value (digest) as keyAuthorization.
    const cert = await client.auto({
      csr,
      termsOfServiceAgreed: true,
      challengePriority: ['dns-01'],
      challengeCreateFn: (_authz, _challenge, keyAuthorization) => setTxt(keyAuthorization),
      challengeRemoveFn: (_authz, _challenge, keyAuthorization) => clearTxt(keyAuthorization),
    });
    return { cert };
  },
});

const parseBundle = (key: string, cert: string, hostname: string): CertBundle | undefined => {
  try {
    const x = new X509Certificate(cert);
    if (x.checkHost(hostname) === undefined) return undefined;
    return { key, cert, hostname, notAfter: new Date(x.validTo) };
  } catch {
    return undefined;
  }
};

/** Read the cert on disk, if any (any validity, must match the hostname). */
export const readCertFromDisk = (dataDir: string, hostname: string): CertBundle | undefined => {
  try {
    const dir = tlsDir(dataDir);
    const key = fs.readFileSync(path.join(dir, 'hub.key'), 'utf8');
    const cert = fs.readFileSync(path.join(dir, 'hub.crt'), 'utf8');
    return parseBundle(key, cert, hostname);
  } catch {
    return undefined;
  }
};

const writeAtomic = (file: string, data: string, mode: number): void => {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, data, { mode });
  fs.renameSync(tmp, file);
};

const daysLeft = (b: CertBundle, now: Date): number =>
  (b.notAfter.getTime() - now.getTime()) / DAY_MS;

/** Generate a P-256 key + CSR, run ACME DNS-01 via the cloud, persist and return the new cert. */
export const requestCert = async (
  cloud: CloudClient,
  acmeClient: AcmeClient,
  dataDir: string,
  hostname: string,
): Promise<CertBundle> => {
  const keyBuf = await acme.crypto.createPrivateEcdsaKey('P-256');
  const [, csrBuf] = await acme.crypto.createCsr(
    { commonName: hostname, altNames: [hostname] },
    keyBuf,
  );
  const { cert } = await acmeClient.issue({
    csr: csrBuf.toString(),
    hostname,
    setTxt: (v) => cloud.setAcmeTxt(v),
    clearTxt: (v) => cloud.clearAcmeTxt(v),
  });
  const key = keyBuf.toString();
  const bundle = parseBundle(key, cert, hostname);
  if (bundle === undefined) {
    throw new Error(`ACME returned a certificate not valid for ${hostname}`);
  }
  const dir = tlsDir(dataDir);
  fs.mkdirSync(dir, { recursive: true });
  writeAtomic(path.join(dir, 'hub.key'), key, 0o600);
  writeAtomic(path.join(dir, 'hub.crt'), cert, 0o644);
  return bundle;
};

const alertOpen = (db: Db): boolean =>
  db.prepare('SELECT 1 FROM alerts WHERE kind = ? AND cleared_at IS NULL').get(CERT_ALERT_KIND) !==
  undefined;

const raiseAlert = (db: Db, detail: string, now: Date): void => {
  if (alertOpen(db)) return;
  db.prepare('INSERT INTO alerts (kind, detail, created_at) VALUES (?, ?, ?)').run(
    CERT_ALERT_KIND,
    detail,
    now.toISOString(),
  );
};

const clearAlert = (db: Db, now: Date): void => {
  db.prepare('UPDATE alerts SET cleared_at = ? WHERE kind = ? AND cleared_at IS NULL').run(
    now.toISOString(),
    CERT_ALERT_KIND,
  );
};

/** After a failed renewal: alert if the old cert is < 14 days from expiry (or expired). */
const noteFailure = (
  db: Db | undefined,
  old: CertBundle | undefined,
  now: Date,
  err: unknown,
): void => {
  if (db === undefined || old === undefined) return;
  if (daysLeft(old, now) < ALERT_BEFORE_DAYS) {
    const msg = err instanceof Error ? err.message : String(err);
    raiseAlert(
      db,
      `certificate for ${old.hostname} expires ${old.notAfter.toISOString()}; renewal failed: ${msg}`,
      now,
    );
  }
};

/**
 * Return a usable cert. A valid on-disk cert with >= 30 days left is returned
 * without calling ACME. Otherwise renew; if renewal fails but an old cert exists
 * it is returned anyway (the hub never stops serving) and `cert_expiring` is
 * raised when < 14 days remain. Throws only when no cert exists at all.
 */
export const loadOrRequestCert = async (
  cloud: CloudClient,
  acmeClient: AcmeClient,
  dataDir: string,
  opts: CertOptions,
): Promise<CertBundle> => {
  const now = (opts.now ?? (() => new Date()))();
  const existing = readCertFromDisk(dataDir, opts.hostname);
  if (existing !== undefined && daysLeft(existing, now) >= RENEW_BEFORE_DAYS) return existing;
  try {
    const fresh = await requestCert(cloud, acmeClient, dataDir, opts.hostname);
    if (opts.db !== undefined) clearAlert(opts.db, now);
    return fresh;
  } catch (err) {
    if (existing === undefined) throw err;
    noteFailure(opts.db, existing, now, err);
    return existing;
  }
};

export interface RenewalHandle {
  stop(): void;
  checkNow(): Promise<'ok' | 'renewed' | 'failed'>;
}

/**
 * Periodically renew when < 30 days remain; on failure retry with backoff.
 * `onRenewed` is how the server hot-swaps the TLS context, e.g.
 * `onRenewed: (c) => httpsServer.setSecureContext({ key: c.key, cert: c.cert })`.
 */
export const scheduleRenewal = (opts: {
  cloud: CloudClient;
  acme: AcmeClient;
  dataDir: string;
  hostname: string;
  db?: Db;
  now?: () => Date;
  onRenewed?: (cert: CertBundle) => void;
  checkEveryMs?: number;
  rand?: () => number;
}): RenewalHandle => {
  const now = opts.now ?? (() => new Date());
  const checkEveryMs = opts.checkEveryMs ?? 12 * 3_600_000;
  let attempt = 0;
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;

  const arm = (ms: number): void => {
    if (stopped) return;
    if (timer !== undefined) clearTimeout(timer);
    timer = setTimeout(() => void checkNow(), ms);
    timer.unref();
  };

  const checkNow = async (): Promise<'ok' | 'renewed' | 'failed'> => {
    const at = now();
    const existing = readCertFromDisk(opts.dataDir, opts.hostname);
    if (existing !== undefined && daysLeft(existing, at) >= RENEW_BEFORE_DAYS) {
      attempt = 0;
      if (opts.db !== undefined) clearAlert(opts.db, at);
      arm(checkEveryMs);
      return 'ok';
    }
    try {
      const fresh = await requestCert(opts.cloud, opts.acme, opts.dataDir, opts.hostname);
      attempt = 0;
      if (opts.db !== undefined) clearAlert(opts.db, at);
      opts.onRenewed?.(fresh);
      arm(checkEveryMs);
      return 'renewed';
    } catch (err) {
      noteFailure(opts.db, existing, at, err);
      arm(nextDelayMs(attempt, opts.rand, 60_000, checkEveryMs));
      attempt++;
      return 'failed';
    }
  };

  arm(checkEveryMs);
  return {
    checkNow,
    stop: () => {
      stopped = true;
      if (timer !== undefined) clearTimeout(timer);
    },
  };
};
