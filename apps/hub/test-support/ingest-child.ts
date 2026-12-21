/**
 * Child process for the power-cut durability test (Task 17). Runs the real hub server (real
 * openDb/migrate/buildServer/PrintQueue) on a data dir and prints `READY <port>` once listening.
 * The parent SIGKILLs it at arbitrary moments.
 *
 * Env: CHILD_DATA_DIR, CHILD_PAIR_CODE, CHILD_PRINTER_HOST, CHILD_PRINTER_PORT,
 *      CHILD_WRITE_TIMEOUT_MS (print send write budget), CHILD_SKIP_STATUS=1 (skip the printer
 *      status pre-flight; a blackhole printer never answers it).
 */
import { createLogger } from '../src/log.js';
import { pairingCodeHash } from '@pos-base/core';
import { sampleStoreMaster } from '@pos-base/core/testing';
import { queryStatus, sendRaw } from '@pos-base/escpos-transport';
import { buildServer } from '../src/api/server.js';
import { makeRequireTill } from '../src/api/auth.js';
import { registerPrintRoutes } from '../src/api/routes/print.js';
import { MIGRATIONS_DIR, openDb } from '../src/db/open.js';
import { migrate } from '../src/db/migrate.js';
import { printerForTill, saveStoreMaster } from '../src/master/store.js';
import { verifySupervisorPin } from '../src/pairing/tills.js';
import { PrintQueue } from '../src/print/queue.js';

const need = (k: string): string => {
  const v = process.env[k];
  if (v === undefined || v === '') throw new Error(`missing env ${k}`);
  return v;
};

const main = async (): Promise<void> => {
  const db = openDb(`${need('CHILD_DATA_DIR')}/hub.sqlite`);
  migrate(db, MIGRATIONS_DIR);

  const m = sampleStoreMaster();
  m.version = 1;
  m.tillPairing = [
    {
      tillId: 'till-1',
      codeHash: pairingCodeHash(need('CHILD_PAIR_CODE')),
      expiresAt: '2099-01-01T00:00:00.000+08:00',
    },
  ];
  const saved = saveStoreMaster(db, m, new Date());
  if (!saved.ok) throw new Error(`master rejected: ${saved.errors.join('; ')}`);

  const log = createLogger({ level: 'silent' });
  const printerHost = need('CHILD_PRINTER_HOST');
  const printerPort = Number(need('CHILD_PRINTER_PORT'));
  const writeTimeoutMs = Number(process.env.CHILD_WRITE_TIMEOUT_MS ?? '10000');
  const skipStatus = process.env.CHILD_SKIP_STATUS === '1';
  const queue = new PrintQueue(db, {
    send: (t, b) => sendRaw(t, b, { writeTimeoutMs }),
    status: ((t, o) =>
      skipStatus ? Promise.resolve({ ok: true }) : queryStatus(t, o)) as typeof queryStatus,
    printerFor: (tillId) => {
      const p = printerForTill(db, tillId);
      return p ? { ...p, host: printerHost, port: printerPort } : undefined;
    },
    reprintDoc: () => {
      throw new Error('not used');
    },
    now: () => new Date(),
    log,
  });
  queue.recoverAfterRestart();
  queue.start();

  const app = buildServer({ log, db, hub: { hubId: 'hub-1', hostname: 'hub.example.test' } });
  registerPrintRoutes(app, {
    queue,
    requireTill: makeRequireTill(db),
    verifySupervisorPin: (u, p) => verifySupervisorPin(db, u, p),
  });
  await app.listen({ port: 0, host: '127.0.0.1' });
  const addr = app.server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  process.stdout.write(`READY ${port}\n`);
};

main().catch((e: unknown) => {
  console.error('child fatal:', e);
  process.exit(1);
});
