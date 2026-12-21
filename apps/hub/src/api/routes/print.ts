import type { FastifyInstance, preHandlerHookHandler } from 'fastify';
import { PrintRequestSchema, PrintResolveRequestSchema } from '../../../contract/index.js';
import {
  NotReprintableError,
  NotResolvableError,
  SourceNotSyncedError,
} from '../../print/queue.js';
import type { PrintQueue } from '../../print/queue.js';
import '../till-request.js';

export interface PrintRouteDeps {
  queue: PrintQueue;
  requireTill: preHandlerHookHandler;
  verifySupervisorPin: (userId: string, pin: string) => Promise<boolean>;
}

export const registerPrintRoutes = (app: FastifyInstance, deps: PrintRouteDeps): void => {
  const { queue } = deps;

  app.post('/v1/print', { preHandler: deps.requireTill }, async (req, reply) => {
    const parsed = PrintRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'invalid_request', message: parsed.error.message });
    }
    const tillId = req.till?.tillId;
    if (!tillId) return reply.code(403).send({ error: 'wrong_till' });
    const existing = queue.tillOf(parsed.data.jobId);
    if (existing !== undefined && existing !== tillId) {
      return reply.code(409).send({ error: 'job_id_conflict' });
    }
    return reply.code(202).send(queue.enqueue(parsed.data, tillId));
  });

  app.get<{ Params: { jobId: string } }>(
    '/v1/print/:jobId',
    { preHandler: deps.requireTill },
    async (req, reply) => {
      const { jobId } = req.params;
      if (queue.tillOf(jobId) !== req.till?.tillId)
        return reply.code(404).send({ error: 'not_found' });
      const status = queue.get(jobId);
      if (!status) return reply.code(404).send({ error: 'not_found' });
      return status;
    },
  );

  app.post<{ Params: { jobId: string } }>(
    '/v1/print/:jobId/resolve',
    { preHandler: deps.requireTill },
    async (req, reply) => {
      const parsed = PrintResolveRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'invalid_request', message: parsed.error.message });
      }
      const { jobId } = req.params;
      if (queue.tillOf(jobId) !== req.till?.tillId)
        return reply.code(404).send({ error: 'not_found' });
      const { action, supervisorId, supervisorPin } = parsed.data;
      if (!(await deps.verifySupervisorPin(supervisorId, supervisorPin))) {
        return reply.code(403).send({ error: 'supervisor_pin_invalid' });
      }
      try {
        queue.resolve(jobId, action, supervisorId);
      } catch (e) {
        if (e instanceof SourceNotSyncedError) {
          return reply.code(409).send({ error: 'source_not_synced' });
        }
        if (e instanceof NotReprintableError) {
          return reply.code(409).send({ error: 'not_reprintable' });
        }
        if (e instanceof NotResolvableError) {
          return reply.code(409).send({ error: 'not_resolvable' });
        }
        throw e;
      }
      return queue.get(jobId);
    },
  );
};
