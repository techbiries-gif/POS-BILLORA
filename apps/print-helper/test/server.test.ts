import type * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { createServer, listen, type ServerDeps } from '../src/server.js';
import { fileLogger, memoryLogger } from '../src/log.js';
import { HELPER_VERSION } from '../src/version.js';
import pkg from '../package.json' with { type: 'json' };

const HUB = 'example.test';
const HUB_ORIGIN = `https://h-abc123.hub.${HUB}`;
const BYTES = Buffer.from('SECRET-RECEIPT-TEXT'.repeat(10)).toString('base64');
const printBody = {
  jobId: 'job-1',
  printer: { host: '192.168.1.50', port: 9100 },
  bytesBase64: BYTES,
};

const servers: http.Server[] = [];
afterEach(async () => {
  for (const s of servers.splice(0)) {
    s.closeAllConnections();
    await new Promise((r) => s.close(r));
  }
});

async function start(over: Partial<ServerDeps> = {}) {
  const log = memoryLogger();
  const config = loadConfig({ POS_HELPER_HUB_DOMAIN: HUB }, 'linux', '/home/x');
  const server = createServer({ config, version: HELPER_VERSION, platform: 'linux', log, ...over });
  servers.push(server);
  const addr = await listen(server, 0, '127.0.0.1');
  return { server, log, addr, base: `http://127.0.0.1:${addr.port}` };
}

const okPrint = async (r: { jobId: string }) => ({
  jobId: r.jobId,
  status: 'printed' as const,
  duplicate: false,
});

describe('loadConfig', () => {
  it('defaults and env overrides', () => {
    const c = loadConfig({}, 'linux', '/home/u');
    expect(c.port).toBe(9123);
    expect(c.hubDomain).toBe('example.invalid');
    expect(c.logLevel).toBe('info');
    expect(c.dataDir).toBe('/home/u/.local/state/pos-print-helper');
    const e = loadConfig(
      {
        POS_HELPER_HUB_DOMAIN: 'hub.test',
        POS_HELPER_PORT: '0',
        POS_HELPER_DATA_DIR: '/d',
        POS_HELPER_LOG_LEVEL: 'debug',
      },
      'linux',
      '/home/u',
    );
    expect(e).toMatchObject({ hubDomain: 'hub.test', port: 0, dataDir: '/d', logLevel: 'debug' });
  });
  it('platform data dirs', () => {
    expect(
      loadConfig({ LOCALAPPDATA: 'C:\\Users\\a\\AppData\\Local' }, 'win32', 'C:\\Users\\a').dataDir,
    ).toBe('C:\\Users\\a\\AppData\\Local\\pos-print-helper');
    expect(loadConfig({}, 'win32', 'C:\\Users\\a').dataDir).toBe(
      'C:\\Users\\a\\AppData\\Local\\pos-print-helper',
    );
    expect(loadConfig({ XDG_STATE_HOME: '/xdg' }, 'linux', '/h').dataDir).toBe(
      '/xdg/pos-print-helper',
    );
    expect(loadConfig({}, 'darwin', '/Users/m').dataDir).toBe(
      '/Users/m/Library/Application Support/pos-print-helper',
    );
  });
  it('invalid log level falls back to info', () => {
    expect(loadConfig({ POS_HELPER_LOG_LEVEL: 'loud' }, 'linux', '/h').logLevel).toBe('info');
  });
});

describe('server', () => {
  it('GET /v1/hello without Origin', async () => {
    const { base } = await start();
    const res = await fetch(`${base}/v1/hello`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('application/json');
    expect(await res.json()).toEqual({
      name: 'pos-print-helper',
      version: pkg.version,
      apiVersion: 1,
      platform: 'linux',
    });
  });

  it('binds to 127.0.0.1 only', async () => {
    const { server } = await start();
    const a = server.address() as AddressInfo;
    expect(a.address).toBe('127.0.0.1');
  });

  it('hub origin gets CORS headers on success and errors', async () => {
    const { base } = await start();
    const ok = await fetch(`${base}/v1/hello`, { headers: { Origin: HUB_ORIGIN } });
    expect(ok.status).toBe(200);
    expect(ok.headers.get('access-control-allow-origin')).toBe(HUB_ORIGIN);
    expect(ok.headers.get('vary')).toBe('Origin');
    const nf = await fetch(`${base}/v1/nope`, { headers: { Origin: HUB_ORIGIN } });
    expect(nf.status).toBe(404);
    expect(await nf.json()).toEqual({ error: 'not_found' });
    expect(nf.headers.get('access-control-allow-origin')).toBe(HUB_ORIGIN);
  });

  it('preflight from a hub origin', async () => {
    const { base } = await start();
    const res = await fetch(`${base}/v1/print`, {
      method: 'OPTIONS',
      headers: { Origin: HUB_ORIGIN, 'Access-Control-Request-Method': 'POST' },
    });
    expect(res.status).toBe(204);
    expect(res.headers.get('access-control-allow-origin')).toBe(HUB_ORIGIN);
    expect(res.headers.get('vary')).toBe('Origin');
    expect(res.headers.get('access-control-allow-methods')).toBe('GET, POST');
    expect(res.headers.get('access-control-allow-headers')).toBe('content-type');
    expect(res.headers.get('access-control-allow-private-network')).toBe('true');
    expect(res.headers.get('access-control-max-age')).toBe('600');
  });

  it('preflight from evil origin or no origin is 403 without CORS headers', async () => {
    const { base } = await start();
    for (const headers of [{ Origin: 'https://evil.com' }, {}] as Record<string, string>[]) {
      const res = await fetch(`${base}/v1/print`, { method: 'OPTIONS', headers });
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({ error: 'origin_not_allowed' });
      expect(res.headers.get('access-control-allow-origin')).toBeNull();
      expect(res.headers.get('access-control-allow-private-network')).toBeNull();
    }
  });

  it('evil origin gets 403 even on hello, no CORS headers', async () => {
    const { base } = await start();
    const res = await fetch(`${base}/v1/hello`, { headers: { Origin: 'https://evil.com' } });
    expect(res.status).toBe(403);
    expect(res.headers.get('access-control-allow-origin')).toBeNull();
    expect(res.headers.get('vary')).toBeNull();
  });

  it('POST without Origin is 403', async () => {
    const { base } = await start({ handlers: { print: okPrint } });
    for (const p of ['/v1/print', '/v1/printer-status']) {
      const res = await fetch(`${base}${p}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(printBody),
      });
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({ error: 'origin_not_allowed' });
    }
  });

  it('missing handlers -> 404, wrong method -> 404', async () => {
    const { base } = await start();
    const h = { Origin: HUB_ORIGIN, 'content-type': 'application/json' };
    const r1 = await fetch(`${base}/v1/print`, {
      method: 'POST',
      headers: h,
      body: JSON.stringify(printBody),
    });
    expect(r1.status).toBe(404);
    const r2 = await fetch(`${base}/v1/hello`, { method: 'POST', headers: h, body: '{}' });
    expect(r2.status).toBe(404);
    const r3 = await fetch(`${base}/v1/print`, { headers: h });
    expect(r3.status).toBe(404);
  });

  it('validates and routes to handlers', async () => {
    const seen: unknown[] = [];
    const { base } = await start({
      handlers: {
        print: async (req) => {
          seen.push(req);
          return okPrint(req);
        },
        printerStatus: async () => ({ ok: true }),
      },
    });
    const h = { Origin: HUB_ORIGIN, 'content-type': 'application/json' };
    const post = (p: string, body: string) =>
      fetch(`${base}${p}`, { method: 'POST', headers: h, body });
    const ok = await post('/v1/print', JSON.stringify(printBody));
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ jobId: 'job-1', status: 'printed', duplicate: false });
    expect(seen).toHaveLength(1);
    const st = await post('/v1/printer-status', JSON.stringify({ printer: printBody.printer }));
    expect(await st.json()).toEqual({ ok: true });
    const bad = await post('/v1/print', '{not json');
    expect(bad.status).toBe(400);
    expect(await bad.json()).toEqual({ error: 'invalid_request' });
    const schema = await post('/v1/print', JSON.stringify({ jobId: '' }));
    expect(schema.status).toBe(400);
    const pub = await post(
      '/v1/print',
      JSON.stringify({ ...printBody, printer: { host: '8.8.8.8', port: 9100 } }),
    );
    expect(pub.status).toBe(400);
    expect(await pub.json()).toEqual({ error: 'printer_not_private' });
    const pub2 = await post(
      '/v1/printer-status',
      JSON.stringify({ printer: { host: '8.8.8.8', port: 1 } }),
    );
    expect(await pub2.json()).toEqual({ error: 'printer_not_private' });
    expect(seen).toHaveLength(1);
  });

  it('500 KiB body -> 413 the client receives', async () => {
    const { base } = await start({ handlers: { print: okPrint } });
    const res = await fetch(`${base}/v1/print`, {
      method: 'POST',
      headers: { Origin: HUB_ORIGIN, 'content-type': 'application/json' },
      body: 'a'.repeat(500 * 1024),
    });
    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({ error: 'payload_too_large' });
    expect(res.headers.get('access-control-allow-origin')).toBe(HUB_ORIGIN);
  });

  it('chunked body over the limit -> 413', async () => {
    const { base } = await start({ handlers: { print: okPrint } });
    const big = Buffer.alloc(500 * 1024, 97);
    const stream = new ReadableStream({
      start(c) {
        c.enqueue(big.subarray(0, 250 * 1024));
        c.enqueue(big.subarray(250 * 1024));
        c.close();
      },
    });
    const res = await fetch(`${base}/v1/print`, {
      method: 'POST',
      headers: { Origin: HUB_ORIGIN, 'content-type': 'application/json' },
      body: stream,
      duplex: 'half',
    } as RequestInit);
    expect(res.status).toBe(413);
  });

  it('logs never contain the base64 payload', async () => {
    const { base, log } = await start({ handlers: { print: okPrint } });
    await fetch(`${base}/v1/print`, {
      method: 'POST',
      headers: { Origin: HUB_ORIGIN, 'content-type': 'application/json' },
      body: JSON.stringify(printBody),
    });
    expect(log.lines.length).toBeGreaterThan(0);
    for (const l of log.lines) expect(l).not.toContain(BYTES);
  });
});

describe('logger', () => {
  it('drops bytesBase64/body/bytes and truncates strings', () => {
    const log = memoryLogger();
    log.info('hi', { bytesBase64: 'AAAA', body: 'x', bytes: 'y', long: 'z'.repeat(500), n: 3 });
    const line = log.lines[0] ?? '';
    expect(line).not.toContain('AAAA');
    expect(line).not.toContain('bytesBase64');
    expect(line).not.toContain('z'.repeat(201));
    expect(line).toContain('"n":3');
  });
  it('respects level', () => {
    const log = memoryLogger('warn');
    log.info('no');
    log.warn('yes');
    expect(log.lines).toHaveLength(1);
  });
  it('file log rotates at 1 MiB keeping 3 files', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'pph-'));
    const log = fileLogger(dir, 'info');
    const chunk = 'q'.repeat(150);
    for (let i = 0; i < 20000; i++) log.info('line', { c: chunk });
    log.close();
    const files = readdirSync(path.join(dir, 'logs')).sort();
    expect(files).toEqual(['helper.log', 'helper.log.1', 'helper.log.2']);
    expect(readFileSync(path.join(dir, 'logs', 'helper.log'), 'utf8')).toContain('"msg":"line"');
  });
});

describe('version', () => {
  it('comes from package.json', () => {
    expect(HELPER_VERSION).toBe(pkg.version);
  });
});
