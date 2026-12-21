import * as net from 'node:net';
import { describe, expect, it } from 'vitest';
import { HelperHello } from '../contract/index.js';
import { startHelper } from '../test-support/start-helper.js';

/** Resolves when the port can be bound again, i.e. no process still holds it. */
const portIsFree = (port: number): Promise<boolean> =>
  new Promise((resolve) => {
    const s = net.createServer();
    s.once('error', () => resolve(false));
    s.listen(port, '127.0.0.1', () => s.close(() => resolve(true)));
  });

describe('startHelper', () => {
  it('spawns the real helper, serves hello, enforces the hub origin and stops cleanly', async () => {
    const h = await startHelper({ hubDomain: 'example.test' });
    try {
      expect(h.port).not.toBe(9123);
      const hello = await fetch(`${h.url}/v1/hello`);
      expect(HelperHello.safeParse(await hello.json()).success).toBe(true);
      const denied = await fetch(`${h.url}/v1/printer-status`, { method: 'POST', body: '{}' });
      expect(denied.status).toBe(403);
    } finally {
      await h.stop();
    }
    await expect(fetch(`${h.url}/v1/hello`)).rejects.toThrow();
  }, 30_000);

  it('leaves no process holding the port after stop() or kill()', async () => {
    for (const how of ['stop', 'kill'] as const) {
      const h = await startHelper({ hubDomain: 'example.test' });
      await h[how]();
      expect(await portIsFree(h.port), `port free after ${how}()`).toBe(true);
    }
  }, 60_000);
});
