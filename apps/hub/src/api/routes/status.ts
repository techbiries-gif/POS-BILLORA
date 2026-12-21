import type { FastifyInstance } from 'fastify';
import type { Db } from '../../db/open.js';
import { MIGRATIONS_DIR } from '../../db/open.js';
import { currentMigrations } from '../../db/migrate.js';
import { renderStatusPage } from '../../status/page.js';
import type { HelperDownload } from '../../status/page.js';
import { buildStatus } from '../../status/status.js';
import type { StatusDeps } from '../../status/status.js';

export interface StatusRouteDeps extends StatusDeps {
  helperDownloads?: () => HelperDownload[];
}

/** /readyz, /v1/status and /hub. LAN-only, no auth: nothing here is secret. */
export const registerStatusRoutes = (app: FastifyInstance, deps: StatusRouteDeps): void => {
  app.get('/readyz', async (_req, reply) => {
    try {
      const { pending } = currentMigrations(deps.db as Db, MIGRATIONS_DIR);
      if (pending.length === 0) return { ready: true };
      return reply.code(503).send({ ready: false, pending });
    } catch (err) {
      return reply.code(503).send({ ready: false, pending: [], error: String(err) });
    }
  });

  app.get('/v1/status', async () => buildStatus(deps));

  app.get('/hub', async (_req, reply) => {
    const html = renderStatusPage(await buildStatus(deps), {
      now: deps.now(),
      ...(deps.helperDownloads ? { helperDownloads: deps.helperDownloads } : {}),
    });
    return reply
      .code(200)
      .header('content-type', 'text/html; charset=utf-8')
      .header('cache-control', 'no-store')
      .send(html);
  });
};
