import type { FastifyInstance, preHandlerHookHandler } from 'fastify';
import type { Db } from '../../db/open.js';
import { findInvoice } from '../../journal/query.js';
import { latestStoreMaster } from '../../master/store.js';
import '../till-request.js';

export interface InvoicesRouteDeps {
  db: Db;
  requireTill: preHandlerHookHandler;
}

export const registerInvoicesRoute = (app: FastifyInstance, deps: InvoicesRouteDeps): void => {
  app.get<{ Querystring: { tillId?: string; documentNo?: string } }>(
    '/v1/invoices',
    { preHandler: deps.requireTill },
    async (req, reply) => {
      const { tillId, documentNo } = req.query;
      if (!tillId || !documentNo) return reply.code(400).send({ error: 'invalid_request' });
      const master = latestStoreMaster(deps.db);
      if (!master?.tills.some((t) => t.id === tillId)) {
        return reply.code(404).send({ error: 'not_found' });
      }
      const found = findInvoice(deps.db, tillId, documentNo);
      if (!found) return reply.code(404).send({ error: 'not_found' });
      return found;
    },
  );
};
