import type { FastifyInstance } from 'fastify';
import { HUB_API_VERSION } from '../../../contract/index.js';
import type { TimeResponse } from '../../../contract/index.js';

export interface TimeRouteDeps {
  now: () => Date;
  hubId: () => string;
  clockSynced: () => Promise<boolean>;
  getMinHelperVersion: () => string;
}

export const registerTimeRoute = (app: FastifyInstance, deps: TimeRouteDeps): void => {
  app.get('/v1/time', async (): Promise<TimeResponse> => ({
    now: deps.now().toISOString(),
    clockSynced: await deps.clockSynced(),
    hubId: deps.hubId(),
    apiVersion: HUB_API_VERSION,
    minHelperVersion: deps.getMinHelperVersion(),
  }));
};
