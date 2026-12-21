/**
 * Child entry for the whole-system e2e: the REAL hub (`startHub`) in plain-HTTP mode against a
 * `RemoteCloud`. Run with tsx. Env: SYS_HUB_DATA_DIR, SYS_HUB_PORT, SYS_HUB_TILL_DIST,
 * SYS_HUB_CLOUD_URL (all required). Prints `READY <port>` once listening; SIGTERM stops cleanly.
 */
import { startHub } from '../src/app.js';
import type { HubConfig } from '../src/config.js';
import { createLogger } from '../src/log.js';
import type { AcmeClient } from '../src/tls/cert.js';
import { RemoteCloud } from './fake-cloud-server.js';

const need = (k: string): string => {
  const v = process.env[k];
  if (v === undefined || v === '') throw new Error(`missing env ${k}`);
  return v;
};

/** Never issues: the hub stays in plain-HTTP mode. */
const neverAcme: AcmeClient = {
  issue: () => Promise.reject(new Error('ACME disabled in the system harness')),
};

const main = async (): Promise<void> => {
  const dataDir = need('SYS_HUB_DATA_DIR');
  const port = Number(need('SYS_HUB_PORT'));
  const config: HubConfig = {
    dataDir,
    httpsPort: 8443,
    httpPort: port,
    tillDistDir: need('SYS_HUB_TILL_DIST'),
    downloadsDir: `${dataDir}/downloads`,
    hub: {
      hubId: 'hub-sys',
      storeId: 'store-1',
      businessId: 'biz-1',
      hostname: 'hub.system.test',
    },
    updateWindow: { start: '02:00', end: '05:00' },
    releaseChannel: 'stable',
  };
  const hub = await startHub(config, {
    log: createLogger({ level: process.env.SYS_HUB_LOG_LEVEL ?? 'info' }),
    cloud: new RemoteCloud(need('SYS_HUB_CLOUD_URL')),
    acme: neverAcme,
    clockSynced: async () => true,
    certRetryBaseMs: 2_147_000_000,
    certRetryMaxMs: 2_147_000_000,
    onCertObtained: () => undefined,
  });
  let stopping = false;
  const shutdown = (): void => {
    if (stopping) return;
    stopping = true;
    hub.stop().then(
      () => process.exit(0),
      () => process.exit(1),
    );
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
  process.stdout.write(`READY ${hub.httpPort ?? port}\n`);
};

main().catch((e: unknown) => {
  console.error('hub-process fatal:', e);
  process.exit(1);
});
