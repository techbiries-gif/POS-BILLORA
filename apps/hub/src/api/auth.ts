import type { preHandlerHookHandler } from 'fastify';
import type { Db } from '../db/open.js';
import { getTill, isTillRetired, latestStoreMaster } from '../master/store.js';
import { sha256Hex } from '../pairing/tills.js';
import './till-request.js';

const BEARER = /^Bearer ([A-Za-z0-9_-]{20,128})$/;

/** Fastify preHandler: authenticates a till by bearer token and sets `req.till`. */
export const makeRequireTill =
  (db: Db): preHandlerHookHandler =>
  async (req, reply) => {
    const m = BEARER.exec(req.headers.authorization ?? '');
    if (!m?.[1]) return reply.code(401).send({ error: 'unauthorized' });
    const row = db
      .prepare('SELECT till_id, revoked_at FROM till_tokens WHERE token_hash = ?')
      .get(sha256Hex(m[1])) as { till_id: string; revoked_at: string | null } | undefined;
    if (!row) return reply.code(401).send({ error: 'unauthorized' });
    if (row.revoked_at !== null) return reply.code(401).send({ error: 'till_revoked' });
    const master = latestStoreMaster(db);
    // `retiring` still behaves like active here (token, events and re-pairing are accepted).
    const till = getTill(db, row.till_id);
    if (!master || !till || isTillRetired(till))
      return reply.code(401).send({ error: 'till_revoked' });
    req.till = { tillId: till.id, storeId: master.store.id, businessId: master.business.id };
  };
