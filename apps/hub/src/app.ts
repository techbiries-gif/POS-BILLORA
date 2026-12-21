import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { tillSnapshot } from '@pos-base/core';
import { queryStatus, sendRaw } from '@pos-base/escpos-transport';
import type { FastifyInstance } from 'fastify';
import { buildServer } from './api/server.js';
import type { CloudClient } from './cloud/client.js';
import { createSupabaseCloud, secretsPath } from './cloud/supabase.js';
import type { HubConfig } from './config.js';
import { migrate } from './db/migrate.js';
import { MIGRATIONS_DIR, openDb } from './db/open.js';
import type { Db } from './db/open.js';
import { startGapMonitor } from './journal/gaps.js';
import type { Logger } from './log.js';
import { latestStoreMaster, printerForTill } from './master/store.js';
import { PrintQueue } from './print/queue.js';
import { makeReprintDoc } from './print/reprint.js';
import { startSyncDown } from './sync/down.js';
import { nextDelayMs } from './sync/backoff.js';
import { startSyncUp } from './sync/up.js';
import { makeClockProbe } from './time/clock.js';
import { acmeClientAdapter, loadOrRequestCert, scheduleRenewal } from './tls/cert.js';
import type { AcmeClient, CertBundle } from './tls/cert.js';
import { startLanIpWatch } from './tls/lan-ip.js';
import { buildRedirectServer } from './tls/redirect.js';
import { loadReleaseManifest } from './release/manifest.js';

export interface HubOverrides {
  log: Logger;
  /** `null` = unclaimed hub. Default: Supabase cloud when `<dataDir>/secrets/hub.json` exists. */
  cloud?: CloudClient | null;
  acme?: AcmeClient;
  clockSynced?: () => Promise<boolean>;
  version?: string;
  now?: () => Date;
  /** First-boot cert retry delay base/cap (ms). Defaults 60 s / 5 min. */
  certRetryBaseMs?: number;
  certRetryMaxMs?: number;
  /**
   * Called when a certificate is obtained after the hub started in plain-HTTP mode. Default:
   * exit(0) so systemd (Restart=always) restarts the hub into HTTPS + the port-80 redirect.
   */
  onCertObtained?: () => void;
}

export interface RunningHub {
  mode: 'https' | 'http';
  /** Bound ports (useful when configured with port 0). */
  httpPort: number | undefined;
  httpsPort: number | undefined;
  server: FastifyInstance;
  stop(): Promise<void>;
}

/** Release manifest version when present, else apps/hub/package.json. */
export const readVersion = (env: NodeJS.ProcessEnv = process.env): string => {
  const releaseDir = env.POS_HUB_RELEASE_DIR ?? '/opt/pos-hub/current';
  for (const file of [
    path.join(releaseDir, 'manifest.json'),
    path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'package.json'),
  ]) {
    try {
      const v = (JSON.parse(fs.readFileSync(file, 'utf8')) as { version?: unknown }).version;
      if (typeof v === 'string' && v !== '') return v;
    } catch {
      // try the next source
    }
  }
  return '0.0.0';
};

const portOf = (app: FastifyInstance): number | undefined => {
  const a = app.server.address();
  return a !== null && typeof a === 'object' ? a.port : undefined;
};

/**
 * Compose and start everything. Throws DbCorruptError (caller exits 78) if the database is bad.
 *
 * Claimed hub + cert: HTTPS on `httpsPort`, redirect server on `httpPort`.
 * Unclaimed hub, or no cert obtainable yet (first boot, cloud offline): the full app on plain HTTP
 * on `httpPort` so the setup team can reach /hub. The cert is retried with backoff; once obtained
 * the hub exits 0 and systemd restarts it into HTTPS (see `onCertObtained`).
 */
export const startHub = async (config: HubConfig, o: HubOverrides): Promise<RunningHub> => {
  const { log } = o;
  const now = o.now ?? ((): Date => new Date());
  const db: Db = openDb(`${config.dataDir}/hub.sqlite`);
  try {
    migrate(db, MIGRATIONS_DIR);
  } catch (err) {
    db.close();
    throw err;
  }

  const cloud: CloudClient | null =
    o.cloud !== undefined
      ? o.cloud
      : fs.existsSync(secretsPath(config.dataDir))
        ? createSupabaseCloud({ dataDir: config.dataDir })
        : null;
  if (cloud === null) log.warn('hub is not claimed yet: run `pos-hub pair <claimCode>`');

  const clockSynced = o.clockSynced ?? makeClockProbe();
  const queue = new PrintQueue(db, {
    send: sendRaw,
    status: queryStatus,
    printerFor: (tillId) => printerForTill(db, tillId),
    reprintDoc: makeReprintDoc(db, (tillId) => {
      const m = latestStoreMaster(db);
      return m ? tillSnapshot(m, tillId) : undefined;
    }),
    now,
    log,
  });
  queue.recoverAfterRestart();
  queue.start();

  const syncUp = cloud
    ? startSyncUp(db, cloud, { now, log: (msg, detail) => log.info(detail ?? {}, msg) })
    : undefined;
  const syncDown = cloud ? startSyncDown(db, cloud, { now, log }) : undefined;
  const gapMonitor = startGapMonitor(db, { now });
  const lanIp = cloud ? startLanIpWatch({ cloud }) : undefined;

  // ---- certificate ----
  const hostname = config.hub?.hostname;
  let bundle: CertBundle | undefined;
  const acmeClient =
    o.acme ?? acmeClientAdapter({ accountKeyFile: `${config.dataDir}/tls/acme-account.key` });
  if (cloud && hostname) {
    try {
      bundle = await loadOrRequestCert(cloud, acmeClient, config.dataDir, { hostname, db, now });
    } catch (err) {
      log.warn({ err }, 'no certificate yet; serving plain HTTP and retrying');
    }
  }
  let currentCert: CertBundle | undefined = bundle;

  // Load release manifest for helper downloads
  const releaseDir = process.env.POS_HUB_RELEASE_DIR ?? '/opt/pos-hub/current';
  const releaseManifest = loadReleaseManifest(releaseDir);
  const getMinHelperVersion = (): string => releaseManifest?.minHelperVersion ?? '0.0.0';

  const common = {
    log,
    db,
    now,
    clockSynced,
    queue,
    version: o.version ?? readVersion(),
    cert: (): { notAfter: Date } | null =>
      currentCert ? { notAfter: currentCert.notAfter } : null,
    tillDistDir: config.tillDistDir,
    downloadsDir: config.downloadsDir,
    getMinHelperVersion,
    releaseManifest: () => releaseManifest,
    onEventsStored: (): void => syncUp?.kick(),
    ...(config.hub ? { hub: config.hub } : {}),
    ...(syncUp ? { syncUp } : {}),
  };

  const closers: Array<() => Promise<void> | void> = [];
  let renewal: { stop(): void } | undefined;
  let retryTimer: NodeJS.Timeout | undefined;
  let stopped = false;
  let mode: 'https' | 'http';
  let httpPort: number | undefined;
  let httpsPort: number | undefined;
  let server: FastifyInstance;

  if (bundle && cloud && hostname) {
    mode = 'https';
    server = buildServer({ ...common, https: { key: bundle.key, cert: bundle.cert } });
    await server.listen({ port: config.httpsPort, host: '0.0.0.0' });
    httpsPort = portOf(server);
    const redirect = buildRedirectServer(hostname);
    await redirect.listen({ port: config.httpPort, host: '0.0.0.0' });
    httpPort = portOf(redirect);
    closers.push(() => redirect.close());
    renewal = scheduleRenewal({
      cloud,
      acme: acmeClient,
      dataDir: config.dataDir,
      hostname,
      db,
      now,
      onRenewed: (c) => {
        currentCert = c;
        (server.server as unknown as { setSecureContext(o: object): void }).setSecureContext({
          key: c.key,
          cert: c.cert,
        });
        log.info({ notAfter: c.notAfter.toISOString() }, 'certificate renewed and hot-swapped');
      },
    });
  } else {
    mode = 'http';
    server = buildServer(common);
    await server.listen({ port: config.httpPort, host: '0.0.0.0' });
    httpPort = portOf(server);
    if (cloud && hostname) {
      let attempt = 0;
      const retry = (): void => {
        if (stopped) return;
        const delay = nextDelayMs(
          attempt++,
          undefined,
          o.certRetryBaseMs ?? 60_000,
          o.certRetryMaxMs ?? 300_000,
        );
        retryTimer = setTimeout(() => {
          loadOrRequestCert(cloud, acmeClient, config.dataDir, { hostname, db, now })
            .then((c) => {
              if (stopped) return;
              currentCert = c;
              log.info('certificate obtained; restarting into HTTPS');
              (o.onCertObtained ?? ((): never => process.exit(0)))();
            })
            .catch((err: unknown) => {
              log.warn({ err }, 'certificate retry failed');
              retry();
            });
        }, delay);
        retryTimer.unref();
      };
      retry();
    }
  }
  log.info({ mode, httpPort, httpsPort }, 'Hub server listening');

  return {
    mode,
    httpPort,
    httpsPort,
    server,
    async stop(): Promise<void> {
      stopped = true;
      if (retryTimer) clearTimeout(retryTimer);
      renewal?.stop();
      lanIp?.stop();
      gapMonitor.stop();
      await Promise.all([syncUp?.stop(), syncDown?.stop(), queue.stop()]);
      for (const c of closers) await c();
      await server.close();
      db.close();
    },
  };
};
