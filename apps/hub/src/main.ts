import { pathToFileURL } from 'node:url';
import { createLogger } from './log.js';
import { loadConfig } from './config.js';
import { DbCorruptError } from './db/open.js';
import { startHub } from './app.js';

/** Exit code for an unrecoverable database; systemd is configured not to restart on it. */
const EXIT_DB_CORRUPT = 78;

const main = async (): Promise<void> => {
  const log = createLogger();
  const config = loadConfig(process.env, process.env.POS_HUB_CONFIG ?? '/etc/pos-hub/hub.json');

  let hub: Awaited<ReturnType<typeof startHub>>;
  try {
    hub = await startHub(config, { log });
  } catch (err) {
    if (err instanceof DbCorruptError) {
      log.fatal({ err }, 'database is corrupt; refusing to start');
      process.exit(EXIT_DB_CORRUPT);
    }
    throw err;
  }

  // systemd gives TimeoutStopSec=15; leave margin before it escalates to SIGKILL.
  let stopping = false;
  const shutdown = (signal: string): void => {
    if (stopping) return;
    stopping = true;
    log.info({ signal }, 'shutting down');
    const force = setTimeout(() => process.exit(1), 12_000);
    force.unref();
    hub.stop().then(
      () => process.exit(0),
      (err: unknown) => {
        log.error({ err }, 'error during shutdown');
        process.exit(1);
      },
    );
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
};

// Guard: only run main if this module is the entry point
const argv1 = process.argv[1];
if (argv1 !== undefined && import.meta.url === pathToFileURL(argv1).href) {
  main().catch((err) => {
    console.error('Fatal error:', err);
    process.exit(1);
  });
}
