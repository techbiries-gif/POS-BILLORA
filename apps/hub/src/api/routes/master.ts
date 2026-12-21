import { CoreError, tillSnapshot } from '@pos-base/core';
import type { FastifyInstance, preHandlerHookHandler } from 'fastify';
import type { Db } from '../../db/open.js';
import { latestStoreMaster } from '../../master/store.js';
import '../till-request.js';

export interface MasterRouteDeps {
  db: Db;
  requireTill: preHandlerHookHandler;
}

export const registerMasterRoute = (app: FastifyInstance, deps: MasterRouteDeps): void => {
  app.get<{ Querystring: { since?: string } }>(
    '/v1/master',
    { preHandler: deps.requireTill },
    async (req, reply) => {
      const latest = latestStoreMaster(deps.db);
      if (!latest) return reply.code(503).send({ error: 'master_not_ready' });
      const tillId = req.till?.tillId;
      if (!tillId) return reply.code(403).send({ error: 'wrong_till' });
      const since = req.query.since === undefined ? undefined : Number(req.query.since);
      if (since !== undefined && since === latest.version) return reply.code(304).send();
      try {
        return { version: latest.version, snapshot: tillSnapshot(latest, tillId) };
      } catch (e) {
        if (e instanceof CoreError && e.code === 'UNKNOWN_TILL') {
          return reply.code(403).send({ error: 'wrong_till' });
        }
        throw e;
      }
    },
  );
};
