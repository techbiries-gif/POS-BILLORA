import { loadConfig } from './config.js';
import { JobStore } from './jobs.js';
import { fileLogger } from './log.js';
import { createPrintHandlers } from './print.js';
import { createServer, listen } from './server.js';
import { HELPER_VERSION } from './version.js';

export async function start(): Promise<void> {
  const config = loadConfig(process.env);
  const log = fileLogger(config.dataDir, config.logLevel);
  if (config.hubDomainIsPlaceholder) {
    log.warn('no hub domain configured; using placeholder, no hub origin will match');
  }
  // darwin is development only; shipped helpers are Windows and Linux.
  const platform = process.platform === 'win32' ? 'windows' : 'linux';
  const jobs = JobStore.load(config.dataDir, log);
  const handlers = createPrintHandlers({ jobs, log });
  const server = createServer({ config, version: HELPER_VERSION, platform, log, handlers });
  const addr = await listen(server, config.port, '127.0.0.1');
  log.info('listening', { port: addr.port });
  console.log(`pos-print-helper ${HELPER_VERSION} listening on http://127.0.0.1:${addr.port}`);

  const shutdown = () => {
    log.info('shutting down');
    server.close(() => process.exit(0));
    server.closeAllConnections();
    setTimeout(() => process.exit(0), 2000).unref();
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
