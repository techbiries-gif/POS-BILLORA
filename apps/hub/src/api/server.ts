import fastify, {
  type FastifyBaseLogger,
  type FastifyInstance,
  type FastifyReply,
  type FastifyRequest,
  type preHandlerHookHandler,
} from 'fastify';
import type { Logger } from '../log.js';
import type { Db } from '../db/open.js';
import { touchTillSeen } from '../journal/seen.js';
import type { HubIdentity } from '../pairing/tills.js';
import { makeRequireTill } from './auth.js';
import { registerEventsRoute } from './routes/events.js';
import { registerInvoicesRoute } from './routes/invoices.js';
import { registerMasterRoute } from './routes/master.js';
import { registerPairRoute } from './routes/pair.js';
import { registerTillRoutes } from './routes/tills.js';
import { registerTimeRoute } from './routes/time.js';
import { registerPrintRoutes } from './routes/print.js';
import { registerReportRoutes } from './routes/reports.js';
import { registerStatusRoutes } from './routes/status.js';
import { registerHelperRoute } from './routes/helper.js';
import { latestStoreMaster } from '../master/store.js';
import { verifySupervisorPin } from '../pairing/tills.js';
import type { PrintQueue } from '../print/queue.js';
import type { HelperDownload } from '../status/page.js';
import { registerTillStatic } from '../static/serve-till.js';
import type { SyncUp } from '../sync/up.js';
import type { ReleaseManifest } from '../release/manifest.js';

export interface ServerDeps {
  log: Logger;
  db?: Db;
  now?: () => Date;
  hub?: HubIdentity;
  clockSynced?: () => Promise<boolean>;
  getMinHelperVersion?: () => string;
  onEventsStored?: (n: number) => void;
  queue?: PrintQueue;
  syncUp?: Pick<SyncUp, 'state'>;
  version?: string;
  cert?: () => { notAfter: Date } | null;
  tillDistDir?: string;
  downloadsDir?: string;
  helperDownloads?: () => HelperDownload[];
  releaseManifest?: () => ReleaseManifest | null;
  /** Serve over HTTPS with this key/cert (hot-swap later via `app.server.setSecureContext`). */
  https?: { key: string; cert: string };
}

export const buildServer = (deps: ServerDeps): FastifyInstance => {
  const app = fastify({
    loggerInstance: deps.log as FastifyBaseLogger,
    ...(deps.https ? { https: deps.https } : {}),
  } as { loggerInstance: FastifyBaseLogger });
  const now = deps.now ?? ((): Date => new Date());

  app.get('/healthz', async () => ({ ok: true }));

  registerTimeRoute(app, {
    now,
    hubId: () => deps.hub?.hubId ?? '',
    clockSynced: deps.clockSynced ?? (async () => false),
    getMinHelperVersion: deps.getMinHelperVersion ?? (() => '0.0.0'),
  });

  registerHelperRoute(app, {
    getManifest: deps.releaseManifest ?? (() => null),
  });

  const { db } = deps;
  if (db) {
    const base = makeRequireTill(db);
    // Every authenticated till request counts as "seen".
    const auth = base as unknown as (req: FastifyRequest, reply: FastifyReply) => Promise<unknown>;
    const requireTill: preHandlerHookHandler = async (req, reply) => {
      const r = await auth(req, reply);
      if (req.till) touchTillSeen(db, req.till.tillId, now());
      return r;
    };
    registerPairRoute(app, { db, now, hub: deps.hub });
    registerEventsRoute(app, { db, now, requireTill, onEventsStored: deps.onEventsStored });
    registerTillRoutes(app, { db, requireTill });
    registerMasterRoute(app, { db, requireTill });
    registerInvoicesRoute(app, { db, requireTill });

    const pin = (userId: string, p: string): Promise<boolean> =>
      verifySupervisorPin(db, userId, p, now);
    const { queue } = deps;
    if (queue) {
      registerPrintRoutes(app, { queue, requireTill, verifySupervisorPin: pin });
    }
    registerReportRoutes(app, { db, now, ...(queue ? { queue } : {}), verifySupervisorPin: pin });
    registerStatusRoutes(app, {
      db,
      now,
      ...(deps.hub ? { hub: deps.hub } : {}),
      version: deps.version ?? '0.0.0',
      clockSynced: deps.clockSynced ?? (async () => false),
      ...(deps.cert ? { cert: deps.cert } : {}),
      ...(deps.syncUp ? { syncUp: deps.syncUp } : {}),
      ...(queue
        ? {
            printerStates: () =>
              queue.printerStates((latestStoreMaster(db)?.printers ?? []).map((p) => p.id)),
          }
        : {}),
      ...(deps.helperDownloads ? { helperDownloads: deps.helperDownloads } : {}),
    });
  }

  // Last: installs the not-found handler (till PWA + SPA fallback; /v1 etc. stay JSON 404).
  if (deps.tillDistDir !== undefined && deps.downloadsDir !== undefined) {
    registerTillStatic(app, deps.tillDistDir, deps.downloadsDir);
  }

  return app as unknown as FastifyInstance;
};
