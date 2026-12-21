import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { printDocFor, tillSnapshot } from '@pos-base/core';
import type { PrintDoc } from '@pos-base/core';
import type { Db } from '../../db/open.js';
import { latestStoreMaster } from '../../master/store.js';
import type { PrintQueue } from '../../print/queue.js';
import { renderEj } from '../../reports/ej.js';
import { allTillEvents, tillEventsInRange, voidEventsInRange } from '../../reports/journal.js';
import {
  ReadingConflictError,
  ReadingNotFoundError,
  recomputeReading,
  storedReadingEvent,
} from '../../reports/reading.js';
import { voidEntries } from '../../reports/voids.js';

export interface ReportRouteDeps {
  db: Db;
  now: () => Date;
  queue?: PrintQueue;
  verifySupervisorPin: (userId: string, pin: string) => Promise<boolean>;
}

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const ReadingQuery = z.object({
  tillId: z.string().min(1),
  businessDate: date,
  kind: z.enum(['x', 'z']),
});
const EjQuery = z.object({ tillId: z.string().min(1), from: date, to: date });
const RangeQuery = z.object({ from: date, to: date });
const PrintBody = ReadingQuery.extend({ jobId: z.string().uuid() });

/**
 * BIR report routes. Back-office/ops routes: no till bearer token; every call needs a supervisor
 * (`X-Supervisor: <userId>:<pin>`). They are LAN-only (the hub is never exposed beyond the store
 * network), so the PIN is the only gate. All arithmetic comes from @pos-base/core.
 */
export const registerReportRoutes = (app: FastifyInstance, deps: ReportRouteDeps): void => {
  const supervisor = async (req: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const header = req.headers['x-supervisor'];
    const raw = typeof header === 'string' ? header : '';
    const at = raw.indexOf(':');
    if (at <= 0 || at === raw.length - 1) {
      return reply.code(401).send({ error: 'supervisor_required' });
    }
    if (!(await deps.verifySupervisorPin(raw.slice(0, at), raw.slice(at + 1)))) {
      return reply.code(403).send({ error: 'supervisor_pin_invalid' });
    }
  };
  const bad = (reply: FastifyReply, err: z.ZodError) =>
    reply.code(400).send({ error: 'invalid_request', message: err.message });

  app.get('/v1/reports/reading', { preHandler: supervisor }, async (req, reply) => {
    const q = ReadingQuery.safeParse(req.query);
    if (!q.success) return bad(reply, q.error);
    const events = allTillEvents(deps.db, q.data.tillId);
    try {
      return recomputeReading(events, {
        kind: q.data.kind,
        businessDate: q.data.businessDate,
        now: deps.now(),
      });
    } catch (e) {
      if (e instanceof ReadingNotFoundError) return reply.code(404).send({ error: 'not_found' });
      if (e instanceof ReadingConflictError) return reply.code(409).send({ error: 'in_training' });
      throw e;
    }
  });

  app.get('/v1/reports/ej', { preHandler: supervisor }, async (req, reply) => {
    const q = EjQuery.safeParse(req.query);
    if (!q.success) return bad(reply, q.error);
    const events = tillEventsInRange(deps.db, q.data.tillId, q.data.from, q.data.to);
    return reply.type('text/plain; charset=utf-8').send(renderEj(events));
  });

  app.get('/v1/reports/voids', { preHandler: supervisor }, async (req, reply) => {
    const q = RangeQuery.safeParse(req.query);
    if (!q.success) return bad(reply, q.error);
    return { entries: voidEntries(voidEventsInRange(deps.db, q.data.from, q.data.to)) };
  });

  app.post('/v1/reports/reading/print', { preHandler: supervisor }, async (req, reply) => {
    const body = PrintBody.safeParse(req.body);
    if (!body.success) return bad(reply, body.error);
    if (!deps.queue) return reply.code(503).send({ error: 'printing_unavailable' });
    const { tillId, businessDate, kind, jobId } = body.data;
    const event = storedReadingEvent(allTillEvents(deps.db, tillId), kind, businessDate);
    if (!event) return reply.code(404).send({ error: 'not_found' });
    const store = latestStoreMaster(deps.db);
    if (!store) return reply.code(503).send({ error: 'master_unavailable' });
    let doc: PrintDoc;
    try {
      doc = printDocFor(
        event,
        { master: tillSnapshot(store, tillId), invoiceById: () => undefined },
        { reprint: true },
      );
    } catch {
      return reply.code(404).send({ error: 'not_found' });
    }
    const status = deps.queue.enqueue(
      { jobId, sourceEventId: event.eventId, doc, kickDrawer: false },
      tillId,
    );
    return reply.code(202).send(status);
  });
};
