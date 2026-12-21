import type { FastifyInstance, preHandlerHookHandler } from 'fastify';
import type { Db } from '../../db/open.js';
import { tillCursor } from '../../journal/cursor.js';
import { eventsForTill, hasEventsAfter } from '../../journal/query.js';
import { MAX_EVENTS_PAGE } from '../../../contract/index.js';
import '../till-request.js';

export interface TillRouteDeps {
  db: Db;
  requireTill: preHandlerHookHandler;
}

const intParam = (v: string | undefined, dflt: number): number | undefined => {
  if (v === undefined) return dflt;
  if (!/^\d+$/.test(v)) return undefined;
  return Number(v);
};

export const registerTillRoutes = (app: FastifyInstance, deps: TillRouteDeps): void => {
  app.get('/v1/tills/me/cursor', { preHandler: deps.requireTill }, async (req, reply) => {
    if (!req.till) return reply.code(401).send({ error: 'unauthorized' });
    return tillCursor(deps.db, req.till.tillId);
  });

  app.get<{ Querystring: { afterSeq?: string; limit?: string } }>(
    '/v1/tills/me/events',
    { preHandler: deps.requireTill },
    async (req, reply) => {
      if (!req.till) return reply.code(401).send({ error: 'unauthorized' });
      const afterSeq = intParam(req.query.afterSeq, 0);
      const limit = intParam(req.query.limit, MAX_EVENTS_PAGE);
      if (afterSeq === undefined || limit === undefined || limit < 1 || limit > MAX_EVENTS_PAGE) {
        return reply.code(400).send({ error: 'invalid_request' });
      }
      const events = eventsForTill(deps.db, req.till.tillId, afterSeq, limit);
      const last = events[events.length - 1];
      const nextAfterSeq =
        last && events.length === limit && hasEventsAfter(deps.db, req.till.tillId, last.seq)
          ? last.seq
          : null;
      return { events, nextAfterSeq };
    },
  );
};
