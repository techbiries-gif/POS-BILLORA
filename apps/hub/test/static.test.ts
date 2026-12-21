import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import fastify, { type FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { registerTillStatic } from '../src/static/serve-till.js';

let tmp: string;
let app: FastifyInstance;

beforeEach(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-static-'));
  const dist = path.join(tmp, 'dist');
  const dl = path.join(tmp, 'downloads');
  fs.mkdirSync(path.join(dist, 'assets'), { recursive: true });
  fs.mkdirSync(dl);
  fs.writeFileSync(path.join(dist, 'index.html'), '<html>till</html>');
  fs.writeFileSync(path.join(dist, 'sw.js'), 'self');
  fs.writeFileSync(path.join(dist, 'manifest.webmanifest'), '{}');
  fs.writeFileSync(path.join(dist, 'favicon.ico'), 'ico');
  fs.writeFileSync(path.join(dist, 'assets', 'app-abc123.js'), 'console.log(1)');
  fs.writeFileSync(path.join(dl, 'helper.apk'), 'apk');
  fs.writeFileSync(path.join(tmp, 'secret.txt'), 'secret');
  app = fastify({ logger: false });
  app.get('/healthz', async () => ({ ok: true }));
  registerTillStatic(app, dist, dl);
  await app.ready();
});
afterEach(async () => {
  await app.close();
});

describe('registerTillStatic', () => {
  it('index.html, sw.js, manifest are no-cache', async () => {
    for (const [url, type] of [
      ['/index.html', 'text/html'],
      ['/sw.js', 'text/javascript'],
      ['/manifest.webmanifest', 'application/manifest+json'],
    ] as const) {
      const r = await app.inject({ url });
      expect(r.statusCode).toBe(200);
      expect(r.headers['cache-control']).toBe('no-cache');
      expect(r.headers['content-type']).toContain(type);
    }
  });

  it('hashed assets are immutable for a year', async () => {
    const r = await app.inject({ url: '/assets/app-abc123.js' });
    expect(r.statusCode).toBe(200);
    expect(r.body).toBe('console.log(1)');
    expect(r.headers['cache-control']).toBe('public, max-age=31536000, immutable');
  });

  it('downloads are no-cache with the right type', async () => {
    const r = await app.inject({ url: '/downloads/helper.apk' });
    expect(r.statusCode).toBe(200);
    expect(r.headers['cache-control']).toBe('no-cache');
    expect(r.headers['content-type']).toBe('application/vnd.android.package-archive');
    const miss = await app.inject({ url: '/downloads/nope.apk' });
    expect(miss.statusCode).toBe(404);
    expect(miss.json()).toEqual({ error: 'not_found' });
  });

  it('SPA fallback serves index.html for unknown client routes and /', async () => {
    for (const url of ['/', '/sell/cart', '/login?x=1']) {
      const r = await app.inject({ url });
      expect(r.statusCode).toBe(200);
      expect(r.body).toBe('<html>till</html>');
      expect(r.headers['cache-control']).toBe('no-cache');
    }
    const head = await app.inject({ method: 'HEAD', url: '/sell' });
    expect(head.statusCode).toBe(200);
  });

  it('/v1/unknown and other hub paths are JSON 404, not index.html', async () => {
    for (const url of ['/v1/unknown', '/v1', '/hub/x', '/readyz', '/assets/missing.js']) {
      const r = await app.inject({ url });
      expect(r.statusCode).toBe(404);
      expect(r.json()).toEqual({ error: 'not_found' });
    }
    const post = await app.inject({ method: 'POST', url: '/sell' });
    expect(post.statusCode).toBe(404);
    expect(post.json()).toEqual({ error: 'not_found' });
  });

  it('registered hub routes still win', async () => {
    const r = await app.inject({ url: '/healthz' });
    expect(r.json()).toEqual({ ok: true });
  });

  it('rejects path traversal', async () => {
    for (const url of [
      '/../secret.txt',
      '/%2e%2e/secret.txt',
      '/assets/%2e%2e/%2e%2e/secret.txt',
      '/downloads/../secret.txt',
      '/downloads/%2e%2e%2fsecret.txt',
      '/downloads/%5c..%5csecret.txt',
      '/a%00b',
    ]) {
      const r = await app.inject({ url });
      expect(r.body).not.toContain('secret');
    }
  });
});
