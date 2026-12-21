import type { FastifyInstance } from 'fastify';
import type { Db } from '../../db/open.js';
import { latestStoreMaster } from '../../master/store.js';
import { pairTill } from '../../pairing/tills.js';
import type { HubIdentity } from '../../pairing/tills.js';
import { PairRequestSchema } from '../../../contract/index.js';

export interface PairRouteDeps {
  db: Db;
  now: () => Date;
  hub: HubIdentity | undefined;
}

export const registerPairRoute = (app: FastifyInstance, deps: PairRouteDeps): void => {
  app.post('/v1/pair', async (req, reply) => {
    const body = PairRequestSchema.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'invalid_request' });
    if (!deps.hub || !latestStoreMaster(deps.db)) {
      return reply.code(503).send({ error: 'hub_not_ready' });
    }
    const result = pairTill(deps.db, body.data, deps.now, deps.hub, req.ip);
    if ('tillToken' in result) return result;
    const code =
      result.error === 'too_many_attempts'
        ? 429
        : result.error === 'journal_mismatch' || result.error === 'till_in_use'
          ? 409
          : 403;
    return reply.code(code).send(result);
  });
};
