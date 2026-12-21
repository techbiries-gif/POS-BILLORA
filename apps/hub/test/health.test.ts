import { describe, it, expect } from 'vitest';
import { createLogger } from '../src/log.js';
import { buildServer } from '../src/api/server.js';

describe('health endpoint', () => {
  it('GET /healthz returns 200 {ok:true}', async () => {
    const log = createLogger({ level: 'silent' });
    const server = buildServer({ log });

    const response = await server.inject({
      method: 'GET',
      url: '/healthz',
    });

    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body)).toEqual({ ok: true });
  });

  it('contract module resolves', async () => {
    const contract = await import('@pos-base/hub/contract');
    expect(contract).toBeDefined();
  });
});
