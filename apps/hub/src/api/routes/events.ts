import type { FastifyInstance, preHandlerHookHandler } from 'fastify';
import type { Db } from '../../db/open.js';
import { ingestEvents } from '../../journal/ingest.js';
import { recordTillHead, recordTillSkew } from '../../journal/seen.js';
import { MAX_EVENTS_PER_BATCH, TillHeadSchema } from '../../../contract/index.js';
import '../till-request.js';

export interface EventsRouteDeps {
  db: Db;
  now: () => Date;
  requireTill: preHandlerHookHandler;
  onEventsStored?: ((n: number) => void) | undefined;
}

export const registerEventsRoute = (app: FastifyInstance, deps: EventsRouteDeps): void => {
  app.post('/v1/events', { preHandler: deps.requireTill }, async (req, reply) => {
    if (!req.till) return reply.code(401).send({ error: 'unauthorized' });
    const events = (req.body as { events?: unknown } | null | undefined)?.events;
    if (!Array.isArray(events) || events.length < 1 || events.length > MAX_EVENTS_PER_BATCH) {
      return reply.code(400).send({ error: 'invalid_request' });
    }
    const out = ingestEvents(deps.db, req.till, events, deps.now, {
      ...(deps.onEventsStored ? { onStored: deps.onEventsStored } : {}),
    });
    if (!out.ok) {
      switch (out.error) {
        case 'wrong_till':
          return reply.code(403).send({ error: 'wrong_till' });
        case 'invalid_event':
          return reply
            .code(422)
            .send({ error: 'invalid_event', eventId: out.eventId, issues: out.issues ?? [] });
        case 'till_retired':
          return reply.code(409).send({
            error: 'till_retired',
            eventId: out.eventId,
            ...(out.head ? { head: out.head } : {}),
          });
        default:
          return reply.code(409).send({ error: out.error, eventId: out.eventId });
      }
    }
    // Skew from the newest event (highest seq) in the batch.
    let newest: { seq: number; occurredAt: string } | undefined;
    for (const e of events as Array<{ seq?: unknown; occurredAt?: unknown }>) {
      if (typeof e.seq === 'number' && typeof e.occurredAt === 'string') {
        if (!newest || e.seq > newest.seq) newest = { seq: e.seq, occurredAt: e.occurredAt };
      }
    }
    if (newest) recordTillSkew(deps.db, req.till.tillId, deps.now(), newest.occurredAt);
    // The till's reported head is stored only after a successful ingest; a malformed head is ignored.
    const head = TillHeadSchema.safeParse((req.body as { head?: unknown }).head);
    if (head.success) recordTillHead(deps.db, req.till.tillId, head.data, deps.now());
    return { results: out.results, cursor: out.cursor };
  });
};
